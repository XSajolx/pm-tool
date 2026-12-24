import { test, expect } from "../../src/fixtures.js";
import { logTime, signedInAt, type Entry } from "./c-helpers.js";
import { json, makeTask, path, project, withSql, workspace } from "./helpers.js";

const msg = async (r: { json(): Promise<any> }) => ((await r.json()) as { message: string }).message;
const picker = (page: import("@playwright/test").Page) => page.getByRole("combobox").filter({ hasText: "Track time on…" });
/** ARRANGEMENT: move a running timer's start back, so a case about elapsed time never waits on (or asserts against) the wall clock. */
const backdate = (entryId: string, seconds: number) => withSql((sql) => sql`update time_entries set started_at = now() - make_interval(secs => ${seconds}) where id = ${entryId} and ended_at is null`);

test("TC-90-01 Start and stop a timer from the sidebar", async ({ browser, baseline, caseDrift, finding }) => {
  finding("After Stop the sidebar does not return to the project select: it keeps showing the running timer (clock and Stop button) until the page is reloaded. POST /time/stop succeeds (entry closed, endedAt set), but the refetch of GET /api/time/running answers 200 with an EMPTY body when nothing runs (TimeController.running returns null), and the web client's request() calls res.json() on it (apps/web/src/lib/api.ts, request(): only 204 is special-cased), which throws; react-query keeps the stale running timer as data (TimerBar.tsx useQuery 'timer'). The same stale state would follow any stop from a task card.");
  caseDrift("case says POST /time/stop answers 200; it answers 201 (NestJS default, no @HttpCode), asserted as 2xx. Also: the case waits 65 seconds and expects \"00:01:05\" and durationSeconds 65±1. Elapsed time must not be asserted against the wall clock, so the running timer's start is moved back 65 s in the table right after ▶, and the clock / duration are asserted as 65 s plus the few seconds the test itself takes (clock 00:01:05 to 00:01:29, durationSeconds 65 to 95). Everything else is as written.");
  const ws = await workspace(baseline.orgA.id, "Timer Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const { page, ctx } = await signedInAt(browser, rafi.acct); // real clock: the timer itself is real-time
  await picker(page).selectOption({ label: "Riverside" });
  const started = page.waitForResponse(path("time/start", "POST"));
  await page.getByTitle("Start timer").click();
  const startRes = await started;
  expect(startRes.status()).toBe(201);
  const entry = (await startRes.json()) as Entry;
  expect(entry).toMatchObject({ source: "timer", running: true, projectId: p.id });
  await expect(page.locator(".animate-pulse")).toBeVisible(); // pulsing dot
  await expect(page.getByTitle("Riverside", { exact: true })).toHaveText("Riverside"); // the sidebar timer names the project

  await backdate(entry.id, 65);
  await page.reload(); // the bar re-reads the running timer
  await expect(page.locator(".font-mono")).toHaveText(/^00:01:(0[5-9]|1\d|2\d)$/);
  const stopped = page.waitForResponse(path("time/stop", "POST"));
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  const stopRes = await stopped;
  expect([200, 201]).toContain(stopRes.status());
  const done = (await stopRes.json()) as Entry;
  expect(done.endedAt).not.toBeNull();
  expect(done.durationSeconds).toBeGreaterThanOrEqual(65);
  expect(done.durationSeconds).toBeLessThanOrEqual(95);
  await expect.soft(picker(page), "the sidebar is back to the select").toBeVisible({ timeout: 12_000 });
  await page.goto("/time");
  const today = page.locator("section").filter({ has: page.getByRole("heading", { name: "Today" }) });
  await expect(today.locator("li").filter({ hasText: "Riverside" })).toContainText("1m");
  await ctx.close();
});

test("TC-90-02 Start from a task card attributes the task and infers the project", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Task Timer Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const task = await makeTask(ws.ownerApi, p.listId, "Homepage QA");
  const color = (await json<{ color: string }[]>(await rafi.api.get("projects"), "projects")).find((x: any) => x.id === p.id)!.color;

  const { page, ctx } = await signedInAt(browser, rafi.acct);
  await page.goto(`/l/${p.listId}`);
  await page.getByText("Homepage QA", { exact: true }).click(); // opens the task panel
  const track = page.getByRole("button", { name: "▶ Track time" });
  await expect(track).toBeEnabled();
  const started = page.waitForResponse(path("time/start", "POST"));
  await track.click();
  const res = await started;
  expect(res.status()).toBe(201);
  expect(await res.json()).toMatchObject({ source: "timer", taskId: task.id, projectId: p.id });
  const tracking = page.getByRole("button", { name: "● Tracking" });
  await expect(tracking).toBeVisible();
  await expect(tracking).toBeDisabled();
  await expect(tracking).toHaveAttribute("title", "Timer running on this task");
  // Sidebar: the task's title, with the project's colour on the dot.
  await expect(page.getByTitle("Riverside · Homepage QA")).toHaveText("Homepage QA");
  const dot = page.locator(".animate-pulse").first();
  await expect(dot).toBeVisible();
  const rgb = await dot.evaluate((el) => getComputedStyle(el).backgroundColor);
  const probe = await page.evaluate((c) => { const s = document.createElement("span"); s.style.background = c; document.body.append(s); const v = getComputedStyle(s).backgroundColor; s.remove(); return v; }, color);
  expect(rgb).toBe(probe);

  // Step 3: no projectId, the project is resolved through task -> list -> space.
  const viaApi = await rafi.api.post("time/start", { data: { taskId: task.id } });
  expect(viaApi.status()).toBe(201);
  expect(await viaApi.json()).toMatchObject({ projectId: p.id, taskId: task.id, source: "timer" });
  await ctx.close();
});

