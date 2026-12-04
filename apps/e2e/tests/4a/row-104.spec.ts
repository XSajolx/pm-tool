import { test, expect } from "../../src/fixtures.js";
import { FIXED_NOW, POST_DRIFT, PREV_WEEK, WEEK, WEEK_LABEL, apiCall, approvals, cardsFor, cell, day, eventsOf, inboxOf, json, mkMilestone, msg, openDashboards, pendingOf, project, sheetOf, signedIn, submitWeek, workspace } from "./helpers.js";
import { signedInFixed } from "../3a/helpers.js";

const NOTHING = "Nothing waiting on you. 🎉";
const rows = (page: Parameters<typeof approvals>[0]) => approvals(page).getByRole("listitem");

test("TC-104-01 Widget lists timesheets first then inbox approvals with a correct badge", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("a throwaway workspace whose owner is 'Sajol' (the approver); members 'Rafi' and 'Tania' submit the two timesheets (Rafi first, for the later week 21-27 Sep; Tania second, for 14-20 Sep, so 'oldest submitted first' is not the same as 'earliest week') and ask for the doc review and the milestone sign-off. A second doc was reviewed and approved by Sajol: its card is the 'already approved' one. The case does not say which of the doc review and the sign-off was requested first, and the inbox lists newest first, so the test requires the two timesheets first (in submitted order) and then exactly one 'Doc review' and one 'Milestone sign-off' row, without fixing the order between those two (the order seen is recorded as a note).");
  const tag = uid();
  const ws = await workspace(baseline.orgA.id, "Approvals Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const tania = await ws.add("member", "Tania");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: tania.acct }]);
  await cell(rafi.api, p.id, day(WEEK, 0), 8);
  await cell(tania.api, p.id, day(PREV_WEEK, 0), 8);
  await submitWeek(rafi.api, WEEK, ws.owner.id);
  await submitWeek(tania.api, PREV_WEEK, ws.owner.id);
  const pending = await json<{ id: string }>(await rafi.api.post("documents", { data: { title: `Pending doc ${tag}`, projectId: p.id } }), "doc");
  await json(await rafi.api.post(`documents/${pending.id}/review`, { data: { approverId: ws.owner.id } }), "request review");
  const done = await json<{ id: string }>(await rafi.api.post("documents", { data: { title: `Approved doc ${tag}`, projectId: p.id } }), "doc");
  await json(await rafi.api.post(`documents/${done.id}/review`, { data: { approverId: ws.owner.id } }), "request review");
  await json(await ws.ownerApi.post(`documents/${done.id}/review/decision`, { data: { approve: true } }), "approve doc");
  const ms = await mkMilestone(ws.ownerApi, p.id, `Sign me ${tag}`);
  await json(await rafi.api.post(`milestones/${ms.id}/signoff`, { data: { approverId: ws.owner.id } }), "request sign-off");
  // the inbox of Sajol: the approved card exists and is approved, the pending ones are pending
  const cards = await inboxOf(ws.ownerApi, "approvals");
  expect(cards.find((c) => c.entityId === done.id)!.data!.approval!.status).toBe("approved");
  expect(cards.find((c) => c.entityId === pending.id)!.data!.approval!.status).toBe("pending");
  expect(cards.find((c) => c.entityId === ms.id)!.data!.approval!.status).toBe("pending");

  const { page, ctx } = await signedIn(browser, ws.owner);
  await openDashboards(page);
  const widget = approvals(page);
  await expect(widget.getByText("4", { exact: true })).toBeVisible(); // the badge
  const list = rows(page);
  await expect(list).toHaveCount(4);
  // two timesheet rows, oldest submitted first (Rafi's, then Tania's)
  await expect(list.nth(0)).toContainText("Rafi");
  await expect(list.nth(0)).toContainText("timesheet Sep 21 – Sep 27");
  await expect(list.nth(1)).toContainText("Tania");
  await expect(list.nth(1)).toContainText("timesheet Sep 14 – Sep 20");
  // then the inbox approvals
  const kinds = await Promise.all([list.nth(2).innerText(), list.nth(3).innerText()]);
  expect(kinds.filter((t) => /doc review/i.test(t) && t.includes(`Review requested: Pending doc ${tag}`))).toHaveLength(1);
  expect(kinds.filter((t) => /milestone sign-off/i.test(t) && t.includes(`Sign-off requested: Sign me ${tag}`))).toHaveLength(1);
  test.info().annotations.push({ type: "note", description: `row order after the two timesheets: ${/doc review/i.test(kinds[0]!) ? "Doc review, Milestone sign-off" : "Milestone sign-off, Doc review"} (the inbox lists newest first; the doc review was requested before the sign-off)` });
  await expect(widget.getByText(`Approved doc ${tag}`)).toHaveCount(0);
  // every row has the two decision buttons
  await expect(widget.getByRole("button", { name: "✓ Approve" })).toHaveCount(4);
  await ctx.close();
});

