import { test, expect } from "../../src/fixtures.js";
import { activityOf, apiCall, ensureStage, fullTask, json, listRow, makeTask, mkMilestone, otherOrg, project, refusal, signedIn, statusIdOf, tasksOfList, workspace } from "./helpers.js";

type Result = { id: string; ok: boolean; error?: string };
type BulkRes = { updated: number; failed: Result[]; results: Result[] };
type Entry = { action: string; changes: { field: string; from: unknown; to: unknown }[] };
const entries = async (api: Parameters<typeof activityOf>[0], id: string) => (await activityOf(api, id)) as Entry[];

test("TC-35-01 Bulk status change", async ({ browser, baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Bulk Status Co");
  const sajol = await ws.add("admin", "Sajol");
  const p = await project(ws, "Riverside");
  const todo = await statusIdOf(ws.ownerApi, p.spaceId, "To Do");
  const inReview = await statusIdOf(ws.ownerApi, p.spaceId, "In Review");
  const tag = uid();
  const titles = Array.from({ length: 12 }, (_, i) => `Bulk ${tag} ${String(i + 1).padStart(2, "0")}`);
  const ids: Record<string, string> = {};
  for (const t of titles) ids[t] = (await makeTask(ws.ownerApi, p.listId, t, { statusId: todo })).id;
  const picked = [titles[1]!, titles[4]!, titles[8]!];

  const { page, ctx } = await signedIn(browser, sajol.acct);
  await page.goto(`/l/${p.listId}`);
  await expect(listRow(page, titles[0]!)).toBeVisible();
  for (const t of picked) await listRow(page, t).getByRole("checkbox", { name: "Select task" }).check();
  await expect(page.getByText("3 selected")).toBeVisible();
  await expect(page.getByRole("button", { name: "select all 12" })).toBeVisible();

  const statusSelect = page.getByRole("combobox").filter({ has: page.getByRole("option", { name: "Status…" }) });
  const [res] = await Promise.all([page.waitForResponse(apiCall("tasks/bulk", "PATCH")), statusSelect.selectOption({ label: "In Review" })]);
  expect(res.status()).toBe(200);
  const body = (await res.json()) as BulkRes;
  expect(body.updated).toBe(3);
  expect(body.failed).toEqual([]);

  for (const t of picked) await expect(listRow(page, t)).toContainText("In Review");
  await expect(page.getByRole("checkbox", { name: "Select task", checked: true })).toHaveCount(0); // selection cleared
  await expect(page.getByText("selected", { exact: false }).filter({ hasText: /^\d+ selected/ })).toHaveCount(0);

  // every selected task moved; every unselected control task did not
  for (const t of titles) expect((await fullTask(ws.ownerApi, ids[t]!)).statusId, t).toBe(picked.includes(t) ? inReview : todo);
  // each selected task's activity records the move into In Review
  for (const t of picked) {
    const moved = (await entries(ws.ownerApi, ids[t]!)).filter((e) => e.changes.some((c) => c.field === "statusId" && c.from === todo && c.to === inReview));
    expect(moved, `${t} activity`).toHaveLength(1);
    expect(moved[0]!.action).toBe("status_changed");
    await page.goto(`/t/${ids[t]!}`);
    const panel = page.getByTestId("task-panel");
    await panel.getByRole("button", { name: "activity" }).click();
    await expect(panel.getByText(/moved To Do → In Review/)).toBeVisible();
  }
  await ctx.close();
});

test("TC-35-06 Move to a list in another space", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Bulk Move Co");
  const sajol = await ws.add("admin", "Sajol");
  const p = await project(ws, "Riverside");
  const inReview = await statusIdOf(ws.ownerApi, p.spaceId, "In Review");
  const design = await ensureStage(ws.ownerApi, p.id, "Design");
  const m1 = await mkMilestone(ws.ownerApi, p.id, "M1");
  const pm = await makeTask(ws.ownerApi, p.listId, "PM-143 move me", { statusId: inReview, stageId: design.id, milestoneId: m1.id });
  const subs = [await makeTask(ws.ownerApi, p.listId, "PM-143 sub one", { parentTaskId: pm.id, statusId: inReview }), await makeTask(ws.ownerApi, p.listId, "PM-143 sub two", { parentTaskId: pm.id, statusId: inReview })];
  const control = await makeTask(ws.ownerApi, p.listId, "PM-143 control stays", { statusId: inReview, stageId: design.id });

  // Ops › Backlog: another space whose first status is Backlog
  const ops = await json<{ id: string; firstListId: string }>(await ws.ownerApi.post("spaces", { data: { name: "Ops" } }), "space Ops");
  const opsStatuses = await json<{ id: string; name: string }[]>(await ws.ownerApi.get(`spaces/${ops.id}/statuses`), "ops statuses");
  const backlogStatus = opsStatuses[0]!;
  await json(await ws.ownerApi.patch(`statuses/${backlogStatus.id}`, { data: { name: "Backlog" } }), "rename first status");
  const backlog = await json<{ id: string }>(await ws.ownerApi.post(`spaces/${ops.id}/lists`, { data: { name: "Backlog" } }), "list Backlog");

  const { page, ctx } = await signedIn(browser, sajol.acct);
  await page.goto(`/l/${p.listId}`);
  await listRow(page, "PM-143 move me").getByRole("checkbox", { name: "Select task" }).check();
  await expect(page.getByText("1 selected")).toBeVisible();
  const moveSelect = page.getByRole("combobox").filter({ has: page.getByRole("option", { name: "Move to list…" }) });
  const [res] = await Promise.all([page.waitForResponse(apiCall("tasks/bulk", "PATCH")), moveSelect.selectOption({ label: "Ops › Backlog" })]);
  expect(res.status()).toBe(200);
  expect(((await res.json()) as BulkRes).updated).toBe(1);

  // verified through the API: list, status, stage and milestone of the task and both subtasks
  for (const id of [pm.id, ...subs.map((s) => s.id)]) {
    const t = await fullTask(ws.ownerApi, id);
    expect(t.listId, `${t.title} list`).toBe(backlog.id);
    expect(t.statusId, `${t.title} status`).toBe(backlogStatus.id);
    expect(t.stageId, `${t.title} stage`).toBeNull();
    expect(t.milestoneId, `${t.title} milestone`).toBeNull();
  }
  const moved = (await entries(ws.ownerApi, pm.id)).filter((e) => e.action === "moved");
  expect(moved).toHaveLength(1);
  expect(moved[0]!.changes).toEqual([{ field: "listId", from: p.listId, to: backlog.id }]);
  // the unselected control did not move
  const c = await fullTask(ws.ownerApi, control.id);
  expect([c.listId, c.statusId, c.stageId]).toEqual([p.listId, inReview, design.id]);

  // the lists: Riverside no longer has it, Ops does
  await expect(listRow(page, "PM-143 control stays")).toBeVisible();
  await expect(listRow(page, "PM-143 move me")).toHaveCount(0);
  expect((await tasksOfList(ws.ownerApi, p.listId)).map((t) => t.id)).toEqual([control.id]);
  expect((await tasksOfList(ws.ownerApi, backlog.id)).map((t) => t.id)).toEqual([pm.id]);
  await page.goto(`/l/${backlog.id}`);
  await expect(listRow(page, "PM-143 move me")).toBeVisible();
  await ctx.close();
});

