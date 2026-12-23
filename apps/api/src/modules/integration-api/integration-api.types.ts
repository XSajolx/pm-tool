import { SetMetadata } from "@nestjs/common";

/** Every scope a token can carry. `projects:write` needs a token without project limits. */
export const INTEGRATION_SCOPES = [
  "members:read",
  "projects:read",
  "projects:write",
  "tasks:read",
  "tasks:write",
  "comments:write",
  "audit:read",
] as const;
export type IntegrationScope = (typeof INTEGRATION_SCOPES)[number];

export const STATUS_CATEGORIES = ["not_started", "active", "done", "closed"] as const;
export type StatusCategory = (typeof STATUS_CATEGORIES)[number];

/** What the bearer-token guard proves about a caller; handlers trust only this. */
export interface IntegrationContext {
  tokenId: string;
  orgId: string;
  /** The token's creator; writes are recorded as this user (no bot-user pattern exists yet). */
  actorId: string;
  tokenName: string;
  scopes: IntegrationScope[];
  /** null = every project in the workspace. */
  projectIds: string[] | null;
}

declare module "express" {
  interface Request {
    integration?: IntegrationContext;
  }
}

export const REQUIRED_SCOPES = "integration:scopes";
/** Scopes a route needs; the guard answers 403 when the token lacks any of them. */
export const RequireScopes = (...scopes: IntegrationScope[]) => SetMetadata(REQUIRED_SCOPES, scopes);

/** Stored token row, as the store returns it. */
export interface IntegrationTokenRow {
  id: string;
  organizationId: string;
  name: string;
  tokenHash: string;
  scopes: string[];
  projectIds: string[] | null;
  createdById: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

/** One task as the store reads it (flat, before shaping for the wire). */
export interface TaskRow {
  id: string;
  organizationId: string;
  reference: string | null;
  title: string;
  description: string | null;
  listId: string;
  spaceId: string;
  projectId: string | null;
  parentTaskId: string | null;
  statusId: string | null;
  statusName: string | null;
  statusCategory: StatusCategory | null;
  priority: "urgent" | "high" | "normal" | "low" | null;
  timeEstimateMinutes: number | null;
  dueDate: Date | null;
  completedAt: Date | null;
  archivedAt: Date | null;
  contactId: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  createdAt: Date;
  updatedAt: Date;
  /** tasks.change_xid as text: id of the transaction that last wrote the row; the paging key. */
  changeXid: string;
}

export interface ListTasksQuery {
  orgId: string;
  updatedSince: Date | null;
  /** null = no space filter (token unrestricted and no project_ids asked for). */
  spaceIds: string[] | null;
  /** Keyset cursor: rows strictly after (change_xid, id). */
  after: { xid: string; id: string } | null;
  limit: number;
}

/**
 * Everything the integration API reads or writes directly. Writes to tasks,
 * comments and links do NOT live here: they go through the existing services
 * so activity, notifications and automations behave exactly as in the app.
 * Every method takes the org id and must filter by it (the tenant boundary).
 */
export interface IntegrationStore {
  findTokenByHash(hash: string): Promise<IntegrationTokenRow | null>;
  insertToken(row: Omit<IntegrationTokenRow, "id" | "createdAt" | "lastUsedAt" | "revokedAt">): Promise<IntegrationTokenRow>;
  listTokens(orgId: string): Promise<IntegrationTokenRow[]>;
  revokeToken(orgId: string, id: string, at: Date): Promise<boolean>;
  touchToken(id: string, at: Date): Promise<void>;
  /** Project ids (of `ids`) that exist in the org and are not trashed, with their space. */
  projectsIn(orgId: string, ids: string[]): Promise<{ id: string; spaceId: string | null }[]>;
  listTasks(q: ListTasksQuery): Promise<TaskRow[]>;
  getTask(orgId: string, id: string): Promise<TaskRow | null>;
  tagsFor(orgId: string, taskIds: string[]): Promise<Map<string, string[]>>;
  /** The list's space and owning project, or null outside the org or when its project is trashed. */
  listScope(orgId: string, listId: string): Promise<{ id: string; spaceId: string; projectId: string | null } | null>;
  assigneesFor(orgId: string, taskIds: string[]): Promise<Map<string, { id: string; name: string }[]>>;
  statusesOfSpace(orgId: string, spaceId: string): Promise<{ id: string; category: StatusCategory; position: number }[]>;
  /** Is the creator still an active owner/admin here? Tokens die with their creator's admin access. */
  creatorActive(orgId: string, userId: string): Promise<boolean>;
  findIdempotent(tokenId: string, key: string): Promise<IdempotentRow | null>;
  /**
   * Claims the key with a pending row (status 0) in ONE atomic statement: inserts it, or takes
   * over an existing row that is past `ttlMs` (expired) or still pending after `leaseMs`
   * (its request crashed or timed out). Returns the claim stamp (created_at as Postgres text),
   * or null when another live row holds the key. Concurrent claims never both win.
   */
  claimIdempotent(row: { tokenId: string; key: string; requestHash: string }, opts: { ttlMs: number; leaseMs: number }): Promise<string | null>;
  /** Fill the placeholder with the 2xx status and response, only while it still holds `claim`. */
  completeIdempotent(tokenId: string, key: string, claim: string, status: number, response: unknown): Promise<void>;
  /** Free the key, only while it still holds `claim` (never a newer request's claim). */
  deleteIdempotent(tokenId: string, key: string, claim: string): Promise<void>;
  insertAudit(row: AuditRow): Promise<void>;
  /** Newest first: created_at desc, id desc. */
  listAudit(q: ListAuditQuery): Promise<(AuditRow & { id: string; createdAt: Date; createdAtText: string })[]>;
  purgeAudit(before: Date): Promise<number>;
  /** Deletes idempotency records created before `before`. */
  purgeIdempotent(before: Date): Promise<void>;
}

/** How a gateway call ended, as the audit log records it. */
export const AUDIT_OUTCOMES = ["ok", "invalid", "unauthorized", "denied", "not_found", "conflict", "rate_limited", "error"] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

/** One integration_audit_log row. Never holds bodies, tokens or field values. */
export interface AuditRow {
  id?: string;
  organizationId: string | null;
  tokenId: string | null;
  requestId: string;
  transport: "rest" | "mcp";
  method: string;
  route: string;
  tool: string | null;
  status: number;
  outcome: AuditOutcome;
  errorCode: string | null;
  errorMessage: string | null;
  entityType: string | null;
  entityId: string | null;
  idempotencyKey: string | null;
  replayed: boolean;
  durationMs: number;
  ip: string | null;
  userAgent: string | null;
  createdAt?: Date;
}

export interface ListAuditQuery {
  orgId: string;
  tokenId?: string;
  /** "issues" = every outcome except ok. */
  outcome?: AuditOutcome | "issues";
  since?: Date;
  after?: { createdAt: string; id: string };
  limit: number;
}

/** A stored idempotent response (2xx only); status 0 = the first request is still running. */
export interface IdempotentRow {
  tokenId: string;
  key: string;
  requestHash: string;
  status: number;
  response: unknown;
  createdAt?: Date;
}

export const INTEGRATION_STORE = Symbol("INTEGRATION_STORE");
