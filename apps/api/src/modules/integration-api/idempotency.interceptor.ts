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
 * How long a pending claim (status 0) holds its key. A request that crashed or hit the
 * function timeout never completes or frees its row; after this lease a retry may take
 * it over instead of getting 409 for the rest of the 24 h.
 */
export const IDEMPOTENCY_LEASE_MS = 60_000;

/** Expired, or still pending past its lease: the next claim may take the key over. */
function reclaimable(hit: IdempotentRow, now: number) {
  if (!hit.createdAt) return false;
  const age = now - hit.createdAt.getTime();
  return age > IDEMPOTENCY_TTL_MS || (hit.status === 0 && age > IDEMPOTENCY_LEASE_MS);
}

/**
 * POST + `Idempotency-Key`: the first request claims the key with a pending row;
 * a retry while it runs is 409, a retry after it succeeded replays its 2xx
 * response, and the same key with a different request (path or body) is 422.
 * A failed request frees the key; a pending claim older than IDEMPOTENCY_LEASE_MS
 * (crashed request) can be taken over. Keys are per token and honoured for 24 h.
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

    const inProgress = () => new ConflictException({ code: "idempotency_in_progress", message: "A request with this Idempotency-Key is still running; retry shortly" });
    /** `fresh`: the row was just re-read after losing a claim, so it is live whatever its age says. */
    const replayOrRefuse = (hit: IdempotentRow, fresh = false): Observable<unknown> => {
      // An app-clock-stale row the DB would not hand over (clock skew): ask the client to retry.
      if (fresh && reclaimable(hit, Date.now())) throw inProgress();
      if (hit.requestHash !== requestHash) {
        throw new UnprocessableEntityException({ code: "idempotency_key_reused", message: "Idempotency-Key was already used with a different request" });
      }
      if (hit.status === 0) throw inProgress();
      if (audit) audit.replayed = true;
      res.setHeader("Idempotent-Replayed", "true");
      res.status(hit.status);
      return of(hit.response);
    };

    // The claim is one atomic statement that also takes over an expired key or a pending one
    // past its lease, so two retries can never both run the handler.
    const run = (attempt = 0): Observable<unknown> =>
      from(this.store.claimIdempotent({ tokenId, key, requestHash }, { ttlMs: IDEMPOTENCY_TTL_MS, leaseMs: IDEMPOTENCY_LEASE_MS })).pipe(
        mergeMap((claim) => {
          if (!claim) {
            // Lost the race to a request that arrived at the same moment. If its row vanished
            // (that request failed and freed the key), try again a couple of times.
            return from(this.store.findIdempotent(tokenId, key)).pipe(
              mergeMap((hit) => (hit ? replayOrRefuse(hit, true) : attempt < 2 ? run(attempt + 1) : throwError(() => inProgress()))),
            );
          }
          return next.handle().pipe(
            mergeMap((value) =>
              from(
                this.store.completeIdempotent(tokenId, key, claim, status, value ?? null).then(
                  () => value,
                  (e: Error) => {
                    // The write succeeded; a lost replay record must not turn it into an error the client retries.
                    console.error(`idempotency save failed (request_id ${audit?.requestId ?? "-"}): ${e.message}`);
                    return value;
                  },
                ),
              ),
            ),
            catchError((e) => from(this.store.deleteIdempotent(tokenId, key, claim).catch(() => undefined)).pipe(mergeMap(() => throwError(() => e)))),
          );
        }),
      );

    return from(this.store.findIdempotent(tokenId, key)).pipe(
      mergeMap((hit) => {
        // Expired, or pending past its lease: the claim decides (atomically) who takes it over.
        if (hit && reclaimable(hit, Date.now())) return run();
        return hit ? replayOrRefuse(hit) : run();
      }),
    );
  }
}
