import type { Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { json, project, signedIn, workspace, type Ws } from "./helpers.js";

type Stage = { id: string; name: string; position: number; status: string; startedAt: string | null; completedAt: string | null; progressPct: number };
type ActivityBody = { entries: { entityType: string; entityId: string; action: string }[] };
const stagesOf = async (api: Ws["ownerApi"], projectId: string) => json<Stage[]>(await api.get(`projects/${projectId}/stages`), "stages");
const card = (page: Page, name: string) => page.locator("div.w-52").filter({ has: page.getByRole("button", { name, exact: true }) });

/** Make new projects start with no stages: the org's default stage template is switched off (arrangement through the product API). */
async function noDefaultStages(ws: Ws) {
  const templates = await json<{ id: string; isDefault: boolean }[]>(await ws.ownerApi.get("stage-templates"), "stage templates");
  for (const t of templates.filter((x) => x.isDefault)) await json(await ws.ownerApi.patch(`stage-templates/${t.id}`, { data: { isDefault: false } }), "unset default template");
}
async function channelLines(ws: Ws, projectId: string) {
  const stats = await json<{ stats: { channelId: string; currentStage: { name: string; index: number } | null } }>(await ws.ownerApi.get(`projects/${projectId}`), "project");
  const msgs = await json<{ kind: string; body: string }[]>(await ws.ownerApi.get(`chat/channels/${stats.stats.channelId}/messages`), "channel messages");
  return { lines: msgs.filter((m) => m.kind === "system").map((m) => m.body), currentStage: stats.stats.currentStage };
}

test("TC-26-01 Add stages and see them in order", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Stages Co");
  await noDefaultStages(ws);
  const sajol = await ws.add("admin", "Sajol");
  const p = await project(ws, "Riverside", []);
  expect(await stagesOf(ws.ownerApi, p.id), "the project starts with no stages").toEqual([]);

  const { page, ctx } = await signedIn(browser, sajol.acct);
  await page.goto(`/projects/${p.id}`);
  await expect(page.getByText("No stages yet.")).toBeVisible();
  for (const name of ["Discovery", "Design", "Build"]) {
    await page.getByPlaceholder("Add a stage (e.g. QA)…").fill(name);
    const added = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/projects/${p.id}/stages` && r.request().method() === "POST");
    await page.getByRole("button", { name: "Add stage" }).click();
    expect((await added).status()).toBe(201);
    await expect(card(page, name)).toBeVisible();
  }
  const cards = page.locator("div.w-52");
  await expect(cards).toHaveCount(3);
  for (const [i, name] of ["Discovery", "Design", "Build"].entries()) {
    const c = cards.nth(i);
    await expect(c).toContainText(name);
    await expect(c.locator("span.rounded-full", { hasText: /^Not started$/ })).toBeVisible();
    await expect(c.getByTestId("stage-progress")).toContainText("0%");
  }
  await ctx.close();

  const stages = await stagesOf(ws.ownerApi, p.id);
  expect(stages.map((s) => s.name)).toEqual(["Discovery", "Design", "Build"]);
  expect(stages.map((s) => s.position)).toEqual([1, 2, 3]);
  const activity = await json<ActivityBody>(await ws.ownerApi.get(`projects/${p.id}/activity`), "activity");
  const created = activity.entries.filter((e) => e.entityType === "stage" && e.action === "created");
  expect(created.map((e) => e.entityId).sort()).toEqual(stages.map((s) => s.id).sort());
});

test("TC-26-02 Start and complete a stage posts to the channel", async ({ browser, baseline, finding }) => {
  finding("Completing a stage from 0% leaves progress at 0%, so the green bar is an empty track: the bar element is bg-green-500 (ProjectPage.tsx stage card) but its width is progressPct, and StagesService.update (stages.service.ts, the completed branch) sets completedAt/startedAt only, never progressPct. The case's user-visible clause (Completed with a green bar) is not met.");
  const ws = await workspace(baseline.orgA.id, "Stage Flow Co");
  await noDefaultStages(ws);
  const sajol = await ws.add("admin", "Sajol");
  const p = await project(ws, "Riverside", []);
  for (const name of ["Discovery", "Design"]) await json(await ws.ownerApi.post(`projects/${p.id}/stages`, { data: { name } }), "create stage");
  const [discovery] = await stagesOf(ws.ownerApi, p.id);
  const today = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric" }); // fmtShortDate's format in the test browser's locale

  const { page, ctx } = await signedIn(browser, sajol.acct);
  await page.goto(`/projects/${p.id}`);
  const c = card(page, "Discovery");
  const start = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/stages/${discovery!.id}` && r.request().method() === "PATCH");
  await c.getByRole("button", { name: "Start", exact: true }).click();
  expect((await start).status()).toBe(200);
  await expect(c.locator("span.rounded-full", { hasText: /^In progress$/ })).toBeVisible();
  await expect(c).toContainText(`Started ${today}`);
  const afterStart = await channelLines(ws, p.id);
  expect(afterStart.lines).toContain("started the “Discovery” stage");
  expect(afterStart.currentStage).toMatchObject({ name: "Discovery", index: 1 });

  const complete = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/stages/${discovery!.id}` && r.request().method() === "PATCH");
  await c.getByRole("button", { name: "Complete", exact: true }).click();
  expect((await complete).status()).toBe(200);
  await expect(c.locator("span.rounded-full", { hasText: /^Completed$/ })).toBeVisible();
  await expect(c).toContainText(`Done ${today}`);
  const bar = c.getByTestId("stage-progress").locator("div.bg-green-500");
  await expect(bar, "the bar is green").toBeAttached();
  const w = await bar.evaluate((el) => el.getBoundingClientRect().width);
  expect.soft(w, "the completed stage's green bar has a visible width").toBeGreaterThan(0);
  const afterDone = await channelLines(ws, p.id);
  expect(afterDone.lines).toContain("completed the “Discovery” stage");
  expect(afterDone.currentStage, "stats.currentStage advances to the next stage").toMatchObject({ name: "Design", index: 2 });
  await ctx.close();
});

test("TC-26-06 Contributor and guest cannot manage stages", async ({ browser, baseline, finding }) => {
  finding("A plain member can manage stages through the API: PATCH /stages/:id {status:'completed'} answers 200 and POST /projects/:id/stages answers 201 for a contributor on the project, where the case expects 403. StagesController.update/create/reorder/applyTemplate (stages.controller.ts) carry only @Roles('owner','admin','member') and never call access.assertCanManage, which ProjectsController uses for project edits. (The UI correctly hides the controls, guest POST answers 403 and member DELETE answers 403 via @Roles('owner','admin').)");
  const ws = await workspace(baseline.orgA.id, "Stage Rights Co");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const harbour = await project(ws, "Harbour", [{ acct: rafi.acct }, { acct: nadia.acct, role: "viewer" }]);
  const [first] = await stagesOf(ws.ownerApi, harbour.id);
  expect(first, "Harbour has stages").toBeTruthy();

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto(`/projects/${harbour.id}`);
  await expect(page.locator("p", { hasText: /^Stages$/ })).toBeVisible();
  await expect(card(page, first!.name)).toBeVisible(); // the strip renders for him...
  for (const b of ["Start", "Complete", "Reopen", "Remove"]) await expect(page.getByRole("button", { name: b, exact: true }), `${b} button`).toHaveCount(0);
  await expect(page.getByPlaceholder("Add a stage (e.g. QA)…")).toHaveCount(0);
  await ctx.close();
  // Positive control: the admin sees the controls on the same page.
  const admin = await signedIn(browser, ws.owner);
  await admin.page.goto(`/projects/${harbour.id}`);
  await expect(admin.page.getByPlaceholder("Add a stage (e.g. QA)…")).toBeVisible();
  await admin.ctx.close();

  const patch = await rafi.api.patch(`stages/${first!.id}`, { data: { status: "completed" } });
  expect.soft(patch.status(), `member PATCH /stages/:id answered ${patch.status()}`).toBe(403);
  const add = await rafi.api.post(`projects/${harbour.id}/stages`, { data: { name: "Smuggled" } });
  expect.soft(add.status(), `member POST /projects/:id/stages answered ${add.status()}`).toBe(403);
  const guestAdd = await nadia.api.post(`projects/${harbour.id}/stages`, { data: { name: "Guest stage" } });
  expect(guestAdd.status()).toBe(403);
  const del = await rafi.api.delete(`stages/${first!.id}`);
  expect(del.status()).toBe(403);
  // What the member's calls did to the project.
  const after = await stagesOf(ws.ownerApi, harbour.id);
  expect.soft(after.find((s) => s.id === first!.id)?.status, "stage status after the member's PATCH").toBe("not_started");
  expect.soft(after.map((s) => s.name), "stages after the member's POST").not.toContain("Smuggled");
  expect(after.map((s) => s.name)).not.toContain("Guest stage");
  expect(after.some((s) => s.id === first!.id), "the member's DELETE removed nothing").toBe(true);
});

test("TC-26-07 Cross-org stage access", async ({ baseline, finding }) => {
  finding("GET /stages/:id/activity for another organization's stage answers 200 (an empty timeline) instead of 404 'Stage not found': StagesController.activity (stages.controller.ts) calls StagesService.activityFor, which only runs activity.listFor(orgId, 'stage', id) and never loads the stage. No org A rows are returned. PATCH /stages/:id, DELETE /stages/:id and POST /projects/:id/stages do answer 404.");
  const a = await workspace(baseline.orgA.id, "Tenant A Stages");
  const b = await workspace(baseline.orgA.id, "Tenant B Stages", "Olga");
  const pa = await project(a, "Riverside", []);
  const before = await stagesOf(a.ownerApi, pa.id);
  const [sa] = before;

  const calls = [
    ["PATCH /stages/:id", await b.ownerApi.patch(`stages/${sa!.id}`, { data: { name: "hijacked", status: "completed" } }), "Stage not found"],
    ["DELETE /stages/:id", await b.ownerApi.delete(`stages/${sa!.id}`), "Stage not found"],
    ["GET /stages/:id/activity", await b.ownerApi.get(`stages/${sa!.id}/activity`), "Stage not found"],
    ["POST /projects/:id/stages", await b.ownerApi.post(`projects/${pa.id}/stages`, { data: { name: "planted" } }), "Project not found"],
  ] as const;
  for (const [label, res, message] of calls) {
    expect.soft(res.status(), `${label} answered ${res.status()}`).toBe(404);
    if (res.status() === 404) expect.soft(((await res.json()) as { message: string }).message, `${label} message`).toBe(message);
  }
  // Nothing changed in org A.
  const after = await stagesOf(a.ownerApi, pa.id);
  const brief = (rows: Stage[]) => rows.map((s) => ({ id: s.id, name: s.name, status: s.status, position: s.position }));
  expect(brief(after)).toEqual(brief(before));
});
