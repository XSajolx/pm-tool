/**
 * Helpers shared by the phase 5a specs (task templates, bulk actions, recurring tasks, CRM links, stage templates). Not a spec file.
 * Built on tests/4a/helpers.ts (UTC / en-US browsers pinned to the run's own day), tests/2c/helpers.ts (CRM, portal) and tests/1b/helpers.ts; nothing there changes.
 *
 * Every case runs in a throwaway workspace (`workspace()`), so the baseline stays read-only and per-organisation flags (the default stage template) belong to the test.
 * Dates the SERVER derives from its own clock (recurrence) are chosen relative to the run's UTC day, away from any boundary; dates the case fixes in the data
 * (project start dates, due dates read back from offsets) stay literal, because the product computes them from the data and not from the clock.
 */
import { inflateRawSync } from "node:zlib";
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { json, makeTask, project, statusesOf, taskById, tasksOfList, activityOf, workspace, withSql, ctxFor, type Ws, type Account } from "../1b/helpers.js";
import { mkMilestone, mkStages, mkCompany, mkContact, stageNamed, mkDeal, refusal, inviteClient, guestProject, openAnon, anonymous, publicCall } from "../2c/helpers.js";
import { apiCall, midnight, utcDay, signedIn, shortDate, DAY_MS } from "../4a/helpers.js";
import { inboxOf, listen, tokenFor, type Notice } from "../2b/helpers.js";
import { addMembership } from "../1b/c-helpers.js";
import { makeSpace } from "../1a/b-helpers.js";

export { json, makeTask, project, statusesOf, taskById, tasksOfList, activityOf, workspace, withSql, mkMilestone, mkStages, mkCompany, mkContact, stageNamed, mkDeal, refusal, inviteClient, guestProject, openAnon, anonymous, publicCall, apiCall, midnight, utcDay, signedIn, shortDate, DAY_MS, expect };
export { inboxOf, listen, tokenFor, addMembership, ctxFor, makeSpace };
export type { Ws, Account, Notice };

export const MESSAGE_403_ADMIN = "Requires role: owner or admin";

export type FullTask = {
  id: string;
  title: string;
  listId: string;
  statusId: string | null;
  stageId: string | null;
  milestoneId: string | null;
  priority: string | null;
  startDate: string | null;
  dueDate: string | null;
  completedAt: string | null;
  recurrence: string | null;
  recurrenceInterval: number;
  recurredFromId: string | null;
  timeEstimateMinutes: number | null;
  description: string | null;
  companyId: string | null;
  contactId: string | null;
  dealId: string | null;
  parentTaskId: string | null;
  stage: { id: string; name: string } | null;
  milestone: { id: string; name: string; targetDate: string | null } | null;
  company: { id: string; name: string } | null;
  contact: { id: string; firstName: string; lastName: string | null } | null;
  deal: { id: string; title: string } | null;
  assignees: { user: { id: string; name: string } }[];
  subtasks: { id: string; title: string; dueDate: string | null; statusId: string | null; listId: string; assignees: unknown[] }[];
  tags: { id: string; name: string }[];
};
export const fullTask = async (api: APIRequestContext, id: string) => json<FullTask>(await api.get(`tasks/${id}`), "get task");

/** The project's stage of this name; created when the project does not have it yet. */
export async function ensureStage(api: APIRequestContext, projectId: string, name: string) {
  const have = (await json<{ id: string; name: string }[]>(await api.get(`projects/${projectId}/stages`), "stages")).filter((s) => s.name === name);
  if (have.length) return have[0]!;
  return (await mkStages(api, projectId, [name]))[0]!;
}

export const statusIdOf = async (api: APIRequestContext, spaceId: string, name: string) => {
  const s = (await statusesOf(api, spaceId)).find((x) => x.name === name);
  expect(s, `status ${name}`).toBeTruthy();
  return s!.id;
};

export const mkTag = async (api: APIRequestContext, name: string) => json<{ id: string; name: string }>(await api.post("tags", { data: { name } }), `tag ${name}`);

