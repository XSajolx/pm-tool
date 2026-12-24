import type { Page } from "@playwright/test";
import { test, expect as baseExpect } from "../../src/fixtures.js";

// These specs run beside the whole suite on 4 workers; the app can be slow to settle, so web-first assertions get 30 s (the first visit to a route can trigger a Vite dependency re-optimisation and page reload).
const expect = baseExpect.configure({ timeout: 30_000 });
test.describe.configure({ timeout: 90_000 });
import { logTime, signedInAt } from "./c-helpers.js";
import { ctxFor, json, makeTask, project, withSql, workspace } from "./helpers.js";
import { API_URL } from "../../src/stack-env.js";

const panel = (page: Page) => page.getByTestId("task-panel");
const estimate = (page: Page) => panel(page).getByPlaceholder("e.g. 2h 30m");
/** The "Logged ..." indicator (its title carries "logged"). */
const indicator = (page: Page) => panel(page).locator('span[title*="logged"]').first();
const bar = (page: Page) => indicator(page).locator("span.h-1\\.5 > span");
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

async function setup(baseline: any, name: string) {
  const ws = await workspace(baseline.orgA.id, name);
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const task = await makeTask(rafi.api, p.listId, "RIV-12 homepage copy");
  return { ws, rafi, p, task };
}

test("TC-95-01 Estimate parsing and formatting", async ({ browser, baseline }) => {
  const { rafi, task } = await setup(baseline, "Est Parse Co");
  const { page, ctx } = await signedInAt(browser, rafi.acct);
  const patches: any[] = [];
  page.on("request", (r) => {
    if (r.method() === "PATCH" && new URL(r.url()).pathname === `/api/tasks/${task.id}`) patches.push(r.postDataJSON());
  });
  await page.goto(`/t/${task.id}`);
  await expect(estimate(page)).toBeVisible();
  const commit = async (text: string, key: "Enter" | "blur") => {
    await estimate(page).fill(text);
    if (key === "Enter") await estimate(page).press("Enter");
    else await estimate(page).blur();
  };
  // Negative checks (unchanged value, unparsable text) are proven by the ORDER of the recorded PATCH bodies at the end: a stray request would appear between its neighbours.
  // The blur handler fires its request synchronously, so a stray PATCH is recorded before the next step starts.

  await commit("2h 30m", "Enter");
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toEqual({ timeEstimateMinutes: 150 });
  await expect(estimate(page)).toHaveValue("2h 30m");

  await commit("1.5", "blur");
  await expect.poll(() => patches.length).toBe(2);
  expect(patches[1]).toEqual({ timeEstimateMinutes: 90 });
  await expect(estimate(page)).toHaveValue("1h 30m");

  await commit("90m", "blur"); // 90 again: unchanged, no PATCH (the field keeps the typed text; the blur handler runs synchronously)

  await commit("1d", "blur");
  await expect.poll(() => patches.length).toBe(3);
  expect(patches[2]).toEqual({ timeEstimateMinutes: 480 });
  await expect(estimate(page)).toHaveValue("8h");

  await commit("banana", "blur"); // unparsable: no PATCH, field reverts
  await expect(estimate(page)).toHaveValue("8h");

  await commit("", "blur");
  await expect.poll(() => patches.length).toBe(4);
  expect(patches[3]).toEqual({ timeEstimateMinutes: null });
  await expect(estimate(page)).toHaveValue("");
  expect(patches).toEqual([{ timeEstimateMinutes: 150 }, { timeEstimateMinutes: 90 }, { timeEstimateMinutes: 480 }, { timeEstimateMinutes: null }]);
  await ctx.close();
});

