import { test, expect } from "../../src/fixtures.js";
import { WEB_URL } from "../../src/stack-env.js";
import { openSettingsSection, uiSignIn } from "./auth-helpers.js";
import { json, path, workspace } from "./b-helpers.js";
import { mondayOf } from "../1b/c-helpers.js";

const NOTICE = "You can view these settings. Only owners and admins can change them.";
type Calendar = { standardWeeklyHours: number; workingDays: number[]; holidays: { id: string; date: string; name: string; kind: string }[]; members: { userId: string; weeklyCapacityHours: number; workingDays: number[] | null }[] };
const ACC = "case says 200; POST answers 201 (NestJS default, no @HttpCode)";

test("TC-110-01 Set standard weekly hours and working days", async ({ browser, baseline, caseDrift }) => {
  caseDrift("The case says 'timesheet and workload queries refetch'. That is a React-Query invalidation of queries that are not mounted on the Settings page, so no request exists to observe in the browser. The observable consequence is asserted instead: after the edits, a member's expected hours (GET /time/timesheet) and the workload figure (GET /time/workload) change from the 7-day arithmetic to the Mon-Fri arithmetic. The refetch itself is not asserted.");
  const ws = await workspace(baseline.orgA.id, "Hours Co", "Sakif");
  // Arrange: a week that needs changing (35h, Sat and Sun on), so the case's edits are real changes.
  expect((await ws.ownerApi.patch("time/calendar", { data: { standardWeeklyHours: 35, workingDays: [0, 1, 2, 3, 4, 5, 6] } })).status()).toBe(200);
  // Observable effect: a member and a Saturday holiday two weeks ahead. With Sat/Sun working days the holiday costs a day (40 - 40/7 = 34.3h); with Mon-Fri it costs nothing (40h).
  const member = await ws.add("member", "Mem");
  const DAY = 86_400_000;
  const now = new Date();
  const monday = new Date(mondayOf(now).getTime() + 14 * DAY); // this week in the workspace's timezone, plus two
  const week = monday.toISOString().slice(0, 10);
  const sat = new Date(monday.getTime() + 5 * DAY).toISOString().slice(0, 10);
  expect((await ws.ownerApi.post("time/calendar/holidays", { data: { date: `${sat}T00:00:00.000Z`, name: "Saturday closure", kind: "closure" } })).status()).toBeLessThan(300);
  const expectedFor = async () => ({
    sheet: (await json<{ expectedHours: number }>(await ws.ownerApi.get(`time/timesheet?week=${week}&userId=${member.acct.id}`))).expectedHours,
    load: (await json<{ people: { userId: string; expected: number }[] }>(await ws.ownerApi.get(`time/workload?week=${week}`))).people.find((p) => p.userId === member.acct.id)!.expected,
  });
  expect(await expectedFor()).toEqual({ sheet: 34.3, load: 34.3 });

  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, ws.owner.email, ws.owner.password);
  await openSettingsSection(page, "Working hours");
  const std = page.getByTestId("work-calendar").locator("section").first();
  const hours = std.getByLabel("Standard weekly hours");
  await expect(hours).toHaveValue("35");
  for (const d of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) await expect(std.getByRole("button", { name: d, exact: true })).toHaveAttribute("aria-pressed", "true");

  const p1 = page.waitForResponse(path("time/calendar", "PATCH"));
  await hours.fill("40");
  await hours.press("Tab");
  const r1 = await p1;
  expect(r1.status()).toBe(200);
  expect(r1.request().postDataJSON()).toEqual({ standardWeeklyHours: 40 });

  const p2 = page.waitForResponse(path("time/calendar", "PATCH"));
  await std.getByRole("button", { name: "Sat", exact: true }).click();
  const r2 = await p2;
  expect(r2.status()).toBe(200);
  expect(r2.request().postDataJSON()).toEqual({ workingDays: [0, 1, 2, 3, 4, 5] });
  await expect(std.getByRole("button", { name: "Sat", exact: true })).toHaveAttribute("aria-pressed", "false");

  const p3 = page.waitForResponse(path("time/calendar", "PATCH"));
  await std.getByRole("button", { name: "Sun", exact: true }).click();
  const r3 = await p3;
  expect(r3.status()).toBe(200);
  expect(r3.request().postDataJSON()).toEqual({ workingDays: [1, 2, 3, 4, 5] });
  const body = (await r3.json()) as Calendar;
  expect(body).toMatchObject({ standardWeeklyHours: 40, workingDays: [1, 2, 3, 4, 5] });
  for (const d of ["Mon", "Tue", "Wed", "Thu", "Fri"]) await expect(std.getByRole("button", { name: d, exact: true })).toHaveAttribute("aria-pressed", "true");
  for (const d of ["Sat", "Sun"]) await expect(std.getByRole("button", { name: d, exact: true })).toHaveAttribute("aria-pressed", "false");

  const saved = await json<Calendar>(await ws.ownerApi.get("time/calendar"));
  expect(saved).toMatchObject({ standardWeeklyHours: 40, workingDays: [1, 2, 3, 4, 5] });
  expect(await expectedFor(), "expected hours follow the new working days").toEqual({ sheet: 40, load: 40 });
  await ctx.close();
});

