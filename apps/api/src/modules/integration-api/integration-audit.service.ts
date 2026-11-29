import { HttpException, Inject, Injectable, OnModuleInit } from "@nestjs/common";
import { getIntegrationContext } from "../../common/integration-context.js";
import { registerJob } from "../../common/jobs.js";
import { INTEGRATION_STORE, type AuditOutcome, type IntegrationStore } from "./integration-api.types.js";

/** Audit rows older than this are purged by the daily job. */
export const AUDIT_RETENTION_DAYS = 90;
/** Idempotency records are honoured (and kept) this long. */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export function outcomeFor(status: number): AuditOutcome {
  if (status < 400) return "ok";
  if (status === 400) return "invalid";
  if (status === 401) return "unauthorized";
  if (status === 403) return "denied";
  if (status === 404) return "not_found";
  if (status === 409 || status === 422) return "conflict";
  if (status === 429) return "rate_limited";
  return "error";
}

const DEFAULT_CODES: Record<number, string> = {
  400: "validation_failed",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  409: "conflict",
  422: "unprocessable",
  429: "rate_limited",
};

export interface GatewayError {
  status: number;
  code: string;
  message: string;
  /** Field names only (validation), never values. */
  errors?: Record<string, string[]>;
}

/** Turns anything thrown in the gateway into the wire error; never leaks internals on 5xx. */
export function toGatewayError(exception: unknown): GatewayError {
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const raw = exception.getResponse();
    const body = (typeof raw === "string" ? { message: raw } : raw) as { code?: unknown; message?: unknown; errors?: unknown };
    const errors = body.errors && typeof body.errors === "object" ? (body.errors as Record<string, string[]>) : undefined;
    const message = Array.isArray(body.message) ? body.message.join("; ") : typeof body.message === "string" ? body.message : exception.message;
    if (status >= 500) return { status, code: "internal_error", message: "Internal error" };
    const code = typeof body.code === "string" ? body.code : (DEFAULT_CODES[status] ?? "error");
    return { status, code, message, ...(errors ? { errors } : {}) };
  }
  return { status: 500, code: "internal_error", message: "Internal error" };
}

@Injectable()
export class IntegrationAuditService implements OnModuleInit {
  constructor(@Inject(INTEGRATION_STORE) private readonly store: IntegrationStore) {}

  onModuleInit() {
    registerJob("integration-audit-purge", () => this.purge());
  }

  /**
   * Writes the audit row for the current gateway call. Never throws: a failed
   * audit write is logged with the request id and the caller's response stands.
   * Calls with an unknown token are not stored: no workspace could read the row,
   * and anyone could flood the table with them.
   */
  async record(status: number, err?: Pick<GatewayError, "code" | "message" | "errors">) {
    const ctx = getIntegrationContext();
    if (!ctx?.orgId) return;
    try {
      const fields = err?.errors ? Object.keys(err.errors).filter((k) => k !== "_") : [];
      const message = err ? (fields.length ? `${err.message}: ${fields.join(", ")}` : err.message).slice(0, 500) : null;
      await this.store.insertAudit({
        organizationId: ctx.orgId ?? null,
        tokenId: ctx.tokenId ?? null,
        requestId: ctx.requestId,
        transport: ctx.transport,
        method: ctx.method ?? "POST",
        route: (ctx.route ?? "unknown").slice(0, 128),
        tool: ctx.tool ?? null,
        status,
        outcome: outcomeFor(status),
        errorCode: err?.code ?? null,
        errorMessage: message,
        entityType: ctx.entity?.type ?? null,
        entityId: ctx.entity?.id ?? null,
        idempotencyKey: ctx.idempotencyKey ?? null,
        replayed: ctx.replayed ?? false,
        durationMs: Math.max(0, Date.now() - ctx.startedAt),
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
      });
    } catch (e) {
      console.error(`integration audit write failed (request_id ${ctx.requestId}): ${(e as Error).message}`);
    }
  }

  /** Daily: drop audit rows past retention and idempotency records past their window. */
  async purge(now = new Date()) {
    await this.store.purgeIdempotent(new Date(now.getTime() - IDEMPOTENCY_TTL_MS));
    return this.store.purgeAudit(new Date(now.getTime() - AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1000));
  }
}
