import { test, expect } from "../../src/fixtures.js";
import { apiCall, ensureStage, fullTask, json, makeTask, mkMilestone, mkTag, mkTemplate, project, refusal, signedIn, statusesOf, templatesOf, workspace, MESSAGE_403_ADMIN, otherOrg } from "./helpers.js";

const START_RIVERSIDE = "2026-09-01T00:00:00.000Z";

/** Riverside as TC-33-01 sets it up: start 2026-09-01, task A (due 09-08, subtask due 09-10, tag design, stage Design, milestone "Design sign-off" 09-15) and undated task B. */
async function riversideList(ws: Awaited<ReturnType<typeof workspace>>) {
  const p = await project(ws, "Riverside", [], { startDate: START_RIVERSIDE });
  const design = await ensureStage(ws.ownerApi, p.id, "Design");
  const ms = await mkMilestone(ws.ownerApi, p.id, "Design sign-off", { targetDate: "2026-09-15T00:00:00.000Z" });
  const a = await makeTask(ws.ownerApi, p.listId, "Task A", { dueDate: "2026-09-08T00:00:00.000Z", stageId: design.id, milestoneId: ms.id });
  await makeTask(ws.ownerApi, p.listId, "Task A subtask", { parentTaskId: a.id, dueDate: "2026-09-10T00:00:00.000Z" });
  await makeTask(ws.ownerApi, p.listId, "Task B");
  const tag = await mkTag(ws.ownerApi, "design");
  await json(await ws.ownerApi.post(`tasks/${a.id}/tags`, { data: { tagId: tag.id } }), "tag task A");
  return { p, a };
}

test("TC-33-01 Save a list as a template with offsets", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Templates Save Co");
  const { p } = await riversideList(ws);
  const { page, ctx } = await signedIn(browser, ws.owner);
  await page.goto(`/l/${p.listId}`);

  await page.getByRole("button", { name: "Save as template", exact: true }).click();
  const nameInput = page.getByPlaceholder("Template name");
  await expect(nameInput).toHaveValue("Tasks template"); // "keep Tasks template"
  const [res] = await Promise.all([page.waitForResponse(apiCall("task-templates/from-list", "POST")), page.getByRole("button", { name: "Save", exact: true }).click()]);
  expect(res.status()).toBe(201);
  await expect(page.getByText("Saved “Tasks template” — apply it from any project page.")).toBeVisible();

  const all = await templatesOf(ws.ownerApi);
  const t = all.filter((x) => x.name === "Tasks template");
  expect(t, "exactly one template named Tasks template").toHaveLength(1);
  expect(t[0]!.taskCount).toBe(2);
  expect(t[0]!.subtaskCount).toBe(1);
  expect(t[0]!.milestoneCount).toBeGreaterThanOrEqual(1);
  const a = t[0]!.items.find((i) => i.title === "Task A")!;
  const b = t[0]!.items.find((i) => i.title === "Task B")!;
  expect(a.dueOffsetDays).toBe(7);
  expect(a.subtasks).toHaveLength(1);
  expect(a.subtasks[0]!.dueOffsetDays).toBe(9);
  expect(a.stageName).toBe("Design");
  expect(a.milestoneName).toBe("Design sign-off");
  expect(a.tags).toEqual(["design"]);
  expect(b.dueOffsetDays).toBeNull();
  expect(t[0]!.milestones.find((m) => m.name === "Design sign-off")?.offsetDays, "the milestone is stored as an offset too").toBe(14);
  await ctx.close();
});

test("TC-33-02 Apply to a project with a start date", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Templates Apply Co");
  const { p } = await riversideList(ws);
  const tpl = await mkTemplate(ws.ownerApi, p.listId, "Tasks template"); // the TC-33-01 template
  const kiosk = await project(ws, "Kiosk", [], { startDate: "2026-11-01T00:00:00.000Z" });
  await ensureStage(ws.ownerApi, kiosk.id, "Discovery");
  const kioskDesign = await ensureStage(ws.ownerApi, kiosk.id, "Design");
  expect(await json<unknown[]>(await ws.ownerApi.get(`projects/${kiosk.id}/milestones`), "kiosk milestones"), "Kiosk starts with no milestones").toHaveLength(0);

  const { page, ctx } = await signedIn(browser, ws.owner);
  await page.goto(`/projects/${kiosk.id}`);
  await expect(page.getByText("Apply a task list template")).toBeVisible();
  await page.getByRole("combobox").filter({ has: page.getByRole("option", { name: "Choose a template…" }) }).selectOption({ label: "Tasks template (2 tasks, 1 milestones)" });
  await page.getByRole("combobox").filter({ has: page.getByRole("option", { name: "Into: first list" }) }).selectOption({ label: "Into: first list" });
  const [res] = await Promise.all([page.waitForResponse(apiCall(`task-templates/${tpl.id}/apply`, "POST")), page.getByRole("button", { name: "Apply template", exact: true }).click()]);
  expect(res.status()).toBeLessThan(300);
  await expect(page.getByText("Added 2 tasks, 1 subtasks and 1 milestones.")).toBeVisible();

  const rows = await json<{ id: string; title: string }[]>(await ws.ownerApi.get(`tasks?listId=${kiosk.listId}`), "kiosk tasks");
  const aRow = rows.find((r) => r.title === "Task A")!;
  const bRow = rows.find((r) => r.title === "Task B")!;
  expect(aRow && bRow, "both template tasks exist in Kiosk's first list").toBeTruthy();
  const a = await fullTask(ws.ownerApi, aRow.id);
  const b = await fullTask(ws.ownerApi, bRow.id);
  const firstStatus = (await statusesOf(ws.ownerApi, kiosk.spaceId))[0]!.id;
  expect(a.dueDate).toBe("2026-11-08T00:00:00.000Z");
  expect(a.subtasks).toHaveLength(1);
  expect(a.subtasks[0]!.dueDate).toBe("2026-11-10T00:00:00.000Z");
  expect(b.dueDate).toBeNull();
  expect(a.stageId, "A staged under Kiosk's own Design (matched by name)").toBe(kioskDesign.id);
  const ms = await json<{ id: string; name: string; targetDate: string | null }[]>(await ws.ownerApi.get(`projects/${kiosk.id}/milestones`), "kiosk milestones");
  expect(ms).toHaveLength(1);
  expect(ms[0]!.name).toBe("Design sign-off");
  expect(ms[0]!.targetDate).toBe("2026-11-15T00:00:00.000Z");
  expect(a.milestoneId, "A linked to the new milestone").toBe(ms[0]!.id);
  expect(a.tags.map((x) => x.name)).toEqual(["design"]);
  for (const t of [a, b, ...a.subtasks]) {
    expect(t.statusId, `${t.title} in Kiosk's first status`).toBe(firstStatus);
    expect(t.assignees, `${t.title} has no assignees`).toHaveLength(0);
  }
  await ctx.close();
});

