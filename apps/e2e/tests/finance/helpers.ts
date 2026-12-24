import type { APIRequestContext } from "@playwright/test";
import { expect, json, withSql, type Ws } from "../5a/helpers.js";

export type Inv = {
  id: string; number: string; status: string; version: number; currency: string; token: string | null; subtotal: number; discountAmount: number; taxAmount: number; total: number;
  amountPaid: number; balanceDue: number; overdue: boolean; dueDate: string; onlinePayments: boolean;
  items: { id: string; description: string; quantity: number; unitPrice: number; amount: number; stageId: string | null; billedPct: number | null }[];
  payments: { id: string; amount: number }[];
};
export type Exp = { id: string; amount: number; currency: string; kind: string; category: string | null; approvalStatus: string; invoiceId: string | null; projectId: string | null; markupPct: number | null; billable: boolean };
export type Billable = Exp & { billAmount: number; effectiveMarkupPct: number };

export const line = (description: string, quantity: number, unitPrice: number) => ({ description, quantity, unitPrice });
export const mkInvoice = async (api: APIRequestContext, data: Record<string, unknown> = {}) => json<Inv>(await api.post("finance/invoices", { data: { title: "Invoice", items: [line("Work", 1, 100)], ...data } }), "create invoice");
export const invoiceOf = async (api: APIRequestContext, id: string) => json<Inv>(await api.get(`finance/invoices/${id}`), "get invoice");
export const act = async <T = Inv>(api: APIRequestContext, path: string, data: Record<string, unknown> = {}) => json<T>(await api.post(`finance/${path}`, { data }), path);
export const sendInvoice = (api: APIRequestContext, id: string) => act(api, `invoices/${id}/send`);
export const pay = (api: APIRequestContext, id: string, amount: number) => act(api, `invoices/${id}/payments`, { amount });
export const mkExpense = async (api: APIRequestContext, data: Record<string, unknown> = {}) => json<Exp>(await api.post("finance/expenses", { data: { vendor: "Printer Co", amount: 100, category: "Software & subscriptions", ...data } }), "log expense");
export const billableOf = async (api: APIRequestContext, projectId: string) => json<Billable[]>(await api.get(`finance/expenses/billable?projectId=${projectId}`), "billable expenses");
/** The refusal of a call that must not go through: its status and message. */
export async function refused(res: Awaited<ReturnType<APIRequestContext["get"]>>, status: number, message?: RegExp) {
  const text = await res.text();
  expect(res.status(), text).toBe(status);
  if (message) expect(text).toMatch(message);
}
/** ARRANGEMENT: a billable entry written straight to the table, so its day and length are exact. */
export async function billableHours(ws: Ws, userId: string, projectId: string, startedAt: string, seconds: number) {
  const at = new Date(startedAt);
  return withSql(async (sql) => (await sql`insert into time_entries (organization_id, user_id, project_id, started_at, ended_at, duration_seconds, billable, source)
    values (${ws.orgId}, ${userId}, ${projectId}, ${at}, ${new Date(at.getTime() + seconds * 1000)}, ${seconds}, true, 'manual') returning id`)[0]!.id as string);
}
export type Unbilled = { hours: { hours: number; amount: number; awaitingApproval: { hours: number } }; expenses: { count: number; amount: number }; total: number };
export const unbilledOf = async (api: APIRequestContext, projectId: string, onlyApproved = false) => json<Unbilled>(await api.get(`finance/unbilled/${projectId}?onlyApproved=${onlyApproved ? 1 : 0}`), "unbilled");
