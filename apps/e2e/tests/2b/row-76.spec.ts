import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { apiCall, ctxFor, json, makeTask, mkChannel, project, say, signedIn, withSql, workspace, type Notice } from "./helpers.js";

type Item = { id: string; title: string; meta: string | null; link?: string };
type Sections = { period: string; dueToday: Item[]; overdue: Item[]; assignments: Item[]; mentions: Item[] };
type Digest = { frequency: string; hour: number; weekday: number; inApp: boolean; email: boolean };
const SWEEP_BLOCK =
  "no-safe-trigger: the daily-digest sweep (DigestService.sweep, job notifications.digest) is reachable only through GET /api/jobs/run, which runs all 13 registered sweeps for every organisation on the shared database (12 of them write rows other tests read), or the 10-minute timer that BACKGROUND_JOBS=off disables in the harness; there is no per-job or org-scoped trigger. So the clauses that depend on the sweep cannot be checked";

/** Local midnight of today plus one minute: always 'today' for the server's day window, whatever hour the suite runs at. */
const todayAt = () => {
  const d = new Date();
  d.setHours(0, 1, 0, 0);
  return d.toISOString();
};
const yesterdayNoon = () => {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  d.setHours(12, 0, 0, 0);
  return d.toISOString();
};
/** Clear the person's 'assigned' rows (Clear = archive, through the API) so that earlier assignments do not count as 'new' in the digest. */
async function clearAssigned(api: APIRequestContext) {
  const rows = await json<Notice[]>(await api.get("notifications?tab=assigned"), "assigned rows");
  for (const r of rows) await json(await api.patch(`notifications/${r.id}/archive`), "clear row");
  expect(await json<Notice[]>(await api.get("notifications?tab=assigned"), "assigned rows")).toEqual([]);
}

test("TC-76-01 Enable a daily digest and receive it once after the chosen hour", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sajol', member 'Rafi'). The three earlier assignments (2 due today, 1 due yesterday) have their 'assigned' rows cleared (archived through the API) so that only the task assigned afterwards is 'new'. The 08:05 server clock and the sweep are not reproducible here (see the blocked reason); the preview and a Send-now probe are T13 notes.");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Digest Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  await makeTask(ws.ownerApi, p.listId, "Due today A", { dueDate: todayAt(), assigneeIds: [rafi.acct.id] });
  await makeTask(ws.ownerApi, p.listId, "Due today B", { dueDate: todayAt(), assigneeIds: [rafi.acct.id] });
  await makeTask(ws.ownerApi, p.listId, "Due yesterday", { dueDate: yesterdayNoon(), assigneeIds: [rafi.acct.id] });
  await clearAssigned(rafi.api);
  await makeTask(ws.ownerApi, p.listId, "Brand new task", { assigneeIds: [rafi.acct.id] });
  const design = await mkChannel(ws.ownerApi, "design", { memberIds: [rafi.acct.id] });
  await say(ws.ownerApi, design.id, "@Rafi are you around?");

  // 1: the settings popover: Daily, 8am, In-app + Email
  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto("/inbox");
  await page.getByTitle("Notification settings").click();
  const digest = page.locator("div").filter({ has: page.getByText("Digest", { exact: true }) }).last();
  const sel = (title: string | null) => (title ? page.getByTitle(title) : digest.getByRole("combobox").first());
  const patchOf = async (act: () => Promise<unknown>) => {
    const [res] = await Promise.all([page.waitForResponse(apiCall("notifications/preferences", "PATCH")), act()]);
    return (await res.json()) as { digest: Digest };
  };
  const first = await patchOf(() => digest.getByRole("combobox").first().selectOption("daily"));
  expect(first.digest).toMatchObject({ frequency: "daily" });
  const second = await patchOf(() => sel("Send at").selectOption({ label: "8am" }));
  expect(second.digest).toEqual({ frequency: "daily", hour: 8, weekday: 1, inApp: true, email: true });
  await expect(page.getByRole("checkbox", { name: "In-app", exact: true })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Email", exact: true })).toBeChecked();
  expect((await json<{ digest: Digest }>(await rafi.api.get("notifications/preferences"), "prefs")).digest).toEqual({ frequency: "daily", hour: 8, weekday: 1, inApp: true, email: true });
  // survives a reload
  await page.reload();
  await page.getByTitle("Notification settings").click();
  await expect(page.getByTitle("Send at")).toHaveValue("8");

  // the digest's content as the product would compose it right now (T13: GET /notifications/digest/preview, not the sweep)
  const preview = await json<Sections>(await rafi.api.get("notifications/digest/preview"), "digest preview");
  const counts = [preview.dueToday.length, preview.overdue.length, preview.assignments.length, preview.mentions.length];
  test.info().annotations.push({ type: "note", description: `T13: preview counts [due today, overdue, new, unread mentions] = ${JSON.stringify(counts)} (case: 2, 1, 1, 1)` });
  expect(counts).toEqual([2, 1, 1, 1]);
  expect(preview.dueToday.map((i) => i.title).sort()).toEqual(["Due today A", "Due today B"]);
  expect(preview.overdue.map((i) => i.title)).toEqual(["Due yesterday"]);
  // T13 probe: "Send me one now" renders the row and the card the sweep would also produce
  const sent = await json<{ sent: boolean }>(await rafi.api.post("notifications/digest/send"), "send now");
  expect(sent.sent).toBe(true);
  const row = (await json<(Notice & { data: { sections: Sections } })[]>(await rafi.api.get("notifications?tab=alerts"), "alerts")).find((n) => n.verb === "digest")!;
  expect(row.title).toBe("Your daily digest - 2 due today · 1 overdue · 1 new · 1 unread mention");
  await ctx.close();
  blocked_(test, SWEEP_BLOCK + ": 'receive it once after the chosen hour' (sweep at 08:05 sends one row and one e-mail), 'the 09:00 sweep sends nothing (same day)', 'digest_last_sent_at ≈ 08:05'; and no-email-sink: 'one email with the same subject and plain-text sections ending with <WEB_URL>/inbox' (app e-mail through Resend, no local sink). Settings persistence, the digest composition (preview and Send now) passed before this point.");
});

