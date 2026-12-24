import type { Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ADMIN, json, msg, project, workspace } from "./helpers.js";
import { expense, invoice, pnlOf, signedInClock } from "./helpers-11b.js";
import { mkCompany } from "../2c/helpers.js";

const openPnl = async (browser: Parameters<typeof signedInClock>[0], acct: Parameters<typeof signedInClock>[1]) => {
  const { page, ctx } = await signedInClock(browser, acct);
  await page.goto("/finance/pnl");
  await expect(page.getByRole("heading", { name: "Profit & Loss" })).toBeVisible();
  await expect(page.getByText("Income vs expenses")).toBeVisible();
  return { page, ctx };
};
const periodRow = (page: Page, label: string) => page.getByRole("row").filter({ hasText: label });
/** A summary tile: the label paragraph's parent (the label text also appears in table headers and the sidebar, so only <p> counts). */
const tile = (page: Page, label: string) => page.getByText(label, { exact: true }).and(page.locator("p")).locator("xpath=..");

/** The data of TC-161-01 (all in 2026; "This year" under the pinned clock is 2026). */
async function cashData(ws: Awaited<ReturnType<typeof workspace>>) {
  await invoice(ws.ownerApi, { amount: 5000, issueDate: "2026-08-30", paidAt: "2026-09-03", title: "INV-1" });
  await invoice(ws.ownerApi, { amount: 2000, issueDate: "2026-09-10", title: "INV-2" });
  await invoice(ws.ownerApi, { amount: 999, issueDate: "2026-09-12", title: "INV-3", send: false });
}

test("TC-161-01 Cash basis dates income by payment", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace; the clock is pinned to Mon 21 Sep 2026, so 'This year' is 2026. Money prints with the symbol ('$5,000.00'). A zero month prints '—' in the By period table. INV-3 is a draft.");
  const ws = await workspace(baseline.orgA.id, "Cash PnL Co", "Sakif");
  await cashData(ws);
  const { page, ctx } = await openPnl(browser, ws.owner);
  await expect(periodRow(page, "Aug 2026").getByRole("cell").nth(1)).toHaveText("—"); // income 0
  await expect(periodRow(page, "Sep 2026").getByRole("cell").nth(1)).toHaveText("$5,000.00");
  await expect(tile(page, "Income received")).toContainText("$5,000.00");
  await expect(tile(page, "Income received")).toContainText("1 invoice");
  await expect(tile(page, "Income received")).not.toContainText("1 invoices");
  const r = await pnlOf(ws.ownerApi, "cash");
  expect(r.totals).toMatchObject({ income: 5000, invoices: 1 });
  expect(r.buckets.find((b) => b.key === "2026-08")!.income).toBe(0);
  expect(r.buckets.find((b) => b.key === "2026-09")!.income).toBe(5000);
  // the accrual view of the same data differs (so the two bases are really told apart): Aug 5,000 / Sep 2,000
  const a = await pnlOf(ws.ownerApi, "accrual");
  expect([a.buckets.find((b) => b.key === "2026-08")!.income, a.buckets.find((b) => b.key === "2026-09")!.income]).toEqual([5000, 2000]);
  await ctx.close();
});

test("TC-161-02 Accrual basis dates income by issue date and excludes non-issued", async ({ browser, baseline, caseDrift }) => {
  caseDrift("TC-161-01's data plus INV-4 (700, issued 1 Sep, voided) and INV-5 (300, issued 5 Sep, sent and then revised: the old version is 'superseded', the new version stays a draft). Money prints with the symbol.");
  const ws = await workspace(baseline.orgA.id, "Accrual PnL Co", "Sakif");
  await cashData(ws);
  const inv4 = await invoice(ws.ownerApi, { amount: 700, issueDate: "2026-09-01", title: "INV-4" });
  await json(await ws.ownerApi.post(`finance/invoices/${inv4.id}/void`, { data: { reason: "Client cancelled" } }), "void INV-4");
  const inv5 = await invoice(ws.ownerApi, { amount: 300, issueDate: "2026-09-05", title: "INV-5" });
  await json(await ws.ownerApi.post(`finance/invoices/${inv5.id}/revise`, { data: { reason: "Scope changed" } }), "revise INV-5");
  expect((await json<{ status: string }>(await ws.ownerApi.get(`finance/invoices/${inv5.id}`), "INV-5")).status).toBe("superseded");
  expect((await json<{ status: string }>(await ws.ownerApi.get(`finance/invoices/${inv4.id}`), "INV-4")).status).toBe("void");

  const { page, ctx } = await openPnl(browser, ws.owner);
  await page.getByRole("button", { name: "accrual", exact: true }).click();
  await expect(tile(page, "Income invoiced")).toBeVisible();
  await expect(periodRow(page, "Aug 2026").getByRole("cell").nth(1)).toHaveText("$5,000.00");
  await expect(periodRow(page, "Sep 2026").getByRole("cell").nth(1)).toHaveText("$2,000.00");
  await expect(tile(page, "Income invoiced")).toContainText("$7,000.00");
  await expect(tile(page, "Income invoiced")).toContainText("2 invoices");
  const r = await pnlOf(ws.ownerApi, "accrual");
  expect(r.totals).toMatchObject({ income: 7000, invoices: 2 });
  // positive control: cash basis of the same workspace still reads 5,000 / 1 invoice
  expect((await pnlOf(ws.ownerApi, "cash")).totals).toMatchObject({ income: 5000, invoices: 1 });
  await ctx.close();
});

