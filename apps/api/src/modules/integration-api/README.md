# Integration API (trial)

A small, generic REST API that outside tools call with a workspace token. Nothing
in it is specific to one client: FollowThrough is the first trial user, and any
other tool can use the same token and routes. Clients **poll**; Orbit pushes nothing.

## Create a token

Owners and admins only, with a normal signed-in session (`Authorization: Bearer <Supabase JWT>`, `x-org-id`):

```http
POST /api/integration-tokens
{ "name": "FollowThrough", "scopes": ["tasks:read", "tasks:write", "comments:write"], "project_ids": ["<project uuid>"] }
```

- `project_ids` is optional; leave it out (or `null`) for every project in the workspace.
- The response includes `token` (`orbit_it_...`) **once**. Only its sha256 is stored.
- `GET /api/integration-tokens` lists tokens (no secrets). `DELETE /api/integration-tokens/:id` revokes one.
- A token stops working when it is revoked, or when its creator is no longer an active owner/admin of the workspace.

There is no Settings page yet; call the endpoints directly for the trial.

## Calling the API

`Authorization: Bearer orbit_it_...` on every call. No `x-org-id`: the token decides the workspace.

| Route | Scope | Notes |
|---|---|---|
| `GET /api/integrations/v1/tasks?updated_since=&project_ids=&cursor=&limit=` | `tasks:read` | Ordered by `updated_at`, then `id`. `limit` 1-200 (default 100). Returns `{ data, has_more, next_cursor }`. Keep `next_cursor` and pass it on the next poll. Archived tasks are included with `archived_at` set. |
| `GET /api/integrations/v1/tasks/:id` | `tasks:read` | |
| `PATCH /api/integrations/v1/tasks/:id` | `tasks:write` | `{ status_category }` or `{ status_id }`, and/or `{ due_at }` (ISO 8601, `null` clears). A category maps to the first status of that category (by position) in the task's space. |
| `POST /api/integrations/v1/tasks/:id/comments` | `comments:write` | `{ body }` |
| `POST /api/integrations/v1/tasks/:id/links` | `tasks:write` | `{ url, title? }`, http(s) only. Stored as a linked file on the task. |

Task fields: `id, reference, title, description, url, project_id, list_id, parent_task_id, status {id,name,category}, status_category, due_at, completed_at, archived_at, contact {id,email,phone}, tags, created_at, updated_at`.

Errors: 401 bad/revoked token; 403 missing scope or a `project_ids` filter outside the token's projects; 404 a task in another workspace or outside the token's projects; 400 validation; 429 rate limited (`Retry-After` set).

Writes go through `TasksService.update`, `CommentsService.create` and `LinkedFilesService.add`, so activity, notifications and automations behave as in the app. They are recorded as **the token's creator** (the codebase has no bot-user pattern yet).

## Trial limits and what is deferred

- **Rate limit:** 120 calls per token per minute, counted in memory per API instance. On Vercel each instance counts separately and resets on cold start. Move to Postgres/Redis before general use.
- **Polling granularity:** a new comment does not change the task's `updated_at`, so comment-only changes are not seen by `updated_since` polling.
- **Deferred:** outgoing webhooks, the transactional outbox, cron-driven retries, the MCP endpoint, idempotency keys and `If-Match` version checks, a bot user, and a Settings page for tokens.

## Files

- `integration_tokens` table: `src/db/schema.ts`, migration `drizzle/0092_integration_tokens.sql` (not applied).
- Tests: `*.spec.ts` here, run with `pnpm --filter @pm/api test` (in-memory fakes, no database or network).
