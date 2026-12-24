/**
 * In-memory fakes for the integration API specs (no database, no network).
 * The fake store mirrors the Drizzle store's contract, including the org filter
 * on every read; integration-store.drizzle.spec.ts checks the real SQL keeps it.
 */
import type { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { IntegrationApiController } from "./integration-api.controller.js";
import { IntegrationApiService } from "./integration-api.service.js";
import { IntegrationTokenGuard } from "./integration-token.guard.js";
import { IntegrationTokensService } from "./integration-tokens.service.js";
import { IntegrationReadService } from "./integration-read.service.js";
import { IntegrationWriteService } from "./integration-write.service.js";
import { IntegrationMcpService } from "./integration-mcp.service.js";
import type { AuditRow, IdempotentRow, IntegrationStore, IntegrationTokenRow, ListAuditQuery, ListTasksQuery, StatusCategory, TaskRow } from "./integration-api.types.js";
import { FixedWindowRateLimiter } from "./rate-limiter.js";
import { HTTP_CODE_METADATA } from "@nestjs/common/constants.js";
import { from, lastValueFrom } from "rxjs";
import { IntegrationAuditService } from "./integration-audit.service.js";
import { IntegrationAuditFilter } from "./integration-audit.filter.js";
import { IntegrationAuditInterceptor } from "./integration-audit.interceptor.js";
import { IdempotencyInterceptor } from "./idempotency.interceptor.js";
import { IntegrationContextMiddleware } from "./integration-request-context.js";

export const ORG_A = "aaaaaaaa-0000-4000-8000-000000000001";
export const ORG_B = "bbbbbbbb-0000-4000-8000-000000000002";
export const ADMIN_A = "aaaaaaaa-1111-4000-8000-000000000001";
export const ADMIN_B = "bbbbbbbb-1111-4000-8000-000000000002";
export const PROJ_A1 = "aaaaaaaa-2222-4000-8000-000000000001";
export const PROJ_A2 = "aaaaaaaa-2222-4000-8000-000000000002";
export const PROJ_B1 = "bbbbbbbb-2222-4000-8000-000000000001";
export const SPACE_A1 = "aaaaaaaa-3333-4000-8000-000000000001";
export const SPACE_A2 = "aaaaaaaa-3333-4000-8000-000000000002";
export const SPACE_B1 = "bbbbbbbb-3333-4000-8000-000000000001";

export const MEMBER_A = "aaaaaaaa-1111-4000-8000-000000000002";
export const GONE_A = "aaaaaaaa-1111-4000-8000-000000000003";
export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export interface FakeStatus { id: string; orgId: string; spaceId: string; name: string; category: StatusCategory; position: number }

export class FakeStore implements IntegrationStore {
  tokens: IntegrationTokenRow[] = [];
  tasks: TaskRow[] = [];
  statuses: FakeStatus[] = [];
  projects: { id: string; orgId: string; spaceId: string | null; archivedAt?: Date | null }[] = [
    { id: PROJ_A1, orgId: ORG_A, spaceId: SPACE_A1 },
    { id: PROJ_A2, orgId: ORG_A, spaceId: SPACE_A2 },
    { id: PROJ_B1, orgId: ORG_B, spaceId: SPACE_B1 },
  ];
  /** Mirrors the Drizzle store's projectLive filter: a trashed project hides its lists and tasks. */
  private projectLive(orgId: string, spaceId: string) {
    return !this.projects.some((p) => p.orgId === orgId && p.spaceId === spaceId && p.archivedAt);
  }
  tags = new Map<string, string[]>();
  activeCreators = new Set([`${ORG_A}:${ADMIN_A}`, `${ORG_B}:${ADMIN_B}`]);
  touches: { id: string; at: Date }[] = [];
  private seq = 1000;

  async findTokenByHash(hash: string) {
    return this.tokens.find((t) => t.tokenHash === hash) ?? null;
  }
  async insertToken(row: Omit<IntegrationTokenRow, "id" | "createdAt" | "lastUsedAt" | "revokedAt">) {
    const t: IntegrationTokenRow = { ...row, id: uuid(this.seq++), createdAt: new Date(), lastUsedAt: null, revokedAt: null };
    this.tokens.push(t);
    return t;
  }
  async listTokens(orgId: string) {
    return this.tokens.filter((t) => t.organizationId === orgId);
  }
  async revokeToken(orgId: string, id: string, at: Date) {
    const t = this.tokens.find((x) => x.id === id && x.organizationId === orgId && !x.revokedAt);
    if (!t) return false;
    t.revokedAt = at;
    return true;
  }
  async touchToken(id: string, at: Date) {
    this.touches.push({ id, at });
    const t = this.tokens.find((x) => x.id === id);
    if (t) t.lastUsedAt = at;
  }
  async projectsIn(orgId: string, ids: string[]) {
    return this.projects.filter((p) => p.orgId === orgId && ids.includes(p.id) && !p.archivedAt).map((p) => ({ id: p.id, spaceId: p.spaceId }));
  }
  /** Stand-in for pg_snapshot_xmin: rows with change_xid >= this are from transactions still running. */
  xminHorizon: number | null = null;
  async listTasks(q: ListTasksQuery) {
    const cmp = (a: TaskRow, b: { changeXid: string; id: string }) => Number(a.changeXid) - Number(b.changeXid) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    return this.tasks
      .filter((t) => t.organizationId === q.orgId && this.projectLive(t.organizationId, t.spaceId))
      .filter((t) => this.xminHorizon === null || Number(t.changeXid) < this.xminHorizon)
      .filter((t) => !q.updatedSince || t.updatedAt >= q.updatedSince)
      .filter((t) => !q.spaceIds || q.spaceIds.includes(t.spaceId))
      .filter((t) => !q.after || cmp(t, { changeXid: q.after.xid, id: q.after.id }) > 0)
      .sort((a, b) => cmp(a, b))
      .slice(0, q.limit);
  }
  /** Like the tasks_stamp_change_xid trigger: the next transaction id for a write. */
  nextXid() {
    return String(++fakeXid);
  }
  async getTask(orgId: string, id: string) {
    return this.tasks.find((t) => t.organizationId === orgId && t.id === id && this.projectLive(orgId, t.spaceId)) ?? null;
  }
  lists = [
    { id: uuid(400), orgId: ORG_A, spaceId: SPACE_A1, name: "Tasks", position: 0 },
    { id: uuid(401), orgId: ORG_A, spaceId: SPACE_A2, name: "Tasks", position: 0 },
    { id: uuid(402), orgId: ORG_B, spaceId: SPACE_B1, name: "Tasks", position: 0 },
  ];
  assignees = new Map<string, { id: string; name: string }[]>();
  async listScope(orgId: string, listId: string) {
    const l = this.lists.find((x) => x.id === listId && x.orgId === orgId);
    if (!l || !this.projectLive(orgId, l.spaceId)) return null;
    return { id: l.id, spaceId: l.spaceId, projectId: this.projects.find((p) => p.spaceId === l.spaceId && p.orgId === orgId)?.id ?? null };
  }
  async assigneesFor(_orgId: string, taskIds: string[]) {
    return new Map(taskIds.filter((id) => this.assignees.has(id)).map((id) => [id, this.assignees.get(id)!]));
  }
  async tagsFor(_orgId: string, taskIds: string[]) {
    return new Map(taskIds.filter((id) => this.tags.has(id)).map((id) => [id, this.tags.get(id)!]));
  }
  async statusesOfSpace(orgId: string, spaceId: string) {
    return this.statuses.filter((s) => s.orgId === orgId && s.spaceId === spaceId);
  }
  async creatorActive(orgId: string, userId: string) {
    return this.activeCreators.has(`${orgId}:${userId}`);
  }

  idempotent: IdempotentRow[] = [];
  audit: (AuditRow & { id: string; createdAt: Date })[] = [];
  /** Set to make insertAudit throw (audit failures must not fail the request). */
  failAudit = false;

  async findIdempotent(tokenId: string, key: string) {
    return this.idempotent.find((r) => r.tokenId === tokenId && r.key === key) ?? null;
  }
  /** Set to make completeIdempotent throw (a failed save must not fail the call). */
  failIdempotentSave = false;
  /** Same rules as the Drizzle upsert; JS runs it without awaits in between, so it is atomic here too. */
  async claimIdempotent(row: { tokenId: string; key: string; requestHash: string }, opts: { ttlMs: number; leaseMs: number }) {
    const now = new Date(Math.max(Date.now(), this.lastClaim + 1));
    this.lastClaim = now.getTime();
    const hit = this.idempotent.find((r) => r.tokenId === row.tokenId && r.key === row.key);
    if (hit) {
      const age = now.getTime() - hit.createdAt!.getTime();
      if (!(age > opts.ttlMs || (hit.status === 0 && age > opts.leaseMs))) return null;
      Object.assign(hit, { requestHash: row.requestHash, status: 0, response: null, createdAt: now });
    } else {
      this.idempotent.push({ ...row, status: 0, response: null, createdAt: now });
    }
    return now.toISOString();
  }
  private lastClaim = 0;
  private held(tokenId: string, key: string, claim: string) {
    return this.idempotent.find((r) => r.tokenId === tokenId && r.key === key && r.createdAt?.toISOString() === claim);
  }
  async completeIdempotent(tokenId: string, key: string, claim: string, status: number, response: unknown) {
    if (this.failIdempotentSave) throw new Error("idempotency save failed");
    const r = this.held(tokenId, key, claim);
    if (r) Object.assign(r, { status, response });
  }
  async deleteIdempotent(tokenId: string, key: string, claim: string) {
    const r = this.held(tokenId, key, claim);
    this.idempotent = this.idempotent.filter((x) => x !== r);
  }
  async insertAudit(row: AuditRow) {
    if (this.failAudit) throw new Error("audit insert failed");
    this.audit.push({ ...row, id: uuid(this.seq++), createdAt: row.createdAt ?? new Date() });
  }
  async listAudit(q: ListAuditQuery) {
    return this.audit
      .filter((r) => r.organizationId === q.orgId)
      .filter((r) => !q.tokenId || r.tokenId === q.tokenId)
      .filter((r) => (q.outcome === "issues" ? r.outcome !== "ok" : !q.outcome || r.outcome === q.outcome))
      .filter((r) => !q.since || r.createdAt >= q.since)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
      .filter((r) => !q.after || r.createdAt.toISOString() < q.after.createdAt || (r.createdAt.toISOString() === q.after.createdAt && r.id < q.after.id))
      .slice(0, q.limit)
      .map((r) => ({ ...r, createdAtText: r.createdAt.toISOString() }));
  }
  async purgeIdempotent(before: Date) {
    this.idempotent = this.idempotent.filter((r) => !r.createdAt || r.createdAt >= before);
  }
  async purgeAudit(before: Date) {
    const n = this.audit.length;
    this.audit = this.audit.filter((r) => r.createdAt >= before);
    return n - this.audit.length;
  }
}

let fakeXid = 100;

export function makeTask(over: Partial<TaskRow> & { id: string; organizationId: string; spaceId: string }): TaskRow {
  const updatedAt = over.updatedAt ?? new Date("2026-11-01T10:00:00.000Z");
  const projectByspace: Record<string, string> = { [SPACE_A1]: PROJ_A1, [SPACE_A2]: PROJ_A2, [SPACE_B1]: PROJ_B1 };
  return {
    reference: null,
    title: `Task ${over.id.slice(-4)}`,
    description: null,
    listId: uuid(9000),
    projectId: projectByspace[over.spaceId] ?? null,
    parentTaskId: null,
    statusId: null,
    statusName: null,
    statusCategory: null,
    priority: null,
    timeEstimateMinutes: null,
    dueDate: null,
    completedAt: null,
    archivedAt: null,
    contactId: null,
    contactEmail: null,
    contactPhone: null,
    createdAt: new Date("2026-10-01T00:00:00.000Z"),
    ...over,
    updatedAt,
    changeXid: over.changeXid ?? String(++fakeXid),
  };
}

/** Stand-ins for the existing services; they record what the API asked of them. */
export function fakeServices(store: FakeStore) {
  const calls = { update: [] as unknown[][], comment: [] as unknown[][], link: [] as unknown[][], createTask: [] as unknown[][], remove: [] as unknown[][], createProject: [] as unknown[][], createList: [] as unknown[][] };
  let seq = 5000;
  const tasks = {
    async update(orgId: string, userId: string, id: string, dto: { statusId?: string; dueDate?: string | null }) {
      calls.update.push([orgId, userId, id, dto]);
      const t = store.tasks.find((x) => x.id === id && x.organizationId === orgId)!;
      if (dto.statusId) {
        const s = store.statuses.find((x) => x.id === dto.statusId)!;
        Object.assign(t, { statusId: s.id, statusName: s.name, statusCategory: s.category });
      }
      if (dto.dueDate !== undefined) t.dueDate = dto.dueDate ? new Date(dto.dueDate) : null;
      t.updatedAt = new Date("2026-11-18T12:00:00.000Z");
      t.changeXid = store.nextXid();
      return t;
    },
    async create(orgId: string, userId: string, dto: { listId: string; title: string; statusId?: string; parentTaskId?: string; assigneeIds?: string[]; timeEstimateMinutes?: number | null; priority?: TaskRow["priority"] }) {
      calls.createTask.push([orgId, userId, dto]);
      const list = store.lists.find((l) => l.id === dto.listId)!;
      const s = dto.statusId ? store.statuses.find((x) => x.id === dto.statusId) : undefined;
      const t = makeTask({
        id: uuid(seq++), organizationId: orgId, spaceId: list.spaceId, listId: list.id, title: dto.title,
        parentTaskId: dto.parentTaskId ?? null, statusId: s?.id ?? null, statusName: s?.name ?? null, statusCategory: s?.category ?? null,
        priority: dto.priority ?? null, timeEstimateMinutes: dto.timeEstimateMinutes ?? null,
      });
      store.tasks.push(t);
      if (dto.assigneeIds?.length) store.assignees.set(t.id, dto.assigneeIds.map((id) => ({ id, name: members.find((m) => m.id === id)?.name ?? "?" })));
      return { id: t.id };
    },
    async remove(orgId: string, actorId: string, id: string) {
      calls.remove.push([orgId, actorId, id]);
      const t = store.tasks.find((x) => x.id === id && x.organizationId === orgId)!;
      t.archivedAt = new Date("2026-11-18T13:00:00.000Z");
      // Mirrors TasksService.remove, which bumps updatedAt so change feeds see the trash.
      t.updatedAt = t.archivedAt;
      t.changeXid = store.nextXid();
      return { id, archived: true };
    },
  };
  const comments = {
    async create(orgId: string, userId: string, taskId: string, dto: { body: string }) {
      calls.comment.push([orgId, userId, taskId, dto]);
      return { id: uuid(7001), body: dto.body, createdAt: new Date("2026-11-18T12:00:00.000Z") };
    },
  };
  const linkedFiles = {
    async addOne(orgId: string, userId: string, dto: { entityType: string; entityId: string; url: string; name?: string | null }) {
      calls.link.push([orgId, userId, dto]);
      return { id: uuid(8001), url: dto.url, name: dto.name ?? "link" };
    },
  };
  const members = [
    { orgId: ORG_A, id: ADMIN_A, name: "Admin A", email: "admin@a.test", role: "owner", accessEnded: false },
    { orgId: ORG_A, id: MEMBER_A, name: "Member A", email: "member@a.test", role: "member", accessEnded: false },
    { orgId: ORG_A, id: GONE_A, name: "Gone A", email: "gone@a.test", role: "member", accessEnded: true },
    { orgId: ORG_B, id: ADMIN_B, name: "Admin B", email: "admin@b.test", role: "owner", accessEnded: false },
  ];
  const lists = store.lists;
  const names = new Map<string, string>();
  const workspace = {
    async createList(orgId: string, spaceId: string, name: string) {
      calls.createList.push([orgId, spaceId, name]);
      const l = { id: uuid(seq++), orgId, spaceId, name, position: 9 };
      store.lists.push(l);
      return { id: l.id, name, spaceId };
    },
    async createStatus(orgId: string, spaceId: string, dto: { name: string; color?: string; category?: StatusCategory }) {
      const max = Math.max(0, ...store.statuses.filter((s) => s.spaceId === spaceId).map((s) => s.position));
      const s = { id: uuid(seq++), orgId, spaceId, name: dto.name, category: dto.category ?? "active", position: max + 1 };
      store.statuses.push(s);
      return { ...s, color: dto.color ?? "#6b7280" };
    },
    async reorderStatuses(orgId: string, spaceId: string, ids: string[]) {
      ids.forEach((id, i) => {
        const s = store.statuses.find((x) => x.id === id && x.spaceId === spaceId && x.orgId === orgId);
        if (s) s.position = i + 1;
      });
      return store.statuses.filter((s) => s.spaceId === spaceId).sort((a, b) => a.position - b.position);
    },
    async members(orgId: string, includeDeactivated = false) {
      return members.filter((m) => m.orgId === orgId && (includeDeactivated || !m.accessEnded));
    },
    async statusesForSpace(orgId: string, spaceId: string) {
      return store.statuses.filter((s) => s.orgId === orgId && s.spaceId === spaceId).sort((a, b) => a.position - b.position);
    },
  };
  const projects = {
    async create(orgId: string, userId: string, dto: { name: string; clientName?: string | null }) {
      calls.createProject.push([orgId, userId, dto]);
      const id = uuid(seq++);
      const spaceId = uuid(seq++);
      store.projects.push({ id, orgId, spaceId });
      store.lists.push({ id: uuid(seq++), orgId, spaceId, name: "Tasks", position: 0 });
      names.set(id, dto.name);
      return { id, spaceId };
    },
    async list(orgId: string) {
      return store.projects
        .filter((p) => p.orgId === orgId && !p.archivedAt)
        .map((p) => ({ id: p.id, name: names.get(p.id) ?? `Project ${p.id.slice(-1)}`, status: "active", clientName: null, spaceId: p.spaceId, kind: "client" }));
    },
    async get(orgId: string, id: string) {
      const p = store.projects.find((x) => x.id === id && x.orgId === orgId);
      if (!p) throw new Error("Project not found");
      return {
        id: p.id, name: names.get(p.id) ?? `Project ${p.id.slice(-1)}`, status: "active", clientName: null, description: null, color: null,
        startDate: null, endDate: null, spaceId: p.spaceId, kind: "client", archivedAt: p.archivedAt ?? null,
        space: { lists: lists.filter((l) => l.spaceId === p.spaceId) },
      };
    },
  };
  return { calls, tasks, comments, linkedFiles, workspace, projects, members, lists };
}

/** Wires guard + controller exactly as Nest would, minus HTTP. */
export function harness(opts: { limit?: number } = {}) {
  const store = new FakeStore();
  const svc = fakeServices(store);
  const tokens = new IntegrationTokensService(store);
  const limiter = new FixedWindowRateLimiter(opts.limit ?? 120, 60_000);
  const guard = new IntegrationTokenGuard(tokens, new Reflector(), limiter);
  const api = new IntegrationApiService(store, svc.tasks as never, svc.comments as never, svc.linkedFiles as never, svc.workspace as never);
  const read = new IntegrationReadService(svc.workspace as never, svc.projects as never, store);
  const write = new IntegrationWriteService(store, api, read, svc.projects as never, svc.workspace as never, svc.tasks as never);
  const controller = new IntegrationApiController(api, read, write);

  /** Runs the guard for `handler`, then the handler. Returns the response headers set on the way. */
  async function call<K extends "list" | "get" | "patch" | "comment" | "link">(
    handler: K,
    token: string | null,
    ...args: unknown[]
  ) {
    const headers: Record<string, string> = {};
    const req = { headers: token === null ? {} : { authorization: `Bearer ${token}` } } as unknown as Request;
    const res = { setHeader: (k: string, v: string) => void (headers[k] = v) };
    const ctx = {
      getHandler: () => IntegrationApiController.prototype[handler],
      getClass: () => IntegrationApiController,
      getType: () => "http",
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    } as unknown as ExecutionContext;
    await guard.canActivate(ctx);
    const fn = controller[handler] as (...a: unknown[]) => Promise<unknown>;
    return { body: await fn.call(controller, req, ...args), headers, integration: req.integration };
  }

  async function mint(orgId: string, userId: string, scopes: string[], projectIds: string[] | null = null) {
    const r = await tokens.create(orgId, userId, { name: "test", scopes: scopes as never, project_ids: projectIds });
    return r.token;
  }

  const audit = new IntegrationAuditService(store);
  const middleware = new IntegrationContextMiddleware();
  const auditFilter = new IntegrationAuditFilter(audit);
  const auditInterceptor = new IntegrationAuditInterceptor(audit);
  const idempotency = new IdempotencyInterceptor(store);

  /**
   * Full request path as Nest runs it for a gateway controller:
   * context middleware → guard → audit interceptor → handler, any throw → audit filter.
   * `path` is the route template under /integrations/v1, e.g. "/tasks/:id".
   */
  async function request(
    handler: string,
    token: string | null,
    o: { method: string; path: string; url?: string; args?: unknown[]; body?: unknown; headers?: Record<string, string>; target?: { instance: object; cls: Function } },
  ) {
    const target = o.target ?? { instance: controller, cls: IntegrationApiController };
    const headers: Record<string, string> = {};
    let status = 0;
    let body: unknown;
    const full = `/api/integrations/v1${o.path}`;
    const req = {
      method: o.method,
      path: o.url ?? full,
      url: o.url ?? full,
      originalUrl: o.url ?? full,
      route: { path: full },
      headers: { ...(token === null ? {} : { authorization: `Bearer ${token}` }), ...(o.headers ?? {}) },
      socket: { remoteAddress: "127.0.0.1" },
      body: o.body,
    } as unknown as Request;
    const res = {
      setHeader: (k: string, v: unknown) => void (headers[k.toLowerCase()] = String(v)),
      get statusCode() { return status || 200; },
      status(s: number) { status = s; return res; },
      json(b: unknown) { body = b; return res; },
    };
    const fn = (target.instance as Record<string, (...a: unknown[]) => Promise<unknown>>)[handler]!;
    const ctx = {
      getHandler: () => fn,
      getClass: () => target.cls,
      getType: () => "http",
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    } as unknown as ExecutionContext;
    await new Promise<void>((resolve) =>
      middleware.use(req, res as never, async () => {
        try {
          await guard.canActivate(ctx);
          const handler = { handle: () => from(Promise.resolve().then(() => fn.call(target.instance, req, ...(o.args ?? [])))) };
          const out = await lastValueFrom(auditInterceptor.intercept(ctx, { handle: () => idempotency.intercept(ctx, handler) }));
          status = (Reflect.getMetadata(HTTP_CODE_METADATA, fn) as number | undefined) ?? (o.method === "POST" ? 201 : 200);
          body = out;
        } catch (e) {
          await auditFilter.catch(e, ctx as never);
        }
        resolve();
      }),
    );
    return { status, body, headers, integration: req.integration };
  }

  const mcp = new IntegrationMcpService(api, read, write, audit);

  return { store, svc, tokens, limiter, guard, api, read, controller, call, mint, audit, request, mcp };
}
