import { Inject, Injectable } from "@nestjs/common";
import { and, asc, desc, eq, gte, inArray, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { DRIZZLE } from "../../db/drizzle.module.js";
import type { DB } from "../../db/index.js";
import { contacts, taskAssignees, users, integrationAuditLog, integrationIdempotency, integrationTokens, lists, memberships, projects, statuses, tags, taskTags, tasks } from "../../db/schema.js";
import { accessEnded } from "../auth/auth.service.js";
import type { AuditOutcome, AuditRow, IdempotentRow, IntegrationStore, IntegrationTokenRow, ListAuditQuery, ListTasksQuery, StatusCategory, TaskRow } from "./integration-api.types.js";

const taskColumns = {
  id: tasks.id,
  organizationId: tasks.organizationId,
  reference: tasks.reference,
  title: tasks.title,
  description: tasks.description,
  listId: tasks.listId,
  spaceId: lists.spaceId,
  projectId: projects.id,
  parentTaskId: tasks.parentTaskId,
  statusId: tasks.statusId,
  statusName: statuses.name,
  statusCategory: statuses.category,
  priority: tasks.priority,
  timeEstimateMinutes: tasks.timeEstimateMinutes,
  dueDate: tasks.dueDate,
  completedAt: tasks.completedAt,
  archivedAt: tasks.archivedAt,
  contactId: tasks.contactId,
  contactEmail: contacts.email,
  contactPhone: contacts.phone,
  createdAt: tasks.createdAt,
  updatedAt: tasks.updatedAt,
  changeXid: sql<string>`(${tasks.changeXid})::text`,
};

/** A trashed project hides everything under it (ProjectsService.trash), so its tasks and lists are out of reach. */
const projectLive = or(isNull(projects.id), isNull(projects.archivedAt));

/** Every join repeats the org filter, so a foreign id can never pull in another tenant's row. */
function taskSelect(db: DB, where: SQL | undefined) {
  return db
    .select(taskColumns)
    .from(tasks)
    .innerJoin(lists, and(eq(lists.id, tasks.listId), eq(lists.organizationId, tasks.organizationId)))
    .leftJoin(projects, and(eq(projects.spaceId, lists.spaceId), eq(projects.organizationId, tasks.organizationId)))
    .leftJoin(statuses, and(eq(statuses.id, tasks.statusId), eq(statuses.organizationId, tasks.organizationId)))
    .leftJoin(contacts, and(eq(contacts.id, tasks.contactId), eq(contacts.organizationId, tasks.organizationId)))
    .where(and(where, projectLive));
}

/**
 * The change feed. Pages on (change_xid, id), where change_xid is the id of the transaction
 * that last wrote the row (trigger, migration 0093), and only returns rows written by
 * transactions older than the oldest one still running. Every write not yet visible, or not
 * yet made, therefore gets a larger change_xid than anything already returned, so a cursor
 * never skips a task that committed late (paging on the app-clock updated_at did: TasksService
 * stamps it before its other awaits). A long-running transaction delays the feed; it never
 * loses rows. Exported so a test can assert the SQL without a database.
 */
export function buildListTasksQuery(db: DB, q: ListTasksQuery) {
  const conds: (SQL | undefined)[] = [
    eq(tasks.organizationId, q.orgId),
    sql`${tasks.changeXid} < pg_snapshot_xmin(pg_current_snapshot())::text::bigint`,
  ];
  if (q.updatedSince) conds.push(gte(tasks.updatedAt, q.updatedSince));
  if (q.spaceIds) conds.push(inArray(lists.spaceId, q.spaceIds));
  if (q.after) conds.push(sql`(${tasks.changeXid}, ${tasks.id}) > (${q.after.xid}::bigint, ${q.after.id}::uuid)`);
  return taskSelect(db, and(...conds))
    .orderBy(asc(tasks.changeXid), asc(tasks.id))
    .limit(q.limit);
}

export function buildGetTaskQuery(db: DB, orgId: string, id: string) {
  return taskSelect(db, and(eq(tasks.organizationId, orgId), eq(tasks.id, id))).limit(1);
}

/**
 * One statement, so two retries of an expired or abandoned key can't both win: the upsert
 * row-locks the existing key, and the loser re-checks setWhere against the winner's fresh row.
 */
export function buildClaimIdempotentQuery(db: DB, row: { tokenId: string; key: string; requestHash: string }, opts: { ttlMs: number; leaseMs: number }) {
  const t = integrationIdempotency;
  return db
    .insert(t)
    .values({ tokenId: row.tokenId, key: row.key, requestHash: row.requestHash, status: 0, response: null })
    .onConflictDoUpdate({
      target: [t.tokenId, t.key],
      set: { requestHash: row.requestHash, status: 0, response: null, createdAt: sql`now()` },
      setWhere: sql`${t.createdAt} < now() - make_interval(secs => ${opts.ttlMs / 1000}) or (${t.status} = 0 and ${t.createdAt} < now() - make_interval(secs => ${opts.leaseMs / 1000}))`,
    })
    .returning({ claim: sql<string>`(${t.createdAt})::text` });
}

/** The row still holds this request's claim (a takeover re-stamps created_at). */
function heldClaim(tokenId: string, key: string, claim: string) {
  const t = integrationIdempotency;
  return and(eq(t.tokenId, tokenId), eq(t.key, key), sql`${t.createdAt} = ${claim}::timestamptz`);
}

@Injectable()
export class DrizzleIntegrationStore implements IntegrationStore {
  constructor(@Inject(DRIZZLE) private readonly db: DB) {}

  async findTokenByHash(hash: string): Promise<IntegrationTokenRow | null> {
    const [row] = await this.db.select().from(integrationTokens).where(eq(integrationTokens.tokenHash, hash)).limit(1);
    return row ?? null;
  }

  async insertToken(row: Omit<IntegrationTokenRow, "id" | "createdAt" | "lastUsedAt" | "revokedAt">) {
    const [created] = await this.db.insert(integrationTokens).values(row).returning();
    return created!;
  }

  listTokens(orgId: string) {
    return this.db
      .select()
      .from(integrationTokens)
      .where(eq(integrationTokens.organizationId, orgId))
      .orderBy(asc(integrationTokens.createdAt));
  }

  async revokeToken(orgId: string, id: string, at: Date) {
    const rows = await this.db
      .update(integrationTokens)
      .set({ revokedAt: at })
      .where(and(eq(integrationTokens.id, id), eq(integrationTokens.organizationId, orgId), isNull(integrationTokens.revokedAt)))
      .returning({ id: integrationTokens.id });
    return rows.length > 0;
  }

  async touchToken(id: string, at: Date) {
    await this.db.update(integrationTokens).set({ lastUsedAt: at }).where(eq(integrationTokens.id, id));
  }

  async projectsIn(orgId: string, ids: string[]) {
    if (!ids.length) return [];
    return this.db
      .select({ id: projects.id, spaceId: projects.spaceId })
      .from(projects)
      .where(and(eq(projects.organizationId, orgId), inArray(projects.id, ids), isNull(projects.archivedAt)));
  }

  async listTasks(q: ListTasksQuery): Promise<TaskRow[]> {
    if (q.spaceIds && !q.spaceIds.length) return [];
    return (await buildListTasksQuery(this.db, q)) as TaskRow[];
  }

  async getTask(orgId: string, id: string): Promise<TaskRow | null> {
    const [row] = await buildGetTaskQuery(this.db, orgId, id);
    return (row as TaskRow | undefined) ?? null;
  }

  async tagsFor(orgId: string, taskIds: string[]) {
    const out = new Map<string, string[]>();
    if (!taskIds.length) return out;
    const rows = await this.db
      .select({ taskId: taskTags.taskId, name: tags.name })
      .from(taskTags)
      .innerJoin(tags, eq(tags.id, taskTags.tagId))
      .where(and(eq(tags.organizationId, orgId), inArray(taskTags.taskId, taskIds)));
    for (const r of rows) out.set(r.taskId, [...(out.get(r.taskId) ?? []), r.name]);
    return out;
  }

  async listScope(orgId: string, listId: string) {
    const [row] = await this.db
      .select({ id: lists.id, spaceId: lists.spaceId, projectId: projects.id })
      .from(lists)
      .leftJoin(projects, and(eq(projects.spaceId, lists.spaceId), eq(projects.organizationId, orgId)))
      .where(and(eq(lists.id, listId), eq(lists.organizationId, orgId), projectLive))
      .limit(1);
    return row ?? null;
  }

  async assigneesFor(orgId: string, taskIds: string[]) {
    const out = new Map<string, { id: string; name: string }[]>();
    if (!taskIds.length) return out;
    const rows = await this.db
      .select({ taskId: taskAssignees.taskId, id: users.id, name: users.name })
      .from(taskAssignees)
      .innerJoin(tasks, eq(tasks.id, taskAssignees.taskId))
      .innerJoin(users, eq(users.id, taskAssignees.userId))
      .where(and(eq(tasks.organizationId, orgId), inArray(taskAssignees.taskId, taskIds)));
    for (const r of rows) out.set(r.taskId, [...(out.get(r.taskId) ?? []), { id: r.id, name: r.name }]);
    return out;
  }

  async statusesOfSpace(orgId: string, spaceId: string) {
    const rows = await this.db
      .select({ id: statuses.id, category: statuses.category, position: statuses.position })
      .from(statuses)
      .where(and(eq(statuses.organizationId, orgId), eq(statuses.spaceId, spaceId)))
      .orderBy(asc(statuses.position));
    return rows as { id: string; category: StatusCategory; position: number }[];
  }

  async creatorActive(orgId: string, userId: string) {
    const [m] = await this.db
      .select({ deactivatedAt: memberships.deactivatedAt, endDate: memberships.endDate, role: memberships.role })
      .from(memberships)
      .where(and(eq(memberships.organizationId, orgId), eq(memberships.userId, userId)))
      .limit(1);
    // Only admins may mint tokens, so a creator who left or was demoted takes the token down with them.
    return !!m && !accessEnded(m) && (m.role === "owner" || m.role === "admin");
  }

  async findIdempotent(tokenId: string, key: string): Promise<IdempotentRow | null> {
    const [row] = await this.db
      .select()
      .from(integrationIdempotency)
      .where(and(eq(integrationIdempotency.tokenId, tokenId), eq(integrationIdempotency.key, key)))
      .limit(1);
    return row ?? null;
  }

  async claimIdempotent(row: { tokenId: string; key: string; requestHash: string }, opts: { ttlMs: number; leaseMs: number }) {
    const won = await buildClaimIdempotentQuery(this.db, row, opts);
    return won[0]?.claim ?? null;
  }

  async completeIdempotent(tokenId: string, key: string, claim: string, status: number, response: unknown) {
    await this.db.update(integrationIdempotency).set({ status, response }).where(heldClaim(tokenId, key, claim));
  }

  async deleteIdempotent(tokenId: string, key: string, claim: string) {
    await this.db.delete(integrationIdempotency).where(heldClaim(tokenId, key, claim));
  }

  async insertAudit(row: AuditRow) {
    const { id: _id, createdAt: _c, ...values } = row;
    await this.db.insert(integrationAuditLog).values(values);
  }

  async listAudit(q: ListAuditQuery) {
    const where: SQL[] = [eq(integrationAuditLog.organizationId, q.orgId)];
    if (q.tokenId) where.push(eq(integrationAuditLog.tokenId, q.tokenId));
    if (q.outcome === "issues") where.push(ne(integrationAuditLog.outcome, "ok"));
    else if (q.outcome) where.push(eq(integrationAuditLog.outcome, q.outcome));
    if (q.since) where.push(gte(integrationAuditLog.createdAt, q.since));
    if (q.after) {
      // Keyset paging on (created_at desc, id desc), compared as Postgres text to keep microseconds.
      where.push(
        or(
          sql`${integrationAuditLog.createdAt} < ${q.after.createdAt}::timestamptz`,
          and(sql`${integrationAuditLog.createdAt} = ${q.after.createdAt}::timestamptz`, lt(integrationAuditLog.id, q.after.id)),
        )!,
      );
    }
    const rows = await this.db
      .select({ row: integrationAuditLog, createdAtText: sql<string>`(${integrationAuditLog.createdAt})::text` })
      .from(integrationAuditLog)
      .where(and(...where))
      .orderBy(desc(integrationAuditLog.createdAt), desc(integrationAuditLog.id))
      .limit(q.limit);
    return rows.map((r) => ({
      ...r.row,
      transport: r.row.transport as AuditRow["transport"],
      outcome: r.row.outcome as AuditOutcome,
      createdAtText: r.createdAtText,
    }));
  }

  async purgeIdempotent(before: Date) {
    await this.db.delete(integrationIdempotency).where(lt(integrationIdempotency.createdAt, before));
  }

  async purgeAudit(before: Date) {
    const gone = await this.db.delete(integrationAuditLog).where(lt(integrationAuditLog.createdAt, before)).returning({ id: integrationAuditLog.id });
    return gone.length;
  }
}