test("TC-161-03 Expenses net of refunds, personal and rejected excluded; margin", async ({ browser, baseline, caseDrift, finding }) => {
  finding("The pending (unapproved) 45 Travel expense is counted: Expenses 295.00, Net 705.00, Margin 70.5%, categories Software 250.00 (84.75%) and Travel 45.00 (15.25%), expenseCount 3 instead of 2. ReportsService.pnl() only excludes personal and rejected rows. The case itself notes this and says to log it. Personal (80), rejected (120) and the refund (-50) behave as specified.");
  caseDrift("a throwaway workspace: owner 'Sakif' enters the approved rows (an admin's expense is approved on entry); the pending 45 Travel and the rejected 120 are entered by member 'Rafi' (members' expenses wait for approval), the 120 is then rejected by the owner. Income 1,000 on cash basis (one invoice paid in September). Money prints with the symbol.");
  const ws = await workspace(baseline.orgA.id, "Expense PnL Co", "Sakif");
  const rafi = await ws.add("member", "Rafi");
  await invoice(ws.ownerApi, { amount: 1000, issueDate: "2026-09-02", paidAt: "2026-09-04", title: "INV-1" });
  await expense(ws.ownerApi, { amount: 300, date: "2026-09-12", vendor: "Figma", category: "Software" });
  await expense(ws.ownerApi, { amount: 50, date: "2026-09-13", vendor: "Figma", category: "Software", kind: "refund" });
  await expense(ws.ownerApi, { amount: 80, date: "2026-09-14", vendor: "Gym", category: "Other", personal: true });
  const rejected = await expense(rafi.api, { amount: 120, date: "2026-09-15", vendor: "Taxi Co", category: "Travel" });
  const pending = await expense(rafi.api, { amount: 45, date: "2026-09-16", vendor: "Rail Co", category: "Travel" });
  expect(pending.approvalStatus).toBe("pending");
  await json(await ws.ownerApi.post(`finance/expenses/${rejected.id}/reject`, { data: { note: "Not a business cost" } }), "reject expense");

  const r = await pnlOf(ws.ownerApi, "cash");
  // each excluded kind plus the positive control: personal 80 and rejected 120 are out, the refund is subtracted, Software 300 - 50 is in
  expect(r.categories.find((c) => c.category === "Software")!.amount).toBe(250);
  expect(r.totals.expenses - 45, "everything but the pending Travel row: 300 - 50, no personal, no rejected").toBe(250);
  expect(r.vendors.map((v) => v.vendor)).not.toContain("Gym");
  expect(r.vendors.map((v) => v.vendor)).not.toContain("Taxi Co");

  const { page, ctx } = await openPnl(browser, ws.owner);
  await expect(tile(page, "Income received")).toContainText("$1,000.00");
  expect.soft(r.totals.expenses, "API expenses").toBe(250);
  expect.soft(r.totals.net, "API net").toBe(750);
  expect.soft(r.totals.margin, "API margin").toBe(75);
  expect.soft(r.categories.map((c) => `${c.category}|${c.amount}|${c.share}`), "API categories").toEqual(["Software|250|100"]);
  await expect.soft(tile(page, "Expenses")).toContainText("$250.00");
  const cat = page.getByRole("listitem").filter({ hasText: "Software" });
  await expect.soft(cat).toContainText("$250.00");
  await expect.soft(cat).toContainText("100%");
  await expect.soft(tile(page, "Net profit")).toContainText("$750.00");
  await expect.soft(tile(page, "Net profit").locator("p").nth(1)).toHaveClass(/text-emerald-700/);
  await expect.soft(tile(page, "Margin")).toContainText("75%");
  await ctx.close();
});

