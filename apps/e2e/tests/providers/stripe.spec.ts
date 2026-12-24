import { test } from "../../src/fixtures.js";
import { expect, inboxOf, publicCall, workspace, type Ws } from "../5a/helpers.js";
import { act, invoiceOf, line, mkInvoice, pay, sendInvoice } from "../finance/helpers.js";
import { hook, payCard } from "./helpers.js";

async function openInvoice(ws: Ws, data: Record<string, unknown> = {}) {
  const inv = await mkInvoice(ws.ownerApi, { items: [line("Design", 1, 250.5)], ...data });
  return sendInvoice(ws.ownerApi, inv.id);
}
const checkout = async (token: string, amount?: number) => {
  const r = await publicCall("post", `public/invoices/${token}/checkout`, amount == null ? {} : { amount });
  return { status: r.status, body: r.body as { url: string; sessionId: string; message?: string } };
};
const confirm = (token: string, sessionId: string) => publicCall("post", `public/invoices/${token}/checkout/confirm`, { sessionId });
const alerts = async (ws: Ws) => (await inboxOf(ws.ownerApi)).filter((n) => n.verb === "invoice_paid").map((n) => n.title);

test("PAY-01 full payment: webhook and return page at the same moment count the money once", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Pay Full Co", "Sajol");
  const inv = await openInvoice(ws);
  const { body } = await checkout(inv.token!);
  expect(body.url).toContain("https://checkout.stripe.com/");
  expect((await confirm(inv.token!, body.sessionId)).body).toMatchObject({ paid: false });
  expect((await invoiceOf(ws.ownerApi, inv.id)).amountPaid).toBe(0);
  const s = await payCard(body.sessionId);
  expect(s).toMatchObject({ amount_total: 25050, currency: "usd" });
  const res = await Promise.all([hook(s), confirm(inv.token!, s.id), hook(s), confirm(inv.token!, s.id)]);
  for (const r of res) expect(r.status).toBeLessThan(300);
  const after = await invoiceOf(ws.ownerApi, inv.id);
  expect(after).toMatchObject({ status: "paid", amountPaid: 250.5, balanceDue: 0 });
  expect(after.payments).toHaveLength(1);
  expect(await alerts(ws)).toEqual([expect.stringContaining("(settled)")]);
  expect((await checkout(inv.token!)).status, "nothing left to pay").toBe(400);
});

test("PAY-02 part payment, then the rest; never more than the balance", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Pay Part Co", "Sajol");
  const inv = await openInvoice(ws);
  expect((await checkout(inv.token!, 250.51)).status).toBe(400);
  expect((await checkout(inv.token!, 0)).status).toBe(400);
  await hook(await payCard((await checkout(inv.token!, 100)).body.sessionId));
  expect(await invoiceOf(ws.ownerApi, inv.id)).toMatchObject({ status: "partially_paid", balanceDue: 150.5 });
  const rest = await payCard((await checkout(inv.token!)).body.sessionId);
  expect(rest.amount_total).toBe(15050);
  await hook(rest, { type: "checkout.session.async_payment_succeeded" });
  expect(await invoiceOf(ws.ownerApi, inv.id)).toMatchObject({ status: "paid", balanceDue: 0 });
});

test("PAY-03 a currency without cents is charged in whole units", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Pay Yen Co", "Sajol");
  const inv = await openInvoice(ws, { currency: "JPY", items: [line("Design", 1, 5000)] });
  const s = await payCard((await checkout(inv.token!)).body.sessionId);
  expect(s).toMatchObject({ amount_total: 5000, currency: "jpy" });
  await hook(s);
  expect(await invoiceOf(ws.ownerApi, inv.id)).toMatchObject({ status: "paid", amountPaid: 5000 });
});

test("PAY-04 a forged, stale or foreign signal moves no money", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Pay Forged Co", "Sajol");
  const [a, b] = [await openInvoice(ws), await openInvoice(ws)];
  const s = await payCard((await checkout(a.token!)).body.sessionId);
  expect((await hook(s, { secret: "wrong" })).status).toBe(400);
  expect((await hook(s, { at: Math.floor(Date.now() / 1000) - 3600 })).status).toBe(400);
  expect((await confirm(b.token!, s.id)).status, "another invoice's payment").toBe(404);
  expect((await confirm(a.token!, "../../v1/refunds")).status).toBe(400);
  expect((await hook({ ...s, payment_status: "unpaid" })).status).toBeLessThan(300);
  for (const i of [a, b]) expect((await invoiceOf(ws.ownerApi, i.id)).amountPaid).toBe(0);
});

test("PAY-05 a card charged for an invoice already paid or voided: the issuer is told once", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Pay Twice Co", "Sajol");
  const [twice, voided] = [await openInvoice(ws), await openInvoice(ws)];
  const one = await payCard((await checkout(twice.token!)).body.sessionId);
  await pay(ws.ownerApi, twice.id, 250.5);
  const two = await payCard((await checkout(voided.token!)).body.sessionId);
  await act(ws.ownerApi, `invoices/${voided.id}/void`);
  for (const [s, inv] of [[one, twice], [two, voided]] as const) {
    expect((await hook(s)).status, "Stripe must not retry for ever").toBeLessThan(300);
    await confirm(inv.token!, s.id);
  }
  expect((await invoiceOf(ws.ownerApi, twice.id)).amountPaid).toBe(250.5);
  expect((await invoiceOf(ws.ownerApi, voided.id)).amountPaid).toBe(0);
  expect((await alerts(ws)).filter((t) => t.startsWith("Check Stripe:"))).toHaveLength(2);
});
