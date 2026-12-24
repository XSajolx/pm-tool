import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Query, UsePipes } from "@nestjs/common";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { Auth, Roles } from "../auth/auth.decorators.js";
import type { AuthContext } from "../auth/auth.types.js";
import { IntegrationTokensService, createTokenSchema, type CreateTokenDto } from "./integration-tokens.service.js";
import { IntegrationReadService, auditQuerySchema } from "./integration-read.service.js";
import { parseOr400 } from "./integration-validation.js";

/** Workspace admins mint, list and revoke integration tokens (normal session auth). */
@Controller("integration-tokens")
@Roles("owner", "admin")
export class IntegrationTokensController {
  constructor(
    private readonly tokens: IntegrationTokensService,
    private readonly read: IntegrationReadService,
  ) {}

  @Get()
  list(@Auth() auth: AuthContext) {
    return this.tokens.list(auth.orgId);
  }

  /** The response carries `token` in plaintext; it is never shown again. */
  @Post()
  @UsePipes(new ZodValidationPipe(createTokenSchema))
  create(@Auth() auth: AuthContext, @Body() dto: CreateTokenDto) {
    return this.tokens.create(auth.orgId, auth.userId, dto);
  }

  /** Every gateway call in the workspace; `outcome=issues` for failures only, `token_id` to narrow. */
  @Get("audit")
  workspaceAudit(@Auth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    // ZodValidationPipe only checks bodies, so the query is parsed here (400, not a ZodError 500).
    const q = parseOr400(auditQuerySchema, query);
    return this.read.audit(auth.orgId, q, q.token_id);
  }

  @Get(":id/audit")
  tokenAudit(@Auth() auth: AuthContext, @Param("id", ParseUUIDPipe) id: string, @Query() query: Record<string, unknown>) {
    return this.read.audit(auth.orgId, parseOr400(auditQuerySchema, query), id);
  }

  @Delete(":id")
  revoke(@Auth() auth: AuthContext, @Param("id", ParseUUIDPipe) id: string) {
    return this.tokens.revoke(auth.orgId, id);
  }
}