test("TC-110-02 Add a public holiday and a company closure", async ({ browser, baseline, caseDrift }) => {
  // The case's 2026-12-16 / 2026-12-31 are future days off; the settings list shows only upcoming days, so the same month-days are used in the
  // first year where Dec 16 is still ahead of the run date, and the weekday labels follow from that year.
  const now = new Date();
  const year = now.getTime() < Date.UTC(now.getUTCFullYear(), 11, 16) ? now.getUTCFullYear() : now.getUTCFullYear() + 1;
  const vdDate = `${year}-12-16`;
  const yeDate = `${year}-12-31`;
  const dayLabel = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  caseDrift(ACC + `. Asserted as 2xx. The case's dates 2026-12-16 / 2026-12-31 lie in the past on later runs (the list shows upcoming days off only); ${vdDate} / ${yeDate} are used, labelled "${dayLabel(vdDate)}" / "${dayLabel(yeDate)}".`);
  const ws = await workspace(baseline.orgA.id, "Holiday Co");
  const sajol = await ws.add("admin", "Sajol");
  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, sajol.acct.email, sajol.acct.password);
  await openSettingsSection(page, "Working hours");
  const add = async (date: string, name: string, kind: "Public holiday" | "Company closure") => {
    await page.getByLabel("Holiday date").fill(date);
    await page.getByPlaceholder("Name, e.g. Victory Day").fill(name);
    await page.getByLabel("Kind").selectOption({ label: kind });
    const res = page.waitForResponse(path("time/calendar/holidays", "POST"));
    await page.getByRole("button", { name: "Add day off" }).click();
    const r = await res;
    expect([200, 201]).toContain(r.status());
    const cal = (await r.json()) as Calendar;
    expect(cal.holidays.some((h) => h.name === name && h.date.slice(0, 10) === date)).toBe(true); // the full calendar comes back
    expect(cal).toHaveProperty("members");
    await expect(page.getByLabel("Holiday date")).toHaveValue("");
    await expect(page.getByPlaceholder("Name, e.g. Victory Day")).toHaveValue("");
  };
  await add(vdDate, "Victory Day", "Public holiday");
  await add(yeDate, "Year-end closure", "Company closure");

  const vd = page.locator("li").filter({ hasText: "Victory Day" });
  await expect(vd).toContainText(dayLabel(vdDate));
  const vdPill = vd.getByText("holiday", { exact: true });
  await expect(vdPill).toBeVisible();
  await expect(vdPill).toHaveClass(/green/);
  const ye = page.locator("li").filter({ hasText: "Year-end closure" });
  await expect(ye).toContainText(dayLabel(yeDate));
  const yePill = ye.getByText("closure", { exact: true });
  await expect(yePill).toBeVisible();
  await expect(yePill).toHaveClass(/amber/);

  const audit = await json<{ entries: { action: string }[] }>(await ws.ownerApi.get("audit"), "audit");
  expect(audit.entries.filter((e) => e.action === "holiday_added")).toHaveLength(2);
  await openSettingsSection(page, "Audit log");
  await expect(page.getByTestId("audit-log").getByRole("row").filter({ hasText: "holiday added" })).toHaveCount(2);
  await ctx.close();
});

