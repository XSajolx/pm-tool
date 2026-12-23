import { beforeEach, describe, expect, it } from "vitest";
import { BadRequestException, ForbiddenException, NotFoundException } from "@nestjs/common";
import {
  ADMIN_A,
  ADMIN_B,
  ORG_A,
  ORG_B,
  PROJ_A1,
  PROJ_A2,
  PROJ_B1,
  SPACE_A1,
  SPACE_A2,
  SPACE_B1,
  harness,
  makeTask,
  uuid,
} from "./integration-api.fakes.js";

type H = ReturnType<typeof harness>;
type Page = { data: { id: string; title: string }[]; has_more: boolean; next_cursor: string | null };

const T = (s: string) => new Date(`2026-11-${s}Z`);
const A1 = uuid(101), A2 = uuid(102), A3 = uuid(103), A4 = uuid(104), B1 = uuid(201);
const ST_TODO = uuid(301), ST_DOING = uuid(302), ST_DONE_2 = uuid(303), ST_DONE_1 = uuid(304), ST_OTHER_SPACE = uuid(305);

function seed(h: H) {
  h.store.tasks.push(
    makeTask({ id: A1, organizationId: ORG_A, spaceId: SPACE_A1, updatedAt: T("10T10:00:00.000"), title: "Survey" }),
    makeTask({ id: A2, organizationId: ORG_A, spaceId: SPACE_A1, updatedAt: T("12T10:00:00.000"), title: "CAD",
      contactId: uuid(401), contactEmail: "rahim@client.test", contactPhone: "+8801000000000", statusId: ST_TODO, statusName: "To do", statusCategory: "not_started" }),
    // Same timestamp as A2: the cursor must not skip or repeat it.
    makeTask({ id: A3, organizationId: ORG_A, spaceId: SPACE_A2, updatedAt: T("12T10:00:00.000"), title: "Permit" }),
    makeTask({ id: A4, organizationId: ORG_A, spaceId: SPACE_A2, updatedAt: T("15T10:00:00.000"), title: "Handover" }),
    makeTask({ id: B1, organizationId: ORG_B, spaceId: SPACE_B1, updatedAt: T("11T10:00:00.000"), title: "Other tenant" }),
  );
  h.store.tags.set(A2, ["followthrough"]);
  h.store.statuses.push(
    { id: ST_TODO, orgId: ORG_A, spaceId: SPACE_A1, name: "To do", category: "not_started", position: 0 },
    { id: ST_DOING, orgId: ORG_A, spaceId: SPACE_A1, name: "Doing", category: "active", position: 1 },
    { id: ST_DONE_2, orgId: ORG_A, spaceId: SPACE_A1, name: "Shipped", category: "done", position: 3 },
    { id: ST_DONE_1, orgId: ORG_A, spaceId: SPACE_A1, name: "Done", category: "done", position: 2 },
    { id: ST_OTHER_SPACE, orgId: ORG_A, spaceId: SPACE_A2, name: "Done", category: "done", position: 0 },
  );
}

const ALL = ["tasks:read", "tasks:write", "comments:write"];

