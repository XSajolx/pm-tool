import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { addDays, apiCall, cardsFor, codesOf, entriesOf, homeBadge, inboxOf, isoDay, json, mondayOf, msg, project, rowOnPage, signedInFixed, tabButton, workspace, type Account, type Ws } from "./helpers.js";

type Leave = { id: string; userId: string; kind: string; status: string; startDate: string; endDate: string; hoursPerDay: number; approverId: string | null; note: string | null; days: number; decidedById?: string | null };
const MON = "2026-10-05"; // Mon 5 Oct 2026
const FRI = "2026-10-09";
const POST_DRIFT = "POST answers 201 where the case says 200 (NestJS default, no @HttpCode).";
const SAJOL_DRIFT = "Sajol (admin) is the throwaway workspace's owner, renamed Sajol: the approver is the first owner/admin who is not the requester, so one manager keeps it deterministic.";

const mine = async (api: APIRequestContext) => json<Leave[]>(await api.get("time/leave"), "my leave");
const all = async (api: APIRequestContext) => json<Leave[]>(await api.get("time/leave?all=true"), "all leave");
async function request(api: APIRequestContext, start = MON, end = FRI, extra: Record<string, unknown> = {}) {
  return json<Leave>(await api.post("time/leave", { data: { kind: "vacation", startDate: `${start}T00:00:00.000Z`, endDate: `${end}T00:00:00.000Z`, note: "Family trip", ...extra } }), "request leave");
}
async function base(orgAId: string, name: string, managerName = "Sajol") {
  const ws = await workspace(orgAId, name, managerName);
  const rafi = await ws.add("member", "Rafi");
  return { ws, rafi, sajol: ws.owner, sajolApi: ws.ownerApi };
}
const PINNED_OCT = "2026-10-07T12:00:00.000Z"; // Wed of the leave week
const timeOff = (page: Page) => page.locator("section").filter({ has: page.getByRole("heading", { name: "Time off" }) });

test("TC-98-01 Request leave creates a pending request and approver card", async ({ browser, baseline, caseDrift }) => {
  caseDrift(`${SAJOL_DRIFT} ${POST_DRIFT} The server-formatted dates in the card ("10/5/2026 → 10/9/2026") use the machine's zone (UTC+6 here); they hold for any zone at or east of UTC.`);
  const { rafi, sajol, sajolApi } = await base(baseline.orgA.id, "Leave Request Co");
  expect(await inboxOf(sajolApi, "approvals")).toHaveLength(0);

  // 1-2: Rafi requests Vacation 5-9 Oct with a note
  const r = await signedInFixed(browser, rafi.acct, { pin: PINNED_OCT });
  await r.page.getByRole("link", { name: "Timesheets" }).click();
  await timeOff(r.page).getByRole("button", { name: "🏖 Request time off" }).click();
  await r.page.getByLabel("Type").selectOption("vacation");
  await r.page.getByLabel("From").fill(MON);
  await r.page.getByLabel("To").fill(FRI);
  await r.page.getByLabel("Note").fill("Family trip");
  const [res] = await Promise.all([r.page.waitForResponse(apiCall("time/leave", "POST")), r.page.getByRole("button", { name: "Send request" }).click()]);
  expect(res.status()).toBe(201);
  expect(res.request().postDataJSON()).toMatchObject({ kind: "vacation", startDate: "2026-10-05T00:00:00.000Z", endDate: "2026-10-09T00:00:00.000Z", note: "Family trip" });
  const created = (await res.json()) as Leave;
  expect(created).toMatchObject({ status: "pending", hoursPerDay: 8, approverId: sajol.id, days: 5 });
  const row = timeOff(r.page).getByRole("listitem").filter({ hasText: "Vacation" });
  await expect(row).toHaveCount(1);
  await expect(row.getByText("pending", { exact: true })).toBeVisible();
  await expect(row.getByText("Vacation · 10/5/2026 → 10/9/2026 · 5 days · 8h/day", { exact: true })).toBeVisible();
  await expect(row.getByText("“Family trip”", { exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: "Withdraw" })).toBeVisible();

  // 3: Sajol sees exactly one card, in Inbox > Approvals, and the panel pill
  const cards = await cardsFor(sajolApi, created.id, "approvals");
  expect(cards).toHaveLength(1);
  expect(cards[0]).toMatchObject({ title: "Time off: Rafi - 5 days vacation", body: "10/5/2026 → 10/9/2026 · Family trip", data: { approval: { kind: "leave", status: "pending" } } });
  const s = await signedInFixed(browser, sajol, { pin: PINNED_OCT });
  await s.page.goto("/inbox");
  await tabButton(s.page, "Approvals").click();
  const card = rowOnPage(s.page, "Time off: Rafi - 5 days vacation");
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("10/5/2026 → 10/9/2026 · Family trip");
  await expect(card.getByRole("button", { name: "✓ Approve" })).toBeVisible();
  await expect(card.getByRole("button", { name: "✕ Reject" })).toBeVisible();
  await s.page.getByRole("link", { name: "Timesheets" }).click();
  await expect(timeOff(s.page).getByText("1 awaiting you")).toBeVisible();
  await expect(timeOff(s.page).getByRole("listitem").filter({ hasText: "Rafi" })).toContainText("Vacation · 10/5/2026 → 10/9/2026 · 5 days");
  await r.ctx.close();
  await s.ctx.close();
});