/** A task template as GET /task-templates returns it. */
export type TaskTemplate = {
  id: string;
  name: string;
  taskCount: number;
  subtaskCount: number;
  milestoneCount: number;
  items: { title: string; dueOffsetDays: number | null; stageName: string | null; milestoneName: string | null; tags: string[]; subtasks: { title: string; dueOffsetDays: number | null }[] }[];
  milestones: { name: string; offsetDays: number | null }[];
};
export const templatesOf = async (api: APIRequestContext) => json<TaskTemplate[]>(await api.get("task-templates"), "task templates");
export const mkTemplate = async (api: APIRequestContext, listId: string, name: string) => json<{ id: string; name: string }>(await api.post("task-templates/from-list", { data: { listId, name } }), `template ${name}`);

export type StageTemplate = { id: string; name: string; stages: string[]; isDefault: boolean };
export const stageTemplatesOf = async (api: APIRequestContext) => json<StageTemplate[]>(await api.get("stage-templates"), "stage templates");
export const mkStageTemplate = async (api: APIRequestContext, name: string, stages: string[], isDefault = false) => json<StageTemplate>(await api.post("stage-templates", { data: { name, stages, isDefault } }), `stage template ${name}`);

/** The list-view row of a task (the row is a role=button holding the "Select task" checkbox). */
export const listRow = (page: Page, title: string): Locator => page.getByRole("button").filter({ hasText: title }).filter({ has: page.getByRole("checkbox", { name: "Select task" }) });

/** Company "Dotbox", contact "Mr. Kim" and deal "Website redesign" (stage Proposal) as the cases quote them. Distinct names (sentinels) can be passed in. */
export async function dotboxSet(api: APIRequestContext, names: { company?: string; last?: string; deal?: string } = {}) {
  const company = await mkCompany(api, names.company ?? "Dotbox");
  const kim = await mkContact(api, "Mr.", { lastName: names.last ?? "Kim", companyId: company.id, isPrimary: true });
  const stage = await stageNamed(api, "Proposal");
  const deal = await mkDeal(api, names.deal ?? "Website redesign", { companyId: company.id, contactId: kim.id, stageId: stage.id });
  return { company, kim, deal, stage };
}

/** The run's own UTC day, `n` days away, as a midnight timestamp. */
export const dayIso = (n: number) => midnight(utcDay(n));

/** Org "B": a second throwaway workspace with an admin who is NOT in the first one. */
export async function otherOrg(orgAId: string, name: string) {
  const ws = await workspace(orgAId, name, "Omar");
  const admin = await ws.add("admin", "Omar B");
  return { ws, admin };
}

/* ---------------- batch 12b: settings (rows 111, 112, 114, 115, 116) ---------------- */

export const MESSAGE_403_ADMIN_OWNER = "Requires role: owner or admin";

/** The Settings > Notifications matrix rows, as the web app labels them (key -> label). */
export const NOTIF_ROWS: [string, string][] = [
  ["mention", "Mentions & assigned comments"],
  ["assigned", "Task assigned to me"],
  ["approvals", "Approvals & sign-offs"],
  ["reminders", "Due-date reminders & follow-ups"],
  ["comment", "Comments on tasks I follow"],
  ["statusChange", "Status changes"],
  ["propertyChange", "Property changes"],
  ["taskCompleted", "Task completed"],
  ["chat", "Chat activity"],
  ["following", "Activity on things I follow"],
];
export const NOTIF_CHANNELS: [string, string][] = [["inApp", "In-app"], ["email", "Email"], ["push", "Push"]];
export type ChannelMatrix = Record<string, { inApp: boolean; email: boolean; push: boolean }>;
export type QuietHours = { enabled: boolean; start: string; end: string; weekends: boolean; timezone: string };
export const defaultsOf = async (api: APIRequestContext) => json<{ channels: ChannelMatrix; quietHours: QuietHours; emailConfigured: boolean }>(await api.get("notifications/workspace-defaults"), "workspace defaults");
export const prefsOf = async (api: APIRequestContext) => json<{ channels: ChannelMatrix; quietHours: QuietHours | null; workspaceQuietHours: QuietHours }>(await api.get("notifications/preferences"), "preferences");

