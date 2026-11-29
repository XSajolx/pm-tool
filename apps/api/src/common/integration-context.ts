import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Per-request context for integration-gateway calls (REST and MCP). Lives in
 * common/ because core services (ActivityService) read it to stamp activity
 * with the token and request id; the gateway module only writes it.
 */
export interface IntegrationRequestContext {
  requestId: string;
  startedAt: number;
  transport: "rest" | "mcp";
  method?: string;
  /** Route template without the /api/integrations prefix, e.g. "GET /tasks/:id". */
  route?: string;
  tool?: string;
  tokenId?: string;
  orgId?: string;
  entity?: { type: string; id: string };
  idempotencyKey?: string;
  replayed?: boolean;
  ip?: string | null;
  userAgent?: string | null;
}

const storage = new AsyncLocalStorage<IntegrationRequestContext>();

export function runWithIntegrationContext<T>(ctx: IntegrationRequestContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

export function getIntegrationContext(): IntegrationRequestContext | undefined {
  return storage.getStore();
}

/** Called after a gateway write so the audit row names what was touched. */
export function setAuditEntity(type: string, id: string) {
  const ctx = storage.getStore();
  if (ctx) ctx.entity = { type, id };
}