test("TC-104-02 Approve a timesheet from the widget", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace whose owner is 'Sajol' (the approver); Rafi's week 21-27 Sep holds 38h30m (8+8+8+8+6.5) and Tania's week 14-20 Sep is a second pending sheet so the badge goes 2 -> 1 instead of disappearing. The dates are Rafi's own week of the case (the Timesheets page runs on a clock pinned to Wed 23 Sep 2026). " + POST_DRIFT + " The server prints the week as 9/21/2026 (machine zone at or east of UTC).");
  const ws = await workspace(baseline.orgA.id, "Approve Widget Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const tania = await ws.add("member", "Tania");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: tania.acct }]);
  for (const [i, h] of [8, 8, 8, 8, 6.5].entries()) await cell(rafi.api, p.id, day(WEEK, i), h);
  await cell(tania.api, p.id, day(PREV_WEEK, 0), 8);
  const sheet = await submitWeek(rafi.api, WEEK, ws.owner.id);
  expect(sheet.totalSeconds).toBe(38.5 * 3600);
  await submitWeek(tania.api, PREV_WEEK, ws.owner.id);
  // the approval card for the sheet sits in Sajol's inbox, pending and unread
  const before = await cardsFor(ws.ownerApi, sheet.id);
  expect(before).toHaveLength(1);
  expect(before[0]!.data!.approval!.status).toBe("pending");
  expect(before[0]!.readAt).toBeNull();

  const s = await signedIn(browser, ws.owner);
  await openDashboards(s.page);
  const widget = approvals(s.page);
  await expect(widget.getByText("2", { exact: true })).toBeVisible();
  const row = rows(s.page).filter({ hasText: "Rafi" });
  await expect(row).toContainText("38h 30m of 40h");
  const [res] = await Promise.all([s.page.waitForResponse(apiCall(`time/timesheet/submissions/${sheet.id}/decision`, "POST")), row.getByRole("button", { name: "✓ Approve" }).click()]);
  expect([200, 201]).toContain(res.status());
  expect(res.request().postDataJSON()).toEqual({ approve: true });
  await expect(rows(s.page).filter({ hasText: "Rafi" })).toHaveCount(0);
  await expect(widget.getByText("1", { exact: true })).toBeVisible(); // badge decremented
  await expect(widget.getByText("2", { exact: true })).toHaveCount(0);
  await expect(rows(s.page)).toHaveCount(1);
  await expect(rows(s.page).first()).toContainText("Tania");

  // /timesheets (Rafi's own page, on the pinned week 21-27 Sep): Approved by Sajol
  const r = await signedInFixed(browser, rafi.acct, { pin: FIXED_NOW });
  await r.page.getByRole("link", { name: "Timesheets" }).click();
  await expect(r.page.getByText("✓ Approved")).toBeVisible();
  await expect(r.page.getByText(/This week is approved by Sajol/)).toBeVisible();
  const approved = await sheetOf(rafi.api, WEEK);
  expect(approved.submission).toMatchObject({ id: sheet.id, status: "approved", decidedById: ws.owner.id });
  expect(approved.submission!.decidedBy).toMatchObject({ id: ws.owner.id, name: "Sajol" });
  // Rafi's inbox: "Timesheet approved: week of 9/21/2026", "Hours signed off"
  const told = (await cardsFor(rafi.api, sheet.id)).filter((n) => n.verb === "timesheet_approved");
  expect(told.map((n) => [n.title, n.body])).toEqual([[`Timesheet approved: week of ${WEEK_LABEL}`, "Hours signed off"]]);
  // the event log has the approval, by Sajol
  const events = await eventsOf(ws.ownerApi, sheet.id);
  expect(events.map((e) => e.kind).sort()).toEqual(["approved", "submitted"]); // the log lists newest first
  expect(events.find((e) => e.kind === "approved")!.actor).toMatchObject({ id: ws.owner.id, name: "Sajol" });
  // the approval card flipped to approved and was marked read
  const after = await cardsFor(ws.ownerApi, sheet.id, "all");
  const card = after.find((n) => n.data?.approval);
  expect(card!.data!.approval).toMatchObject({ kind: "timesheet", status: "approved", decidedById: ws.owner.id });
  expect(card!.readAt).not.toBeNull();
  await s.ctx.close();
  await r.ctx.close();
});

