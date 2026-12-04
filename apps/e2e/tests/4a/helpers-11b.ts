/**
 * Helpers for batch 11b of phase 4a (rows 142, 146, 147, 148, 149, 161: capacity and utilization, KPI dashboard, resourcing grid, plan vs logged, P&L).
 * Additive: builds on tests/4a/helpers.ts (and through it on 3a / 2c / 1b); nothing there changes. Not a spec file.
 *
 * Clock: these views derive "today" from `new Date()` (resourcing weeks, P&L "This year"), so the browser clock is pinned with Playwright's page.clock
 * (install + setFixedTime, which fixes both `new Date()` and `Date.now()`). The sign-in happens BEFORE the clock is installed (the session token is dated by the
 * real clock), then the page is reloaded under the pinned clock. Server-side dates are chosen relative to the pinned week (Mon 21 Sep 2026) and never depend on
 * the API's own clock, except the KPI "overdue" count (task due dates are years in the past / future, so the run day cannot change a verdict).
 */
import { expect, type APIRequestContext, type Browser, type Locator, type Page } from "@playwright/test";
import { WEB_URL } from "../../src/stack-env.js";
import { uiSignIn, type Account } from "../1a/auth-helpers.js";
import { inboxOf, json, mkStages, project, withSql, workspace, type Ws } from "./helpers.js";

export const PIN = "2026-09-21T12:00:00.000Z";
export const WEEK5OCT = "2026-10-05";
export const WEEK5OCT_ISO = "2026-10-05T00:00:00.000Z";

/** Real sign-in (UTC, en-US), then the clock is fixed at `iso`; the caller navigates afterwards (a full load picks the clock up). */
export async function signedInClock(browser: Browser, acct: Account, iso = PIN) {
  const ctx = await browser.newContext({ baseURL: WEB_URL, timezoneId: "UTC", locale: "en-US", acceptDownloads: true });
  const page = await ctx.newPage();
  await uiSignIn(page, acct.email, acct.password);
  await page.clock.install({ time: new Date(iso) });
  await page.clock.setFixedTime(new Date(iso));
  return { page, ctx };
}

/** Weekly capacity of a member (owner/admin call; a helper call, `ok()` asserted). */
export const setCapacity = async (api: APIRequestContext, userId: string, hours: number) => json(await api.patch(`time/calendar/members/${userId}`, { data: { weeklyCapacityHours: hours } }), `capacity ${hours}h`);
export const addHoliday = async (api: APIRequestContext, date: string, name: string) => json(await api.post("time/calendar/holidays", { data: { date: `${date}T00:00:00.000Z`, name } }), `holiday ${name}`);

export type Leave = { id: string; status: string; days: number; hoursPerDay: number };
export const requestLeave = async (api: APIRequestContext, startDate: string, endDate: string, hoursPerDay = 8) =>
  json<Leave>(await api.post("time/leave", { data: { kind: "vacation", startDate: `${startDate}T00:00:00.000Z`, endDate: `${endDate}T00:00:00.000Z`, hoursPerDay } }), `leave ${startDate}`);
export const decideLeave = async (api: APIRequestContext, id: string, approve: boolean) => json(await api.post(`time/leave/${id}/decision`, { data: { approve, ...(approve ? {} : { note: "Not this week" }) } }), approve ? "approve leave" : "reject leave");

export type UtilPerson = { userId: string; name: string; capacity: number; holidayHours: number; leaveHours: number; available: number; loggedHours: number; billableHours: number; billableUtilizationPct: number | null; loggedUtilizationPct: number | null };
export type Util = { people: UtilPerson[]; team: { available: number; logged: number; billable: number; capacity: number; billableUtilizationPct: number | null } };
export const utilOf = async (api: APIRequestContext, from: string, to: string) => json<Util>(await api.get(`finance/reports/utilization?from=${from}&to=${to}`), "utilization");
export const personRow = (page: Page, name: string) => page.getByTestId("utilization").getByRole("row").filter({ has: page.getByRole("button", { name, exact: true }) });

/** A CSV line as cells (no quoted commas in these reports' numbers/names used here). */
export const csvRows = (csv: string) => csv.replace(/^﻿/, "").split("\n").map((l) => l.split(","));

