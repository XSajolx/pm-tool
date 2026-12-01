import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ADMIN, json, msg, project, setTaskCategory, workspace, type Ws } from "./helpers.js";
import { invoice, makeInternal, signedInClock } from "./helpers-11b.js";
import { mkDeal } from "../2c/helpers.js";

type Kpis = { backlog: { activeProjects: number; contractedValue: number; invoicedSoFar: number; remainingValue: number; openTasks: number; overdueTasks: number }; wip: { total: number; hours: number; projects: number }; receivables: { outstanding: number; overdue: number }; utilization: unknown; pipeline: { openDeals: number; value: number; weighted: number }; profitability: { revenueYtd: number; marginYtd: number; marginPct: number | null } };
const kpisOf = async (api: APIRequestContext) => json<Kpis>(await api.get("finance/reports/kpis"), "kpis");
/** The snapshot compared before/after: the as-of stamp and the this-month utilization window move with the clock, nothing else does. */
const stable = (k: Kpis) => ({ ...k, asOf: null, utilization: null });
const tile = (page: Page, label: string | RegExp) => page.getByTestId("kpis").getByRole("button").filter({ hasText: label });

async function openKpis(browser: Parameters<typeof signedInClock>[0], acct: Parameters<typeof signedInClock>[1]) {
  const { page, ctx } = await signedInClock(browser, acct);
  await page.goto("/finance/reports");
  await expect(page.getByTestId("kpis")).toBeVisible();
  await expect(page.getByTestId("kpis").getByText("Loading…")).toHaveCount(0);
  return { page, ctx };
}
const task = async (api: APIRequestContext, listId: string, title: string, dueDate?: string) =>
  json<{ id: string }>(await api.post("tasks", { data: { listId, title, ...(dueDate ? { dueDate } : {}) } }), `task ${title}`);
const PAST = "2020-03-02T00:00:00.000Z";
const FUTURE = "2099-03-02T00:00:00.000Z";

test("TC-146-01 Backlog = active project budgets minus issued invoices", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sakif'). Money is printed with the currency symbol ('$7,000.00'); the case writes '7,000.00'. The internal kind of 'Ops' is set in the database (no API sets a project kind). Extra controls beyond the case: a draft invoice (999) on Riverside and an issued invoice (3,000) on the completed 'Old Site' are not counted; one Riverside invoice is paid and one only sent (both count as issued).");
  const ws = await workspace(baseline.orgA.id, "Backlog Co", "Sakif");
  const river = await project(ws, "Riverside", [], { budgetAmount: 20000 });
  const seoul = await project(ws, "Seoul Launch", [], { budgetAmount: 5000 });
  const ops = await project(ws, "Ops", [], { budgetAmount: 9000 });
  const old = await project(ws, "Old Site", [], { budgetAmount: 8000 });
  await makeInternal(ops.id);
  await json(await ws.ownerApi.patch(`projects/${old.id}`, { data: { status: "completed" } }), "complete Old Site");
  await invoice(ws.ownerApi, { amount: 7000, issueDate: "2026-09-01", projectId: river.id, paidAt: "2026-09-02" });
  await invoice(ws.ownerApi, { amount: 5000, issueDate: "2026-09-02", projectId: river.id });
  await invoice(ws.ownerApi, { amount: 999, issueDate: "2026-09-03", projectId: river.id, send: false });
  await invoice(ws.ownerApi, { amount: 6000, issueDate: "2026-09-04", projectId: seoul.id });
  await invoice(ws.ownerApi, { amount: 3000, issueDate: "2026-09-05", projectId: old.id });

  const { page, ctx } = await openKpis(browser, ws.owner);
  const t = tile(page, "Backlog (contracted, not yet invoiced)");
  await expect(t).toHaveCount(1);
  await expect(t).toContainText("$7,000.00");
  await expect(t).toContainText("2 active projects · $25,000.00 budgets, $18,000.00 invoiced");
  const k = await kpisOf(ws.ownerApi);
  expect(k.backlog).toMatchObject({ activeProjects: 2, contractedValue: 25000, invoicedSoFar: 18000, remainingValue: 7000 });
  // the floor at 0: once more is invoiced than the budgets hold, the backlog stays 0 (never negative)
  await invoice(ws.ownerApi, { amount: 9000, issueDate: "2026-09-06", projectId: river.id });
  expect((await kpisOf(ws.ownerApi)).backlog).toMatchObject({ contractedValue: 25000, invoicedSoFar: 27000, remainingValue: 0 });
  await ctx.close();
});