test("TC-110-04 Expected hours drop on a holiday", async ({ browser, baseline, caseDrift }) => {
  caseDrift("case fixes the week of Dec 14 with a Wednesday Dec 16 holiday. The Resourcing board only shows the 12 weeks from now, so the target week is computed from the run date instead: the week starting two Mondays after this week, with the holiday on its Wednesday. Same arithmetic (40 - 1 x 8 = 32), no dependence on the calendar date of the run.");
  const ws = await workspace(baseline.orgA.id, "Expected Co");
  const rafi = await ws.add("member", "Rafi");
  const karim = await ws.add("member", "Karim");
  const DAY = 86_400_000;
  const mondayNow = mondayOf(new Date()); // this week in the workspace's timezone
  const monday = new Date(mondayNow.getTime() + 14 * DAY);
  const week = monday.toISOString().slice(0, 10);
  const wed = new Date(monday.getTime() + 2 * DAY).toISOString().slice(0, 10);
  const label = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const weekLabel = label(monday);
  // Rafi: 40h, Mon-Fri (the workspace default). Karim: 40h but not Wednesdays.
  expect((await ws.ownerApi.patch(`time/calendar/members/${rafi.acct.id}`, { data: { weeklyCapacityHours: 40 } })).status()).toBe(200);
  expect((await ws.ownerApi.patch(`time/calendar/members/${karim.acct.id}`, { data: { weeklyCapacityHours: 40, workingDays: [1, 2, 4, 5] } })).status()).toBe(200);
  const control = await json<{ expectedHours: number; holidays: unknown[] }>(await ws.ownerApi.get(`time/timesheet?week=${week}&userId=${rafi.acct.id}`));
  expect(control.expectedHours, "before the holiday exists the week is a full 40").toBe(40);
  expect((await ws.ownerApi.post("time/calendar/holidays", { data: { date: `${wed}T00:00:00.000Z`, name: "Victory Day", kind: "holiday" } })).status()).toBeLessThan(300);

  // 1: Rafi's timesheet for the target week: click the week arrows until the header reads that week (no assumption about where we start).
  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, rafi.acct.email, rafi.acct.password);
  await page.goto("/timesheets");
  const header = page.getByText(new RegExp(`^${weekLabel} – `));
  const shown = page.getByText(/^[A-Z][a-z]{2} \d+ – [A-Z][a-z]{2} \d+$/);
  await expect(shown).toBeVisible();
  for (let i = 0; i < 6 && !(await header.isVisible()); i++) {
    const before = await shown.textContent();
    await page.getByRole("button", { name: "›", exact: true }).click();
    await expect(shown).not.toHaveText(before!); // the page shows the next week before the header is read again
  }
  await expect(header).toBeVisible();
  const badge = page.getByTitle(/Logged this week vs your expected hours/);
  await expect(badge).toContainText("/32h");
  await expect(badge).toHaveAttribute("title", /after Victory Day/);
  await expect(page.getByText("🎌 Victory Day")).toBeVisible();
  const mine = await json<{ expectedHours: number; holidays: { name: string }[] }>(await ws.ownerApi.get(`time/timesheet?week=${week}&userId=${rafi.acct.id}`));
  expect(mine.expectedHours).toBe(32);
  expect(mine.holidays.map((h) => h.name)).toEqual(["Victory Day"]);

  // 2: Resourcing for the same week: the column whose header is the target week.
  const board = await json<{ weeks: string[]; members: { userId: string; cells: { weekStart: string; available: number }[] }[] }>(await ws.ownerApi.get(`resourcing?from=${week}&weeks=1`));
  const cellOf = (id: string) => board.members.find((m) => m.userId === id)!.cells[0]!;
  expect(cellOf(rafi.acct.id).available).toBe(32);
  expect(cellOf(karim.acct.id).available, "a person whose working days exclude Wednesday still shows 40").toBe(40);
  const k = await json<{ expectedHours: number }>(await ws.ownerApi.get(`time/timesheet?week=${week}&userId=${karim.acct.id}`));
  expect(k.expectedHours).toBe(40);
  await page.goto("/resourcing");
  await expect(page.locator("thead th").nth(3)).toBeVisible();
  const col = await page.locator("thead th").evaluateAll((ths, l) => ths.findIndex((t) => t.textContent?.trim() === l), weekLabel);
  expect(col, `Resourcing has a column for ${weekLabel}`).toBeGreaterThan(1);
  const cellTitle = (name: string, i: number) => page.getByRole("row").filter({ hasText: name }).locator("td").nth(i);
  await expect(cellTitle("Rafi", col).locator("[title*='32h available']")).toHaveCount(1); // capacity bar of that column uses 32h
  await expect(cellTitle("Karim", col).locator("[title*='40h available']")).toHaveCount(1);
  await expect(cellTitle("Rafi", col + 1).locator("[title*='40h available']")).toHaveCount(1); // the neighbouring week is untouched
  await expect(cellTitle("Karim", col).locator("[title*='32h available']")).toHaveCount(0);
  await ctx.close();
});

