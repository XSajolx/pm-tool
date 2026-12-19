import { describe, expect, it, vi } from "vitest";

// The gateway only needs these as constructor-injected collaborators; keep their DB imports out of the test.
vi.mock("../auth/auth.service.js", () => ({ AuthService: class {} }));
vi.mock("../auth/token.service.js", () => ({ TokenService: class {} }));
vi.mock("./chat.service.js", () => ({ ChatService: class {} }));

const { ChatGateway } = await import("./chat.gateway.js");

const DOC = "11111111-2222-3333-4444-555555555555";

/** Just enough of socket.io's Server / Socket for presence: rooms, fetchSockets, emit, and the disconnect sequence. */
function harness() {
  const sockets = new Map<string, FakeSocket>();
  const emitted: { room: string; event: string; payload: { docId: string; people: { name: string }[] } }[] = [];
  class FakeSocket {
    rooms = new Set<string>();
    listeners = new Map<string, () => void>();
    connected = true;
    constructor(
      readonly id: string,
      readonly handshake: { auth: { token?: string } },
    ) {
      this.rooms.add(id);
      sockets.set(id, this);
    }
    on(event: string, fn: () => void) {
      this.listeners.set(event, fn);
    }
    async join(room: string) {
      this.rooms.add(room);
    }
    async leave(room: string) {
      this.rooms.delete(room);
    }
    disconnect() {
      this.connected = false;
    }
    /** socket.io order: `disconnecting` (rooms still there), leave every room, then `disconnect`. */
    close(gateway: InstanceType<typeof ChatGateway>) {
      this.listeners.get("disconnecting")?.();
      this.rooms.clear();
      sockets.delete(this.id);
      gateway.handleDisconnect(this as never);
    }
  }
  const server = {
    in: (room: string) => ({ fetchSockets: async () => [...sockets.values()].filter((s) => s.rooms.has(room)) }),
    to: (room: string) => ({ emit: (event: string, payload: never) => emitted.push({ room, event, payload }) }),
  };
  return { FakeSocket, server, emitted };
}

function gatewayWith(verifyDelayMs = 0) {
  const people: Record<string, { id: string; name: string }> = { "tok-rafi": { id: "u-rafi", name: "Rafi" }, "tok-sajol": { id: "u-sajol", name: "Sajol" } };
  const tokens = { verify: (t: string) => new Promise((ok, no) => setTimeout(() => (people[t] ? ok({ sub: t }) : no(new Error("bad"))), verifyDelayMs)) };
  const auth = { resolveUser: async (c: { sub: string }) => people[c.sub]! };
  const h = harness();
  const gateway = new ChatGateway(tokens as never, auth as never, {} as never);
  gateway.server = h.server as never;
  // Row 23's doc access check is registered by DocumentsService in the app; presence tests let everyone in.
  gateway.registerDocAccess(async () => true);
  return { gateway, ...h };
}

const lastPresence = (emitted: ReturnType<typeof harness>["emitted"]) =>
  emitted.filter((e) => e.event === "doc:presence").at(-1)?.payload.people.map((p) => p.name).sort();

describe("ChatGateway doc presence (row 23)", () => {
  it("a doc:join sent before the token check finishes waits for it instead of being refused", async () => {
    const { gateway, FakeSocket, emitted } = gatewayWith(20);
    const rafi = new FakeSocket("s1", { auth: { token: "tok-rafi" } });
    const connecting = gateway.handleConnection(rafi as never);
    const ack = await gateway.docJoin(rafi as never, DOC); // emitted on connect, verification still running
    await connecting;
    expect(ack).toEqual({ joined: DOC });
    expect(lastPresence(emitted)).toEqual(["Rafi"]);
  });

  it("a bad token still never joins", async () => {
    const { gateway, FakeSocket, emitted } = gatewayWith(5);
    const bad = new FakeSocket("s9", { auth: { token: "garbage" } });
    const connecting = gateway.handleConnection(bad as never);
    expect(await gateway.docJoin(bad as never, DOC)).toEqual({ error: "unauthorized" });
    await connecting;
    expect(bad.connected).toBe(false);
    expect(emitted).toEqual([]);
  });

  it("closing a tab re-announces the room without the person who left", async () => {
    const { gateway, FakeSocket, emitted } = gatewayWith();
    const rafi = new FakeSocket("s1", { auth: { token: "tok-rafi" } });
    const sajol = new FakeSocket("s2", { auth: { token: "tok-sajol" } });
    for (const s of [rafi, sajol]) {
      await gateway.handleConnection(s as never);
      await gateway.docJoin(s as never, DOC);
    }
    expect(lastPresence(emitted)).toEqual(["Rafi", "Sajol"]);
    sajol.close(gateway);
    await vi.waitFor(() => expect(lastPresence(emitted)).toEqual(["Rafi"]));
  });
});
