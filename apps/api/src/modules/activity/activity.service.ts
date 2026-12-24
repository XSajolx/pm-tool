import { Inject, Injectable } from "@nestjs/common";
import { AsyncLocalStorage } from "node:async_hooks";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { DRIZZLE } from "../../db/drizzle.module.js";
import type { DB } from "../../db/index.js";
import { getIntegrationContext } from "../../common/integration-context.js";
import { activityLog, documents, milestones, projectStages, projects, statuses, tasks, users, automationRules, integrationTokens } from "../../db/schema.js";
import { desc as descOrder, gte, ilike, lt, lte } from "drizzle-orm";

/** One field-level change. Stored as an array in `activity_log.changes`. */
export interface FieldChange {
  field: string;
  from: unknown;
  to: unknown;
}

export interface RecordActivity {
  orgId: string;
  actorId: string | null;
  entityType:
    | "task"
    | "comment"
    | "list"
    | "cycle"
    | "stage"
    | "milestone"
    | "intake_item"
    | "company"
    | "contact"
    | "deal"
    | "estimate"
    | "invoice"
    | "contract"
    | "expense"
    | "meeting"
    | "document"
    | "project"
    | "workspace"
    | "member"
    | "invitation"
    | "integration"
    | "custom_field"
    | "contractor"
    | "message";
  entityId: string;
  action: string;
  changes?: FieldChange[];
}

/**
 * The audit trail. Every mutation that a human would care about writes exactly
 * one row here, and notifications are derived from those rows rather than
 * emitted separately at each call site — so "what happened" and "who was told"
 * can't drift apart.
 *
 * Changes are stored as field-level diffs ({field, from, to}) rather than prose,
 * which is what lets the UI render "moved from To Do to In Progress" without the
 * writer having to compose a sentence.
 */
export type ActivityRow = typeof activityLog.$inferSelect;
export type ActivityListener = (row: ActivityRow) => Promise<void> | void;

/** Row 155: while an automation acts, every activity row it produces is stamped with the rule. */
const ruleContext = new AsyncLocalStorage<{ ruleId: string }>();

@Injectable()
export class ActivityService {
  private readonly listeners: ActivityListener[] = [];

  constructor(@Inject(DRIZZLE) private readonly db: DB) {}

  /** Row 153: automations subscribe here — one hook, every mutation, no per-call-site wiring. */
  onRecord(fn: ActivityListener) {
    this.listeners.push(fn);
  }

  /** Run `fn` as rule `ruleId`: activity written inside carries the rule id (and never re-triggers rules). */
  runAsRule<T>(ruleId: string, fn: () => Promise<T>) {
    return ruleContext.run({ ruleId }, fn);
  }

  async record(input: RecordActivity) {
    const ruleId = ruleContext.getStore()?.ruleId ?? null;
    // Changes made through the integration gateway carry the token and request (joins to integration_audit_log).
    // A rule acting inside that call is the rule's change, not the token's.
    const integration = ruleId ? undefined : getIntegrationContext();
    const [row] = await this.db
      .insert(activityLog)
      .values({
        organizationId: input.orgId,
        actorId: input.actorId,
        entityType: input.entityType,
        entityId: input.entityId,
        action: input.action,
        changes: input.changes?.length ? { fields: input.changes } : null,
        ruleId,
        integrationTokenId: integration?.tokenId ?? null,
        requestId: integration?.tokenId ? integration.requestId : null,
      })
      .returning();
    // Rows made by a rule do not feed rules again — no chains, no loops.
    if (!ruleId) for (const fn of this.listeners) void Promise.resolve().then(() => fn(row!)).catch(() => undefined);
    return row!;
  }

