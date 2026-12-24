import { test, expect } from "../../src/fixtures.js";
import { WEEK, WEEK_LABEL, apiCall, ctxFor, decide, fillWeek, inboxOf, json, msg, project, signedInFixed, submitWeek, tabButton, workspace, sheetOf, type Ws, type Account } from "./helpers.js";

type BoardPerson = { userId: string; name: string; hours: number; expected: number; status: string; submissionId: string | null };
const boardOf = async (api: Ws["ownerApi"]) => json<{ weekStart: string; people: BoardPerson[] }>(await api.get(`time/timesheet/board?week=${WEEK.toISOString()}`), "board");
const POST_DRIFT = "POST answers 201 where the case says 200 (NestJS default, no @HttpCode).";

type Team = { ws: Ws; manager: Account; rafi: Account; mina: Account; zed: Account; tom: Account; riverside: { id: string } };
/** Owner (the manager) plus Rafi 32h (nothing submitted), Mina 40h submitted, Zed 8h submitted then sent back, Tom 0h. */
async function team(orgAId: string, name: string, managerName: string): Promise<Team> {
  const ws = await workspace(orgAId, name, managerName);
  const rafi = await ws.add("member", "Rafi");
  const mina = await ws.add("member", "Mina");
  const zed = await ws.add("member", "Zed");
  const tom = await ws.add("member", "Tom");
  const riverside = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: mina.acct }, { acct: zed.acct }, { acct: tom.acct }]);
  await fillWeek(rafi.api, riverside.id, WEEK, 8, 4);
  await fillWeek(mina.api, riverside.id, WEEK, 8);
  await fillWeek(zed.api, riverside.id, WEEK, 8, 1);
  await submitWeek(mina.api, WEEK);
  await decide(ws.ownerApi, (await submitWeek(zed.api, WEEK)).id, false, "Friday looks short");
  return { ws, manager: ws.owner, rafi: rafi.acct, mina: mina.acct, zed: zed.acct, tom: tom.acct, riverside };
}
const rowOf = (page: import("@playwright/test").Page, name: string) => page.locator("tbody").getByRole("row").filter({ hasText: name });
const openBoard = async (page: import("@playwright/test").Page) => {
  await page.getByRole("link", { name: "Timesheets" }).click();
  await page.getByRole("button", { name: "Team board" }).click();
};

test("TC-97-01 Board shows derived statuses, counts and sorting", async ({ browser, baseline, caseDrift }) => {
  caseDrift("the board lists every active non-guest member, including the manager who opens it, which the case's '5 people' omits; so the manager is the case's 'Sakif' row (40h, approved) and opens the board himself ('Sajol' -> that same person), which keeps the case's five people, counts and order literally. Zed is sent back after submitting 8h; Ann has 8h and is then deactivated; Nadia is a guest.");
  const t = await team(baseline.orgA.id, "Board Status Co", "Sakif");
  await fillWeek(t.ws.ownerApi, t.riverside.id, WEEK, 8);
  await decide(t.ws.ownerApi, (await submitWeek(t.ws.ownerApi, WEEK)).id, true); // Sakif: 40h approved (his own week: he is the only manager)
  const ann = await t.ws.add("member", "Ann");
  await json(await t.ws.ownerApi.post(`projects/${t.riverside.id}/members`, { data: { userIds: [ann.acct.id] } }), "Ann on Riverside"); // members log time only on their projects (TC-84-04)
  await fillWeek(ann.api, t.riverside.id, WEEK, 8, 1);
  await json(await t.ws.ownerApi.post(`members/${ann.acct.id}/deactivate`, { data: {} }), "deactivate Ann");
  await t.ws.add("guest", "Nadia");

  // the API's own view first, so the page below is read against it
  const api = await boardOf(t.ws.ownerApi);
  expect(api.people.map((p) => [p.name, p.status])).toEqual([["Zed", "rejected"], ["Tom", "not_started"], ["Rafi", "in_progress"], ["Mina", "submitted"], ["Sakif", "approved"]]);

  const { page, ctx } = await signedInFixed(browser, t.manager);
  await openBoard(page);
  await expect(page.getByText("1 not started", { exact: true })).toBeVisible();
  await expect(page.getByText("1 in progress", { exact: true })).toBeVisible();
  await expect(page.getByText("1 submitted", { exact: true })).toBeVisible();
  await expect(page.getByText("1 approved", { exact: true })).toBeVisible();
  await expect(page.getByText("1 rejected", { exact: true })).toBeVisible();
  await expect(page.getByText(`5 people · week of ${WEEK_LABEL}`)).toBeVisible();
  const rows = page.locator("tbody").getByRole("row");
  await expect(rows).toHaveCount(5); // Nadia (guest) and Ann (deactivated) are not on it
  const names = ["Zed", "Tom", "Rafi", "Mina", "Sakif"];
  const labels = ["Rejected", "Not started", "In progress", "Submitted", "Approved"];
  for (let i = 0; i < 5; i++) {
    await expect(rows.nth(i)).toContainText(names[i]!);
    await expect(rows.nth(i).getByText(labels[i]!, { exact: true })).toBeVisible();
  }
  await expect(page.locator("tbody")).not.toContainText("Nadia");
  await expect(page.locator("tbody")).not.toContainText("Ann");
  // Rafi: 32h / 40h in amber with an 80% bar; Mina and Sakif: 40h / 40h in green
  const rafi = rowOf(page, "Rafi");
  await expect(rafi.getByText("32h / 40h")).toHaveCSS("color", "rgb(146, 64, 14)");
  await expect(rafi.locator('[style*="width: 80%"]')).toHaveCount(1);
  for (const n of ["Mina", "Sakif"]) {
    await expect(rowOf(page, n).getByText("40h / 40h")).toHaveCSS("color", "rgb(21, 128, 61)");
    await expect(rowOf(page, n).locator('[style*="width: 100%"]')).toHaveCount(1);
  }
  await ctx.close();
});

