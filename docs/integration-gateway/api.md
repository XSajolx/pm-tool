# Integration gateway — API reference

Status: **built on `feat/integration-api-trial` (PR #2), not deployed**. Base URL: `https://pm-tool-api-beta.vercel.app/api` (local: `http://localhost:3333/api`).
Data model: [data-model.md](data-model.md).

## Authentication

`Authorization: Bearer orbit_it_…` on every call (the scheme is case-insensitive). No `x-org-id`: the token decides the workspace.
Create, list and revoke tokens in **Settings → Integrations** (owners/admins), or with a signed-in session:
`POST /integration-tokens` `{ name, scopes, project_ids? }` → token shown **once** · `GET /integration-tokens` · `DELETE /integration-tokens/:id`.
A token dies when revoked or when its creator stops being an active owner/admin.

## Common behavior

| Topic | Rule |
|---|---|
| Format | JSON, snake_case. Times ISO 8601 with offset. |
| Request id | Every response carries `x-request-id`; quote it when reporting an issue — it is the audit row's `request_id`. |
| Idempotency | Any REST `POST` may send `Idempotency-Key` (1–255 chars, else 400). Same key + same request (path and body) within 24 h → the first 2xx response is replayed (`Idempotent-Replayed: true`). While the first request is still running → 409 `idempotency_in_progress` (retry shortly). Same key + different path or body → 422 `idempotency_key_reused`. A failed request frees the key; a request that never finished (crash, timeout) holds it for at most 60 s, after which a retry runs it again. Keys are per token. MCP tools do not take keys yet. |
| Rate limit | 120 calls / token / minute, per API instance (not shared yet). 429 with `Retry-After`. |
| Project limits | A project-limited token sees and touches only its projects; anything else is **404**. |
| Attribution | Writes are recorded as the token's creator; activity feeds return `integration: { id, name }` and `requestId`, and the app shows "via <token name>". |
| Audit | Every call made with a known token — success or failure, REST or MCP — writes one `integration_audit_log` row. Calls with a missing or unknown token answer 401 and are not stored (no workspace could read the row). A revoked or orphaned token's 401s are stored at most 5 times per token per minute (per instance); the rest are dropped so a misbehaving client can't flood the log. |

### Errors

`{ "statusCode", "code", "message", "request_id", "errors"? }`

| Status | code | When |
|---|---|---|
| 400 | `validation_failed` | body/query fails the schema (`errors` lists field names) |
| 400 | `unknown_status` | `status_id` not in the list's space, or no status of that `status_category` |
| 400 | `subtask_depth` | `parent_task_id` is itself a subtask (Orbit allows one level) |
| 400 | `parent_list_mismatch` | `parent_task_id` is not a task in `list_id` (subtasks live in their parent's list) |
| 400 | `unknown_assignees` | an `assignee_ids` entry is not an active member |
| 401 | `unauthorized` | missing, unknown, revoked or orphaned token |
| 403 | `missing_scope` | token lacks a required scope |
| 403 | `project_not_allowed` | `GET /tasks?project_ids=` names a project outside the token's limits |
| 404 | `not_found` | id absent, in another workspace, or outside the token's projects; any write (PATCH, DELETE, comment, link, or use as `parent_task_id`) on a trashed task; a trashed project |
| 409 | `idempotency_in_progress` | the first request with this key has not finished |
| 422 | `idempotency_key_reused` | key reused with a different path or body |
| 429 | `rate_limited` | see `Retry-After` |
| 400 | `batch_not_supported` | MCP: the body is a JSON-RPC batch (array); send one request per call |
| 5xx | `internal_error` | message is always "Internal error"; recorded in the audit log with `outcome = error` |

## REST routes — `/integrations/v1`

| Method & path | Scope | Body / query | Returns |
|---|---|---|---|
| `GET /me` | any | — | `{ organization_id, token_id, token_name, scopes, project_ids }` |
| `GET /members` | `members:read` | — | `[{ id, name, email, role }]` (active only) |
| `GET /projects` | `projects:read` | — | `[{ id, name, status, client_name, space_id }]` |
| `GET /projects/:id` | `projects:read` | — | project + `lists[{id,name}]` + `statuses[{id,name,category,position}]` |
| `POST /projects` | `projects:write` | `{ name, client_name?, description?, color?, start_date?, end_date? }` | 201 project (as `GET /projects/:id`) |
| `POST /projects/:id/lists` | `projects:write` | `{ name }` | 201 `{ id, name, project_id }` |
| `POST /projects/:id/statuses` | `projects:write` | `{ name, category, color?, position? }` | 201 `{ id, name, category, position, project_id }`; `position: 0` = first (positions are 1-based after) |
| `GET /tasks` | `tasks:read` | `updated_since?, project_ids?, cursor?, limit?` (1–200) | `{ data, has_more, next_cursor }` — a change feed in commit order, trashed tasks included (`archived_at` set). Keep polling with the last `next_cursor`: a task changed again comes back again (dedupe by `id`, newest `updated_at` wins); a write still committing shows up on a later poll, never behind the cursor |
| `GET /tasks/:id` | `tasks:read` | — | task |
| `POST /tasks` | `tasks:write` | `{ list_id, title, description?, status_id? \| status_category?, parent_task_id?, assignee_ids?, estimate_minutes?, priority?, start_at?, due_at? }` | 201 task |
| `PATCH /tasks/:id` | `tasks:write` | any of `title, description, status_id \| status_category, assignee_ids, estimate_minutes, priority, due_at` | task |
| `DELETE /tasks/:id` | `tasks:write` | — | `{ id, trashed: true }` (restorable from Trash for 30 days) |
| `POST /tasks/:id/comments` | `comments:write` | `{ body }` | 201 comment |
| `POST /tasks/:id/links` | `tasks:write` | `{ url, title? }` (http/https) | 201 link |
| `GET /audit` | `audit:read` | `since?, outcome?` (`issues` or one outcome), `cursor?, limit?` (1–200, default 50) | `{ data, has_more, next_cursor }` — this token's own rows, newest first |

Task fields: `id, reference, title, description, url, project_id, list_id, parent_task_id, status {id,name,category}, status_category, assignees [{id,name}], estimate_minutes, priority, due_at, completed_at, archived_at, tags, created_at, updated_at`.

Admin (session) audit views, for Settings → Integrations: `GET /integration-tokens/audit?outcome=issues&token_id=&cursor=` (whole workspace) and `GET /integration-tokens/:id/audit`.

## MCP — `POST /integrations/mcp`

Stateless Streamable HTTP; same bearer token. Add to Claude Code:

```bash
claude mcp add --transport http orbit https://pm-tool-api-beta.vercel.app/api/integrations/mcp \
  --header "Authorization: Bearer orbit_it_…"
```

| Tool | REST twin | Scope |
|---|---|---|
| `whoami` | `GET /me` | any |
| `list_members` | `GET /members` | `members:read` |
| `list_projects` / `get_project` | `GET /projects`, `GET /projects/:id` | `projects:read` |
| `create_project` / `create_list` / `create_status` | `POST /projects…` | `projects:write` |
| `list_tasks` / `get_task` | `GET /tasks…` | `tasks:read` |
| `create_task` / `update_task` / `trash_task` | `POST/PATCH/DELETE /tasks…` | `tasks:write` |

Inputs mirror the REST bodies, with path ids as arguments (`project_id`, `task_id`). Exception: `update_task` takes `{ task_id, changes: { …PATCH body… } }`. `list_tasks` takes `project_ids` as an array.
| `add_comment` | `POST /tasks/:id/comments` | `comments:write` |
| `add_link` | `POST /tasks/:id/links` | `tasks:write` |
| `list_my_audit` | `GET /audit` | `audit:read` |

Tool errors come back as `isError: true` with text `<status> <code>: <message> [fields] (request_id …)`; an unknown tool is `404 unknown_tool`. `GET`/`DELETE` on the MCP URL answer 405 (stateless server). Each `tools/call` writes one audit row (`transport = mcp`, `tool = <name>`). The HTTP layer audits only what fails before the MCP SDK runs: 401, 429 and `batch_not_supported`. `initialize`, `tools/list` and errors the SDK answers itself (406/415, malformed JSON-RPC) are not audited.

## Not in this version

Shared rate limiter (Postgres/Redis), outgoing webhooks / outbox, a bot user for attribution, an OpenAPI document, deleting projects or lists, `Idempotency-Key` on MCP tools.
