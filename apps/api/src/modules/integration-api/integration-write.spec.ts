import { describe, expect, it } from "vitest";
import { ADMIN_A, MEMBER_A, ORG_A, ORG_B, ADMIN_B, PROJ_A1, PROJ_A2, SPACE_A1, SPACE_A2, harness, makeTask, uuid } from "./integration-api.fakes.js";

const LIST_A1 = uuid(400);
const LIST_A2 = uuid(401);
const STATUS = (n: number, name: string, category: "not_started" | "active" | "done", position: number) => ({ id: uuid(n), orgId: ORG_A, spaceId: SPACE_A1, name, category, position });
function seeded() {
  const h = harness();
  h.store.statuses.push(STATUS(300, "To Do", "not_started", 1), STATUS(301, "Doing", "active", 2), STATUS(302, "Review", "active", 3), STATUS(303, "Done", "done", 4));
  return h;
}
const create = (body: Record<string, unknown>) => ({ method: "POST", path: "/tasks", args: [body], body });

describe("integration write routes", () => {
  it("POST /projects with a limited token is 403 missing_scope", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:write"], [PROJ_A1]);
    const r = await h.request("createProject", token, { method: "POST", path: "/projects", args: [{ name: "X" }], body: { name: "X" } });
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ code: "missing_scope" });
    expect(h.svc.calls.createProject).toHaveLength(0);
  });

  it("POST /projects creates through ProjectsService and returns lists and statuses", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["projects:write", "projects:read"]);
    const r = await h.request("createProject", token, { method: "POST", path: "/projects", args: [{ name: "Orbit", client_name: "4S" }], body: {} });
    expect(r.status).toBe(201);
    expect(h.svc.calls.createProject[0]).toEqual([ORG_A, ADMIN_A, { name: "Orbit", clientName: "4S" }]);
    expect(r.body).toMatchObject({ name: "Orbit", lists: [{ name: "Tasks" }] });
    expect(h.store.audit[0]).toMatchObject({ entityType: "project", outcome: "ok" });
  });

  it("POST /tasks into a list outside the token's projects is 404", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:write"], [PROJ_A1]);
    const r = await h.request("createTask", token, create({ list_id: LIST_A2, title: "x" }));
    expect(r.status).toBe(404);
    expect(h.svc.calls.createTask).toHaveLength(0);
  });

  it("parent_task_id of a subtask is 400 subtask_depth", async () => {
    const h = seeded();
    h.store.tasks.push(makeTask({ id: uuid(10), organizationId: ORG_A, spaceId: SPACE_A1, listId: LIST_A1, projectId: PROJ_A1 }));
    h.store.tasks.push(makeTask({ id: uuid(11), organizationId: ORG_A, spaceId: SPACE_A1, listId: LIST_A1, projectId: PROJ_A1, parentTaskId: uuid(10) }));
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:write"]);
    const r = await h.request("createTask", token, create({ list_id: LIST_A1, title: "x", parent_task_id: uuid(11) }));
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ code: "subtask_depth" });
  });

  it("parent_task_id in another list is 400 parent_list_mismatch and creates nothing", async () => {
    const h = seeded();
    h.store.tasks.push(makeTask({ id: uuid(12), organizationId: ORG_A, spaceId: SPACE_A2, listId: LIST_A2, projectId: PROJ_A2 }));
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:write"]);
    const r = await h.request("createTask", token, create({ list_id: LIST_A1, title: "x", parent_task_id: uuid(12) }));
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ code: "parent_list_mismatch" });
    expect(h.svc.calls.createTask).toHaveLength(0);
    const ok = await h.request("createTask", token, create({ list_id: LIST_A2, title: "y", parent_task_id: uuid(12) }));
    expect(ok.status).toBe(201);
  });

  it("a trashed parent is 404", async () => {
    const h = seeded();
    h.store.tasks.push(makeTask({ id: uuid(13), organizationId: ORG_A, spaceId: SPACE_A1, listId: LIST_A1, projectId: PROJ_A1, archivedAt: new Date("2026-11-02T00:00:00Z") }));
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:write"]);
    const r = await h.request("createTask", token, create({ list_id: LIST_A1, title: "x", parent_task_id: uuid(13) }));
    expect(r.status).toBe(404);
    expect(h.svc.calls.createTask).toHaveLength(0);
  });

  it("writes on a trashed task are 404; reading it still works", async () => {
    const h = seeded();
    h.store.tasks.push(makeTask({ id: uuid(24), organizationId: ORG_A, spaceId: SPACE_A1, listId: LIST_A1, projectId: PROJ_A1 }));
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:write", "tasks:read", "comments:write"]);
    expect((await h.request("trashTask", token, { method: "DELETE", path: "/tasks/:id", args: [uuid(24)] })).status).toBe(200);
    const archivedAt = h.store.tasks.find((t) => t.id === uuid(24))!.archivedAt;
    expect((await h.request("trashTask", token, { method: "DELETE", path: "/tasks/:id", args: [uuid(24)] })).status).toBe(404);
    expect((await h.request("patch", token, { method: "PATCH", path: "/tasks/:id", args: [uuid(24), { title: "t" }] })).status).toBe(404);
    expect((await h.request("comment", token, { method: "POST", path: "/tasks/:id/comments", args: [uuid(24), { body: "c" }] })).status).toBe(404);
    expect((await h.request("link", token, { method: "POST", path: "/tasks/:id/links", args: [uuid(24), { url: "https://x.test" }] })).status).toBe(404);
    expect(h.svc.calls.remove).toHaveLength(1);
    expect(h.svc.calls.update.length + h.svc.calls.comment.length + h.svc.calls.link.length).toBe(0);
    expect(h.store.tasks.find((t) => t.id === uuid(24))!.archivedAt).toBe(archivedAt);
    expect((await h.request("get", token, { method: "GET", path: "/tasks/:id", args: [uuid(24)] })).status).toBe(200);
  });

  it("assignee outside the org is 400 unknown_assignees and creates nothing", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:write"]);
    const before = h.store.tasks.length;
    const r = await h.request("createTask", token, create({ list_id: LIST_A1, title: "x", assignee_ids: [MEMBER_A, ADMIN_B] }));
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ code: "unknown_assignees" });
    expect(h.store.tasks.length).toBe(before);
    expect(JSON.stringify(h.store.audit[0])).not.toContain(ADMIN_B);
  });

  it("status_category maps to the first status of that category", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:write"]);
    const r = await h.request("createTask", token, create({ list_id: LIST_A1, title: "x", status_category: "active", assignee_ids: [MEMBER_A], estimate_minutes: 90, priority: "high" }));
    expect(r.status).toBe(201);
    expect(h.svc.calls.createTask[0]![2]).toMatchObject({ listId: LIST_A1, title: "x", statusId: uuid(301), assigneeIds: [MEMBER_A], timeEstimateMinutes: 90, priority: "high" });
    expect(r.body).toMatchObject({ title: "x", status: { name: "Doing" }, estimate_minutes: 90, priority: "high", assignees: [{ id: MEMBER_A, name: "Member A" }] });
  });

  it("status position 0 orders it first", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["projects:write"]);
    const r = await h.request("createStatus", token, { method: "POST", path: "/projects/:id/statuses", args: [PROJ_A1, { name: "Backlog", category: "not_started", position: 0 }], body: {} });
    expect(r.status).toBe(201);
    const order = h.store.statuses.filter((s) => s.spaceId === SPACE_A1).sort((a, b) => a.position - b.position).map((s) => s.name);
    expect(order).toEqual(["Backlog", "To Do", "Doing", "Review", "Done"]);
  });

  it("POST /projects/:id/lists creates a list in the project's space", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["projects:write"]);
    const r = await h.request("createList", token, { method: "POST", path: "/projects/:id/lists", args: [PROJ_A1, { name: "Phase 1" }], body: {} });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ name: "Phase 1" });
    expect(h.svc.calls.createList[0]).toEqual([ORG_A, SPACE_A1, "Phase 1"]);
  });

  it("DELETE trashes via TasksService.remove once with the creator as actor", async () => {
    const h = seeded();
    h.store.tasks.push(makeTask({ id: uuid(20), organizationId: ORG_A, spaceId: SPACE_A1, listId: LIST_A1, projectId: PROJ_A1 }));
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:write"]);
    const r = await h.request("trashTask", token, { method: "DELETE", path: "/tasks/:id", args: [uuid(20)] });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ id: uuid(20), trashed: true });
    expect(h.svc.calls.remove).toEqual([[ORG_A, ADMIN_A, uuid(20)]]);
  });

  it("a trashed task shows up for pollers (updated_at moves with archived_at)", async () => {
    const h = seeded();
    h.store.tasks.push(makeTask({ id: uuid(23), organizationId: ORG_A, spaceId: SPACE_A1, listId: LIST_A1, projectId: PROJ_A1 }));
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:write", "tasks:read"]);
    await h.request("trashTask", token, { method: "DELETE", path: "/tasks/:id", args: [uuid(23)] });
    const since = "2026-11-18T00:00:00.000Z";
    const r = await h.request("list", token, { method: "GET", path: "/tasks", args: [{ updated_since: since }] });
    expect(r.status).toBe(200);
    const data = (r.body as { data: { id: string; archived_at: string | null }[] }).data;
    expect(data.map((t) => t.id)).toEqual([uuid(23)]);
    expect(data[0]!.archived_at).not.toBeNull();
  });

  it("PATCH accepts title, assignees, estimate and priority", async () => {
    const h = seeded();
    h.store.tasks.push(makeTask({ id: uuid(21), organizationId: ORG_A, spaceId: SPACE_A1, listId: LIST_A1, projectId: PROJ_A1 }));
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:write"]);
    const body = { title: "New", assignee_ids: [MEMBER_A], estimate_minutes: 30, priority: "low" };
    const r = await h.request("patch", token, { method: "PATCH", path: "/tasks/:id", args: [uuid(21), body], body });
    expect(r.status).toBe(200);
    expect(h.svc.calls.update[0]![3]).toMatchObject({ title: "New", assigneeIds: [MEMBER_A], timeEstimateMinutes: 30, priority: "low" });
  });

  it("a created task's audit row has entity_type task and its id", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:write"]);
    const r = await h.request("createTask", token, create({ list_id: LIST_A1, title: "x" }));
    const id = (r.body as { id: string }).id;
    expect(h.store.audit[0]).toMatchObject({ entityType: "task", entityId: id, outcome: "ok", status: 201 });
  });

  it("PATCH, comment and link audit rows name what they touched", async () => {
    const h = seeded();
    h.store.tasks.push(makeTask({ id: uuid(22), organizationId: ORG_A, spaceId: SPACE_A1, listId: LIST_A1, projectId: PROJ_A1 }));
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:write", "comments:write"]);
    await h.request("patch", token, { method: "PATCH", path: "/tasks/:id", args: [uuid(22), { title: "t" }] });
    await h.request("comment", token, { method: "POST", path: "/tasks/:id/comments", args: [uuid(22), { body: "c" }] });
    await h.request("link", token, { method: "POST", path: "/tasks/:id/links", args: [uuid(22), { url: "https://x.test" }] });
    expect(h.store.audit.map((r) => [r.entityType, r.entityId])).toEqual([["task", uuid(22)], ["comment", uuid(7001)], ["link", uuid(8001)]]);
  });

  it("a write in another org's list is 404", async () => {
    const h = seeded();
    const token = await h.mint(ORG_B, ADMIN_B, ["tasks:write"]);
    const r = await h.request("createTask", token, create({ list_id: LIST_A1, title: "x" }));
    expect(r.status).toBe(404);
    expect(PROJ_A2).toBeTruthy();
  });
});
