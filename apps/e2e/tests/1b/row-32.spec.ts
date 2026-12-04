import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { json, makeTask, project, signedIn, statusesOf, taskById, workspace } from "./helpers.js";
import { runDate } from "./helpers.js";
import { WEB_URL } from "../../src/stack-env.js";
import { uiSignIn } from "../1a/auth-helpers.js";

type Milestone = { id: string; name: string; targetDate: string | null; reachedAt: string | null; clientVisible: boolean; progress: { total: number; done: number } };
const milestonesOf = async (api: APIRequestContext, projectId: string) => json<Milestone[]>(await api.get(`projects/${projectId}/milestones`), "milestones");
const makeMilestone = async (api: APIRequestContext, projectId: string, name: string, targetDate: string | null = null, extra: Record<string, unknown> = {}) =>
  json<Milestone>(await api.post(`projects/${projectId}/milestones`, { data: { name, targetDate, ...extra } }), "create milestone");
const activityActions = async (api: APIRequestContext, id: string) => (await json<{ action: string }[]>(await api.get(`milestones/${id}/activity`), "milestone activity")).map((e) => e.action);
/** A signed-in UTC browser with the page clock pinned to the run date (only the no-argument `new Date()`; Date.now stays real). Target dates are UTC midnights, so a UTC browser keeps the verdict off this machine's zone (see the TC-32-01 finding for the other zones). */
async function utcSession(browser: import("@playwright/test").Browser, acct: { email: string; password: string }) {
  const ctx = await browser.newContext({ baseURL: WEB_URL, timezoneId: "UTC" });
  const page = await ctx.newPage();
  await page.addInitScript((f: number) => {
    const Real = Date;
    const offset = f - Real.now();
    class PinnedDate extends Real {
      constructor(...args: any[]) {
        if (args.length === 0) super(Real.now() + offset);
        else super(...(args as [any]));
      }
    }
    (window as any).Date = PinnedDate;
  }, runDate().getTime());
  await uiSignIn(page, acct.email, acct.password);
  return { page, ctx };
}
const card = (page: Page) => page.locator("div.rounded-lg", { has: page.locator("p", { hasText: /^Milestones$/ }) }).last();
const channelLines = async (api: APIRequestContext, projectId: string) => {
  const channelId = (await json<{ stats: { channelId: string } }>(await api.get(`projects/${projectId}`), "project")).stats.channelId;
  return (await json<{ kind: string; body: string }[]>(await api.get(`chat/channels/${channelId}/messages`), "messages")).filter((m) => m.kind === "system").map((m) => m.body);
};