test("TC-98-02 Approve writes PTO hours and notifies", async ({ browser, baseline, caseDrift }) => {
  caseDrift(`${SAJOL_DRIFT} ${POST_DRIFT} The 'time_entries rows' are read through GET /time/entries (they expose project, source, startedAt, duration, billable and description). The workload widget moves with the real clock (it has no date pin), so the test steps it back to the week of 5 Oct by the number of weeks between the machine's current week and that one.`);
  const { ws, rafi, sajol, sajolApi } = await base(baseline.orgA.id, "Leave Approve Co");
  const leave = await request(rafi.api);
  const pto = (await codesOf(ws.ownerApi)).PTO!;
  expect(await entriesOf(ws.ownerApi, rafi.acct.id)).toHaveLength(0);

  // 1: Sajol approves in the Time off panel
  const s = await signedInFixed(browser, sajol, { pin: PINNED_OCT });
  await s.page.getByRole("link", { name: "Timesheets" }).click();
  const pending = timeOff(s.page).getByRole("listitem").filter({ hasText: "Rafi" });
  await expect(pending).toContainText("Vacation · 10/5/2026 → 10/9/2026 · 5 days");
  const [res] = await Promise.all([s.page.waitForResponse(apiCall(`time/leave/${leave.id}/decision`, "POST")), pending.getByRole("button", { name: "✓ Approve" }).click()]);
  expect([200, 201]).toContain(res.status());
  expect(res.request().postDataJSON()).toEqual({ approve: true });
  expect(await res.json()).toEqual({ id: leave.id, status: "approved" });
  await expect(timeOff(s.page).getByText("awaiting you")).toHaveCount(0);
  // the five PTO entries
  const entries = (await entriesOf(ws.ownerApi, rafi.acct.id)).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  expect(entries).toHaveLength(5);
  expect(entries.map((e) => e.startedAt)).toEqual(["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09"].map((d) => `${d}T09:00:00.000Z`));
  for (const e of entries) expect(e).toMatchObject({ projectId: pto.id, source: "leave", durationSeconds: 28800, billable: false, description: "vacation leave" });
  // the card resolved, and Rafi was told
  expect((await cardsFor(sajolApi, leave.id, "approvals"))[0]!.data!.approval).toMatchObject({ status: "approved", decidedById: sajol.id });
  expect((await cardsFor(rafi.api, leave.id)).filter((n) => n.verb === "leave_approved").map((n) => [n.title, n.body])).toEqual([["Time off approved: 10/5/2026 → 10/9/2026", "Enjoy - it's on your timesheet and the team calendar."]]);

  // 2: Rafi's grid for the week of 5 Oct
  const r = await signedInFixed(browser, rafi.acct, { pin: PINNED_OCT });
  await r.page.getByRole("link", { name: "Timesheets" }).click();
  await expect(r.page.getByText("Oct 5 – Oct 11")).toBeVisible();
  const ptoRow = r.page.locator("tbody").getByRole("row").filter({ hasText: "PTO" });
  await expect(ptoRow).toHaveCount(1);
  const cells = ptoRow.getByRole("spinbutton");
  await expect(cells).toHaveCount(7);
  for (let i = 0; i < 7; i++) await expect(cells.nth(i)).toHaveValue(i < 5 ? "8" : "");
  await expect(r.page.getByText("40h/40h")).toBeVisible();
  // the workload widget on the dashboard: teal 40h leave
  await r.page.getByRole("link", { name: "Dashboards" }).click();
  const widget = r.page.getByTestId("team-workload");
  await expect(widget).toBeVisible();
  const weeksBack = Math.round((mondayOf(new Date()).getTime() - new Date(`${MON}T00:00:00Z`).getTime()) / (7 * 86_400_000));
  for (let i = 0; i < Math.abs(weeksBack); i++) await widget.getByRole("button", { name: weeksBack > 0 ? "Previous week" : "Next week" }).click();
  await expect(widget.getByText("Oct 5 – Oct 11")).toBeVisible();
  await expect(widget.getByText("leave 40h")).toBeVisible();
  await expect(widget.getByText("40h / 40h · 100%")).toBeVisible();
  const load = await json<{ people: { userId: string; leaveHours: number; projectHours: number }[] }>(await rafi.api.get(`time/workload?week=${MON}`), "workload");
  expect(load.people.find((p) => p.userId === rafi.acct.id)).toMatchObject({ leaveHours: 40, projectHours: 0 });
  // Resourcing: the leave badge on that week
  await r.page.getByRole("link", { name: "Resourcing", exact: true }).click();
  await expect(r.page.getByText("🏖 5d")).toHaveCount(1);
  await expect(r.page.getByText("🏖 5d")).toHaveAttribute("title", /vacation 10\/5\/2026 → 10\/9\/2026 \(approved\)/);
  await r.ctx.close();
  await s.ctx.close();
});

