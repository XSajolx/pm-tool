import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { PREV_WEEK, WEEK, WEEK_LABEL, apiCall, cardsFor, cell, codesOf, day, decide, entriesOf, eventsOf, fillWeek, homeBadge, inboxOf, json, msg, project, realWeek, rowOnPage, sheetOf, signedInFixed, submitWeek, tabButton, unreadCount, workspace } from "./helpers.js";

const LOCKED = (label: string) => `The week of ${label} is approved and locked - ask a project manager to unlock it before changing hours`;
const SAJOL_DRIFT = "Sajol (admin) is the throwaway workspace's owner, renamed Sajol: a workspace needs an owner and the default approver is the first owner/admin who is not the requester, so one manager keeps the approver deterministic.";
const POST_DRIFT = "POST answers 201 where the case says 200 (NestJS default, no @HttpCode).";

/** A workspace with the manager (owner, named Sajol), member Rafi on Riverside, and Rafi's week of 21 Sep: 8h Mon-Fri on Riverside (40h). */
async function setup(orgAId: string, name: string, opts: { hours?: number; days?: number } = {}) {
  const ws = await workspace(orgAId, name, "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const riverside = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  await fillWeek(rafi.api, riverside.id, WEEK, opts.hours ?? 8, opts.days ?? 5);
  return { ws, rafi, riverside, sajol: ws.owner, sajolApi: ws.ownerApi };
}
const decideCall = (id: string) => apiCall(`notifications/${id}/decide`, "POST");

test("TC-92-01 Submit a week creates submission, event and approver card", async ({ browser, baseline, caseDrift }) => {
  caseDrift(`${SAJOL_DRIFT} ${POST_DRIFT} The 'timesheet_events has kind=submitted' clause is read from GET /time/timesheet/submissions/:id/events (no SQL).`);
  const { ws, rafi, sajol, sajolApi } = await setup(baseline.orgA.id, "Submit Week Co");
  expect((await sheetOf(rafi.api, WEEK)).submission).toBeNull(); // no submission yet
  const approvalsBefore = await inboxOf(sajolApi, "approvals");
  expect(approvalsBefore).toHaveLength(0);
  expect((await unreadCount(sajolApi)).count).toBe(0);

  // Sajol is already on the app, so the badge can be seen to move without a reload
  const s = await signedInFixed(browser, sajol);
  await s.page.goto("/inbox");
  await expect(s.page.getByText("You are all caught up.")).toBeVisible();
  await expect(homeBadge(s.page)).toHaveText(/^Home$/);

  // 1: Rafi submits from Timesheets
  const r = await signedInFixed(browser, rafi.acct);
  await r.page.getByRole("link", { name: "Timesheets" }).click();
  await expect(r.page.getByText("Sep 21 – Sep 27")).toBeVisible();
  await expect(r.page.getByText("40h/40h")).toBeVisible();
  const [res] = await Promise.all([r.page.waitForResponse(apiCall("time/timesheet/submit", "POST")), r.page.getByRole("button", { name: "Submit week for approval" }).click()]);
  expect(res.status()).toBe(201);
  const sub = (await res.json()) as { id: string; status: string; totalSeconds: number; approverId: string; weekStart: string };
  expect(sub).toMatchObject({ status: "submitted", totalSeconds: 144000, approverId: sajol.id, weekStart: "2026-09-21T00:00:00.000Z" });
  expect((await eventsOf(rafi.api, sub.id)).map((e) => [e.kind, e.actor?.id])).toEqual([["submitted", rafi.acct.id]]);
  await expect(r.page.getByText("Awaiting approval")).toBeVisible();
  await expect(r.page.getByRole("button", { name: /Submit week|Resubmit week/ })).toHaveCount(0);

  // the approver's badge moves live, on the page that was already open
  await expect(homeBadge(s.page)).toHaveText(/Home\s*1$/);
  // exactly one card, counted through the API ...
  const cards = await cardsFor(sajolApi, sub.id, "approvals");
  expect(cards).toHaveLength(1);
  expect(cards[0]).toMatchObject({ title: "Timesheet: Rafi - week of 9/21/2026", body: "40h logged", verb: "timesheet_submitted", data: { approval: { kind: "timesheet", status: "pending" } } });
  expect((await unreadCount(sajolApi)).count).toBe(1);
  // 2: ... and in Sajol's Inbox > Approvals
  await tabButton(s.page, "Approvals").click();
  const row = rowOnPage(s.page, "Timesheet: Rafi - week of 9/21/2026");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("40h logged");
  await expect(row.getByRole("button", { name: "✓ Approve" })).toBeVisible();
  await expect(row.getByRole("button", { name: "✕ Reject" })).toBeVisible();
  await r.ctx.close();
  await s.ctx.close();
});

test("TC-92-02 Approve from the inbox card locks the week", async ({ browser, baseline, caseDrift }) => {
  caseDrift(`${SAJOL_DRIFT} POST /notifications/:id/decide answers 201 where the case says 200. 'TC-92-01 done' is arranged through the API (Rafi submits the week). The lock banner's date is the decision day as the browser formats it.`);
  const { ws, rafi, sajol, sajolApi } = await setup(baseline.orgA.id, "Approve Card Co");
  const sub = await submitWeek(rafi.api, WEEK);
  const card = (await cardsFor(sajolApi, sub.id, "approvals"))[0]!;
  const before = await entriesOf(ws.ownerApi, rafi.acct.id);

  // 1: Sajol approves on the card
  const s = await signedInFixed(browser, sajol);
  await s.page.goto("/inbox");
  await tabButton(s.page, "Approvals").click();
  const row = rowOnPage(s.page, "Timesheet: Rafi - week of 9/21/2026");
  const [res] = await Promise.all([s.page.waitForResponse(decideCall(card.id)), row.getByRole("button", { name: "✓ Approve" }).click()]);
  expect([200, 201]).toContain(res.status());
  expect(res.request().postDataJSON()).toEqual({ approve: true });
  await expect(row.getByText("✓ Approved")).toBeVisible(); // the card resolves
  await expect(row.getByRole("button", { name: "✓ Approve" })).toHaveCount(0);
  const done = await sheetOf(rafi.api, WEEK);
  expect(done.submission).toMatchObject({ id: sub.id, status: "approved", decidedById: sajol.id });
  expect((await eventsOf(rafi.api, sub.id)).map((e) => e.kind)).toEqual(["approved", "submitted"]);
  expect((await cardsFor(sajolApi, sub.id, "approvals"))[0]!.data!.approval).toMatchObject({ status: "approved", decidedById: sajol.id });
  // Rafi's notification
  const note = (await cardsFor(rafi.api, sub.id)).filter((n) => n.verb === "timesheet_approved");
  expect(note.map((n) => [n.title, n.body])).toEqual([["Timesheet approved: week of 9/21/2026", "Hours signed off"]]);

  // 2: Rafi reloads Timesheets
  const r = await signedInFixed(browser, rafi.acct);
  await r.page.goto("/timesheets");
  await expect(r.page.getByText("Sep 21 – Sep 27")).toBeVisible();
  await expect(r.page.getByText("✓ Approved", { exact: true })).toBeVisible();
  const decidedDay = await r.page.evaluate((iso) => new Date(iso).toLocaleDateString(), done.submission!.decidedAt!);
  await expect(r.page.getByText(`🔒 This week is approved by Sajol on ${decidedDay} and its hours are locked.`)).toBeVisible();
  await expect(r.page.locator("tbody").getByRole("spinbutton")).toHaveCount(0); // read-only cells
  await expect(r.page.getByRole("button", { name: /Submit week|Resubmit week/ })).toHaveCount(0);
  await expect(r.page.locator("tbody").getByRole("row").first()).toContainText("8h");

  // 3: a cell write is refused
  const put = await rafi.api.put("time/timesheet", { data: { projectId: (await sheetOf(rafi.api, WEEK)).rows[0]!.projectId, date: day(WEEK, 2), hours: 1 } });
  expect(put.status()).toBe(403);
  expect(await msg(put)).toBe(LOCKED(WEEK_LABEL));
  expect(await entriesOf(ws.ownerApi, rafi.acct.id)).toEqual(before); // nothing changed
  // control: the week before is still writable
  await cell(rafi.api, (await sheetOf(rafi.api, WEEK)).rows[0]!.projectId, day(PREV_WEEK, 2), 1);
  await r.ctx.close();
  await s.ctx.close();
});

test("TC-92-03 Reject with a note and resubmit", async ({ browser, baseline, caseDrift }) => {
  caseDrift(`${SAJOL_DRIFT} ${POST_DRIFT} Rafi's week is Mon-Thu 8h (32h) so that 'add 2h Fri' is a new Friday cell of 2h. 'Rafi notified Timesheet rejected…' is the title 'Timesheet rejected: week of 9/21/2026'.`);
  const { ws, rafi, riverside, sajol, sajolApi } = await setup(baseline.orgA.id, "Reject Resubmit Co", { days: 4 });
  const sub = await submitWeek(rafi.api, WEEK);
  expect(sub.totalSeconds).toBe(32 * 3600);

  // 1: Sajol opens Rafi's grid and sends it back
  const s = await signedInFixed(browser, sajol);
  await s.page.getByRole("link", { name: "Timesheets" }).click();
  await s.page.getByRole("combobox").filter({ hasText: "My timesheet" }).selectOption({ label: "Rafi" });
  await expect(s.page.getByText("Awaiting your approval")).toBeVisible();
  await s.page.getByRole("button", { name: "✕ Reject" }).click();
  await s.page.getByPlaceholder("What needs fixing?").fill("Friday looks short");
  const [res] = await Promise.all([s.page.waitForResponse(apiCall(`time/timesheet/submissions/${sub.id}/decision`, "POST")), s.page.getByRole("button", { name: "Send back" }).click()]);
  expect([200, 201]).toContain(res.status());
  expect(res.request().postDataJSON()).toEqual({ approve: false, note: "Friday looks short" });
  expect((await sheetOf(rafi.api, WEEK)).submission).toMatchObject({ status: "rejected", note: "Friday looks short", decidedById: sajol.id });
  const told = (await cardsFor(rafi.api, sub.id)).filter((n) => n.verb === "timesheet_rejected");
  expect(told.map((n) => [n.title, n.body])).toEqual([["Timesheet rejected: week of 9/21/2026", "Friday looks short"]]);

  // 2: Rafi sees the red pill, adds 2h on Friday, resubmits
  const r = await signedInFixed(browser, rafi.acct);
  await r.page.goto("/timesheets");
  await expect(r.page.getByText("Sent back: Friday looks short", { exact: true })).toBeVisible();
  const riverRow = r.page.locator("tbody").getByRole("row").filter({ hasText: "Riverside" });
  const friday = riverRow.getByRole("spinbutton").nth(4);
  await expect(friday).toHaveValue("");
  await friday.fill("2");
  const [put] = await Promise.all([r.page.waitForResponse(apiCall("time/timesheet", "PUT")), friday.press("Enter")]);
  expect(put.status()).toBe(200);
  expect(put.request().postDataJSON()).toMatchObject({ projectId: riverside.id, date: "2026-09-25T00:00:00.000Z", hours: 2 });
  await expect(r.page.getByText("34h/40h")).toBeVisible();
  const [again] = await Promise.all([r.page.waitForResponse(apiCall("time/timesheet/submit", "POST")), r.page.getByRole("button", { name: "Resubmit week" }).click()]);
  expect(again.status()).toBe(201);
  expect(await again.json()).toMatchObject({ id: sub.id, status: "submitted", totalSeconds: 34 * 3600 });
  await expect(r.page.getByText("Awaiting approval")).toBeVisible();
  const events = await eventsOf(rafi.api, sub.id);
  expect(events.map((e) => e.kind)).toEqual(["resubmitted", "rejected", "submitted"]);
  // a new card for Sajol: the first one stays resolved, one is pending again
  const cards = await cardsFor(sajolApi, sub.id, "approvals");
  expect(cards.map((c) => c.data!.approval!.status).sort()).toEqual(["pending", "rejected"]);
  expect(cards.find((c) => c.data!.approval!.status === "pending")).toMatchObject({ title: "Timesheet: Rafi - week of 9/21/2026", body: "34h logged" });

  // 3: History, newest first. (T13: the panel does not refetch after a resubmit - its query key is not invalidated - so Rafi reopens the page first.)
  const staleItems = await r.page.getByText("History", { exact: true }).locator("xpath=..").getByRole("listitem").count();
  test.info().annotations.push({ type: "t13-note", description: `History panel right after Resubmit (no reload) showed ${staleItems} of 3 events` });
  await r.page.goto("/timesheets");
  const history = r.page.getByText("History", { exact: true }).locator("xpath=..").getByRole("listitem");
  await expect(history).toHaveCount(3);
  await expect(history.nth(0)).toContainText("Rafi resubmitted");
  await expect(history.nth(1)).toContainText("Sajol sent back");
  await expect(history.nth(1)).toContainText("“Friday looks short”");
  await expect(history.nth(2)).toContainText("Rafi submitted");
  await r.ctx.close();
  await s.ctx.close();
});

test("TC-92-05 Only the approver or an admin can decide", async ({ baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sakif' (not the named approver), admin 'Sajol' (the named approver), members 'Rafi' (submits) and 'Mina', guest 'Nadia'. Step 3's POST answers 201 where the case says 200 (NestJS default, no @HttpCode).");
  const ws = await workspace(baseline.orgA.id, "Decide Scope Co", "Sakif");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const mina = await ws.add("member", "Mina");
  const nadia = await ws.add("guest", "Nadia");
  const riverside = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  await fillWeek(rafi.api, riverside.id, WEEK, 8);
  const sub = await submitWeek(rafi.api, WEEK, sajol.acct.id);
  expect(sub.approverId).toBe(sajol.acct.id);
  const url = `time/timesheet/submissions/${sub.id}/decision`;
  const state = async () => (await sheetOf(sajol.api, WEEK, rafi.acct.id)).submission!;

  // 1: Mina, a plain member who is not the approver
  const byMina = await mina.api.post(url, { data: { approve: true } });
  expect(byMina.status()).toBe(403);
  expect(await msg(byMina)).toBe("Only the approver can decide this timesheet");
  expect(await state()).toMatchObject({ status: "submitted", decidedById: null });
  // 2: Nadia, a guest
  const byNadia = await nadia.api.post(url, { data: { approve: true } });
  expect(byNadia.status()).toBe(403);
  expect(await msg(byNadia)).toBe("Requires role: owner or admin or member");
  expect(await state()).toMatchObject({ status: "submitted", decidedById: null });
  expect((await eventsOf(sajol.api, sub.id)).map((e) => e.kind)).toEqual(["submitted"]);
  // 3: Sakif, the owner who is not the named approver (this is also the positive control: the path works)
  const bySakif = await ws.ownerApi.post(url, { data: { approve: true } });
  expect([200, 201]).toContain(bySakif.status());
  expect(await bySakif.json()).toMatchObject({ id: sub.id, status: "approved", decidedById: ws.owner.id });
  expect(await state()).toMatchObject({ status: "approved", decidedById: ws.owner.id });
});

test("TC-92-07 Submissions and decisions are org-scoped", async ({ baseline }) => {
  const a = await workspace(baseline.orgA.id, "Sub Tenant A", "Sakif");
  const b = await workspace(baseline.orgA.id, "Sub Tenant B", "Omar");
  const sajol = await a.add("admin", "Sajol");
  const rafi = await a.add("member", "Rafi");
  const bob = await b.add("member", "Bob");
  const riverside = await project(a, "Riverside", [{ acct: rafi.acct }]);
  await fillWeek(rafi.api, riverside.id, WEEK, 8);
  const mine = await submitWeek(rafi.api, WEEK, sajol.acct.id); // 4S's own submission: the positive control
  await cell(bob.api, (await codesOf(b.ownerApi)).Admin!.id, day(WEEK, 0), 8);
  const theirs = await submitWeek(bob.api, WEEK);
  expect(theirs.status).toBe("submitted");

  // 1: decide an org B submission
  const decideB = await sajol.api.post(`time/timesheet/submissions/${theirs.id}/decision`, { data: { approve: true } });
  expect(decideB.status()).toBe(404);
  expect(await msg(decideB)).toBe("Submission not found");
  // 2: read its trail
  const eventsB = await sajol.api.get(`time/timesheet/submissions/${theirs.id}/events`);
  expect(eventsB.status()).toBe(404);
  expect(await msg(eventsB)).toBe("Submission not found");
  expect((await eventsOf(sajol.api, mine.id)).map((e) => e.kind)).toEqual(["submitted"]); // control: her own org's trail reads fine
  // 3: pending lists only 4S
  const pending = await json<{ id: string; userId: string }[]>(await sajol.api.get("time/timesheet/pending"), "pending");
  expect(pending.map((p) => p.id)).toEqual([mine.id]);
  expect(pending.map((p) => p.userId)).not.toContain(bob.acct.id);
  // org B's row is unchanged
  expect((await sheetOf(b.ownerApi, WEEK, bob.acct.id)).submission).toMatchObject({ id: theirs.id, status: "submitted", decidedById: null });
  expect((await eventsOf(b.ownerApi, theirs.id)).map((e) => e.kind)).toEqual(["submitted"]);
});

test("TC-92-08 Lock applies to every write path for that person only", async ({ baseline, caseDrift }) => {
  caseDrift("POST /time/start always stamps the server's own clock, so the path 'start a timer' can only be locked by approving the week that holds the server's now; Rafi's real current week is approved too (the 21 Sep week holds the rest of step 1). The refused timer message therefore names that week's Monday. Everything else uses the case's week of 21 Sep. A throwaway workspace: owner 'Sakif', admin 'Sajol', members 'Rafi' and 'Mina'.");
  const ws = await workspace(baseline.orgA.id, "Lock Paths Co", "Sakif");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const mina = await ws.add("member", "Mina");
  const riverside = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: mina.acct }, { acct: sajol.acct }]);
  await fillWeek(rafi.api, riverside.id, WEEK, 8);
  await fillWeek(mina.api, riverside.id, WEEK, 8);
  const thisWeek = realWeek();
  const live = await rafi.api.post("time/entries", { data: { projectId: riverside.id, startedAt: new Date().toISOString(), durationSeconds: 600 } }); // something in the server's current week to submit
  expect(live.status()).toBe(201);
  const rafiEntries = await entriesOf(ws.ownerApi, rafi.acct.id);
  const wed = rafiEntries.find((e) => e.startedAt.startsWith("2026-09-23"))!;
  expect(wed).toBeDefined();
  await decide(sajol.api, (await submitWeek(rafi.api, WEEK)).id, true); // Rafi's week of 21 Sep is approved, Mina's is not
  await decide(sajol.api, (await submitWeek(rafi.api, thisWeek)).id, true);
  const before = await entriesOf(ws.ownerApi, rafi.acct.id);

  const sept = LOCKED(WEEK_LABEL);
  const lockedNow = LOCKED(thisWeek.toLocaleDateString("en-US"));
  // 1: every write path as Rafi
  const start = await rafi.api.post("time/start", { data: { projectId: riverside.id } });
  expect(start.status()).toBe(403);
  expect(await msg(start)).toBe(lockedNow);
  const manual = await rafi.api.post("time/entries", { data: { projectId: riverside.id, startedAt: "2026-09-23T10:00:00.000Z", durationSeconds: 3600 } });
  expect(manual.status()).toBe(403);
  expect(await msg(manual)).toBe(sept);
  const patch = await rafi.api.patch(`time/entries/${wed.id}`, { data: { description: "x" } });
  expect(patch.status()).toBe(403);
  expect(await msg(patch)).toBe(sept);
  const del = await rafi.api.delete(`time/entries/${wed.id}`);
  expect(del.status()).toBe(403);
  expect(await msg(del)).toBe(sept);
  const put = await rafi.api.put("time/timesheet", { data: { projectId: riverside.id, date: "2026-09-23", hours: 1 } });
  expect(put.status()).toBe(403);
  expect(await msg(put)).toBe(sept);
  // 2: an admin is not exempt
  const byAdmin = await sajol.api.patch(`time/entries/${wed.id}`, { data: { description: "admin edit" } });
  expect(byAdmin.status()).toBe(403);
  expect(await msg(byAdmin)).toBe(sept);
  expect(await entriesOf(ws.ownerApi, rafi.acct.id)).toEqual(before); // no row changed
  expect((await json<{ running: boolean }[]>(await ws.ownerApi.get(`time/entries?userId=${rafi.acct.id}`), "entries")).some((e) => e.running)).toBe(false);
  // 3: Mina's own week is unaffected
  const minaPut = await mina.api.put("time/timesheet", { data: { projectId: riverside.id, date: "2026-09-23", hours: 1 } });
  expect(minaPut.status()).toBe(200);
  const minaSheet = await sheetOf(ws.ownerApi, WEEK, mina.acct.id);
  expect(minaSheet.rows.find((r) => r.projectId === riverside.id)!.hours[2]).toBe(1);
  expect(minaSheet.submission).toBeNull();
});
