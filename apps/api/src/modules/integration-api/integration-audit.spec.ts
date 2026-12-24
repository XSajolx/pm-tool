import { describe, expect, it, vi } from "vitest";
import { HttpException } from "@nestjs/common";
import { ActivityService } from "../activity/activity.service.js";
import { activityLog, integrationTokens, users } from "../../db/schema.js";
import { runWithIntegrationContext } from "../../common/integration-context.js";
import { ADMIN_A, ORG_A, SPACE_A1, harness, makeTask, uuid } from "./integration-api.fakes.js";
import { IntegrationAuditFilter } from "./integration-audit.filter.js";
import { IntegrationAuditService, outcomeFor, toGatewayError } from "./integration-audit.service.js";

const T1 = uuid(1);
function seeded() {
  const h = harness();
  h.store.tasks.push(makeTask({ id: T1, organizationId: ORG_A, spaceId: SPACE_A1 }));
  return h;
}

describe("integration audit trail", () => {
  it("a successful call writes one row with outcome ok, route template \"GET /tasks/:id\", duration_ms ≥ 0", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:read"]);
    const r = await h.request("get", token, { method: "GET", path: "/tasks/:id", args: [T1] });
    expect(r.status).toBe(200);
    expect(h.store.audit).toHaveLength(1);
    const row = h.store.audit[0]!;
    expect(row).toMatchObject({ outcome: "ok", status: 200, route: "GET /tasks/:id", transport: "rest", organizationId: ORG_A, errorCode: null });
    expect(row.durationMs).toBeGreaterThanOrEqual(0);
    expect(row.tokenId).toBe(h.store.tokens[0]!.id);
  });

  it("an unknown token answers 401 and writes no audit row (no workspace could read it)", async () => {
    const h = seeded();
    const r = await h.request("get", "orbit_it_nope", { method: "GET", path: "/tasks/:id", args: [T1] });
    expect(r.status).toBe(401);
    expect(r.body).toMatchObject({ statusCode: 401, code: "unauthorized" });
    expect(h.store.audit).toHaveLength(0);
  });

  it("a 5xx HttpException answers \"Internal error\", never its own message", () => {
    expect(toGatewayError(new HttpException("pool timeout at db.internal:5432", 503))).toEqual({ status: 503, code: "internal_error", message: "Internal error" });
  });

  it("the filter audits but writes nothing when headers were already sent", async () => {
    const h = seeded();
    const res = { headersSent: true, status: vi.fn(), json: vi.fn() };
    const host = { switchToHttp: () => ({ getResponse: () => res }) };
    const ctx = { requestId: uuid(70), startedAt: Date.now(), transport: "mcp" as const, route: "POST /mcp", tokenId: uuid(71), orgId: ORG_A };
    await runWithIntegrationContext(ctx, () => new IntegrationAuditFilter(h.audit).catch(new Error("stream broke"), host as never));
    expect(res.status).not.toHaveBeenCalled();
    expect(h.store.audit[0]).toMatchObject({ status: 500, outcome: "error" });
  });

  it("purge also drops idempotency records past their 24 h window", async () => {
    const h = seeded();
    const now = new Date("2026-11-29T00:00:00Z");
    h.store.idempotent.push(
      { tokenId: uuid(81), key: "old", requestHash: "h", status: 201, response: null, createdAt: new Date("2026-11-27T23:00:00Z") },
      { tokenId: uuid(81), key: "new", requestHash: "h", status: 201, response: null, createdAt: new Date("2026-11-28T12:00:00Z") },
    );
    await h.audit.purge(now);
    expect(h.store.idempotent.map((r) => r.key)).toEqual(["new"]);
  });

  it("activity written by an automation inside a gateway call carries the rule, not the token", async () => {
    let values: Record<string, unknown> = {};
    const db = { insert: () => ({ values: (v: Record<string, unknown>) => ((values = v), { returning: async () => [{ ...v, id: "a" }] }) }) };
    const activity = new ActivityService(db as never);
    const RULE = uuid(60);
    await runWithIntegrationContext({ requestId: uuid(61), startedAt: Date.now(), transport: "rest", tokenId: uuid(62), orgId: ORG_A }, () =>
      activity.runAsRule(RULE, () => activity.record({ orgId: ORG_A, actorId: null, entityType: "task", entityId: T1, action: "updated" })),
    );
    expect(values).toMatchObject({ ruleId: RULE, integrationTokenId: null, requestId: null });
  });

  it("a revoked token writes outcome unauthorized with token_id set", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:read"]);
    await h.tokens.revoke(ORG_A, h.store.tokens[0]!.id);
    const r = await h.request("get", token, { method: "GET", path: "/tasks/:id", args: [T1] });
    expect(r.status).toBe(401);
    expect(h.store.audit[0]).toMatchObject({ outcome: "unauthorized", organizationId: ORG_A, tokenId: h.store.tokens[0]!.id });
  });

  it("a missing scope writes denied / missing_scope", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:read"]);
    const r = await h.request("comment", token, { method: "POST", path: "/tasks/:id/comments", args: [T1, { body: "hi" }] });
    expect(r.status).toBe(403);
    expect(h.store.audit[0]).toMatchObject({ outcome: "denied", errorCode: "missing_scope", status: 403 });
    expect(h.svc.calls.comment).toHaveLength(0);
  });

  it("a validation failure stores field names but not values", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:write"]);
    const r = await h.request("patch", token, { method: "PATCH", path: "/tasks/:id", args: [T1, { due_at: "secret-value" }] });
    expect(r.status).toBe(400);
    const row = h.store.audit[0]!;
    expect(row).toMatchObject({ outcome: "invalid", errorCode: "validation_failed" });
    expect(row.errorMessage).toContain("due_at");
    expect(JSON.stringify(row)).not.toContain("secret-value");
  });

  it("an audit insert that throws does not change the response", async () => {
    const ok = seeded();
    const okToken = await ok.mint(ORG_A, ADMIN_A, ["tasks:read"]);
    const expected = await ok.request("get", okToken, { method: "GET", path: "/tasks/:id", args: [T1] });
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:read"]);
    h.store.failAudit = true;
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await h.request("get", token, { method: "GET", path: "/tasks/:id", args: [T1] });
    expect(r.status).toBe(expected.status);
    expect(r.body).toEqual(expected.body);
    expect(err.mock.calls.some((c) => String(c[0]).includes(r.headers["x-request-id"]!))).toBe(true);
    err.mockRestore();
  });

  it("every response carries x-request-id equal to the row's request_id", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:read"]);
    const ok = await h.request("get", token, { method: "GET", path: "/tasks/:id", args: [T1] });
    const bad = await h.request("comment", token, { method: "POST", path: "/tasks/:id/comments", args: [T1, { body: "hi" }] });
    expect(ok.headers["x-request-id"]).toBe(h.store.audit[0]!.requestId);
    expect(bad.headers["x-request-id"]).toBe(h.store.audit[1]!.requestId);
    expect((bad.body as { request_id: string }).request_id).toBe(h.store.audit[1]!.requestId);
  });

  it("ActivityService.record inside a gateway request sets integration_token_id and request_id", async () => {
    let values: Record<string, unknown> = {};
    const db = { insert: () => ({ values: (v: Record<string, unknown>) => ((values = v), { returning: async () => [{ ...v, id: "a" }] }) }) };
    const activity = new ActivityService(db as never);
    const TOKEN = uuid(55);
    const REQ = uuid(56);
    await runWithIntegrationContext({ requestId: REQ, startedAt: Date.now(), transport: "rest", tokenId: TOKEN, orgId: ORG_A }, () =>
      activity.record({ orgId: ORG_A, actorId: ADMIN_A, entityType: "task", entityId: T1, action: "updated" }),
    );
    expect(values).toMatchObject({ integrationTokenId: TOKEN, requestId: REQ });
    await activity.record({ orgId: ORG_A, actorId: ADMIN_A, entityType: "task", entityId: T1, action: "updated" });
    expect(values).toMatchObject({ integrationTokenId: null, requestId: null });
  });

  it("activity feeds name the integration token that made a change", async () => {
    const TOKEN = uuid(57);
    const row = { id: uuid(58), organizationId: ORG_A, actorId: ADMIN_A, entityType: "task", entityId: T1, action: "updated", changes: null, ruleId: null, integrationTokenId: TOKEN, requestId: uuid(59), createdAt: new Date() };
    const tables = new Map<unknown, unknown[]>([
      [activityLog, [row]],
      [users, [{ id: ADMIN_A, name: "Admin A", avatarUrl: null }]],
      [integrationTokens, [{ id: TOKEN, name: "Claude (MCP)" }]],
    ]);
    const chain = (rows: unknown[]) => {
      const p = Promise.resolve(rows) as Promise<unknown[]> & Record<string, unknown>;
      for (const m of ["where", "orderBy", "limit"]) p[m] = () => chain(rows);
      return p;
    };
    const db = { select: () => ({ from: (t: unknown) => chain(tables.get(t) ?? []) }) };
    const page = await new ActivityService(db as never).listAudit(ORG_A, {});
    expect(page.entries[0]).toMatchObject({ integration: { id: TOKEN, name: "Claude (MCP)" }, requestId: uuid(59) });
  });

  it("purge deletes rows older than 90 days only", async () => {
    const h = seeded();
    const audit = new IntegrationAuditService(h.store);
    const now = new Date("2026-11-29T00:00:00Z");
    const base = { organizationId: ORG_A, tokenId: null, transport: "rest" as const, method: "GET", route: "GET /me", tool: null, status: 200, outcome: "ok" as const, errorCode: null, errorMessage: null, entityType: null, entityId: null, idempotencyKey: null, replayed: false, durationMs: 1, ip: null, userAgent: null };
    await h.store.insertAudit({ ...base, requestId: uuid(91), createdAt: new Date("2026-08-30T00:00:00Z") });
    await h.store.insertAudit({ ...base, requestId: uuid(92), createdAt: new Date("2026-09-01T00:00:00Z") });
    expect(await audit.purge(now)).toBe(1);
    expect(h.store.audit.map((r) => r.requestId)).toEqual([uuid(92)]);
  });

  it("outcomeFor maps statuses", () => {
    expect([200, 201, 400, 401, 403, 404, 409, 422, 429, 500, 502].map(outcomeFor)).toEqual(
      ["ok", "ok", "invalid", "unauthorized", "denied", "not_found", "conflict", "conflict", "rate_limited", "error", "error"],
    );
  });
});