test("TC-97-02 Nudge one person", async ({ browser, baseline, caseDrift }) => {
  caseDrift(`Sajol (admin) is the throwaway workspace's owner, renamed Sajol. ${POST_DRIFT}`);
  const t = await team(baseline.orgA.id, "Board Nudge Co", "Sajol");
  const before = (await inboxOf(await ctxFor(t.rafi, t.ws.orgId))).filter((n) => n.verb === "timesheet_reminder");
  expect(before).toHaveLength(0);

  const { page, ctx } = await signedInFixed(browser, t.manager);
  await openBoard(page);
  const rafiRow = rowOf(page, "Rafi");
  await expect(rafiRow.getByText("32h / 40h")).toBeVisible();
  const [res] = await Promise.all([page.waitForResponse(apiCall("time/timesheet/board/nudge", "POST")), rafiRow.getByRole("button", { name: "Nudge", exact: true }).click()]);
  expect([200, 201]).toContain(res.status());
  expect(res.request().postDataJSON()).toMatchObject({ userId: t.rafi.id });
  expect(await res.json()).toEqual({ nudged: t.rafi.id });
  await expect(rafiRow.getByRole("button", { name: "Nudged ✓" })).toBeDisabled();
  await expect(rowOf(page, "Tom").getByRole("button", { name: "Nudge", exact: true })).toBeEnabled(); // control: only Rafi was nudged
  // Rafi's notification
  const rafiApi = await ctxFor(t.rafi, t.ws.orgId);
  const got = (await inboxOf(rafiApi)).filter((n) => n.verb === "timesheet_reminder");
  expect(got.map((n) => [n.title, n.body, n.data?.link])).toEqual([["Sajol is waiting on your timesheet", `Week of ${WEEK_LABEL}: 32h of 40h logged (8h to go) - please submit it`, "/timesheets"]]);
  const tomApi = await ctxFor(t.tom, t.ws.orgId);
  expect((await inboxOf(tomApi)).filter((n) => n.verb === "timesheet_reminder")).toHaveLength(0);
  await ctx.close();
});

