import { BadRequestException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { ROLES } from "../auth/auth.decorators.js";
import { ADMIN_A, ADMIN_B, ORG_A, ORG_B, PROJ_A1, PROJ_A2, PROJ_B1, SPACE_A1, harness, makeTask, uuid } from "./integration-api.fakes.js";
import { IntegrationTokensController } from "./integration-tokens.controller.js";

describe("integration read routes", () => {
  it("GET /me echoes scopes and limits", async () => {
    const h = harness();
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:read"], [PROJ_A1]);
    const r = await h.request("me", token, { method: "GET", path: "/me" });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ organization_id: ORG_A, token_id: h.store.tokens[0]!.id, token_name: "test", scopes: ["tasks:read"], project_ids: [PROJ_A1] });
  });

  it("GET /members excludes deactivated", async () => {
    const h = harness();
    const token = await h.mint(ORG_A, ADMIN_A, ["members:read"]);
    const r = await h.request("members", token, { method: "GET", path: "/members" });
    expect(r.status).toBe(200);
    expect((r.body as { email: string }[]).map((m) => m.email)).toEqual(["admin@a.test", "member@a.test"]);
    expect(Object.keys((r.body as object[])[0]!)).toEqual(["id", "name", "email", "role"]);
  });

  it("GET /projects for a limited token returns only its projects", async () => {
    const h = harness();
    const token = await h.mint(ORG_A, ADMIN_A, ["projects:read"], [PROJ_A2]);
    const r = await h.request("projects", token, { method: "GET", path: "/projects" });
    expect((r.body as { id: string }[]).map((p) => p.id)).toEqual([PROJ_A2]);
    const all = await h.request("projects", await h.mint(ORG_A, ADMIN_A, ["projects:read"]), { method: "GET", path: "/projects" });
    expect((all.body as { id: string }[]).map((p) => p.id).sort()).toEqual([PROJ_A1, PROJ_A2].sort());
  });

  it("GET /projects/:id of another org is 404", async () => {
    const h = harness();
    const token = await h.mint(ORG_A, ADMIN_A, ["projects:read"]);
    const r = await h.request("project", token, { method: "GET", path: "/projects/:id", args: [PROJ_B1] });
    expect(r.status).toBe(404);
    const limited = await h.mint(ORG_A, ADMIN_A, ["projects:read"], [PROJ_A1]);
    expect((await h.request("project", limited, { method: "GET", path: "/projects/:id", args: [PROJ_A2] })).status).toBe(404);
  });

  it("statuses come back in position order", async () => {
    const h = harness();
    h.store.statuses.push(
      { id: uuid(302), orgId: ORG_A, spaceId: SPACE_A1, name: "Done", category: "done", position: 2 },
      { id: uuid(300), orgId: ORG_A, spaceId: SPACE_A1, name: "Backlog", category: "not_started", position: 0 },
      { id: uuid(301), orgId: ORG_A, spaceId: SPACE_A1, name: "Doing", category: "active", position: 1 },
    );
    const token = await h.mint(ORG_A, ADMIN_A, ["projects:read"]);
    const r = await h.request("project", token, { method: "GET", path: "/projects/:id", args: [PROJ_A1] });
    const body = r.body as { statuses: { name: string; position: number }[]; lists: { id: string; name: string }[] };
    expect(body.statuses.map((s) => s.name)).toEqual(["Backlog", "Doing", "Done"]);
    expect(body.lists).toEqual([{ id: uuid(400), name: "Tasks" }]);
  });

  it("GET /audit returns only this token's rows", async () => {
    const h = harness();
    const mine = await h.mint(ORG_A, ADMIN_A, ["audit:read", "projects:read"]);
    const other = await h.mint(ORG_A, ADMIN_A, ["projects:read"]);
    await h.request("projects", other, { method: "GET", path: "/projects" });
    await h.request("projects", mine, { method: "GET", path: "/projects" });
    const r = await h.request("audit", mine, { method: "GET", path: "/audit", args: [{}] });
    const rows = (r.body as { data: { token_id: string; route: string }[] }).data;
    expect(rows.every((x) => x.token_id === h.store.tokens[0]!.id)).toBe(true);
    expect(rows.map((x) => x.route)).toEqual(["GET /projects"]);
  });

  it("GET /audit?outcome=issues excludes ok rows", async () => {
    const h = harness();
    const token = await h.mint(ORG_A, ADMIN_A, ["audit:read", "projects:read"]);
    await h.request("projects", token, { method: "GET", path: "/projects" });
    await h.request("project", token, { method: "GET", path: "/projects/:id", args: [PROJ_B1] });
    const r = await h.request("audit", token, { method: "GET", path: "/audit", args: [{ outcome: "issues" }] });
    const rows = (r.body as { data: { outcome: string; status: number }[] }).data;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: "not_found", status: 404 });
  });

  it("admin audit routes are owner/admin only and see the whole workspace", async () => {
    expect(Reflect.getMetadata(ROLES, IntegrationTokensController)).toEqual(["owner", "admin"]);
    const h = harness();
    const t1 = await h.mint(ORG_A, ADMIN_A, ["projects:read"]);
    const t2 = await h.mint(ORG_B, ADMIN_B, ["projects:read"]);
    await h.request("project", t1, { method: "GET", path: "/projects/:id", args: [PROJ_B1] });
    await h.request("project", t2, { method: "GET", path: "/projects/:id", args: [PROJ_A1] });
    const ctl = new IntegrationTokensController(h.tokens, h.read);
    const page = await ctl.workspaceAudit({ orgId: ORG_A, userId: ADMIN_A } as never, { outcome: "issues" });
    expect(page.data.map((r) => r.organization_id)).toEqual([ORG_A]);
  });

  it("a trashed project and everything under it is gone (404 / empty / token create 400)", async () => {
    const h = harness();
    h.store.tasks.push(makeTask({ id: uuid(30), organizationId: ORG_A, spaceId: SPACE_A1, listId: uuid(400) }));
    const token = await h.mint(ORG_A, ADMIN_A, ["projects:read", "projects:write", "tasks:read", "tasks:write"]);
    h.store.projects.find((p) => p.id === PROJ_A1)!.archivedAt = new Date("2026-11-20T00:00:00Z");
    expect((await h.request("project", token, { method: "GET", path: "/projects/:id", args: [PROJ_A1] })).status).toBe(404);
    expect((await h.request("createList", token, { method: "POST", path: "/projects/:id/lists", args: [PROJ_A1, { name: "L" }] })).status).toBe(404);
    expect((await h.request("get", token, { method: "GET", path: "/tasks/:id", args: [uuid(30)] })).status).toBe(404);
    const list = await h.request("list", token, { method: "GET", path: "/tasks", args: [{}] });
    expect((list.body as { data: unknown[] }).data).toEqual([]);
    const create = { list_id: uuid(400), title: "x" };
    expect((await h.request("createTask", token, { method: "POST", path: "/tasks", args: [create], body: create })).status).toBe(404);
    expect(h.svc.calls.createList.length + h.svc.calls.createTask.length).toBe(0);
    await expect(h.mint(ORG_A, ADMIN_A, ["tasks:read"], [PROJ_A1])).rejects.toThrow(BadRequestException);
  });

  it("a bad admin audit query is 400, not a ZodError 500", async () => {
    const h = harness();
    const ctl = new IntegrationTokensController(h.tokens, h.read);
    const auth = { orgId: ORG_A, userId: ADMIN_A } as never;
    expect(() => ctl.workspaceAudit(auth, { limit: "9999" })).toThrow(BadRequestException);
    expect(() => ctl.tokenAudit(auth, uuid(1), { outcome: "nope" })).toThrow(BadRequestException);
  });
});
