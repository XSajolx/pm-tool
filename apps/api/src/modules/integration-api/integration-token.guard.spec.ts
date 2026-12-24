import { describe, expect, it } from "vitest";
import { ForbiddenException, HttpException, UnauthorizedException } from "@nestjs/common";
import { ADMIN_A, ORG_A, SPACE_A1, harness, makeTask, uuid } from "./integration-api.fakes.js";
import { TOKEN_PREFIX, hashToken } from "./integration-tokens.service.js";
import { DEAD_TOKEN_AUDIT_PER_MINUTE } from "./integration-token.guard.js";

describe("IntegrationTokenGuard", () => {
  it("401 without a bearer token", async () => {
    const h = harness();
    await expect(h.call("list", null, {})).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("401 for an unknown or malformed token", async () => {
    const h = harness();
    await expect(h.call("list", `${TOKEN_PREFIX}nope`, {})).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(h.call("list", "eyJhbGciOi.supabase.jwt", {})).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("401 for a revoked token", async () => {
    const h = harness();
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:read"]);
    const id = h.store.tokens[0]!.id;
    await h.tokens.revoke(ORG_A, id);
    await expect(h.call("list", token, {})).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("a hammered revoked token is audited only a few times a minute (no audit flood)", async () => {
    const h = harness();
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:read"]);
    await h.tokens.revoke(ORG_A, h.store.tokens[0]!.id);
    for (let i = 0; i < DEAD_TOKEN_AUDIT_PER_MINUTE + 20; i++) {
      const r = await h.request("list", token, { method: "GET", path: "/tasks", args: [{}] });
      expect(r.status).toBe(401);
    }
    expect(h.store.audit).toHaveLength(DEAD_TOKEN_AUDIT_PER_MINUTE);
    expect(h.store.audit.every((r) => r.outcome === "unauthorized" && r.organizationId === ORG_A)).toBe(true);
  });

  it("401 once the creator loses admin access to the workspace", async () => {
    const h = harness();
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:read"]);
    h.store.activeCreators.delete(`${ORG_A}:${ADMIN_A}`);
    await expect(h.call("list", token, {})).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("accepts the bearer scheme in any case", async () => {
    const h = harness();
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:read"]);
    h.store.tasks.push(makeTask({ id: uuid(1), organizationId: ORG_A, spaceId: SPACE_A1 }));
    const r = await h.request("get", null, { method: "GET", path: "/tasks/:id", args: [uuid(1)], headers: { authorization: `bearer ${token}` } });
    expect(r.status).toBe(200);
  });

  it("stores only the sha256 of the token", async () => {
    const h = harness();
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:read"]);
    expect(h.store.tokens[0]!.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(h.store.tokens)).not.toContain(token);
  });

  it("resolves the org and acting user from the token, never from headers", async () => {
    const h = harness();
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:read"]);
    const { integration } = await h.call("list", token, {});
    expect(integration).toMatchObject({ orgId: ORG_A, actorId: ADMIN_A, scopes: ["tasks:read"], projectIds: null });
  });

  describe("scopes", () => {
    it("403 when a read-only token calls a write route", async () => {
      const h = harness();
      h.store.tasks.push(makeTask({ id: uuid(1), organizationId: ORG_A, spaceId: SPACE_A1 }));
      const token = await h.mint(ORG_A, ADMIN_A, ["tasks:read"]);
      await expect(h.call("patch", token, uuid(1), { due_at: null })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(h.call("link", token, uuid(1), { url: "https://x.test/a" })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(h.call("comment", token, uuid(1), { body: "hi" })).rejects.toBeInstanceOf(ForbiddenException);
      expect(h.svc.calls.update).toHaveLength(0);
    });

    it("comments need comments:write, not tasks:write", async () => {
      const h = harness();
      h.store.tasks.push(makeTask({ id: uuid(1), organizationId: ORG_A, spaceId: SPACE_A1 }));
      const writer = await h.mint(ORG_A, ADMIN_A, ["tasks:write"]);
      await expect(h.call("comment", writer, uuid(1), { body: "hi" })).rejects.toBeInstanceOf(ForbiddenException);
      const commenter = await h.mint(ORG_A, ADMIN_A, ["comments:write"]);
      await expect(h.call("comment", commenter, uuid(1), { body: "hi" })).resolves.toBeTruthy();
      await expect(h.call("get", commenter, uuid(1))).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe("last_used_at", () => {
    it("is written at most once a minute", async () => {
      const h = harness();
      const token = await h.mint(ORG_A, ADMIN_A, ["tasks:read"]);
      const t0 = new Date("2026-11-18T10:00:00Z");
      await h.tokens.resolve(token, t0);
      await h.tokens.resolve(token, new Date(t0.getTime() + 30_000));
      await h.tokens.resolve(token, new Date(t0.getTime() + 59_999));
      expect(h.store.touches).toHaveLength(1);
      await h.tokens.resolve(token, new Date(t0.getTime() + 60_000));
      expect(h.store.touches).toHaveLength(2);
    });

    it("a failed bookkeeping write does not fail the call", async () => {
      const h = harness();
      const token = await h.mint(ORG_A, ADMIN_A, ["tasks:read"]);
      h.store.touchToken = async () => {
        throw new Error("db down");
      };
      await expect(h.tokens.resolve(token)).resolves.toMatchObject({ orgId: ORG_A });
    });
  });

  describe("rate limit", () => {
    it("429 with Retry-After on the call after the limit, per token", async () => {
      const h = harness({ limit: 3 });
      const a = await h.mint(ORG_A, ADMIN_A, ["tasks:read"]);
      const b = await h.mint(ORG_A, ADMIN_A, ["tasks:read"]);
      for (let i = 0; i < 3; i++) await h.call("list", a, {});
      const err = await h.call("list", a, {}).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(429);
      // Another token has its own budget.
      await expect(h.call("list", b, {})).resolves.toBeTruthy();
    });

    it("the window resets", () => {
      const h = harness({ limit: 1 });
      expect(h.limiter.hit("k", 0).allowed).toBe(true);
      const blocked = h.limiter.hit("k", 1_000);
      expect(blocked).toEqual({ allowed: false, retryAfterSeconds: 59 });
      expect(h.limiter.hit("k", 60_000).allowed).toBe(true);
    });
  });
});
