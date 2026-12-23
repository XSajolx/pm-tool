import { describe, expect, it } from "vitest";
import { Reflector } from "@nestjs/core";
import { db } from "../../db/index.js";
import { ROLES } from "../auth/auth.decorators.js";
import { IntegrationTokensController } from "./integration-tokens.controller.js";
import { buildGetTaskQuery, buildListTasksQuery } from "./integration-store.drizzle.js";
import { ORG_A, uuid } from "./integration-api.fakes.js";

// The client is lazy (vitest.config points it at a closed port): toSQL() never connects.
describe("Drizzle store SQL keeps the tenant boundary", () => {
  it("list query filters by organization on tasks and on every join", () => {
    const { sql, params } = buildListTasksQuery(db, {
      orgId: ORG_A,
      updatedSince: new Date("2026-11-01T00:00:00Z"),
      spaceIds: [uuid(1)],
      after: { updatedAt: "2026-11-12 10:00:00.123456+00", id: uuid(2) },
      limit: 101,
    }).toSQL();
    expect(sql).toMatch(/where \(\("tasks"\."organization_id" = \$1/);
    expect(params[0]).toBe(ORG_A);
    expect(sql).toContain('("projects"."id" is null or "projects"."archived_at" is null)');
    for (const t of ["lists", "projects", "statuses", "contacts"]) {
      expect(sql).toContain(`"${t}"."organization_id" = "tasks"."organization_id"`);
    }
    expect(sql).toContain('order by "tasks"."updated_at" asc, "tasks"."id" asc');
    expect(sql).toContain("::timestamptz");
    expect(params).toContain("2026-11-12 10:00:00.123456+00");
  });

  it("single-task query filters by organization and id", () => {
    const { sql, params } = buildGetTaskQuery(db, ORG_A, uuid(9)).toSQL();
    expect(sql).toMatch(/where \(\("tasks"\."organization_id" = \$1 and "tasks"\."id" = \$2\) and \("projects"\."id" is null or "projects"\."archived_at" is null\)\)/);
    expect(params.slice(0, 2)).toEqual([ORG_A, uuid(9)]);
  });
});

describe("token admin routes", () => {
  it("are restricted to owners and admins", () => {
    expect(new Reflector().get(ROLES, IntegrationTokensController)).toEqual(["owner", "admin"]);
  });
});
