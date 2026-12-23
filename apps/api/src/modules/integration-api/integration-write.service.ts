import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { z } from "zod";
import { setAuditEntity } from "../../common/integration-context.js";
import { ProjectsService } from "../projects/projects.service.js";
import { TasksService } from "../tasks/tasks.service.js";
import { WorkspaceService } from "../workspace/workspace.service.js";
import { INTEGRATION_STORE, STATUS_CATEGORIES, type IntegrationContext, type IntegrationStore } from "./integration-api.types.js";
import { IntegrationApiService, PRIORITIES } from "./integration-api.service.js";
import { IntegrationReadService } from "./integration-read.service.js";

const isoInstant = z.string().datetime({ offset: true });
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const createProjectSchema = z
  .object({
    name: z.string().trim().min(1).max(255),
    client_name: z.string().trim().max(255).nullable().optional(),
    description: z.string().max(20_000).optional(),
    color: color.optional(),
    start_date: isoInstant.nullable().optional(),
    end_date: isoInstant.nullable().optional(),
  })
  .strict();

export const createListSchema = z.object({ name: z.string().trim().min(1).max(255) }).strict();

export const createStatusSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    category: z.enum(STATUS_CATEGORIES),
    color: color.optional(),
    /** 0 = first. Omitted = last. */
    position: z.number().int().min(0).max(1000).optional(),
  })
  .strict();

export const createTaskSchema = z
  .object({
    list_id: z.string().uuid(),
    title: z.string().trim().min(1).max(500),
    description: z.string().max(20_000).optional(),
    status_id: z.string().uuid().optional(),
    status_category: z.enum(STATUS_CATEGORIES).optional(),
    parent_task_id: z.string().uuid().optional(),
    assignee_ids: z.array(z.string().uuid()).max(50).optional(),
    estimate_minutes: z.number().int().min(0).max(100_000).nullable().optional(),
    priority: z.enum(PRIORITIES).nullable().optional(),
    start_at: isoInstant.nullable().optional(),
    due_at: isoInstant.nullable().optional(),
  })
  .strict()
  .refine((d) => !(d.status_category && d.status_id), { message: "Send status_category or status_id, not both" });

/**
 * Gateway writes. Every write goes through the app's own services so activity,
 * notifications and automations behave as in the app; this layer only checks
 * scope boundaries (404 outside the token's projects) and Orbit's rules.
 */
@Injectable()
export class IntegrationWriteService {
  constructor(
    @Inject(INTEGRATION_STORE) private readonly store: IntegrationStore,
    private readonly api: IntegrationApiService,
    private readonly read: IntegrationReadService,
    private readonly projects: ProjectsService,
    private readonly workspace: WorkspaceService,
    private readonly tasks: TasksService,
  ) {}

  async createProject(ctx: IntegrationContext, dto: z.infer<typeof createProjectSchema>) {
    const p = await this.projects.create(ctx.orgId, ctx.actorId, {
      name: dto.name,
      ...(dto.client_name !== undefined ? { clientName: dto.client_name } : {}),
      ...(dto.description !== undefined ? { description: dto.description } : {}),
      ...(dto.color !== undefined ? { color: dto.color } : {}),
      ...(dto.start_date !== undefined ? { startDate: dto.start_date } : {}),
      ...(dto.end_date !== undefined ? { endDate: dto.end_date } : {}),
    });
    setAuditEntity("project", p.id);
    return this.read.getProject(ctx, p.id);
  }

  async createList(ctx: IntegrationContext, projectId: string, dto: z.infer<typeof createListSchema>) {
    const p = await this.read.assertProject(ctx, projectId);
    const list = await this.workspace.createList(ctx.orgId, p.spaceId, dto.name);
    setAuditEntity("list", list.id);
    return { id: list.id, name: list.name, project_id: p.id };
  }

  async createStatus(ctx: IntegrationContext, projectId: string, dto: z.infer<typeof createStatusSchema>) {
    const p = await this.read.assertProject(ctx, projectId);
    const created = await this.workspace.createStatus(ctx.orgId, p.spaceId, { name: dto.name, category: dto.category, ...(dto.color ? { color: dto.color } : {}) });
    let ordered = await this.workspace.statusesForSpace(ctx.orgId, p.spaceId);
    if (dto.position !== undefined) {
      const others = ordered.filter((s) => s.id !== created.id).map((s) => s.id);
      const at = Math.min(dto.position, others.length);
      ordered = await this.workspace.reorderStatuses(ctx.orgId, p.spaceId, [...others.slice(0, at), created.id, ...others.slice(at)]);
    }
    setAuditEntity("status", created.id);
    const mine = ordered.find((s) => s.id === created.id)!;
    return { id: mine.id, name: mine.name, category: mine.category, position: mine.position, project_id: p.id };
  }

  async createTask(ctx: IntegrationContext, dto: z.infer<typeof createTaskSchema>) {
    const list = await this.store.listScope(ctx.orgId, dto.list_id);
    if (!list || (ctx.projectIds && (!list.projectId || !ctx.projectIds.includes(list.projectId)))) throw new NotFoundException("List not found");
    if (dto.parent_task_id) {
      // A trashed parent is 404 like any other write target.
      const parent = await this.api.visibleTask(ctx, dto.parent_task_id, { live: true });
      if (parent.parentTaskId) throw new BadRequestException({ code: "subtask_depth", message: "Subtasks can only go one level deep" });
      // Subtasks live in their parent's list (moves carry them along), so a cross-list or
      // cross-project parent would orphan the subtask from its parent's views and scope.
      if (parent.listId !== list.id) throw new BadRequestException({ code: "parent_list_mismatch", message: "parent_task_id must be a task in list_id" });
    }
    const assigneeIds = dto.assignee_ids ? await this.api.assertMembers(ctx.orgId, dto.assignee_ids) : undefined;
    const statusId = dto.status_id || dto.status_category ? await this.api.resolveStatus(ctx.orgId, list.spaceId, dto) : undefined;
    const created = await this.tasks.create(ctx.orgId, ctx.actorId, {
      listId: list.id,
      title: dto.title,
      ...(dto.description !== undefined ? { description: dto.description } : {}),
      ...(statusId ? { statusId } : {}),
      ...(dto.parent_task_id ? { parentTaskId: dto.parent_task_id } : {}),
      ...(assigneeIds ? { assigneeIds } : {}),
      ...(dto.estimate_minutes !== undefined ? { timeEstimateMinutes: dto.estimate_minutes } : {}),
      ...(dto.priority !== undefined ? { priority: dto.priority } : {}),
      ...(dto.start_at !== undefined ? { startDate: dto.start_at } : {}),
      ...(dto.due_at !== undefined ? { dueDate: dto.due_at } : {}),
    });
    if (!created) throw new NotFoundException("List not found");
    setAuditEntity("task", created.id);
    return this.api.getTask(ctx, created.id);
  }

  async trashTask(ctx: IntegrationContext, id: string) {
    await this.api.visibleTask(ctx, id, { live: true });
    await this.tasks.remove(ctx.orgId, ctx.actorId, id);
    setAuditEntity("task", id);
    return { id, trashed: true };
  }
}
