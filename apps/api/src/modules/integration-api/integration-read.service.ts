import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { z } from "zod";
import { ProjectsService } from "../projects/projects.service.js";
import { WorkspaceService } from "../workspace/workspace.service.js";
import { AUDIT_OUTCOMES, INTEGRATION_STORE, type AuditRow, type IntegrationContext, type IntegrationStore } from "./integration-api.types.js";

export const auditQuerySchema = z.object({
  since: z.string().datetime({ offset: true }).optional(),
  outcome: z.enum([...AUDIT_OUTCOMES, "issues"]).optional(),
  token_id: z.string().uuid().optional(),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type AuditQueryDto = z.infer<typeof auditQuerySchema>;

function encodeAuditCursor(r: { createdAtText: string; id: string }) {
  return Buffer.from(JSON.stringify({ c: r.createdAtText, i: r.id })).toString("base64url");
}
function decodeAuditCursor(cursor: string) {
  try {
    const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { c?: unknown; i?: unknown };
    if (typeof v.c === "string" && !Number.isNaN(Date.parse(v.c)) && z.string().uuid().safeParse(v.i).success) return { createdAt: v.c, id: v.i as string };
  } catch {
    /* fall through */
  }
  throw new BadRequestException("Invalid cursor");
}

export function shapeAudit(r: AuditRow & { id: string; createdAt: Date }) {
  return {
    id: r.id,
    request_id: r.requestId,
    created_at: r.createdAt.toISOString(),
    organization_id: r.organizationId,
    token_id: r.tokenId,
    transport: r.transport,
    method: r.method,
    route: r.route,
    tool: r.tool,
    status: r.status,
    outcome: r.outcome,
    error_code: r.errorCode,
    error_message: r.errorMessage,
    entity_type: r.entityType,
    entity_id: r.entityId,
    idempotency_key: r.idempotencyKey,
    replayed: r.replayed,
    duration_ms: r.durationMs,
  };
}

/** Discovery reads for AI tools: who am I, who can I assign, which projects, what happened. */
@Injectable()
export class IntegrationReadService {
  constructor(
    private readonly workspace: WorkspaceService,
    private readonly projects: ProjectsService,
    @Inject(INTEGRATION_STORE) private readonly store: IntegrationStore,
  ) {}

  me(ctx: IntegrationContext) {
    return { organization_id: ctx.orgId, token_id: ctx.tokenId, token_name: ctx.tokenName, scopes: ctx.scopes, project_ids: ctx.projectIds };
  }

  async members(ctx: IntegrationContext) {
    // members() already drops people whose access ended (deactivated or past their end date).
    return (await this.workspace.members(ctx.orgId)).map((m) => ({ id: m.id, name: m.name, email: m.email, role: m.role }));
  }

  async listProjects(ctx: IntegrationContext) {
    const rows = (await this.projects.list(ctx.orgId)).filter((p) => p.kind !== "internal");
    return rows
      .filter((p) => !ctx.projectIds || ctx.projectIds.includes(p.id))
      .map((p) => ({ id: p.id, name: p.name, status: p.status, client_name: p.clientName, space_id: p.spaceId }));
  }

  /** 404 for a project outside the org or outside the token's projects (no existence leak). */
  async assertProject(ctx: IntegrationContext, projectId: string): Promise<{ id: string; spaceId: string }> {
    if (ctx.projectIds && !ctx.projectIds.includes(projectId)) throw new NotFoundException("Project not found");
    const p = await this.projects.get(ctx.orgId, projectId).catch(() => null);
    // ProjectsService.get does not filter trashed projects; the gateway treats them as gone.
    if (!p || p.kind === "internal" || !p.spaceId || p.archivedAt) throw new NotFoundException("Project not found");
    return { id: p.id, spaceId: p.spaceId };
  }

  async getProject(ctx: IntegrationContext, projectId: string) {
    await this.assertProject(ctx, projectId);
    const p = await this.projects.get(ctx.orgId, projectId);
    const statuses = await this.workspace.statusesForSpace(ctx.orgId, p.spaceId!);
    const lists = [...(p.space?.lists ?? [])].sort((a, b) => a.position - b.position);
    return {
      id: p.id,
      name: p.name,
      status: p.status,
      client_name: p.clientName,
      description: p.description,
      color: p.color,
      start_date: p.startDate ? new Date(p.startDate).toISOString() : null,
      end_date: p.endDate ? new Date(p.endDate).toISOString() : null,
      space_id: p.spaceId,
      lists: lists.map((l) => ({ id: l.id, name: l.name })),
      statuses: statuses.map((s) => ({ id: s.id, name: s.name, category: s.category, position: s.position })),
    };
  }

  /** Audit page: newest first. `tokenId` pins a token (its own history); admins may omit it. */
  async audit(orgId: string, q: AuditQueryDto, tokenId?: string) {
    const rows = await this.store.listAudit({
      orgId,
      tokenId,
      outcome: q.outcome,
      since: q.since ? new Date(q.since) : undefined,
      after: q.cursor ? decodeAuditCursor(q.cursor) : undefined,
      limit: q.limit + 1,
    });
    const page = rows.slice(0, q.limit);
    const hasMore = rows.length > q.limit;
    return { data: page.map(shapeAudit), has_more: hasMore, next_cursor: hasMore ? encodeAuditCursor(page[page.length - 1]!) : null };
  }
}
