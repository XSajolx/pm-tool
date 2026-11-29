import { describe, expect, it } from "vitest";
import { ADMIN_A, ORG_A, SPACE_A1, harness, makeTask, uuid } from "./integration-api.fakes.js";

const T1 = uuid(1);
function seeded() {
  const h = harness();
  h.store.tasks.push(makeTask({ id: T1, organizationId: ORG_A, spaceId: SPACE_A1 }));
  return h;
}
const post = (body: unknown, key?: string) => ({
  method: "POST",
  path: "/tasks/:id/comments",
  args: [T1, body],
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

  it("a key longer than 255 characters is 400", async () => {
    const h = seeded();
    const token = await h.mint(ORG_A, ADMIN_A, ["comments:write"]);
    const r = await h.request("comment", token, post({ body: "hi" }, "x".repeat(256)));
    expect(r.status).toBe(400);
    expect(h.svc.calls.comment).toHaveLength(0);
  });
});
