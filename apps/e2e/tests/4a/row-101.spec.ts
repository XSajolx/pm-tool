import type { Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ADMIN, POST_DRIFT, midnight, milestonesOf, mkMilestone, msg, project, shortDate, signedIn, timeline, utcDay, withSql, workspace } from "./helpers.js";

/** A throwaway workspace: owner 'Sakif', 'Sajol' (plain member, lead of the project) and 'Rafi' (member, contributor) on project Riverside. */
async function riverside(orgAId: string, name: string, extra: Record<string, unknown> = {}) {
  const ws = await workspace(orgAId, name, "Sakif");
  const sajol = await ws.add("member", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: sajol.acct, role: "lead" }, { acct: rafi.acct }], { leadId: sajol.acct.id, ...extra });
  return { ws, sajol, rafi, p };
}
/** A row of the Milestones list (the activity feed also has list items that name the milestone; only these hold a "reached" checkbox). */
const listRow = (page: Page, name: string) => page.getByRole("listitem").filter({ hasText: name }).filter({ has: page.getByRole("checkbox") });

test("TC-101-01 Timeline renders dated milestones sorted with target markers, today line and legend", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("the case's calendar dates (Sep 10, Sep 30, Oct 20) are replaced by dates relative to the run's own UTC day (A = today-20d, B = today+20d, D = today+50d) because the timeline draws its today line from Date.now(), which the suite's browser pin does not move; the milestones are created D, A, C, B so the sort is not an accident of insertion order. POST answers 201 (NestJS default). The 'dashed vertical line' is one dashed segment per timeline row (three rows, all at the same x).");
  const tag = uid();
  const { ws, p } = await riverside(baseline.orgA.id, "Timeline Co");
  const names = { A: `A-${tag}`, B: `B-${tag}`, C: `C-${tag}`, D: `D-${tag}` };
  const dayA = utcDay(-20), dayB = utcDay(20), dayD = utcDay(50);
  await mkMilestone(ws.ownerApi, p.id, names.D, { targetDate: midnight(dayD) });
  await mkMilestone(ws.ownerApi, p.id, names.A, { targetDate: midnight(dayA) });
  await mkMilestone(ws.ownerApi, p.id, names.C);
  await mkMilestone(ws.ownerApi, p.id, names.B, { targetDate: midnight(dayB) });

  const { page, ctx } = await signedIn(browser, ws.owner);
  await page.goto(`/projects/${p.id}`);
  const tl = timeline(page);
  await tl.scrollIntoViewIfNeeded();
  await expect(tl).toBeVisible();

  // header
  await expect(page.getByText("0/4 reached")).toBeVisible();
  // three rows A, B, D in that order; C is absent from the chart but present in the list
  for (const n of [names.A, names.B, names.D]) await expect(tl.getByText(n, { exact: true })).toHaveCount(1);
  await expect(tl.getByText(names.C, { exact: true })).toHaveCount(0);
  const ys = await Promise.all([names.A, names.B, names.D].map(async (n) => (await tl.getByText(n, { exact: true }).boundingBox())!.y));
  expect(ys[0]!).toBeLessThan(ys[1]!);
  expect(ys[1]!).toBeLessThan(ys[2]!);
  const c = listRow(page, names.C);
  await expect(c).toHaveCount(1);
  await expect(c).toContainText("No target date");
  for (const n of [names.A, names.B, names.D]) await expect(listRow(page, n)).toHaveCount(1);
  // a hollow diamond per target, titled "Target <date>" (each date once, none for C)
  for (const d of [dayA, dayB, dayD]) await expect(tl.getByTitle(`Target ${shortDate(midnight(d))}`)).toHaveCount(1);
  expect(await tl.locator("[title^='Target ']").count()).toBe(3);
  // the diamonds are in date order left to right
  const xs = await Promise.all([dayA, dayB, dayD].map(async (d) => (await tl.getByTitle(`Target ${shortDate(midnight(d))}`).boundingBox())!.x));
  expect(xs[0]!).toBeLessThan(xs[1]!);
  expect(xs[1]!).toBeLessThan(xs[2]!);
  // a dashed vertical line at today: one segment per row, all at one x, and the diamond of B (after today) is to its right while A's (before) is to its left
  const dashed = tl.locator("div[class*='border-dashed']");
  await expect(dashed).toHaveCount(3);
  const dashX = await Promise.all([0, 1, 2].map(async (i) => (await dashed.nth(i).boundingBox())!.x));
  expect(new Set(dashX.map((x) => Math.round(x))).size).toBe(1);
  expect(xs[0]!).toBeLessThan(dashX[0]!);
  expect(xs[1]!).toBeGreaterThan(dashX[0]!);
  // month ticks along the top: every month that starts between A and D has a tick
  const monthStarts: string[] = [];
  for (let d = new Date(`${dayA}T00:00:00.000Z`); d.getTime() <= new Date(`${dayD}T00:00:00.000Z`).getTime(); d = new Date(d.getTime() + 86_400_000)) {
    if (d.getUTCDate() === 1) monthStarts.push(d.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }));
  }
  expect(monthStarts.length).toBeGreaterThanOrEqual(2);
  const axis = tl.locator("div").filter({ hasText: /^Timeline/ }).first();
  await expect(axis).toBeVisible();
  for (const m of monthStarts) await expect(tl.getByText(new RegExp(`^${m}$`)).first()).toBeVisible();
  // legend: five items
  const legend = tl.locator("xpath=./div[last()]/span");
  await expect(legend).toHaveCount(5);
  await expect(legend).toHaveText(["target", "reached", "slipped", "past target, not reached", "today"]);
  await ctx.close();
});

