import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { activityOf, json, makeTask, project, signedIn, statusesOf, taskById, tasksOfList, workspace } from "./helpers.js";

/** The labelled row of the task panel ("Status", "Priority", ...). */
const field = (panel: Locator, label: string) => panel.getByText(label, { exact: true }).first().locator("..");
const openTask = async (page: Page, listId: string, title: string) => {
  await page.goto(`/l/${listId}`);
  await page.getByRole("button").filter({ hasText: title }).first().click();
  const panel = page.getByTestId("task-panel");
  await expect(panel).toBeVisible();
  return panel;
};
const notificationsOf = async (api: APIRequestContext, tab = "all") => json<{ verb: string; title: string; body: string | null; entityId: string }[]>(await api.get(`notifications?tab=${tab}`), "notifications");

test("TC-24-01 Create a task from the list quick input", async ({ browser, baseline, finding }) => {
  finding("The task created from the quick input carries no PM-nnn reference: tasks.reference stays null for every task created through POST /tasks (TasksService.create, tasks.service.ts:276, never assigns one), so the list row has no reference. Everything else in the case holds (201, row in the 'To Do' group, input clears, 'created this task' activity).");
  const ws = await workspace(baseline.orgA.id, "Quick Add Co");
  const sajol = await ws.add("admin", "Sajol");
  const p = await project(ws, "Riverside", []);
  const statuses = await statusesOf(ws.ownerApi, p.spaceId);
  expect(statuses.map((s) => s.name)).toEqual(["To Do", "In Progress", "In Review", "Done"]);

  const { page, ctx } = await signedIn(browser, sajol.acct);
  await page.goto(`/l/${p.listId}`);
  // The quick input files the task under statuses[0]; wait for the statuses (the "To Do" group header) before typing so the test does not race that load.
  await expect(page.getByRole("button", { name: /^▾ To Do/ })).toBeVisible();
  const input = page.getByPlaceholder("+ Add task…");
  await input.fill("Write onboarding copy");
  const created = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/tasks" && r.request().method() === "POST");
  await input.press("Enter");
  const res = await created;
  expect(res.status()).toBe(201);
  const body = (await res.json()) as { id: string; reference: string | null };

  const row = page.getByRole("button").filter({ hasText: "Write onboarding copy" }).first();
  await expect(row).toBeVisible();
  await expect(input).toHaveValue(""); // cleared
  // The row sits in the "To Do" group: the group's container holds its header and its rows.
  const group = page.getByRole("button", { name: /^▾ To Do/ }).locator("..");
  await expect(group.getByText("Write onboarding copy")).toBeVisible();
  expect.soft(body.reference ?? "(null)", "the created task has a reference").toMatch(/^[A-Z]+-\d+$/);
  await expect.soft(row, "the list row shows the reference").toContainText(/[A-Z]+-\d+/);

  await row.click();
  const panel = page.getByTestId("task-panel");
  await panel.getByRole("button", { name: "activity" }).click();
  await expect(panel.locator("li", { hasText: "created this task" })).toContainText("Sajol");
  await ctx.close();
});

