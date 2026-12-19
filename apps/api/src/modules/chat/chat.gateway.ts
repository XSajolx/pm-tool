import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
} from "@nestjs/websockets";
import { Logger } from "@nestjs/common";
import type { Server, Socket } from "socket.io";
import { AuthService } from "../auth/auth.service.js";
import { TokenService } from "../auth/token.service.js";
import { ChatService } from "./chat.service.js";

/** What we hang off the socket once its token checks out. */
interface SocketIdentity {
  userId: string;
  name: string;
}

/**
 * Real-time transport for chat. Attaches to the same HTTP server (port 3333) at
 * /socket.io. Writes still go through the REST controller so the DB stays the
 * source of truth; this only fans out the result.
 *
 * Auth: the client passes its Supabase access token in the connection handshake
 * (`io(url, { auth: { token } })`). An unverified socket is disconnected before
 * it can join anything, and `join` additionally checks channel membership — a
 * valid token for one user must not let them subscribe to someone else's DM.
 */
@WebSocketGateway({ cors: { origin: true, credentials: true } })
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(ChatGateway.name);
  private readonly identities = new Map<string, SocketIdentity>();
  /** Row 23: may this user open this doc? Registered by DocumentsService (it can't be injected here: it depends on chat). */
  private docAccess: ((userId: string, docId: string) => Promise<boolean>) | null = null;
  /** Token checks still running, so a message sent right after connecting waits for it instead of being refused. */
  private readonly verifying = new Map<string, Promise<void>>();
  /** Row 23: doc rooms captured on `disconnecting`; by `disconnect` socket.io has already emptied client.rooms. */
  private readonly leavingDocs = new Map<string, string[]>();

  @WebSocketServer() server!: Server;

  constructor(
    private readonly tokens: TokenService,
    private readonly auth: AuthService,
    private readonly chat: ChatService,
  ) {}

  async handleConnection(client: Socket) {
    client.on("disconnecting", () => {
      this.leavingDocs.set(client.id, [...client.rooms].filter((r) => r.startsWith("doc:")));
    });
    const token = client.handshake.auth?.token as string | undefined;
    if (!token) {
      client.disconnect(true);
      return;
    }
    const verify = (async () => {
      try {
        const claims = await this.tokens.verify(token);
        const user = await this.auth.resolveUser(claims);
        this.identities.set(client.id, { userId: user.id, name: user.name });
        // Personal room: lets any service push to a person without knowing their
        // socket id, and survives reconnects and multiple open tabs.
        void client.join(userRoom(user.id));
      } catch {
        this.logger.debug(`socket ${client.id} rejected: bad token`);
        client.disconnect(true);
      }
    })();
    this.verifying.set(client.id, verify);
    await verify;
    this.verifying.delete(client.id);
  }

  /** The socket's identity once its token check (possibly still running) is done; undefined if it failed. */
  private async identityOf(client: Socket) {
    await this.verifying.get(client.id);
    return this.identities.get(client.id);
  }

  handleDisconnect(client: Socket) {
    const docs = this.leavingDocs.get(client.id) ?? [];
    this.leavingDocs.delete(client.id);
    this.verifying.delete(client.id);
    this.identities.delete(client.id);
    // Row 23: tell the others in each doc that this person left.
    for (const room of docs) setTimeout(() => void this.emitDocPresence(room), 0);
  }

  /* ---------------- Row 23: live docs ---------------- */

  /**
   * Presence + change signals only. Content never travels over the socket:
   * a changed doc is re-fetched over REST, which enforces doc permissions.
   */
  @SubscribeMessage("doc:join")
  async docJoin(@ConnectedSocket() client: Socket, @MessageBody() docId: string) {
    // Row 23: the web app emits doc:join as it connects, usually before the token check has finished.
    const me = await this.identityOf(client);
    if (!me || typeof docId !== "string" || !/^[0-9a-f-]{36}$/i.test(docId)) return { error: "unauthorized" };
    // Only people who can open the doc may watch its room (presence names, titles of saves).
    if (!this.docAccess || !(await this.docAccess(me.userId, docId).catch(() => false))) return { error: "forbidden" };
    const room = `doc:${docId}`;
    await client.join(room);
    await this.emitDocPresence(room);
    return { joined: docId };
  }

  registerDocAccess(check: (userId: string, docId: string) => Promise<boolean>) {
    this.docAccess = check;
  }

  @SubscribeMessage("doc:leave")
  async docLeave(@ConnectedSocket() client: Socket, @MessageBody() docId: string) {
    const room = `doc:${docId}`;
    await client.leave(room);
    await this.emitDocPresence(room);
  }

  /** Who has this doc open right now (one entry per person, however many tabs). */
  private async emitDocPresence(room: string) {
    const sockets = await this.server.in(room).fetchSockets();
    const people = new Map<string, { userId: string; name: string }>();
    for (const sck of sockets) {
      const id = this.identities.get(sck.id);
      if (id) people.set(id.userId, id);
    }
    this.server.to(room).emit("doc:presence", { docId: room.slice(4), people: [...people.values()] });
  }

  /** After a save: everyone else viewing the doc refreshes (or is warned if mid-edit). */
  emitDocChanged(docId: string, payload: { byUserId: string; byName: string; title: string; updatedAt: string }) {
    this.server.to(`doc:${docId}`).emit("doc:changed", { docId, ...payload });
  }

  @SubscribeMessage("join")
  async join(@ConnectedSocket() client: Socket, @MessageBody() channelId: string) {
    const me = await this.identityOf(client);
    if (!me) return { error: "unauthorized" };
    if (!(await this.chat.isMember(channelId, me.userId))) {
      return { error: "forbidden" };
    }
    void client.join(channelId);
    return { joined: channelId };
  }

  @SubscribeMessage("leave")
  leave(@ConnectedSocket() client: Socket, @MessageBody() channelId: string) {
    void client.leave(channelId);
  }

  /** Row 41: everyone with at least one open socket — the audience for @here. */
  onlineUserIds() {
    return new Set([...this.identities.values()].map((i) => i.userId));
  }

  /** Called by the controller after a message is persisted. */
  broadcast(channelId: string, message: unknown) {
    this.server.to(channelId).emit("message:new", message);
  }

  /** Any other channel-scoped event (reactions, edits…) to everyone viewing it. */
  emitToChannel(channelId: string, event: string, payload: unknown) {
    this.server.to(channelId).emit(event, payload);
  }

  /**
   * Push to one person across all their open tabs. Used by NotificationsService;
   * a no-op if they have nothing open, since the row is already in the DB and
   * the inbox will pick it up on next load.
   */
  emitToUser(userId: string, event: string, payload: unknown) {
    this.server.to(userRoom(userId)).emit(event, payload);
  }
}

function userRoom(userId: string) {
  return `user:${userId}`;
}
