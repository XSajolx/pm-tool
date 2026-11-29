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

/**
 * Guards /api/integrations/v1. The controller is @Public() so the user-session
 * guards (Supabase JWT, x-org-id, MFA, roles) step aside; this guard is then the
 * only way in. Order: token (401) -> rate limit (429) -> scopes (403).
 * Project limits are enforced per task in IntegrationApiService (404).
 */
@Injectable()
export class IntegrationTokenGuard implements CanActivate {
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
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) throw new UnauthorizedException("Missing bearer token");
    const { row, context: integration } = await this.tokens.inspect(header.slice("Bearer ".length).trim());
    if (audit && row) Object.assign(audit, { tokenId: row.id, orgId: row.organizationId });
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
