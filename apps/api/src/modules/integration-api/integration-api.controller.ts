import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseFilters, UseGuards, UseInterceptors } from "@nestjs/common";
import { IntegrationAuditFilter } from "./integration-audit.filter.js";
import { IntegrationAuditInterceptor } from "./integration-audit.interceptor.js";
import type { Request } from "express";
import type { z, ZodTypeAny } from "zod";
import { Public } from "../auth/auth.decorators.js";
import { IntegrationTokenGuard } from "./integration-token.guard.js";
import { RequireScopes, type IntegrationContext } from "./integration-api.types.js";
import { IntegrationApiService, commentSchema, linkSchema, listTasksQuerySchema, patchTaskSchema } from "./integration-api.service.js";

function parse<S extends ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const r = schema.safeParse(value);
  if (!r.success) {
    const f = r.error.flatten();
    throw new BadRequestException({ message: "Validation failed", errors: { ...f.fieldErrors, ...(f.formErrors.length ? { _: f.formErrors } : {}) } });
  }
  return r.data;
}

const ctxOf = (req: Request): IntegrationContext => req.integration!;

/**
 * Generic integration API, v1. Any outside tool holding an integration token can
 * call it; nothing here is specific to one client. @Public() switches off the
 * user-session guards; IntegrationTokenGuard is the only door.
 */
@Public()
@UseFilters(IntegrationAuditFilter)
@UseInterceptors(IntegrationAuditInterceptor)
@UseGuards(IntegrationTokenGuard)
@Controller("integrations/v1")
export class IntegrationApiController {
  constructor(private readonly api: IntegrationApiService) {}

  @Get("tasks")
  @RequireScopes("tasks:read")
  list(@Req() req: Request, @Query() query: Record<string, unknown>) {
    return this.api.listTasks(ctxOf(req), parse(listTasksQuerySchema, query));
  }

  @Get("tasks/:id")
  @RequireScopes("tasks:read")
  get(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.api.getTask(ctxOf(req), id);
  }

  @Patch("tasks/:id")
  @RequireScopes("tasks:write")
  patch(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.api.patchTask(ctxOf(req), id, parse(patchTaskSchema, body));
  }

  @Post("tasks/:id/comments")
  @HttpCode(201)
  @RequireScopes("comments:write")
  comment(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.api.addComment(ctxOf(req), id, parse(commentSchema, body).body);
  }

  @Post("tasks/:id/links")
  @HttpCode(201)
  @RequireScopes("tasks:write")
  link(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.api.addLink(ctxOf(req), id, parse(linkSchema, body));
  }
}
