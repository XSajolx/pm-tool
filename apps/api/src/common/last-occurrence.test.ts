import { describe, expect, it } from "vitest";
import { isDigestDue } from "../modules/notifications/digest.service.js";
import { lastOccurrence } from "./workspace-time.js";

const at = (iso: string) => new Date(iso);
const DHAKA = "Asia/Dhaka";

describe("lastOccurrence", () => {
  it("finds the workspace's own Friday 4pm, not the server's", () => {
    expect(lastOccurrence(at("2026-12-26T03:00:00Z"), DHAKA, 16, 5).toISOString()).toBe("2026-12-25T10:00:00.000Z");
  });
  it("counts the hour as reached on the dot, and goes back a week a minute earlier", () => {
    expect(lastOccurrence(at("2026-12-25T10:00:00Z"), DHAKA, 16, 5).toISOString()).toBe("2026-12-25T10:00:00.000Z");
    expect(lastOccurrence(at("2026-12-25T09:59:00Z"), DHAKA, 16, 5).toISOString()).toBe("2026-12-18T10:00:00.000Z");
  });
  it("follows daylight saving", () => {
    expect(lastOccurrence(at("2026-03-08T20:00:00Z"), "America/New_York", 9).toISOString()).toBe("2026-03-08T13:00:00.000Z");
    expect(lastOccurrence(at("2026-03-07T20:00:00Z"), "America/New_York", 9).toISOString()).toBe("2026-03-07T14:00:00.000Z");
  });
});

describe("isDigestDue, with one run a day at 03:00 UTC (9am in Dhaka)", () => {
  const daily = (hour: number) => ({ frequency: "daily" as const, hour, weekday: 1, inApp: true, email: true });
  const long = at("2026-01-01T00:00:00Z");
  const run = (day: number) => at(`2026-12-${day}T03:00:00Z`);
  it("sends one a day whatever hour was picked", () => {
    for (const hour of [0, 8, 9, 10, 17, 23]) {
      expect(isDigestDue(daily(hour), run(22), long, run(23), DHAKA), `hour ${hour}`).toBe(true);
      expect(isDigestDue(daily(hour), run(23), long, at("2026-12-23T03:10:00Z"), DHAKA), `hour ${hour}, second run`).toBe(false);
    }
  });
  it("sends a weekly one once, on or right after its day", () => {
    const weekly = { ...daily(17), frequency: "weekly" as const, weekday: 1 };
    expect([20, 21, 22, 23, 24].map((d) => isDigestDue(weekly, d > 22 ? run(22) : at("2026-12-15T03:00:00Z"), long, run(d), DHAKA))).toEqual([false, false, true, false, false]);
  });
  it("does not send yesterday's hour to someone who switched it on afterwards", () => {
    expect(isDigestDue(daily(17), null, at("2026-12-23T02:00:00Z"), run(23), DHAKA)).toBe(false);
  });
});