test("TC-104-09 Approver scoping and decision rights", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'Sajol' and 'Mina' are plain workspace MEMBERS here (S1's and S2's named approvers): the baseline Sajol and Mina are workspace admins, and the product lets every admin see and decide every submitted sheet (time.service.ts pendingSubmissions / decideTimesheet: `admin ? all : approverId = me`), so the case's 'Sajol sees only S1' can only hold for an approver who is not an admin. 'Sakif' is the owner of the workspace. S1 is Karim's sheet for 21-27 Sep, S2 is Tania's for 14-20 Sep. The step-1 refusal is read first on S2, then Sajol's own decision on S1 is the positive control (made last, so step 3 can still see both). " + POST_DRIFT);
  const ws = await workspace(baseline.orgA.id, "Approver Scope Co", "Sakif");
  const sajol = await ws.add("member", "Sajol");
  const mina = await ws.add("member", "Mina");
  const rafi = await ws.add("member", "Rafi");
  const karim = await ws.add("member", "Karim");
  const tania = await ws.add("member", "Tania");
  const p = await project(ws, "Riverside", [{ acct: karim.acct }, { acct: tania.acct }, { acct: sajol.acct }, { acct: mina.acct }, { acct: rafi.acct }]);
  await cell(karim.api, p.id, day(WEEK, 0), 8);
  await cell(tania.api, p.id, day(PREV_WEEK, 0), 8);
  const s1 = await submitWeek(karim.api, WEEK, sajol.acct.id);
  const s2 = await submitWeek(tania.api, PREV_WEEK, mina.acct.id);
  const DENY = "Only the approver can decide this timesheet";

  // 1: Sajol sees S1 only; deciding S2 is refused
  expect((await pendingOf(sajol.api)).map((x) => x.id)).toEqual([s1.id]);
  const no1 = await sajol.api.post(`time/timesheet/submissions/${s2.id}/decision`, { data: { approve: true } });
  expect(no1.status()).toBe(403);
  expect(await msg(no1)).toBe(DENY);
  // 2: Rafi sees nothing and cannot decide S1
  expect(await pendingOf(rafi.api)).toEqual([]);
  const r = await signedIn(browser, rafi.acct);
  await openDashboards(r.page);
  await expect(approvals(r.page).getByText(NOTHING)).toBeVisible();
  await expect(approvals(r.page).getByRole("button", { name: "✓ Approve" })).toHaveCount(0);
  const no2 = await rafi.api.post(`time/timesheet/submissions/${s1.id}/decision`, { data: { approve: true } });
  expect(no2.status()).toBe(403);
  expect(await msg(no2)).toBe(DENY);
  // nothing changed so far: both sheets still wait
  expect((await pendingOf(ws.ownerApi)).map((x) => x.id).sort()).toEqual([s1.id, s2.id].sort());
  // 3: the owner sees both and may decide S2
  const yes = await ws.ownerApi.post(`time/timesheet/submissions/${s2.id}/decision`, { data: { approve: true } });
  expect([200, 201]).toContain(yes.status());
  expect(((await yes.json()) as { status: string; decidedById: string }).status).toBe("approved");
  expect((await sheetOf(ws.ownerApi, PREV_WEEK, tania.acct.id)).submission).toMatchObject({ id: s2.id, status: "approved", decidedById: ws.owner.id });
  expect((await sheetOf(ws.ownerApi, WEEK, karim.acct.id)).submission).toMatchObject({ id: s1.id, status: "submitted", decidedById: null });
  // positive control: the named approver can decide his own sheet
  const own = await sajol.api.post(`time/timesheet/submissions/${s1.id}/decision`, { data: { approve: true } });
  expect([200, 201]).toContain(own.status());
  expect((await sheetOf(ws.ownerApi, WEEK, karim.acct.id)).submission).toMatchObject({ id: s1.id, status: "approved", decidedById: sajol.acct.id });
  await r.ctx.close();
});

