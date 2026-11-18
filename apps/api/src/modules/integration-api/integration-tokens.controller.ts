import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, UsePipes } from "@nestjs/common";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { Auth, Roles } from "../auth/auth.decorators.js";
import type { AuthContext } from "../auth/auth.types.js";
import { IntegrationTokensService, createTokenSchema, type CreateTokenDto } from "./integration-tokens.service.js";

/** Workspace admins mint, list and revoke integration tokens (normal session auth). */
@Controller("integration-tokens")
@Roles("owner", "admin")
export class IntegrationTokensController {
  constructor(private readonly tokens: IntegrationTokensService) {}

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

  @Delete(":id")
  revoke(@Auth() auth: AuthContext, @Param("id", ParseUUIDPipe) id: string) {
    return this.tokens.revoke(auth.orgId, id);
  }
}
