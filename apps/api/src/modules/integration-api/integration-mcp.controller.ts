import { Controller, Delete, Get, HttpCode, Post, Req, Res, UseFilters, UseGuards } from "@nestjs/common";
import type { Request, Response } from "express";
import { Public } from "../auth/auth.decorators.js";
import { IntegrationAuditFilter } from "./integration-audit.filter.js";
import { IntegrationTokenGuard } from "./integration-token.guard.js";
import { IntegrationMcpService } from "./integration-mcp.service.js";

/**
 * POST /api/integrations/mcp — the MCP door, same bearer token as REST v1.
 * HTTP-level failures (401/429) go through the audit filter; each tool call
 * audits itself inside IntegrationMcpService.
 */
@Public()
@UseFilters(IntegrationAuditFilter)
@UseGuards(IntegrationTokenGuard)
@Controller("integrations")
export class IntegrationMcpController {
  constructor(private readonly mcp: IntegrationMcpService) {}

  @Post("mcp")
  async handle(@Req() req: Request, @Res() res: Response) {
    await this.mcp.serve(req.integration!, req, res);
  }

  /** Stateless server: no SSE stream to open and no session to end. */
  @Get("mcp")
  @HttpCode(405)
  noStream() {
    return { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed: use POST" }, id: null };
  }

  @Delete("mcp")
  @HttpCode(405)
  noSession() {
    return { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed: stateless server" }, id: null };
  }
}
