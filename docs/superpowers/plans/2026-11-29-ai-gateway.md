# AI-Tools Gateway Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an AI tool (Claude via MCP, or any HTTP client) holding one workspace token read members and projects, create projects, lists, statuses, tasks and subtasks, and update/trash tasks — with every call, successful or failed, written to an audit trail the workspace admins and the tool itself can read.

**Architecture:** Grow the `integration-api` trial module (branch `feat/integration-api-trial`, `a52529b`). REST at `/api/integrations/v1`, stateless MCP at `/api/integrations/mcp`, both behind `IntegrationTokenGuard` and both calling the same services. A request context (AsyncLocalStorage) opened by middleware carries `request_id`, token and timing; an interceptor (success) and an exception filter (every failure, including guard 401/403/429) write one `integration_audit_log` row per call, and `ActivityService.record` stamps app activity with the token and request id. Writes go through the existing `ProjectsService`, `WorkspaceService`, `TasksService`, `CommentsService`.

**Tech Stack:** NestJS 10, Drizzle (Postgres/Supabase), zod 3, vitest 2 with the module's in-memory fakes, Node `AsyncLocalStorage`, `@modelcontextprotocol/sdk` (stateless Streamable HTTP), React.

**Spec:** `docs/integration-gateway/data-model.md` and `docs/integration-gateway/api.md` (both written for this plan) + the trial `README.md`. Acceptance scenario: the 2026-11-29 ClickUp → Orbit mirror (Task 9).

## Global Constraints

- One migration, **`0093_integration_gateway.sql`**: `integration_tokens`, `integration_idempotency`, `integration_audit_log`, and two nullable columns on `activity_log`. `0092` is taken in production by `0092_chat_message_soft_delete`.
- Scopes, exactly: `members:read`, `projects:read`, `projects:write`, `tasks:read`, `tasks:write`, `comments:write`, `audit:read`. `projects:write` is refused on a project-limited token.
- Out-of-scope ids answer **404** (no existence leak). Orbit allows **one** level of subtasks → 400 `subtask_depth`.
- Audit rows never contain request/response bodies, the token, the `Authorization` header, or field values. Retention 90 days.
- An audit write failure is logged (`console.error` with `request_id`) and never fails the caller's request.
- Error body: `{ statusCode, code, message, request_id, errors? }`; every response has `x-request-id`.
- Production deploy runs `0093` on live Supabase — only after explicit user approval (Task 9).

## Review Focus

1. **AI retries a POST after a timeout** → one task exists; retry replays the first response and its audit row has `replayed = true` (Task 5).
2. **Bad/revoked token** → 401 *and* an audit row with `outcome = unauthorized`, `organization_id = null` for unknown tokens, `token_id` set for revoked ones (Task 2 — guard failures bypass interceptors, so the filter must catch them).
3. **Project-limited token reaches outside its projects** → 404, audited `not_found` with the token's org (Tasks 2, 4).
4. **`assignee_ids` with a non-member** → 400 `unknown_assignees`, no task, audit row names the code but not the ids (Task 4).
5. **Audit insert throws (DB hiccup)** → the caller still gets its normal response; `console.error` carries the `request_id` (Task 2).

---

## DAG

```mermaid
flowchart LR
  T0["T0 Rebase onto main<br/>migration → 0093"] --> T1["T1 Data model<br/>scopes · idempotency · audit · activity cols"]
  T1 --> T2["T2 Audit trail<br/>context · filter · interceptor · purge"]
  T2 --> T3["T3 Read routes<br/>/me /members /projects /audit"]
  T2 --> T5["T5 Idempotency-Key"]
  T3 --> T4["T4 Write routes<br/>projects · lists · statuses · tasks"]
  T5 --> T4
  T4 --> T6["T6 MCP endpoint<br/>15 tools, audited per call"]
  T3 --> T7["T7 Settings → Integrations<br/>tokens + issues view"]
  T6 --> T8["T8 Docs final pass"]
  T7 --> T8
  T8 --> T9["T9 Acceptance → PR → deploy (gated)"]
```

