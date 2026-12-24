import type { Locator, Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { activityOf, json, makeTask, project, signedIn, statusesOf, taskById, workspace } from "./helpers.js";

const openTask = async (page: Page, listId: string, title: string) => {
  await page.goto(`/l/${listId}`);
  await page.getByRole("button").filter({ hasText: title }).first().click();
  const panel = page.getByTestId("task-panel");
  await expect(panel).toBeVisible();
  return panel;
};
const heading = (panel: Locator) => panel.getByText(/^Subtasks\s*(\(\d+\/\d+\))?$/);

test("TC-29-01 Add a subtask and see the counter", async ({ browser, baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Subtask Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const title = `PM-143 parent ${uid()}`;
  const parent = await makeTask(ws.ownerApi, p.listId, title);
  const statuses = await statusesOf(ws.ownerApi, p.spaceId);

  const { page, ctx } = await signedIn(browser, rafi.acct);
  const panel = await openTask(page, p.listId, title);
  await expect(heading(panel)).toHaveText("Subtasks");
  await panel.getByPlaceholder("Add a subtask…").fill("Draft copy");
  const created = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/tasks" && r.request().method() === "POST");
  const req = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/tasks" && r.method() === "POST");
  await panel.getByRole("button", { name: "Add", exact: true }).click();
  expect((await req).postDataJSON()).toMatchObject({ parentTaskId: parent.id, title: "Draft copy", listId: p.listId });
  const res = await created;
  expect(res.status()).toBe(201);
  const body = (await res.json()) as { id: string; statusId: string | null };
  expect(body.statusId).toBe(statuses[0]!.id);

  await expect(heading(panel)).toHaveText("Subtasks (0/1)");
  const row = panel.locator("li", { hasText: "Draft copy" });
  await expect(row).toBeVisible();
  await expect(row.getByText("To Do", { exact: true })).toBeVisible(); // the StatusPill

  await page.keyboard.press("Escape");
  const parentRow = page.getByRole("button").filter({ hasText: title }).first();
  await expect(parentRow.getByText("0/1", { exact: true })).toBeVisible();
  // The subtask is not a top-level row (the list shows only the parent).
  await expect(page.getByRole("button").filter({ hasText: "Draft copy" })).toHaveCount(0);
  await expect(page.getByText("Draft copy")).toHaveCount(0);
  await ctx.close();
  const saved = await taskById(ws.ownerApi, parent.id);
  expect(saved.subtasks).toHaveLength(1);
});

test("TC-29-03 Complete and reopen a subtask", async ({ browser, baseline, uid, finding }) => {
  finding("The board card (and the list row) counter does not follow a completed subtask: GET /tasks?listId loads `subtasks: true` (TasksService.listByList, tasks.service.ts:93) without the `status` relation, so the web's `s.status?.category === 'done'` (BoardView.tsx:152, ListView.tsx:103) is never true and the card keeps '☑ 0/1' where the case expects '☑ 1/1'. The panel heading (from GET /tasks/:id, which does load status) does show (1/1). Complete/reopen statuses, strike-through and the absence of a channel line all behave as the case says.");
  const ws = await workspace(baseline.orgA.id, "Subtask Done Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const title = `PM-143 parent ${uid()}`;
  const parent = await makeTask(ws.ownerApi, p.listId, title);
  const sub = await makeTask(ws.ownerApi, p.listId, "Draft copy", { parentTaskId: parent.id });
  const statuses = await statusesOf(ws.ownerApi, p.spaceId);
  const done = statuses.find((s) => s.category === "done")!;
  const first = statuses[0]!;
  const channelId = (await json<{ stats: { channelId: string } }>(await ws.ownerApi.get(`projects/${p.id}`), "project")).stats.channelId;
  const lines = async () => (await json<{ kind: string; body: string }[]>(await ws.ownerApi.get(`chat/channels/${channelId}/messages`), "messages")).filter((m) => m.kind === "system").map((m) => m.body);
  const linesBefore = await lines();

  const { page, ctx } = await signedIn(browser, rafi.acct);
  // Board first, to see the card counter after completion.
  const panel = await openTask(page, p.listId, title);
  const box = panel.locator("li", { hasText: "Draft copy" }).getByRole("checkbox");
  await expect(heading(panel)).toHaveText("Subtasks (0/1)");
  const complete = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/tasks/${sub.id}/complete` && r.request().method() === "POST");
  await box.click(); // (a controlled checkbox: it only flips once the refetch lands, so click() rather than check())
  expect((await complete).status()).toBeLessThan(300);
  await expect(heading(panel)).toHaveText("Subtasks (1/1)");
  expect((await taskById(ws.ownerApi, sub.id)).statusId).toBe(done.id);
  await expect(panel.locator("li", { hasText: "Draft copy" }).getByRole("link", { name: "Draft copy" })).toHaveCSS("text-decoration-line", "line-through");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Board" }).click();
  await expect.soft(page.getByText("☑ 1/1"), "board card counter after completing the subtask").toBeVisible();
  expect(await lines(), "no project channel line is posted for a subtask").toEqual(linesBefore);

  await page.getByRole("button", { name: "List" }).click();
  await page.getByRole("button").filter({ hasText: title }).first().click();
  const panel2 = page.getByTestId("task-panel");
  const reopen = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/tasks/${sub.id}/reopen` && r.request().method() === "POST");
  await panel2.locator("li", { hasText: "Draft copy" }).getByRole("checkbox").click();
  expect((await reopen).status()).toBeLessThan(300);
  await expect(heading(panel2)).toHaveText("Subtasks (0/1)");
  const reopened = await taskById(ws.ownerApi, sub.id);
  expect(reopened.statusId, "reopen goes to the first To Do / active status").toBe(first.id);
  expect(reopened.completedAt).toBeNull();
  expect(await lines(), "no channel line on reopen either").toEqual(linesBefore);
  await ctx.close();
});

test("TC-29-04 Nesting beyond one level is blocked", async ({ browser, baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Subtask Nest Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const parent = await makeTask(ws.ownerApi, p.listId, `PM-143 parent ${uid()}`);
  const sub = await makeTask(ws.ownerApi, p.listId, "Draft copy", { parentTaskId: parent.id });

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto(`/t/${sub.id}`);
  const panel = page.getByTestId("task-panel");
  await expect(panel).toBeVisible();
  await expect(panel.getByText("Subtasks go one level deep, so this subtask can't have its own.")).toBeVisible();
  await expect(panel.getByPlaceholder("Add a subtask…")).toHaveCount(0);
  await expect(panel.getByText("Subtasks follow their parent")).toBeVisible();
  await ctx.close();

  const res = await rafi.api.post("tasks", { data: { listId: p.listId, title: "x", parentTaskId: sub.id } });
  expect(res.status()).toBe(400);
  expect(((await res.json()) as { message: string }).message).toBe("Subtasks can only go one level deep");
  expect((await taskById(ws.ownerApi, sub.id)).subtasks).toHaveLength(0);
});

test("TC-29-06 Only admins can delete subtasks", async ({ browser, baseline, uid, finding }) => {
  finding("An archived (deleted) subtask keeps showing under its parent: DELETE /tasks/:id only sets archivedAt (TasksService.remove, tasks.service.ts:672) and TasksService.findOne (tasks.service.ts:110) loads `subtasks` with no archivedAt filter, so GET /tasks/:parent still lists it. After Sajol clicks the cross, the row stays in the panel and the heading stays 'Subtasks (0/1)' instead of dropping; the activity entry 'archived' is recorded and the DELETE returns 200.");
  const ws = await workspace(baseline.orgA.id, "Subtask Del Co");
  const rafi = await ws.add("member", "Rafi");
  const sajol = await ws.add("admin", "Sajol");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const title = `PM-143 parent ${uid()}`;
  const parent = await makeTask(ws.ownerApi, p.listId, title);
  const sub = await makeTask(ws.ownerApi, p.listId, "Draft copy", { parentTaskId: parent.id });

  const r = await signedIn(browser, rafi.acct);
  const rp = await openTask(r.page, p.listId, title);
  const li = rp.locator("li", { hasText: "Draft copy" });
  await li.hover();
  await expect(li).toBeVisible();
  await expect(li.getByTitle("Delete subtask")).toHaveCount(0);
  await expect(li.getByText("✕")).toHaveCount(0);
  await r.ctx.close();
  const del = await rafi.api.delete(`tasks/${sub.id}`);
  expect(del.status()).toBe(403);
  expect((await taskById(ws.ownerApi, sub.id)).subtasks).toBeDefined();

  const s = await signedIn(browser, sajol.acct);
  const sp = await openTask(s.page, p.listId, title);
  await expect(heading(sp)).toHaveText("Subtasks (0/1)");
  const gone = s.page.waitForResponse((x) => new URL(x.url()).pathname === `/api/tasks/${sub.id}` && x.request().method() === "DELETE");
  await sp.locator("li", { hasText: "Draft copy" }).getByTitle("Delete subtask").click();
  expect((await gone).status()).toBeLessThan(300);
  await expect.soft(sp.locator("li", { hasText: "Draft copy" }), "the archived subtask's row leaves the panel").toHaveCount(0);
  await expect.soft(heading(sp), "the counter drops").toHaveText("Subtasks");
  await s.ctx.close();
  expect.soft((await taskById(ws.ownerApi, parent.id)).subtasks, "GET /tasks/:parent no longer lists the archived subtask").toHaveLength(0);
  const acts = (await activityOf(ws.ownerApi, sub.id)) as any;
  const entries: any[] = Array.isArray(acts) ? acts : acts.entries ?? [];
  expect(entries.map((e) => e.action)).toContain("archived");
});

test("TC-29-07 Viewer/guest cannot add subtasks", async ({ baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Subtask Rights Co");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const riverside = await project(ws, "Riverside", [{ acct: nadia.acct, role: "viewer" }, { acct: rafi.acct }]);
  const harbour = await project(ws, "Harbour", [{ acct: rafi.acct, role: "viewer" }]);
  const rTask = await makeTask(ws.ownerApi, riverside.listId, `Riverside ${uid()}`);
  const hTask = await makeTask(ws.ownerApi, harbour.listId, `Harbour ${uid()}`);
  // Positive control: Rafi (contributor on Riverside) can add one.
  expect((await rafi.api.post("tasks", { data: { listId: riverside.listId, title: "control", parentTaskId: rTask.id } })).status()).toBe(201);

  const g = await nadia.api.post("tasks", { data: { listId: riverside.listId, title: "x", parentTaskId: rTask.id } });
  expect(g.status()).toBe(403);
  const v = await rafi.api.post("tasks", { data: { listId: harbour.listId, title: "x", parentTaskId: hTask.id } });
  expect(v.status()).toBe(403);
  expect(((await v.json()) as { message: string }).message).toBe("You're a viewer on this project - read-only");
  expect((await taskById(ws.ownerApi, hTask.id)).subtasks).toHaveLength(0);
  expect((await taskById(ws.ownerApi, rTask.id)).subtasks).toHaveLength(1); // only the control
});

test("TC-29-08 Cross-org parent is rejected", async ({ baseline, uid }) => {
  const a = await workspace(baseline.orgA.id, "Parent A Co");
  const b = await workspace(baseline.orgA.id, "Parent B Co", "Olga");
  const pa = await project(a, "Riverside", []);
  const pb = await project(b, "Harbour", []);
  const ta = await makeTask(a.ownerApi, pa.listId, `Org A ${uid()}`);
  const res = await b.ownerApi.post("tasks", { data: { listId: pb.listId, title: "x", parentTaskId: ta.id } });
  expect(res.status()).toBe(404);
  expect(((await res.json()) as { message: string }).message).toBe("Parent task not found");
  expect((await taskById(a.ownerApi, ta.id)).subtasks).toHaveLength(0);
  const list = await json<{ title: string }[]>(await b.ownerApi.get(`tasks?listId=${pb.listId}`), "b tasks");
  expect(list.map((t) => t.title)).not.toContain("x");
});
