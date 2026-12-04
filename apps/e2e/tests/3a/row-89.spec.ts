import { test, expect } from "../../src/fixtures.js";
import { PREV_WEEK, WEEK, cell, codesOf, day, entriesOf, json, project, sheetOf, signedInFixed, workspace } from "./helpers.js";
import { makeTask } from "../1a/b-helpers.js";

test("TC-89-01 Copy brings rows, not hours", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Copy Week Co");
  const rafi = await ws.add("member", "Rafi");
  const riverside = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const homepageQa = await makeTask(ws.ownerApi, riverside.listId, "Homepage QA");
  const admin = (await codesOf(ws.ownerApi)).Admin!;
  // Precondition: Rafi's week of 14 Sep has Riverside 30h, Riverside/Homepage QA 5h, Admin 2h; the week of 21 Sep is empty.
  for (let i = 0; i < 5; i++) await cell(rafi.api, riverside.id, day(PREV_WEEK, i), 6);
  await cell(rafi.api, riverside.id, day(PREV_WEEK, 0), 5, { taskId: homepageQa.id });
  await cell(rafi.api, admin.id, day(PREV_WEEK, 1), 2);
  const prev = await sheetOf(rafi.api, PREV_WEEK);
  expect(prev.rows.map((r) => [r.projectName, r.taskId ? "task" : "project", r.total])).toEqual([["Admin", "project", 2], ["Riverside", "project", 30], ["Riverside", "task", 5]]);
  expect((await sheetOf(rafi.api, WEEK)).grandTotal).toBe(0);
  const before = await entriesOf(ws.ownerApi, rafi.acct.id);

  const { page, ctx } = await signedInFixed(browser, rafi.acct);
  // 1: Timesheets for 21-27 Sep (the pinned clock makes it the current week)
  await page.getByRole("link", { name: "Timesheets" }).click();
  await expect(page.getByText("Sep 21 – Sep 27")).toBeVisible();
  await expect(page.getByText("Nothing logged this week")).toBeVisible();
  await expect(page.getByText("0h/40h")).toBeVisible();

  // 2: Copy last week's rows - every API request made from here on is recorded
  const calls: string[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith("/api/")) calls.push(`${r.method()} ${u.pathname}${u.search}`);
  });
  const copyCall = page.waitForResponse((r) => r.request().method() === "GET" && new URL(r.url()).pathname === "/api/time/timesheet");
  await page.getByRole("button", { name: "⧉ Copy last week's rows" }).click();
  const res = await copyCall;
  expect(res.status()).toBe(200);
  const week = new URL(res.url()).searchParams.get("week")!;
  expect(new Date(week).getTime()).toBeGreaterThanOrEqual(PREV_WEEK.getTime()); // the previous week: Mon 14 .. Sun 20 Sep
  expect(new Date(week).getTime()).toBeLessThan(WEEK.getTime());

  const grid = page.locator("tbody").getByRole("row");
  await expect(grid).toHaveCount(3);
  await expect(page.getByText("3 rows from last week")).toBeVisible();
  // Admin (internal), Riverside, Riverside > Homepage QA, in that order
  await expect(grid.nth(0)).toContainText("Admin");
  await expect(grid.nth(0)).toContainText("internal");
  await expect(grid.nth(1)).toContainText("Riverside");
  await expect(grid.nth(1)).not.toContainText("Homepage QA");
  await expect(grid.nth(2)).toContainText("Riverside");
  await expect(grid.nth(2)).toContainText("↳ Homepage QA");
  for (let i = 0; i < 3; i++) {
    const inputs = grid.nth(i).getByRole("spinbutton");
    await expect(inputs).toHaveCount(7);
    for (let c = 0; c < 7; c++) {
      await expect(inputs.nth(c)).toHaveValue(""); // an empty cell, drawn as the "–" placeholder
      await expect(inputs.nth(c)).toHaveAttribute("placeholder", "–");
    }
    await expect(grid.nth(i).getByRole("cell").last()).toHaveText("–"); // row total
  }
  const foot = page.locator("tfoot").getByRole("cell");
  await expect(foot.nth(1)).toHaveText("–"); // Monday total
  await expect(foot.last()).toHaveText("0h"); // grand total stays 0h
  await expect(page.getByText("0h/40h")).toBeVisible();

  // network: only a GET of the previous week - no PUT/POST
  expect(calls.filter((c) => !c.startsWith("GET "))).toEqual([]);
  expect(calls).toEqual([`GET /api/time/timesheet?week=${encodeURIComponent(week)}`]);

  // nothing was written: the owner reads back the same entries and an empty week
  expect(await entriesOf(ws.ownerApi, rafi.acct.id)).toEqual(before);
  expect((await sheetOf(rafi.api, WEEK)).grandTotal).toBe(0);
  await ctx.close();
});
