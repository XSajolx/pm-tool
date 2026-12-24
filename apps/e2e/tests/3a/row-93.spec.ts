import { test, expect } from "../../src/fixtures.js";
import { WEEK, WEEK_LABEL, apiCall, approveWeek, cardsFor, entriesOf, eventsOf, fillWeek, json, msg, project, sheetOf, signedInFixed, submitWeek, workspace, decide } from "./helpers.js";

const LOCKED = `The week of ${WEEK_LABEL} is approved and locked - ask a project manager to unlock it before changing hours`;
const REASON = "Client disputed Thu hours";
const POST_DRIFT = "POST answers 201 where the case says 200 (NestJS default, no @HttpCode).";

/** Throwaway workspace: manager 'Sajol' (the owner, renamed), member 'Rafi' with 8h Mon-Fri on Riverside in the week of 21 Sep, approved by Sajol. */
async function approved(orgAId: string, name: string) {
  const ws = await workspace(orgAId, name, "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const riverside = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  await fillWeek(rafi.api, riverside.id, WEEK, 8);
  const subId = await approveWeek(rafi.api, ws.ownerApi, WEEK);
  return { ws, rafi, riverside, subId, sajol: ws.owner, sajolApi: ws.ownerApi };
}
const reopenCall = (id: string) => apiCall(`time/timesheet/submissions/${id}/reopen`, "POST");

test("TC-93-01 Unlock an approved week with a reason", async ({ browser, baseline, caseDrift }) => {
  caseDrift(`Sajol (admin) is the throwaway workspace's owner, renamed Sajol (a workspace needs an owner; she is also the week's approver). ${POST_DRIFT}`);
  const { rafi, subId, sajol, sajolApi } = await approved(baseline.orgA.id, "Unlock Week Co");
  expect((await sheetOf(rafi.api, WEEK)).submission).toMatchObject({ status: "approved" });

  // 1: Sajol selects Rafi in Timesheets
  const s = await signedInFixed(browser, sajol);
  await s.page.getByRole("link", { name: "Timesheets" }).click();
  await s.page.getByRole("combobox").filter({ hasText: "My timesheet" }).selectOption({ label: "Rafi" });
  await expect(s.page.getByText("✓ Approved by Sajol")).toBeVisible();
  await expect(s.page.getByText(/🔒 This week is approved by Sajol on/)).toBeVisible();
  // 2: Unlock for correction, with a reason
  await s.page.getByRole("button", { name: "🔓 Unlock for correction" }).click();
  await s.page.getByPlaceholder("Why unlock? (required)").fill(REASON);
  const [res] = await Promise.all([s.page.waitForResponse(reopenCall(subId)), s.page.getByRole("button", { name: "Unlock", exact: true }).click()]);
  expect([200, 201]).toContain(res.status());
  expect(res.request().postDataJSON()).toEqual({ reason: REASON });
  expect(await res.json()).toMatchObject({ id: subId, status: "reopened", note: REASON });
  const ev = await eventsOf(sajolApi, subId);
  expect(ev.map((e) => [e.kind, e.actor?.id, e.note])).toEqual([["reopened", sajol.id, REASON], ["approved", sajol.id, null], ["submitted", rafi.acct.id, null]]);
  await expect(s.page.getByText("🔓 Unlocked - waiting for resubmission")).toBeVisible();
  await expect(s.page.getByText(/🔒 This week is approved/)).toHaveCount(0); // the lock banner is gone
  await expect(s.page.getByRole("button", { name: "🔓 Unlock for correction" })).toHaveCount(0);
  // Rafi's notification
  const told = (await cardsFor(rafi.api, subId)).filter((n) => n.verb === "timesheet_reopened");
  expect(told.map((n) => [n.title, n.body])).toEqual([["Timesheet unlocked for correction: week of 9/21/2026", REASON]]);
  await s.ctx.close();
});

test("TC-93-02 Member corrects and resubmits; re-approval relocks", async ({ browser, baseline, caseDrift }) => {
  caseDrift(`Sajol (admin) is the throwaway workspace's owner, renamed Sajol. ${POST_DRIFT} 'TC-93-01 done' is arranged through the API (Sajol unlocks with the reason). Step 3's approval is the decision call (the card's own button is exercised by TC-92-02).`);
  const { ws, rafi, riverside, subId, sajol, sajolApi } = await approved(baseline.orgA.id, "Relock Week Co");
  await json(await sajolApi.post(`time/timesheet/submissions/${subId}/reopen`, { data: { reason: REASON } }), "unlock");

  // 1: Rafi changes Thu 24 Sep from 8 to 6 and presses Enter
  const r = await signedInFixed(browser, rafi.acct);
  await r.page.goto("/timesheets");
  await expect(r.page.getByText("🔓 Unlocked for correction: Client disputed Thu hours")).toBeVisible();
  const thu = r.page.locator("tbody").getByRole("row").filter({ hasText: "Riverside" }).getByRole("spinbutton").nth(3);
  await expect(thu).toHaveValue("8");
  await thu.fill("6");
  const [put] = await Promise.all([r.page.waitForResponse(apiCall("time/timesheet", "PUT")), thu.press("Enter")]);
  expect(put.status()).toBe(200);
  expect(put.request().postDataJSON()).toMatchObject({ projectId: riverside.id, date: "2026-09-24T00:00:00.000Z", hours: 6 });
  await expect(r.page.getByText("38h/40h")).toBeVisible();
  // 2: Resubmit
  const [again] = await Promise.all([r.page.waitForResponse(apiCall("time/timesheet/submit", "POST")), r.page.getByRole("button", { name: "Resubmit week" }).click()]);
  expect(again.status()).toBe(201);
  expect(await again.json()).toMatchObject({ id: subId, status: "submitted", totalSeconds: 38 * 3600 });
  expect((await eventsOf(rafi.api, subId))[0]).toMatchObject({ kind: "resubmitted" });
  const pending = (await cardsFor(sajolApi, subId, "approvals")).filter((c) => c.data!.approval!.status === "pending");
  expect(pending.map((c) => [c.title, c.body])).toEqual([["Timesheet: Rafi - week of 9/21/2026", "38h logged"]]);
  // 3: Sajol approves
  expect(await decide(sajolApi, subId, true)).toMatchObject({ status: "approved", decidedById: sajol.id });
  expect((await eventsOf(rafi.api, subId))[0]).toMatchObject({ kind: "approved" });
  // 4: the week is locked again
  const put2 = await rafi.api.put("time/timesheet", { data: { projectId: riverside.id, date: "2026-09-24", hours: 7 } });
  expect(put2.status()).toBe(403);
  expect(await msg(put2)).toBe(LOCKED);
  expect((await entriesOf(ws.ownerApi, rafi.acct.id)).filter((e) => e.startedAt.startsWith("2026-09-24")).map((e) => e.durationSeconds)).toEqual([6 * 3600]);

  // History: 5 events, newest first, with actors and the reason in quotes
  const events = await eventsOf(rafi.api, subId);
  expect(events.map((e) => [e.kind, e.actor?.id, e.note])).toEqual([
    ["approved", sajol.id, null],
    ["resubmitted", rafi.acct.id, null],
    ["reopened", sajol.id, REASON],
    ["approved", sajol.id, null],
    ["submitted", rafi.acct.id, null],
  ]);
  await r.page.goto("/timesheets");
  const history = r.page.getByText("History", { exact: true }).locator("xpath=..").getByRole("listitem");
  await expect(history).toHaveCount(5);
  await expect(history.nth(0)).toContainText("Sajol approved");
  await expect(history.nth(1)).toContainText("Rafi resubmitted");
  await expect(history.nth(2)).toContainText("Sajol unlocked for correction");
  await expect(history.nth(2)).toContainText(`“${REASON}”`);
  await expect(history.nth(3)).toContainText("Sajol approved");
  await expect(history.nth(4)).toContainText("Rafi submitted");
  await r.ctx.close();
});

test("TC-93-05 Members and guests cannot unlock; admins can edit only after unlock", async ({ baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sakif', admin 'Sajol' (the one who edits and unlocks), members 'Rafi' and 'Mina', guest 'Nadia'. Step 4's POST answers 201 where the case says it succeeds with 200-class (NestJS default).");
  const ws = await workspace(baseline.orgA.id, "Unlock Rbac Co", "Sakif");
  const sajol = await ws.add("admin", "Sajol");
  await ws.add("member", "Mina");
  const nadia = await ws.add("guest", "Nadia");
  const rafi = await ws.add("member", "Rafi");
  const riverside = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: sajol.acct }]);
  await fillWeek(rafi.api, riverside.id, WEEK, 8);
  const subId = await approveWeek(rafi.api, sajol.api, WEEK);
  const thu = (await entriesOf(ws.ownerApi, rafi.acct.id)).find((e) => e.startedAt.startsWith("2026-09-24"))!;
  const status = async () => (await sheetOf(sajol.api, WEEK, rafi.acct.id)).submission!.status;
  expect(await status()).toBe("approved");

  // 1-2: member and guest cannot unlock
  const byRafi = await rafi.api.post(`time/timesheet/submissions/${subId}/reopen`, { data: { reason: "oops" } });
  expect(byRafi.status()).toBe(403);
  expect(await msg(byRafi)).toBe("Requires role: owner or admin");
  const byNadia = await nadia.api.post(`time/timesheet/submissions/${subId}/reopen`, { data: { reason: "oops" } });
  expect(byNadia.status()).toBe(403);
  expect(await msg(byNadia)).toBe("Requires role: owner or admin");
  expect(await status()).toBe("approved");
  // 3: the admin cannot edit the locked week
  const locked = await sajol.api.patch(`time/entries/${thu.id}`, { data: { description: "admin edit" } });
  expect(locked.status()).toBe(403);
  expect(await msg(locked)).toBe(LOCKED);
  expect((await entriesOf(ws.ownerApi, rafi.acct.id)).find((e) => e.id === thu.id)!.description).toBeNull();
  // 4: unlock, then the same PATCH works
  const reopen = await sajol.api.post(`time/timesheet/submissions/${subId}/reopen`, { data: { reason: "fix Thursday" } });
  expect([200, 201]).toContain(reopen.status());
  expect(await status()).toBe("reopened");
  const edited = await sajol.api.patch(`time/entries/${thu.id}`, { data: { description: "admin edit" } });
  expect(edited.status()).toBe(200);
  expect((await entriesOf(ws.ownerApi, rafi.acct.id)).find((e) => e.id === thu.id)!.description).toBe("admin edit");
});