/* ---------------- finance arrangement (the finance modules' APIs, used only to set up data) ---------------- */
export type Inv = { id: string; number: string; status: string; total: number };
export async function invoice(api: APIRequestContext, o: { amount: number; issueDate: string; projectId?: string; companyId?: string; title?: string; send?: boolean; paidAt?: string; payAmount?: number }) {
  const inv = await json<Inv>(await api.post("finance/invoices", { data: { title: o.title ?? `Invoice ${o.amount}`, ...(o.projectId ? { projectId: o.projectId } : {}), ...(o.companyId ? { companyId: o.companyId } : {}), taxRate: 0, issueDate: `${o.issueDate}T12:00:00.000Z`, items: [{ description: "Work", quantity: 1, unitPrice: o.amount }] } }), `invoice ${o.amount}`);
  expect(inv.total, "invoice total as inserted").toBe(o.amount);
  if (o.send === false) return inv;
  await json(await api.post(`finance/invoices/${inv.id}/send`), `send invoice ${o.amount}`);
  if (o.paidAt) await json(await api.post(`finance/invoices/${inv.id}/payments`, { data: { amount: o.payAmount ?? o.amount, paidAt: `${o.paidAt}T12:00:00.000Z`, method: "bank_transfer" } }), `pay invoice ${o.amount}`);
  return inv;
}
export const expense = async (api: APIRequestContext, o: { amount: number; date: string; vendor: string; category?: string; kind?: "expense" | "refund"; personal?: boolean; projectId?: string }) =>
  json<{ id: string; approvalStatus: string }>(await api.post("finance/expenses", { data: { amount: o.amount, date: `${o.date}T12:00:00.000Z`, vendor: o.vendor, category: o.category ?? null, kind: o.kind ?? "expense", personal: o.personal ?? false, ...(o.projectId ? { projectId: o.projectId } : {}) } }), `expense ${o.vendor}`);

export type Pnl = { basis: string; totals: { income: number; expenses: number; net: number; margin: number | null; invoices: number; expenseCount: number }; buckets: { key: string; label: string; income: number; expenses: number }[]; categories: { category: string; amount: number; share: number }[]; clients: { name: string; amount: number }[]; projects: { name: string; income: number; expenses: number }[]; vendors: { vendor: string; amount: number }[] };
export const pnlOf = async (api: APIRequestContext, basis: "cash" | "accrual" = "cash", from = "2026-01-01", to = "2026-12-31") => json<Pnl>(await api.get(`finance/reports/pnl?from=${from}&to=${to}&granularity=month&basis=${basis}`), `pnl ${basis}`);

/** ARRANGEMENT: no API sets a project's kind ("internal" projects are made by the product itself). */
export async function makeInternal(projectId: string) {
  await withSql((sql) => sql`update projects set kind = 'internal' where id = ${projectId}`);
}

/* ---------------- resourcing ---------------- */
export type Cell = { weekStart: string; allocated: number; available: number; logged: number; utilization: number; over: boolean; byProject: Record<string, number>; byStage: Record<string, Record<string, number>>; loggedByProject: Record<string, number>; loggedByStage: Record<string, Record<string, number>> };
export type Board = { weeks: string[]; projects: { id: string; name: string; stages: { id: string; name: string }[] }[]; members: { userId: string; name: string; capacity: number; cells: Cell[] }[] };
export const boardOf = async (api: APIRequestContext, from = PIN, weeks = 12) => json<Board>(await api.get(`resourcing?from=${from}&weeks=${weeks}`), "resourcing board");
export const cellOf = (b: Board, userId: string, weekIso = WEEK5OCT_ISO) => {
  const c = b.members.find((m) => m.userId === userId)?.cells.find((x) => x.weekStart === weekIso);
  expect(c, `board cell of ${userId} for ${weekIso}`).toBeTruthy();
  return c!;
};
export const plan = async (api: APIRequestContext, userId: string, projectId: string, stageId: string | null, hours: number, weekStart = WEEK5OCT_ISO) =>
  json<{ ok: boolean }>(await api.put("resourcing/allocations", { data: { userId, projectId, stageId, weekStart, hours } }), `plan ${hours}h`);

/** Over-allocation alerts in `api`'s inbox about `userId`. */
export const overAllocCards = async (api: APIRequestContext, userId: string) => (await inboxOf(api)).filter((n) => n.verb === "over_allocated" && n.entityId === userId);

/** A project and the ids of the named stages. A new project already carries the workspace's default stages (Discovery, Design, Build, QA, Launch); only names it lacks are created. */
export async function projectWithStages(ws: Ws, name: string, stages: string[], team: { acct: Account }[] = [], extra: Record<string, unknown> = {}) {
  const p = await project(ws, name, team, extra);
  const have = await json<{ id: string; name: string }[]>(await ws.ownerApi.get(`projects/${p.id}/stages`), "stages");
  const ids: Record<string, string> = Object.fromEntries(have.map((s) => [s.name, s.id]));
  for (const n of stages) if (!ids[n]) ids[n] = (await mkStages(ws.ownerApi, p.id, [n]))[0]!.id;
  return { ...p, name, stages: ids };
}

/**
 * In the open allocation dialog, set `stage`'s hours inside `project`. Only one project is open at a time (its header ends in ▾, a folded one in ▸) and
 * every project carries the same default stage names, so the project is opened first and the stage input is looked up inside it.
 */
export async function setStageHours(dialog: Locator, project: string, stage: string, hours: number) {
  const header = dialog.getByRole("button", { name: new RegExp(`^${project}`) });
  await expect(header).toHaveCount(1);
  if ((await header.textContent())?.includes("▸")) await header.click();
  await expect(header).toContainText("▾");
  const input = dialog.locator("label").filter({ hasText: new RegExp(`^${stage}`) }).getByRole("spinbutton");
  await expect(input).toHaveCount(1);
  await input.fill(String(hours));
}

export { workspace };