/**
 * The hour in Asia/Dhaka right now (the server reads its own real clock, so the quiet window is chosen relative to it).
 * `insideWindow` holds the current Dhaka time with at least two hours of margin on both sides; `outsideWindow` starts three or more hours after now and ends before it comes round again.
 */
export function dhakaHour(): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dhaka", hour: "2-digit", hour12: false }).format(new Date())) % 24;
}
const hhmm = (h: number) => `${String(((h % 24) + 24) % 24).padStart(2, "0")}:00`;
export const insideWindow = (): Partial<QuietHours> => ({ enabled: true, start: hhmm(dhakaHour() - 2), end: hhmm(dhakaHour() + 3), timezone: "Asia/Dhaka", weekends: false });
export const outsideWindow = (): Partial<QuietHours> => ({ enabled: true, start: hhmm(dhakaHour() + 4), end: hhmm(dhakaHour() + 8), timezone: "Asia/Dhaka", weekends: false });

/** In the sidebar, make `orgName` the active workspace (a no-op when it already is). */
export async function switchOrg(page: Page, orgName: string) {
  const aside = page.getByRole("complementary");
  const toggle = aside.getByRole("button").first();
  await expect(toggle).toBeVisible();
  if ((await toggle.innerText()).includes(orgName)) return;
  await toggle.click();
  await aside.getByRole("button", { name: new RegExp(orgName) }).click();
}

/* ---- integrations (rows 112, 116) ---- */

export type Integration = { provider: string; label: string; configured: boolean; requiredEnv: string[]; status: string; accountEmail: string | null; accountName: string | null; connectedBy: { id: string; name: string } | null; connectedAt: string | null; lastCheckedAt: string | null; lastError: string | null };
export type Service = { id: string; label: string; status: string; detail: string; lastCheckedAt: string | null; lastError: string | null; canCheck: boolean };
export const integrationsOf = async (api: APIRequestContext) => json<Integration[]>(await api.get("integrations"), "integrations");
export const healthOf = async (api: APIRequestContext) => json<{ providers: Integration[]; services: Service[] }>(await api.get("integrations/health"), "integration health");
export const providerOf = (list: Integration[], provider: string) => list.find((p) => p.provider === provider)!;

/**
 * ARRANGEMENT: a connected-looking integrations row. The real connect needs a Google / Dropbox consent screen, which the local stack cannot show.
 * The token columns are left empty or hold text that is NOT a sealed blob (the service's `open()` cannot read it), so no code path ever has a token to send to a real provider:
 * a health check on a row without a usable token fails locally ("expired: no refresh token") before any network call.
 */
export async function plantIntegration(orgId: string, provider: "google_drive" | "dropbox", o: { status?: string; email?: string | null; name?: string | null; connectedById?: string | null; lastError?: string | null; checkedAt?: Date | null; accessToken?: string | null; refreshToken?: string | null } = {}) {
  await withSql((sql) => sql`
    insert into integrations (organization_id, provider, status, account_email, account_name, access_token, refresh_token, connected_by_id, connected_at, last_checked_at, last_error)
    values (${orgId}, ${provider}, ${o.status ?? "connected"}, ${o.email ?? null}, ${o.name ?? null}, ${o.accessToken ?? null}, ${o.refreshToken ?? null}, ${o.connectedById ?? null}, now(), ${o.checkedAt ?? null}, ${o.lastError ?? null})
    on conflict (organization_id, provider) do update set status = excluded.status, account_email = excluded.account_email, account_name = excluded.account_name, access_token = excluded.access_token, refresh_token = excluded.refresh_token, connected_by_id = excluded.connected_by_id, connected_at = excluded.connected_at, last_checked_at = excluded.last_checked_at, last_error = excluded.last_error`);
}

/** The audit log as GET /audit returns it. */
export type AuditEntry = { id: string; action: string; entityType: string; entityId: string; label: string | null; createdAt: string; actor: { id: string; name: string } | null; changes: { field: string; from: unknown; to: unknown }[] };
export const auditOf = async (api: APIRequestContext, query = "") => json<{ entries: AuditEntry[]; nextCursor: string | null }>(await api.get(`audit${query ? `?${query}` : ""}`), "audit");

/* ---------------- batch 12c: export, import, files, CSV, automations (rows 117, 124, 126, 127, 153, 155) ---------------- */

