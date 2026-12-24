import { describe, expect, it } from "vitest";
import { runWithIntegrationContext } from "../../common/integration-context.js";
import { ADMIN_A, ORG_A, SPACE_A1, harness, uuid } from "./integration-api.fakes.js";
import { IntegrationMcpController } from "./integration-mcp.controller.js";
import { MCP_TOOL_NAMES } from "./integration-mcp.tools.js";

const LIST_A1 = uuid(400);
async function ctxFor(h: ReturnType<typeof harness>, scopes: string[]) {
  const token = await h.mint(ORG_A, ADMIN_A, scopes);
  const integration = (await h.tokens.resolve(token))!;
  const audit = { requestId: uuid(9999), startedAt: Date.now(), transport: "mcp" as const, method: "POST", route: "POST /mcp", tokenId: integration.tokenId, orgId: ORG_A };
  return { token, integration, run: <T>(fn: () => Promise<T>) => runWithIntegrationContext({ ...audit }, fn) };
}

describe("MCP endpoint", () => {
  it("tools/list returns exactly the 15 tool names", () => {
    const h = harness();
    expect(h.mcp.listTools().map((t) => t.name).sort()).toEqual([...MCP_TOOL_NAMES].sort());
    expect(MCP_TOOL_NAMES).toHaveLength(15);
    for (const t of h.mcp.listTools()) expect(t.inputSchema).toMatchObject({ type: "object" });
  });

  it("create_task with a tasks:read-only token is isError missing_scope and audited denied with tool create_task", async () => {
    const h = harness();
    const { integration, run } = await ctxFor(h, ["tasks:read"]);
    const r = await run(() => h.mcp.callTool(integration, "create_task", { list_id: LIST_A1, title: "x" }));
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/^403 missing_scope: .*\(request_id /);
    expect(h.svc.calls.createTask).toHaveLength(0);
    expect(h.store.audit).toHaveLength(1);
    expect(h.store.audit[0]).toMatchObject({ transport: "mcp", tool: "create_task", outcome: "denied", errorCode: "missing_scope", status: 403 });
  });

  it("a revoked token gets HTTP 401 before JSON-RPC and is audited", async () => {
    const h = harness();
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:read"]);
    await h.tokens.revoke(ORG_A, h.store.tokens[0]!.id);
    const ctl = new IntegrationMcpController(h.mcp);
    const r = await h.request("handle", token, { method: "POST", path: "/../mcp", target: { instance: ctl, cls: IntegrationMcpController } });
    expect(r.status).toBe(401);
    expect(h.store.audit[0]).toMatchObject({ outcome: "unauthorized", tokenId: h.store.tokens[0]!.id });
  });

  it("a JSON-RPC batch is refused with 400 batch_not_supported before any tool runs", async () => {
    const h = harness();
    const token = await h.mint(ORG_A, ADMIN_A, ["tasks:write"]);
    const ctl = new IntegrationMcpController(h.mcp);
    const call = { jsonrpc: "2.0", method: "tools/call", params: { name: "create_task", arguments: { list_id: LIST_A1, title: "x" } } };
    const r = await h.request("handle", token, { method: "POST", path: "/../mcp", url: "/api/integrations/mcp", body: [{ ...call, id: 1 }, { ...call, id: 2 }], target: { instance: ctl, cls: IntegrationMcpController } });
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ code: "batch_not_supported" });
    expect(h.svc.calls.createTask).toHaveLength(0);
    expect(h.store.audit[0]).toMatchObject({ outcome: "invalid", errorCode: "batch_not_supported", route: "POST /mcp" });
  });

  it("create_task calls the same write service as POST /tasks", async () => {
    const h = harness();
    h.store.statuses.push({ id: uuid(300), orgId: ORG_A, spaceId: SPACE_A1, name: "To Do", category: "not_started", position: 1 });
    const { integration, run } = await ctxFor(h, ["tasks:write"]);
    const r = await run(() => h.mcp.callTool(integration, "create_task", { list_id: LIST_A1, title: "From MCP", status_category: "not_started" }));
    expect(r.isError).toBeFalsy();
    expect(h.svc.calls.createTask).toHaveLength(1);
    const task = JSON.parse(r.content[0]!.text) as { title: string; id: string };
    expect(task.title).toBe("From MCP");
    expect(h.store.audit[0]).toMatchObject({ tool: "create_task", outcome: "ok", entityType: "task", entityId: task.id });
  });

  it("invalid tool arguments are isError 400 and audited invalid", async () => {
    const h = harness();
    const { integration, run } = await ctxFor(h, ["tasks:write"]);
    const r = await run(() => h.mcp.callTool(integration, "create_task", { title: "" }));
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/^400 validation_failed/);
    expect(h.store.audit[0]).toMatchObject({ outcome: "invalid", tool: "create_task" });
  });

  it("an unknown tool is isError 404", async () => {
    const h = harness();
    const { integration, run } = await ctxFor(h, ["tasks:read"]);
    const r = await run(() => h.mcp.callTool(integration, "drop_database", {}));
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/^404 unknown_tool/);
  });

  it("tools/list writes no audit row", () => {
    const h = harness();
    h.mcp.listTools();
    expect(h.store.audit).toHaveLength(0);
  });
});
