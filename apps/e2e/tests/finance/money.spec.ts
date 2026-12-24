import { test } from "../../src/fixtures.js";
import { API_URL } from "../../src/stack-env.js";
import { expect, inboxOf, json, mkCompany, mkStages, project, withSql, workspace } from "../5a/helpers.js";
import { act, billableHours, billableOf, invoiceOf, line, mkExpense, mkInvoice, pay, refused, sendInvoice, unbilledOf, type Inv } from "./helpers.js";

type Progress = { stages: { id: string; billed: number; due: number; overBilled: number }[]; totals: { billed: number; due: number } };

test("FIN-INV-01 totals, partial and full payment, overpayment refused", async ({ baseline }) => {
  const { ownerApi: api } = await workspace(baseline.orgA.id, "Fin Totals Co");
  const inv = await mkInvoice(api, { items: [line("Design", 3, 33.33), line("Build", 1.5, 100)], discountPercent: 10, taxRate: 7.5 });
  expect(inv).toMatchObject({ subtotal: 249.99, discountAmount: 25, taxAmount: 16.87, total: 241.86, status: "draft" });
  await refused(await api.post(`finance/invoices/${inv.id}/payments`, { data: { amount: 1 } }), 400);
  await sendInvoice(api, inv.id);
  await refused(await api.patch(`finance/invoices/${inv.id}`, { data: { title: "x" } }), 400);
  expect(await pay(api, inv.id, 100)).toMatchObject({ status: "partially_paid", balanceDue: 141.86 });
  await refused(await api.post(`finance/invoices/${inv.id}/payments`, { data: { amount: 141.87 } }), 400, /more than the balance/);
  expect(await pay(api, inv.id, 141.86)).toMatchObject({ status: "paid", balanceDue: 0 });
});

test("FIN-INV-02 two payments at the same moment cannot exceed the total", async ({ baseline }) => {
  const { ownerApi: api } = await workspace(baseline.orgA.id, "Fin Race Co");
  const inv = await mkInvoice(api);
  await sendInvoice(api, inv.id);
  await Promise.all(Array.from({ length: 5 }, () => api.post(`finance/invoices/${inv.id}/payments`, { data: { amount: 100 } })));
  expect((await invoiceOf(api, inv.id)).amountPaid).toBe(100);
});

test("FIN-INV-03 invoices created at the same moment all get their own number", async ({ baseline }) => {
  const { ownerApi: api } = await workspace(baseline.orgA.id, "Fin Numbers Co");
  const res = await Promise.all(Array.from({ length: 4 }, (_, i) => api.post("finance/invoices", { data: { title: `n${i}` } })));
  expect(res.map((r) => r.status())).toEqual([201, 201, 201, 201]);
  expect(new Set((await Promise.all(res.map((r) => r.json()))).map((i: Inv) => i.number)).size).toBe(4);
});

test("FIN-INV-04 review: return with a note, then approve; no payment while in review", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Fin Review Co");
  const m = await ws.add("member", "Mina");
  await json(await ws.ownerApi.patch("finance/invoices/settings", { data: { requireReview: true } }));
  const inv = await mkInvoice(m.api);
  await refused(await m.api.post(`finance/invoices/${inv.id}/send`), 403);
  await refused(await ws.ownerApi.post(`finance/invoices/${inv.id}/send`), 400, /requires review/);
  await act(m.api, `invoices/${inv.id}/submit`);
  await refused(await ws.ownerApi.post(`finance/invoices/${inv.id}/payments`, { data: { amount: 100 } }), 400);
  expect(await act(ws.ownerApi, `invoices/${inv.id}/return`, { note: "Fix the date" })).toMatchObject({ status: "draft" });
  await act(m.api, `invoices/${inv.id}/submit`);
  const card = (await inboxOf(ws.ownerApi)).find((n) => n.entityId === inv.id && n.verb === "invoice_review_requested")!;
  await json(await ws.ownerApi.post(`notifications/${card.id}/decide`, { data: { approve: true } }), "approve from the inbox");
  expect((await invoiceOf(ws.ownerApi, inv.id)).status).toBe("sent");
});

