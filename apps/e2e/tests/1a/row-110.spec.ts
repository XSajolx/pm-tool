import { test, expect } from "../../src/fixtures.js";
import { WEB_URL } from "../../src/stack-env.js";
import { openSettingsSection, uiSignIn } from "./auth-helpers.js";
import { json, path, workspace } from "./b-helpers.js";

const NOTICE = "You can view these settings. Only owners and admins can change them.";
type Calendar = { standardWeeklyHours: number; workingDays: number[]; holidays: { id: string; date: string; name: string; kind: string }[]; members: { userId: string; weeklyCapacityHours: number; workingDays: number[] | null }[] };
const ACC = "case says 200; POST answers 201 (NestJS default, no @HttpCode)";

test("TC-110-01 Set standard weekly hours and working days", async ({ browser, baseline, caseDrift }) => {
  caseDrift("The case also says 'timesheet and workload queries refetch'. Those are React-Query invalidations of queries that are not mounted on the Settings page, so there is no request to observe; the effect is asserted through the API instead (GET /api/time/calendar returns the saved values and a member's expected hours follow the new working days).");
  const ws = await workspace(baseline.orgA.id, "Hours Co", "Sakif");
  // Arrange: a week that needs changing (35h, Sat and Sun on), so the case's edits are real changes.
  expect((await ws.ownerApi.patch("time/calendar", { data: { standardWeeklyHours: 35, workingDays: [0, 1, 2, 3, 4, 5, 6] } })).status()).toBe(200);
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
  await ctx.close();
});

test("TC-110-02 Add a public holiday and a company closure", async ({ browser, baseline, caseDrift }) => {
  caseDrift(ACC + ". Asserted as 2xx.");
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
  await add("2026-12-16", "Victory Day", "Public holiday");
  await add("2026-12-31", "Year-end closure", "Company closure");

  const vd = page.locator("li").filter({ hasText: "Victory Day" });
  await expect(vd).toContainText("Wed, Dec 16");
  const vdPill = vd.getByText("holiday", { exact: true });
  await expect(vdPill).toBeVisible();
  await expect(vdPill).toHaveClass(/green/);
  const ye = page.locator("li").filter({ hasText: "Year-end closure" });
  await expect(ye).toContainText("Thu, Dec 31");
  const yePill = ye.getByText("closure", { exact: true });
  await expect(yePill).toBeVisible();
  await expect(yePill).toHaveClass(/amber/);

  const audit = await json<{ entries: { action: string }[] }>(await ws.ownerApi.get("audit"), "audit");
  expect(audit.entries.filter((e) => e.action === "holiday_added")).toHaveLength(2);
  await openSettingsSection(page, "Audit log");
  await expect(page.getByTestId("audit-log").getByRole("row").filter({ hasText: "holiday added" })).toHaveCount(2);
  await ctx.close();
});

test("TC-110-04 Expected hours drop on a holiday", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Expected Co");
  const rafi = await ws.add("member", "Rafi");
  const karim = await ws.add("member", "Karim");
  const week = "2026-12-14";
  // Rafi: 40h, Mon-Fri (the workspace default). Karim: 40h but not Wednesdays.
  expect((await ws.ownerApi.patch(`time/calendar/members/${rafi.acct.id}`, { data: { weeklyCapacityHours: 40 } })).status()).toBe(200);
  expect((await ws.ownerApi.patch(`time/calendar/members/${karim.acct.id}`, { data: { weeklyCapacityHours: 40, workingDays: [1, 2, 4, 5] } })).status()).toBe(200);
  const control = await json<{ expectedHours: number; holidays: unknown[] }>(await ws.ownerApi.get(`time/timesheet?week=${week}&userId=${rafi.acct.id}`));
  expect(control.expectedHours, "before the holiday exists the week is a full 40").toBe(40);
  expect((await ws.ownerApi.post("time/calendar/holidays", { data: { date: "2026-12-16T00:00:00.000Z", name: "Victory Day", kind: "holiday" } })).status()).toBeLessThan(300);

  // 1: Rafi's timesheet for the week of Dec 14 (two weeks ahead of the current week).
  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, rafi.acct.email, rafi.acct.password);
  await page.goto("/timesheets");
  const next = page.getByRole("button", { name: "›", exact: true });
  const sheet = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/time/timesheet" && new URL(r.url()).searchParams.get("week")!.slice(0, 10) >= week && r.status() === 200);
  await next.click();
  await next.click();
  await sheet;
  await expect(page.getByText("Dec 14 – Dec 20")).toBeVisible();
  const badge = page.getByTitle(/Logged this week vs your expected hours/);
  await expect(badge).toContainText("/32h");
  await expect(badge).toHaveAttribute("title", /after Victory Day/);
  await expect(page.getByText("🎌 Victory Day")).toBeVisible();
  const mine = await json<{ expectedHours: number; holidays: { name: string }[] }>(await (await ws.ownerApi.get(`time/timesheet?week=${week}&userId=${rafi.acct.id}`)));
  expect(mine.expectedHours).toBe(32);
  expect(mine.holidays.map((h) => h.name)).toEqual(["Victory Day"]);

  // 2: Resourcing for the same week (the board starts at the current week; Dec 14 is the third column).
  const board = await json<{ weeks: string[]; members: { userId: string; cells: { weekStart: string; available: number }[] }[] }>(await ws.ownerApi.get(`resourcing?from=${week}&weeks=1`));
  const cellOf = (id: string) => board.members.find((m) => m.userId === id)!.cells[0]!;
  expect(cellOf(rafi.acct.id).available).toBe(32);
  expect(cellOf(karim.acct.id).available, "a person whose working days exclude Wednesday still shows 40").toBe(40);
  const k = await json<{ expectedHours: number }>(await ws.ownerApi.get(`time/timesheet?week=${week}&userId=${karim.acct.id}`));
  expect(k.expectedHours).toBe(40);
  await page.goto("/resourcing");
  const row = page.getByRole("row").filter({ hasText: "Rafi" });
  await expect(row.locator("[title*='32h available']").first()).toBeVisible(); // the Dec 14 cell: capacity bar uses 32h
  await expect(row.locator("[title*='40h available']").first()).toBeVisible(); // the other weeks stay at 40
  const krow = page.getByRole("row").filter({ hasText: "Karim" });
  await expect(krow.locator("[title*='32h available']")).toHaveCount(0);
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
