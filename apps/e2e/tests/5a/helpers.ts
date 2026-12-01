/**
 * Helpers shared by the phase 5a specs (task templates, bulk actions, recurring tasks, CRM links, stage templates). Not a spec file.
 * Built on tests/4a/helpers.ts (UTC / en-US browsers pinned to the run's own day), tests/2c/helpers.ts (CRM, portal) and tests/1b/helpers.ts; nothing there changes.
 *
 * Every case runs in a throwaway workspace (`workspace()`), so the baseline stays read-only and per-organisation flags (the default stage template) belong to the test.
 * Dates the SERVER derives from its own clock (recurrence) are chosen relative to the run's UTC day, away from any boundary; dates the case fixes in the data
 * (project start dates, due dates read back from offsets) stay literal, because the product computes them from the data and not from the clock.
 */
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { json, makeTask, project, statusesOf, taskById, tasksOfList, activityOf, workspace, withSql, ctxFor, type Ws, type Account } from "../1b/helpers.js";
import { mkMilestone, mkStages, mkCompany, mkContact, stageNamed, mkDeal, refusal, inviteClient, guestProject, openAnon, anonymous, publicCall } from "../2c/helpers.js";
import { apiCall, midnight, utcDay, signedIn, shortDate, DAY_MS } from "../4a/helpers.js";
import { inboxOf, listen, tokenFor, type Notice } from "../2b/helpers.js";
import { addMembership } from "../1b/c-helpers.js";

export { json, makeTask, project, statusesOf, taskById, tasksOfList, activityOf, workspace, withSql, mkMilestone, mkStages, mkCompany, mkContact, stageNamed, mkDeal, refusal, inviteClient, guestProject, openAnon, anonymous, publicCall, apiCall, midnight, utcDay, signedIn, shortDate, DAY_MS, expect };
export { inboxOf, listen, tokenFor, addMembership, ctxFor };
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
