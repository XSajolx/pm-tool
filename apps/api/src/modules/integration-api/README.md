# Integration gateway

Workspace tokens (`orbit_it_…`) that let AI tools and scripts use Orbit:
REST under `/api/integrations/v1`, MCP at `/api/integrations/mcp`, every call audited.

- API reference: [`docs/integration-gateway/api.md`](../../../../../docs/integration-gateway/api.md)
- Data model: [`docs/integration-gateway/data-model.md`](../../../../../docs/integration-gateway/data-model.md)
- Plan and decisions: [`docs/superpowers/plans/2026-11-29-ai-gateway.md`](../../../../../docs/superpowers/plans/2026-11-29-ai-gateway.md)

## Files

| File | Job |
|---|---|
| `integration-token.guard.ts` | Bearer token → context; rate limit; scopes. The only door. |
| `integration-request-context.ts` | Middleware: per-request audit context + `x-request-id`. |
| `integration-audit.{service,filter,interceptor}.ts` | One audit row per call; the filter also shapes every error. |
| `idempotency.interceptor.ts` | `Idempotency-Key` replay for POST. |
| `integration-{api,read,write}.service.ts` | Tasks/comments/links · discovery + audit reads · creates and trash. |
| `integration-mcp.{tools,service,controller}.ts` | The 15 MCP tools over stateless Streamable HTTP. |
| `integration-tokens.{service,controller}.ts` | Admin session routes: mint, list, revoke, read audit. |

Tests: `pnpm --filter @pm/api test` (in-memory fakes in `integration-api.fakes.ts`; `harness().request()` runs
middleware → guard → interceptors → handler → filter the way Nest does).