test("FIN-INV-05 revision carries payments, keeps the client link, and closes the old version", async ({ baseline, request }) => {
  const { ownerApi: api } = await workspace(baseline.orgA.id, "Fin Revise Co");
  const inv = await mkInvoice(api);
  const sent = await sendInvoice(api, inv.id);
  await pay(api, inv.id, 40);
  const v2 = await act(api, `invoices/${inv.id}/revise`, { reason: "Extra page" });
  expect(v2).toMatchObject({ version: 2, number: inv.number, status: "draft", amountPaid: 40 });
  await refused(await api.post(`finance/invoices/${inv.id}/payments`, { data: { amount: 10 } }), 400);
  await refused(await api.post(`finance/invoices/${inv.id}/void`, { data: {} }), 400);
  await refused(await api.delete(`finance/invoices/${v2.id}`), 400);
  await json(await api.patch(`finance/invoices/${v2.id}`, { data: { items: [line("Work", 1, 150)] } }));
  expect(await sendInvoice(api, v2.id)).toMatchObject({ status: "partially_paid", balanceDue: 110, token: sent.token });
  const pub = await json<{ invoice: { version: number; total: number } }>(await request.get(`${API_URL}/public/invoices/${sent.token}`));
  expect(pub.invoice).toMatchObject({ version: 2, total: 150 });
});

test("FIN-INV-06 an invoice with payments cannot be deleted", async ({ baseline }) => {
  const { ownerApi: api } = await workspace(baseline.orgA.id, "Fin Delete Co");
  const inv = await mkInvoice(api);
  await sendInvoice(api, inv.id);
  await pay(api, inv.id, 100);
  await refused(await api.delete(`finance/invoices/${inv.id}`), 400, /payment/i);
});

test("FIN-PROG-01 progress billing: a revision is not counted twice", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Fin Progress Co");
  const api = ws.ownerApi;
  const p = await project(ws, "Riverside");
  const [s] = await mkStages(api, p.id, ["Fee stage"]);
  await json(await api.patch(`stages/${s!.id}`, { data: { feeAmount: 1000 } }));
  await withSql((sql) => sql`update project_stages set progress_pct = 50 where id = ${s!.id}`);
  const inv = await act(api, "progress/draft", { projectId: p.id });
  expect(inv.total).toBe(500);
  await sendInvoice(api, inv.id);
  await act(api, `invoices/${inv.id}/revise`, { reason: "Typo" });
  await withSql((sql) => sql`update project_stages set progress_pct = 80 where id = ${s!.id}`);
  const st = (await json<Progress>(await api.get(`finance/progress/${p.id}`))).stages.find((x) => x.id === s!.id)!;
  expect(st).toMatchObject({ billed: 500, due: 300, overBilled: 0 });
});

test("FIN-PROG-02 adding or removing an expense keeps the stage marked as billed", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Fin Progress Exp Co");
  const api = ws.ownerApi;
  const p = await project(ws, "Riverside");
  const [s] = await mkStages(api, p.id, ["Fee stage"]);
  await json(await api.patch(`stages/${s!.id}`, { data: { feeAmount: 1000 } }));
  await withSql((sql) => sql`update project_stages set progress_pct = 50 where id = ${s!.id}`);
  const inv = await act(api, "progress/draft", { projectId: p.id });
  const e = await mkExpense(api, { projectId: p.id, billable: true });
  const dueNow = async () => (await json<Progress>(await api.get(`finance/progress/${p.id}`))).totals.due;
  expect((await act(api, `expenses/invoice/${inv.id}`, { expenseIds: [e.id] })).total).toBe(600);
  expect(await dueNow()).toBe(0);
  expect((await json<Inv>(await api.delete(`finance/expenses/invoice/${inv.id}/${e.id}`))).total).toBe(500);
  expect(await dueNow()).toBe(0);
});