test("TC-95-02 Logged indicator states: none, under, 80%, over", async ({ browser, baseline }) => {
  const { rafi, p, task } = await setup(baseline, "Est Ind Co");
  await json(await rafi.api.patch(`tasks/${task.id}`, { data: { timeEstimateMinutes: 150 } }), "set estimate");
  const { page, ctx } = await signedInAt(browser, rafi.acct);
  await page.goto(`/t/${task.id}`);

  // 1: estimate only -> bar present and empty at 0%
  await expect(indicator(page)).toHaveText(/Logged 0m · 0%/);
  await expect(bar(page)).toHaveAttribute("style", /width:\s*0%/);

  const reload = async () => { await page.goto(`/t/${task.id}`); await expect(estimate(page)).toHaveValue("2h 30m"); };
  await logTime(rafi.api, p.id, hoursAgo(8), 4500, { taskId: task.id }); // 1h 15m
  await reload();
  await expect(indicator(page)).toHaveText(/^Logged 1h 15m · 50%$/);
  await expect(bar(page)).toHaveAttribute("style", /width:\s*50%/);
  await expect(bar(page)).toHaveClass(/bg-indigo-500/);

  await logTime(rafi.api, p.id, hoursAgo(6), 2700, { taskId: task.id }); // +45m = 2h
  await reload();
  await expect(indicator(page)).toHaveText(/^Logged 2h · 80%$/);
  await expect(bar(page)).toHaveClass(/bg-amber-500/);
  await expect(indicator(page)).toHaveClass(/text-amber-700/);

  await logTime(rafi.api, p.id, hoursAgo(4), 3600, { taskId: task.id }); // 3h
  await reload();
  await expect(indicator(page)).toHaveText(/^Logged 3h · 120% · over by 30m$/);
  await expect(bar(page)).toHaveClass(/bg-red-500/);
  await expect(bar(page)).toHaveAttribute("style", /width:\s*100%/); // clamped
  await ctx.close();
});

test("TC-95-03 Logged hours aggregate all users and sources incl. running timer", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'Wait 5 minutes' is simulated by moving the running timer's start 5 minutes earlier in the DB (the timer API only starts at now); the refetch and the asserted loggedSeconds (about 9300) are real.");
  const { ws, rafi, p, task } = await setup(baseline, "Est Agg Co");
  const mina = await ws.add("member", "Mina");
  await json(await ws.ownerApi.post(`projects/${p.id}/members`, { data: { userIds: [mina.acct.id] } }), "add mina");
  const sajol = await ws.add("admin", "Sajol");
  await logTime(rafi.api, p.id, hoursAgo(9), 3600, { taskId: task.id }); // Rafi manual 1h
  // Mina: timesheet grid cell on the task row, 1h
  await json(await mina.api.put("time/timesheet", { data: { projectId: p.id, taskId: task.id, date: new Date().toISOString(), hours: 1 } }), "grid cell");
  // Sajol: running timer
  await json(await sajol.api.post("time/start", { data: { projectId: p.id, taskId: task.id } }), "start timer");
  const backdate = (minutes: number) =>
    // ARRANGEMENT: the timer API only starts "now"; the case needs 30 minutes (then 5 more) of elapsed running time without waiting
    withSql((sql) => sql`update time_entries set started_at = now() - ${minutes} * interval '1 minute' where task_id = ${task.id} and user_id = ${sajol.acct.id} and ended_at is null`);
  await backdate(30);

  const logged = async () => (await json<{ loggedSeconds: number }>(await rafi.api.get(`tasks/${task.id}`), "get task")).loggedSeconds;
  const first = await logged();
  expect(Math.abs(first - 9000)).toBeLessThanOrEqual(30);

  const { page, ctx } = await signedInAt(browser, rafi.acct);
  await page.goto(`/l/${p.listId}?task=${task.id}`);
  await expect(indicator(page)).toHaveText(/^Logged 2h 30m$/);

  await backdate(35); // five minutes later
  const second = await logged();
  expect(Math.abs(second - 9300)).toBeLessThanOrEqual(30);
  // refetch without a page reload: close the panel (backdrop) and reopen the task from the list
  // the app's query staleTime is 5 s: a reopen inside it shows cached data, so close and reopen until the refetched value appears (no fixed sleep)
  await expect(async () => {
    if (await panel(page).isVisible()) {
      await page.mouse.click(100, 300);
      await expect(panel(page)).toBeHidden({ timeout: 3000 });
    }
    await page.getByText("RIV-12 homepage copy").first().click();
    await expect(indicator(page)).toHaveText(/^Logged 2h 35m$/, { timeout: 3000 });
  }).toPass({ timeout: 30_000 });

  // archived entries are excluded
  const extra = await logTime(rafi.api, p.id, hoursAgo(12), 3600, { taskId: task.id });
  expect(await logged()).toBeGreaterThan(second + 3000);
  await json(await rafi.api.delete(`time/entries/${extra.id}`), "remove entry");
  expect(Math.abs((await logged()) - 9300)).toBeLessThanOrEqual(30);
  await ctx.close();
});

