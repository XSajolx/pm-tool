import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from "@nestjs/common";
import { HTTP_CODE_METADATA } from "@nestjs/common/constants.js";
import type { Request } from "express";
import { from, mergeMap, type Observable } from "rxjs";
import { IntegrationAuditService } from "./integration-audit.service.js";

/** Audits successful gateway calls before the response is sent (serverless may stop right after). */
@Injectable()
export class IntegrationAuditInterceptor implements NestInterceptor {
  constructor(private readonly audit: IntegrationAuditService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const status =
      (Reflect.getMetadata(HTTP_CODE_METADATA, ctx.getHandler()) as number | undefined) ?? (req.method === "POST" ? 201 : 200);
    return next.handle().pipe(mergeMap((value) => from(this.audit.record(status).then(() => value))));
  }
}