test("TC-32-01 Add a milestone with a target date", async ({ browser, baseline, finding }) => {
  finding("A milestone's target date is shown in the viewer's local zone although it is stored as UTC midnight: ProjectMilestones (ProjectPage.tsx, the 'Target ...' line) formats it with fmtShortDate (lib/format.ts:34, new Date(iso).toLocaleDateString without timeZone: 'UTC'). Entering 2026-10-15 and clicking Add milestone stores 2026-10-15T00:00:00.000Z; a browser west of Greenwich (probed here with America/Los_Angeles) shows 'Target Oct 14' on that row, and the row is flagged 'past target' a day early. In a UTC browser (the main run of this test) every clause of the case holds. (The task panel's milestone picker and the activity feed do format with timeZone: 'UTC'.)");
  const ws = await workspace(baseline.orgA.id, "Milestone Add Co");
  const sajol = await ws.add("admin", "Sajol");
  const p = await project(ws, "Riverside", []);
  // A milestone with an earlier target, created afterwards, to prove the ordering.
  // The main run is in a UTC browser so the verdict does not depend on this machine's zone; the west-of-Greenwich probe follows below.
  const ctx = await browser.newContext({ baseURL: WEB_URL, timezoneId: "UTC" });
  const page = await ctx.newPage();
  await uiSignIn(page, sajol.acct.email, sajol.acct.password);
  await page.goto(`/projects/${p.id}`);
  await expect(card(page)).toBeVisible();
  await page.getByPlaceholder("Milestone name (e.g. Design sign-off)").fill("Design sign-off");
  await card(page).locator("input[type=date]").last().fill("2026-10-15");
  const created = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/projects/${p.id}/milestones` && r.request().method() === "POST");
  await card(page).getByRole("button", { name: "Add milestone" }).click();
  const res = await created;
  expect(res.status()).toBe(201);
  const m = (await res.json()) as Milestone;
  expect(m.targetDate).toBe("2026-10-15T00:00:00.000Z");

  const row = card(page).locator("li", { hasText: "Design sign-off" });
  await expect(row).toBeVisible();
  await expect(row).toContainText("Target Oct 15");
  await expect(row.locator("[title='0% of linked tasks done']")).toBeVisible();
  await expect(row.getByLabel("Client-visible")).not.toBeChecked();
  await ctx.close();

  // Probe: the same row in a Los Angeles browser.
  const la = await browser.newContext({ baseURL: WEB_URL, timezoneId: "America/Los_Angeles" });
  const laPage = await la.newPage();
  await uiSignIn(laPage, sajol.acct.email, sajol.acct.password);
  await laPage.goto(`/projects/${p.id}`);
  await expect.soft(card(laPage).locator("li", { hasText: "Design sign-off" }), "target date shown in a UTC-8 browser").toContainText("Target Oct 15");
  await la.close();

  await makeMilestone(ws.ownerApi, p.id, "Kickoff", "2026-09-30T00:00:00.000Z");
  await makeMilestone(ws.ownerApi, p.id, "Undated");
  const list = await milestonesOf(ws.ownerApi, p.id);
  expect(list.map((x) => x.name), "ordered by target date (undated last)").toEqual(["Kickoff", "Design sign-off", "Undated"]);
  expect(await activityActions(ws.ownerApi, m.id)).toContain("created");
});

test("TC-32-02 Link tasks and watch progress", async ({ browser, baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Milestone Link Co");
  const sajol = await ws.add("admin", "Sajol");
  const p = await project(ws, "Riverside", []);
  const m = await makeMilestone(ws.ownerApi, p.id, "Design sign-off", "2026-10-15T00:00:00.000Z");
  const t1 = `T1 ${uid()}`;
  const t2 = `T2 ${uid()}`;
  const a = await makeTask(ws.ownerApi, p.listId, t1);
  const b = await makeTask(ws.ownerApi, p.listId, t2);

  const { page, ctx } = await signedIn(browser, sajol.acct);
  for (const [id, title] of [[a.id, t1], [b.id, t2]] as const) {
    await page.goto(`/l/${p.listId}`);
    await page.getByRole("button").filter({ hasText: title }).first().click();
    const panel = page.getByTestId("task-panel");
    const sel = panel.getByText("Milestone", { exact: true }).locator("..").getByRole("combobox");
    const patch = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/tasks/${id}` && r.request().method() === "PATCH");
    await sel.selectOption({ label: "Design sign-off · Oct 15" });
    expect((await patch).status()).toBe(200);
    await expect(sel).toHaveValue(m.id);
  }
  // Complete T1.
  await page.goto(`/l/${p.listId}`);
  await page.getByRole("button").filter({ hasText: t1 }).first().click();
  const done = (await statusesOf(ws.ownerApi, p.spaceId)).find((s) => s.category === "done")!;
  await page.getByTestId("task-panel").getByText("Status", { exact: true }).locator("..").getByRole("combobox").selectOption({ value: done.id });
  await expect.poll(async () => (await taskById(ws.ownerApi, a.id)).completedAt).toBeTruthy();
  // The panels carry the milestone (re-opened fresh).
  await page.goto(`/l/${p.listId}`);
  await page.getByRole("button").filter({ hasText: t2 }).first().click();
  await expect(page.getByTestId("task-panel").getByText("Milestone", { exact: true }).locator("..").getByRole("combobox")).toHaveValue(m.id);

  await page.goto(`/projects/${p.id}`);
  const bar = card(page).locator("[title='50% of linked tasks done']");
  await expect(bar).toBeVisible();
  await expect(bar.locator("div")).toHaveCSS("width", /^\d/);
  expect(await bar.locator("div").evaluate((el) => (el as HTMLElement).style.width)).toBe("50%");
  await ctx.close();
  expect((await milestonesOf(ws.ownerApi, p.id))[0]!.progress).toEqual({ total: 2, done: 1 });
});

