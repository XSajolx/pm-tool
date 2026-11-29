import { BadRequestException, CallHandler, ExecutionContext, Inject, Injectable, NestInterceptor, UnprocessableEntityException } from "@nestjs/common";
import type { Request, Response } from "express";
import { createHash } from "node:crypto";
import { from, mergeMap, of, type Observable } from "rxjs";
import { getIntegrationContext } from "../../common/integration-context.js";
import { INTEGRATION_STORE, type IntegrationStore } from "./integration-api.types.js";
import { IDEMPOTENCY_TTL_MS } from "./integration-audit.service.js";
import { successStatus } from "./integration-audit.interceptor.js";

/** JSON with object keys sorted at every level, so key order never changes the hash. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

/**
 * POST + `Idempotency-Key`: a retry with the same body replays the first 2xx
 * response; the same key with a different body is 422. Keys are per token and
 * honoured for 24 h. Runs inside the audit interceptor, so replays are audited
 * with replayed = true.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(@Inject(INTEGRATION_STORE) private readonly store: IntegrationStore) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const raw = req.headers["idempotency-key"];
    const key = Array.isArray(raw) ? raw[0] : raw;
    if (req.method !== "POST" || key === undefined || !req.integration) return next.handle();
    if (key.length < 1 || key.length > 255) throw new BadRequestException("Idempotency-Key must be 1-255 characters");

    const audit = getIntegrationContext();
    if (audit) audit.idempotencyKey = key;
    const tokenId = req.integration.tokenId;
    const requestHash = createHash("sha256")
      .update(`${req.method} ${audit?.route ?? req.path}\n${canonicalJson(req.body ?? null)}`)
      .digest("hex");
    const status = successStatus(ctx);

    return from(this.store.findIdempotent(tokenId, key)).pipe(
      mergeMap((hit) => {
        if (hit && hit.createdAt && Date.now() - hit.createdAt.getTime() > IDEMPOTENCY_TTL_MS) {
          return from(this.store.deleteIdempotent(tokenId, key)).pipe(mergeMap(() => this.run(next, tokenId, key, requestHash, status)));
        }
        if (hit) {
          if (hit.requestHash !== requestHash) {
            throw new UnprocessableEntityException({ code: "idempotency_key_reused", message: "Idempotency-Key was already used with a different request" });
          }
          if (audit) audit.replayed = true;
          const res = ctx.switchToHttp().getResponse<Response>();
          res.setHeader("Idempotent-Replayed", "true");
          res.status(hit.status);
          return of(hit.response);
        }
        return this.run(next, tokenId, key, requestHash, status);
      }),
    );
  }

  private run(next: CallHandler, tokenId: string, key: string, requestHash: string, status: number) {
    return next.handle().pipe(
      mergeMap((value) => from(this.store.saveIdempotent({ tokenId, key, requestHash, status, response: value ?? null }).then(() => value))),
    );
  }
}