test("TC-24-02 Set status, priority, dates and assignee from the panel", async ({ browser, baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Fields Co");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", []);
  const title = `PM-143 fields ${uid()}`;
  const task = await makeTask(ws.ownerApi, p.listId, title);
  const statuses = await statusesOf(ws.ownerApi, p.spaceId);
  const inProgress = statuses.find((s) => s.name === "In Progress")!;
  // Rafi starts outside the project team: assigning him must put him on it.
  const before = await json<{ id: string }[]>(await ws.ownerApi.get(`projects/${p.id}/members`), "team before");
  expect(before.map((m) => m.id)).not.toContain(rafi.acct.id);

  const { page, ctx } = await signedIn(browser, sajol.acct);
  // Slow each write a little so the footer's transient "saving…" can be seen.
  await page.route(`**/api/tasks/${task.id}`, async (route) => {
    if (route.request().method() === "PATCH") await new Promise((r) => setTimeout(r, 600));
    await route.continue();
  });
  const writes: { method: string; path: string; body: any }[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith(`/api/tasks/${task.id}`) && ["PATCH", "POST"].includes(r.method())) writes.push({ method: r.method(), path: u.pathname, body: r.postDataJSON() });
  });

  const panel = await openTask(page, p.listId, title);
  await field(panel, "Status").getByRole("combobox").selectOption({ label: "In Progress" });
  await expect(panel.getByText("saving…")).toBeVisible();
  await expect(panel.getByText("saving…")).toHaveCount(0);
  await field(panel, "Priority").getByRole("combobox").selectOption({ label: "High" });
  await field(panel, "Start date").locator("input[type=date]").fill("2026-09-22");
  await field(panel, "Due date").locator("input[type=date]").fill("2026-09-30");
  await field(panel, "Assignees").getByRole("combobox").selectOption({ label: "Rafi" });
  await expect.poll(() => writes.length).toBe(5);
  expect(writes.map((w) => `${w.method} ${w.path.replace(task.id, ":id")}`)).toEqual(["PATCH /api/tasks/:id", "PATCH /api/tasks/:id", "PATCH /api/tasks/:id", "PATCH /api/tasks/:id", "POST /api/tasks/:id/assignees"]); // each control fires its own request
  expect(writes[0]!.body).toEqual({ statusId: inProgress.id });
  expect(writes[1]!.body).toEqual({ priority: "high" });
  expect(writes[2]!.body).toEqual({ startDate: "2026-09-22T00:00:00.000Z" });
  expect(writes[3]!.body).toEqual({ dueDate: "2026-09-30T00:00:00.000Z" });
  expect(writes[4]!.body).toEqual({ userId: rafi.acct.id });

  // The row in the list.
  await page.keyboard.press("Escape");
  const row = page.getByRole("button").filter({ hasText: title }).first();
  await expect(row.locator("select[title='Change status']")).toHaveValue(inProgress.id);
  await expect(row.locator("span:has(> svg)", { hasText: "High" })).toBeVisible();
  await expect(row.getByText("Sep 30", { exact: true })).toBeVisible();
  await expect(row.getByTitle("Rafi", { exact: true })).toBeVisible();
  await ctx.close();

  const saved = await taskById(ws.ownerApi, task.id);
  expect(saved).toMatchObject({ statusId: inProgress.id, priority: "high", startDate: "2026-09-22T00:00:00.000Z", dueDate: "2026-09-30T00:00:00.000Z" });
  expect(saved.assignees.map((a) => a.user.id)).toEqual([rafi.acct.id]);
  // Rafi's inbox and the project team.
  const inbox = await notificationsOf(rafi.api);
  const note = inbox.find((n) => n.verb === "assigned" && n.entityId === task.id);
  expect(note, "Rafi has an 'assigned' notification for the task").toBeTruthy();
  expect(note!.body).toBe("assigned this task");
  expect(note!.title).toBe(title);
  const team = await json<{ id: string }[]>(await ws.ownerApi.get(`projects/${p.id}/members`), "team after");
  expect(team.map((m) => m.id)).toContain(rafi.acct.id);
});