test("TC-33-07 Members create/apply; only admins rename/delete", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Templates Roles Co");
  const rafi = await ws.add("member", "Rafi");
  const { p } = await riversideList(ws);
  const T = await mkTemplate(ws.ownerApi, p.listId, "Tasks template");
  const before = await templatesOf(ws.ownerApi);

  // 1: Rafi
  const created = await rafi.api.post("task-templates/from-list", { data: { listId: p.listId, name: "Rafi's template" } });
  expect(created.status(), "member can create (2xx)").toBeLessThan(300);
  expect(created.ok()).toBe(true);
  const applied = await rafi.api.post(`task-templates/${T.id}/apply`, { data: { projectId: p.id } });
  expect(applied.status(), "member can apply (2xx)").toBeLessThan(300);
  const patch = await rafi.api.patch(`task-templates/${T.id}`, { data: { name: "x" } });
  expect(patch.status()).toBe(403);
  expect(await refusal(patch)).toBe(MESSAGE_403_ADMIN);
  const del = await rafi.api.delete(`task-templates/${T.id}`);
  expect(del.status()).toBe(403);
  expect(await refusal(del)).toBe(MESSAGE_403_ADMIN);
  const after = await templatesOf(ws.ownerApi);
  expect(after.find((t) => t.id === T.id)?.name, "the refused PATCH/DELETE changed nothing").toBe("Tasks template");
  expect(after.map((t) => t.id).sort(), "the only change is Rafi's own new template").toEqual([...before.map((t) => t.id), (await created.json()).id].sort());

  // 2: Sakif
  const sPatch = await ws.ownerApi.patch(`task-templates/${T.id}`, { data: { name: "x" } });
  expect(sPatch.status()).toBe(200);
  expect((await sPatch.json()).name).toBe("x");
  const sDel = await ws.ownerApi.delete(`task-templates/${T.id}`);
  expect(sDel.status()).toBeLessThan(300);
  expect(await sDel.json()).toMatchObject({ id: T.id, deleted: true });
  expect((await templatesOf(ws.ownerApi)).map((t) => t.id), "T left the library").not.toContain(T.id);
});

test("TC-33-09 Templates are tenant-scoped", async ({ baseline }) => {
  const a = await workspace(baseline.orgA.id, "Templates Tenant A Co");
  const { p: pA } = await riversideList(a);
  const TA = await mkTemplate(a.ownerApi, pA.listId, "Tasks template");
  const { ws: b, admin } = await otherOrg(baseline.orgA.id, "Templates Tenant B Co");
  const pB = await project(b, "Harbour B");
  await makeTask(b.ownerApi, pB.listId, "B task");
  const TB = await mkTemplate(b.ownerApi, pB.listId, "B template"); // positive control: org B has a library of its own
  const bTasksBefore = await json<unknown[]>(await admin.api.get(`tasks?listId=${pB.listId}`), "b tasks");

  const list = await templatesOf(admin.api);
  expect(list.map((t) => t.id)).toEqual([TB.id]);
  expect(list.map((t) => t.id)).not.toContain(TA.id);

  const apply = await admin.api.post(`task-templates/${TA.id}/apply`, { data: { projectId: pB.id } });
  expect(apply.status()).toBe(404);
  expect(await refusal(apply)).toBe("Template not found");
  const from = await admin.api.post("task-templates/from-list", { data: { listId: pA.listId, name: "stolen" } });
  expect(from.status()).toBe(404);
  expect(await refusal(from)).toBe("List not found");

  // read-back: nothing changed on either side
  expect(await json<unknown[]>(await admin.api.get(`tasks?listId=${pB.listId}`), "b tasks after")).toHaveLength(bTasksBefore.length);
  expect((await templatesOf(admin.api)).map((t) => t.id)).toEqual([TB.id]);
  expect((await templatesOf(a.ownerApi)).map((t) => t.id)).toEqual([TA.id]);
  expect(await json<unknown[]>(await a.ownerApi.get(`tasks?listId=${pA.listId}`), "a tasks")).toHaveLength(2);
  // control: the same apply call works for org B's own template
  const ok = await admin.api.post(`task-templates/${TB.id}/apply`, { data: { projectId: pB.id } });
  expect(ok.status()).toBeLessThan(300);
  expect(await json<unknown[]>(await admin.api.get(`tasks?listId=${pB.listId}`), "b tasks applied")).toHaveLength(bTasksBefore.length + 1);
});