test("TC-98-04 Withdraw pending and cancel approved leave", async ({ browser, baseline, caseDrift }) => {
  caseDrift(`${SAJOL_DRIFT} Request A (pending) is 12-16 Oct, request B (approved, five PTO entries) is 5-9 Oct. 'Capacity maths back to 0h leave' is the workload API's leaveHours for the week of 5 Oct. ${POST_DRIFT}`);
  const { ws, rafi, sajol, sajolApi } = await base(baseline.orgA.id, "Leave Cancel Co");
  const b = await request(rafi.api, MON, FRI, { note: "approved one" });
  await json(await sajolApi.post(`time/leave/${b.id}/decision`, { data: { approve: true } }), "approve B");
  const a = await request(rafi.api, "2026-10-12", "2026-10-16", { note: "pending one" });
  const pto = (await codesOf(ws.ownerApi)).PTO!;
  const ptoEntries = async () => (await entriesOf(ws.ownerApi, rafi.acct.id)).filter((e) => e.projectId === pto.id);
  const leaveHours = async () => (await json<{ people: { userId: string; leaveHours: number }[] }>(await rafi.api.get(`time/workload?week=${MON}`), "workload")).people.find((p) => p.userId === rafi.acct.id)!.leaveHours;
  expect(await ptoEntries()).toHaveLength(5);
  expect(await leaveHours()).toBe(40);

  const r = await signedInFixed(browser, rafi.acct, { pin: PINNED_OCT });
  await r.page.getByRole("link", { name: "Timesheets" }).click();
  await expect(r.page.locator("tbody").getByRole("row").filter({ hasText: "PTO" })).toHaveCount(1); // control: the PTO row is there before
  const rowA = timeOff(r.page).getByRole("listitem").filter({ hasText: "10/12/2026 → 10/16/2026" });
  const rowB = timeOff(r.page).getByRole("listitem").filter({ hasText: "10/5/2026 → 10/9/2026" });
  await expect(rowA).toContainText("pending");
  await expect(rowB).toContainText("approved");
  // 1: Withdraw A
  const [wa] = await Promise.all([r.page.waitForResponse(apiCall(`time/leave/${a.id}`, "DELETE")), rowA.getByRole("button", { name: "Withdraw" }).click()]);
  expect(wa.status()).toBe(200);
  expect(await wa.json()).toEqual({ id: a.id, status: "cancelled" });
  await expect(rowA).toContainText("cancelled");
  await expect(rowA.getByRole("button")).toHaveCount(0);
  // 2: Cancel leave B
  const [wb] = await Promise.all([r.page.waitForResponse(apiCall(`time/leave/${b.id}`, "DELETE")), rowB.getByRole("button", { name: "Cancel leave" }).click()]);
  expect(wb.status()).toBe(200);
  expect(await wb.json()).toEqual({ id: b.id, status: "cancelled" });
  await expect(rowB).toContainText("cancelled");
  // 3: statuses, entries, grid, capacity, the approver's card
  expect((await mine(rafi.api)).map((l) => [l.id, l.status]).sort()).toEqual([[a.id, "cancelled"], [b.id, "cancelled"]].sort());
  expect(await ptoEntries()).toHaveLength(0);
  await expect(r.page.getByText("Nothing logged this week")).toBeVisible();
  await expect(r.page.locator("tbody").getByRole("row").filter({ hasText: "PTO" })).toHaveCount(0);
  expect(await leaveHours()).toBe(0);
  const cardA = (await cardsFor(sajolApi, a.id, "approvals"))[0]!;
  expect(cardA.data!.approval).toMatchObject({ status: "rejected", note: "Cancelled by requester" });
  const s = await signedInFixed(browser, sajol, { pin: PINNED_OCT });
  await s.page.goto("/inbox");
  await tabButton(s.page, "Approvals").click();
  const card = rowOnPage(s.page, "Time off: Rafi - 5 days vacation").filter({ hasText: "10/12/2026 → 10/16/2026" });
  await expect(card).toHaveCount(1);
  await expect(card.getByText("✕ Rejected")).toBeVisible();
  await expect(card).toContainText("“Cancelled by requester”");
  await expect(card.getByRole("button", { name: "✓ Approve" })).toHaveCount(0);
  await r.ctx.close();
  await s.ctx.close();
});

