import type { Page } from "@playwright/test";
import { test } from "../../src/fixtures.js";
import { expect, json, mkCompany, mkStages, project, signedIn, workspace } from "../5a/helpers.js";
import { act, billableHours, invoiceOf, line, mkExpense, mkInvoice, sendInvoice } from "./helpers.js";

const dialog = (page: Page) => page.locator(".dialog-panel");
const btn = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const idFrom = (page: Page) => page.url().split("/").pop()!;

test("FIN-UI-01 write, send, share and get paid for an invoice", async ({ baseline, browser }) => {
  const ws = await workspace(baseline.orgA.id, "Fin Screen Co");
  await mkCompany(ws.ownerApi, "Dotbox");
  const { page, ctx } = await signedIn(browser, ws.owner);
  await page.goto("/finance/invoices");
  await btn(page, "New invoice").click();
  await dialog(page).getByLabel("Company").selectOption({ label: "Dotbox" });
  await dialog(page).getByLabel("Title").fill("Website, milestone 1");
  await btn(page, "Create draft").click();
  await page.waitForURL(/finance\/invoices\/[0-9a-f-]{36}/);
  const id = idFrom(page);
  await btn(page, /add (a )?line/i).click();
  await page.getByPlaceholder("What is being billed").first().fill("Design");
  await page.getByLabel("Quantity, line 1").fill("3");
  await page.getByLabel("Unit price, line 1").fill("150.50");
  await btn(page, "Save changes").click();
  await expect(btn(page, "Saved")).toBeVisible();
  await btn(page, "Send").click();
  await expect(btn(page, "Revise…")).toBeVisible();
  // Sending opens the client link straight away.
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await btn(page, "Record payment").first().click();
  await dialog(page).getByLabel("Amount (USD)").fill("51.50");
  await dialog(page).locator("button[type=submit]").click();
  await expect(dialog(page)).toHaveCount(0);
  const inv = await invoiceOf(ws.ownerApi, id);
  expect(inv).toMatchObject({ status: "partially_paid", total: 451.5, balanceDue: 400 });
  const anon = await browser.newContext();
  const pub = await anon.newPage();
  await pub.goto(`/i/${inv.token}`);
  await expect(pub.getByRole("heading", { name: "Website, milestone 1" })).toBeVisible();
  await expect(pub.getByText("$400.00").first()).toBeVisible();
  await anon.close();
  await ctx.close();
});

test("FIN-UI-02 a member logs an expense and an admin approves it", async ({ baseline, browser }) => {
  const ws = await workspace(baseline.orgA.id, "Fin Expense Screen Co");
  const m = await ws.add("member", "Rafi");
  const a = await signedIn(browser, m.acct);
  await a.page.goto("/finance/expenses");
  await btn(a.page, "Add expense").click();
  await dialog(a.page).getByPlaceholder("Figma").fill("Figma");
  await dialog(a.page).getByLabel("Amount").fill("45");
  await dialog(a.page).locator("button[type=submit]").click();
  await expect(a.page.getByText("Figma").first()).toBeVisible();
  await a.ctx.close();
  const b = await signedIn(browser, ws.owner);
  await b.page.goto("/finance/expenses");
  await b.page.getByTestId("approve-strip").getByRole("button", { name: "Approve" }).click();
  await expect(b.page.getByTestId("approve-strip")).toHaveCount(0);
  const rows = await json<{ vendor: string; approvalStatus: string }[]>(await ws.ownerApi.get("finance/expenses"));
  expect(rows.find((r) => r.vendor === "Figma")?.approvalStatus).toBe("approved");
  await b.ctx.close();
});

test("FIN-UI-03 unbilled hours and an expense become a draft from the dialog", async ({ baseline, browser }) => {
  const ws = await workspace(baseline.orgA.id, "Fin Unbilled Screen Co");
  const p = await project(ws, "Riverside");
  await act(ws.ownerApi, "rates", { userId: ws.owner.id, effectiveFrom: "2026-01-01", billRate: 90, costRate: 40 });
  await billableHours(ws, ws.owner.id, p.id, "2026-11-09T06:00:00Z", 100 * 60);
  await mkExpense(ws.ownerApi, { projectId: p.id, amount: 20, billable: true });
  const { page, ctx } = await signedIn(browser, ws.owner);
  await page.goto("/finance/invoices");
  await btn(page, /Bill unbilled work/).click();
  await dialog(page).getByLabel("Project").selectOption({ label: "Riverside" });
  await dialog(page).getByLabel(/Only hours from approved/).uncheck();
  await expect(dialog(page).getByText("$150.30").first()).toBeVisible();
  await page.getByTestId("create-draft").click();
  await page.waitForURL(/finance\/invoices\/[0-9a-f-]{36}/);
  expect((await invoiceOf(ws.ownerApi, idFrom(page))).total).toBe(170.3);
  await ctx.close();
});