test("TC-90-03 Starting a second timer stops the first", async ({ browser, baseline, caseDrift }) => {
  caseDrift("the case picks \"Admin\" in the sidebar and clicks ▶ while a timer runs, but the sidebar replaces its picker with the running timer's Stop button, so there is no picker to use (TimerBar.tsx). The second start is driven through the UI with the task card's ▶ Track time (which stops the current timer; internal codes have no task card, so the Admin / billable=false clause is then checked with the same POST /time/start the ▶ sends). The elapsed 10 minutes is arranged by moving the first timer's start back (never waited for) and asserted as 600 s plus the seconds the test itself takes (600 to 630).");
  const ws = await workspace(baseline.orgA.id, "Second Timer Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const other = await project(ws, "Admin work", [{ acct: rafi.acct }]);
  await makeTask(ws.ownerApi, other.listId, "Admin chores");
  const codes = await json<{ id: string; name: string }[]>(await rafi.api.get("time/codes"), "codes");
  const admin = codes.find((c) => c.name === "Admin")!;
  const first = await json<Entry>(await rafi.api.post("time/start", { data: { projectId: p.id } }), "start Riverside");
  await backdate(first.id, 600);

  const { page, ctx } = await signedInAt(browser, rafi.acct);
  await expect(page.locator(".animate-pulse")).toBeVisible(); // sidebar loaded and showing the running timer
  await expect(picker(page)).toHaveCount(0); // a timer is running: the sidebar shows Stop, not the picker
  // "No error shown": the app renders failures as .text-red-600 (TC-87-09 sees its 403 there); the UI start's 201 below is the positive side of that check.
  await page.goto(`/l/${other.listId}`);
  await page.getByText("Admin chores", { exact: true }).click();
  const secondStart = page.waitForResponse(path("time/start", "POST"));
  await page.getByRole("button", { name: "▶ Track time" }).click();
  const second = await secondStart;
  expect(second.status()).toBe(201);
  await expect(page.getByRole("button", { name: "● Tracking" })).toBeVisible();
  const running = await json<Entry | null>(await rafi.api.get("time/running"), "running");
  expect(running).toMatchObject({ projectId: other.id, running: true });
  const all = await json<Entry[]>(await rafi.api.get(`time/entries?userId=${rafi.acct.id}`), "entries");
  expect(all).toHaveLength(2);
  const open = all.filter((e) => e.endedAt === null);
  expect(open).toHaveLength(1);
  expect(open[0]).toMatchObject({ projectId: other.id });
  const closed = all.find((e) => e.id === first.id)!;
  expect(closed.endedAt).not.toBeNull();
  expect(closed.durationSeconds).toBeGreaterThanOrEqual(600);
  expect(closed.durationSeconds).toBeLessThanOrEqual(630);

  await expect(page.getByTitle("Admin work · Admin chores")).toHaveText("Admin chores"); // the sidebar now tracks the second timer
  // The case's own second timer: Admin (Internal), billable=false, stops the one just started.
  expect((await rafi.api.post("time/start", { data: { projectId: admin.id } })).status()).toBe(201);
  const after = await json<Entry[]>(await rafi.api.get(`time/entries?userId=${rafi.acct.id}`), "entries after Admin");
  expect(after).toHaveLength(3);
  const openNow = after.filter((e) => e.endedAt === null);
  expect(openNow).toHaveLength(1);
  expect(openNow[0]).toMatchObject({ projectId: admin.id, billable: false });
  await expect(page.locator(".text-red-600")).toHaveCount(0); // no error shown
  await ctx.close();
});

test("TC-90-05 Guest cannot start/stop; member cannot see another's running timer", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Timer Rbac Co");
  const rafi = await ws.add("member", "Rafi");
  const mina = await ws.add("member", "Mina");
  const nadia = await ws.add("guest", "Nadia");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: mina.acct }, { acct: nadia.acct, role: "viewer" }]);
  const rafiTimer = await json<Entry>(await rafi.api.post("time/start", { data: { projectId: p.id } }), "Rafi starts"); // control: members can
  expect(rafiTimer.running).toBe(true);

  const expected = "Requires role: owner or admin or member";
  const start = await nadia.api.post("time/start", { data: { projectId: p.id } });
  expect(start.status()).toBe(403);
  expect(await msg(start)).toBe(expected);
  const stop = await nadia.api.post("time/stop");
  expect(stop.status()).toBe(403);
  expect(await msg(stop)).toBe(expected);
  expect((await json<Entry | null>(await rafi.api.get("time/running"), "Rafi running"))?.id).toBe(rafiTimer.id); // Nadia's stop did not touch Rafi's timer

  const minaRunning = await mina.api.get("time/running");
  expect(minaRunning.status()).toBe(200);
  const text = (await minaRunning.text()).trim();
  expect(text === "" || text === "null").toBe(true);
  // No way to pass a userId: the parameter is ignored.
  const sneaky = await mina.api.get(`time/running?userId=${rafi.acct.id}`);
  expect(sneaky.status()).toBe(200);
  expect(["", "null"]).toContain((await sneaky.text()).trim());
});