test("TC-104-11 Cross-organization submission and notification ids are rejected", async ({ browser, baseline, caseDrift }) => {
  caseDrift("Org A and Org B are two throwaway workspaces ('Sakif' owns the first, 'Omar' the second); Org B's member 'Zed' submitted a week to Omar, so the submission id is Zed's sheet and the notification id is Omar's approval card for it. Rafi's own sheet in Org A is the positive control (decided through the same card route). " + POST_DRIFT);
  const a = await workspace(baseline.orgA.id, "Approvals Tenant A", "Sakif");
  const b = await workspace(baseline.orgA.id, "Approvals Tenant B", "Omar");
  const rafi = await a.add("member", "Rafi");
  const zed = await b.add("member", "Zed");
  const pa = await project(a, "Riverside", [{ acct: rafi.acct }]);
  const pb = await project(b, "Zed Project", [{ acct: zed.acct }]);
  await cell(rafi.api, pa.id, day(WEEK, 0), 8);
  await cell(zed.api, pb.id, day(WEEK, 0), 8);
  const mine = await submitWeek(rafi.api, WEEK, a.owner.id);
  const theirs = await submitWeek(zed.api, WEEK, b.owner.id);
  const theirCard = (await cardsFor(b.ownerApi, theirs.id, "approvals"))[0]!;
  expect(theirCard.data!.approval!.status).toBe("pending");
  const myCard = (await cardsFor(a.ownerApi, mine.id, "approvals"))[0]!;

  // 1, 2
  const d1 = await a.ownerApi.post(`time/timesheet/submissions/${theirs.id}/decision`, { data: { approve: true } });
  expect(d1.status()).toBe(404);
  expect(await msg(d1)).toBe("Submission not found");
  const d2 = await a.ownerApi.post(`notifications/${theirCard.id}/decide`, { data: { approve: true } });
  expect(d2.status()).toBe(404);
  expect(await msg(d2)).toBe("No approval on this notification");
  // Org B is unchanged
  const stillPending = await pendingOf(b.ownerApi);
  expect(stillPending.map((x) => x.id)).toEqual([theirs.id]);
  expect((await cardsFor(b.ownerApi, theirs.id, "approvals"))[0]!.data!.approval!.status).toBe("pending");
  expect((await sheetOf(b.ownerApi, WEEK, zed.acct.id)).submission).toMatchObject({ id: theirs.id, status: "submitted" });
  // no Org B row in Org A's widget; Org A's own sheet is there
  const s = await signedIn(browser, a.owner);
  await openDashboards(s.page);
  await expect(rows(s.page)).toHaveCount(1);
  await expect(rows(s.page).first()).toContainText("Rafi");
  await expect(approvals(s.page).getByText("Zed")).toHaveCount(0);
  expect(JSON.stringify(await pendingOf(a.ownerApi))).not.toContain("Zed");
  // positive control: the same card route decides an Org A card
  const ok = await a.ownerApi.post(`notifications/${myCard.id}/decide`, { data: { approve: true } });
  expect([200, 201]).toContain(ok.status());
  expect((await sheetOf(a.ownerApi, WEEK, rafi.acct.id)).submission).toMatchObject({ id: mine.id, status: "approved" });
  await s.ctx.close();
});