Critical path: T0 → T1 → T2 → T3 → T4 → T6 → T8 → T9. T5 runs beside T3; T7 beside T4–T6.

---

### Task 0: Rebase the trial onto `main`; renumber its migration

**Files:** delete `apps/api/drizzle/0092_integration_tokens.sql` + its snapshot/journal entry; generate `0093_integration_gateway.sql`.

- [ ] **Step 1:** `git rebase origin/main`; in `_journal.json`/`schema.ts` keep main's `0092_chat_message_soft_delete`, drop the trial's 0092.
- [ ] **Step 2:** `cd apps/api && npx drizzle-kit generate --name integration_gateway` → one file `0093_integration_gateway.sql` with `CREATE TABLE "integration_tokens"`.
- [ ] **Step 3:** `pnpm --filter @pm/api test` → 38 trial tests PASS; typecheck clean.
- [ ] **Step 4:** `docker start pm-tool-db && npx drizzle-kit migrate` → 0092 and 0093 apply on the local DB.
- [ ] **Step 5:** Commit `chore(integration-api): rebase onto main, renumber migration to 0093`.

### Task 1: Data model

**Files:** Modify `apps/api/src/db/schema.ts`, `integration-api.types.ts`, `integration-store.drizzle.ts`, `integration-api.fakes.ts`, `integration-tokens.service.ts`; regenerate `0093` (delete it + snapshot/journal entry, generate again — never hand-edit). Test: `integration-tokens.service.spec.ts`.

**Interfaces — Produces** (exact columns in `docs/integration-gateway/data-model.md`):
- `INTEGRATION_SCOPES` = the 7 scopes above.
- Tables `integrationIdempotency`, `integrationAuditLog`; columns `activityLog.integrationTokenId`, `activityLog.requestId`.
- `AuditOutcome = "ok"|"invalid"|"unauthorized"|"denied"|"not_found"|"conflict"|"rate_limited"|"error"`.
- Store: `findIdempotent(tokenId, key)`, `saveIdempotent(row)`, `insertAudit(row: AuditRow): Promise<void>`, `listAudit(q: { orgId: string; tokenId?: string; outcome?: AuditOutcome | "issues"; since?: Date; after?: { createdAt: string; id: string }; limit: number }): Promise<AuditRow[]>`, `purgeAudit(before: Date): Promise<number>`.

- [ ] **Step 1: Failing tests** — `projects:write with project_ids is rejected (400 "projects:write needs an unrestricted token")`; `unknown scope "admin" is rejected`; `audit:read is accepted`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement + regenerate 0093; verify it contains the 3 tables and `ALTER TABLE "activity_log" ADD COLUMN "integration_token_id"`. **Step 4:** PASS; `drizzle-kit migrate` on local DB. **Step 5:** Commit `feat(integration-api): gateway data model`.

### Task 2: Audit trail

**Files:** Create `integration-request-context.ts` (ALS + middleware), `integration-audit.service.ts`, `integration-audit.filter.ts`, `integration-audit.interceptor.ts`, `integration-audit.spec.ts`. Modify `integration-api.module.ts` (apply middleware to `integrations/*`), `integration-token.guard.ts` (fill context with token/org), `apps/api/src/modules/activity/activity.service.ts` (read context in `record`), the daily jobs runner (call `purgeAudit(now − 90 days)`).

**Interfaces — Produces:**
- `IntegrationRequestContext = { requestId: string; startedAt: number; transport: "rest"|"mcp"; tokenId?: string; orgId?: string; route?: string; tool?: string; entity?: { type: string; id: string }; idempotencyKey?: string; replayed?: boolean }`; `getIntegrationContext(): IntegrationRequestContext | undefined`; `setAuditEntity(type: string, id: string): void` (services call this after a write).
- `IntegrationAuditService.record(status: number, outcome: AuditOutcome, err?: { code: string; message: string }): Promise<void>` — reads the context; swallows its own errors.
- `outcomeFor(status: number): AuditOutcome` — 2xx ok, 400 invalid, 401 unauthorized, 403 denied, 404 not_found, 409/422 conflict, 429 rate_limited, ≥500 error.