test("TC-95-05 Portal never exposes estimate or logged time", async ({ browser, baseline, caseDrift }) => {
  test.setTimeout(150_000);
  caseDrift("the portal has no separate 'task view'; the case's portal task view is the project page's task list, so both that page and the public project JSON are checked.");
  const { ws, rafi, p, task } = await setup(baseline, "Est Portal Co");
  await json(await rafi.api.patch(`tasks/${task.id}`, { data: { timeEstimateMinutes: 150, clientVisible: true } }), "estimate + visible");
  await logTime(rafi.api, p.id, hoursAgo(5), 3600, { taskId: task.id });
  // positive control: the staff view of the same task does carry both fields
  const staff = await json<any>(await rafi.api.get(`tasks/${task.id}`), "staff task");
  expect(staff.timeEstimateMinutes).toBe(150);
  expect(staff.loggedSeconds).toBeGreaterThan(0);

  const access = await json<{ link: string }>(await ws.ownerApi.post("portal/access", { data: { email: `kim-${Date.now()}@orbit-e2e.test`, name: "Mr. Kim", projectIds: [p.id], send: false } }), "portal access");
  const token = access.link.split("/portal/")[1]!;
  const { request } = await import("@playwright/test");
  const anon = await request.newContext();
  const res = await anon.get(`${API_URL}/public/portal/${token}/projects/${p.id}`);
  expect(res.ok(), `portal project: HTTP ${res.status()} ${await res.text()}`).toBe(true);
  const body = await res.text();
  const view = JSON.parse(body);
  expect(view.tasks.map((t: any) => t.title)).toContain("RIV-12 homepage copy"); // control: the task is in the portal
  expect(body).not.toContain("timeEstimateMinutes");
  expect(body).not.toContain("loggedSeconds");
  await anon.dispose();

  const ctx = await browser.newContext({ timezoneId: "UTC", locale: "en-US" });
  const page = await ctx.newPage();
  // Harness observation: on a busy run the portal page occasionally stays on "Opening your portal…" after /public/portal/:token has answered 200
  // (the follow-up project request is never sent) and a plain reload renders it. The load is therefore retried; the assertions below are not.
  await expect(async () => {
    await page.goto(`/portal/${token}`);
    await expect(page.getByText("RIV-12 homepage copy")).toBeVisible({ timeout: 15_000 });
  }).toPass({ timeout: 120_000 });
  const text = await page.locator("body").innerText();
  expect(text.match(/.{0,40}(Estimate|Logged).{0,40}/i)?.[0] ?? null).toBeNull();
  // hours / percentages are checked on the task row itself (the page also shows stage progress percentages, which are not task time)
  const row = (await page.locator("li").filter({ hasText: "RIV-12 homepage copy" }).first().innerText()).trim();
  expect(row).not.toMatch(/\d+\s*h\b|\d+\s*m\b|\d+%/);
  await ctx.close();
});

test("text typed while an earlier change is still saving is kept", async ({ browser, baseline }) => {
  const { rafi, task } = await setup(baseline, "Est Typing Co");
  const { page, ctx } = await signedInAt(browser, rafi.acct);
  await page.goto(`/t/${task.id}`);
  const description = panel(page).getByPlaceholder("Add a description…");
  const title = panel(page).getByLabel("Task title");
  const isTask = (url: string) => new URL(url).pathname === `/api/tasks/${task.id}`;
  let release = () => {};
  await page.route((url) => isTask(url.href), async (route) => {
    if (route.request().method() === "PATCH") await new Promise<void>((r) => (release = r));
    await route.continue();
  });
  // Change the priority; while that is on its way, type; then let it finish and the task be read again.
  const typeDuringSave = async (priority: string, type: () => Promise<void>) => {
    const select = panel(page).getByRole("combobox").nth(1);
    const sent = page.waitForRequest((r) => r.method() === "PATCH" && isTask(r.url()));
    await select.selectOption(priority);
    await sent;
    await type();
    const read = page.waitForResponse((r) => r.request().method() === "GET" && isTask(r.url()));
    release();
    await read;
    await expect(select).toHaveValue(priority);
  };
  await typeDuringSave("high", () => description.fill("Half a senten"));
  await expect(description).toHaveValue("Half a senten");
  await page.unrouteAll();
  await description.blur();
  await expect.poll(async () => (await json(await rafi.api.get(`tasks/${task.id}`), "task")).description).toBe("Half a senten");
  await page.route((url) => isTask(url.href), async (route) => {
    if (route.request().method() === "PATCH") await new Promise<void>((r) => (release = r));
    await route.continue();
  });
  await typeDuringSave("low", () => title.fill("RIV-12 homepage copy, final"));
  await expect(title).toHaveValue("RIV-12 homepage copy, final");
  await page.unrouteAll();
  await title.blur();
  await expect.poll(async () => json(await rafi.api.get(`tasks/${task.id}`), "task")).toMatchObject({ title: "RIV-12 homepage copy, final", description: "Half a senten" });
  await ctx.close();
});
