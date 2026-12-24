import { describe, expect, it } from "vitest";
import { calendarDay, dayAnchor, dayIndex, isValidTimeZone, localDate, mondayOf, weekOf, weekOfKey, zonedRange, zonedStart } from "./workspace-time.js";

const d = (s: string) => new Date(s);
const iso = (x: Date) => x.toISOString();

describe("localDate / weekOf", () => {
  it("Monday 02:00 in Dhaka is Monday, not last Sunday (the bug)", () => {
    const now = d("2026-12-20T20:00:00Z"); // 02:00 Monday 21 Dec in Dhaka, still Sunday in UTC
    expect(iso(localDate(now, "Asia/Dhaka"))).toBe("2026-12-21T00:00:00.000Z");
    expect(iso(weekOf(now, "Asia/Dhaka"))).toBe("2026-12-21T00:00:00.000Z");
    expect(iso(weekOf(now, "UTC"))).toBe("2026-12-14T00:00:00.000Z");
  });
  it("west of UTC the same instant is still Sunday", () => {
    expect(iso(localDate(d("2026-12-21T02:00:00Z"), "America/New_York"))).toBe("2026-12-20T00:00:00.000Z");
  });
  it("a plain date is taken as written, an instant is placed in the zone", () => {
    expect(iso(calendarDay("2026-12-21", "America/New_York"))).toBe("2026-12-21T00:00:00.000Z");
    expect(iso(calendarDay("2026-12-20T20:00:00.000Z", "Asia/Dhaka"))).toBe("2026-12-21T00:00:00.000Z");
  });
  it("mondayOf keeps Monday and walks back from Sunday", () => {
    expect(iso(mondayOf(d("2026-12-21T00:00:00Z")))).toBe("2026-12-21T00:00:00.000Z");
    expect(iso(mondayOf(d("2026-12-27T00:00:00Z")))).toBe("2026-12-21T00:00:00.000Z");
  });
});

describe("zonedStart / zonedRange / dayIndex", () => {
  it("a Dhaka day starts at 18:00 UTC the day before", () => {
    expect(iso(zonedStart(d("2026-12-21T00:00:00Z"), "Asia/Dhaka"))).toBe("2026-12-20T18:00:00.000Z");
    const r = zonedRange(d("2026-12-21T00:00:00Z"), 7, "Asia/Dhaka");
    expect([iso(r.from), iso(r.to)]).toEqual(["2026-12-20T18:00:00.000Z", "2026-12-27T18:00:00.000Z"]);
  });
  it("UTC is unchanged from the old behaviour", () => {
    expect(iso(zonedStart(d("2026-12-21T00:00:00Z"), "UTC"))).toBe("2026-12-21T00:00:00.000Z");
  });
  it("handles a DST change (New York, 8 Mar 2026: 23-hour day)", () => {
    expect(iso(zonedStart(d("2026-03-08T00:00:00Z"), "America/New_York"))).toBe("2026-03-08T05:00:00.000Z");
    expect(iso(zonedStart(d("2026-03-09T00:00:00Z"), "America/New_York"))).toBe("2026-03-09T04:00:00.000Z");
  });
  it("dayIndex buckets an entry by its local day", () => {
    const monday = d("2026-12-21T00:00:00Z");
    expect(dayIndex(monday, d("2026-12-20T20:00:00Z"), "Asia/Dhaka")).toBe(0); // 02:00 Monday local
    expect(dayIndex(monday, d("2026-12-21T19:00:00Z"), "Asia/Dhaka")).toBe(1); // 01:00 Tuesday local
  });
});

describe("dayAnchor", () => {
  it("keeps 09:00 UTC wherever that is still the same calendar day", () => {
    const tue = d("2026-09-22T00:00:00Z");
    expect(iso(dayAnchor(tue, "Asia/Dhaka"))).toBe("2026-09-22T09:00:00.000Z");
    expect(iso(dayAnchor(tue, "Pacific/Auckland"))).toBe("2026-09-22T09:00:00.000Z");
    expect(iso(dayAnchor(tue, "UTC"))).toBe("2026-09-22T09:00:00.000Z");
  });
  it("falls back to 09:00 local far west of UTC (Hawaii: 09:00 UTC is still the day before)", () => {
    expect(iso(dayAnchor(d("2026-09-22T00:00:00Z"), "Pacific/Honolulu"))).toBe("2026-09-22T19:00:00.000Z");
  });
});

describe("isValidTimeZone", () => {
  it("accepts IANA names and rejects junk", () => {
    expect(isValidTimeZone("Asia/Dhaka")).toBe(true);
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
  });
});

describe("weekOfKey", () => {
  it("reads a week key the board handed out as a calendar date, not an instant (west of UTC)", () => {
    // As an instant this is Sunday 19:00 in New York - weekOf would give the week before.
    expect(iso(weekOf("2026-12-21T00:00:00.000Z", "America/New_York"))).toBe("2026-12-14T00:00:00.000Z");
    expect(iso(weekOfKey("2026-12-21T00:00:00.000Z", "America/New_York"))).toBe("2026-12-21T00:00:00.000Z");
    expect(iso(weekOfKey("2026-12-23", "Pacific/Honolulu"))).toBe("2026-12-21T00:00:00.000Z");
  });
  it("still places a real instant in the zone", () => {
    expect(iso(weekOfKey("2026-12-21T03:00:00.000Z", "America/New_York"))).toBe("2026-12-14T00:00:00.000Z");
  });
});