test("TC-24-03 Moving to a done status stamps completion and posts to chat", async ({ browser, baseline, uid, finding }) => {
  finding("(1) The panel's Activity tab does not show the change just made: TaskDetail's save.onSuccess (TaskDetail.tsx, the `save` mutation) invalidates only [\"task\", id] and [\"tasks\", listId], never [\"activity\", id] (TaskCollaboration.tsx), so the open panel keeps showing 'created this task' only until it is closed and reopened (after which 'marked this complete (In Progress → Done)' is there). (2) The channel line reads 'completed <title>' without the PM-nnn reference because POST /tasks never assigns task.reference (see TC-24-01).");
  const ws = await workspace(baseline.orgA.id, "Done Co");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", []);
  const title = `Write onboarding copy ${uid()}`; // (no reference-looking text in the title: the chat-line reference check below must not match it)
  const statuses = await statusesOf(ws.ownerApi, p.spaceId);
  const inProgress = statuses.find((s) => s.name === "In Progress")!;
  const done = statuses.find((s) => s.name === "Done")!;
  const task = await makeTask(ws.ownerApi, p.listId, title, { statusId: inProgress.id, assigneeIds: [rafi.acct.id] }); // Rafi follows it as the assignee
  const channelId = (await json<{ stats: { channelId: string } }>(await ws.ownerApi.get(`projects/${p.id}`), "project")).stats.channelId;
  expect(channelId, "the project has a chat channel").toBeTruthy();
  expect((await taskById(ws.ownerApi, task.id)).completedAt).toBeNull();

  const { page, ctx } = await signedIn(browser, sajol.acct);
  const panel = await openTask(page, p.listId, title);
  const patch = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/tasks/${task.id}` && r.request().method() === "PATCH");
  await field(panel, "Status").getByRole("combobox").selectOption({ label: "Done" });
  expect((await patch).status()).toBe(200);
  const after = await taskById(ws.ownerApi, task.id);
  expect(after.statusId).toBe(done.id);
  expect(after.completedAt, "completedAt is stamped").toBeTruthy();

  await panel.getByRole("button", { name: "activity" }).click();
  await expect.soft(panel.getByText("marked this complete (In Progress → Done)"), "the open panel's Activity tab shows the completion").toBeVisible();
  await page.keyboard.press("Escape");
  const row = page.getByRole("button").filter({ hasText: title }).first();
  await expect(row.locator("span.truncate", { hasText: title })).toHaveCSS("text-decoration-line", "line-through");
  // Reopened (fresh fetch), the entry is there and reads as the case says.
  await row.click();
  await page.getByTestId("task-panel").getByRole("button", { name: "activity" }).click();
  await expect(page.getByTestId("task-panel").getByText("marked this complete (In Progress → Done)")).toBeVisible();
  await ctx.close();

  // The project channel line, with a link back to the task.
  const msgs = await json<{ kind: string; body: string; meta: { link?: string; type?: string } | null }[]>(await ws.ownerApi.get(`chat/channels/${channelId}/messages`), "channel messages");
  const line = msgs.find((m) => m.kind === "system" && m.body.startsWith("completed"));
  expect(line, "the channel got a 'completed …' line").toBeTruthy();
  expect(line!.body).toContain(title);
  expect(line!.meta?.link).toBe(`/t/${task.id}`);
  expect.soft(line!.body, "the chat line starts with the task's reference, as in 'completed PM-143 …'").toMatch(/^completed [A-Z]+-\d+ /);
  // Followers: Rafi (the assignee) is notified.
  const inbox = await notificationsOf(rafi.api);
  expect(inbox.some((n) => n.verb === "completed" && n.entityId === task.id)).toBe(true);
});

test("TC-24-08 Viewer role cannot edit; non-member gets 404", async ({ browser, baseline, uid, finding }) => {
  finding("POST /tasks/:id/assignees accepts a project viewer: TasksController.addAssignee (tasks.controller.ts, the @Post(':id/assignees') handler) has @Roles but never calls access.assertCanContributeTask, unlike PATCH /tasks/:id, so a viewer can assign anyone to a Harbour task (200) while the same viewer's PATCH correctly answers 403 \"You're a viewer on this project - read-only\". The Delta checks (API 404, page 'That task could not be found.') hold.");
  const ws = await workspace(baseline.orgA.id, "Viewer Co");
  const rafi = await ws.add("member", "Rafi");
  const harbour = await project(ws, "Harbour", [{ acct: rafi.acct, role: "viewer" }]);
  const delta = await project(ws, "Delta", []);
  const own = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const hTask = await makeTask(ws.ownerApi, harbour.listId, `Harbour task ${uid()}`);
  const dTask = await makeTask(ws.ownerApi, delta.listId, `Delta task ${uid()}`);
  const rTask = await makeTask(ws.ownerApi, own.listId, `Riverside task ${uid()}`);

  // Positive control: as a contributor on Riverside the same calls work.
  expect((await rafi.api.patch(`tasks/${rTask.id}`, { data: { priority: "high" } })).status()).toBe(200);
  expect((await rafi.api.post(`tasks/${rTask.id}/assignees`, { data: { userId: rafi.acct.id } })).status()).toBeLessThan(300);

  const patch = await rafi.api.patch(`tasks/${hTask.id}`, { data: { priority: "high" } });
  expect(patch.status()).toBe(403);
  expect(((await patch.json()) as { message: string }).message).toBe("You're a viewer on this project - read-only");
  const assign = await rafi.api.post(`tasks/${hTask.id}/assignees`, { data: { userId: rafi.acct.id } });
  expect.soft([401, 403, 404], `a viewer's POST /tasks/:id/assignees answered ${assign.status()}`).toContain(assign.status());
  expect.soft((await taskById(ws.ownerApi, hTask.id)).assignees, "the viewer's assignment was stored").toHaveLength(0);
  expect((await taskById(ws.ownerApi, hTask.id)).priority, "the rejected PATCH changed nothing").toBeNull();

  const get = await rafi.api.get(`tasks/${dTask.id}`);
  expect(get.status()).toBe(404);
  expect(((await get.json()) as { message: string }).message).toBe("Task not found");
  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto(`/t/${dTask.id}`);
  await expect(page.getByText("That task could not be found.")).toBeVisible();
  await ctx.close();
});

