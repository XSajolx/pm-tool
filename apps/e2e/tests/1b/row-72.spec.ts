import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { addMembership } from "./c-helpers.js";
import { ctxFor, json, makeTask, project, withSql, workspace } from "./helpers.js";

/**
 * The sweep (POST /notifications/reminders/sweep) is global: it walks every organization's tasks and milestones, and any member may call it.
 * It deletes and rewrites nothing; it only inserts ledger + notification rows for tasks that qualify (open, due inside the next 24 h or up to 14 days back).
 * So the worst a sweep here can do to a parallel test is add due_soon/overdue notifications for that test's assignees; the sweep tests share one serial
 * group (no two sweeps overlap) and every task here belongs to a throwaway workspace. `{sent}` counts every qualifying row in the database, including other
 * tests' tasks, so it is asserted as "equals the ledger rows that call inserted" (never an absolute) while each receiver's rows are asserted exactly.
 * Reminder e-mails are app e-mails (no local sink) and are not asserted.
 */
type Notif = { id: string; organizationId: string; verb: string; title: string; body: string | null; entityType: string; entityId: string; data: Record<string, any> | null; triggeredBy: unknown; triggeredById: string | null; category: string };
const HOUR = 3_600_000;

async function ledgerCount(): Promise<number> {
  return withSql(async (sql) => Number((await sql`select count(*)::int as n from reminders`)[0]!.n)); // ARRANGEMENT/measure: the ledger is not exposed by any API
}
/** Runs one sweep as `api` and checks `sent` against what it inserted in the ledger. */
async function sweep(api: APIRequestContext) {
  const before = await ledgerCount();
  const r = await json<{ sent: number }>(await api.post("notifications/reminders/sweep"), "sweep");
  const after = await ledgerCount();
  return { sent: r.sent, inserted: after - before };
}
const alerts = async (api: APIRequestContext) => json<Notif[]>(await api.get("notifications?tab=alerts"), "alerts");