- [ ] **Step 1: Failing tests** —
  - `a successful call writes one row with outcome ok, route template "GET /tasks/:id", duration_ms ≥ 0`
  - `an unknown token writes outcome unauthorized with organization_id null`
  - `a revoked token writes outcome unauthorized with token_id set`
  - `a missing scope writes denied / missing_scope`
  - `a validation failure stores field names but not values` (body `{title: "secret-value"}` → row text has no `secret-value`)
  - `an audit insert that throws does not change the response` (status and body equal the no-audit run)
  - `ActivityService.record inside a gateway request sets integration_token_id and request_id`
  - `every response carries x-request-id equal to the row's request_id`
  - `purge deletes rows older than 90 days only`
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS. **Step 5:** Commit `feat(integration-api): audit trail for every gateway call`.

### Task 3: Read routes

**Files:** Create `integration-read.service.ts`, `integration-read.spec.ts`; modify controller, module (import `WorkspaceModule`, `ProjectsModule`), `integration-tokens.controller.ts` (admin audit routes).

**Interfaces — Consumes:** `WorkspaceService.members`, `.spaceTree`, `.statusesForSpace`; `ProjectsService.list`, `.get`; Task 1 `listAudit`. **Produces:** routes `GET /me`, `/members`, `/projects`, `/projects/:id`, `/audit` (own token only) and session routes `GET /integration-tokens/audit`, `GET /integration-tokens/:id/audit` (owner/admin) — shapes in `api.md`; `IntegrationReadService.assertProject(ctx, projectId): Promise<{ id: string; spaceId: string }>` (404 outside org/limits).

- [ ] **Step 1: Failing tests** — `GET /me echoes scopes and limits`; `GET /members excludes deactivated`; `GET /projects for a limited token returns only its projects`; `GET /projects/:id of another org is 404`; `statuses come back in position order`; `GET /audit returns only this token's rows`; `GET /audit?outcome=issues excludes ok rows`; `admin audit route is 403 for a member`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS. **Step 5:** Commit `feat(integration-api): discovery and audit read routes`.

### Task 4: Write routes

**Files:** Create `integration-write.service.ts`, `integration-write.spec.ts`; modify controller, `integration-api.service.ts` (`patchTaskSchema` gains `title, description, assignee_ids, estimate_minutes, priority`).

**Interfaces — Consumes:** Task 3 `assertProject`; `ProjectsService.create(orgId, userId, dto)`; `WorkspaceService.createList(orgId, spaceId, name)`, `.createStatus(orgId, spaceId, dto)`, `.reorderStatuses(orgId, spaceId, ids)`; `TasksService.create/update/remove`; Task 2 `setAuditEntity`. **Produces:** `POST /projects`, `POST /projects/:id/lists`, `POST /projects/:id/statuses`, `POST /tasks`, extended `PATCH /tasks/:id`, `DELETE /tasks/:id` (shapes in `api.md`).

- [ ] **Step 1: Failing tests** — `POST /projects with a limited token is 403 missing_scope`; `POST /tasks into a list outside the token's projects is 404`; `parent_task_id of a subtask is 400 subtask_depth`; `assignee outside the org is 400 unknown_assignees and creates nothing`; `status_category maps to the first status of that category`; `status position 0 orders it first`; `DELETE trashes via TasksService.remove once with the creator as actor`; `a created task's audit row has entity_type task and its id`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS. **Step 5:** Commit `feat(integration-api): write routes`.

### Task 5: `Idempotency-Key`

**Files:** Create `idempotency.interceptor.ts`, `idempotency.interceptor.spec.ts`; apply to the v1 controller.

**Interfaces — Consumes:** Task 1 store methods; Task 2 context (`idempotencyKey`, `replayed`). **Produces:** `IdempotencyInterceptor` — POST + header (1–255 chars): hash = sha256(method + route template + canonical JSON body); same hash → replay stored status/body with `Idempotent-Replayed: true`; different hash → 422 `idempotency_key_reused`; miss → run and store 2xx only; rows > 24 h ignored and deleted on read.