test("TC-24-09 Guest can read but not write; member cannot delete", async ({ browser, baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Guest Tasks Co");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: nadia.acct, role: "viewer" }]);
  const title = `PM-143 guarded ${uid()}`;
  const task = await makeTask(ws.ownerApi, p.listId, title);

  const list = await nadia.api.get(`tasks?listId=${p.listId}`);
  expect(list.status()).toBe(200);
  expect(((await list.json()) as { id: string }[]).map((t) => t.id)).toContain(task.id);
  const create = await nadia.api.post("tasks", { data: { listId: p.listId, title: "guest task" } });
  expect(create.status()).toBe(403);
  const patch = await nadia.api.patch(`tasks/${task.id}`, { data: { priority: "urgent" } });
  expect(patch.status()).toBe(403);
  expect((await tasksOfList(ws.ownerApi, p.listId)).map((t) => t.title)).toEqual([title]); // nothing created
  expect((await taskById(ws.ownerApi, task.id)).priority).toBeNull();

  // Rafi (member): no Delete button, and DELETE answers 403. Positive control: the admin's panel has the button.
  const { page, ctx } = await signedIn(browser, rafi.acct);
  const panel = await openTask(page, p.listId, title);
  await expect(panel.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
  await ctx.close();
  const del = await rafi.api.delete(`tasks/${task.id}`);
  expect(del.status()).toBe(403);
  expect((await tasksOfList(ws.ownerApi, p.listId)).map((t) => t.id)).toEqual([task.id]); // still there
  const adminView = await signedIn(browser, ws.owner);
  const adminPanel = await openTask(adminView.page, p.listId, title);
  await expect(adminPanel.getByRole("button", { name: "Delete", exact: true })).toBeVisible();
  await adminView.ctx.close();
});

test("TC-24-11 Cross-tenant task access is blocked", async ({ baseline, uid, finding }) => {
  finding("POST /tasks with the listId of another organization's list answers 201 instead of 404 'List not found': TasksController.create calls access.assertCanContributeList, which returns immediately for an admin (project-access.service.ts:76 isAdmin shortcut) without looking the list up, and TasksService.create (tasks.service.ts:276) inserts the row with the caller's organizationId and the foreign listId without validating the list. The planted row is not visible in org A's own list reads (they filter by organization), and the GET/PATCH/assignees/DELETE halves all answer 404 'Task not found' as expected.");
  const a = await workspace(baseline.orgA.id, "Tenant A Tasks");
  const b = await workspace(baseline.orgA.id, "Tenant B Tasks", "Olga");
  const pa = await project(a, "Riverside", []);
  const title = `T-A ${uid()}`;
  const ta = await makeTask(a.ownerApi, pa.listId, title);
  // The case names an org B admin (the org B owner is one): every call must answer "not found".
  const api = b.ownerApi;
  for (const [label, res] of [
    ["GET", await api.get(`tasks/${ta.id}`)],
    ["PATCH", await api.patch(`tasks/${ta.id}`, { data: { title: "hijacked" } })],
    ["POST assignees", await api.post(`tasks/${ta.id}/assignees`, { data: { userId: b.owner.id } })],
    ["DELETE", await api.delete(`tasks/${ta.id}`)],
  ] as const) {
    expect(res.status(), label).toBe(404);
    expect(((await res.json()) as { message: string }).message, `${label} message`).toBe("Task not found");
  }
  const create = await b.ownerApi.post("tasks", { data: { listId: pa.listId, title: "planted" } });
  expect.soft(create.status(), `POST /tasks into an org A list answered ${create.status()}`).toBe(404);
  if (create.status() === 404) expect(((await create.json()) as { message: string }).message).toBe("List not found");

  // Nothing in org A changed.
  const rows = await tasksOfList(a.ownerApi, pa.listId);
  expect(rows.map((t) => t.title)).toEqual([title]);
  expect(rows[0]!.assignees).toHaveLength(0);
  const act = await activityOf(a.ownerApi, ta.id);
  expect(JSON.stringify(act)).not.toContain("hijacked");
});
