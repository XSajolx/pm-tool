import type { Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { addDays, approveWeek, isoDay, logTime, mondayOf, pinnedToday, seedTimerEntry, signedInAt, type Entry } from "./c-helpers.js";
import { ctxFor, json, path, project, workspace } from "./helpers.js";

type Sheet = { userId: string; rows: { projectId: string; projectName: string; taskId: string | null; hours: number[]; total: number }[]; totals: number[]; grandTotal: number; expectedHours: number };
const msg = async (r: { json(): Promise<any> }) => ((await r.json()) as { message: string }).message;
const runMonday = () => mondayOf(new Date(`${pinnedToday()}T12:00:00Z`));
const at9 = (d: Date) => new Date(`${isoDay(d)}T09:00:00.000Z`);
const MON = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
/** The grid row of a project (first cell column is the project name). */
const gridRow = (page: Page, name: string) => page.locator("tbody tr").filter({ has: page.locator("td").first().getByText(name, { exact: false }) }).first();
const cell = (page: Page, name: string, dayIndex: number) => gridRow(page, name).locator("td").nth(1 + dayIndex).locator("input, div");
const enterHours = async (page: Page, name: string, dayIndex: number, v: string) => {
  const input = gridRow(page, name).locator("td").nth(1 + dayIndex).locator("input");
  await input.fill(v);
  await input.press("Enter");
};
const putCell = (r: { url(): string; request(): { method(): string } }) => new URL(r.url()).pathname === "/api/time/timesheet" && r.request().method() === "PUT";

test("TC-88-01 Grid renders current week with expected hours pill", async ({ browser, baseline, caseDrift }) => {
  caseDrift("the case fixes Mon 21 - Sun 27 Sep and a header written \"21 Sep – 27 Sep\"; the grid shows the run date's own week (browser clock pinned, timezone UTC) and the product formats the range with the browser locale (en-US: \"Sep 21 – Sep 27\"), so the check is the same week/format-independent content. Entries, capacity (40h), pill (\"3h/40h\"), sorting, today highlight, weekend shading and footer are asserted as written.");
  const ws = await workspace(baseline.orgA.id, "Grid Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const codes = await json<{ id: string; name: string }[]>(await rafi.api.get("time/codes"), "codes");
  const admin = codes.find((c) => c.name === "Admin")!;
  const monday = runMonday();
  await logTime(rafi.api, p.id, at9(monday), 7200);
  await logTime(rafi.api, admin.id, at9(addDays(monday, 1)), 3600);

  const { page, ctx } = await signedInAt(browser, rafi.acct, { pin: true });
  await page.getByRole("link", { name: "Timesheets" }).click();
  const fmt = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  await expect(page.getByText(`${fmt(monday)} – ${fmt(addDays(monday, 6))}`)).toBeVisible();
  await expect(page.getByText(/^3h\/40h$/)).toBeVisible();
  const names = await page.locator("tbody tr td:first-child .font-medium").allTextContents();
  expect(names.map((n) => n.replace(/internal$/, "").trim())).toEqual(["Admin", "Riverside"]); // sorted by name
  await expect(gridRow(page, "Admin")).toContainText("internal");
  // Header: today highlighted (indigo), Sat/Sun carry the "Not a working day" title.
  const heads = page.locator("thead th").filter({ hasText: /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d+/ });
  await expect(heads).toHaveCount(7);
  const todayIdx = (new Date(`${pinnedToday()}T12:00:00Z`).getUTCDay() + 6) % 7;
  for (let i = 0; i < 7; i++) {
    const h = heads.nth(i);
    await expect(h).toContainText(`${MON[i]} ${addDays(monday, i).getUTCDate()}`);
    if (i === todayIdx) await expect(h).toHaveClass(/text-indigo-700/);
    else await expect(h).not.toHaveClass(/text-indigo-700/);
    if (i >= 5) {
      await expect(h).toHaveAttribute("title", "Not a working day");
      await expect(h).toHaveClass(/bg-slate-50/); // shaded
    } else {
      await expect(h).not.toHaveAttribute("title", "Not a working day");
      await expect(h).not.toHaveClass(/bg-slate-50/);
    }
  }
  // Footer totals: Mon 2h, Tue 1h, grand 3h; the cells carry the entries.
  const foot = page.locator("tfoot td");
  await expect(foot.nth(1)).toHaveText("2h");
  await expect(foot.nth(2)).toHaveText("1h");
  await expect(foot.last()).toHaveText("3h");
  await expect(cell(page, "Riverside", 0)).toHaveValue("2");
  await expect(cell(page, "Admin", 1)).toHaveValue("1");
  await ctx.close();
});

test("TC-88-02 Typing a cell creates a timesheet-source entry at 09:00 UTC", async ({ browser, baseline, caseDrift }) => {
  caseDrift("the case fixes Tue 22 Sep 2026; the run date's own Tuesday is used (browser clock pinned), and the row \"Riverside\" is added through the grid's own add-row picker.");
  const ws = await workspace(baseline.orgA.id, "Cell Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const tue = addDays(runMonday(), 1);

  const { page, ctx } = await signedInAt(browser, rafi.acct, { pin: true });
  await page.goto("/timesheets");
  await expect(page.getByText("Nothing logged this week")).toBeVisible();
  await page.getByRole("combobox").filter({ hasText: "+ Add row for project…" }).selectOption({ label: "Riverside" });
  await page.getByRole("button", { name: "Add row", exact: true }).click();
  const put = page.waitForResponse(putCell);
  await enterHours(page, "Riverside", 1, "4");
  const res = await put;
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
  const rows = await json<Entry[]>(await rafi.api.get(`time/entries?from=${isoDay(tue)}&to=${isoDay(addDays(tue, 1))}`), "entries");
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ source: "timesheet", startedAt: `${isoDay(tue)}T09:00:00.000Z`, durationSeconds: 14400, billable: true, projectId: p.id });
  await expect(cell(page, "Riverside", 1)).toHaveValue("4");
  await expect(gridRow(page, "Riverside").locator("td").last()).toHaveText("4h");
  await expect(page.locator("tfoot td").nth(2)).toHaveText("4h");
  await expect(page.locator("tfoot td").last()).toHaveText("4h");
  await ctx.close();
});

test("TC-88-03 Cell value is a day total that preserves timer/manual entries", async ({ browser, baseline, caseDrift }) => {
  caseDrift("the case fixes Wed 23 Sep 2026; the run date's own Wednesday is used (browser clock pinned). The timer-source entry is arranged in the table because the timer API only starts \"now\".");
  const ws = await workspace(baseline.orgA.id, "Day Total Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const wed = addDays(runMonday(), 2);
  const timerId = await seedTimerEntry(ws.orgId, rafi.acct.id, p.id, at9(wed), 3600);
  const day = async () => json<Entry[]>(await rafi.api.get(`time/entries?from=${isoDay(wed)}&to=${isoDay(addDays(wed, 1))}`), "entries");

  const { page, ctx } = await signedInAt(browser, rafi.acct, { pin: true });
  await page.goto("/timesheets");
  await expect(cell(page, "Riverside", 2)).toHaveValue("1");
  const put1 = page.waitForResponse(putCell);
  await enterHours(page, "Riverside", 2, "3");
  expect((await put1).status()).toBe(200);
  await expect(cell(page, "Riverside", 2)).toHaveValue("3"); // 3h shown in total
  let rows = await day();
  expect(rows.map((r) => [r.source, r.durationSeconds]).sort()).toEqual([["timer", 3600], ["timesheet", 7200]]);
  expect(rows.find((r) => r.id === timerId)).toMatchObject({ source: "timer", durationSeconds: 3600 }); // untouched

  const put2 = page.waitForResponse(putCell);
  await enterHours(page, "Riverside", 2, "0.5");
  expect((await put2).status()).toBe(200);
  await expect(cell(page, "Riverside", 2)).toHaveValue("1"); // back to the tracked hour
  rows = await day();
  expect(rows.map((r) => [r.source, r.durationSeconds])).toEqual([["timer", 3600]]); // the timesheet entry is gone
  expect(rows.every((r) => r.durationSeconds > 0)).toBe(true);
  await ctx.close();
});

test("TC-88-06 Member cannot open another person's grid; admin can edit it", async ({ browser, baseline, caseDrift }) => {
  caseDrift("the case fixes the week of 2026-09-21; the run date's own week is used (browser clock pinned).");
  const ws = await workspace(baseline.orgA.id, "Grid Rbac Co");
  const rafi = await ws.add("member", "Rafi");
  const sajol = await ws.add("admin", "Sajol");
  const mina = await ws.add("member", "Mina");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: sajol.acct }, { acct: mina.acct }]);
  const monday = runMonday();
  const tue = addDays(monday, 1);
  await logTime(mina.api, p.id, at9(monday), 3600); // gives Mina's grid a Riverside row

  // Steps 1-2 as Rafi.
  const get = await rafi.api.get(`time/timesheet?week=${isoDay(monday)}&userId=${mina.acct.id}`);
  expect(get.status()).toBe(403);
  expect(await msg(get)).toBe("Only admins can view other people's time");
  const put = await rafi.api.put("time/timesheet", { data: { projectId: p.id, date: isoDay(tue), hours: 2, userId: mina.acct.id } });
  expect(put.status()).toBe(403);
  expect(await msg(put)).toBe("Only admins can view other people's time");
  expect((await json<Entry[]>(await mina.api.get(`time/entries?userId=${mina.acct.id}`), "mina")).map((e) => e.source)).toEqual(["manual"]); // nothing written
  // Control: Rafi's own grid works, and so does the admin's read of Mina's.
  expect((await rafi.api.get(`time/timesheet?week=${isoDay(monday)}`)).status()).toBe(200);
  expect((await json<Sheet>(await sajol.api.get(`time/timesheet?week=${isoDay(monday)}&userId=${mina.acct.id}`), "admin read")).grandTotal).toBe(1);

  // Step 3 as Sajol in the browser.
  const { page, ctx } = await signedInAt(browser, sajol.acct, { pin: true });
  await page.goto("/timesheets");
  await page.getByRole("combobox").filter({ hasText: "My timesheet" }).selectOption({ label: "Mina" });
  await expect(cell(page, "Riverside", 0)).toHaveValue("1"); // Mina's week
  const putReq = page.waitForRequest((r) => putCell({ url: () => r.url(), request: () => r }));
  const putRes = page.waitForResponse(putCell);
  await enterHours(page, "Riverside", 1, "2");
  expect((await putReq).postDataJSON()).toMatchObject({ userId: mina.acct.id, projectId: p.id, hours: 2 });
  expect((await putRes).status()).toBe(200);
  const stored = await json<Entry[]>(await sajol.api.get(`time/entries?userId=${mina.acct.id}`), "mina entries");
  const ts = stored.filter((e) => e.source === "timesheet");
  expect(ts).toHaveLength(1);
  expect(ts[0]).toMatchObject({ userId: mina.acct.id, durationSeconds: 7200 });
  expect((await json<Entry[]>(await sajol.api.get(`time/entries?userId=${sajol.acct.id}`), "sajol entries"))).toEqual([]); // not stored under the admin
  await ctx.close();
});