test("FIN-UNB-01 unbilled hours become one draft at the exact amount, and never bill twice", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Fin Unbilled Co");
  const api = ws.ownerApi;
  const p = await project(ws, "Riverside");
  await act(api, "rates", { userId: ws.owner.id, effectiveFrom: "2026-01-01", billRate: 77.77, costRate: 30 });
  await act(api, "rates", { userId: ws.owner.id, effectiveFrom: "2026-11-10", billRate: 91.13, costRate: 30 });
  await billableHours(ws, ws.owner.id, p.id, "2026-11-09T06:00:00Z", 100 * 3600);
  await billableHours(ws, ws.owner.id, p.id, "2026-11-20T06:00:00Z", 33 * 3600 + 1234);
  expect((await unbilledOf(api, p.id, true)).hours.amount).toBe(0); // the week is not approved yet
  const u = await unbilledOf(api, p.id);
  expect(u.hours.amount).toBeCloseTo(7777 + 33.34 * 91.13, 0);
  for (const groupBy of ["person", "single", "task"]) {
    const inv = await act(api, "unbilled/draft", { projectId: p.id, onlyApprovedHours: false, groupBy });
    expect(inv.total, groupBy).toBe(u.total);
    await refused(await api.post("finance/unbilled/draft", { data: { projectId: p.id, onlyApprovedHours: false } }), 400, /Nothing unbilled/);
    await act(api, `invoices/${inv.id}/void`);
    expect((await unbilledOf(api, p.id)).total).toBe(u.total);
  }
});

test("FIN-UNB-02 a voided invoice cannot come back once its work was released", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Fin Reopen Co");
  const api = ws.ownerApi;
  const p = await project(ws, "Riverside");
  await act(api, "rates", { userId: ws.owner.id, effectiveFrom: "2026-01-01", billRate: 100, costRate: 30 });
  await billableHours(ws, ws.owner.id, p.id, "2026-11-09T06:00:00Z", 3600);
  const inv = await act(api, "unbilled/draft", { projectId: p.id, onlyApprovedHours: false });
  await sendInvoice(api, inv.id);
  await act(api, `invoices/${inv.id}/void`);
  // Either refused, or it takes its hours back: the same hour must not be billable next to a live invoice for it.
  const res = await api.post(`finance/invoices/${inv.id}/reopen`);
  if (res.ok()) expect((await unbilledOf(api, p.id)).total).toBe(0);
});

test("FIN-UNB-03 a few seconds of work do not break the draft", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Fin Seconds Co");
  const api = ws.ownerApi;
  const p = await project(ws, "Riverside");
  await act(api, "rates", { userId: ws.owner.id, effectiveFrom: "2026-01-01", billRate: 100, costRate: 30 });
  await billableHours(ws, ws.owner.id, p.id, "2026-11-09T06:00:00Z", 10);
  const u = await unbilledOf(api, p.id);
  const inv = await act(api, "unbilled/draft", { projectId: p.id, onlyApprovedHours: false, groupBy: "single" });
  expect(inv.total).toBe(u.total);
});

test("FIN-EXP-01 approval, lock, and an adjustment that lowers what the client pays", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Fin Expense Co");
  const m = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: m.acct }]);
  const e = await mkExpense(m.api, { projectId: p.id, billable: true });
  expect(e.approvalStatus).toBe("pending");
  await refused(await m.api.post(`finance/expenses/${e.id}/approve`, { data: {} }), 403);
  expect(await billableOf(ws.ownerApi, p.id)).toHaveLength(0);
  await refused(await ws.ownerApi.post(`finance/expenses/${e.id}/reject`, { data: {} }), 400);
  await act(ws.ownerApi, `expenses/${e.id}/reject`, { note: "No receipt" });
  await act(m.api, `expenses/${e.id}/resubmit`);
  await act(ws.ownerApi, `expenses/${e.id}/approve`);
  await refused(await m.api.patch(`finance/expenses/${e.id}`, { data: { amount: 500 } }), 400, /locked/);
  await json(await ws.ownerApi.patch(`finance/expenses/${e.id}/markup`, { data: { markupPct: 10, note: "Agreed" } }));
  await act(ws.ownerApi, `expenses/${e.id}/adjust`, { amount: 80, note: "Discount" });
  const u = await unbilledOf(ws.ownerApi, p.id);
  expect(u.expenses.amount).toBe(88);
  const inv = await act(ws.ownerApi, "unbilled/draft", { projectId: p.id });
  expect(inv.total).toBe(88);
  expect((await unbilledOf(ws.ownerApi, p.id)).total).toBe(0);
});

