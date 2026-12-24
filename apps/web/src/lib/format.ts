/** 5400 → "1h 30m"; 0 → "0m". Minutes only, never seconds — this is for reports. */
export function fmtDuration(seconds: number) {
  const mins = Math.round(seconds / 60);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (!h) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

/** 5400 → "01:30:00", for the live timer. */
export function fmtClock(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return [h, m, sec].map((n) => String(n).padStart(2, "0")).join(":");
}

/** 1.5 → "1.5h"; 8 → "8h". Trailing zeros dropped. */
export function fmtHours(hours: number) {
  const rounded = Math.round(hours * 100) / 100;
  return `${rounded}h`;
}

/** Adds up within a currency, never across: "$100.00 + €20.00". */
export function fmtMoneySum(parts: { amount: number; currency?: string }[]) {
  const by = new Map<string, number>();
  for (const p of parts) by.set(p.currency ?? "USD", (by.get(p.currency ?? "USD") ?? 0) + p.amount);
  const shown = [...by].filter(([, n]) => Math.abs(n) >= 0.005);
  return shown.length ? shown.map(([c, n]) => fmtMoney(n, c)).join(" + ") : fmtMoney(0, parts[0]?.currency);
}

/** A deal's value, and its probability-weighted value, for per-currency sums. */
export const worth = (d: { value: number; currency: string }) => ({ amount: d.value, currency: d.currency });
export const weightedWorth = (d: { value: number; probability: number; currency: string }) => ({ amount: (d.value * d.probability) / 100, currency: d.currency });

/** One amount out of a totals object, with what the same total holds in other currencies. */
export function fmtTotal<K extends string>(t: ({ currency?: string; others?: ({ currency: string } & Partial<Record<K, number>>)[] } & Record<K, number>) | undefined | null, key: K) {
  return fmtMoneySum([{ amount: t?.[key] ?? 0, currency: t?.currency }, ...(t?.others ?? []).map((o) => ({ amount: (o[key] as number | undefined) ?? 0, currency: o.currency }))]);
}

export function fmtMoney(amount: number, currency = "USD") {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

/** "Sep 8" */
export function fmtShortDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** "Sep 8" for a calendar date stored as UTC midnight (milestone targets, PTO days): read in UTC so a browser west of Greenwich does not show the day before. */
export function fmtShortUtcDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
}

/** Today's calendar day in the viewer's zone, YYYY-MM-DD (to compare with a UTC-midnight calendar date's first 10 chars). */
export function localToday(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** "Mon 8" */
export function fmtDayLabel(iso: string) {
  const d = new Date(iso);
  return `${d.toLocaleDateString(undefined, { weekday: "short", timeZone: "UTC" })} ${d.getUTCDate()}`;
}

/** YYYY-MM-DD in UTC, the shape date inputs and the timesheet API expect. */
export function isoDay(d: Date) {
  return d.toISOString().slice(0, 10);
}

/** "2026-12-21" for the calendar day `d` falls on where the browser is (not in UTC). */
export function localIsoDay(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