test("TC-88-08 Cross-org project cannot be written into a grid cell", async ({ baseline, caseDrift }) => {
  caseDrift("the case fixes the date 2026-09-22; the run date's own Tuesday is used.");
  const a = await workspace(baseline.orgA.id, "Grid Tenant A");
  const b = await workspace(baseline.orgA.id, "Grid Tenant B");
  const rafi = await a.add("member", "Rafi");
  const sajol = await a.add("admin", "Sajol");
  const pa = await project(a, "Riverside", [{ acct: rafi.acct }]);
  const bUser = await b.add("member", "Olga");
  const pb = await project(b, "Acme Site", [{ acct: bUser.acct }]); // Olga logs on Acme Site, so she is on it (members log only on their projects, TC-84-04)
  const monday = runMonday();
  const tue = addDays(monday, 1);
  await logTime(b.ownerApi, pb.id, at9(monday), 3600, { description: "B only" });
  await logTime(bUser.api, pb.id, at9(monday), 1800);
  // Control: a cell for her own project is accepted.
  expect((await rafi.api.put("time/timesheet", { data: { projectId: pa.id, date: isoDay(tue), hours: 1 } })).status()).toBe(200);

  const put = await rafi.api.put("time/timesheet", { data: { projectId: pb.id, date: isoDay(tue), hours: 1 } });
  expect(put.status()).toBe(400);
  expect(await msg(put)).toBe("Project not found in this organization");
  for (const user of [bUser.acct.id, b.owner.id]) {
    const grid = await sajol.api.get(`time/timesheet?week=${isoDay(monday)}&userId=${user}`);
    expect(grid.status()).toBe(200);
    const sheet = (await grid.json()) as Sheet;
    expect(sheet.rows).toEqual([]);
    expect(sheet.grandTotal).toBe(0);
  }
  // The org B user's own grid does hold the hours (so "empty" above is isolation, not an empty fixture).
  expect((await json<Sheet>(await bUser.api.get(`time/timesheet?week=${isoDay(monday)}`), "B own grid")).grandTotal).toBe(0.5);
});