test("FIN-EXP-02 an adjustment upwards keeps the agreed markup", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Fin Markup Co");
  const api = ws.ownerApi;
  const p = await project(ws, "Riverside");
  const e = await mkExpense(api, { projectId: p.id, billable: true });
  await json(await api.patch(`finance/expenses/${e.id}/markup`, { data: { markupPct: 50, note: "Agreed" } }));
  await act(api, `expenses/${e.id}/adjust`, { amount: 120, note: "Late fee" });
  expect((await unbilledOf(api, p.id)).expenses.amount).toBe(180);
});

test("FIN-EXP-03 an expense in another currency is not billed at face value", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Fin Currency Co");
  const api = ws.ownerApi;
  const p = await project(ws, "Riverside");
  const e = await mkExpense(api, { projectId: p.id, billable: true, amount: 12000, currency: "BDT" });
  const inv = await mkInvoice(api, { projectId: p.id, currency: "USD" });
  await refused(await api.post(`finance/expenses/invoice/${inv.id}`, { data: { expenseIds: [e.id] } }), 400, /BDT/);
  await refused(await api.post("finance/unbilled/draft", { data: { projectId: p.id } }), 400, /BDT/);
});

test("FIN-EXP-04 a member cannot re-file other people's expenses or add vendor rules", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Fin Rules Co");
  const m = await ws.add("member", "Rafi");
  const theirs = await mkExpense(ws.ownerApi, { vendor: "Zyx Studio", category: null });
  const mine = await mkExpense(m.api, { vendor: "Zyx Studio", category: null });
  await m.api.patch(`finance/expenses/${mine.id}`, { data: { category: "Travel", personal: true, rememberVendor: true, applyToSimilar: true } });
  expect((await json<{ category: string | null }>(await ws.ownerApi.get(`finance/expenses/${theirs.id}`))).category).toBeNull();
  expect(await json<unknown[]>(await ws.ownerApi.get("finance/expenses/rules"))).toHaveLength(0);
});

test("FIN-REC-01 recurring draft: Approve in the inbox sends it, also when review is required", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Fin Recurring Co");
  const api = ws.ownerApi;
  await json(await api.patch("finance/invoices/settings", { data: { requireReview: true } }));
  const s = await act<{ id: string }>(api, "schedules", { name: "Retainer", items: [line("Retainer", 1, 500)], startsAt: "2026-01-31T00:00:00.000Z", unit: "month", every: 1 });
  const run = await act<{ invoices: Inv[]; nextRunAt: string }>(api, `schedules/${s.id}/run`);
  expect(run.invoices).toHaveLength(1);
  const card = (await inboxOf(api)).find((n) => n.verb === "invoice_review")!;
  await json(await api.post(`notifications/${card.id}/decide`, { data: { approve: true } }), "approve from the inbox");
  expect((await invoiceOf(api, run.invoices[0]!.id)).status).toBe("sent");
});

test("FIN-REC-02 sweep makes one invoice per due run and keeps the month-end day", async ({ baseline }) => {
  const { ownerApi: api } = await workspace(baseline.orgA.id, "Fin Sweep Co");
  const s = await act<{ id: string }>(api, "schedules", { name: "Retainer", items: [line("Retainer", 1, 500)], startsAt: "2026-01-31T00:00:00.000Z", unit: "month", every: 1, autoSend: true });
  await Promise.all([api.post("finance/schedules/sweep"), api.post("finance/schedules/sweep")]);
  await api.post("finance/schedules/sweep");
  const got = await json<{ invoices: Inv[]; nextRunAt: string }>(await api.get(`finance/schedules/${s.id}`));
  expect(got.invoices).toHaveLength(1);
  expect(got.invoices[0]!.status).toBe("sent");
  const next = new Date(got.nextRunAt);
  expect(next.getUTCDate()).toBe(new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate());
});

