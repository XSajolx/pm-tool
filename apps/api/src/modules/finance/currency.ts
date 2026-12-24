import { eq, sql } from "drizzle-orm";
import type { DB } from "../../db/index.js";
import { expenses, invoices, organizations } from "../../db/schema.js";

/**
 * Amounts in different currencies are never added together: there is no exchange
 * rate in the workspace, so any single sum would be invented. Every total is for
 * one main currency and the rest are listed next to it.
 *
 * Main = the workspace default, unless the workspace has only ever used others.
 */
export async function mainCurrency(db: DB, orgId: string) {
  const [org, inv, exp] = await Promise.all([
    db.query.organizations.findFirst({ where: eq(organizations.id, orgId), columns: { invoicing: true } }),
    db.select({ currency: invoices.currency, n: sql<number>`count(*)::int` }).from(invoices).where(eq(invoices.organizationId, orgId)).groupBy(invoices.currency),
    db.select({ currency: expenses.currency, n: sql<number>`count(*)::int` }).from(expenses).where(eq(expenses.organizationId, orgId)).groupBy(expenses.currency),
  ]);
  return pickMain([...inv, ...exp], (org?.invoicing?.defaultCurrency ?? "USD").toUpperCase());
}

export function pickMain(used: { currency: string; n: number }[], preferred: string) {
  const counts = new Map<string, number>();
  for (const u of used) counts.set(u.currency, (counts.get(u.currency) ?? 0) + u.n);
  if (!counts.size || counts.has(preferred)) return preferred;
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Sums the named amounts per currency: the main one on its own, the others (non-zero only) as a list. */
export function splitMoney<K extends string>(rows: ({ currency: string } & Partial<Record<K, number>>)[], keys: readonly K[], main: string) {
  const zero = () => Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;
  const by = new Map<string, Record<K, number>>();
  for (const r of rows) {
    const cur = by.get(r.currency) ?? zero();
    for (const k of keys) cur[k] += (r[k] as number | undefined) ?? 0;
    by.set(r.currency, cur);
  }
  for (const v of by.values()) for (const k of keys) v[k] = round2(v[k]);
  const others = [...by].filter(([c, v]) => c !== main && keys.some((k) => v[k] !== 0)).sort(([a], [b]) => a.localeCompare(b)).map(([currency, v]) => ({ currency, ...v }));
  return { main: by.get(main) ?? zero(), others };
}