test("TC-88-13 Locked week is read-only with banner", async ({ browser, baseline, caseDrift }) => {
  caseDrift("the case fixes the week of 14-20 Sep 2026 approved on 18 Sep; the run date's previous week is used (reached with the grid's ‹ button) and it was approved today, so the banner date is today's date in the context's timezone (UTC, en-US). The \"week of ...\" date in the API message is that week's Monday in the server locale.");
  const ws = await workspace(baseline.orgA.id, "Locked Grid Co");
  const rafi = await ws.add("member", "Rafi");
  const sajol = await ws.add("admin", "Sajol");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: sajol.acct }]);
  const prev = addDays(runMonday(), -7);
  await logTime(rafi.api, p.id, at9(addDays(prev, 2)), 3600);
  await approveWeek(rafi.api, sajol.api, prev);
  const sheet = await json<{ submission: { decidedAt: string; status: string } }>(await rafi.api.get(`time/timesheet?week=${isoDay(prev)}`), "sheet");
  expect(sheet.submission.status).toBe("approved");
  const approvedOn = new Date(sheet.submission.decidedAt).toLocaleDateString("en-US", { timeZone: "UTC" });

  const { page, ctx } = await signedInAt(browser, rafi.acct, { pin: true });
  await page.goto("/timesheets");
  // Control: this (open) week is editable and has the picker.
  await expect(page.getByRole("combobox").filter({ hasText: "+ Add row for project…" })).toBeVisible();
  await page.getByRole("button", { name: "‹", exact: true }).click();
  const fmt = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  await expect(page.getByText(`${fmt(prev)} – ${fmt(addDays(prev, 6))}`)).toBeVisible();
  await expect(page.getByText(`🔒 This week is approved by Sajol on ${approvedOn} and its hours are locked.`)).toBeVisible();
  await expect(page.locator("tbody input")).toHaveCount(0); // cells are plain text
  await expect(gridRow(page, "Riverside").locator("td").nth(3)).toHaveText("1h");
  // Step 2: clicking a cell does nothing (no input appears, no write is sent).
  let wrote = false;
  page.on("request", (r) => { if (r.method() === "PUT" && new URL(r.url()).pathname === "/api/time/timesheet") wrote = true; });
  await gridRow(page, "Riverside").locator("td").nth(3).click();
  await page.keyboard.type("5");
  await page.keyboard.press("Enter");
  await expect(page.locator("tbody input")).toHaveCount(0);
  await expect(gridRow(page, "Riverside").locator("td").nth(3)).toHaveText("1h");
  expect(wrote).toBe(false);
  await expect(page.getByRole("combobox").filter({ hasText: "+ Add row for project…" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Copy last week's rows/ })).toHaveCount(0);

  const put = await rafi.api.put("time/timesheet", { data: { projectId: p.id, date: isoDay(addDays(prev, 2)), hours: 5 } });
  expect(put.status()).toBe(403);
  expect(await msg(put)).toBe(`The week of ${prev.toLocaleDateString("en-US")} is approved and locked - ask a project manager to unlock it before changing hours`);
  await ctx.close();
});