test("FIN-REM-01 overdue reminder: next step, once each, and pause", async ({ baseline }) => {
  const { ownerApi: api } = await workspace(baseline.orgA.id, "Fin Remind Co");
  const co = await mkCompany(api, "Dotbox", { email: "billing@orbit-e2e.test" });
  const inv = await mkInvoice(api, { companyId: co.id, dueDate: new Date(Date.now() - 15 * 86_400_000).toISOString() });
  await sendInvoice(api, inv.id);
  type Card = { nextStep: number | null; paused: boolean; to: string; sent: { step: number }[] };
  await json(await api.patch(`finance/invoices/${inv.id}/reminders`, { data: { paused: true } }));
  await api.post("finance/invoices/reminders/sweep");
  expect((await json<Card>(await api.get(`finance/invoices/${inv.id}/reminders`))).sent).toHaveLength(0);
  await json(await api.patch(`finance/invoices/${inv.id}/reminders`, { data: { paused: false } }));
  await api.post("finance/invoices/reminders/sweep");
  await api.post("finance/invoices/reminders/sweep");
  const card = await json<Card>(await api.get(`finance/invoices/${inv.id}/reminders`));
  expect(card.sent.map((r) => r.step).sort((a, b) => a - b)).toEqual([3, 14]);
  expect(card.nextStep).toBe(30);
});

test("FIN-PF-01 Profit First splits every cent and follows a removed payment", async ({ baseline }) => {
  const { ownerApi: api } = await workspace(baseline.orgA.id, "Fin Profit Co");
  type Pf = { totals: { allocated: number; balance: number }; buckets: { key: string; balance: number }[]; allocations: { id: string }[] };
  await json(await api.patch("finance/profit-first/config", { data: { enabled: true, startedAt: "2026-01-01" } }));
  await refused(await api.patch("finance/profit-first/config", { data: { buckets: [{ key: "tax", currentPct: 20 }] } }), 400, /add up to 100/);
  const inv = await mkInvoice(api, { items: [line("Work", 1, 33.33)] });
  await sendInvoice(api, inv.id);
  const paid = await pay(api, inv.id, 33.33);
  expect((await json<Pf>(await api.get("finance/profit-first"))).totals.balance).toBe(33.33);
  await json(await api.delete(`finance/invoices/${inv.id}/payments/${paid.payments[0]!.id}`));
  expect((await json<Pf>(await api.get("finance/profit-first"))).totals.balance).toBe(0);
});

test("FIN-TAX-01 quarterly tax from paid income less approved costs", async ({ baseline }) => {
  const { ownerApi: api } = await workspace(baseline.orgA.id, "Fin Tax Co");
  type Year = { quarters: { q: number; income: number; expenses: number; net: number; estimate: number; remaining: number; paid: number; dueDate: string }[] };
  await json(await api.patch("finance/tax/settings", { data: { jurisdictions: [{ label: "Income tax", ratePct: 20 }], basis: "net" } }));
  const inv = await mkInvoice(api, { items: [line("Work", 1, 1000)] });
  await sendInvoice(api, inv.id);
  await act(api, `invoices/${inv.id}/payments`, { amount: 1000, paidAt: "2026-05-10T10:00:00.000Z" });
  await mkExpense(api, { amount: 200, date: "2026-06-30" });
  await act(api, "tax/payments", { year: 2026, quarter: 2, amount: 60 });
  const y = await json<Year>(await api.get("finance/tax?year=2026"));
  expect(y.quarters[1]).toMatchObject({ income: 1000, expenses: 200, net: 800, estimate: 160, paid: 60, remaining: 100, dueDate: "2026-07-15" });
  expect(y.quarters[3]!.dueDate).toBe("2027-01-15");
});

