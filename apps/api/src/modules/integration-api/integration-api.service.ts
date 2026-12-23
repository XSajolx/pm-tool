import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { z } from "zod";
import { TasksService } from "../tasks/tasks.service.js";
import { CommentsService } from "../comments/comments.service.js";
import { LinkedFilesService } from "../linked-files/linked-files.service.js";
import { WorkspaceService } from "../workspace/workspace.service.js";
import { setAuditEntity } from "../../common/integration-context.js";
import type { UpdateTaskDto } from "../tasks/tasks.dto.js";
import { INTEGRATION_STORE, STATUS_CATEGORIES, type IntegrationContext, type IntegrationStore, type TaskRow } from "./integration-api.types.js";

const isoInstant = z.string().datetime({ offset: true });
const uuidList = z
  .string()
  .transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean))
  .pipe(z.array(z.string().uuid()).min(1).max(200));

export const listTasksQuerySchema = z.object({
  updated_since: isoInstant.optional(),
  project_ids: uuidList.optional(),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type ListTasksQueryDto = z.infer<typeof listTasksQuerySchema>;

export const PRIORITIES = ["urgent", "high", "normal", "low"] as const;

export const patchTaskSchema = z
  .object({
    title: z.string().trim().min(1).max(500).optional(),
    description: z.string().max(20_000).nullable().optional(),
    status_category: z.enum(STATUS_CATEGORIES).optional(),
    status_id: z.string().uuid().optional(),
    assignee_ids: z.array(z.string().uuid()).max(50).optional(),
    estimate_minutes: z.number().int().min(0).max(100_000).nullable().optional(),
    priority: z.enum(PRIORITIES).nullable().optional(),
    due_at: isoInstant.nullable().optional(),
  })
  .strict()
  .refine((d) => !(d.status_category && d.status_id), { message: "Send status_category or status_id, not both" })
  .refine((d) => Object.values(d).some((v) => v !== undefined), { message: "Nothing to change" });
export type PatchTaskDto = z.infer<typeof patchTaskSchema>;

export const commentSchema = z.object({ body: z.string().trim().min(1).max(10_000) }).strict();
export const linkSchema = z
  .object({
    url: z.string().url().max(2000).refine((u) => /^https?:\/\//i.test(u), { message: "Only http(s) links" }),
    title: z.string().trim().min(1).max(255).optional(),
  })
  .strict();

function webBase() {
  return (process.env.WEB_URL ?? process.env.CORS_ORIGIN ?? "http://localhost:5173").split(",")[0]!.trim().replace(/\/$/, "");
}

/** Opaque to clients: the (change_xid, id) keyset position of the last row returned. */
export function encodeCursor(row: Pick<TaskRow, "changeXid" | "id">) {
  return Buffer.from(JSON.stringify({ x: row.changeXid, i: row.id })).toString("base64url");
}

export function decodeCursor(cursor: string): { xid: string; id: string } {
  try {
    const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { x?: unknown; i?: unknown };
    if (typeof v.x === "string" && /^\d{1,19}$/.test(v.x) && z.string().uuid().safeParse(v.i).success) {
      return { xid: v.x, id: v.i as string };
    }
  } catch {
    /* fall through */
  }
  throw new BadRequestException("Invalid cursor");
}

/** Wire shape of a task. Generic on purpose: nothing here knows which client is calling. */
export function shapeTask(t: TaskRow, tags: string[], assignees: { id: string; name: string }[] = []) {
  return {
    id: t.id,
    reference: t.reference,
    title: t.title,
    description: t.description,
    url: `${webBase()}/t/${t.id}`,
    project_id: t.projectId,
    list_id: t.listId,
    parent_task_id: t.parentTaskId,
    status: t.statusId ? { id: t.statusId, name: t.statusName, category: t.statusCategory } : null,
    status_category: t.statusCategory,
    assignees,
    estimate_minutes: t.timeEstimateMinutes,
    priority: t.priority,
    due_at: t.dueDate?.toISOString() ?? null,
    completed_at: t.completedAt?.toISOString() ?? null,
    archived_at: t.archivedAt?.toISOString() ?? null,
    contact: t.contactId ? { id: t.contactId, email: t.contactEmail, phone: t.contactPhone } : null,
    tags,
    created_at: t.createdAt.toISOString(),
    /** Doubles as the task's version for optimistic clients. */
    updated_at: t.updatedAt.toISOString(),
  };
}

@Injectable()
export class IntegrationApiService {
  constructor(
    @Inject(INTEGRATION_STORE) private readonly store: IntegrationStore,
    private readonly tasks: TasksService,
    private readonly comments: CommentsService,
    private readonly linkedFiles: LinkedFilesService,
    private readonly workspace: WorkspaceService,
  ) {}

  async listTasks(ctx: IntegrationContext, q: ListTasksQueryDto) {
    let projectIds = ctx.projectIds;
    if (q.project_ids) {
      if (ctx.projectIds) {
        const outside = q.project_ids.filter((id) => !ctx.projectIds!.includes(id));
        if (outside.length) throw new ForbiddenException({ code: "project_not_allowed", message: "Token is not allowed on some of those projects" });
      }
      projectIds = q.project_ids;
    }
    const spaceIds = projectIds
      ? (await this.store.projectsIn(ctx.orgId, projectIds)).flatMap((p) => (p.spaceId ? [p.spaceId] : []))
      : null;

    const rows = await this.store.listTasks({
      orgId: ctx.orgId,
      updatedSince: q.updated_since ? new Date(q.updated_since) : null,
      spaceIds,
      after: q.cursor ? decodeCursor(q.cursor) : null,
      limit: q.limit + 1,
    });
    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;
    const ids = page.map((r) => r.id);
    const [tags, assignees] = await Promise.all([this.store.tagsFor(ctx.orgId, ids), this.store.assigneesFor(ctx.orgId, ids)]);
    return {
      data: page.map((r) => shapeTask(r, tags.get(r.id) ?? [], assignees.get(r.id) ?? [])),
      has_more: hasMore,
      next_cursor: page.length ? encodeCursor(page[page.length - 1]!) : (q.cursor ?? null),
    };
  }

  async getTask(ctx: IntegrationContext, id: string) {
    const row = await this.visibleTask(ctx, id);
    const [tags, assignees] = await Promise.all([this.store.tagsFor(ctx.orgId, [row.id]), this.store.assigneesFor(ctx.orgId, [row.id])]);
    return shapeTask(row, tags.get(row.id) ?? [], assignees.get(row.id) ?? []);
  }

  async patchTask(ctx: IntegrationContext, id: string, dto: PatchTaskDto) {
    const row = await this.visibleTask(ctx, id, { live: true });
    const patch: UpdateTaskDto = {};
    if (dto.status_id || dto.status_category) patch.statusId = await this.resolveStatus(ctx.orgId, row.spaceId, dto);
    if (dto.assignee_ids) patch.assigneeIds = await this.assertMembers(ctx.orgId, dto.assignee_ids);
    if (dto.title !== undefined) patch.title = dto.title;
    if (dto.description !== undefined) patch.description = dto.description ?? "";
    if (dto.estimate_minutes !== undefined) patch.timeEstimateMinutes = dto.estimate_minutes;
    if (dto.priority !== undefined) patch.priority = dto.priority;
    if (dto.due_at !== undefined) patch.dueDate = dto.due_at === null ? null : new Date(dto.due_at).toISOString();
    // The app's own update path: activity, completedAt, recurrence and notifications as usual.
    await this.tasks.update(ctx.orgId, ctx.actorId, id, patch);
    setAuditEntity("task", id);
    return this.getTask(ctx, id);
  }

  async addComment(ctx: IntegrationContext, id: string, body: string) {
    await this.visibleTask(ctx, id, { live: true });
    const c = await this.comments.create(ctx.orgId, ctx.actorId, id, { body });
    setAuditEntity("comment", c.id);
    return { id: c.id, task_id: id, body: c.body, created_at: c.createdAt.toISOString() };
  }

  async addLink(ctx: IntegrationContext, id: string, link: { url: string; title?: string }) {
    await this.visibleTask(ctx, id, { live: true });
    // The inserted row itself: re-listing and taking the last could return a concurrent request's link.
    const added = await this.linkedFiles.addOne(ctx.orgId, ctx.actorId, { entityType: "task", entityId: id, url: link.url, name: link.title ?? null });
    setAuditEntity("link", added.id);
    return { id: added.id, task_id: id, url: added.url, title: added.name };
  }

  /** status_id must be in the space; status_category picks that category's first status by position. */
  async resolveStatus(orgId: string, spaceId: string, dto: { status_id?: string; status_category?: string }) {
    const all = await this.store.statusesOfSpace(orgId, spaceId);
    const hit = dto.status_id
      ? all.find((s) => s.id === dto.status_id)
      : [...all].sort((a, b) => a.position - b.position).find((s) => s.category === dto.status_category);
    if (!hit) {
      throw new BadRequestException({
        code: "unknown_status",
        message: dto.status_id ? "That status is not in this task's space" : `This space has no "${dto.status_category}" status`,
      });
    }
    return hit.id;
  }

  /** Every id must be an active member of the org; the error never echoes the ids. */
  async assertMembers(orgId: string, ids: string[]) {
    const unique = [...new Set(ids)];
    const active = new Set((await this.workspace.members(orgId)).map((m) => m.id));
    const unknown = unique.filter((id) => !active.has(id));
    if (unknown.length) throw new BadRequestException({ code: "unknown_assignees", message: `${unknown.length} assignee(s) are not active members of this workspace` });
    return unique;
  }

  /**
   * 404 for a task in another org or outside the token's projects: never reveal it exists.
   * Reads still see trashed tasks (GET /tasks reports archived_at); writes pass
   * `{ live: true }` so a trashed task can't be edited, commented on, re-trashed
   * (which would re-stamp archived_at) or used as a parent.
   */
  async visibleTask(ctx: IntegrationContext, id: string, opts: { live?: boolean } = {}) {
    const row = await this.store.getTask(ctx.orgId, id);
    if (!row || row.organizationId !== ctx.orgId) throw new NotFoundException("Task not found");
    if (ctx.projectIds && (!row.projectId || !ctx.projectIds.includes(row.projectId))) throw new NotFoundException("Task not found");
    if (opts.live && row.archivedAt) throw new NotFoundException("Task not found");
    return row;
  }
}