test("TC-76-08 Digest content and schedule are per organization", async ({ baseline, caseDrift }) => {
  caseDrift("two throwaway workspaces stand in for Org A and Org B; Nadia is one fresh account that is a member of both (a second membership row is added) with 2 tasks due today in the first and 5 in the second (their 'assigned' rows are cleared so they do not count as new). Without a sweep trigger, 'Send now' is used to produce the Org A digest too (that replaces the case's step 1).");
  test.slow();
  const a = await workspace(baseline.orgA.id, "Digest A Co", "Sajol");
  const b = await workspace(baseline.orgA.id, "Digest B Co", "Tariq");
  const nadia = await a.add("member", "Nadia");
  await withSql((sql) => sql`insert into memberships (organization_id, user_id, role) values (${b.orgId}, ${nadia.acct.id}, 'member')`); // ARRANGEMENT: second membership of the same user
  const nadiaB = await ctxFor(nadia.acct, b.orgId);
  const pa = await project(a, "Riverside", [{ acct: nadia.acct }]);
  const pb = await project(b, "Riverside");
  const aTitles = ["A task 1", "A task 2"];
  const bTitles = ["B task 1", "B task 2", "B task 3", "B task 4", "B task 5"];
  for (const title of aTitles) await makeTask(a.ownerApi, pa.listId, title, { dueDate: todayAt(), assigneeIds: [nadia.acct.id] });
  for (const title of bTitles) await makeTask(b.ownerApi, pb.listId, title, { dueDate: todayAt(), assigneeIds: [nadia.acct.id] });
  await clearAssigned(nadia.api);
  await clearAssigned(nadiaB);
  const digestRow = async (api: APIRequestContext) => (await json<(Notice & { data: { sections: Sections } })[]>(await api.get("notifications?tab=alerts"), "alerts")).filter((n) => n.verb === "digest");

  // Org A: Daily on, then a digest
  await json(await nadia.api.patch("notifications/preferences", { data: { digest: { frequency: "daily", hour: 8 } } }), "daily in A");
  expect((await json<{ digest: Digest }>(await nadiaB.get("notifications/preferences"), "B prefs")).digest.frequency).toBe("off"); // schedule is per org
  const sentA = await json<{ sent: boolean }>(await nadia.api.post("notifications/digest/send"), "send A");
  expect(sentA.sent).toBe(true);
  const rowsA = await digestRow(nadia.api);
  expect(rowsA).toHaveLength(1);
  expect(rowsA[0]!.data.sections.dueToday.map((i) => i.title).sort()).toEqual(aTitles);
  expect(await digestRow(nadiaB), "Org B inbox has no digest yet").toEqual([]);
  // 3: Daily in Org B and Send now: exactly the five Org B tasks
  await json(await nadiaB.patch("notifications/preferences", { data: { digest: { frequency: "daily", hour: 8 } } }), "daily in B");
  expect((await json<{ sent: boolean }>(await nadiaB.post("notifications/digest/send"), "send B")).sent).toBe(true);
  const rowsB = await digestRow(nadiaB);
  expect(rowsB).toHaveLength(1);
  expect(rowsB[0]!.data.sections.dueToday.map((i) => i.title).sort()).toEqual(bTitles);
  expect((await digestRow(nadia.api)).map((r) => r.id)).toEqual([rowsA[0]!.id]); // Org A's inbox is unchanged
  // 4: two notification_preferences rows, one per organization
  const rows = await withSql((sql) => sql<{ organization_id: string }[]>`select organization_id from notification_preferences where user_id = ${nadia.acct.id}`); // DB read: no API lists the stored rows
  expect(rows.map((r) => r.organization_id).sort()).toEqual([a.orgId, b.orgId].sort());
  blocked_(test, SWEEP_BLOCK + ": step 1 'Sweep after 08:00' (the Org A digest here comes from Send now instead). The per-organization content, the schedule and the two preference rows passed before this point.");
});

/** Annotate and skip like the `blocked` fixture, usable as a plain function after checks have run. */
function blocked_(t: typeof test, reason: string) {
  t.info().annotations.push({ type: "blocked", description: reason });
  t.fixme(true, reason);
}