describe("integration API v1", () => {
  let h: H;
  let tokenA: string;
  beforeEach(async () => {
    h = harness();
    seed(h);
    tokenA = await h.mint(ORG_A, ADMIN_A, ALL);
  });

  describe("GET /tasks", () => {
    it("lists only the token's organization, in change order (change_xid) then id", async () => {
      const { body } = await h.call("list", tokenA, {});
      const page = body as Page;
      expect(page.data.map((t) => t.id)).toEqual([A1, A2, A3, A4]);
      expect(page.has_more).toBe(false);
    });

    it("tenant isolation: org B's token never sees org A's tasks and vice versa", async () => {
      const tokenB = await h.mint(ORG_B, ADMIN_B, ALL);
      const b = (await h.call("list", tokenB, {})).body as Page;
      expect(b.data.map((t) => t.id)).toEqual([B1]);
      await expect(h.call("get", tokenB, A1)).rejects.toBeInstanceOf(NotFoundException);
      await expect(h.call("get", tokenA, B1)).rejects.toBeInstanceOf(NotFoundException);
      await expect(h.call("patch", tokenB, A1, { due_at: null })).rejects.toBeInstanceOf(NotFoundException);
      await expect(h.call("comment", tokenB, A1, { body: "x" })).rejects.toBeInstanceOf(NotFoundException);
      await expect(h.call("link", tokenB, A1, { url: "https://x.test" })).rejects.toBeInstanceOf(NotFoundException);
      // Asking for another org's project id yields nothing, not its tasks.
      const cross = (await h.call("list", tokenA, { project_ids: PROJ_B1 })).body as Page;
      expect(cross.data).toEqual([]);
      expect(h.svc.calls.update.length + h.svc.calls.comment.length + h.svc.calls.link.length).toBe(0);
    });

    it("pages with a cursor without skipping or repeating equal timestamps", async () => {
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 10; i++) {
        const page = (await h.call("list", tokenA, { limit: "1", ...(cursor ? { cursor } : {}) })).body as Page;
        seen.push(...page.data.map((t) => t.id));
        if (!page.has_more) break;
        cursor = page.next_cursor!;
      }
      expect(seen).toEqual([A1, A2, A3, A4]);
    });

    it("the last cursor is reusable for the next poll", async () => {
      const first = (await h.call("list", tokenA, {})).body as Page;
      const again = (await h.call("list", tokenA, { cursor: first.next_cursor })).body as Page;
      expect(again.data).toEqual([]);
      expect(again.next_cursor).toBe(first.next_cursor);
    });

    it("a write that commits late (earlier updated_at) is not skipped by the cursor", async () => {
      const first = (await h.call("list", tokenA, {})).body as Page;
      // Transaction X stamps updated_at, then is still running; Y starts later and commits first.
      const x = h.store.tasks.find((t) => t.id === A1)!;
      const y = h.store.tasks.find((t) => t.id === A2)!;
      x.updatedAt = T("18T10:00:00.000");
      x.changeXid = h.store.nextXid();
      y.updatedAt = T("18T10:00:01.000");
      y.changeXid = h.store.nextXid();
      h.store.xminHorizon = Number(x.changeXid); // X still running: nothing from it or later is visible yet
      const during = (await h.call("list", tokenA, { cursor: first.next_cursor })).body as Page;
      expect(during.data).toEqual([]);
      h.store.xminHorizon = null; // X commits
      const after = (await h.call("list", tokenA, { cursor: during.next_cursor })).body as Page;
      expect(after.data.map((t) => t.id)).toEqual([A1, A2]);
    });

    it("filters by updated_since", async () => {
      const page = (await h.call("list", tokenA, { updated_since: "2026-11-12T10:00:00Z" })).body as Page;
      expect(page.data.map((t) => t.id)).toEqual([A2, A3, A4]);
    });

    it("filters by project_ids", async () => {
      const page = (await h.call("list", tokenA, { project_ids: PROJ_A2 })).body as Page;
      expect(page.data.map((t) => t.id)).toEqual([A3, A4]);
    });

    it("a project-limited token sees only its projects", async () => {
      const limited = await h.mint(ORG_A, ADMIN_A, ALL, [PROJ_A1]);
      const page = (await h.call("list", limited, {})).body as Page;
      expect(page.data.map((t) => t.id)).toEqual([A1, A2]);
      await expect(h.call("list", limited, { project_ids: `${PROJ_A1},${PROJ_A2}` })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(h.call("get", limited, A3)).rejects.toBeInstanceOf(NotFoundException);
      await expect(h.call("patch", limited, A3, { due_at: null })).rejects.toBeInstanceOf(NotFoundException);
      await expect(h.call("comment", limited, A4, { body: "x" })).rejects.toBeInstanceOf(NotFoundException);
      await expect(h.call("link", limited, A4, { url: "https://x.test" })).rejects.toBeInstanceOf(NotFoundException);
    });

    it("a project-limited token never sees tasks outside any project", async () => {
      h.store.tasks.push(makeTask({ id: uuid(150), organizationId: ORG_A, spaceId: uuid(999), projectId: null }));
      const limited = await h.mint(ORG_A, ADMIN_A, ALL, [PROJ_A1]);
      await expect(h.call("get", limited, uuid(150))).rejects.toBeInstanceOf(NotFoundException);
      const unlimited = (await h.call("get", tokenA, uuid(150))).body as { project_id: string | null };
      expect(unlimited.project_id).toBeNull();
    });

    it("400 on bad query input", async () => {
      await expect(h.call("list", tokenA, { cursor: "garbage" })).rejects.toBeInstanceOf(BadRequestException);
      await expect(h.call("list", tokenA, { updated_since: "yesterday" })).rejects.toBeInstanceOf(BadRequestException);
      await expect(h.call("list", tokenA, { project_ids: "not-a-uuid" })).rejects.toBeInstanceOf(BadRequestException);
      await expect(h.call("list", tokenA, { limit: "500" })).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe("GET /tasks/:id", () => {
    it("returns the generic task shape", async () => {
      const { body } = await h.call("get", tokenA, A2);
      expect(body).toMatchObject({
        id: A2,
        title: "CAD",
        project_id: PROJ_A1,
        status: { id: ST_TODO, name: "To do", category: "not_started" },
        status_category: "not_started",
        due_at: null,
        contact: { email: "rahim@client.test", phone: "+8801000000000" },
        tags: ["followthrough"],
        updated_at: "2026-11-12T10:00:00.000Z",
      });
      expect((body as { url: string }).url).toMatch(new RegExp(`/t/${A2}$`));
    });

    it("404 for an unknown task", async () => {
      await expect(h.call("get", tokenA, uuid(4040))).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe("PATCH /tasks/:id", () => {
    it("maps status_category to the space's first status of that category (by position)", async () => {
      const { body } = await h.call("patch", tokenA, A1, { status_category: "done" });
      expect(h.svc.calls.update).toEqual([[ORG_A, ADMIN_A, A1, { statusId: ST_DONE_1 }]]);
      expect(body).toMatchObject({ status: { id: ST_DONE_1, category: "done" }, updated_at: "2026-11-18T12:00:00.000Z" });
    });

    it("accepts a status_id from the task's own space only", async () => {
      await h.call("patch", tokenA, A1, { status_id: ST_DOING });
      expect(h.svc.calls.update[0]).toEqual([ORG_A, ADMIN_A, A1, { statusId: ST_DOING }]);
      await expect(h.call("patch", tokenA, A1, { status_id: ST_OTHER_SPACE })).rejects.toBeInstanceOf(BadRequestException);
    });

    it("400 when the space has no status of that category", async () => {
      await expect(h.call("patch", tokenA, A1, { status_category: "closed" })).rejects.toBeInstanceOf(BadRequestException);
      expect(h.svc.calls.update).toHaveLength(0);
    });

    it("sets and clears due_at through the existing update path, acting as the token's creator", async () => {
      await h.call("patch", tokenA, A1, { due_at: "2026-11-20T09:00:00+06:00" });
      await h.call("patch", tokenA, A1, { due_at: null });
      expect(h.svc.calls.update).toEqual([
        [ORG_A, ADMIN_A, A1, { dueDate: "2026-11-20T03:00:00.000Z" }],
        [ORG_A, ADMIN_A, A1, { dueDate: null }],
      ]);
    });

    it("validates the body", async () => {
      for (const bad of [{}, { status_category: "done", status_id: ST_DONE_1 }, { status_category: "finished" }, { due_at: "soon" }, { bogus: "x" }]) {
        await expect(h.call("patch", tokenA, A1, bad)).rejects.toBeInstanceOf(BadRequestException);
      }
      expect(h.svc.calls.update).toHaveLength(0);
    });
  });

  describe("POST /tasks/:id/comments", () => {
    it("posts through CommentsService as the token's creator", async () => {
      const { body } = await h.call("comment", tokenA, A1, { body: "CAD received, thanks" });
      expect(h.svc.calls.comment).toEqual([[ORG_A, ADMIN_A, A1, { body: "CAD received, thanks" }]]);
      expect(body).toMatchObject({ task_id: A1, body: "CAD received, thanks" });
    });

    it("rejects an empty body", async () => {
      await expect(h.call("comment", tokenA, A1, { body: "   " })).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe("POST /tasks/:id/links", () => {
    it("adds a task link through LinkedFilesService", async () => {
      const { body } = await h.call("link", tokenA, A1, { url: "https://files.test/plan.pdf", title: "Plan" });
      expect(h.svc.calls.link).toEqual([[ORG_A, ADMIN_A, { entityType: "task", entityId: A1, url: "https://files.test/plan.pdf", name: "Plan" }]]);
      expect(body).toMatchObject({ task_id: A1, url: "https://files.test/plan.pdf", title: "Plan" });
    });

    it("only accepts http(s) urls", async () => {
      await expect(h.call("link", tokenA, A1, { url: "javascript:alert(1)" })).rejects.toBeInstanceOf(BadRequestException);
      await expect(h.call("link", tokenA, A1, { url: "ftp://x.test/a" })).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});

describe("token admin service", () => {
  it("returns the plaintext once and never lists it", async () => {
    const h = harness();
    const created = await h.tokens.create(ORG_A, ADMIN_A, { name: "FollowThrough", scopes: ["tasks:read"], project_ids: [PROJ_A1] });
    expect(created.token).toMatch(/^orbit_it_/);
    const listed = await h.tokens.list(ORG_A);
    expect(listed).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(created.token);
    expect(JSON.stringify(listed)).not.toContain(h.store.tokens[0]!.tokenHash);
    expect(await h.tokens.list(ORG_B)).toEqual([]);
  });

  it("rejects projects from another organization", async () => {
    const h = harness();
    await expect(h.tokens.create(ORG_A, ADMIN_A, { name: "x", scopes: ["tasks:read"], project_ids: [PROJ_B1] })).rejects.toBeInstanceOf(BadRequestException);
  });

  it("cannot revoke another organization's token", async () => {
    const h = harness();
    await h.tokens.create(ORG_B, ADMIN_B, { name: "x", scopes: ["tasks:read"] });
    await expect(h.tokens.revoke(ORG_A, h.store.tokens[0]!.id)).rejects.toBeInstanceOf(NotFoundException);
    expect(h.store.tokens[0]!.revokedAt).toBeNull();
  });
});
