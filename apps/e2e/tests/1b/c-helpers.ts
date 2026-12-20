/** Helpers for the batch-C specs (rows 71, 72, 77, 87, 88, 90). Not a spec file; nothing in helpers.ts changes. */
import { randomUUID } from "node:crypto";
import type { APIRequestContext, Browser, Page } from "@playwright/test";
import { WEB_URL } from "../../src/stack-env.js";
import { uiSignIn, type Account } from "../1a/auth-helpers.js";
import { json, pinClockAt, runDate, withSql } from "./helpers.js";

export type NotifSeed = {
  orgId: string;
  receiverId: string;
  title: string;
  verb?: string;
  entityType?: string;
  entityId?: string;
  body?: string | null;
  data?: Record<string, unknown> | null;
  triggeredById?: string | null;
  read?: boolean;
  archived?: boolean;
  snoozedTill?: Date | null;
  /** Seconds before now, so list order is deterministic (bigger = older). */
  ageSec?: number;
};

/** ARRANGEMENT: inserts one notification row (the spec's preconditions name rows no product call can create with these exact states/entity types). Returns its id. */
export async function seedNotification(n: NotifSeed): Promise<string> {
  const id = randomUUID();
  const created = new Date(Date.now() - (n.ageSec ?? 0) * 1000);
  await withSql(
    (sql) => sql`insert into notifications (id, organization_id, receiver_id, triggered_by_id, entity_type, entity_id, verb, category, title, body, data, read_at, archived_at, snoozed_till, created_at)
      values (${id}, ${n.orgId}, ${n.receiverId}, ${n.triggeredById ?? null}, ${n.entityType ?? "task"}, ${n.entityId ?? randomUUID()}, ${n.verb ?? "updated"}, 'other', ${n.title}, ${n.body ?? null},
        ${n.data ? sql.json(n.data as never) : null}, ${n.read ? new Date() : null}, ${n.archived ? new Date() : null}, ${n.snoozedTill ?? null}, ${created})`,
  );
  return id;
}

/** Adds an existing user to another workspace (ARRANGEMENT: no API adds an existing user without an invite round trip). */
export async function addMembership(orgId: string, userId: string, role: "owner" | "admin" | "member" | "guest") {
  await withSql((sql) => sql`insert into memberships (organization_id, user_id, role) values (${orgId}, ${userId}, ${role})`);
}

/* ---------------- time tracking (rows 87, 88, 90) ---------------- */

export const DAY = 86_400_000;
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
/** Test workspaces keep the default timezone, which decides their days and weeks (organizations.timezone). */
export const WORKSPACE_TZ = "Asia/Dhaka";
/** The week's Monday (as UTC midnight, how the API keys weeks) containing the calendar day `d` falls on in the workspace's zone. */
export function mondayOf(d: Date): Date {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: WORKSPACE_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  const local = new Date(Date.UTC(+p.year!, +p.month! - 1, +p.day!));
  const day = (local.getUTCDay() + 6) % 7;
  return new Date(local.getTime() - day * 86_400_000);
}
export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY);
/** The run's "today" as the pinned browser sees it, as a UTC calendar day. */
export const pinnedToday = () => isoDay(runDate());

/** Real sign-in in a context with an explicit timezone and locale (dates are displayed), optionally with the browser clock pinned to the run date. */
export async function signedInAt(browser: Browser, acct: Account, opts: { pin?: boolean; timezoneId?: string; locale?: string } = {}): Promise<{ page: Page; ctx: Awaited<ReturnType<Browser["newContext"]>> }> {
  const ctx = await browser.newContext({ baseURL: WEB_URL, timezoneId: opts.timezoneId ?? "UTC", locale: opts.locale ?? "en-US" });
  const page = await ctx.newPage();
  if (opts.pin) await pinClockAt(page);
  await uiSignIn(page, acct.email, acct.password);
  return { page, ctx };
}

export type Entry = { id: string; userId: string; projectId: string; taskId: string | null; source: string; billable: boolean; startedAt: string; endedAt: string | null; durationSeconds: number; running: boolean; description: string | null; stage: { id: string; name: string } | null; task: { id: string; title: string; reference: string | null } | null };

/** A manual entry through the API (POST /time/entries). */
export async function logTime(api: APIRequestContext, projectId: string, startedAt: Date, seconds: number, extra: Record<string, unknown> = {}) {
  return json<Entry>(await api.post("time/entries", { data: { projectId, startedAt: startedAt.toISOString(), durationSeconds: seconds, ...extra } }), "log time");
}

/** ARRANGEMENT: a timer-source entry on a past day (the timer API only starts "now"). Returns its id. */
export async function seedTimerEntry(orgId: string, userId: string, projectId: string, startedAt: Date, seconds: number): Promise<string> {
  const [row] = await withSql((sql) => sql<{ id: string }[]>`insert into time_entries (organization_id, user_id, project_id, started_at, ended_at, duration_seconds, billable, source)
    values (${orgId}, ${userId}, ${projectId}, ${startedAt}, ${new Date(startedAt.getTime() + seconds * 1000)}, ${seconds}, true, 'timer') returning id`);
  return row!.id;
}

/** Submit `userApi`'s week and have `adminApi` approve it (both through the API). Returns the submission id. */
export async function approveWeek(userApi: APIRequestContext, adminApi: APIRequestContext, week: Date): Promise<string> {
  const sub = await json<{ id: string }>(await userApi.post("time/timesheet/submit", { data: { week: week.toISOString() } }), "submit week");
  await json(await adminApi.post(`time/timesheet/submissions/${sub.id}/decision`, { data: { approve: true } }), "approve week");
  return sub.id;
}
