/**
 * Helpers shared by the phase 4a specs (dashboards: milestone timeline, team workload, pending approvals, stage progress, milestone alerts). Not a spec file.
 * Built on tests/3a/helpers.ts, tests/2c/helpers.ts and tests/1b/helpers.ts; nothing there changes.
 *
 * Dates: the dashboard widgets and the timeline read `Date.now()` (the pin used by these suites only moves the no-argument `new Date()`), and the API keeps its real
 * clock, so everything date-sensitive here is chosen RELATIVE to the run's own UTC day (never a fixed calendar date). Browsers run in UTC / en-US with the clock pinned
 * to the run's own day at 12:00 UTC. Workload weeks are the real current week (Monday 00:00 UTC, the product's one definition of a week).
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { setTaskCategory, mkMilestone, mkStages } from "../2c/helpers.js";
import { WEEK_LABEL, day, FIXED_NOW, rowOnPage, addDays, addMembership, apiCall, cardsFor, cell, codesOf, ctxFor, decide, entriesOf, eventsOf, fillWeek, inboxOf, isoDay, json, logTime, mondayOf, msg, pinToday, PREV_WEEK, project, sheetOf, signedInFixed, submitWeek, WEEK, withSql, workspace, type Account, type Ws } from "../3a/helpers.js";

export { WEEK_LABEL, day, FIXED_NOW, rowOnPage, addDays, addMembership, apiCall, cardsFor, cell, codesOf, ctxFor, decide, entriesOf, eventsOf, expect, fillWeek, inboxOf, isoDay, json, logTime, mkMilestone, mkStages, mondayOf, msg, PREV_WEEK, project, setTaskCategory, sheetOf, submitWeek, WEEK, withSql, workspace };
export type { Account, Ws };

export const DAY_MS = 86_400_000;
export const MESSAGE_403_ADMIN = "Requires role: owner or admin";
export const MESSAGE_403_ROLE = "Requires role: owner or admin or member";
export const POST_DRIFT = "POST answers 201 where the case says 200 (NestJS default, no @HttpCode).";

/** The run's own UTC calendar day, `offset` days from today (YYYY-MM-DD). */
export const utcDay = (offset = 0) => isoDay(new Date(Date.now() + offset * DAY_MS));
export const midnight = (day: string) => `${day}T00:00:00.000Z`;
/** "Dec 6": what the web prints for a date in UTC / en-US (month short, day numeric). */
export const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
/** Monday 00:00 UTC of the real current week. */
export const thisMonday = () => mondayOf(new Date());
/** Hours to one decimal from whole seconds, half rounded up, in integer arithmetic (7.05h -> 7.1). */
export const hours1 = (seconds: number) => Math.floor((seconds * 10 + 1800) / 3600) / 10;

/** Real sign-in in a UTC / en-US context whose `new Date()` is pinned to the run's own day at 12:00 UTC. */
export const signedIn = (browser: Parameters<typeof signedInFixed>[0], acct: Account) => signedInFixed(browser, acct, { pin: pinToday() });

export const banner = (page: Page) => page.getByTestId("at-risk-milestones");
export const workload = (page: Page) => page.getByTestId("team-workload");
export const approvals = (page: Page) => page.getByTestId("pending-approvals");
export const timeline = (page: Page) => page.getByTestId("milestone-timeline");

export type AtRisk = { days: number; items: { id: string; name: string; targetDate: string; daysLeft: number; openTasks: number; totalTasks: number; project: { id: string; name: string; color: string | null }; leadId: string | null; createdById: string | null }[] };
export const atRiskOf = async (api: APIRequestContext) => json<AtRisk>(await api.get("milestones/at-risk"), "at-risk milestones");
export const riskDaysOf = async (api: APIRequestContext) => (await json<{ days: number }>(await api.get("milestones/risk-settings"), "risk settings")).days;

export type Milestone = { id: string; name: string; targetDate: string | null; reachedAt: string | null; clientVisible: boolean; atRisk?: boolean; progress: { total: number; done: number } };
export const milestonesOf = async (api: APIRequestContext, projectId: string) => json<Milestone[]>(await api.get(`projects/${projectId}/milestones`), "milestones");

/** A task linked to a milestone (a helper call: `ok()` asserted). */
export async function linkedTask(api: APIRequestContext, listId: string, title: string, milestoneId: string) {
  return json<{ id: string }>(await api.post("tasks", { data: { listId, title, milestoneId } }), `task ${title}`);
}