test("FIN-REP-01 rates, profitability, receivables and client billing agree", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Fin Reports Co");
  const api = ws.ownerApi;
  const co = await mkCompany(api, "Dotbox");
  const p = await project(ws, "Riverside");
  await act(api, "rates", { userId: ws.owner.id, effectiveFrom: "2026-01-01", billRate: 100, costRate: 40 });
  await act(api, `rates/project/${p.id}`, { userId: ws.owner.id, effectiveFrom: "2026-11-15", billRate: 150 });
  await billableHours(ws, ws.owner.id, p.id, "2026-11-09T06:00:00Z", 2 * 3600);
  await billableHours(ws, ws.owner.id, p.id, "2026-11-20T06:00:00Z", 3600);
  await mkExpense(api, { projectId: p.id, amount: 30 });
  const inv = await act(api, "unbilled/draft", { projectId: p.id, onlyApprovedHours: false, includeExpenses: false });
  expect(inv.total).toBe(350);
  await json(await api.patch(`finance/invoices/${inv.id}`, { data: { companyId: co.id, dueDate: new Date(Date.now() - 40 * 86_400_000).toISOString() } }));
  await sendInvoice(api, inv.id);
  await pay(api, inv.id, 50);
  const prof = await json<{ projects: Record<string, unknown>[] }>(await api.get("finance/reports/profitability?all=1"));
  expect(prof.projects.find((x) => x.id === p.id)).toMatchObject({ revenue: 350, collected: 50, labourCost: 120, expenses: 30, cost: 150, margin: 200 });
  expect(await json(await api.get("finance/reports/receivables"))).toMatchObject({ totals: { d31_60: 300, total: 300 }, overdue: 300 });
  expect(await json(await api.get(`finance/companies/${co.id}/billing`))).toMatchObject({ totals: { outstanding: 300, overdue: 300, lifetime: 50, invoiced: 350 } });
});

test("FIN-CON-01 freelancer invoice: approval, duplicate refused, billed with markup, paid", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Fin Freelance Co");
  const m = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: m.acct }]);
  const c = await act<{ id: string }>(ws.ownerApi, "contractors", { name: "Lena Ray" });
  await act(ws.ownerApi, `contractors/project/${p.id}`, { contractorId: c.id, agreedAmount: 1000, markupPct: 20 });
  const e = await act<{ id: string; approvalStatus: string }>(m.api, `contractors/${c.id}/invoices`, { projectId: p.id, ref: "L-1", amount: 400 });
  expect(e.approvalStatus).toBe("pending");
  await refused(await m.api.post(`finance/contractors/${c.id}/invoices`, { data: { projectId: p.id, ref: "L-1", amount: 400 } }), 400, /already logged/);
  await act(ws.ownerApi, `expenses/${e.id}/approve`);
  expect((await unbilledOf(ws.ownerApi, p.id)).expenses.amount).toBe(480);
  await refused(await m.api.post(`finance/contractors/invoices/${e.id}/paid`, { data: { paid: true } }), 403);
  await act(ws.ownerApi, `contractors/invoices/${e.id}/paid`, { paid: true });
});

test("FIN-ACC-01 members and guests cannot read the books; a member's own time stays private", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Fin Access Co");
  const [m, g] = [await ws.add("member", "Rafi"), await ws.add("guest", "Gita")];
  const p = await project(ws, "Harbour");
  const co = await mkCompany(ws.ownerApi, "Dotbox");
  const inv = await mkInvoice(ws.ownerApi, { companyId: co.id });
  const e = await mkExpense(ws.ownerApi, { projectId: p.id });
  await act(ws.ownerApi, "contractors", { name: "Lena Ray", defaultRate: 90 });
  const s = await act<{ id: string }>(ws.ownerApi, "schedules", { name: "Retainer", items: [line("Retainer", 1, 500)] });
  await billableHours(ws, ws.owner.id, p.id, "2026-11-09T06:00:00Z", 3600);
  expect(await json<unknown[]>(await m.api.get("time/entries"))).toHaveLength(0);
  for (const path of ["rates", "tax", "profit-first", "dashboard", "reports/pnl", "reports/profitability", "reports/receivables", "unbilled", `progress/${p.id}`, "accounting"])
    for (const who of [m, g]) await test.step(path, async () => refused(await who.api.get(`finance/${path}`), 403));
  await refused(await m.api.get(`finance/expenses/${e.id}`), 404);
  const open: string[] = [];
  for (const path of ["invoices", `invoices/${inv.id}`, "expenses", `expenses/${e.id}`, "expenses/summary", "expenses/billable", "contractors", "schedules", `schedules/${s.id}`, `companies/${co.id}/billing`])
    if ((await g.api.get(`finance/${path}`)).ok()) open.push(path);
  expect(open, "finance pages a guest can read").toEqual([]);
  expect((await m.api.get("finance/expenses/billable")).status(), "a member reads everyone's billable expenses").toBe(403);
});