  /**
   * Compares two snapshots and returns only what actually moved. Undefined
   * values in `after` mean "not submitted", not "cleared", so they're skipped —
   * otherwise a PATCH of one field would log every other field as nulled.
   */
  diff(
    before: Record<string, unknown>,
    after: Record<string, unknown>,
    fields: string[],
  ): FieldChange[] {
    const changes: FieldChange[] = [];
    for (const field of fields) {
      if (after[field] === undefined) continue;
      const from = normalise(before[field]);
      const to = normalise(after[field]);
      if (from !== to) changes.push({ field, from: before[field] ?? null, to: after[field] ?? null });
    }
    return changes;
  }

  /** Newest-first history for one entity, with the actor resolved. */
  async listFor(orgId: string, entityType: string, entityId: string, limit = 100) {
    const rows = await this.db
      .select()
      .from(activityLog)
      .where(
        and(
          eq(activityLog.organizationId, orgId),
          eq(activityLog.entityType, entityType),
          eq(activityLog.entityId, entityId),
        ),
      )
      .orderBy(desc(activityLog.createdAt))
      .limit(limit);

    return this.withActors(rows);
  }

  /**
   * Row 102: everything that happened on one project - its tasks and comments,
   * stages, milestones, docs filed under it, and team/detail changes - with the
   * entity each row is about resolved to a label so the feed reads as prose.
   */
  async listForProject(orgId: string, projectId: string, limit = 150) {
    const project = await this.db.query.projects.findFirst({
      where: and(eq(projects.id, projectId), eq(projects.organizationId, orgId)),
      columns: { id: true, spaceId: true },
    });
    if (!project) return { entries: [], statuses: {}, users: {} };
    const conds = [
      and(inArray(activityLog.entityType, ["list", "project"]), eq(activityLog.entityId, projectId)),
      and(eq(activityLog.entityType, "stage"), sql`${activityLog.entityId} in (select id from project_stages where project_id = ${projectId})`),
      and(eq(activityLog.entityType, "milestone"), sql`${activityLog.entityId} in (select id from milestones where project_id = ${projectId})`),
      and(eq(activityLog.entityType, "document"), sql`${activityLog.entityId} in (select id from documents where project_id = ${projectId})`),
      // Row 120: guest portal links granting this project (guest_invited / guest_revoked).
      and(eq(activityLog.entityType, "invitation"), sql`${activityLog.entityId} in (select id from portal_access where organization_id = ${orgId} and project_ids @> ${JSON.stringify([projectId])}::jsonb)`),
    ];
    if (project.spaceId) {
      conds.push(
        and(
          eq(activityLog.entityType, "task"),
          sql`${activityLog.entityId} in (select t.id from tasks t join lists l on l.id = t.list_id where l.space_id = ${project.spaceId})`,
        ),
      );
    }
    const rows = await this.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.organizationId, orgId), or(...conds)))
      .orderBy(desc(activityLog.createdAt))
      .limit(limit);
    const base = await this.withActors(rows);

    // Labels for the things the rows are about.
    const idsOf = (type: string) => [...new Set(rows.filter((r) => r.entityType === type).map((r) => r.entityId))];
    const [taskRows, stageRows, msRows, docRows] = await Promise.all([
      idsOf("task").length ? this.db.select({ id: tasks.id, reference: tasks.reference, title: tasks.title }).from(tasks).where(inArray(tasks.id, idsOf("task"))) : [],
      idsOf("stage").length ? this.db.select({ id: projectStages.id, name: projectStages.name }).from(projectStages).where(inArray(projectStages.id, idsOf("stage"))) : [],
      idsOf("milestone").length ? this.db.select({ id: milestones.id, name: milestones.name }).from(milestones).where(inArray(milestones.id, idsOf("milestone"))) : [],
      idsOf("document").length ? this.db.select({ id: documents.id, title: documents.title }).from(documents).where(inArray(documents.id, idsOf("document"))) : [],
    ]);
    const labels = new Map<string, string>();
    for (const t of taskRows) labels.set(t.id, t.reference ? `${t.reference} ${t.title}` : t.title);
    for (const st of stageRows) labels.set(st.id, st.name);
    for (const m of msRows) labels.set(m.id, m.name);
    for (const d of docRows) labels.set(d.id, d.title || "Untitled");

    // Names for ids that show up inside field diffs (status moves, assignees, members).
    const statusIds = new Set<string>();
    const userIds = new Set<string>();
    for (const e of base) {
      for (const c of e.changes) {
        if (c.field === "statusId") for (const v of [c.from, c.to]) if (typeof v === "string") statusIds.add(v);
        if (["member", "memberRole", "leadId", "assigneeId"].includes(c.field) || e.action === "assigned" || e.action === "unassigned") {
          for (const v of [c.from, c.to]) if (typeof v === "string" && /^[0-9a-f-]{36}$/.test(v)) userIds.add(v);
        }
      }
    }
    const [statusRows, userRows] = await Promise.all([
      statusIds.size ? this.db.select({ id: statuses.id, name: statuses.name }).from(statuses).where(inArray(statuses.id, [...statusIds])) : [],
      userIds.size ? this.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [...userIds])) : [],
    ]);

    return {
      entries: base.map((e) => ({ ...e, entity: { type: e.entityType, id: e.entityId, label: labels.get(e.entityId) ?? null } })),
      statuses: Object.fromEntries(statusRows.map((s) => [s.id, s.name])),
      users: Object.fromEntries(userRows.map((u) => [u.id, u.name])),
    };
  }

  /**
   * Row 115: the workspace audit log. Everything in activity_log, searchable
   * by free text (action, entity type, actor name, the diff itself), filterable
   * by type / actor / date, newest first with cursor paging.
   */
  async listAudit(orgId: string, f: { q?: string; entityType?: string; actorId?: string; from?: string; to?: string; cursor?: string; limit?: number }) {
    const limit = Math.min(200, Math.max(1, f.limit ?? 50));
    const conds = [eq(activityLog.organizationId, orgId)];
    if (f.entityType) conds.push(eq(activityLog.entityType, f.entityType));
    if (f.actorId) conds.push(eq(activityLog.actorId, f.actorId));
    if (f.from) conds.push(gte(activityLog.createdAt, new Date(f.from)));
    if (f.to) conds.push(lte(activityLog.createdAt, new Date(f.to)));
    if (f.cursor) conds.push(lt(activityLog.createdAt, new Date(f.cursor)));
    if (f.q?.trim()) {
      const like = `%${f.q.trim()}%`;
      conds.push(
        or(
          ilike(activityLog.action, like),
          ilike(activityLog.entityType, like),
          sql`${activityLog.changes}::text ilike ${like}`,
          sql`${activityLog.entityId}::text ilike ${like}`,
          sql`exists (select 1 from users u where u.id = ${activityLog.actorId} and u.name ilike ${like})`,
        )!,
      );
    }
    const rows = await this.db
      .select()
      .from(activityLog)
      .where(and(...conds))
      .orderBy(descOrder(activityLog.createdAt))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const base = await this.withActors(page);
    const labels = await this.labelsFor(page);
    return {
      entries: base.map((e) => ({ ...e, label: labels.get(`${e.entityType}:${e.entityId}`) ?? null })),
      nextCursor: rows.length > limit ? page[page.length - 1]!.createdAt.toISOString() : null,
    };
  }

  /** Human labels for the things audit rows point at (batched per type). */
  private async labelsFor(rows: (typeof activityLog.$inferSelect)[]) {
    const out = new Map<string, string>();
    const ids = (types: string[]) => [...new Set(rows.filter((r) => types.includes(r.entityType)).map((r) => r.entityId))];
    const [t, d, p, u, m, st] = await Promise.all([
      ids(["task"]).length ? this.db.select({ id: tasks.id, reference: tasks.reference, title: tasks.title }).from(tasks).where(inArray(tasks.id, ids(["task"]))) : [],
      ids(["document"]).length ? this.db.select({ id: documents.id, title: documents.title }).from(documents).where(inArray(documents.id, ids(["document"]))) : [],
      ids(["project", "list"]).length ? this.db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, ids(["project", "list"]))) : [],
      ids(["member"]).length ? this.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids(["member"]))) : [],
      ids(["milestone"]).length ? this.db.select({ id: milestones.id, name: milestones.name }).from(milestones).where(inArray(milestones.id, ids(["milestone"]))) : [],
      ids(["stage"]).length ? this.db.select({ id: projectStages.id, name: projectStages.name }).from(projectStages).where(inArray(projectStages.id, ids(["stage"]))) : [],
    ]);
    for (const x of t) out.set(`task:${x.id}`, x.reference ? `${x.reference} ${x.title}` : x.title);
    for (const x of d) out.set(`document:${x.id}`, x.title || "Untitled");
    for (const x of p) { out.set(`project:${x.id}`, x.name); out.set(`list:${x.id}`, x.name); }
    for (const x of u) out.set(`member:${x.id}`, x.name);
    for (const x of m) out.set(`milestone:${x.id}`, x.name);
    for (const x of st) out.set(`stage:${x.id}`, x.name);
    return out;
  }

  /** Org-wide feed — powers a "recent activity" panel. */
  async listForOrg(orgId: string, limit = 50) {
    const rows = await this.db
      .select()
      .from(activityLog)
      .where(eq(activityLog.organizationId, orgId))
      .orderBy(desc(activityLog.createdAt))
      .limit(limit);

    return this.withActors(rows);
  }

  /** One extra query for all actors rather than a join per row. */
  private async withActors(rows: (typeof activityLog.$inferSelect)[]) {
    const actorIds = [...new Set(rows.map((r) => r.actorId).filter(Boolean))] as string[];
    const ruleIds = [...new Set(rows.map((r) => r.ruleId).filter(Boolean))] as string[];
    const tokenIds = [...new Set(rows.map((r) => r.integrationTokenId).filter(Boolean))] as string[];
    const [actors, rules, tokens] = await Promise.all([
      actorIds.length ? this.db.select().from(users).where(inArray(users.id, actorIds)) : [],
      ruleIds.length ? this.db.select({ id: automationRules.id, name: automationRules.name }).from(automationRules).where(inArray(automationRules.id, ruleIds)) : [],
      tokenIds.length ? this.db.select({ id: integrationTokens.id, name: integrationTokens.name }).from(integrationTokens).where(inArray(integrationTokens.id, tokenIds)) : [],
    ]);
    const byId = new Map(actors.map((a) => [a.id, a]));
    const ruleBy = new Map(rules.map((r) => [r.id, r]));
    const tokenBy = new Map(tokens.map((t) => [t.id, t]));

    return rows.map((r) => {
      const actor = r.actorId ? byId.get(r.actorId) : undefined;
      const rule = r.ruleId ? ruleBy.get(r.ruleId) : undefined;
      return {
        id: r.id,
        entityType: r.entityType,
        entityId: r.entityId,
        action: r.action,
        changes: (r.changes as { fields?: FieldChange[] } | null)?.fields ?? [],
        createdAt: r.createdAt,
        actor: actor
          ? { id: actor.id, name: actor.name, avatarUrl: actor.avatarUrl }
          : null,
        /** Row 155: which automation rule did this, if any. */
        rule: rule ? { id: rule.id, name: rule.name } : null,
        /** Made through the integration gateway with this token; requestId joins integration_audit_log. */
        integration: r.integrationTokenId ? { id: r.integrationTokenId, name: tokenBy.get(r.integrationTokenId)?.name ?? "Integration" } : null,
        requestId: r.requestId,
      };
    });
  }
}

/** Dates and ids compare badly by reference; flatten to a primitive first. */
function normalise(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  return String(v);
}
