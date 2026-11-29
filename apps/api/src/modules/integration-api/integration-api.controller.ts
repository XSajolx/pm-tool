import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseFilters, UseGuards, UseInterceptors } from "@nestjs/common";
import { IntegrationAuditFilter } from "./integration-audit.filter.js";
import { IntegrationAuditInterceptor } from "./integration-audit.interceptor.js";
import { IdempotencyInterceptor } from "./idempotency.interceptor.js";
import type { Request } from "express";
import type { z, ZodTypeAny } from "zod";
import { Public } from "../auth/auth.decorators.js";
import { IntegrationTokenGuard } from "./integration-token.guard.js";
import { RequireScopes, type IntegrationContext } from "./integration-api.types.js";
import { IntegrationApiService, commentSchema, linkSchema, listTasksQuerySchema, patchTaskSchema } from "./integration-api.service.js";
import { IntegrationReadService, auditQuerySchema } from "./integration-read.service.js";
import { IntegrationWriteService, createListSchema, createProjectSchema, createStatusSchema, createTaskSchema } from "./integration-write.service.js";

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
@UseInterceptors(IntegrationAuditInterceptor, IdempotencyInterceptor)
@UseGuards(IntegrationTokenGuard)
@Controller("integrations/v1")
export class IntegrationApiController {
  constructor(
    private readonly api: IntegrationApiService,
    private readonly read: IntegrationReadService,
    private readonly write: IntegrationWriteService,
  ) {}

  @Post("projects")
  @RequireScopes("projects:write")
  createProject(@Req() req: Request, @Body() body: unknown) {
    return this.write.createProject(ctxOf(req), parse(createProjectSchema, body));
  }

  @Post("projects/:id/lists")
  @RequireScopes("projects:write")
  createList(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.write.createList(ctxOf(req), id, parse(createListSchema, body));
  }

  @Post("projects/:id/statuses")
  @RequireScopes("projects:write")
  createStatus(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.write.createStatus(ctxOf(req), id, parse(createStatusSchema, body));
  }

  @Post("tasks")
  @RequireScopes("tasks:write")
  createTask(@Req() req: Request, @Body() body: unknown) {
    return this.write.createTask(ctxOf(req), parse(createTaskSchema, body));
  }

  /** Soft delete: the task goes to Trash (restorable for 30 days). */
  @Delete("tasks/:id")
  @RequireScopes("tasks:write")
  trashTask(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.write.trashTask(ctxOf(req), id);
  }

  /** Any valid token: what this token is and may do. */
  @Get("me")
  me(@Req() req: Request) {
    return this.read.me(ctxOf(req));
  }

  @Get("members")
  @RequireScopes("members:read")
  members(@Req() req: Request) {
    return this.read.members(ctxOf(req));
  }

  @Get("projects")
  @RequireScopes("projects:read")
  projects(@Req() req: Request) {
    return this.read.listProjects(ctxOf(req));
  }

  @Get("projects/:id")
  @RequireScopes("projects:read")
  project(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.read.getProject(ctxOf(req), id);
  }

  /** This token's own audit history (token_id in the query is ignored). */
  @Get("audit")
  @RequireScopes("audit:read")
  audit(@Req() req: Request, @Query() query: Record<string, unknown>) {
    const ctx = ctxOf(req);
    return this.read.audit(ctx.orgId, parse(auditQuerySchema, query), ctx.tokenId);
  }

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