test("TC-32-03 Mark reached and un-reach", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Milestone Reach Co");
  const sajol = await ws.add("admin", "Sajol");
  const p = await project(ws, "Riverside", []);
  const m = await makeMilestone(ws.ownerApi, p.id, "Design sign-off", "2026-10-15T00:00:00.000Z");
  const t = await makeTask(ws.ownerApi, p.listId, "linked");
  expect((await ws.ownerApi.patch(`tasks/${t.id}`, { data: { milestoneId: m.id } })).status()).toBe(200);
  const before = await channelLines(ws.ownerApi, p.id);

  // The page's clock is pinned (the reached stamp comes from the browser's `new Date()`), so "today" is the run date, not the wall clock.
  const { page, ctx } = await utcSession(browser, sajol.acct);
  await page.goto(`/projects/${p.id}`);
  const row = card(page).locator("li", { hasText: "Design sign-off" });
  const box = row.getByRole("checkbox").first();
  const patch1 = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/milestones/${m.id}` && r.request().method() === "PATCH");
  await box.click();
  expect((await patch1).status()).toBe(200);
  const today = await page.evaluate(() => new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })); // the browser's (pinned) today
  await expect(row).toContainText(`Reached ${today}`);
  await expect(row.locator("[title$='of linked tasks done'] > div")).toHaveClass(/bg-green-500/);
  const reached = (await milestonesOf(ws.ownerApi, p.id))[0]!;
  expect(reached.reachedAt).not.toBeNull();
  expect(await activityActions(ws.ownerApi, m.id)).toContain("reached");
  const afterReach = await channelLines(ws.ownerApi, p.id);
  expect(afterReach.slice(before.length)).toEqual(["reached the “Design sign-off” milestone 🎯"]);

  const patch2 = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/milestones/${m.id}` && r.request().method() === "PATCH");
  await box.click();
  expect((await patch2).status()).toBe(200);
  await expect(row).toContainText("Target Oct 15");
  await expect(row).not.toContainText("Reached");
  expect((await milestonesOf(ws.ownerApi, p.id))[0]!.reachedAt).toBeNull();
  const actions = await activityActions(ws.ownerApi, m.id);
  expect(actions).toContain("unreached");
  expect(await channelLines(ws.ownerApi, p.id), "no chat line on un-reach").toEqual(afterReach);
  await ctx.close();
});

test("TC-32-05 Contributor cannot add or delete milestones", async ({ browser, baseline, finding }) => {
  finding("A contributor can edit a milestone through the API: PATCH /milestones/:id answers 200 for a plain contributor (the project page hides every control from him, but the endpoint does not enforce it). MilestonesController.update (milestones.controller.ts, the @Patch('milestones/:id') handler) carries only @Roles('owner','admin','member') and never calls access.assertCanManage / assertProject, unlike create; the same handler lets any member mark a milestone reached (which posts to the project channel), retarget it or make it client-visible, and, by the code, nothing restricts it to milestones of projects the caller is on. The case's own clauses (no add form / Remove / date / Client-visible controls in the UI; POST 403 'Only the project lead can do that'; DELETE 403) all hold - the finding comes from an extra probe on the controls the UI hides.");
  const ws = await workspace(baseline.orgA.id, "Milestone Rights Co");
  const rafi = await ws.add("member", "Rafi");
  const harbour = await project(ws, "Harbour", [{ acct: rafi.acct }]);
  const m = await makeMilestone(ws.ownerApi, harbour.id, "Beta", "2026-11-01T00:00:00.000Z");

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto(`/projects/${harbour.id}`);
  const c = card(page);
  await expect(c.locator("li", { hasText: "Beta" })).toBeVisible();
  await expect(page.getByPlaceholder("Milestone name (e.g. Design sign-off)")).toHaveCount(0);
  await expect(c.getByRole("button", { name: "Add milestone" })).toHaveCount(0);
  await expect(c.getByRole("button", { name: "Remove" })).toHaveCount(0);
  await expect(c.locator("input[type=date]")).toHaveCount(0);
  await expect(c.getByLabel("Client-visible")).toHaveCount(0);
  await ctx.close();
  // Positive control: the owner sees all of them.
  const owner = await signedIn(browser, ws.owner);
  await owner.page.goto(`/projects/${harbour.id}`);
  await expect(card(owner.page).getByRole("button", { name: "Remove" })).toHaveCount(1);
  await expect(card(owner.page).getByRole("button", { name: "Add milestone" })).toBeVisible();
  await owner.ctx.close();

  const post = await rafi.api.post(`projects/${harbour.id}/milestones`, { data: { name: "x" } });
  expect(post.status()).toBe(403);
  expect(((await post.json()) as { message: string }).message).toBe("Only the project lead can do that");
  const del = await rafi.api.delete(`milestones/${m.id}`);
  expect(del.status()).toBe(403);
  expect((await milestonesOf(ws.ownerApi, harbour.id)).map((x) => x.name)).toEqual(["Beta"]);
  // The extra probe: the hidden controls' endpoint.
  const patch = await rafi.api.patch(`milestones/${m.id}`, { data: { clientVisible: true } });
  expect.soft(patch.status(), `contributor PATCH /milestones/:id answered ${patch.status()}`).toBe(403);
  expect.soft((await milestonesOf(ws.ownerApi, harbour.id))[0]!.clientVisible, "the contributor flipped Client-visible").toBe(false);
});

