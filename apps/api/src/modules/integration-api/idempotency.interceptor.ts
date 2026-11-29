import { BadRequestException, CallHandler, ConflictException, ExecutionContext, Inject, Injectable, NestInterceptor, UnprocessableEntityException } from "@nestjs/common";
import type { Request, Response } from "express";
import { createHash } from "node:crypto";
import { catchError, from, mergeMap, of, throwError, type Observable } from "rxjs";
import { getIntegrationContext } from "../../common/integration-context.js";
import { INTEGRATION_STORE, type IdempotentRow, type IntegrationStore } from "./integration-api.types.js";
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
 * POST + `Idempotency-Key`: the first request claims the key with a pending row;
 * a retry while it runs is 409, a retry after it succeeded replays its 2xx
 * response, and the same key with a different request (path or body) is 422.
 * A failed request frees the key. Keys are per token and honoured for 24 h.
 * Runs inside the audit interceptor, so replays are audited with replayed = true.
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
    // The concrete path, so one key reused on another task is a conflict, not a replay.
    const path = (req.originalUrl ?? req.url ?? req.path).split("?")[0];
    const requestHash = createHash("sha256").update(`${req.method} ${path}\n${canonicalJson(req.body ?? null)}`).digest("hex");
    const status = successStatus(ctx);
    const res = ctx.switchToHttp().getResponse<Response>();

    const replayOrRefuse = (hit: IdempotentRow): Observable<unknown> => {
      if (hit.requestHash !== requestHash) {
        throw new UnprocessableEntityException({ code: "idempotency_key_reused", message: "Idempotency-Key was already used with a different request" });
      }
      if (hit.status === 0) throw new ConflictException({ code: "idempotency_in_progress", message: "A request with this Idempotency-Key is still running; retry shortly" });
      if (audit) audit.replayed = true;
      res.setHeader("Idempotent-Replayed", "true");
      res.status(hit.status);
      return of(hit.response);
    };

    const run = (): Observable<unknown> =>
      from(this.store.claimIdempotent({ tokenId, key, requestHash })).pipe(
        mergeMap((claimed) => {
          if (!claimed) {
            // Lost the race to a request that arrived at the same moment.
            return from(this.store.findIdempotent(tokenId, key)).pipe(mergeMap((hit) => (hit ? replayOrRefuse(hit) : run())));
          }
          return next.handle().pipe(
            mergeMap((value) =>
              from(
                this.store.completeIdempotent(tokenId, key, status, value ?? null).then(
                  () => value,
                  (e: Error) => {
                    // The write succeeded; a lost replay record must not turn it into an error the client retries.
                    console.error(`idempotency save failed (request_id ${audit?.requestId ?? "-"}): ${e.message}`);
                    return value;
                  },
                ),
              ),
            ),
            catchError((e) => from(this.store.deleteIdempotent(tokenId, key).catch(() => undefined)).pipe(mergeMap(() => throwError(() => e)))),
          );
        }),
      );

    return from(this.store.findIdempotent(tokenId, key)).pipe(
      mergeMap((hit) => {
        if (hit && hit.createdAt && Date.now() - hit.createdAt.getTime() > IDEMPOTENCY_TTL_MS) {
          return from(this.store.deleteIdempotent(tokenId, key)).pipe(mergeMap(() => run()));
        }
        return hit ? replayOrRefuse(hit) : run();
      }),
    );
  }
}
