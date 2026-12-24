# Integration gateway — data model

Status: **built** on `feat/integration-api-trial` (PR #2), applied to a local DB only (plan `docs/superpowers/plans/2026-11-29-ai-gateway.md`). One migration: `apps/api/drizzle/0093_integration_gateway.sql`.
`0092` is taken in production by `0092_chat_message_soft_delete`.

```mermaid
erDiagram
  organizations ||--o{ integration_tokens : "owns"
  users ||--o{ integration_tokens : "created_by (writes act as this user)"
  integration_tokens ||--o{ integration_idempotency : "token_id (cascade)"
  integration_tokens ||--o{ integration_audit_log : "token_id (set null)"
  organizations ||--o{ integration_audit_log : "organization_id"
  integration_tokens ||--o{ activity_log : "integration_token_id (new, set null)"
  integration_audit_log ||--o{ activity_log : "request_id (logical join)"
```

## `integration_tokens` (from the trial, unchanged shape)

| Column | Type | Notes |
|---|---|---|
| id | uuid pk | |
| organization_id | uuid fk → organizations, cascade | tenant boundary |
| name | varchar(120) | shown in Settings and in activity ("via …") |
| token_hash | varchar(64) unique | sha256 of `orbit_it_…`; the token itself is never stored |
| scopes | text[] | subset of the 7 scopes below |
| project_ids | uuid[] null | null = whole workspace |
| created_by_id | uuid fk → users | writes are recorded as this user |
| created_at, last_used_at, revoked_at | timestamptz | |

**Scopes:** `members:read`, `projects:read`, `projects:write`, `tasks:read`, `tasks:write`, `comments:write`, `audit:read`.
**Rule:** `projects:write` is refused on a project-limited token.

## `integration_idempotency` (new)

| Column | Type | Notes |
|---|---|---|
| token_id | uuid fk → integration_tokens, cascade | pk part 1 |
| key | varchar(255) | `Idempotency-Key` header; pk part 2 |
| request_hash | varchar(64) | sha256(method + concrete path + canonical JSON body) |
| status | integer | 0 = first request still running (placeholder); then its 2xx status. Failed requests delete the row; a placeholder older than 60 s (crashed request) can be taken over by a retry |
| response | jsonb | replayed verbatim |
| created_at | timestamptz | a row older than 24 h is ignored; the daily job deletes it |

## `integration_audit_log` (new) — one row per gateway call, success *or* failure

| Column | Type | Notes |
|---|---|---|
| id | uuid pk | |
| organization_id | uuid null fk → organizations, cascade | always set: calls with an unknown token are not stored |
| token_id | uuid null fk → integration_tokens, set null | |
| request_id | uuid not null | also returned as the `x-request-id` header |
| transport | varchar(8) | `rest` \| `mcp` |
| method | varchar(8) | HTTP method (`POST` for every MCP call) |
| route | varchar(128) | route **template**, e.g. `POST /tasks`, `PATCH /tasks/:id` |
| tool | varchar(64) null | MCP tool name, e.g. `create_task` |
| status | integer | HTTP status, or the HTTP-equivalent for an MCP tool error |
| outcome | varchar(16) | `ok` \| `invalid` \| `unauthorized` \| `denied` \| `not_found` \| `conflict` \| `rate_limited` \| `error` |
| error_code | varchar(64) null | e.g. `missing_scope`, `subtask_depth`, `idempotency_key_reused` |
| error_message | varchar(500) null | truncated; validation field names only, never values |
| entity_type / entity_id | varchar(32) / uuid null | what the call touched (`task`, `project`, `list`, `status`, `comment`) |
| idempotency_key | varchar(255) null | |
| replayed | boolean default false | true when the response came from `integration_idempotency` |
| duration_ms | integer | |
| ip | varchar(64) null | first `x-forwarded-for` hop |
| user_agent | varchar(255) null | |
| created_at | timestamptz default now() | |

Indexes: `(organization_id, created_at desc)`, `(token_id, created_at desc)`, partial `(organization_id, created_at desc) where outcome <> 'ok'` (the "issues" view).

**Never stored:** request or response bodies, the token, the `Authorization` header, field values from failed validation.
**Retention:** rows older than 90 days are purged by the existing daily job (`/api/jobs/run`, 03:00 UTC).

## `activity_log` (existing) — two new nullable columns

| Column | Type | Notes |
|---|---|---|
| integration_token_id | uuid null fk → integration_tokens, set null | set when a gateway call made the change (not when an automation it triggered did: those carry `rule_id`); the app shows "via <token name>" |
| request_id | uuid null | joins an activity row to its `integration_audit_log` row |

The FK is added `NOT VALID`: every existing row is null, so the migration skips a full-table scan of `activity_log`; new rows are still checked. No index on the column — it would only speed up deleting a workspace, which removes these rows by `organization_id` anyway.

Set automatically: `ActivityService.record` reads the per-request context (AsyncLocalStorage in `apps/api/src/common/integration-context.ts`) that the gateway opens, so no write service changes its signature. Activity feeds return it as `integration: { id, name }` + `requestId`.

## `tasks` (existing) — one new column, index and trigger

| Column | Type | Notes |
|---|---|---|
| change_xid | bigint not null default 0 | id (`xid8`) of the transaction that last inserted/updated the row; stamped by the `tasks_stamp_change_xid` BEFORE INSERT OR UPDATE trigger, never by the app. Existing rows start at 0 |

Index `tasks_org_change_xid_idx (organization_id, change_xid, id)`. `GET /integrations/v1/tasks` pages on `(change_xid, id)` and only returns rows with `change_xid < pg_snapshot_xmin(pg_current_snapshot())`, i.e. written by transactions older than the oldest one still running. Any write not yet visible (or not yet made) therefore sorts after everything already returned, so a cursor never skips a task that commits late. Paging on `updated_at` did: `TasksService` stamps it with the app clock before its other awaits, so a slow transaction could commit with an `updated_at` behind a cursor that had already moved on. Cost: a long-running transaction delays the feed until it ends (rows are late, never lost). Needs Postgres 13+ (`pg_current_xact_id`).