test("TC-90-06 Task from another organization cannot start a timer", async ({ baseline }) => {
  const a = await workspace(baseline.orgA.id, "Timer Tenant A");
  const b = await workspace(baseline.orgA.id, "Timer Tenant B");
  const rafi = await a.add("member", "Rafi");
  const pa = await project(a, "Riverside", [{ acct: rafi.acct }]);
  const pb = await project(b, "Acme Site");
  const tb = await makeTask(b.ownerApi, pb.listId, "Org B secret task");
  // Control: a task of her own org starts a timer.
  const ta = await makeTask(a.ownerApi, pa.listId, "Mine");
  expect((await rafi.api.post("time/start", { data: { taskId: ta.id } })).status()).toBe(201);
  await json(await rafi.api.post("time/stop"), "stop control");
  const before = await json<Entry[]>(await rafi.api.get(`time/entries?userId=${rafi.acct.id}`), "entries");

  const one = await rafi.api.post("time/start", { data: { taskId: tb.id } });
  expect(one.status()).toBe(400);
  expect(await msg(one)).toBe("Task not found");
  const two = await rafi.api.post("time/start", { data: { projectId: pa.id, taskId: tb.id } });
  expect(two.status()).toBe(400);
  expect(await msg(two)).toBe("Task does not belong to this project");
  expect(JSON.stringify([await one.text(), await two.text()])).not.toMatch(/Org B secret|Acme/);
  expect(await json<Entry[]>(await rafi.api.get(`time/entries?userId=${rafi.acct.id}`), "entries")).toEqual(before); // no entry created
  expect(["", "null"]).toContain((await (await rafi.api.get("time/running")).text()).trim()); // nothing running
});
