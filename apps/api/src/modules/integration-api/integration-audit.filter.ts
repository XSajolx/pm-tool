import { ArgumentsHost, Catch, ExceptionFilter, Injectable } from "@nestjs/common";
import type { Response } from "express";
import { getIntegrationContext } from "../../common/integration-context.js";
import { IntegrationAuditService, toGatewayError } from "./integration-audit.service.js";

/**
 * Catches every failure on gateway controllers — including guard rejections
 * (401/403/429), which interceptors never see — audits it, and answers with
 * { statusCode, code, message, request_id, errors? }.
 */
@Injectable()
@Catch()
export class IntegrationAuditFilter implements ExceptionFilter {
  constructor(private readonly audit: IntegrationAuditService) {}

  async catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const err = toGatewayError(exception);
    if (err.status >= 500) console.error("integration gateway error", exception);
    await this.audit.record(err.status, err);
    // A streamed response (MCP) may have started already; the client sees the broken stream.
    if (res.headersSent) return;
    const requestId = getIntegrationContext()?.requestId ?? null;
    res.status(err.status).json({
      statusCode: err.status,
      code: err.code,
      message: err.message,
      request_id: requestId,
      ...(err.errors ? { errors: err.errors } : {}),
    });
  }
}