/** Unzip a ZIP held in memory with Node's zlib only (stored and deflated entries): entry name -> contents. Reads the central directory, so the sizes are the archive's own. */
export function unzip(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let end = -1;
  for (let i = buf.length - 22; i >= 0; i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error("not a ZIP: no end-of-central-directory record");
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("bad central directory entry");
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(dataStart, dataStart + size);
    out.set(name, method === 8 ? inflateRawSync(raw) : Buffer.from(raw));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** RFC-4180 reader that keeps every cell as written (no trimming; a leading BOM is dropped). Rows are arrays of cells. */
export function csvRows(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const rows: string[][] = [];
  let field = "";
  let row: string[] = [];
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"') { if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false; } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\r") { /* CRLF: the \n ends the row */ }
    else if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}
/** A CSV as header + one object per row. */
export function csvTable(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const [headers = [], ...rest] = csvRows(text);
  return { headers, rows: rest.map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ""]))) };
}

/** A GET that never throws on a non-2xx and returns the raw bytes with the response headers. */
export async function getBytes(api: APIRequestContext, p: string) {
  const res = await api.get(p);
  return { status: res.status(), headers: res.headers(), bytes: await res.body() };
}

/** Click the page's "Export CSV" button; returns the file's name and raw bytes, plus every /api request the page made from the click until the download had arrived. */
export async function exportCsv(page: Page) {
  const apiCalls: string[] = [];
  const onRequest = (r: { url(): string; method(): string }) => { if (new URL(r.url()).pathname.startsWith("/api/")) apiCalls.push(`${r.method()} ${new URL(r.url()).pathname}`); };
  const button = page.getByTestId("export-csv");
  await expect(button).toBeEnabled();
  const label = (await button.innerText()).trim();
  const downloadP = page.waitForEvent("download");
  page.on("request", onRequest);
  await button.click();
  const dl = await downloadP;
  page.off("request", onRequest);
  const { readFileSync } = await import("node:fs");
  const raw = readFileSync((await dl.path())!);
  return { label, name: dl.suggestedFilename(), raw, text: raw.toString("utf8"), apiCalls };
}

/* ---- automations (rows 153, 155) ---- */

export type RuleBody = { name: string; ownerId?: string; projectId?: string | null; enabled?: boolean; trigger: { type: string; toName?: string | null }; actions: Record<string, unknown>[] };
export type Rule = { id: string; name: string; enabled: boolean; owner: { id: string; name: string }; trigger: { type: string; toName?: string | null }; actions: unknown[]; runs: number; failures: number; lastError: string | null; runLog: { id: string; entityType: string; entityId: string; entityLabel: string | null; status: string; summary: string[]; error: string | null }[] };
export const mkRule = async (api: APIRequestContext, body: RuleBody) => json<Rule>(await api.post("automations", { data: body }), `create rule ${body.name}`);
export const ruleOf = async (api: APIRequestContext, id: string) => json<Rule>(await api.get(`automations/${id}`), "rule");
/** Wait until the rule's run log has `n` entries (rules run as a side effect of the request that fired them, a moment after its response). */
export async function runsReach(api: APIRequestContext, id: string, n: number, timeout = 15_000) {
  await expect.poll(async () => (await ruleOf(api, id)).runLog.length, { timeout, message: `rule ${id} reaches ${n} run(s)` }).toBe(n);
  return ruleOf(api, id);
}
/** A custom status in a space (e.g. 'Verify'). */
export const mkStatus = async (api: APIRequestContext, spaceId: string, name: string, category: "not_started" | "active" | "done" | "closed" = "active") => json<{ id: string; name: string }>(await api.post(`spaces/${spaceId}/statuses`, { data: { name, category } }), `status ${name}`);
export type ActivityRow = { id: string; action: string; actor: { id: string; name: string } | null; changes: { field: string; from: unknown; to: unknown }[]; rule?: { id: string; name: string } | null };
export async function taskActivity(api: APIRequestContext, taskId: string): Promise<ActivityRow[]> {
  const r = await activityOf(api, taskId);
  return (Array.isArray(r) ? r : (r.entries ?? [])) as ActivityRow[];
}
