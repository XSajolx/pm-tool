import { SetMetadata } from "@nestjs/common";

/** Every scope a token can carry. Kept tiny on purpose for the trial. */
export const INTEGRATION_SCOPES = ["tasks:read", "tasks:write", "comments:write"] as const;
export type IntegrationScope = (typeof INTEGRATION_SCOPES)[number];

export const STATUS_CATEGORIES = ["not_started", "active", "done", "closed"] as const;
export type StatusCategory = (typeof STATUS_CATEGORIES)[number];

/** What the bearer-token guard proves about a caller; handlers trust only this. */
export interface IntegrationContext {
  tokenId: string;
  orgId: string;
  /** The token's creator; writes are recorded as this user (no bot-user pattern exists yet). */
  actorId: string;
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
  dueDate: Date | null;
  completedAt: Date | null;
  archivedAt: Date | null;
  contactId: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  createdAt: Date;
  updatedAt: Date;
  /** updated_at as Postgres text (microsecond precision), used for the paging cursor. */
  updatedAtText: string;
}

export interface ListTasksQuery {
  orgId: string;
  updatedSince: Date | null;
  /** null = no space filter (token unrestricted and no project_ids asked for). */
  spaceIds: string[] | null;
  after: { updatedAt: string; id: string } | null;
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
  /** Project ids (of `ids`) that exist in the org, with their space. */
  projectsIn(orgId: string, ids: string[]): Promise<{ id: string; spaceId: string | null }[]>;
  listTasks(q: ListTasksQuery): Promise<TaskRow[]>;
  getTask(orgId: string, id: string): Promise<TaskRow | null>;
  tagsFor(orgId: string, taskIds: string[]): Promise<Map<string, string[]>>;
  statusesOfSpace(orgId: string, spaceId: string): Promise<{ id: string; category: StatusCategory; position: number }[]>;
  /** Is the creator still an active owner/admin here? Tokens die with their creator's admin access. */
  creatorActive(orgId: string, userId: string): Promise<boolean>;
}

export const INTEGRATION_STORE = Symbol("INTEGRATION_STORE");
