/**
 * Helpers shared by the phase 3a specs (timesheets and leave). Not a spec file.
 * Built on tests/1a/*-helpers.ts, tests/1b/helpers.ts and tests/1b/c-helpers.ts; nothing there changes.
 *
 * Dates: the cases are written around the week of Mon 21 Sep 2026. Every browser here runs with its clock pinned to FIXED_NOW (Wed 23 Sep 2026, 12:00 UTC)
 * in the UTC time zone, so "this week" on the Timesheets page is 21-27 Sep on any run date. Only the no-argument `new Date()` is pinned (Date.now stays real,
 * which is what token expiry uses). The API server keeps its real clock; it never rejects a past week, so the week itself needs no server pin.
 * The server formats dates with the machine zone (the harness API has no TZ set): "9/21/2026" holds for any zone at or east of UTC.
 */
import { expect, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import { WEB_URL } from "../../src/stack-env.js";
import { uiSignIn, type Account } from "../1a/auth-helpers.js";
import { addDays, addMembership, approveWeek, isoDay, logTime, mondayOf } from "../1b/c-helpers.js";
import { ctxFor, json, project, withSql, workspace, type Ws } from "../1b/helpers.js";

export { addDays, addMembership, approveWeek, ctxFor, isoDay, json, logTime, mondayOf, project, withSql, workspace, expect };
export type { Account, Ws };

/** Wed 23 Sep 2026 12:00 UTC: the pinned "now" of every browser here. */
export const FIXED_NOW = "2026-09-23T12:00:00.000Z";
/** Monday of the case's week (21-27 Sep 2026) and of the one before it (14-20 Sep). */
export const WEEK = new Date("2026-09-21T00:00:00.000Z");
export const PREV_WEEK = new Date("2026-09-14T00:00:00.000Z");
/** The server's `toLocaleDateString()` of WEEK (machine zone at or east of UTC) and the case's own text for it. */
export const WEEK_LABEL = "9/21/2026";
export const day = (monday: Date, i: number) => isoDay(addDays(monday, i));

export async function pinAt(page: Page, iso: string) {
  await page.addInitScript((fixed: number) => {
    const Real = Date;
    const offset = fixed - Real.now();
    class PinnedDate extends Real {
      constructor(...args: any[]) {
        if (args.length === 0) super(Real.now() + offset);
        else super(...(args as [any]));
      }
    }
    (window as any).Date = PinnedDate;
  }, new Date(iso).getTime());
}

export type SignInOpts = { pin?: string | false; timezoneId?: string; locale?: string; viewport?: { width: number; height: number }; hasTouch?: boolean };
/** Real sign-in through the form in its own context (the caller closes `ctx`). Default: clock pinned to FIXED_NOW, UTC, en-US. */
export async function signedInFixed(browser: Browser, acct: Account, opts: SignInOpts = {}) {
  const ctx = await browser.newContext({ baseURL: WEB_URL, timezoneId: opts.timezoneId ?? "UTC", locale: opts.locale ?? "en-US", ...(opts.viewport ? { viewport: opts.viewport } : {}), ...(opts.hasTouch ? { hasTouch: true } : {}) });
  const page = await ctx.newPage();
  if (opts.pin !== false) await pinAt(page, opts.pin ?? FIXED_NOW);
  await uiSignIn(page, acct.email, acct.password);
  return { page, ctx };
}

/** The error message of a refused call (NestJS puts it in `message`). */
export async function msg(res: { json(): Promise<any> }): Promise<string> {
  const b = (await res.json()) as { message?: string | string[] };
  return Array.isArray(b.message) ? b.message.join("; ") : (b.message ?? "");
}

/** A response/request matcher for page.waitForResponse (exact pathname under /api, plus method). */
export const apiCall = (p: string | RegExp, method: string) => (r: { url(): string; request(): { method(): string } }) => {
  const pathname = new URL(r.url()).pathname.replace(/^\/api\//, "");
  return r.request().method() === method && (typeof p === "string" ? pathname === p : p.test(pathname));
};

export type Code = { id: string; name: string; color: string; archived: boolean };
/** GET /time/codes (seeds the five defaults on first call). Returns name -> code. */
export async function codesOf(api: APIRequestContext, includeArchived = false): Promise<Record<string, Code>> {
  const rows = await json<Code[]>(await api.get(`time/codes${includeArchived ? "?includeArchived=true" : ""}`), "time codes");
  return Object.fromEntries(rows.map((c) => [c.name, c]));
}

/** PUT one grid cell (a helper call: `ok()` asserted). */
export async function cell(api: APIRequestContext, projectId: string, date: string, hours: number, extra: Record<string, unknown> = {}) {
  return json(await api.put("time/timesheet", { data: { projectId, date, hours, ...extra } }), `set cell ${date} ${hours}h`);
}
/** `hours` on each of the first `days` days of the week, on one project (8h x 5 = a full week). */
export async function fillWeek(api: APIRequestContext, projectId: string, monday: Date, hours: number, days = 5, extra: Record<string, unknown> = {}) {
  for (let i = 0; i < days; i++) await cell(api, projectId, day(monday, i), hours, extra);
}

export type Submission = { id: string; userId: string; status: string; approverId: string | null; totalSeconds: number; weekStart: string; note: string | null; decidedById: string | null; decidedAt: string | null };
/** POST /time/timesheet/submit for the week of `monday` (a helper call). */
export async function submitWeek(api: APIRequestContext, monday: Date, approverId?: string): Promise<Submission> {
  return json<Submission>(await api.post("time/timesheet/submit", { data: { week: monday.toISOString(), ...(approverId ? { approverId } : {}) } }), "submit week");
}
export const decide = async (api: APIRequestContext, id: string, approve: boolean, note?: string) =>
  json<Submission>(await api.post(`time/timesheet/submissions/${id}/decision`, { data: { approve, ...(note ? { note } : {}) } }), approve ? "approve week" : "reject week");

export type Sheet = { userId: string; weekStart: string; rows: { projectId: string; projectName: string; taskId: string | null; hours: number[]; total: number }[]; totals: number[]; grandTotal: number; expectedHours: number; submission: (Submission & { decidedBy?: { id: string; name: string } | null }) | null };
export async function sheetOf(api: APIRequestContext, monday: Date, userId?: string) {
  return json<Sheet>(await api.get(`time/timesheet?week=${monday.toISOString()}${userId ? `&userId=${userId}` : ""}`), "timesheet");
}
export type Ev = { id: string; kind: string; note: string | null; actor: { id: string; name: string } | null };
export const eventsOf = async (api: APIRequestContext, id: string) => json<Ev[]>(await api.get(`time/timesheet/submissions/${id}/events`), "timesheet events");

export type Card = { id: string; verb: string; title: string; body: string | null; entityType: string; entityId: string; readAt: string | null; data: { approval?: { kind: string; status: string; note?: string | null; decidedById?: string }; link?: string; weekStart?: string } | null };
export const inboxOf = async (api: APIRequestContext, tab = "all") => json<Card[]>(await api.get(`notifications?tab=${tab}`), `inbox ${tab}`);
export const cardsFor = async (api: APIRequestContext, entityId: string, tab = "all") => (await inboxOf(api, tab)).filter((n) => n.entityId === entityId);
export const unreadCount = async (api: APIRequestContext) => (await json<{ count: number; approvals: number }>(await api.get("notifications/unread-count"), "unread-count"));

/** The Home link in the sidebar carries the unread badge. */
export const homeBadge = (page: Page) => page.getByRole("link", { name: /^Home/ });
export const tabButton = (page: Page, label: string) => page.getByRole("button", { name: new RegExp(`^${label}\\b`) });
export const rowOnPage = (page: Page, title: string | RegExp) => page.getByRole("listitem").filter({ hasText: title });

export type Entry = { id: string; userId: string; projectId: string; source: string; billable: boolean; startedAt: string; endedAt: string | null; durationSeconds: number; description: string | null; project: { id: string; name: string } };
export const entriesOf = async (api: APIRequestContext, userId: string, q = "") => json<Entry[]>(await api.get(`time/entries?userId=${userId}${q}`), "entries");

/** Monday 00:00 UTC of the week containing the server's real "now" (only for paths that stamp the server clock, i.e. the timer). */
export const realWeek = () => mondayOf(new Date());

/** The run's own calendar day (UTC) at 12:00 UTC: for the quick-log page, whose "recent" list asks the server for the last 14 days of the REAL clock, so its pinned "today" must be near the real one. */
export const pinToday = () => `${isoDay(new Date())}T12:00:00.000Z`;
/** A 375x812 phone: touch, one column. */
export const PHONE = { viewport: { width: 375, height: 812 }, hasTouch: true } as const;
