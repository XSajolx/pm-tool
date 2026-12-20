/** Harness regression tests (no TC id, so the results report skips them): days and weeks follow the workspace's timezone (2026-12-21). */
import { test, expect } from "../../src/fixtures.js";
import { json, project, workspace } from "./helpers.js";

type Sheet = { weekStart: string; days: string[]; rows: { projectId: string; hours: number[] }[] };

test("Regression: Monday 02:00 in Dhaka is already the new week; the same instant is last Sunday in a UTC workspace", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Timezone Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  expect((await json<{ timezone: string }>(await ws.ownerApi.get("time/calendar"), "calendar")).timezone).toBe("Asia/Dhaka");

  // One hour tracked from 02:30 on Monday 21 Dec in Dhaka (Sunday 20:30 in UTC).
  await json(await rafi.api.post("time/entries", { data: { projectId: p.id, startedAt: "2026-12-20T20:30:00.000Z", durationSeconds: 3600 } }), "log 1 h");
  const mondayMorning = "2026-12-20T20:00:00.000Z"; // 02:00 Monday in Dhaka: "this week" as the page asks for it

  const dhaka = await json<Sheet>(await rafi.api.get(`time/timesheet?week=${encodeURIComponent(mondayMorning)}`), "sheet in Dhaka");
  expect(dhaka.weekStart).toBe("2026-12-21T00:00:00.000Z");
  expect(dhaka.rows.find((r) => r.projectId === p.id)?.hours).toEqual([1, 0, 0, 0, 0, 0, 0]); // Monday's column

  // Control: the same workspace on UTC puts both the instant and the hour in the week before, on Sunday.
  await json(await ws.ownerApi.patch("time/calendar", { data: { timezone: "UTC" } }), "switch to UTC");
  const utc = await json<Sheet>(await rafi.api.get(`time/timesheet?week=${encodeURIComponent(mondayMorning)}`), "sheet in UTC");
  expect(utc.weekStart).toBe("2026-12-14T00:00:00.000Z");
  expect(utc.rows.find((r) => r.projectId === p.id)?.hours).toEqual([0, 0, 0, 0, 0, 0, 1]);

  // A timesheet cell is a calendar day whatever the zone: 4 h typed into Monday land on Monday.
  await json(await ws.ownerApi.patch("time/calendar", { data: { timezone: "America/New_York" } }), "switch to New York");
  await json(await rafi.api.put("time/timesheet", { data: { projectId: p.id, date: "2026-12-21T00:00:00.000Z", hours: 4 } }), "type 4 h on Monday");
  const ny = await json<Sheet>(await rafi.api.get("time/timesheet?week=2026-12-21"), "sheet in New York");
  expect(ny.weekStart).toBe("2026-12-21T00:00:00.000Z");
  expect(ny.rows.find((r) => r.projectId === p.id)?.hours[0]).toBe(4);

  // Only real zones are accepted, and only owners/admins may change it.
  const bad = await ws.ownerApi.patch("time/calendar", { data: { timezone: "Mars/Olympus" } });
  expect(bad.status()).toBe(400);
  expect((await rafi.api.patch("time/calendar", { data: { timezone: "UTC" } })).status()).toBe(403);
});