test("TC-161-08 Member is denied the P&L", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace with plain member 'Rafi'; control: the owner's page fires the P&L query and both owner calls answer 200 (and the report is read back unchanged).");
  const ws = await workspace(baseline.orgA.id, "PnL RBAC Co", "Sakif");
  const rafi = await ws.add("member", "Rafi");
  await invoice(ws.ownerApi, { amount: 1000, issueDate: "2026-09-02", paidAt: "2026-09-04" });
  const before = await pnlOf(ws.ownerApi);

  const m = await signedInClock(browser, rafi.acct);
  const fired: string[] = [];
  m.page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/finance/reports/pnl")) fired.push(r.url());
  });
  await m.page.goto("/finance/pnl");
  await expect(m.page.getByText("Profit & Loss is visible to owners and admins.", { exact: true })).toBeVisible();
  await expect(m.page.getByText("Income received")).toHaveCount(0);
  await expect(m.page.getByText("Income vs expenses")).toHaveCount(0);
  await m.page.waitForLoadState("networkidle");
  expect(fired, "no P&L query for a member").toEqual([]);
  const a = await rafi.api.get("finance/reports/pnl?from=2026-01-01&to=2026-12-31");
  expect(a.status()).toBe(403);
  expect(await msg(a)).toBe(MESSAGE_403_ADMIN);
  expect(await a.text()).not.toContain("totals");
  const b = await rafi.api.get("finance/reports/pnl.csv?from=2026-01-01&to=2026-12-31");
  expect(b.status()).toBe(403);
  expect(await b.text()).not.toContain("Profit & Loss (");

  // control: the owner's page does fire it, and the owner reads the same figures afterwards
  const o = await signedInClock(browser, ws.owner);
  const ownerFired: string[] = [];
  o.page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/finance/reports/pnl") ownerFired.push(r.url());
  });
  await o.page.goto("/finance/pnl");
  await expect(tile(o.page, "Income received")).toContainText("$1,000.00");
  expect(ownerFired.length).toBeGreaterThan(0);
  expect((await ws.ownerApi.get("finance/reports/pnl.csv?from=2026-01-01&to=2026-12-31")).status()).toBe(200);
  expect(await pnlOf(ws.ownerApi)).toEqual(before);
  await o.ctx.close();
  await m.ctx.close();
});

test("TC-161-09 Cross-organization isolation", async ({ browser, baseline, caseDrift }) => {
  caseDrift("two throwaway workspaces: Org A (client 'Alpha Client', project 'Alpha Work', 800 paid on 5 Sep, expense 100 at 'Alpha Vendor' on that project) and Org B (client 'Beta Client', project 'Beta Work', 9,999 paid on 6 Sep, expense 5,000 at 'Beta Vendor'). 'Compare with Org A ledgers' is done against the inserted rows.");
  const A = await workspace(baseline.orgA.id, "PnL Tenant A Co", "Sakif");
  const B = await workspace(baseline.orgA.id, "PnL Tenant B Co", "Omar");
  const ca = await mkCompany(A.ownerApi, "Alpha Client");
  const pa = await project(A, "Alpha Work");
  await invoice(A.ownerApi, { amount: 800, issueDate: "2026-09-01", paidAt: "2026-09-05", companyId: ca.id, projectId: pa.id });
  await expense(A.ownerApi, { amount: 100, date: "2026-09-07", vendor: "Alpha Vendor", category: "Software", projectId: pa.id });
  const cb = await mkCompany(B.ownerApi, "Beta Client");
  const pb = await project(B, "Beta Work");
  await invoice(B.ownerApi, { amount: 9999, issueDate: "2026-09-02", paidAt: "2026-09-06", companyId: cb.id, projectId: pb.id });
  await expense(B.ownerApi, { amount: 5000, date: "2026-09-08", vendor: "Beta Vendor", category: "Equipment", projectId: pb.id });

  const { page, ctx } = await openPnl(browser, A.owner);
  await expect(tile(page, "Income received")).toContainText("$800.00");
  await expect(tile(page, "Expenses")).toContainText("$100.00");
  await expect(tile(page, "Net profit")).toContainText("$700.00");
  await expect(page.getByRole("link", { name: "Alpha Client", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Alpha Work", exact: true })).toBeVisible();
  await expect(page.getByText("Alpha Vendor")).toBeVisible();
  for (const other of ["Beta Client", "Beta Work", "Beta Vendor", "Equipment", "9,999", "5,000.00"]) await expect(page.getByText(other)).toHaveCount(0);
  const r = await pnlOf(A.ownerApi, "cash");
  expect(r.totals).toMatchObject({ income: 800, expenses: 100, net: 700, invoices: 1, expenseCount: 1 });
  expect(r.clients.map((c) => c.name)).toEqual(["Alpha Client"]);
  expect(r.projects.map((p) => p.name)).toEqual(["Alpha Work"]);
  expect(r.vendors.map((v) => v.vendor)).toEqual(["Alpha Vendor"]);
  expect((await pnlOf(A.ownerApi, "accrual")).totals).toMatchObject({ income: 800, invoices: 1 });
  // positive control: Org B's own report holds its own numbers
  const rb = await pnlOf(B.ownerApi, "cash");
  expect(rb.totals).toMatchObject({ income: 9999, expenses: 5000 });
  expect(rb.clients.map((c) => c.name)).toEqual(["Beta Client"]);
  await ctx.close();
});