test("TC-35-10 Guest and viewer are blocked", async ({ baseline, finding }) => {
  finding("PATCH /tasks/bulk lets a project VIEWER change a task: Rafi (viewer on Harbour) bulk-patched Harbour task H-1 to priority low and results[] marks it ok:true. The bulk handler (TasksController.bulk, tasks.controller.ts, @Patch(\"bulk\")) only has @Roles(owner, admin, member) and passes straight to TasksService.bulkUpdate, which checks the org but never calls ProjectAccessService.assertCanContributeTask (the single-task PATCH :id does, row 85). Guest Nadia is correctly refused with 403.");
  const ws = await workspace(baseline.orgA.id, "Bulk Roles Co");
  const nadia = await ws.add("guest", "Nadia");
  const rafi = await ws.add("member", "Rafi");
  const riverside = await project(ws, "Riverside", [{ acct: rafi.acct, role: "contributor" }, { acct: nadia.acct, role: "viewer" }]);
  const harbour = await project(ws, "Harbour", [{ acct: rafi.acct, role: "viewer" }]);
  const R1 = await makeTask(ws.ownerApi, riverside.listId, "R-1");
  const H1 = await makeTask(ws.ownerApi, harbour.listId, "H-1");
  const prio = async (id: string) => (await fullTask(ws.ownerApi, id)).priority;
  const [r0, h0] = [await prio(R1.id), await prio(H1.id)];
  expect(r0).not.toBe("low");

  // 1: Nadia
  const n = await nadia.api.patch("tasks/bulk", { data: { ids: [R1.id], patch: { priority: "low" } } });
  expect(n.status()).toBe(403);
  expect(await prio(R1.id), "Nadia changed nothing").toBe(r0);

  // 2: Rafi, viewer on Harbour, contributor on Riverside
  const r = await rafi.api.patch("tasks/bulk", { data: { ids: [H1.id, R1.id], patch: { priority: "low" } } });
  expect(r.status(), "control: the endpoint works for a member").toBeLessThan(300);
  const body = (await r.json()) as BulkRes;
  expect(body.results.find((x) => x.id === R1.id)?.ok, "R-1 updated").toBe(true);
  expect(await prio(R1.id)).toBe("low");
  const h = body.results.find((x) => x.id === H1.id)!;
  expect.soft(h.ok, "H-1 (viewer) is expected to fail with a permission error").toBe(false);
  expect.soft(h.error ?? "", "a permission error in results[]").toMatch(/viewer|read-only|permission/i);
  expect.soft(await prio(H1.id), "H-1 unchanged").toBe(h0);
});

