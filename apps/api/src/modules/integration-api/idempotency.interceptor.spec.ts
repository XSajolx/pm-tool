import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { canonicalJson } from "./idempotency.interceptor.js";
import { ADMIN_A, ORG_A, SPACE_A1, harness, makeTask, uuid } from "./integration-api.fakes.js";

const T1 = uuid(1);
function seeded() {
  const h = harness();
  h.store.tasks.push(makeTask({ id: T1, organizationId: ORG_A, spaceId: SPACE_A1 }));
  return h;
}
const post = (body: unknown, key?: string, task = T1) => ({
  method: "POST",
  path: "/tasks/:id/comments",
  url: `/api/integrations/v1/tasks/${task}/comments`,
  args: [task, body],
  body,
  headers: (key ? { "idempotency-key": key } : {}) as Record<string, string>,
});

describe("Idempotency-Key", () => {
  it("replays the stored response for a repeated key", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["comments:write"]);
    const first = await h.request("comment", token, post({ body: "hi" }, "k1"));
    const second = await h.request("comment", token, post({ body: "hi" }, "k1"));
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    expect(second.headers["idempotent-replayed"]).toBe("true");
    expect(h.svc.calls.comment).toHaveLength(1);
    expect(h.store.audit.map((r) => [r.replayed, r.idempotencyKey])).toEqual([[false, "k1"], [true, "k1"]]);
  });

  it("same key different body is 422, handler not called", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["comments:write"]);
    await h.request("comment", token, post({ body: "hi" }, "k2"));
    const r = await h.request("comment", token, post({ body: "different" }, "k2"));
    expect(r.status).toBe(422);
    expect(r.body).toMatchObject({ code: "idempotency_key_reused" });
    expect(h.svc.calls.comment).toHaveLength(1);
    expect(h.store.audit[1]).toMatchObject({ outcome: "conflict", errorCode: "idempotency_key_reused" });
  });

  it("4xx is not stored", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["comments:write"]);
    const bad = await h.request("comment", token, post({ body: "" }, "k3"));
    expect(bad.status).toBe(400);
    expect(h.store.idempotent).toHaveLength(0);
    const good = await h.request("comment", token, post({ body: "now valid" }, "k3"));
    expect(good.status).toBe(201);
  });

  it("keys are per token", async () => {
    const h = seeded();
    const a = await h.mint(ORG_A, ADMIN_A, ["comments:write"]);
    const b = await h.mint(ORG_A, ADMIN_A, ["comments:write"]);
    await h.request("comment", a, post({ body: "hi" }, "shared"));
    const r = await h.request("comment", b, post({ body: "hi" }, "shared"));
    expect(r.headers["idempotent-replayed"]).toBeUndefined();
    expect(h.svc.calls.comment).toHaveLength(2);
  });

  it("an expired key (older than 24 h) runs the handler again", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["comments:write"]);
    await h.request("comment", token, post({ body: "hi" }, "old"));
    h.store.idempotent[0]!.createdAt = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await h.request("comment", token, post({ body: "hi" }, "old"));
    expect(h.svc.calls.comment).toHaveLength(2);
  });

  it("a pending claim past its lease (crashed request) is taken over instead of 409 for 24 h", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["comments:write"]);
    const tokenId = h.store.tokens[0]!.id;
    const requestHash = createHash("sha256").update(`POST /api/integrations/v1/tasks/${T1}/comments\n${canonicalJson({ body: "hi" })}`).digest("hex");
    h.store.idempotent.push({ tokenId, key: "crashed", requestHash, status: 0, response: null, createdAt: new Date(Date.now() - 30_000) });
    expect((await h.request("comment", token, post({ body: "hi" }, "crashed"))).status).toBe(409);
    h.store.idempotent[0]!.createdAt = new Date(Date.now() - 2 * 60_000);
    const r = await h.request("comment", token, post({ body: "hi" }, "crashed"));
    expect(r.status).toBe(201);
    expect(h.svc.calls.comment).toHaveLength(1);
    const again = await h.request("comment", token, post({ body: "hi" }, "crashed"));
    expect(again.headers["idempotent-replayed"]).toBe("true");
  });

  it("two concurrent retries of an expired key run the handler once", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["comments:write"]);
    await h.request("comment", token, post({ body: "hi" }, "exp"));
    h.store.idempotent[0]!.createdAt = new Date(Date.now() - 25 * 60 * 60 * 1000);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const create = h.svc.comments.create.bind(h.svc.comments);
    h.svc.comments.create = async (...a: Parameters<typeof create>) => { await gate; return create(...a); };
    // Both retries read the expired row before either claims it (the old delete-then-claim race).
    const stale = { ...h.store.idempotent[0]! };
    const find = h.store.findIdempotent.bind(h.store);
    let reads = 0;
    h.store.findIdempotent = async (...x: Parameters<typeof find>) => (reads++ < 2 ? { ...stale } : find(...x));
    const a = h.request("comment", token, post({ body: "hi" }, "exp"));
    await new Promise((r) => setTimeout(r, 10)); // a has claimed and is inside the handler
    const b = h.request("comment", token, post({ body: "hi" }, "exp"));
    await new Promise((r) => setTimeout(r, 10));
    release();
    const statuses = [(await a).status, (await b).status].sort();
    expect(statuses).toEqual([201, 409]);
    expect(h.svc.calls.comment).toHaveLength(2); // the original call + exactly one re-run
  });

  it("a request whose claim was taken over cannot overwrite or free the new claim", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["comments:write"]);
    const tokenId = h.store.tokens[0]!.id;
    const old = await h.store.claimIdempotent({ tokenId, key: "k", requestHash: "h" }, { ttlMs: 1e9, leaseMs: 60_000 });
    h.store.idempotent[0]!.createdAt = new Date(Date.now() - 2 * 60_000);
    const fresh = await h.store.claimIdempotent({ tokenId, key: "k", requestHash: "h" }, { ttlMs: 1e9, leaseMs: 60_000 });
    expect(fresh).not.toBeNull();
    await h.store.completeIdempotent(tokenId, "k", old!, 201, { stale: true });
    await h.store.deleteIdempotent(tokenId, "k", old!);
    expect(h.store.idempotent).toMatchObject([{ status: 0, response: null }]);
    expect(token).toBeTruthy();
  });

  it("a key longer than 255 characters is 400", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["comments:write"]);
    const r = await h.request("comment", token, post({ body: "hi" }, "x".repeat(256)));
    expect(r.status).toBe(400);
    expect(h.svc.calls.comment).toHaveLength(0);
  });

  it("a retry while the first request is still running is 409 idempotency_in_progress and the handler runs once", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["comments:write"]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const create = h.svc.comments.create.bind(h.svc.comments);
    h.svc.comments.create = async (...a: Parameters<typeof create>) => { await gate; return create(...a); };
    const first = h.request("comment", token, post({ body: "hi" }, "slow"));
    await new Promise((r) => setTimeout(r, 10));
    const second = await h.request("comment", token, post({ body: "hi" }, "slow"));
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ code: "idempotency_in_progress" });
    release();
    expect((await first).status).toBe(201);
    expect(h.svc.calls.comment).toHaveLength(1);
    const third = await h.request("comment", token, post({ body: "hi" }, "slow"));
    expect(third.headers["idempotent-replayed"]).toBe("true");
  });

  it("a failed save of the idempotent response does not fail the call", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["comments:write"]);
    h.store.failIdempotentSave = true;
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await h.request("comment", token, post({ body: "hi" }, "k-save"));
    expect(r.status).toBe(201);
    expect(err.mock.calls.some((c) => String(c[0]).includes(r.headers["x-request-id"]!))).toBe(true);
    err.mockRestore();
  });

  it("the same key on a different task is 422, not a replay of the first task's comment", async () => {
    const h = seeded();
    h.store.tasks.push(makeTask({ id: uuid(2), organizationId: ORG_A, spaceId: SPACE_A1 }));
    const token = await h.mint(ORG_A, ADMIN_A, ["comments:write"]);
    await h.request("comment", token, post({ body: "hi" }, "k-task", T1));
    const r = await h.request("comment", token, post({ body: "hi" }, "k-task", uuid(2)));
    expect(r.status).toBe(422);
    expect(h.svc.calls.comment).toHaveLength(1);
  });
});
