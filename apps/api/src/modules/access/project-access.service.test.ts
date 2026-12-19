import { NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";

// The real module opens a database connection on import; these tests use a stub.
vi.mock("../../db/drizzle.module.js", () => ({ DRIZZLE: Symbol("DRIZZLE") }));
const { ProjectAccessService } = await import("./project-access.service.js");

/** A DB stub whose lookups find nothing (an id from another organisation) or one row. */
function service(found: { project?: object; list?: object; task?: object } = {}) {
  const db = {
    query: {
      projects: { findFirst: vi.fn(async () => found.project), findMany: vi.fn(async () => []) },
      projectMembers: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => undefined) },
      lists: { findFirst: vi.fn(async () => found.list) },
      tasks: { findFirst: vi.fn(async () => found.task) },
    },
  };
  return new ProjectAccessService(db as never);
}

const admin = { userId: "u", role: "admin" };
const owner = { userId: "u", role: "owner" };

describe("ProjectAccessService admin shortcuts stay inside the organisation", () => {
  it("assertProject: another organisation's project is not found, even for owners and admins", async () => {
    for (const v of [admin, owner]) {
      await expect(service().assertProject("org", v, "p")).rejects.toThrow(new NotFoundException("Project not found"));
      await expect(service({ project: { id: "p" } }).assertProject("org", v, "p")).resolves.toBeUndefined();
    }
  });

  it("assertList / assertCanContributeList: a foreign list is not found for an admin", async () => {
    await expect(service().assertList("org", admin, "l")).rejects.toThrow("List not found");
    await expect(service().assertCanContributeList("org", admin, "l")).rejects.toThrow("List not found");
    await expect(service({ list: { spaceId: "s" } }).assertCanContributeList("org", admin, "l")).resolves.toBeUndefined();
  });

  it("assertTask / assertCanContributeTask: a foreign task is not found for an admin", async () => {
    await expect(service().assertTask("org", admin, "t")).rejects.toThrow("Task not found");
    await expect(service().assertCanContributeTask("org", owner, "t")).rejects.toThrow("Task not found");
    await expect(service({ task: { listId: "l" } }).assertTask("org", admin, "t")).resolves.toBeUndefined();
    await expect(service({ task: { listId: "l" } }).assertCanContributeTask("org", admin, "t")).resolves.toBeUndefined();
  });
});
