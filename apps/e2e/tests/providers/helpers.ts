/** Helpers for the providers run. Its specs cover the clauses the main run marks "no-email-sink", "no-safe-trigger" and "third-party-oauth". */
import { createHmac } from "node:crypto";
import { request } from "@playwright/test";
import { FAKE_PORT, PROVIDER_ENV } from "../../src/providers.js";
import { API_URL } from "../../src/stack-env.js";
import { expect } from "../5a/helpers.js";

async function fake<T>(path: string, data?: unknown): Promise<T> {
  const res = await fetch(`http://127.0.0.1:${FAKE_PORT}/${path}`, data === undefined ? {} : { method: "POST", body: JSON.stringify(data) });
  expect(res.ok, `fake ${path}`).toBe(true);
  return (await res.json()) as T;
}
export type Mail = { from: string; to: string[]; subject: string; text: string };
export const mailTo = async (address: string) => (await fake<Mail[]>("mail")).filter((m) => m.to.includes(address));
export const callsTo = async (host: string) => (await fake<{ host: string; method: string; path: string; search: string }[]>("calls")).filter((c) => c.host === host);
/** Every call to `host` answers `status` until the returned function runs. */
export async function breakHost(host: string, status: number) {
  await fake("broken", { [host]: status });
  return () => fake("broken", {});
}
export type Session = { id: string; payment_status: string; payment_intent: string | null; amount_total: number; currency: string; metadata: { invoiceId: string } };
/** The client types a card on Stripe's page. */
export const payCard = (id: string) => fake<Session>("pay", { id });

export async function hook(session: Session, o: { secret?: string; at?: number; type?: string } = {}) {
  const raw = JSON.stringify({ id: "evt_1", type: o.type ?? "checkout.session.completed", data: { object: session } });
  const t = o.at ?? Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", o.secret ?? PROVIDER_ENV.STRIPE_WEBHOOK_SECRET).update(`${t}.${raw}`).digest("hex");
  return fetch(`${API_URL}/public/stripe/webhook`, { method: "POST", headers: { "content-type": "application/json", "stripe-signature": `t=${t},v1=${v1}` }, body: raw });
}

/** What the daily scheduler does. */
export async function runJobs(secret: string = PROVIDER_ENV.CRON_SECRET) {
  const ctx = await request.newContext();
  try {
    const res = await ctx.get(`${API_URL}/jobs/run`, { headers: { authorization: `Bearer ${secret}` } });
    if (res.ok()) for (const [name, result] of Object.entries(((await res.json()) as { ran: Record<string, string> }).ran)) expect(result, name).toBe("ok");
    return res.status();
  } finally {
    await ctx.dispose();
  }
}