test("TC-35-11 Cross-tenant ids and lists", async ({ baseline }) => {
  const a = await workspace(baseline.orgA.id, "Bulk Tenant A Co");
  const pA = await project(a, "Riverside A");
  const A1 = await makeTask(a.ownerApi, pA.listId, "A1");
  const A2 = await makeTask(a.ownerApi, pA.listId, "A2");
  const { ws: b, admin } = await otherOrg(baseline.orgA.id, "Bulk Tenant B Co");
  const pB = await project(b, "Harbour B");
  const bStatus = await statusIdOf(b.ownerApi, pB.spaceId, "In Review");
  const own = await makeTask(b.ownerApi, pB.listId, "own");
  const snapshot = async () => [await fullTask(a.ownerApi, A1.id), await fullTask(a.ownerApi, A2.id)].map((t) => [t.listId, t.statusId, t.priority]);
  const aBefore = await snapshot();

  const r1 = await admin.api.patch("tasks/bulk", { data: { ids: [A1.id, A2.id], patch: { statusId: bStatus } } });
  expect(r1.status()).toBeLessThan(300);
  const b1 = (await r1.json()) as BulkRes;
  expect(b1.updated).toBe(0);
  expect(b1.failed.map((f) => f.id).sort()).toEqual([A1.id, A2.id].sort());
  for (const f of b1.failed) expect(f.error).toBe("Task not found");

  const r2 = await admin.api.patch("tasks/bulk", { data: { ids: [own.id], patch: { listId: pA.listId } } });
  expect(r2.status()).toBe(404);
  expect(await refusal(r2)).toBe("Target list not found");

  expect(await snapshot(), "org A data unchanged").toEqual(aBefore);
  expect((await fullTask(b.ownerApi, own.id)).listId, "the own task did not move").toBe(pB.listId);
  expect((await tasksOfList(a.ownerApi, pA.listId)).map((t) => t.id).sort()).toEqual([A1.id, A2.id].sort());
  // control: the same endpoint changes org B's own task
  const ok = await admin.api.patch("tasks/bulk", { data: { ids: [own.id], patch: { statusId: bStatus } } });
  expect(((await ok.json()) as BulkRes).updated).toBe(1);
  expect((await fullTask(b.ownerApi, own.id)).statusId).toBe(bStatus);
});
