import { describe, expect, it } from "vitest";
import { Reflector } from "@nestjs/core";
import { db } from "../../db/index.js";
import { ROLES } from "../auth/auth.decorators.js";
import { IntegrationTokensController } from "./integration-tokens.controller.js";
import { buildClaimIdempotentQuery, buildGetTaskQuery, buildListTasksQuery } from "./integration-store.drizzle.js";
import { ORG_A, uuid } from "./integration-api.fakes.js";

// The client is lazy (vitest.config points it at a closed port): toSQL() never connects.
describe("Drizzle store SQL keeps the tenant boundary", () => {
  it("list query filters by organization on tasks and on every join", () => {
    const { sql, params } = buildListTasksQuery(db, {
      orgId: ORG_A,
      updatedSince: new Date("2026-11-01T00:00:00Z"),
      spaceIds: [uuid(1)],
      after: { xid: "123456", id: uuid(2) },
      limit: 101,
    }).toSQL();
    expect(sql).toMatch(/where \(\("tasks"\."organization_id" = \$1/);
    expect(params[0]).toBe(ORG_A);
    expect(sql).toContain('("projects"."id" is null or "projects"."archived_at" is null)');
    for (const t of ["lists", "projects", "statuses", "contacts"]) {
      expect(sql).toContain(`"${t}"."organization_id" = "tasks"."organization_id"`);
    }
    // Commit-safe change feed: page on (change_xid, id), below the oldest running transaction.
    expect(sql).toContain('order by "tasks"."change_xid" asc, "tasks"."id" asc');
    expect(sql).toContain('"tasks"."change_xid" < pg_snapshot_xmin(pg_current_snapshot())::text::bigint');
    expect(sql).toMatch(/\("tasks"\."change_xid", "tasks"\."id"\) > \(\$\d+::bigint, \$\d+::uuid\)/);
    expect(params).toEqual(expect.arrayContaining(["123456", uuid(2)]));
    expect(sql).toContain('"tasks"."updated_at" >= ');
  });

  it("single-task query filters by organization and id", () => {
    const { sql, params } = buildGetTaskQuery(db, ORG_A, uuid(9)).toSQL();
    expect(sql).toMatch(/where \(\("tasks"\."organization_id" = \$1 and "tasks"\."id" = \$2\) and \("projects"\."id" is null or "projects"\."archived_at" is null\)\)/);
    expect(params.slice(0, 2)).toEqual([ORG_A, uuid(9)]);
  });
});

describe("idempotency claim", () => {
  it("is one upsert that only takes over expired or lease-expired pending rows", () => {
    const { sql, params } = buildClaimIdempotentQuery(db, { tokenId: uuid(1), key: "k", requestHash: "h" }, { ttlMs: 86_400_000, leaseMs: 60_000 }).toSQL();
    expect(sql).toMatch(/^insert into "integration_idempotency"/);
    expect(sql).toContain('on conflict ("token_id","key") do update set');
    expect(sql).toMatch(/where "integration_idempotency"\."created_at" < now\(\) - make_interval\(secs => \$\d+\) or \("integration_idempotency"\."status" = 0 and "integration_idempotency"\."created_at" < now\(\) - make_interval\(secs => \$\d+\)\)/);
    expect(params).toEqual(expect.arrayContaining([86_400, 60]));
    expect(sql).toMatch(/returning \(("integration_idempotency"\.)?"created_at"\)::text$/);
  });
});

describe("token admin routes", () => {
  it("are restricted to owners and admins", () => {
    expect(new Reflector().get(ROLES, IntegrationTokensController)).toEqual(["owner", "admin"]);
  });
});

describe("idempotency claim", () => {
  it("is one upsert that only takes over expired or lease-expired pending rows", () => {
    const { sql, params } = buildClaimIdempotentQuery(db, { tokenId: uuid(1), key: "k", requestHash: "h" }, { ttlMs: 86_400_000, leaseMs: 60_000 }).toSQL();
    expect(sql).toMatch(/^insert into "integration_idempotency"/);
    expect(sql).toContain('on conflict ("token_id","key") do update set');
    expect(sql).toMatch(/where "integration_idempotency"\."created_at" < now\(\) - make_interval\(secs => \$\d+\) or \("integration_idempotency"\."status" = 0 and "integration_idempotency"\."created_at" < now\(\) - make_interval\(secs => \$\d+\)\)/);
    expect(params).toEqual(expect.arrayContaining([86_400, 60]));
    expect(sql).toMatch(/returning \(("integration_idempotency"\.)?"created_at"\)::text$/);
  });
});

describe("token admin routes", () => {
  it("are restricted to owners and admins", () => {
    expect(new Reflector().get(ROLES, IntegrationTokensController)).toEqual(["owner", "admin"]);
  });
});