test("TC-110-08 Member cannot change the calendar", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Calendar RBAC Co");
  const rafi = await ws.add("member", "Rafi");
  const hol = await json<Calendar>(await ws.ownerApi.post("time/calendar/holidays", { data: { date: "2026-12-25T00:00:00.000Z", name: "Control day" } }));
  const holId = hol.holidays[0]!.id;
  // Positive control: the owner can do all four kinds of write.
  expect((await ws.ownerApi.patch("time/calendar", { data: { standardWeeklyHours: 38 } })).status()).toBe(200);
  expect((await ws.ownerApi.patch(`time/calendar/members/${rafi.acct.id}`, { data: { weeklyCapacityHours: 20 } })).status()).toBe(200);
  const before = await json<Calendar>(await ws.ownerApi.get("time/calendar"));

  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, rafi.acct.email, rafi.acct.password);
  await openSettingsSection(page, "Working hours");
  await expect(page.getByText(NOTICE)).toBeVisible();
  const cal = page.getByTestId("work-calendar");
  await expect(cal.getByLabel("Standard weekly hours")).toBeDisabled();
  for (const b of await cal.getByRole("button", { name: /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/ }).all()) await expect(b).toBeDisabled();
  await expect(cal.getByLabel("Holiday date")).toHaveCount(0); // no add form for a member
  await expect(cal.getByRole("button", { name: "Add day off" })).toHaveCount(0);
  await expect(cal.getByRole("button", { name: "Remove" })).toHaveCount(0);
  for (const s of await cal.locator("select").all()) await expect(s).toBeDisabled();
  for (const i of await cal.locator("input[type=number]").all()) await expect(i).toBeDisabled();

  const calls = [
    await rafi.api.patch("time/calendar", { data: { standardWeeklyHours: 1 } }),
    await rafi.api.post("time/calendar/holidays", { data: { date: "2026-12-26T00:00:00.000Z", name: "Nope" } }),
    await rafi.api.delete(`time/calendar/holidays/${holId}`),
    await rafi.api.patch(`time/calendar/members/${rafi.acct.id}`, { data: { weeklyCapacityHours: 99 } }),
  ];
  for (const c of calls) {
    expect(c.status(), c.url()).toBe(403);
    expect((await c.json()).message).toBe("Requires role: owner or admin");
  }
  expect((await rafi.api.get("time/calendar")).status()).toBe(200);
  expect(await json<Calendar>(await ws.ownerApi.get("time/calendar"))).toEqual(before);
  await ctx.close();
});

test("TC-110-09 Holidays and member hours are isolated per organisation", async ({ baseline }) => {
  const a = await workspace(baseline.orgA.id, "Calendar Org A");
  const b = await workspace(baseline.orgA.id, "Calendar Org B");
  const adminA = await a.add("admin", "Admin A");
  const uB = await b.add("member", "U_B");
  const hB = (await json<Calendar>(await b.ownerApi.post("time/calendar/holidays", { data: { date: "2026-12-16T00:00:00.000Z", name: "B holiday" } }))).holidays[0]!;
  const hA = (await json<Calendar>(await adminA.api.post("time/calendar/holidays", { data: { date: "2026-12-17T00:00:00.000Z", name: "A holiday" } }))).holidays.find((h) => h.name === "A holiday")!;
  const bBefore = await json<Calendar>(await b.ownerApi.get("time/calendar"));

  const r1 = await adminA.api.delete(`time/calendar/holidays/${hB.id}`);
  expect(r1.status()).toBe(404);
  expect((await r1.json()).message).toBe("Holiday not found");
  const r2 = await adminA.api.patch(`time/calendar/members/${uB.acct.id}`, { data: { weeklyCapacityHours: 1 } });
  expect(r2.status()).toBe(404);
  expect((await r2.json()).message).toBe("Member not found");
  const cal = await json<Calendar & { members: { userId: string; name: string }[] }>(await adminA.api.get("time/calendar"));
  expect(cal.holidays.map((h) => h.name)).toEqual(["A holiday"]);
  expect(cal.members.map((m) => m.userId)).not.toContain(uB.acct.id);
  expect(cal.members.map((m) => m.userId)).toContain(adminA.acct.id);
  // B untouched.
  expect(await json<Calendar>(await b.ownerApi.get("time/calendar"))).toEqual(bBefore);
  // Control: the same delete on A's own holiday works.
  expect((await adminA.api.delete(`time/calendar/holidays/${hA.id}`)).status()).toBe(200);
});