test("TC-32-07 Guest and non-member", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Milestone Guest Co");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const riverside = await project(ws, "Riverside", [{ acct: nadia.acct, role: "viewer" }, { acct: rafi.acct }]);
  const delta = await project(ws, "Delta", []);
  await makeMilestone(ws.ownerApi, riverside.id, "Beta", "2026-11-01T00:00:00.000Z");
  await makeMilestone(ws.ownerApi, delta.id, "Hidden", "2026-11-01T00:00:00.000Z");

  const read = await nadia.api.get(`projects/${riverside.id}/milestones`);
  expect(read.status()).toBe(200);
  expect(((await read.json()) as Milestone[]).map((m) => m.name)).toEqual(["Beta"]);
  expect((await nadia.api.post(`projects/${riverside.id}/milestones`, { data: { name: "x" } })).status()).toBe(403);
  expect((await milestonesOf(ws.ownerApi, riverside.id)).map((m) => m.name)).toEqual(["Beta"]);
  // Rafi: his own project reads fine (control), Delta is not found.
  expect((await rafi.api.get(`projects/${riverside.id}/milestones`)).status()).toBe(200);
  const hidden = await rafi.api.get(`projects/${delta.id}/milestones`);
  expect(hidden.status()).toBe(404);
  expect(((await hidden.json()) as { message: string }).message).toBe("Project not found");
});

test("TC-32-08 Cross-org milestone access", async ({ baseline, uid, finding }) => {
  finding("GET /milestones/:id/activity for another organization's milestone answers 200 (an empty list) instead of 404 'Milestone not found': MilestonesController.activity -> MilestonesService.activityFor (milestones.service.ts, activityFor) only runs activity.listFor(orgId, 'milestone', id) and never loads the milestone. No org A rows are returned (the query is org-scoped), PATCH and DELETE do answer 404 'Milestone not found', and the task link answers 400 'That milestone belongs to a different project'.");
  const a = await workspace(baseline.orgA.id, "Milestone Tenant A");
  const b = await workspace(baseline.orgA.id, "Milestone Tenant B", "Olga");
  const pa = await project(a, "Riverside", []);
  const pb = await project(b, "Harbour", []);
  const ma = await makeMilestone(a.ownerApi, pa.id, "Design sign-off", "2026-10-15T00:00:00.000Z");
  const own = await makeTask(b.ownerApi, pb.listId, `own ${uid()}`);
  const before = await milestonesOf(a.ownerApi, pa.id);

  const calls = [
    ["PATCH /milestones/:id", await b.ownerApi.patch(`milestones/${ma.id}`, { data: { name: "hijacked" } })],
    ["DELETE /milestones/:id", await b.ownerApi.delete(`milestones/${ma.id}`)],
    ["GET /milestones/:id/activity", await b.ownerApi.get(`milestones/${ma.id}/activity`)],
  ] as const;
  for (const [label, res] of calls) {
    expect.soft(res.status(), `${label} answered ${res.status()}`).toBe(404);
    if (res.status() === 404) expect.soft(((await res.json()) as { message: string }).message, `${label} message`).toBe("Milestone not found");
  }
  const link = await b.ownerApi.patch(`tasks/${own.id}`, { data: { milestoneId: ma.id } });
  expect(link.status()).toBe(400);
  expect(((await link.json()) as { message: string }).message).toBe("That milestone belongs to a different project");
  expect(((await taskById(b.ownerApi, own.id)) as { milestone?: unknown }).milestone ?? null).toBeNull();
  const after = await milestonesOf(a.ownerApi, pa.id);
  expect(after.map((m) => ({ id: m.id, name: m.name, targetDate: m.targetDate }))).toEqual(before.map((m) => ({ id: m.id, name: m.name, targetDate: m.targetDate })));
});