test("TC-98-06 Role gates: guest, member deciding, member cancelling others", async ({ baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sakif', admin 'Sajol' (the control that reads ?all=true), members 'Mina' and 'Rafi', guest 'Nadia'. Mina has a request of her own so that step 4 can show it as the only row she gets.");
  const ws = await workspace(baseline.orgA.id, "Leave Rbac Co", "Sakif");
  const sajol = await ws.add("admin", "Sajol");
  const mina = await ws.add("member", "Mina");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const rafiReq = await request(rafi.api);
  const minaReq = await request(mina.api, "2026-10-12", "2026-10-13", { note: "Mina's" });

  // 1: guest
  const g = await nadia.api.post("time/leave", { data: { kind: "vacation", startDate: `${MON}T00:00:00.000Z`, endDate: `${FRI}T00:00:00.000Z` } });
  expect(g.status()).toBe(403);
  expect(await msg(g)).toBe("Requires role: owner or admin or member");
  // 2: a member deciding
  const d = await mina.api.post(`time/leave/${rafiReq.id}/decision`, { data: { approve: true } });
  expect(d.status()).toBe(403);
  expect(await msg(d)).toBe("Requires role: owner or admin");
  // 3: a member cancelling someone else's request
  const c = await mina.api.delete(`time/leave/${rafiReq.id}`);
  expect(c.status()).toBe(403);
  expect(await msg(c)).toBe("Not your request");
  // 4: ?all=true is ignored for a non-admin
  const list = await mina.api.get("time/leave?all=true");
  expect(list.status()).toBe(200);
  expect(((await list.json()) as Leave[]).map((l) => [l.id, l.userId])).toEqual([[minaReq.id, mina.acct.id]]);
  // controls: the admin sees both with all=true, and Rafi's request is untouched
  expect((await all(sajol.api)).map((l) => l.id).sort()).toEqual([rafiReq.id, minaReq.id].sort());
  expect((await mine(rafi.api)).map((l) => [l.id, l.status])).toEqual([[rafiReq.id, "pending"]]);
  expect(await entriesOf(ws.ownerApi, rafi.acct.id)).toHaveLength(0); // nothing was approved
  expect((await mine(nadia.api))).toEqual([]);
});

test("TC-98-07 Leave is org-scoped", async ({ baseline }) => {
  const a = await workspace(baseline.orgA.id, "Leave Tenant A", "Sakif");
  const b = await workspace(baseline.orgA.id, "Leave Tenant B", "Omar");
  const sajol = await a.add("admin", "Sajol");
  const rafi = await a.add("member", "Rafi");
  const bob = await b.add("member", "Bob");
  const mineA = await request(rafi.api);
  const theirs = await request(bob.api, MON, FRI, { note: "Bob's" });

  // 1-2: decide and delete an org B request
  const decide = await sajol.api.post(`time/leave/${theirs.id}/decision`, { data: { approve: true } });
  expect(decide.status()).toBe(404);
  expect(await msg(decide)).toBe("Request not found");
  const del = await sajol.api.delete(`time/leave/${theirs.id}`);
  expect(del.status()).toBe(404);
  expect(await msg(del)).toBe("Request not found");
  // 3: the calendar holds only 4S people
  const cal = await json<{ id: string; userId: string; status: string }[]>(await sajol.api.get("time/leave/calendar?from=2026-10-01&to=2026-10-31"), "calendar");
  expect(cal.map((c) => c.id)).toEqual([mineA.id]); // control: Rafi's pending request is on it
  expect(cal.map((c) => c.userId)).not.toContain(bob.acct.id);
  // org B's request is unchanged and nobody got PTO hours
  expect((await mine(bob.api)).map((l) => [l.id, l.status])).toEqual([[theirs.id, "pending"]]);
  expect(await entriesOf(b.ownerApi, bob.acct.id)).toHaveLength(0);
  const calB = await json<{ id: string }[]>(await b.ownerApi.get("time/leave/calendar?from=2026-10-01&to=2026-10-31"), "calendar B");
  expect(calB.map((c) => c.id)).toEqual([theirs.id]);
});

test("TC-98-10 Display of dates in UTC-negative browsers", async ({ browser, baseline, caseDrift, finding }) => {
  finding("In an America/New_York browser the Time off list formats the stored 2026-10-05T00:00Z / 2026-10-09T00:00Z with new Date(d).toLocaleDateString() in local time and shows \"10/4/2026 → 10/8/2026\", one day early, while the PTO entries are correctly written on 5-9 Oct (TimeOffPanel.tsx: const fmt = (d) => new Date(d).toLocaleDateString(); no timeZone: \"UTC\"). The case itself says to log it as a defect and to format in UTC; the test asserts the correct text.");
  caseDrift(`${SAJOL_DRIFT} ${POST_DRIFT} The case's 'Expected' describes the current wrong display and says to log it; the assertion is the correct text (10/5/2026 → 10/9/2026), so it fails and carries the finding. The approver's notification text is server-formatted (machine zone), so it is recorded as a T13 note, not asserted.`);
  const { ws, rafi, sajolApi } = await base(baseline.orgA.id, "Leave Zone Co");
  const r = await signedInFixed(browser, rafi.acct, { pin: PINNED_OCT, timezoneId: "America/New_York" });
  await r.page.getByRole("link", { name: "Timesheets" }).click();
  // 1: request 2026-10-05 -> 2026-10-09
  await timeOff(r.page).getByRole("button", { name: "🏖 Request time off" }).click();
  await r.page.getByLabel("From").fill(MON);
  await r.page.getByLabel("To").fill(FRI);
  const [res] = await Promise.all([r.page.waitForResponse(apiCall("time/leave", "POST")), r.page.getByRole("button", { name: "Send request" }).click()]);
  expect(res.status()).toBe(201);
  const leave = (await res.json()) as Leave;
  expect(leave).toMatchObject({ startDate: "2026-10-05T00:00:00.000Z", endDate: "2026-10-09T00:00:00.000Z", days: 5 }); // stored correctly
  // approve (the PTO entries are written on the right days regardless of the browser)
  await json(await sajolApi.post(`time/leave/${leave.id}/decision`, { data: { approve: true } }), "approve");
  expect((await entriesOf(ws.ownerApi, rafi.acct.id)).map((e) => e.startedAt.slice(0, 10)).sort()).toEqual(["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09"]);
  // 2: the list row in the browser, and the approver's notification
  await r.page.reload();
  const row = timeOff(r.page).getByRole("listitem").filter({ hasText: "Vacation" });
  await expect(row).toBeVisible();
  const shown = (await row.textContent())!;
  const range = /(\d+\/\d+\/\d{4}) → (\d+\/\d+\/\d{4})/.exec(shown)!;
  test.info().annotations.push({ type: "t13-note", description: `list row in America/New_York shows "${range[1]} → ${range[2]}"; approver card body: ${JSON.stringify((await cardsFor(sajolApi, leave.id)).map((c) => c.body))}` });
  expect.soft(`${range[1]} → ${range[2]}`, "the list shows the stored dates").toBe("10/5/2026 → 10/9/2026");
  await r.ctx.close();
});
