import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, count, desc, eq, exists, gt, gte, ilike, inArray, isNull, lt, max, ne, or, sql } from "drizzle-orm";
import { DRIZZLE } from "../../db/drizzle.module.js";
import type { DB } from "../../db/index.js";
import { attachments, channelBookmarks, channels, channelMembers, memberships, messages, notificationPreferences, notifications, organizations, projects, tasks } from "../../db/schema.js";
import type { Role } from "../auth/auth.types.js";
import { ActivityService } from "../activity/activity.service.js";
import { FilesService } from "../files/files.service.js";
import { ReactionsService } from "../reactions/reactions.service.js";
import { canDeleteMessage, canModerateChannel } from "./message-delete.policy.js";

/** "Website Redesign" → "website-redesign" (channel names are slugs). */
function slug(name: string) {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 120) || "channel"
  );
}

@Injectable()
export class ChatService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DB,
    private readonly files: FilesService,
    private readonly reactions: ReactionsService,
    private readonly activity: ActivityService,
  ) {}

  /**
   * Channels the user belongs to, with members (client derives DM names).
   * Row 39: project channels carry their project so the list can group them.
   */
  async listChannels(orgId: string, userId: string, role: Role) {
    const mine = await this.db.query.channelMembers.findMany({
      where: eq(channelMembers.userId, userId),
    });
    const ids = mine.map((m) => m.channelId);
    if (!ids.length) return [];

    const rows = await this.db.query.channels.findMany({
      where: and(eq(channels.organizationId, orgId), inArray(channels.id, ids)),
      with: {
        members: { with: { user: true } },
        project: { columns: { id: true, name: true, color: true, archivedAt: true, leadId: true } },
        bookmarks: { orderBy: (b, { asc: a }) => [a(b.position), a(b.createdAt)] },
      },
      orderBy: (c) => [asc(c.createdAt)],
    });

    // Row 42: unread = other people's messages newer than my last-read mark.
    const unread = await this.db
      .select({ channelId: messages.channelId, n: count() })
      .from(messages)
      .innerJoin(channelMembers, and(eq(channelMembers.channelId, messages.channelId), eq(channelMembers.userId, userId)))
      .where(and(inArray(messages.channelId, ids), ne(messages.authorId, userId), ne(messages.kind, "system"), isNull(messages.deletedAt), or(isNull(channelMembers.lastReadAt), gt(messages.createdAt, channelMembers.lastReadAt))))
      .groupBy(messages.channelId);
    const unreadBy = new Map(unread.map((u) => [u.channelId, Number(u.n)]));
    const lastReadBy = new Map(mine.map((m) => [m.channelId, m.lastReadAt]));
    const notifyBy = new Map(mine.map((m) => [m.channelId, m.notify]));

    return rows.map((c) => ({
      id: c.id,
      type: c.type,
      name: c.name,
      topic: c.topic,
      unreadCount: unreadBy.get(c.id) ?? 0,
      lastReadAt: lastReadBy.get(c.id) ?? null,
      notify: notifyBy.get(c.id) ?? "mentions",
      activityFeed: c.activityFeed,
      bookmarks: c.bookmarks.map((b) => ({ id: b.id, label: b.label, url: b.url })),
      isPrivate: c.isPrivate,
      projectId: c.projectId,
      project: c.project ? { id: c.project.id, name: c.project.name, color: c.project.color, archived: Boolean(c.project.archivedAt) } : null,
      /** May delete anyone's message here (authors can always delete their own for 24h). */
      canModerate: canModerateChannel({ userId, role }, { type: c.type, createdById: c.createdById, projectLeadId: c.project?.leadId ?? null }),
      members: c.members.map((m) => ({
        id: m.user.id,
        name: m.user.name,
        avatarUrl: m.user.avatarUrl,
      })),
    }));
  }

  /** Membership check without throwing — used by the WS gateway on room join. */
  async isMember(channelId: string, userId: string) {
    const m = await this.db.query.channelMembers.findFirst({
      where: and(eq(channelMembers.channelId, channelId), eq(channelMembers.userId, userId)),
    });
    return Boolean(m);
  }

  /**
   * Membership is checked before the org: another organisation's channel answers 403
   * "Not a member of this channel" everywhere (rows 39/40/44/46/50, decided 2026-12-21).
   */
  private async assertMember(channelId: string, userId: string) {
    const m = await this.db.query.channelMembers.findFirst({
      where: and(eq(channelMembers.channelId, channelId), eq(channelMembers.userId, userId)),
    });
    if (!m) throw new ForbiddenException("Not a member of this channel");
  }

  private async channel(orgId: string, channelId: string) {
    const ch = await this.db.query.channels.findFirst({
      where: and(eq(channels.id, channelId), eq(channels.organizationId, orgId)),
    });
    if (!ch) throw new NotFoundException("Channel not found");
    return ch;
  }

  /** Only people who belong to this org can be put in a channel. */
  private async orgUserIds(orgId: string, userIds: string[]) {
    const uniq = [...new Set(userIds)];
    if (!uniq.length) return [];
    const rows = await this.db.query.memberships.findMany({
      where: and(eq(memberships.organizationId, orgId), inArray(memberships.userId, uniq)),
      columns: { userId: true },
    });
    return rows.map((r) => r.userId);
  }

  /** Row 42: "I've seen everything up to now" — the same mark every device reads. */
  async markRead(orgId: string, channelId: string, userId: string) {
    // The database's clock, not the API's: messages.created_at comes from now() in the database, and the two clocks
    // drift by milliseconds, so a message posted right after this could otherwise sort before the mark and count as read.
    const [row] = await this.db
      .update(channelMembers)
      .set({ lastReadAt: sql`now()` })
      .where(and(eq(channelMembers.channelId, channelId), eq(channelMembers.userId, userId), eq(channelMembers.organizationId, orgId)))
      .returning({ channelId: channelMembers.channelId, lastReadAt: channelMembers.lastReadAt });
    if (!row) throw new ForbiddenException("Not a member of this channel");
    return { channelId, lastReadAt: row.lastReadAt };
  }

  /** Row 47: tasks created from these messages, keyed by message id. */
  private async tasksFor(orgId: string, messageIds: string[]) {
    const out = new Map<string, { id: string; title: string; reference: string | null; status: { name: string; color: string; category: string } | null }>();
    if (!messageIds.length) return out;
    const rows = await this.db.query.tasks.findMany({
      where: and(eq(tasks.organizationId, orgId), inArray(tasks.sourceMessageId, messageIds), isNull(tasks.archivedAt)),
      columns: { id: true, title: true, reference: true, sourceMessageId: true },
      with: { status: { columns: { name: true, color: true, category: true } } },
    });
    for (const t of rows) out.set(t.sourceMessageId!, { id: t.id, title: t.title, reference: t.reference, status: t.status ?? null });
    return out;
  }

  /**
   * Row 49: search messages across every channel I'm in. Text match is a
   * case-insensitive substring; filters narrow by author, channel, files
   * attached and date range. Newest first, capped.
   */
  async search(
    orgId: string,
    userId: string,
    f: { q?: string; from?: string; in?: string; hasFile?: boolean; after?: string; before?: string; limit?: number },
  ) {
    const mine = await this.db.query.channelMembers.findMany({ where: eq(channelMembers.userId, userId), columns: { channelId: true } });
    const ids = mine.map((m) => m.channelId);
    if (!ids.length) return [];
    const q = (f.q ?? "").trim();
    if (!q && !f.from && !f.in && !f.hasFile && !f.after && !f.before) return [];

    const where = [eq(messages.organizationId, orgId), isNull(messages.deletedAt), inArray(messages.channelId, f.in && ids.includes(f.in) ? [f.in] : ids)];
    if (q) where.push(ilike(messages.body, `%${q.replace(/[%_]/g, (c) => `\\${c}`)}%`));
    if (f.from) where.push(eq(messages.authorId, f.from));
    if (f.after) where.push(gte(messages.createdAt, new Date(f.after)));
    if (f.before) {
      const b = new Date(f.before);
      b.setUTCDate(b.getUTCDate() + 1); // inclusive day
      where.push(lt(messages.createdAt, b));
    }
    if (f.hasFile) {
      where.push(exists(this.db.select({ one: sql`1` }).from(attachments).where(and(eq(attachments.messageId, messages.id), isNull(attachments.archivedAt)))));
    }

    const rows = await this.db.query.messages.findMany({
      where: and(...where),
      with: { author: { columns: { id: true, name: true, avatarUrl: true } }, channel: { columns: { id: true, name: true, type: true } } },
      orderBy: [desc(messages.createdAt)],
      limit: Math.min(Math.max(f.limit ?? 50, 1), 200),
    });
    const files = await this.files.forMessages(rows.map((m) => m.id));
    return rows.map((m) => ({
      ...this.shape(m),
      channel: { id: m.channel.id, name: m.channel.name, type: m.channel.type },
      attachments: files.get(m.id) ?? [],
    }));
  }

  /* ---------------- Row 50: project activity feed ---------------- */

  /** A compact system line in a channel; the actor is the author so the line can say who did it. */
  async postSystem(orgId: string, channelId: string, actorId: string, event: { type: string; text: string; link?: string; entityId?: string }) {
    const [row] = await this.db
      .insert(messages)
      .values({ organizationId: orgId, channelId, authorId: actorId, body: event.text, kind: "system", meta: { type: event.type, link: event.link, entityId: event.entityId } })
      .returning();
    const withAuthor = await this.db.query.messages.findFirst({ where: eq(messages.id, row!.id), with: { author: true } });
    return { ...this.shape(withAuthor!), replyCount: 0, lastReplyAt: null, attachments: [], reactions: [], task: null };
  }

  /** The project channel for a project, if it exists. */
  async projectChannel(orgId: string, projectId: string) {
    return this.db.query.channels.findFirst({ where: and(eq(channels.organizationId, orgId), eq(channels.projectId, projectId)) });
  }

  /** Row 50: switch the activity feed on/off for a project channel (any member). */
  async setActivityFeed(orgId: string, channelId: string, userId: string, enabled: boolean) {
    await this.assertMember(channelId, userId);
    const ch = await this.channel(orgId, channelId);
    if (!ch.projectId) throw new BadRequestException("Only project channels have an activity feed");
    await this.db.update(channels).set({ activityFeed: enabled, updatedAt: new Date() }).where(eq(channels.id, channelId));
    return { channelId, activityFeed: enabled };
  }

  /* ---------------- Row 46: pins + bookmarks ---------------- */

  async togglePin(orgId: string, channelId: string, messageId: string, userId: string) {
    await this.assertMember(channelId, userId);
    const msg = await this.db.query.messages.findFirst({
      where: and(eq(messages.id, messageId), eq(messages.channelId, channelId), eq(messages.organizationId, orgId), isNull(messages.deletedAt)),
      columns: { id: true, pinnedAt: true },
    });
    if (!msg) throw new NotFoundException("Message not found");
    const pinnedAt = msg.pinnedAt ? null : new Date();
    await this.db.update(messages).set({ pinnedAt, pinnedById: pinnedAt ? userId : null }).where(eq(messages.id, messageId));
    return { messageId, pinnedAt };
  }

  /**
   * Soft-delete a message. Authors can take back their own for 24 hours;
   * channel moderators (workspace admins, the channel's creator, the project
   * lead) can remove anyone's at any time. Files, pin and mention
   * notifications go with it; replies in its thread stay.
   */
  async deleteMessage(orgId: string, channelId: string, messageId: string, actor: { userId: string; role: Role }) {
    const ch = await this.channel(orgId, channelId);
    const isWorkspaceAdmin = actor.role === "owner" || actor.role === "admin";
    if (!isWorkspaceAdmin) await this.assertMember(channelId, actor.userId);
    const msg = await this.db.query.messages.findFirst({
      where: and(eq(messages.id, messageId), eq(messages.channelId, channelId), eq(messages.organizationId, orgId), isNull(messages.deletedAt)),
      columns: { id: true, authorId: true, kind: true, createdAt: true, parentMessageId: true },
    });
    if (!msg) throw new NotFoundException("Message not found");
    const project = ch.projectId ? await this.db.query.projects.findFirst({ where: eq(projects.id, ch.projectId), columns: { leadId: true } }) : null;
    const verdict = canDeleteMessage(actor, { type: ch.type, createdById: ch.createdById, projectLeadId: project?.leadId ?? null }, msg);
    if (!verdict.ok) throw new ForbiddenException(verdict.reason);

    const now = new Date();
    await this.db.transaction(async (tx) => {
      await tx.update(messages).set({ deletedAt: now, deletedById: actor.userId, pinnedAt: null, pinnedById: null }).where(eq(messages.id, messageId));
      await tx.update(attachments).set({ archivedAt: now, updatedAt: now }).where(and(eq(attachments.messageId, messageId), isNull(attachments.archivedAt)));
      await tx.update(notifications).set({ archivedAt: now }).where(and(eq(notifications.entityType, "message"), eq(notifications.entityId, messageId), isNull(notifications.archivedAt)));
    });
    await this.activity.record({ orgId, actorId: actor.userId, entityType: "message", entityId: messageId, action: "deleted", changes: verdict.as === "moderator" && msg.authorId !== actor.userId ? [{ field: "authorId", from: msg.authorId, to: null }] : undefined });
    return { messageId, parentMessageId: msg.parentMessageId, deletedAt: now };
  }

  /** Pinned messages, newest pin first. */
  async pins(orgId: string, channelId: string, userId: string) {
    await this.assertMember(channelId, userId);
    const rows = await this.db.query.messages.findMany({
      where: and(eq(messages.organizationId, orgId), eq(messages.channelId, channelId), isNull(messages.deletedAt)),
      with: { author: true },
      orderBy: (m, { desc: d }) => [d(m.pinnedAt)],
    });
    const pinned = rows.filter((m) => m.pinnedAt);
    const [files, reacts] = await Promise.all([
      this.files.forMessages(pinned.map((m) => m.id)),
      this.reactions.forEntities(orgId, userId, "message", pinned.map((m) => m.id)),
    ]);
    return pinned.map((m) => ({ ...this.shape(m), attachments: files.get(m.id) ?? [], reactions: reacts[m.id] ?? [] }));
  }

  async addBookmark(orgId: string, channelId: string, userId: string, input: { label: string; url: string }) {
    await this.assertMember(channelId, userId);
    const label = (input.label ?? "").trim().slice(0, 120);
    let url = (input.url ?? "").trim();
    if (url && !/^[a-z][a-z0-9+.-]*:/i.test(url)) url = `https://${url}`;
    if (!label || !url) throw new BadRequestException("Both a label and a link are needed");
    const [row] = await this.db
      .insert(channelBookmarks)
      .values({ organizationId: orgId, channelId, label, url, position: Date.now(), createdById: userId })
      .returning();
    return { id: row!.id, label: row!.label, url: row!.url };
  }

  async removeBookmark(orgId: string, channelId: string, userId: string, bookmarkId: string) {
    await this.assertMember(channelId, userId);
    await this.db.delete(channelBookmarks).where(and(eq(channelBookmarks.id, bookmarkId), eq(channelBookmarks.channelId, channelId), eq(channelBookmarks.organizationId, orgId)));
    return { id: bookmarkId, removed: true };
  }

  /** Row 45: how loudly this channel should reach me. */
  async setNotify(orgId: string, channelId: string, userId: string, notify: "all" | "mentions" | "muted") {
    const [row] = await this.db
      .update(channelMembers)
      .set({ notify })
      .where(and(eq(channelMembers.channelId, channelId), eq(channelMembers.userId, userId), eq(channelMembers.organizationId, orgId)))
      .returning({ channelId: channelMembers.channelId, notify: channelMembers.notify });
    if (!row) throw new ForbiddenException("Not a member of this channel");
    return row;
  }

  async memberIds(channelId: string) {
    const rows = await this.db.query.channelMembers.findMany({ where: eq(channelMembers.channelId, channelId), columns: { userId: true } });
    return rows.map((r) => r.userId);
  }

  private async membersOf(channelId: string) {
    const rows = await this.db.query.channelMembers.findMany({
      where: eq(channelMembers.channelId, channelId),
      with: { user: true },
    });
    return rows.map((m) => ({ id: m.user.id, name: m.user.name, avatarUrl: m.user.avatarUrl }));
  }

  /**
   * Top-level messages only (row 40: replies live in threads), each with its
   * reply count and the time of the latest reply so the row can show "3 replies".
   */
  async listMessages(orgId: string, channelId: string, userId: string) {
    await this.assertMember(channelId, userId);
    const rows = await this.db.query.messages.findMany({
      where: and(eq(messages.organizationId, orgId), eq(messages.channelId, channelId), isNull(messages.parentMessageId)),
      with: { author: true },
      orderBy: (m) => [asc(m.createdAt)],
      limit: 200,
    });
    const ids = rows.map((r) => r.id);
    const counts = ids.length
      ? await this.db
          .select({ parentMessageId: messages.parentMessageId, n: count(), last: max(messages.createdAt) })
          .from(messages)
          .where(and(eq(messages.channelId, channelId), inArray(messages.parentMessageId, ids), isNull(messages.deletedAt)))
          .groupBy(messages.parentMessageId)
      : [];
    const byParent = new Map(counts.map((c) => [c.parentMessageId!, c]));
    const [files, reacts, linked] = await Promise.all([this.files.forMessages(ids), this.reactions.forEntities(orgId, userId, "message", ids), this.tasksFor(orgId, ids)]);
    // A deleted message stays only as the placeholder root of a thread that still has replies.
    return rows.filter((m) => !m.deletedAt || byParent.has(m.id)).map((m) => {
      const c = byParent.get(m.id);
      return { ...this.shape(m), replyCount: Number(c?.n ?? 0), lastReplyAt: c?.last ?? null, attachments: files.get(m.id) ?? [], reactions: reacts[m.id] ?? [], task: linked.get(m.id) ?? null };
    });
  }

  /** Row 40: the first message of a thread plus its replies, oldest first. */
  async listReplies(orgId: string, channelId: string, messageId: string, userId: string) {
    await this.assertMember(channelId, userId);
    const root = await this.db.query.messages.findFirst({
      where: and(eq(messages.id, messageId), eq(messages.channelId, channelId), eq(messages.organizationId, orgId)),
      with: { author: true },
    });
    if (!root) throw new NotFoundException("Message not found");
    const replies = await this.db.query.messages.findMany({
      where: and(eq(messages.channelId, channelId), eq(messages.parentMessageId, messageId), isNull(messages.deletedAt)),
      with: { author: true },
      orderBy: (m) => [asc(m.createdAt)],
    });
    const allIds = [root.id, ...replies.map((r) => r.id)];
    const [files, reacts, linked] = await Promise.all([this.files.forMessages(allIds), this.reactions.forEntities(orgId, userId, "message", allIds), this.tasksFor(orgId, allIds)]);
    return {
      root: { ...this.shape(root), replyCount: replies.length, lastReplyAt: replies.at(-1)?.createdAt ?? null, attachments: files.get(root.id) ?? [], reactions: reacts[root.id] ?? [], task: linked.get(root.id) ?? null },
      replies: replies.map((r) => ({ ...this.shape(r), attachments: files.get(r.id) ?? [], reactions: reacts[r.id] ?? [], task: linked.get(r.id) ?? null })),
    };
  }

  /**
   * Row 44: toggle an emoji on a message. Returns the grouped reactions with
   * `reacted` relative to the toggler; the broadcast lets each viewer work out
   * their own flag from the user list.
   */
  async react(orgId: string, channelId: string, messageId: string, userId: string, emoji: string) {
    await this.assertMember(channelId, userId);
    const msg = await this.db.query.messages.findFirst({ where: and(eq(messages.id, messageId), eq(messages.channelId, channelId), isNull(messages.deletedAt)), columns: { id: true, parentMessageId: true } });
    if (!msg) throw new NotFoundException("Message not found");
    const clean = (emoji ?? "").trim().slice(0, 16);
    if (!clean) throw new BadRequestException("Pick an emoji");
    const reactions = await this.reactions.toggle(orgId, userId, "message", messageId, clean);
    return { messageId, parentMessageId: msg.parentMessageId, reactions };
  }

  /** A channel message, or — with `parentMessageId` — a reply in that message's thread (one level deep). */
  async sendMessage(orgId: string, channelId: string, userId: string, body: string, parentMessageId?: string | null, attachmentIds: string[] = []) {
    await this.assertMember(channelId, userId);
    if (!body?.trim() && !attachmentIds.length) throw new BadRequestException("Message can't be empty");
    if (parentMessageId) {
      const parent = await this.db.query.messages.findFirst({
        where: and(eq(messages.id, parentMessageId), eq(messages.channelId, channelId), isNull(messages.deletedAt)),
        columns: { id: true, parentMessageId: true },
      });
      if (!parent) throw new BadRequestException("That message isn't in this channel");
      if (parent.parentMessageId) throw new BadRequestException("Reply to the thread's first message");
    }
    const [row] = await this.db
      .insert(messages)
      .values({ organizationId: orgId, channelId, authorId: userId, body: body ?? "", parentMessageId: parentMessageId ?? null })
      .returning();
    // Row 43: files were uploaded while composing; bind them to the message now.
    await this.files.attachToMessage(orgId, channelId, row!.id, attachmentIds);
    const withAuthor = await this.db.query.messages.findFirst({
      where: eq(messages.id, row!.id),
      with: { author: true },
    });
    const files = await this.files.forMessages([row!.id]);
    return { ...this.shape(withAuthor!), replyCount: 0, lastReplyAt: null, attachments: files.get(row!.id) ?? [], reactions: [] };
  }

  /**
   * A named channel. Private channels (row 39) are invite-only: they don't show
   * up in Browse and can't be joined, only added to by an existing member.
   */
  async createChannel(orgId: string, userId: string, input: { name: string; isPrivate?: boolean; memberIds?: string[] }) {
    const name = slug(input.name ?? "");
    if (!name || name === "channel") throw new BadRequestException("Channel name is required");
    const [ch] = await this.db
      .insert(channels)
      .values({ organizationId: orgId, type: "channel", name, isPrivate: Boolean(input.isPrivate), createdById: userId })
      .returning();
    const ids = await this.orgUserIds(orgId, [userId, ...(input.memberIds ?? [])]);
    await this.db
      .insert(channelMembers)
      .values(ids.map((id) => ({ channelId: ch!.id, userId: id, organizationId: orgId })))
      .onConflictDoNothing();
    return ch;
  }

  /** The 1:1 DM with one person — found if it exists, created if not. */
  openDm(orgId: string, meId: string, otherId: string) {
    return this.openGroupDm(orgId, meId, [otherId]);
  }

  /**
   * Row 39: a DM with one or more people. The conversation is identified by its
   * exact member set, so opening the same group twice lands in the same place.
   * DMs are unnamed; the client labels them with the other members.
   */
  async openGroupDm(orgId: string, meId: string, userIds: string[]) {
    const want = new Set([meId, ...userIds]);
    if (want.size < 2) throw new BadRequestException("Pick at least one other person");
    const ids = await this.orgUserIds(orgId, [...want]);
    if (ids.length !== want.size) throw new BadRequestException("Someone you picked isn't in this workspace");
    const key = [...want].sort().join(",");

    const mine = await this.db.query.channelMembers.findMany({ where: eq(channelMembers.userId, meId) });
    if (mine.length) {
      const candidates = await this.db.query.channels.findMany({
        where: and(
          eq(channels.organizationId, orgId),
          eq(channels.type, "dm"),
          inArray(
            channels.id,
            mine.map((m) => m.channelId),
          ),
        ),
        with: { members: true },
      });
      const existing = candidates.find((c) => c.members.map((m) => m.userId).sort().join(",") === key);
      if (existing) return { id: existing.id, created: false };
    }

    const [ch] = await this.db
      .insert(channels)
      .values({ organizationId: orgId, type: "dm", name: null, createdById: meId })
      .returning();
    await this.db.insert(channelMembers).values([...want].map((userId) => ({ channelId: ch!.id, userId, organizationId: orgId })));
    return { id: ch!.id, created: true };
  }

  /**
   * Row 41: who a message addresses. Only people who can see the channel count:
   * explicit picks from the composer, "@Full Name" / "@First" typed in the
   * body, plus the @channel and @here broadcasts.
   */
  private async resolveMentions(channelId: string, body: string, explicitIds: string[], actorId: string) {
    const rows = await this.db.query.channelMembers.findMany({
      where: eq(channelMembers.channelId, channelId),
      with: { user: { columns: { id: true, name: true } } },
    });
    const members = rows.map((m) => ({ id: m.user.id, name: m.user.name, notify: m.notify }));
    const memberIds = new Set(members.map((m) => m.id));
    const everyone = /(^|\s)@channel(?![\w-])/i.test(body);
    const here = /(^|\s)@here(?![\w-])/i.test(body);
    const direct = new Set<string>();
    for (const id of explicitIds) if (memberIds.has(id)) direct.add(id);
    const lower = body.toLowerCase();
    for (const m of [...members].sort((a, b) => b.name.length - a.name.length)) {
      const full = `@${m.name.toLowerCase()}`;
      const first = `@${m.name.split(" ")[0]!.toLowerCase()}`;
      if (lower.includes(full) || lower.includes(first)) direct.add(m.id);
    }
    direct.delete(actorId);
    return { members, direct: [...direct], everyone, here };
  }

  /**
   * Row 41: write inbox notifications for a message's mentions and return the
   * rows so the caller can push them live. Direct mentions win over @channel /
   * @here; @here reaches only members who are online right now. Honours each
   * receiver's "mention" preference.
   */
  async notifyMentions(
    orgId: string,
    actorId: string,
    channelId: string,
    msg: { id: string; body: string; parentMessageId: string | null },
    explicitIds: string[],
    online: Set<string>,
  ) {
    const ch = await this.channel(orgId, channelId);
    const { members, direct, everyone, here } = await this.resolveMentions(channelId, msg.body, explicitIds, actorId);
    const receivers = new Map<string, "you" | "channel" | "here" | "all">();
    if (everyone) for (const m of members) receivers.set(m.id, "channel");
    if (here) for (const m of members) if (online.has(m.id)) receivers.set(m.id, "here");
    for (const id of direct) receivers.set(id, "you");
    // Row 45: "All messages" people hear about every post; muted people hear nothing.
    for (const m of members) if (m.notify === "all" && !receivers.has(m.id)) receivers.set(m.id, "all");
    for (const m of members) if (m.notify === "muted") receivers.delete(m.id);
    receivers.delete(actorId);
    if (!receivers.size) return [];

    const ids = [...receivers.keys()];
    const prefs = await this.db
      .select()
      .from(notificationPreferences)
      .where(and(eq(notificationPreferences.organizationId, orgId), inArray(notificationPreferences.userId, ids)));
    const muted = new Set(prefs.filter((p) => !p.mention).map((p) => p.userId));
    // Row 73: the "chat" in-app switch (personal matrix <- workspace default <- on) gates "all messages" rows.
    const org = await this.db.query.organizations.findFirst({ where: eq(organizations.id, orgId), columns: { notificationDefaults: true } });
    const chatInApp = (id: string) => prefs.find((p) => p.userId === id)?.channels?.chat?.inApp ?? org?.notificationDefaults?.chat?.inApp ?? true;
    const actor = members.find((m) => m.id === actorId);
    const where = ch.type === "dm" ? "a direct message" : `#${ch.name}`;
    const excerpt = msg.body.length > 140 ? `${msg.body.slice(0, 137)}…` : msg.body;

    const values = ids
      // The global "mention" preference gates mentions; "all messages" is an explicit per-channel opt-in.
      .filter((id) => (receivers.get(id) === "all" ? chatInApp(id) : !muted.has(id)))
      .map((receiverId) => {
        const how = receivers.get(receiverId)!;
        const name = actor?.name ?? "Someone";
        return {
          organizationId: orgId,
          receiverId,
          triggeredById: actorId,
          entityType: "message",
          entityId: msg.id,
          verb: how === "all" ? "posted" : "mentioned",
          category: how === "all" ? "other" : "primary",
          title: how === "you" ? `${name} mentioned you in ${where}` : how === "all" ? `${name} posted in ${where}` : `${name} mentioned @${how} in ${where}`,
          body: `${how === "you" || how === "all" ? "" : `@${how} `}in ${where}: ${excerpt}`,
          data: { channelId, messageId: msg.id, parentMessageId: msg.parentMessageId, channelName: ch.name, how },
        };
      });
    if (!values.length) return [];
    return this.db.insert(notifications).values(values).returning();
  }

  /** Any org member can join a public named channel. Private and project channels are invite-only. */
  async join(orgId: string, channelId: string, userId: string) {
    // Row 39: another organisation's channel is a 403, like every other chat call; an unknown id stays 404.
    const elsewhere = await this.db.query.channels.findFirst({ where: eq(channels.id, channelId), columns: { organizationId: true } });
    if (elsewhere && elsewhere.organizationId !== orgId) throw new ForbiddenException("Not a member of this channel");
    const ch = await this.channel(orgId, channelId);
    if (ch.type !== "channel") throw new ForbiddenException("Channel not found");
    if (ch.projectId) throw new ForbiddenException("Join the project team to get into its channel");
    if (ch.isPrivate) throw new ForbiddenException("This channel is invite-only");
    await this.db
      .insert(channelMembers)
      .values({ channelId, userId, organizationId: orgId })
      .onConflictDoNothing();
    return { id: channelId, joined: true };
  }

  /** Row 39: an existing member invites people into a named channel. */
  async addMembers(orgId: string, channelId: string, byUserId: string, userIds: string[]) {
    const ch = await this.channel(orgId, channelId);
    if (ch.type === "dm") throw new BadRequestException("Start a new group message to add people");
    if (ch.projectId) throw new BadRequestException("Project channel members come from the project team");
    await this.assertMember(channelId, byUserId);
    const ids = await this.orgUserIds(orgId, userIds);
    if (ids.length) {
      await this.db
        .insert(channelMembers)
        .values(ids.map((userId) => ({ channelId, userId, organizationId: orgId })))
        .onConflictDoNothing();
    }
    return this.membersOf(channelId);
  }

  /** Leave a named channel. Project channels follow the team; DMs can't be left. */
  async leave(orgId: string, channelId: string, userId: string) {
    const ch = await this.channel(orgId, channelId);
    if (ch.type === "dm") throw new BadRequestException("Direct messages can't be left");
    if (ch.projectId) throw new BadRequestException("Leave the project team to leave its channel");
    await this.db.delete(channelMembers).where(and(eq(channelMembers.channelId, channelId), eq(channelMembers.userId, userId)));
    return { id: channelId, left: true };
  }

  /** Public named channels in the org (plus private ones I'm already in), with a joined flag. */
  async browse(orgId: string, userId: string) {
    const rows = await this.db.query.channels.findMany({
      where: and(eq(channels.organizationId, orgId), eq(channels.type, "channel")),
      with: { members: true },
      orderBy: (c) => [asc(c.createdAt)],
    });
    return rows
      .map((c) => ({
        id: c.id,
        name: c.name,
        topic: c.topic,
        isPrivate: c.isPrivate,
        projectId: c.projectId,
        memberCount: c.members.length,
        joined: c.members.some((m) => m.userId === userId),
      }))
      .filter((c) => c.joined || (!c.isPrivate && !c.projectId));
  }

  /**
   * Row 39: every project has one channel and its members are exactly the
   * project team. Called whenever the team or the project name changes.
   */
  async ensureProjectChannel(orgId: string, project: { id: string; name: string }, memberIds: string[]) {
    const name = slug(project.name);
    let ch = await this.db.query.channels.findFirst({
      where: and(eq(channels.organizationId, orgId), eq(channels.projectId, project.id)),
    });
    if (!ch) {
      [ch] = await this.db
        .insert(channels)
        .values({ organizationId: orgId, type: "channel", name, isPrivate: true, projectId: project.id })
        .returning();
    } else if (ch.name !== name) {
      await this.db.update(channels).set({ name, updatedAt: new Date() }).where(eq(channels.id, ch.id));
    }
    const want = new Set(await this.orgUserIds(orgId, memberIds));
    const current = await this.db.query.channelMembers.findMany({ where: eq(channelMembers.channelId, ch!.id) });
    const have = new Set(current.map((m) => m.userId));
    const add = [...want].filter((id) => !have.has(id));
    const drop = [...have].filter((id) => !want.has(id));
    if (add.length) {
      await this.db
        .insert(channelMembers)
        .values(add.map((userId) => ({ channelId: ch!.id, userId, organizationId: orgId })))
        .onConflictDoNothing();
    }
    if (drop.length) {
      await this.db.delete(channelMembers).where(and(eq(channelMembers.channelId, ch!.id), inArray(channelMembers.userId, drop)));
    }
    return ch!;
  }

  private shape(m: {
    id: string;
    channelId: string;
    body: string;
    createdAt: Date;
    parentMessageId: string | null;
    pinnedAt?: Date | null;
    kind?: "user" | "system";
    meta?: { type: string; link?: string; entityId?: string } | null;
    deletedAt?: Date | null;
    author: { id: string; name: string; avatarUrl: string | null };
  }) {
    return {
      id: m.id,
      channelId: m.channelId,
      body: m.deletedAt ? "" : m.body,
      deleted: Boolean(m.deletedAt),
      createdAt: m.createdAt,
      parentMessageId: m.parentMessageId,
      pinnedAt: m.pinnedAt ?? null,
      kind: m.kind ?? "user",
      meta: m.meta ?? null,
      author: { id: m.author.id, name: m.author.name, avatarUrl: m.author.avatarUrl },
    };
  }
}