test("TC-101-09 Contributor is read-only in UI and API", async ({ browser, baseline, uid, finding, caseDrift }) => {
  finding("PATCH /milestones/:id as a project contributor (Rafi, workspace member) is not refused: the handler checks only the organization (milestones.controller.ts update() has no assertCanManage), so the contributor can set reachedAt on a milestone (and rename it, change its date) - the case's own note calls a 200 here a defect.");
  caseDrift("'Sajol' is a plain workspace member made project lead in a throwaway workspace (the baseline Sajol is a workspace admin, and an admin may delete, so the case's 'Sajol: DELETE -> 403' only holds for a lead who is not an admin). Step 4's refusal is the role guard's own message 'Requires role: owner or admin'. " + POST_DRIFT);
  const tag = uid();
  const { ws, sajol, rafi, p } = await riverside(baseline.orgA.id, "Milestone RBAC Co");
  const visible = await mkMilestone(sajol.api, p.id, `Shown-${tag}`, { targetDate: midnight(utcDay(15)), clientVisible: true });
  const hidden = await mkMilestone(sajol.api, p.id, `Hidden-${tag}`, { targetDate: midnight(utcDay(25)) });
  const toReach = await mkMilestone(sajol.api, p.id, `Reach-${tag}`);
  const toDelete = await mkMilestone(sajol.api, p.id, `Delete-${tag}`);

  // 1: Rafi's Milestones block is read-only ...
  const r = await signedIn(browser, rafi.acct);
  await r.page.goto(`/projects/${p.id}`);
  await expect(r.page.getByText("0/4 reached")).toBeVisible();
  const boxes = r.page.getByRole("checkbox");
  await expect(boxes).toHaveCount(4); // one "reached" checkbox per milestone, nothing else
  for (let i = 0; i < 4; i++) await expect(boxes.nth(i)).toBeDisabled();
  await expect(r.page.getByTitle("Target date")).toHaveCount(0);
  await expect(r.page.getByLabel("Client-visible")).toHaveCount(0);
  for (const m of [visible, hidden, toReach, toDelete]) await expect(listRow(r.page, m.name).getByRole("button", { name: "Remove" })).toHaveCount(0);
  await expect(r.page.getByPlaceholder("Milestone name (e.g. Design sign-off)")).toHaveCount(0);
  await expect(r.page.getByRole("button", { name: "Add milestone" })).toHaveCount(0);
  // ... and a "Client-visible" pill marks only the visible one
  await expect(listRow(r.page, visible.name).getByText("Client-visible", { exact: true })).toHaveCount(1);
  await expect(listRow(r.page, hidden.name).getByText("Client-visible", { exact: true })).toHaveCount(0);
  // positive control: the lead's page has the controls
  const s = await signedIn(browser, sajol.acct);
  await s.page.goto(`/projects/${p.id}`);
  await expect(s.page.getByTitle("Target date").first()).toBeVisible();
  for (const m of [visible, hidden, toReach, toDelete]) await expect(listRow(s.page, m.name).getByRole("button", { name: "Remove" })).toHaveCount(1);
  await expect(s.page.getByRole("button", { name: "Add milestone" })).toBeVisible();
  await expect(s.page.getByRole("checkbox").first()).toBeEnabled();

  // 2: POST as Rafi
  const before = await milestonesOf(ws.ownerApi, p.id);
  const post = await rafi.api.post(`projects/${p.id}/milestones`, { data: { name: "X" } });
  expect(post.status()).toBe(403);
  expect(await msg(post)).toBe("Only the project lead can do that");
  // 3: PATCH reachedAt as Rafi (expected 403)
  const reachedAt = new Date().toISOString();
  const patch = await rafi.api.patch(`milestones/${toReach.id}`, { data: { reachedAt } });
  expect.soft(patch.status(), "PATCH /milestones/:id as a contributor").toBe(403);
  // 4: DELETE as Rafi
  const del = await rafi.api.delete(`milestones/${toDelete.id}`);
  expect(del.status()).toBe(403);
  expect(await msg(del)).toBe(MESSAGE_403_ADMIN);
  // read back as the owner: no X, the delete target is there, and (expected) the milestone was not reached
  const after = await milestonesOf(ws.ownerApi, p.id);
  expect(after.map((m) => m.name).sort()).toEqual(before.map((m) => m.name).sort());
  expect(after.find((m) => m.id === toDelete.id)).toBeTruthy();
  expect.soft(after.find((m) => m.id === toReach.id)!.reachedAt, "milestone reachedAt after the contributor's PATCH").toBeNull();

  // 5: the same three as Sajol (lead)
  const post2 = await sajol.api.post(`projects/${p.id}/milestones`, { data: { name: "X" } });
  expect(post2.status()).toBe(201);
  const created = (await post2.json()) as { id: string };
  const patch2 = await sajol.api.patch(`milestones/${toReach.id}`, { data: { reachedAt } });
  expect(patch2.status()).toBe(200);
  expect(((await patch2.json()) as { reachedAt: string }).reachedAt).toBe(reachedAt);
  const del2 = await sajol.api.delete(`milestones/${toDelete.id}`);
  expect(del2.status()).toBe(403);
  expect(await msg(del2)).toBe(MESSAGE_403_ADMIN);
  const final = await milestonesOf(ws.ownerApi, p.id);
  expect(final.some((m) => m.id === created.id && m.name === "X")).toBe(true);
  expect(final.find((m) => m.id === toReach.id)!.reachedAt).toBe(reachedAt);
  expect(final.some((m) => m.id === toDelete.id)).toBe(true);
  // admin control: only the owner can delete
  expect((await ws.ownerApi.delete(`milestones/${toDelete.id}`)).status()).toBe(200);
  expect((await milestonesOf(ws.ownerApi, p.id)).some((m) => m.id === toDelete.id)).toBe(false);
  await r.ctx.close();
  await s.ctx.close();
});

