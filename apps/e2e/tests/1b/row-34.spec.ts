import { test, expect } from "../../src/fixtures.js";
import { json, makeTask, project, signedIn, statusesOf, workspace } from "./helpers.js";

type Entry = { action: string; changes: { field: string; from: unknown; to: unknown }[]; actor?: { name: string } | null };

test("TC-34-01 Field changes appear as readable rows", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("The preconditions list the due date being set twice (Sep 22, then Sep 30) and priority afterwards, but the expected feed has ONE 'set due date: … → …' row and shows priority below it. Built so the feed has exactly the five expected rows in that order: the task is created with due date 2026-09-22 (part of 'created'), then Rafi is assigned, priority is set to High, the due date moves to 2026-09-30, and Rafi moves it to In Progress.");
  const ws = await workspace(baseline.orgA.id, "Activity Co");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const statuses = await statusesOf(ws.ownerApi, p.spaceId);
  const title = `PM-143 history ${uid()}`;
  const task = await makeTask(sajol.api, p.listId, title, { dueDate: "2026-09-22T00:00:00.000Z", statusId: statuses[0]!.id }); // (To Do: the API files a task without a status unless told)
  const step = async (res: Awaited<ReturnType<typeof sajol.api.post>>) => expect(res.status()).toBeLessThan(300);
  // (separate ticks so created_at orders the rows)
  const gap = () => new Promise((r) => setTimeout(r, 1100));
  await gap();
  await step(await sajol.api.post(`tasks/${task.id}/assignees`, { data: { userId: rafi.acct.id } }));
  await gap();
  await step(await sajol.api.patch(`tasks/${task.id}`, { data: { priority: "high" } }));
  await gap();
  await step(await sajol.api.patch(`tasks/${task.id}`, { data: { dueDate: "2026-09-30T00:00:00.000Z" } }));
  await gap();
  await step(await rafi.api.patch(`tasks/${task.id}`, { data: { statusId: statuses.find((s) => s.name === "In Progress")!.id } }));

  const { page, ctx } = await signedIn(browser, sajol.acct);
  await page.goto(`/t/${task.id}`);
  const panel = page.getByTestId("task-panel");
  await panel.getByRole("button", { name: "activity" }).click();
  const items = panel.locator("ul > li").filter({ has: page.locator("p.text-slate-600") });
  await expect(items).toHaveCount(5);
  const texts = (await items.allInnerTexts()).map((t) => t.replace(/\s+/g, " ").replace(/^[^A-Za-z]+/, "").trim()); // (the row starts with an icon glyph)
  const expected = [
    /^Rafi moved To Do → In Progress\s?(just now|\d+\s?\w+ ago)$/,
    /^Sajol set due date: Sep 22, 2026 → Sep 30, 2026\s?(just now|\d+\s?\w+ ago)$/,
    /^Sajol set priority: none → high\s?(just now|\d+\s?\w+ ago)$/,
    /^Sajol assigned Rafi\s?(just now|\d+\s?\w+ ago)$/,
    /^Sajol created this task\s?(just now|\d+\s?\w+ ago)$/,
  ];
  expected.forEach((re, i) => expect(texts[i], `row ${i + 1} (newest first)`).toMatch(re));
  // Each row carries a relative time with the full timestamp as its tooltip.
  for (let i = 0; i < 5; i++) {
    const stamp = items.nth(i).locator("span[title]").last();
    await expect(stamp).toHaveText(/just now|\d+\s?(s|sec|m|min|h|d)\b|ago/i);
    const tip = await stamp.getAttribute("title");
    expect(tip, `row ${i + 1} tooltip`).toMatch(/\d{1,2}\/\d{1,2}\/\d{4}.*\d{1,2}:\d{2}/);
  }
  await ctx.close();
});

test("TC-34-06 Guest reads activity on visible tasks only", async ({ browser, baseline, uid, finding }) => {
  finding("A guest can read the activity of a task in a project she is not on: GET /tasks/:id/activity answers 200 with the rows for a Harbour task Nadia has no access to (GET /tasks/:id for the same task answers 404). TasksController.activity (tasks.controller.ts, the @Get(':id/activity') handler) passes straight to TasksService.activityFor, which only calls findOne(orgId, id) (tenant check) and never access.assertTask; every sibling read (GET /tasks/:id) does call assertTask. The rows leak actor names and field changes. The Riverside panel renders its rows as expected.");
  const ws = await workspace(baseline.orgA.id, "Activity Guest Co");
  const nadia = await ws.add("guest", "Nadia");
  const riverside = await project(ws, "Riverside", [{ acct: nadia.acct, role: "viewer" }]);
  const harbour = await project(ws, "Harbour", []);
  const rTitle = `Riverside ${uid()}`;
  const rTask = await makeTask(ws.ownerApi, riverside.listId, rTitle);
  const hTask = await makeTask(ws.ownerApi, harbour.listId, `Harbour ${uid()}`);
  expect((await ws.ownerApi.patch(`tasks/${hTask.id}`, { data: { priority: "urgent" } })).status()).toBe(200);

  const { page, ctx } = await signedIn(browser, nadia.acct);
  await page.goto(`/t/${rTask.id}`);
  const panel = page.getByTestId("task-panel");
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "activity" }).click();
  await expect(panel.getByText("created this task")).toBeVisible();
  await ctx.close();
  // Control: the guest cannot open the Harbour task itself.
  expect((await nadia.api.get(`tasks/${hTask.id}`)).status()).toBe(404);
  const res = await nadia.api.get(`tasks/${hTask.id}/activity`);
  expect.soft(res.status(), `GET /tasks/<harbour>/activity answered ${res.status()}`).toBe(404);
  if (res.status() === 200) expect.soft(((await res.json()) as Entry[]).length, "rows leaked from the Harbour task").toBe(0);
});

test("TC-34-07 Cross-org activity is unreachable", async ({ baseline, uid }) => {
  const a = await workspace(baseline.orgA.id, "Activity Tenant A");
  const b = await workspace(baseline.orgA.id, "Activity Tenant B", "Olga");
  const pa = await project(a, "Riverside", []);
  const ta = await makeTask(a.ownerApi, pa.listId, `Org A ${uid()}`);
  // Control: org A reads its own activity.
  expect((await json<Entry[]>(await a.ownerApi.get(`tasks/${ta.id}/activity`), "own activity")).length).toBeGreaterThan(0);
  const res = await b.ownerApi.get(`tasks/${ta.id}/activity`);
  expect(res.status()).toBe(404);
  const body = (await res.json()) as { message: string };
  expect(body.message).toBe("Task not found");
  expect(Array.isArray(body)).toBe(false);
});