test("TC-146-02 Open and overdue task counts", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace; 'past' due dates are in 2020 and 'not overdue' ones in 2099 so the run day cannot change the verdict. The 'red tone' of the case sits on the tile's VALUE (the Tile 'tone' prop colours the number); the hint '2 overdue' itself is the muted hint colour. The tile and the API agree with the inserted rows.");
  const ws = await workspace(baseline.orgA.id, "Tasks KPI Co", "Sakif");
  const p = await project(ws, "Riverside");
  const base = await kpisOf(ws.ownerApi);
  for (const [title, due] of [["Open past 1", PAST], ["Open past 2", PAST], ["Open future", FUTURE], ["Open no date", undefined], ["Open future 2", FUTURE]] as const) await task(ws.ownerApi, p.listId, title, due);
  for (const [i, due] of [[1, PAST], [2, undefined], [3, FUTURE]] as const) {
    const t = await task(ws.ownerApi, p.listId, `Done ${i}`, due);
    await setTaskCategory(ws.ownerApi, p.spaceId, t.id, "done");
  }
  const archived = await task(ws.ownerApi, p.listId, "Archived open", PAST);
  await json(await ws.ownerApi.delete(`tasks/${archived.id}`), "archive task");

  const { page, ctx } = await openKpis(browser, ws.owner);
  const t = tile(page, "Open tasks");
  await expect(t).toHaveCount(1);
  await expect(t.getByText(String(base.backlog.openTasks + 5), { exact: true })).toBeVisible();
  await expect(t.getByText(`${base.backlog.overdueTasks + 2} overdue`, { exact: true })).toBeVisible();
  await expect(t.getByText(String(base.backlog.openTasks + 5), { exact: true })).toHaveCSS("color", "rgb(185, 28, 28)"); // text-red-700 on the value
  const k = await kpisOf(ws.ownerApi);
  expect(k.backlog.openTasks).toBe(base.backlog.openTasks + 5);
  expect(k.backlog.overdueTasks).toBe(base.backlog.overdueTasks + 2);
  await ctx.close();
});

test("TC-146-09 Member is denied the dashboard", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace with a plain member 'Rafi'; control: the owner opens the same page and sees the tiles; the owner's KPI answer is read back unchanged.");
  const ws = await workspace(baseline.orgA.id, "KPI RBAC Co", "Sakif");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [], { budgetAmount: 1000 });
  await task(ws.ownerApi, p.listId, "Some task", PAST);
  const before = await kpisOf(ws.ownerApi);
  const { page, ctx } = await signedInClock(browser, rafi.acct);
  await page.goto("/finance/reports");
  await expect(page.getByText("Reports are for owners and admins.", { exact: true })).toBeVisible();
  await expect(page.getByTestId("kpis")).toHaveCount(0);
  await expect(page.getByText("Backlog (contracted, not yet invoiced)")).toHaveCount(0);
  await expect(page.getByText("Open tasks", { exact: true })).toHaveCount(0);
  const denied = await rafi.api.get("finance/reports/kpis");
  expect(denied.status()).toBe(403);
  expect(await msg(denied)).toBe(MESSAGE_403_ADMIN);
  expect(await denied.text()).not.toContain("backlog");
  // control (an admin sees it) and read-back (nothing changed)
  const owner = await openKpis(browser, ws.owner);
  await expect(tile(owner.page, "Open tasks")).toContainText(String(before.backlog.openTasks));
  const after = await kpisOf(ws.ownerApi);
  expect(stable(after)).toEqual(stable(before));
  await owner.ctx.close();
  await ctx.close();
});

