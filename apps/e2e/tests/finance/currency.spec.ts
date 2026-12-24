import { test } from "../../src/fixtures.js";
import { expect, json, mkCompany, project, signedIn, workspace, type Ws } from "../5a/helpers.js";
import { billableHours, line, mkExpense, mkInvoice, pay, refused, sendInvoice, unbilledOf } from "./helpers.js";

type Totals = Record<string, number> & { currency: string; others: ({ currency: string } & Record<string, number>)[] };
const get = async <T = any>(ws: Ws, path: string) => json<T>(await ws.ownerApi.get(path), path);
const year = new Date().getUTCFullYear();
const range = `from=${year}-01-01&to=${year}-12-31`;

/** USD: 1,000 invoiced, 400 paid, 100 spent. BDT: 90,000 invoiced, 50,000 paid, 20,000 spent. Any sum of the two is wrong. */
async function mixed(orgAId: string, name: string) {
  const ws = await workspace(orgAId, name);
  const company = await mkCompany(ws.ownerApi, "Dotbox");
  for (const [currency, price, paid, spent] of [["USD", 1000, 400, 100], ["BDT", 90_000, 50_000, 20_000]] as const) {
    const inv = await mkInvoice(ws.ownerApi, { currency, companyId: company.id, items: [line("Work", 1, price)] });
    await sendInvoice(ws.ownerApi, inv.id);
    await pay(ws.ownerApi, inv.id, paid);
    await mkExpense(ws.ownerApi, { amount: spent, currency });
  }
  return { ws, company };
}

test("FIN-CUR-01 invoices, expenses, receivables and a client's page keep currencies apart", async ({ baseline }) => {
  const { ws, company } = await mixed(baseline.orgA.id, "Cur Totals Co");
  const inv = await get<Totals>(ws, "finance/invoices/summary");
  expect(inv).toMatchObject({ currency: "USD", outstanding: 600, others: [{ currency: "BDT", outstanding: 40_000 }] });
  const exp = await get<Totals>(ws, "finance/expenses/summary");
  expect(exp).toMatchObject({ currency: "USD", thisMonth: 100, others: [{ currency: "BDT", thisMonth: 20_000 }] });
  const ar = await get<{ clients: { currency: string; buckets: { total: number } }[]; totals: { total: number }; others: { currency: string; total: number }[] }>(ws, "finance/reports/receivables");
  expect(ar.clients.map((c) => [c.currency, c.buckets.total]).sort()).toEqual([["BDT", 40_000], ["USD", 600]]);
  expect([ar.totals.total, ar.others.map((o) => [o.currency, o.total])]).toEqual([600, [["BDT", 40_000]]]);
  const bill = await get<{ totals: Totals }>(ws, `finance/companies/${company.id}/billing`);
  expect(bill.totals).toMatchObject({ currency: "USD", lifetime: 400, others: [{ currency: "BDT", lifetime: 50_000 }] });
  const dash = await get<{ ytd: Totals; receivables: Totals }>(ws, "finance/dashboard");
  expect(dash.receivables).toMatchObject({ outstanding: 600, others: [{ currency: "BDT", outstanding: 40_000 }] });
  expect(dash.ytd).toMatchObject({ income: 400, others: [{ currency: "BDT", income: 50_000 }] });
});

test("FIN-CUR-02 profit and loss is one currency at a time, and says what it leaves out", async ({ baseline }) => {
  const { ws } = await mixed(baseline.orgA.id, "Cur Profit Co");
  const q = `finance/reports/pnl?${range}&granularity=month&basis=cash`;
  expect(await get(ws, q)).toMatchObject({ currency: "USD", totals: { income: 400, expenses: 100, net: 300 }, others: [{ currency: "BDT", income: 50_000, expenses: 20_000, net: 30_000 }] });
  expect(await get(ws, `${q}&currency=BDT`)).toMatchObject({ currency: "BDT", totals: { income: 50_000, net: 30_000 }, others: [{ currency: "USD", net: 300 }] });
  const csv = await (await ws.ownerApi.get(q.replace("pnl?", "pnl.csv?"))).text();
  expect(csv).toMatch(/Not included.*BDT/s);
  expect(await get(ws, `finance/tax?year=${year}`)).toMatchObject({ currency: "USD", otherCurrencies: ["BDT"] });
});

test("FIN-CUR-03 an hourly rate in another currency is never billed as if it were the project's", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Cur Rates Co");
  const p = await project(ws, "Dollar job");
  await json(await ws.ownerApi.post("finance/rates", { data: { userId: ws.owner.id, effectiveFrom: "2020-01-01", billRate: 2000, costRate: 500, currency: "BDT" } }), "rate card");
  await billableHours(ws, ws.owner.id, p.id, new Date(Date.now() - 86_400_000).toISOString(), 3600);
  expect((await unbilledOf(ws.ownerApi, p.id)).hours).toMatchObject({ hours: 1, amount: 0 });
  await refused(await ws.ownerApi.post("finance/unbilled/draft", { data: { projectId: p.id, onlyApprovedHours: false } }), 400, /BDT but this project is billed in USD/);
});

test("FIN-CUR-04 the pages show both amounts, and a one-currency workspace sees no currency picker", async ({ baseline, browser }) => {
  const { ws } = await mixed(baseline.orgA.id, "Cur Screens Co");
  const a = await signedIn(browser, ws.owner);
  const errors: string[] = [];
  a.page.on("pageerror", (e) => errors.push(e.message));
  await a.page.goto("/finance/invoices");
  await expect(a.page.getByText(/\$600.*40,000/).first()).toBeVisible();
  await a.page.goto("/finance/pnl");
  await expect(a.page.getByRole("combobox", { name: "Currency", exact: true })).toBeVisible();
  for (const path of ["/finance/expenses", "/finance/tax", "/finance/profit-first", "/finance/reports", "/dashboards", "/crm/companies", "/crm/deals"]) {
    await a.page.goto(path);
    await a.page.waitForLoadState("networkidle");
    await expect(a.page.getByText(/NaN|undefined|Something went wrong/), path).toHaveCount(0);
  }
  expect(errors).toEqual([]);
  await a.ctx.close();

  const one = await workspace(baseline.orgA.id, "Cur Single Co");
  const inv = await mkInvoice(one.ownerApi);
  await sendInvoice(one.ownerApi, inv.id);
  await pay(one.ownerApi, inv.id, 100);
  const b = await signedIn(browser, one.owner);
  await b.page.goto("/finance/pnl");
  await expect(b.page.getByText("$100", { exact: false }).first()).toBeVisible();
  await expect(b.page.getByRole("combobox", { name: "Currency", exact: true })).toHaveCount(0);
  await b.ctx.close();
});
