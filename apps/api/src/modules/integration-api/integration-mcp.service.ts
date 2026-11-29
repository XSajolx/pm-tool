import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Request, Response } from "express";
import type { IncomingMessage } from "node:http";
import { zodToJsonSchema } from "zod-to-json-schema";
import { getIntegrationContext } from "../../common/integration-context.js";
import type { IntegrationContext } from "./integration-api.types.js";
import { IntegrationApiService } from "./integration-api.service.js";
import { IntegrationAuditService, toGatewayError } from "./integration-audit.service.js";
import { IntegrationReadService } from "./integration-read.service.js";
import { IntegrationWriteService } from "./integration-write.service.js";
import { MCP_TOOLS, type McpDeps } from "./integration-mcp.tools.js";

export interface McpTextResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

/**
 * MCP over stateless Streamable HTTP. Each tools/call is scope-checked like its
 * REST twin, validated with the same zod schema, and writes its own audit row
 * (transport mcp, tool = name). initialize / tools/list are not audited.
 */
@Injectable()
export class IntegrationMcpService {
  private readonly deps: McpDeps;
  private readonly tools;

  constructor(api: IntegrationApiService, read: IntegrationReadService, write: IntegrationWriteService, private readonly audit: IntegrationAuditService) {
    this.deps = { api, read, write };
    this.tools = MCP_TOOLS.map((t) => {
      const { $schema: _s, ...inputSchema } = zodToJsonSchema(t.input, { target: "jsonSchema7", $refStrategy: "none", effectStrategy: "input" }) as Record<string, unknown>;
      return { def: t, listing: { name: t.name, description: t.description, inputSchema: inputSchema as { type: "object"; [k: string]: unknown } } };
    });
  }

  listTools() {
    return this.tools.map((t) => t.listing);
  }

  async callTool(ctx: IntegrationContext, name: string, args: unknown): Promise<McpTextResult> {
    const audit = getIntegrationContext();
    if (audit) Object.assign(audit, { tool: name.slice(0, 64), entity: undefined });
    try {
      const tool = this.tools.find((t) => t.def.name === name)?.def;
      if (!tool) throw new NotFoundException({ code: "unknown_tool", message: `No tool named ${name}` });
      if (tool.scope && !ctx.scopes.includes(tool.scope)) throw new ForbiddenException({ code: "missing_scope", message: `Token lacks scope: ${tool.scope}` });
      const parsed = tool.input.safeParse(args ?? {});
      if (!parsed.success) {
        const f = parsed.error.flatten();
        throw new BadRequestException({ message: "Validation failed", errors: { ...f.fieldErrors, ...(f.formErrors.length ? { _: f.formErrors } : {}) } });
      }
      const result = await tool.run(this.deps, ctx, parsed.data);
      await this.audit.record(200);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (e) {
      const err = toGatewayError(e);
      if (err.status >= 500) console.error("integration mcp tool error", e);
      await this.audit.record(err.status, err);
      const fields = err.errors ? ` [${Object.keys(err.errors).join(", ")}]` : "";
      return { isError: true, content: [{ type: "text", text: `${err.status} ${err.code}: ${err.message}${fields} (request_id ${audit?.requestId ?? "-"})` }] };
    }
  }

  /** One server + transport per HTTP request (stateless; fits serverless). */
  async serve(ctx: IntegrationContext, req: Request, res: Response) {
    // MCP 2025-06-18 dropped JSON-RPC batching; one HTTP call is one audited, rate-limited call.
    if (Array.isArray(req.body)) throw new BadRequestException({ code: "batch_not_supported", message: "JSON-RPC batches are not supported; send one request per call" });
    const server = new Server({ name: "orbit", version: "1.0.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: this.listTools() }));
    server.setRequestHandler(CallToolRequestSchema, async (r) => this.callTool(ctx, r.params.name, r.params.arguments ?? {}));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    // The app types req.auth as its session context; the SDK reads an optional req.auth of its own shape.
    await transport.handleRequest(req as unknown as IncomingMessage, res, req.body);
  }
}