test("FIN-UI-04 editing a progress invoice on screen keeps its stage billed", async ({ baseline, browser }) => {
  const ws = await workspace(baseline.orgA.id, "Fin Progress Screen Co");
  const p = await project(ws, "Riverside");
  const [s] = await mkStages(ws.ownerApi, p.id, ["Design"]);
  await json(await ws.ownerApi.patch(`stages/${s!.id}`, { data: { feeAmount: 1000 } }), "fee");
  await json(await ws.ownerApi.patch(`stages/${s!.id}/progress`, { data: { pct: 50 } }), "progress");
  const { page, ctx } = await signedIn(browser, ws.owner);
  await page.goto(`/projects/${p.id}`);
  await btn(page, /Progress invoice/).click();
  await btn(page, "Create draft invoice").click();
  await page.waitForURL(/finance\/invoices\/[0-9a-f-]{36}/);
  await page.getByPlaceholder("What is being billed").first().fill("Design stage, half done");
  await btn(page, "Save changes").click();
  await expect(btn(page, "Saved")).toBeVisible();
  expect((await invoiceOf(ws.ownerApi, idFrom(page))).items[0]).toMatchObject({ stageId: s!.id, billedPct: 50, amount: 500 });
  expect((await json<{ totals: { due: number } }>(await ws.ownerApi.get(`finance/progress/${p.id}`))).totals.due).toBe(0);
  await ctx.close();
});

test("FIN-UI-05 recurring schedule, tax payment and Profit First from their screens", async ({ baseline, browser }) => {
  const ws = await workspace(baseline.orgA.id, "Fin Plans Screen Co");
  const { page, ctx } = await signedIn(browser, ws.owner);
  await page.goto("/finance/recurring");
  await btn(page, "New schedule").click();
  await dialog(page).getByLabel("Name").fill("Monthly retainer");
  await btn(page, "Create schedule").click();
  await page.waitForURL(/finance\/recurring\/[0-9a-f-]{36}/);
  await page.goto("/finance/recurring");
  await expect(page.getByText("Monthly retainer").first()).toBeVisible();
  await page.goto("/finance/tax");
  await btn(page, "Record payment").first().click();
  await dialog(page).getByLabel("Amount").fill("75");
  await dialog(page).getByRole("button", { name: /Record|Save/ }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByText("$75.00").first()).toBeVisible();
  await page.goto("/finance/profit-first");
  await page.getByRole("checkbox").first().click();
  await btn(page, "Percentages").click();
  await dialog(page).getByRole("button", { name: "Start gently" }).click();
  await dialog(page).locator("button").last().click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(btn(page, "Split other income")).toBeVisible();
  await ctx.close();
});

test("FIN-UI-06 every finance screen opens with data and without errors", async ({ baseline, browser }) => {
  test.slow(); // some 25 page loads
  const ws = await workspace(baseline.orgA.id, "Fin Tour Co");
  const m = await ws.add("member", "Rafi");
  const co = await mkCompany(ws.ownerApi, "Dotbox");
  const p = await project(ws, "Riverside");
  await act(ws.ownerApi, "contractors", { name: "Lena Ray", defaultRate: 90 });
  await mkExpense(ws.ownerApi, { projectId: p.id });
  const inv = await mkInvoice(ws.ownerApi, { companyId: co.id, projectId: p.id, items: [line("Work", 1, 321)] });
  await sendInvoice(ws.ownerApi, inv.id);
  const s = await act<{ id: string }>(ws.ownerApi, "schedules", { name: "Retainer", items: [line("Retainer", 1, 500)] });
  const bad: string[] = [];
  for (const acct of [ws.owner, m.acct]) {
    const { page, ctx } = await signedIn(browser, acct);
    const own = acct === ws.owner;
    page.on("pageerror", (e) => bad.push(`${page.url()} ${e.message}`));
    page.on("response", (r) => { if (r.status() >= (own ? 400 : 500)) bad.push(`${own ? "owner" : "member"} ${page.url()} ${r.status()} ${r.url()}`); });
    for (const path of ["finance/invoices", `finance/invoices/${inv.id}`, "finance/recurring", `finance/recurring/${s.id}`, "finance/tax", "finance/accounting", "finance/contractors", "finance/reports", "finance/profit-first", "finance/pnl", "finance/expenses", `companies/${co.id}`, "dashboards"]) {
      await page.goto(`/${path}`);
      await page.waitForLoadState("networkidle");
      if (/Something went wrong|Unexpected Application Error/i.test(await page.locator("body").innerText())) bad.push(`${path} shows an error`);
    }
    await ctx.close();
  }
  expect(bad).toEqual([]);
});
