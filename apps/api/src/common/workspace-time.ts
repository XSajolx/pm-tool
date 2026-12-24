/**
 * Days and weeks in a workspace's own timezone (organizations.timezone).
 *
 * A calendar day is still stored and keyed as UTC midnight of that date (timesheet weeks, allocations, holidays), so
 * only one question depends on the timezone: which calendar day an instant falls on. "Now" and a time entry's
 * startedAt are placed in the workspace's zone, and a day's or week's entries are read between the instants at which
 * those days start there. Before this, UTC decided, so east of UTC Monday morning still counted as last week.
 */

export const DEFAULT_TIME_ZONE = "Asia/Dhaka";
const DAY_MS = 86_400_000;

/** True for an IANA zone name this runtime knows ("Asia/Dhaka", "UTC"). */
export function isValidTimeZone(tz: string): boolean {
  if (!tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function partsIn(instant: Date, tz: string) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    formatters.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(instant).map((x) => [x.type, x.value])) as Record<string, string>;
  return { y: +p.year!, m: +p.month!, d: +p.day!, h: +p.hour!, min: +p.minute!, s: +p.second! };
}

/** The calendar day (as UTC midnight) that `instant` falls on in `tz`. */
export function localDate(instant: Date, tz: string): Date {
  const p = partsIn(instant, tz);
  return new Date(Date.UTC(p.y, p.m - 1, p.d));
}

/** Milliseconds `tz` is ahead of UTC at `instant` (Asia/Dhaka: +6 h). */
function offsetAt(instant: Date, tz: string): number {
  const p = partsIn(instant, tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** The instant calendar day `date` (UTC midnight) begins in `tz`. Handles DST by re-checking the offset once. */
export function zonedStart(date: Date, tz: string): Date {
  const guess = date.getTime() - offsetAt(date, tz);
  const exact = date.getTime() - offsetAt(new Date(guess), tz);
  return new Date(exact);
}

/** A plain calendar date ("2026-12-21", or the date part of an ISO string) as UTC midnight. */
export function calendarDate(value: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) throw new RangeError(`not a date: ${value}`);
  return new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
}

/** The calendar day an API input names: "YYYY-MM-DD" as written, an instant (ISO with a time, or a Date) placed in `tz`. */
export function calendarDay(input: string | Date, tz: string): Date {
  if (typeof input === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input)) return calendarDate(input);
  return localDate(typeof input === "string" ? new Date(input) : input, tz);
}

/** Monday of the week containing calendar day `day` (UTC midnight in, UTC midnight out). */
export function mondayOf(day: Date): Date {
  const dow = (day.getUTCDay() + 6) % 7; // Mon=0 … Sun=6
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() - dow));
}

/** The week (its Monday, as UTC midnight) an API input falls in, in `tz`. */
export function weekOf(input: string | Date, tz: string): Date {
  return mondayOf(calendarDay(input, tz));
}

/**
 * The week a key the API handed out names. Week keys are calendar dates serialised as UTC midnight
 * ("2026-12-21" or "2026-12-21T00:00:00.000Z"); read as an instant in a zone west of UTC they would
 * fall on the Sunday before - a week early. Anything else is an instant placed in `tz`, as `weekOf`.
 */
export function weekOfKey(input: string, tz: string): Date {
  if (/^\d{4}-\d{2}-\d{2}(T00:00(:00(\.0+)?)?Z)?$/.test(input)) return mondayOf(calendarDate(input));
  return weekOf(input, tz);
}

/** [from, to) instants covering `days` calendar days from `start` (UTC midnight) in `tz`. */
export function zonedRange(start: Date, days: number, tz: string): { from: Date; to: Date } {
  return { from: zonedStart(start, tz), to: zonedStart(new Date(start.getTime() + days * DAY_MS), tz) };
}

/**
 * Where an hour typed for calendar day `date` (UTC midnight) is stored: 09:00 UTC that day, as entries always were,
 * unless that instant is another calendar day in `tz` (zones west of UTC-9); then 09:00 local.
 */
export function dayAnchor(date: Date, tz: string): Date {
  const utcNine = new Date(date.getTime() + 9 * 3_600_000);
  if (localDate(utcNine, tz).getTime() === date.getTime()) return utcNine;
  return new Date(zonedStart(date, tz).getTime() + 9 * 3_600_000);
}

/**
 * The latest moment, at or before `now`, that a daily (or weekly, with `weekday`: 0 = Sunday) `hour` came round in `tz`.
 * Jobs ask "has it passed since the last run?" instead of "is it that hour right now?": the live site's scheduler
 * runs once a day, so an exact-hour check would never match.
 */
export function lastOccurrence(now: Date, tz: string, hour: number, weekday?: number): Date {
  const today = localDate(now, tz);
  for (let back = 0; back <= 7; back++) {
    const day = new Date(today.getTime() - back * DAY_MS);
    if (weekday !== undefined && day.getUTCDay() !== weekday) continue;
    const wall = day.getTime() + hour * 3_600_000;
    const at = new Date(wall - offsetAt(new Date(wall - offsetAt(new Date(wall), tz)), tz));
    if (at <= now) return at;
  }
  throw new RangeError("no occurrence in the last week");
}

/** How late a scheduled reminder may still go out: one daily run, plus slack for a late start. */
export const CATCH_UP_MS = 26 * 3_600_000;

/** Whole calendar days from `start` (UTC midnight) to the day `instant` falls on in `tz`. */
export function dayIndex(start: Date, instant: Date, tz: string): number {
  return Math.round((localDate(instant, tz).getTime() - start.getTime()) / DAY_MS);
}