export type StageRow = { id: string; name: string; progressPct: number; progressNote: string | null; progressSetAt: string | null; progressSetBy: { id: string; name: string } | null };
export const stagesOf = async (api: APIRequestContext, projectId: string) => json<StageRow[]>(await api.get(`projects/${projectId}/stages`), "stages");
export const stageById = async (api: APIRequestContext, projectId: string, id: string) => {
  const s = (await stagesOf(api, projectId)).find((x) => x.id === id);
  expect(s, `stage ${id}`).toBeTruthy();
  return s!;
};
export type ProgressEvent = { id: string; fromPct: number; toPct: number; note: string | null; createdAt: string; actor: { id: string; name: string } | null };
export const progressEventsOf = async (api: APIRequestContext, stageId: string) => json<ProgressEvent[]>(await api.get(`stages/${stageId}/progress`), "stage progress history");
export const stageActivityOf = async (api: APIRequestContext, stageId: string) => json<{ entries?: unknown[] } | unknown[]>(await api.get(`stages/${stageId}/activity`), "stage activity");
/** A stage with a given hand-set percent (a helper call, made by the workspace owner). */
export async function stageAt(api: APIRequestContext, projectId: string, name: string, pct = 0) {
  const [st] = await mkStages(api, projectId, [name]);
  if (pct > 0) await json(await api.patch(`stages/${st!.id}/progress`, { data: { pct } }), `stage ${name} to ${pct}%`);
  return st!;
}

export type Pending = { id: string; userId: string; user: { id: string; name: string }; weekStart: string; totalSeconds: number; expectedHours: number; approverId: string | null };
export const pendingOf = async (api: APIRequestContext) => json<Pending[]>(await api.get("time/timesheet/pending"), "pending timesheets");

export type Workload = { weekStart: string; people: { userId: string; name: string; expected: number; projectHours: number; internalHours: number; leaveHours: number; totalHours: number; projects: { id: string; name: string; hours: number }[] }[] };
export const workloadOf = async (api: APIRequestContext, qs = "") => json<Workload>(await api.get(`time/workload${qs}`), "workload");

/** Log `seconds` on `projectId` at 09:00 UTC on `dayIndex` (0 = Monday) of the real current week, as `api`'s user. */
export async function logThisWeek(api: APIRequestContext, projectId: string, seconds: number, dayIndex = 0, extra: Record<string, unknown> = {}) {
  const at = new Date(thisMonday().getTime() + dayIndex * DAY_MS + 9 * 3_600_000);
  return logTime(api, projectId, at, seconds, extra);
}

/** The person list of the workload widget (the footer is not a list item). */
export const workloadRows = (page: Page) => workload(page).getByRole("listitem");

/** For a user who belongs to two workspaces: the web keeps the first one after sign-in, so store the wanted workspace and reload. */
export async function useWorkspace(page: Page, orgId: string) {
  // Wait for the signed-in shell first: until /auth/me has answered, the app may still write its own default
  // workspace over ours (TC-103-10 then opened the other workspace, 1 run in 2).
  await expect(page.getByRole("link", { name: "Dashboards", exact: true })).toBeVisible({ timeout: 15_000 });
  await page.evaluate((id: string) => localStorage.setItem("pm:activeOrgId", id), orgId);
  await page.reload();
  await expect(page.getByRole("link", { name: "Dashboards", exact: true })).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => localStorage.getItem("pm:activeOrgId")), { message: "the wanted workspace stuck" }).toBe(orgId);
}

/** Open Dashboards through the sidebar link. */
export async function openDashboards(page: Page) {
  await page.getByRole("link", { name: "Dashboards", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
}

/** ARRANGEMENT: a time entry written straight to the table (a guest cannot log time, and an archived entry has no API). */
export async function insertEntry(orgId: string, userId: string, projectId: string, startedAt: Date, seconds: number, extra: { source?: string; archived?: boolean } = {}) {
  await withSql(
    (sql) => sql`insert into time_entries (organization_id, user_id, project_id, started_at, ended_at, duration_seconds, billable, source, archived_at)
      values (${orgId}, ${userId}, ${projectId}, ${startedAt}, ${new Date(startedAt.getTime() + seconds * 1000)}, ${seconds}, false, ${extra.source ?? "manual"}, ${extra.archived ? new Date() : null})`,
  );
}