- [ ] **Step 1: Failing tests** — `replays the stored response for a repeated key` (handler once, second audit row `replayed = true`); `same key different body is 422, handler not called`; `4xx is not stored`; `keys are per token`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS. **Step 5:** Commit `feat(integration-api): idempotency keys`.

### Task 6: MCP endpoint

**Files:** Create `integration-mcp.controller.ts`, `integration-mcp.tools.ts`, `integration-mcp.spec.ts`; add `@modelcontextprotocol/sdk` to `apps/api/package.json` at an exact version.

**Interfaces — Consumes:** guard, Tasks 2–5 services. **Produces:** `POST /api/integrations/mcp`, stateless (`sessionIdGenerator: undefined`, server + transport per request). The 15 tools in `api.md`, inputs = the REST zod schemas, each scope-checked like its REST twin; each `tools/call` sets `ctx.transport = "mcp"`, `ctx.tool`, and writes its own audit row; tool errors → `isError: true`, text `<status> <code>: <message> (request_id …)`.

- [ ] **Step 1: Failing tests** — `tools/list returns exactly the 15 tool names`; `create_task with a tasks:read-only token is isError missing_scope and audited denied with tool create_task`; `a revoked token gets HTTP 401 before JSON-RPC and is audited`; `create_task calls the same write service as POST /tasks`; `tools/list writes no audit row`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS; manual `npx @modelcontextprotocol/inspector` against local API shows 15 tools. **Step 5:** Commit `feat(integration-api): MCP endpoint`.

### Task 7: Settings → Integrations

**Files:** Create `apps/web/src/components/settings/IntegrationTokens.tsx`, `apps/web/src/components/settings/IntegrationIssues.tsx`; modify `SettingsPage.tsx` (tab "Integrations", owners/admins), `apps/web/src/lib/api.ts`; activity rendering shows "via <token name>" when `integrationTokenId` is set.

**Produces:** token list (name, scopes, projects, last used, revoked, 24 h issue count), create dialog (token shown once + MCP URL + `claude mcp add` line), revoke with confirm; Issues table (time, token, route/tool, status, code, message, request id) filtered to `outcome ≠ ok` by default, with an "all calls" toggle.

- [ ] **Step 1:** Build. **Step 2:** `pnpm --filter @pm/web typecheck` clean. **Step 3:** local `pnpm dev`: create token, make one bad call with curl, see it under Issues with its request id; screenshot. **Step 4:** Commit `feat(web): Settings → Integrations tokens and issues`.

### Task 8: Docs final pass

**Files:** `docs/integration-gateway/api.md`, `data-model.md` (status → shipped, fix any drift from the build), `apps/api/src/modules/integration-api/README.md` (short, links to both).

- [ ] **Step 1:** Diff the docs against the code (routes, columns, codes). **Step 2:** Commit `docs(integration-gateway): final API and data model`.

### Task 9: Acceptance, PR, deploy (gated)

- [ ] **Step 1:** Local DB, fresh all-scope token, MCP only: create "Orbit (MCP test)", `Backlog` at position 0, list "Phase 1", 4 tasks + 23 subtasks with estimates/assignees, 1 Part 2 task; retry one `create_task` with the same key → still 28 tasks; one deliberate bad call (subtask of a subtask). Check: `list_my_audit` shows every call, the bad one with `subtask_depth`; activity on a task shows "via <token>". Trash the test tasks.
- [ ] **Step 2:** All tests + typechecks green; push; PR to `main`.
- [ ] **Step 3: STOP — ask the user** before merge/deploy (`0093` runs on production).
- [ ] **Step 4:** After approval: merge, deploy API then web (CLI recipe); smoke `GET /api/integrations/v1/me` with a new prod token → 200 and one audit row.

---

**Out of scope:** shared (Postgres/Redis) rate limiter; outgoing webhooks/outbox; bot user; OpenAPI document; deleting projects/lists; alerting on audit issues (the Issues view is pull-only).