/** Org-specific rows: a client project with a budget and an issued invoice, tasks (some overdue), an open deal. */
async function org(ws: Ws, o: { budget: number; invoice: number; tasks: number; overdue: number; deal: number }) {
  const p = await project(ws, "Main project", [], { budgetAmount: o.budget });
  await invoice(ws.ownerApi, { amount: o.invoice, issueDate: "2026-09-02", projectId: p.id });
  for (let i = 0; i < o.tasks; i++) await task(ws.ownerApi, p.listId, `Task ${i}`, i < o.overdue ? PAST : FUTURE);
  const deal = await mkDeal(ws.ownerApi, "Open deal", { value: o.deal });
  return { p, deal };
}

test("TC-146-10 Cross-organization isolation", async ({ browser, baseline, caseDrift }) => {
  caseDrift("two throwaway workspaces stand for Org A and Org B. 'Compare each tile with Org A detailed reports': the Receivables, WIP and Revenue YTD tiles are compared with GET receivables / wip / profitability of Org A, Backlog / Open tasks / Pipeline with the inserted rows. The Billable-utilization tile (this month, depends on the run day) is excluded from the before/after equality; no time is logged in either workspace.");
  const A = await workspace(baseline.orgA.id, "KPI Tenant A Co", "Sakif");
  const B = await workspace(baseline.orgA.id, "KPI Tenant B Co", "Omar");
  const a = await org(A, { budget: 10000, invoice: 4000, tasks: 2, overdue: 1, deal: 3000 });
  const aBase = await kpisOf(A.ownerApi);
  const aOnly = stable(aBase);
  expect(aBase.backlog).toMatchObject({ activeProjects: 1, contractedValue: 10000, invoicedSoFar: 4000, remainingValue: 6000 });
  // Org B's rows: bigger everywhere
  await org(B, { budget: 90000, invoice: 20000, tasks: 4, overdue: 3, deal: 50000 });
  const bK = await kpisOf(B.ownerApi);
  expect(bK.backlog).toMatchObject({ contractedValue: 90000, invoicedSoFar: 20000, remainingValue: 70000 }); // positive control: Org B's own numbers are different
  expect(bK.pipeline.value).toBe(50000);

  const { page, ctx } = await openKpis(browser, A.owner);
  const k = await kpisOf(A.ownerApi);
  expect(stable(k)).toEqual(aOnly); // nothing of Org B's rows moved any number
  const ar = await json<{ totals: { total: number }; overdue: number }>(await A.ownerApi.get("finance/reports/receivables"), "receivables");
  const wip = await json<{ totals: { total: number; hours: number } }>(await A.ownerApi.get("finance/reports/wip"), "wip");
  const year = new Date().getUTCFullYear();
  const prof = await json<{ totals: { revenue: number; margin: number } }>(await A.ownerApi.get(`finance/reports/profitability?from=${year}-01-01&to=${new Date().toISOString().slice(0, 10)}`), "profitability");
  expect(k.receivables.outstanding).toBe(ar.totals.total);
  expect(k.wip.total).toBe(wip.totals.total);
  expect(k.profitability.revenueYtd).toBe(prof.totals.revenue);
  expect(k.pipeline).toMatchObject({ openDeals: 1, value: 3000, weighted: Math.round(3000 * a.deal.probability) / 100 });
  expect(k.backlog).toMatchObject({ openTasks: aBase.backlog.openTasks, overdueTasks: aBase.backlog.overdueTasks });
  // the tiles say the same
  await expect(tile(page, "Backlog (contracted, not yet invoiced)")).toContainText("$6,000.00");
  await expect(tile(page, "Backlog (contracted, not yet invoiced)")).toContainText("1 active projects · $10,000.00 budgets, $4,000.00 invoiced");
  await expect(tile(page, "Open tasks")).toContainText("1 overdue");
  await expect(tile(page, "Receivables")).toContainText("$4,000.00");
  await expect(tile(page, "WIP (unbilled, approved)")).toContainText("$0.00");
  await expect(tile(page, "Pipeline")).toContainText("1 open deals worth $3,000.00");
  await expect(tile(page, "Revenue YTD")).toContainText(`$${prof.totals.revenue.toLocaleString("en-US", { minimumFractionDigits: 2 })}`);
  await expect(page.getByTestId("kpis")).not.toContainText("$20,000.00");
  await expect(page.getByTestId("kpis")).not.toContainText("$90,000.00");
  await expect(page.getByTestId("kpis")).not.toContainText("$50,000.00");
  await ctx.close();
});
