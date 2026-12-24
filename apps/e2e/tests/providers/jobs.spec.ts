import { test } from "../../src/fixtures.js";
import { dayIso, expect, inboxOf, json, makeTask, mkCompany, mkDeal, mkMilestone, otherOrg, project, withSql, workspace, type Ws } from "../5a/helpers.js";
import { line, mkInvoice, sendInvoice } from "../finance/helpers.js";
import { mailTo, runJobs } from "./helpers.js";

const got = async (api: Ws["ownerApi"], verb: string) => (await inboxOf(api)).filter((n) => n.verb === verb);
const utc = (ws: Ws) => withSql((sql) => sql`update organizations set timezone = 'UTC' where id = ${ws.orgId}`);
const hoursAgo = (n: number) => new Date(Date.now() - n * 3_600_000);

test("the job endpoint refuses a caller without the secret", async () => {
  expect(await runJobs("wrong")).toBe(401);
});

test("TC-55-01/07/09/10 a due follow-up reminds its owner once, however often the job runs", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Job Deals Co", "Sakif");
  const rafi = await ws.add("member", "Rafi");
  const b = await otherOrg(ws.orgId, "Job Deals B Co");
  const company = await mkCompany(rafi.api, "Dotbox");
  const deal = await mkDeal(rafi.api, "Dotbox website", { companyId: company.id });
  await json(await rafi.api.patch(`crm/deals/${deal.id}`, { data: { nextActionAt: hoursAgo(2).toISOString(), nextActionNote: "Call Mr. Kim" } }), "next action");
  expect((await rafi.api.post("crm/deals/sweep")).status(), "a member may not run it").toBe(403);
  const res = await Promise.all(Array.from({ length: 4 }, () => ws.ownerApi.post("crm/deals/sweep")));
  for (const r of res) expect(await json(r, "sweep")).toEqual({ ok: true });
  await runJobs();
  const rows = await got(rafi.api, "follow_up");
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ title: "Follow up: Dotbox website", body: "Call Mr. Kim · Dotbox" });
  expect(await got(b.admin.api, "follow_up")).toHaveLength(0);
});

test("TC-94-02/06/09/14 a timesheet reminder still goes out when the daily job runs hours after its slot", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Job Sheets Co", "Sakif");
  const rafi = await ws.add("member", "Rafi");
  const slot = (at: Date) => ({ weekday: at.getUTCDay(), hour: at.getUTCHours(), week: "current" });
  const set = async (...slots: unknown[]) => json(await ws.ownerApi.put("time/timesheet/reminders", { data: { slots } }), "slots");
  await utc(ws);
  await set(slot(hoursAgo(-2)));
  await runJobs();
  expect(await got(rafi.api, "timesheet_reminder"), "the slot is still ahead").toHaveLength(0);
  await set(slot(hoursAgo(20)));
  await runJobs();
  await runJobs();
  expect(await got(rafi.api, "timesheet_reminder"), "once, at the next daily run").toHaveLength(1);
  await set(slot(hoursAgo(50)));
  await runJobs();
  expect(await got(rafi.api, "timesheet_reminder"), "an old slot is not dug up").toHaveLength(1);
});

test("TC-76-01/08 the daily digest arrives once, in the inbox and by e-mail", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Job Digest Co", "Sakif");
  const rafi = await ws.add("member", "Rafi");
  await utc(ws);
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  await makeTask(ws.ownerApi, p.listId, "Fix header", { dueDate: dayIso(-1), assigneeIds: [rafi.acct.id] });
  await json(await rafi.api.patch("notifications/preferences", { data: { digest: { frequency: "daily", hour: 0, weekday: 1, inApp: true, email: true } } }), "digest on");
  await runJobs();
  await runJobs();
  expect(await got(rafi.api, "digest")).toHaveLength(1);
  const mails = (await mailTo(rafi.acct.email)).filter((m) => /digest/.test(m.subject));
  expect(mails).toHaveLength(1);
  expect(mails[0]!.text).toContain("Fix header");
  // yesterday's digest does not hold back today's
  await withSql((sql) => sql`update notification_preferences set digest_last_sent_at = now() - interval '25 hours' where user_id = ${rafi.acct.id}`);
  await runJobs();
  expect(await got(rafi.api, "digest")).toHaveLength(2);
});

test("TC-106-02/11, TC-74-06 a milestone at risk is flagged once to the lead; a muted project stays quiet", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Job Risk Co", "Sajol");
  const mina = await ws.add("member", "Mina");
  const lead = async (name: string) => {
    const p = await project(ws, name, [{ acct: mina.acct }], { leadId: mina.acct.id });
    const m = await mkMilestone(ws.ownerApi, p.id, `${name} sign-off`, { targetDate: dayIso(5) });
    await makeTask(ws.ownerApi, p.listId, "Open work", { milestoneId: m.id });
    return { p, m };
  };
  const loud = await lead("Riverside");
  const quiet = await lead("Hushed");
  await json(await mina.api.post("notifications/mutes", { data: { entityType: "project", entityId: quiet.p.id } }), "mute");
  await runJobs();
  await runJobs();
  const rows = await got(mina.api, "milestone_at_risk");
  expect(rows.map((r) => r.title)).toEqual(["Milestone at risk: Riverside sign-off"]);
  expect(rows[0]!.body).toMatch(/Riverside - due in 5d with 1 open task /);
  const ledger = await withSql((sql) => sql<{ organization_id: string }[]>`select organization_id from reminders where entity_id = ${loud.m.id} and receiver_id = ${mina.acct.id} and kind = 'at_risk'`);
  expect(ledger.map((r) => r.organization_id)).toEqual([ws.orgId]);
});

test("TC-125-09 the trash is emptied after 30 days, not before", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Job Trash Co", "Sajol");
  const p = await project(ws, "Riverside");
  const [old, recent] = [await makeTask(ws.ownerApi, p.listId, "Old"), await makeTask(ws.ownerApi, p.listId, "Recent")];
  await withSql((sql) => sql`update tasks set archived_at = now() - interval '31 days' where id = ${old.id}`);
  await withSql((sql) => sql`update tasks set archived_at = now() - interval '29 days' where id = ${recent.id}`);
  await runJobs();
  expect((await withSql((sql) => sql<{ id: string }[]>`select id from tasks where id in (${old.id}, ${recent.id})`)).map((r) => r.id)).toEqual([recent.id]);
});

test("FIN-DUN-01 a late invoice is chased by e-mail once per step", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Job Dunning Co", "Sajol");
  const to = `late-${ws.orgId.slice(0, 8)}@orbit-e2e.test`;
  const company = await mkCompany(ws.ownerApi, "Dotbox");
  const contact = await json<{ id: string }>(await ws.ownerApi.post("crm/contacts", { data: { firstName: "Kim", email: to, companyId: company.id, isPrimary: true } }), "contact");
  const inv = await mkInvoice(ws.ownerApi, { items: [line("Work", 1, 100)], companyId: company.id, contactId: contact.id });
  await sendInvoice(ws.ownerApi, inv.id);
  await withSql((sql) => sql`update invoices set due_date = now() - interval '8 days' where id = ${inv.id}`);
  const before = (await mailTo(to)).length;
  await runJobs();
  await runJobs();
  const mails = (await mailTo(to)).slice(before);
  expect(mails).toHaveLength(1);
  expect(mails[0]!.subject).toContain(inv.number);
});
