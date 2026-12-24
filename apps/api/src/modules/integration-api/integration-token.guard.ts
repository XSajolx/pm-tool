import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { getIntegrationContext } from "../../common/integration-context.js";
import { routeTemplate } from "./integration-request-context.js";
import type { Request, Response } from "express";
import { IntegrationTokensService } from "./integration-tokens.service.js";
import { REQUIRED_SCOPES, type IntegrationScope } from "./integration-api.types.js";
import { FixedWindowRateLimiter, INTEGRATION_RATE_LIMITER } from "./rate-limiter.js";

export const DEAD_TOKEN_AUDIT_PER_MINUTE = 5;

/**
 * Guards /api/integrations/v1. The controller is @Public() so the user-session
 * guards (Supabase JWT, x-org-id, MFA, roles) step aside; this guard is then the
 * only way in. Order: token (401) -> rate limit (429) -> scopes (403).
 * Project limits are enforced per task in IntegrationApiService (404).
 */
@Injectable()
export class IntegrationTokenGuard implements CanActivate {
  /** Audit budget for revoked/orphaned tokens, per token per minute (per instance, like the rate limiter). */
  readonly deadTokenAudit = new FixedWindowRateLimiter(DEAD_TOKEN_AUDIT_PER_MINUTE, 60_000);

  constructor(
    private readonly tokens: IntegrationTokensService,
    private readonly reflector: Reflector,
    @Inject(INTEGRATION_RATE_LIMITER) private readonly limiter: FixedWindowRateLimiter,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const audit = getIntegrationContext();
    if (audit) {
      const path = (req.route as { path?: string } | undefined)?.path ?? req.path ?? "";
      audit.route = audit.transport === "mcp" ? `${req.method} /mcp` : `${req.method} ${routeTemplate(path)}`;
    }
    const bearer = /^bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? "")?.[1];
    if (!bearer) throw new UnauthorizedException("Missing bearer token");
    const { row, context: integration } = await this.tokens.inspect(bearer);
    // A revoked or orphaned token is audited against its workspace, but only a few times a
    // minute: past that budget the row is dropped (no org on the context = not stored), so a
    // client hammering a dead token can't flood the audit log. The 401 itself stays the same.
    const audited = !!row && (!!integration || this.deadTokenAudit.hit(row.id).allowed);
    if (audit && row && audited) Object.assign(audit, { tokenId: row.id, orgId: row.organizationId });
    // Same answer for unknown, revoked and orphaned tokens.
    if (!integration) throw new UnauthorizedException("Invalid or revoked token");

    const rate = this.limiter.hit(integration.tokenId);
    if (!rate.allowed) {
      ctx.switchToHttp().getResponse<Response>().setHeader("Retry-After", String(rate.retryAfterSeconds));
      throw new HttpException({ code: "rate_limited", message: "Too many requests" }, HttpStatus.TOO_MANY_REQUESTS);
    }

    const required = this.reflector.getAllAndOverride<IntegrationScope[]>(REQUIRED_SCOPES, [ctx.getHandler(), ctx.getClass()]) ?? [];
    const missing = required.filter((s) => !integration.scopes.includes(s));
    if (missing.length) throw new ForbiddenException({ code: "missing_scope", message: `Token lacks scope: ${missing.join(", ")}` });

    req.integration = integration;
    return true;
  }
}
