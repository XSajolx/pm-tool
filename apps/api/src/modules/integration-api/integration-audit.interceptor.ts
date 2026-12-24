import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from "@nestjs/common";
import { HTTP_CODE_METADATA } from "@nestjs/common/constants.js";
import type { Request } from "express";
import { from, mergeMap, type Observable } from "rxjs";
import { IntegrationAuditService } from "./integration-audit.service.js";

/** The status Nest will send for a successful handler: @HttpCode, else 201 for POST, else 200. */
export function successStatus(ctx: ExecutionContext) {
  const req = ctx.switchToHttp().getRequest<Request>();
  return (Reflect.getMetadata(HTTP_CODE_METADATA, ctx.getHandler()) as number | undefined) ?? (req.method === "POST" ? 201 : 200);
}

/** Audits successful gateway calls before the response is sent (serverless may stop right after). */
@Injectable()
export class IntegrationAuditInterceptor implements NestInterceptor {
  constructor(private readonly audit: IntegrationAuditService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const res = ctx.switchToHttp().getResponse<{ statusCode?: number }>();
    // A replay may have set the stored status on the response already.
    return next.handle().pipe(mergeMap((value) => from(this.audit.record(res.statusCode && res.statusCode !== 200 ? res.statusCode : successStatus(ctx)).then(() => value))));
  }
}