test.describe.serial("row 72 sweeps", () => {
  test("TC-72-01 Due-soon reminder for an assigned task within 24 hours", async ({ baseline, uid, caseDrift }) => {
    caseDrift("the sweep is global (every org's tasks), so {sent:1} cannot be an absolute in a shared database: asserted sent == ledger rows the call inserted and >= 1, and exactly one ledger row / one notification for Rafi's task. Everything else is as the case says.");
    const ws = await workspace(baseline.orgA.id, "Due Soon Co");
    const rafi = await ws.add("member", "Rafi");
    const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
    const title = `T1 ${uid()}`;
    const due = new Date(Date.now() + 20 * HOUR);
    const t1 = await makeTask(ws.ownerApi, p.listId, title, { assigneeIds: [rafi.acct.id], dueDate: due.toISOString() });

    const res = await sweep(ws.ownerApi);
    expect(res.sent).toBeGreaterThanOrEqual(1);
    expect(res.sent).toBe(res.inserted);
    const rows = (await alerts(rafi.api)).filter((n) => n.entityId === t1.id);
    expect(rows).toHaveLength(1);
    const n = rows[0]!;
    expect(n.verb).toBe("due_soon");
    const sameDay = due.toDateString() === new Date().toDateString();
    expect(n.title).toBe(`${sameDay ? "Due today" : "Due tomorrow"}: ${title}`);
    expect(n.body).toBe(`Due ${due.toLocaleString("en-US")}`);
    expect(n.data?.taskId).toBe(t1.id);
    expect(n.triggeredBy).toBeNull(); // "System"
    expect(n.triggeredById).toBeNull();
    // Control: the Assigned tab holds the assignment, not the reminder.
    const assigned = await json<Notif[]>(await rafi.api.get("notifications?tab=assigned"), "assigned");
    expect(assigned.map((x) => x.verb)).not.toContain("due_soon");

    // Clause "exactly one ledger row exists" names the reminders table; no API exposes the ledger.
    const ledger = await withSql((sql) => sql`select kind from reminders where receiver_id = ${rafi.acct.id} and entity_type = 'task' and entity_id = ${t1.id}`);
    expect(ledger.map((r) => r.kind)).toEqual(["due_soon"]);
  });

  test("TC-72-02 Overdue reminder fires once after the due date passes, not for done or archived tasks", async ({ baseline, uid, caseDrift }) => {
    caseDrift("the sweep is global, so the second sweep's {sent:0} cannot be an absolute in a shared database: asserted that the second call inserts no ledger row for Rafi, adds no notification for him, and that sent == the rows it inserted. Everything else is as the case says.");
    const ws = await workspace(baseline.orgA.id, "Overdue Co");
    const rafi = await ws.add("member", "Rafi");
    const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
    const ago = new Date(Date.now() - 2 * HOUR).toISOString();
    const mk = (title: string) => makeTask(ws.ownerApi, p.listId, title, { assigneeIds: [rafi.acct.id], dueDate: ago });
    const [n2, n3, n4] = [`T2 ${uid()}`, `T3 ${uid()}`, `T4 ${uid()}`];
    const t2 = await mk(n2);
    const t3 = await mk(n3);
    const t4 = await mk(n4);
    await json(await ws.ownerApi.post(`tasks/${t3.id}/complete`), "complete T3");
    expect((await ws.ownerApi.delete(`tasks/${t4.id}`)).ok()).toBe(true); // archives it

    const first = await sweep(ws.ownerApi);
    expect(first.sent).toBeGreaterThanOrEqual(1);
    expect(first.sent).toBe(first.inserted);
    // Reminders only: completing T3 myself legitimately left a "completed" row for Rafi (he is its assignee), which is not a reminder.
    const mine = async () => (await alerts(rafi.api)).filter((n) => [t2.id, t3.id, t4.id].includes(n.entityId) && ["overdue", "due_soon"].includes(n.verb));
    const afterFirst = await mine();
    expect(afterFirst).toHaveLength(1);
    expect(afterFirst[0]).toMatchObject({ verb: "overdue", title: `Overdue: ${n2}`, entityId: t2.id });
    expect(afterFirst[0]!.body).toBe(`Was due ${new Date(ago).toLocaleDateString("en-US")}`);

    const second = await sweep(ws.ownerApi);
    expect(second.sent).toBe(second.inserted);
    expect(await mine()).toHaveLength(1);
    // The ledger (receiver, task, T2, overdue, dueAt) is what blocks repeats; no API exposes it.
    const ledger = await withSql((sql) => sql`select entity_id, kind from reminders where receiver_id = ${rafi.acct.id}`);
    expect(ledger).toEqual([expect.objectContaining({ entity_id: t2.id, kind: "overdue" })]);
  });

  test("TC-72-12 Reminders never cross organizations", async ({ baseline, uid }) => {
    const a = await workspace(baseline.orgA.id, "Reminders Tenant A");
    const b = await workspace(baseline.orgA.id, "Reminders Tenant B");
    const rafi = await a.add("member", "Rafi");
    const mina = await b.add("member", "Mina");
    const sakif = a.owner;
    await addMembership(b.orgId, sakif.id, "owner"); // Sakif is owner in both
    const pa = await project(a, "Alpha", [{ acct: rafi.acct }]);
    const pb = await project(b, "Beta", [{ acct: mina.acct }]);
    const due = new Date(Date.now() + 5 * HOUR).toISOString();
    const [ta, tb] = [`TA ${uid()}`, `TB ${uid()}`];
    const TA = await makeTask(a.ownerApi, pa.listId, ta, { assigneeIds: [rafi.acct.id], dueDate: due });
    const TB = await makeTask(b.ownerApi, pb.listId, tb, { assigneeIds: [mina.acct.id], dueDate: due });

    const inA = await ctxFor(sakif, a.orgId);
    const res = await sweep(inA); // one sweep, Org A active
    expect(res.sent).toBeGreaterThanOrEqual(2);
    expect(res.sent).toBe(res.inserted);

    const rafiRows = await alerts(rafi.api);
    const minaRows = await alerts(mina.api);
    expect(rafiRows.map((n) => n.entityId)).toEqual([TA.id]);
    expect(minaRows.map((n) => n.entityId)).toEqual([TB.id]);
    expect(rafiRows[0]!.organizationId).toBe(a.orgId);
    expect(minaRows[0]!.organizationId).toBe(b.orgId);
    expect(JSON.stringify(rafiRows)).not.toContain(tb);
    expect(JSON.stringify(minaRows)).not.toContain(ta);
    // Neither user can read the other's workspace (positive control: each works in their own).
    expect([403, 404]).toContain((await (await ctxFor(rafi.acct, b.orgId)).get("notifications?tab=alerts")).status());
    expect([403, 404]).toContain((await (await ctxFor(mina.acct, a.orgId)).get("notifications?tab=alerts")).status());
    // The case inspects organization_id on the reminder ledger rows, which no API exposes.
    const ledger = await withSql((sql) => sql`select receiver_id, organization_id, entity_id from reminders where entity_id in (${TA.id}, ${TB.id})`);
    expect(ledger).toHaveLength(2);
    expect(ledger.find((r) => r.entity_id === TA.id)).toMatchObject({ receiver_id: rafi.acct.id, organization_id: a.orgId });
    expect(ledger.find((r) => r.entity_id === TB.id)).toMatchObject({ receiver_id: mina.acct.id, organization_id: b.orgId });
  });
});

test("TC-72-05 Assignment notification reaches the new assignee in-app, by email and as push", async ({ blocked }) => {
  blocked("no-email-sink: the case expects an e-mail with subject \"Fix header\" and a link <WEB_URL>/t/:id (Resend, app e-mail, no local sink); it also expects a real browser Notification (push), so no partial in-app check can make the case pass");
});