test("TC-93-07 Reopen and trail are org-scoped", async ({ baseline }) => {
  const a = await workspace(baseline.orgA.id, "Reopen Tenant A", "Sakif");
  const b = await workspace(baseline.orgA.id, "Reopen Tenant B", "Omar");
  const sajol = await a.add("admin", "Sajol");
  const rafi = await a.add("member", "Rafi");
  const bob = await b.add("member", "Bob");
  const riverside = await project(a, "Riverside", [{ acct: rafi.acct }]);
  await fillWeek(rafi.api, riverside.id, WEEK, 8);
  const mine = await approveWeek(rafi.api, sajol.api, WEEK); // positive control: her own org's approved week can be unlocked
  const bProject = await project(b, "Acme Site", [{ acct: bob.acct }]);
  await fillWeek(bob.api, bProject.id, WEEK, 8);
  const theirs = await approveWeek(bob.api, b.ownerApi, WEEK);

  // 1: reopen an org B submission
  const reopen = await sajol.api.post(`time/timesheet/submissions/${theirs}/reopen`, { data: { reason: "x" } });
  expect(reopen.status()).toBe(404);
  expect(await msg(reopen)).toBe("Submission not found");
  // 2: its trail
  const trail = await sajol.api.get(`time/timesheet/submissions/${theirs}/events`);
  expect(trail.status()).toBe(404);
  expect(await msg(trail)).toBe("Submission not found");
  // org B is unchanged
  expect((await sheetOf(b.ownerApi, WEEK, bob.acct.id)).submission).toMatchObject({ id: theirs, status: "approved" });
  expect((await eventsOf(b.ownerApi, theirs)).map((e) => e.kind)).toEqual(["approved", "submitted"]);
  // control
  const own = await sajol.api.post(`time/timesheet/submissions/${mine}/reopen`, { data: { reason: "x" } });
  expect([200, 201]).toContain(own.status());
  expect((await eventsOf(sajol.api, mine)).map((e) => e.kind)).toEqual(["reopened", "approved", "submitted"]);
});