test("TC-97-04 Approve and Review from the board", async ({ browser, baseline, caseDrift }) => {
  caseDrift(`Sajol (admin) is the throwaway workspace's owner, renamed Sajol. Zed is the 'another submitted row' (he submits 8h; no one sends him back here). ${POST_DRIFT}`);
  const t = await team(baseline.orgA.id, "Board Decide Co", "Sajol");
  // Zed was sent back by the arrangement; he resubmits so that two rows are submitted
  await json(await (await ctxFor(t.zed, t.ws.orgId)).post("time/timesheet/submit", { data: { week: WEEK.toISOString() } }), "Zed resubmits");
  const board = await boardOf(t.ws.ownerApi);
  expect(board.people.filter((p) => p.status === "submitted").map((p) => p.name).sort()).toEqual(["Mina", "Zed"]);
  const minaSub = board.people.find((p) => p.name === "Mina")!.submissionId!;

  const { page, ctx } = await signedInFixed(browser, t.manager);
  await openBoard(page);
  await expect(page.getByText("2 submitted", { exact: true })).toBeVisible();
  // 1: Approve Mina
  const [res] = await Promise.all([page.waitForResponse(apiCall(`time/timesheet/submissions/${minaSub}/decision`, "POST")), rowOf(page, "Mina").getByRole("button", { name: "Approve", exact: true }).click()]);
  expect([200, 201]).toContain(res.status());
  expect(res.request().postDataJSON()).toEqual({ approve: true });
  await expect(rowOf(page, "Mina").getByText("Approved", { exact: true })).toBeVisible();
  await expect(rowOf(page, "Mina").getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
  await expect(page.getByText("1 submitted", { exact: true })).toBeVisible();
  await expect(page.getByText("1 approved", { exact: true })).toBeVisible();
  expect((await sheetOf(t.ws.ownerApi, WEEK, t.mina.id)).submission).toMatchObject({ status: "approved", decidedById: t.manager.id });
  const minaApi = await ctxFor(t.mina, t.ws.orgId);
  expect((await inboxOf(minaApi)).filter((n) => n.verb === "timesheet_approved").map((n) => n.title)).toEqual(["Timesheet approved: week of 9/21/2026"]);
  // 2: Review Zed
  await rowOf(page, "Zed").getByRole("button", { name: "Review", exact: true }).click();
  await expect(page.getByRole("button", { name: "← Back to grid" })).toHaveCount(0); // the board is closed
  await expect(page.getByRole("button", { name: "Team board" })).toBeVisible();
  const who = page.getByRole("combobox").filter({ has: page.getByRole("option", { name: "My timesheet" }) });
  await expect(who).toHaveValue(t.zed.id); // the header select shows Zed
  await expect(who.locator("option:checked")).toHaveText("Zed");
  await expect(page.getByText("Awaiting your approval")).toBeVisible(); // ApproveControls
  await expect(page.getByRole("button", { name: "✓ Approve" })).toBeVisible();
  await expect(page.getByRole("button", { name: "✕ Reject" })).toBeVisible();
  await ctx.close();
});

test("TC-97-05 Members and guests cannot access the board or nudge", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sajol' (positive control), members 'Rafi' and 'Mina', guest 'Nadia'.");
  const ws = await workspace(baseline.orgA.id, "Board Rbac Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const mina = await ws.add("member", "Mina");
  const nadia = await ws.add("guest", "Nadia");
  const riverside = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: mina.acct }]);
  await fillWeek(mina.api, riverside.id, WEEK, 8);
  const refused = "Requires role: owner or admin";

  // control: the manager reads the board and could nudge
  expect((await boardOf(ws.ownerApi)).people.map((p) => p.name).sort()).toEqual(["Mina", "Rafi", "Sajol"]);
  // 1: Rafi has no toggle
  const { page, ctx } = await signedInFixed(browser, rafi.acct);
  await page.getByRole("link", { name: "Timesheets" }).click();
  await expect(page.getByText("Sep 21 – Sep 27")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Timesheets" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Team board" })).toHaveCount(0);
  await ctx.close();
  // 2-4: the API refuses
  const get = await rafi.api.get(`time/timesheet/board?week=${WEEK.toISOString()}`);
  expect(get.status()).toBe(403);
  expect(await msg(get)).toBe(refused);
  const nudge = await rafi.api.post("time/timesheet/board/nudge", { data: { userId: mina.acct.id, week: WEEK.toISOString() } });
  expect(nudge.status()).toBe(403);
  expect(await msg(nudge)).toBe(refused);
  const guest = await nadia.api.get(`time/timesheet/board?week=${WEEK.toISOString()}`);
  expect(guest.status()).toBe(403);
  expect(await msg(guest)).toBe(refused);
  // nothing was sent to Mina
  expect((await inboxOf(mina.api)).filter((n) => n.verb === "timesheet_reminder")).toHaveLength(0);
});

test("TC-97-06 Board and nudges are org-scoped", async ({ baseline }) => {
  const a = await workspace(baseline.orgA.id, "Board Tenant A", "Sakif");
  const b = await workspace(baseline.orgA.id, "Board Tenant B", "Omar");
  const sajol = await a.add("admin", "Sajol");
  const rafi = await a.add("member", "Rafi");
  const bob = await b.add("member", "Bob");

  // 1: only 4S members
  const people = (await boardOf(sajol.api)).people;
  expect(people.map((p) => p.userId).sort()).toEqual([a.owner.id, sajol.acct.id, rafi.acct.id].sort());
  expect(people.map((p) => p.userId)).not.toContain(bob.acct.id);
  // control: a 4S member can be nudged
  const ok = await sajol.api.post("time/timesheet/board/nudge", { data: { userId: rafi.acct.id, week: WEEK.toISOString() } });
  expect([200, 201]).toContain(ok.status());
  expect((await inboxOf(rafi.api)).filter((n) => n.verb === "timesheet_reminder")).toHaveLength(1);
  // 2: an org B member cannot
  const nudge = await sajol.api.post("time/timesheet/board/nudge", { data: { userId: bob.acct.id, week: WEEK.toISOString() } });
  expect(nudge.status()).toBe(404);
  expect(await msg(nudge)).toBe("That person isn't on the board");
  expect((await inboxOf(bob.api)).filter((n) => n.verb === "timesheet_reminder")).toHaveLength(0);
  expect((await inboxOf(b.ownerApi)).filter((n) => n.verb === "timesheet_reminder")).toHaveLength(0);
});