test("TC-101-10 Milestones of another organization are unreachable", async ({ browser, baseline, uid, finding, caseDrift }) => {
  finding("GET /milestones/:id/activity for another organization's milestone answers 200 with an empty list, not 404 'Milestone not found': milestones.service.ts activityFor() (line 271) only filters the audit rows by organization and never loads the milestone, so the case's 'All calls 404' fails for this one call (PATCH and POST signoff do answer 404; no Org B data is returned).");
  caseDrift("'Org B' is a second throwaway workspace (owner 'Omar'); 'Sakif (Org A)' is the first workspace's owner. The Org B milestone id is made through its owner's API. POST /milestones/:id/signoff answers 404 as the case says.");
  const tag = uid();
  const a = await riverside(baseline.orgA.id, "Milestones Org A");
  const wsB = await workspace(baseline.orgA.id, "Milestones Org B", "Omar");
  const pB = await project(wsB, `Secret-${tag}`);
  const mineName = `Mine-${tag}`;
  const theirName = `Theirs-${tag}`;
  const mine = await mkMilestone(a.ws.ownerApi, a.p.id, mineName, { targetDate: midnight(utcDay(10)) });
  const theirs = await mkMilestone(wsB.ownerApi, pB.id, theirName, { targetDate: midnight(utcDay(10)) });
  // the Org B milestone has an activity row (created) the Org A call must not see
  const theirBefore = await milestonesOf(wsB.ownerApi, pB.id);

  // positive control: the same three calls on Sakif's own milestone work
  const ownActivity = await a.ws.ownerApi.get(`milestones/${mine.id}/activity`);
  expect(ownActivity.status()).toBe(200);
  expect(JSON.stringify(await ownActivity.json())).toContain("created");
  expect((await a.ws.ownerApi.patch(`milestones/${mine.id}`, { data: { description: "ok" } })).status()).toBe(200);
  expect([200, 201]).toContain((await a.ws.ownerApi.post(`milestones/${mine.id}/signoff`, { data: {} })).status());

  // 1: the three calls at the Org B id
  const activity = await a.ws.ownerApi.get(`milestones/${theirs.id}/activity`);
  const patch = await a.ws.ownerApi.patch(`milestones/${theirs.id}`, { data: { name: "hijacked" } });
  const signoff = await a.ws.ownerApi.post(`milestones/${theirs.id}/signoff`, { data: {} });
  expect(patch.status()).toBe(404);
  expect(await msg(patch)).toBe("Milestone not found");
  expect(signoff.status()).toBe(404);
  expect(await msg(signoff)).toBe("Milestone not found");
  expect.soft(activity.status(), "GET /milestones/:id/activity across organizations").toBe(404);
  if (activity.status() === 404) expect(await msg(activity)).toBe("Milestone not found");
  else expect(await activity.json(), "the unreachable milestone's activity must carry no rows").toEqual([]);
  // nothing changed in Org B
  const theirAfter = await milestonesOf(wsB.ownerApi, pB.id);
  expect(theirAfter).toEqual(theirBefore);
  expect(theirAfter[0]!.name).toBe(theirName);
  const reachedRows = await withSql((sql) => sql<{ n: number }[]>`select count(*)::int as n from notifications where entity_id = ${theirs.id}`); // DB read verifies "no signoff card reached Org B": the notifications table is the only place a pending sign-off card is stored and no Org A API lists Org B's inbox
  expect(reachedRows[0]!.n).toBe(0);

  // 2: Org A's project page shows Org A's milestone and nothing of Org B
  const { page, ctx } = await signedIn(browser, a.ws.owner);
  await page.goto(`/projects/${a.p.id}`);
  await expect(timeline(page)).toBeVisible();
  await expect(page.getByText(mineName, { exact: true }).first()).toBeVisible();
  await expect(page.getByText(theirName)).toHaveCount(0);
  await expect(page.getByText(`Secret-${tag}`)).toHaveCount(0);
  expect(await page.content()).not.toContain(theirName);
  expect(JSON.stringify(await milestonesOf(a.ws.ownerApi, a.p.id))).not.toContain(theirName);
  await ctx.close();
});
