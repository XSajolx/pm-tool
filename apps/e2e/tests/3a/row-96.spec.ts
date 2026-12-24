import type { Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { uiSignIn } from "../1a/auth-helpers.js";
import { PHONE, addMembership, apiCall, codesOf, ctxFor, entriesOf, isoDay, json, logTime, msg, pinAt, pinToday, project, signedInFixed, workspace } from "./helpers.js";

test.use({ timezoneId: "UTC", locale: "en-US" }); // the @mobile test's own page; the other tests open their own contexts
const TOAST_MS = 2500;
const section = (page: Page, heading: string) => page.locator("section").filter({ has: page.getByText(heading) });
const chips = (page: Page) => section(page, "1 · What on").getByRole("button");
const todaySoFar = (page: Page, text: string) => page.getByText(`Today so far: ${text}`);

async function team(orgAId: string, name: string) {
  const ws = await workspace(orgAId, name, "Sakif");
  const rafi = await ws.add("member", "Rafi");
  const riverside = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const dotbox = await project(ws, "Dotbox", [{ acct: rafi.acct }]);
  return { ws, rafi, riverside, dotbox };
}

test("TC-96-01 Three-tap log of today's hours", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sakif', member 'Rafi' on projects Riverside and Dotbox (Dotbox has a recent entry from yesterday). The phone is a 375x812 touch context in UTC with its clock pinned to the run's own calendar day at 12:00 UTC (the page asks the server for the last 14 days of the REAL clock, so 'today' must be the real day). Taps are exactly the four the case names: '⚡ Log time', the Riverside chip, '2h', 'Log 2h for today'. POST answers 201 as the case says.");
  const { ws, rafi, riverside, dotbox } = await team(baseline.orgA.id, "Quick Log Co");
  const today = isoDay(new Date());
  await logTime(rafi.api, dotbox.id, new Date(Date.now() - 86_400_000), 3600, { description: "yesterday on Dotbox" });
  const codeNames = Object.keys(await codesOf(ws.ownerApi)).sort();
  const before = await entriesOf(ws.ownerApi, rafi.acct.id);

  const { page, ctx } = await signedInFixed(browser, rafi.acct, { ...PHONE, pin: pinToday() });
  await page.goto("/projects");
  // tap 1
  await page.getByRole("link", { name: /Log time/ }).tap();
  await expect(page).toHaveURL(/\/log$/);
  await expect(page.getByRole("heading", { name: "Log time" })).toBeVisible();
  await expect(todaySoFar(page, "0m")).toBeVisible();
  // chip order: Dotbox (recent), Riverside, then the internal codes
  const all = chips(page);
  await expect(all).toHaveCount(2 + codeNames.length);
  await expect(all.nth(0)).toHaveText("Dotbox" + "recent");
  await expect(all.nth(1)).toHaveText("Riverside");
  const tail = (await all.allInnerTexts()).slice(2).map((t) => t.replace(/\s*internal$/, "")).sort();
  expect(tail).toEqual(codeNames);
  expect((await all.allInnerTexts()).slice(2).every((t) => /internal$/.test(t))).toBe(true);
  // tap 2, tap 3
  await all.nth(1).tap();
  await section(page, "2 · How long").getByRole("button", { name: "2h", exact: true }).tap();
  // tap 4
  const [res] = await Promise.all([page.waitForResponse(apiCall("time/entries", "POST")), page.getByRole("button", { name: "Log 2h for today" }).tap()]);
  expect(res.status()).toBe(201);
  const body = (await res.json()) as { durationSeconds: number; startedAt: string; projectId: string };
  expect(body).toMatchObject({ durationSeconds: 7200, projectId: riverside.id, startedAt: `${today}T09:00:00.000Z` });
  expect(res.request().postDataJSON()).toMatchObject({ projectId: riverside.id, durationSeconds: 7200, date: today }); // the server anchors the day
  // toast for about 2.5 s, the day total, and the reset
  const toast = page.getByText("Logged 2h today ✓");
  await expect(toast).toBeVisible();
  const shownAt = Date.now();
  await expect(todaySoFar(page, "2h")).toBeVisible();
  await expect(page.getByRole("button", { name: "Log hours for today" })).toBeDisabled(); // the hour chip was reset
  await expect(page.getByPlaceholder("Note (optional)")).toHaveValue("");
  await expect(toast).toBeHidden({ timeout: 6000 });
  const shownFor = Date.now() - shownAt;
  expect(shownFor).toBeGreaterThan(1500);
  expect(shownFor).toBeLessThan(4500);
  // nothing else was written
  const after = await entriesOf(ws.ownerApi, rafi.acct.id);
  expect(after.filter((e) => !before.some((b) => b.id === e.id)).map((e) => [e.projectId, e.durationSeconds, e.source])).toEqual([[riverside.id, 7200, "manual"]]);
  await ctx.close();
});

test("TC-96-02 Start and stop timer from the phone", async ({ browser, baseline, caseDrift }) => {
  test.setTimeout(150_000);
  caseDrift("a throwaway workspace with member 'Rafi' on Riverside; the 375x812 phone's clock is pinned as in TC-96-01. The one-minute wait is a real wait (the entry's duration is measured by the server). 'Pulsing dot' is the animate-pulse dot of the running card (no role or text exposes it).");
  const { ws, rafi, riverside } = await team(baseline.orgA.id, "Quick Timer Co");
  expect(await (await rafi.api.get("time/running")).text()).toBe(""); // no running timer
  const { page, ctx } = await signedInFixed(browser, rafi.acct, { ...PHONE, pin: pinToday() });
  await page.goto("/log");
  await expect(page.getByRole("button", { name: "▶ Start timer instead" })).toBeVisible();

  // 1: Riverside, a note, start
  await chips(page).filter({ hasText: /^Riverside/ }).tap();
  await page.getByPlaceholder("Note (optional)").fill("site visit");
  const [started] = await Promise.all([page.waitForResponse(apiCall("time/start", "POST")), page.getByRole("button", { name: "▶ Start timer instead" }).tap()]);
  expect(started.status()).toBe(201);
  expect(started.request().postDataJSON()).toEqual({ projectId: riverside.id, description: "site visit" });
  await expect(page.getByText("Timer running ▶")).toBeVisible();
  const card = page.locator("div").filter({ has: page.getByRole("button", { name: "■ Stop timer" }) }).last();
  await expect(card.getByText("Riverside")).toBeVisible();
  await expect(card.locator(".animate-pulse")).toHaveCount(1);
  const clock = card.getByText(/^\d{2}:\d{2}(:\d{2})?$/);
  await expect(clock).toBeVisible();
  const first = await clock.textContent();
  await expect.poll(async () => clock.textContent(), { message: "the clock ticks" }).not.toBe(first);
  await expect(page.getByRole("button", { name: "▶ Start timer instead" })).toHaveCount(0);

  // 2: a minute later, stop
  await page.waitForTimeout(60_000);
  const [stopped] = await Promise.all([page.waitForResponse(apiCall("time/stop", "POST")), page.getByRole("button", { name: "■ Stop timer" }).tap()]);
  expect(stopped.status()).toBe(201);
  await expect(page.getByText("Timer stopped - entry saved ✓")).toBeVisible();
  const entries = await entriesOf(ws.ownerApi, rafi.acct.id);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ description: "site visit", projectId: riverside.id, source: "timer" });
  expect(entries[0]!.durationSeconds).toBeGreaterThanOrEqual(60);
  expect(entries[0]!.durationSeconds).toBeLessThan(90);
  await expect(todaySoFar(page, "1m")).toBeVisible();
  // T13 (not a verdict): GET /time/running answers a stopped timer with an empty 200 body, which the web's request() cannot parse, so the running card may stay on screen after Stop
  const stale = await page.getByRole("button", { name: "■ Stop timer" }).waitFor({ state: "detached", timeout: 4000 }).then(() => false, () => true);
  test.info().annotations.push({ type: "t13-note", description: `after Stop (entry saved, toast shown) the running card with "■ Stop timer" ${stale ? "was still on screen 4 s later" : "went away"}` });
  await ctx.close();
});

test("TC-96-04 Guest and client roles blocked", async ({ browser, baseline, caseDrift }) => {
  caseDrift("Orbit has no client membership role (a client is a guest), so only 'Nadia' (guest, viewer on Riverside) is tried; 'Rafi' is the positive control through the API. The red text is read from the page after each tap and from the 403 body of each request.");
  const { ws, rafi, riverside } = await team(baseline.orgA.id, "Quick Guest Co");
  const nadia = await ws.add("guest", "Nadia");
  await json(await ws.ownerApi.post(`projects/${riverside.id}/members`, { data: { userIds: [nadia.acct.id] } }), "add Nadia");
  await json(await ws.ownerApi.patch(`projects/${riverside.id}/members/${nadia.acct.id}/role`, { data: { role: "viewer" } }), "viewer");
  expect((await rafi.api.post("time/entries", { data: { projectId: riverside.id, startedAt: new Date().toISOString(), durationSeconds: 3600 } })).status()).toBe(201); // control: the member can
  const refused = "Requires role: owner or admin or member";

  const { page, ctx } = await signedInFixed(browser, nadia.acct, { ...PHONE, pin: pinToday() });
  await page.goto("/log");
  // 1: a chip, 1h, Log
  await chips(page).filter({ hasText: /^Riverside/ }).tap();
  await section(page, "2 · How long").getByRole("button", { name: "1h", exact: true }).tap();
  const [log] = await Promise.all([page.waitForResponse(apiCall("time/entries", "POST")), page.getByRole("button", { name: "Log 1h for today" }).tap()]);
  expect(log.status()).toBe(403);
  expect(await msg(log)).toBe(refused);
  await expect(page.getByText(refused, { exact: true })).toBeVisible();
  await expect(page.getByText(refused, { exact: true })).toHaveCSS("color", "rgb(220, 38, 38)"); // red
  // 2: Start timer instead
  const [start] = await Promise.all([page.waitForResponse(apiCall("time/start", "POST")), page.getByRole("button", { name: "▶ Start timer instead" }).tap()]);
  expect(start.status()).toBe(403);
  expect(await msg(start)).toBe(refused);
  await expect(page.getByText(refused, { exact: true })).toBeVisible();
  // no entries and no timer for the guest
  expect(await entriesOf(ws.ownerApi, nadia.acct.id)).toEqual([]);
  expect(await (await nadia.api.get("time/running")).text()).toBe("");
  expect((await entriesOf(ws.ownerApi, rafi.acct.id)).length).toBe(1); // the member's control entry is the only one in the workspace
  await ctx.close();
});

test("TC-96-05 Chips list only this organization's projects and codes", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway pair of workspaces: 4S (owner 'Sakif', Rafi on Riverside) and B (owner 'Omar', project 'Acme Site' with Rafi on it; Rafi is added to B as a member with a DB insert - arrangement, no API adds an existing user without an invite). Each org also has a code of its own ('Ops 4S' / 'Ops B') so the codes can be told apart. The org switch is done in the phone's menu drawer.");
  const a = await workspace(baseline.orgA.id, "Quick Tenant 4S", "Sakif");
  const b = await workspace(baseline.orgA.id, "Quick Tenant B", "Omar");
  const rafi = await a.add("member", "Rafi");
  const riverside = await project(a, "Riverside", [{ acct: rafi.acct }]);
  await addMembership(b.orgId, rafi.acct.id, "member");
  const acme = await project(b, "Acme Site", [{ acct: rafi.acct }]);
  await codesOf(a.ownerApi);
  await codesOf(b.ownerApi);
  await json(await a.ownerApi.post("time/codes", { data: { name: "Ops 4S" } }), "code 4S");
  await json(await b.ownerApi.post("time/codes", { data: { name: "Ops B" } }), "code B");
  const rafiB = await ctxFor(rafi.acct, b.orgId);
  await logTime(rafi.api, riverside.id, new Date(Date.now() - 86_400_000), 3600);
  await logTime(rafiB, acme.id, new Date(Date.now() - 86_400_000), 1800);

  const { page, ctx } = await signedInFixed(browser, rafi.acct, { ...PHONE, pin: pinToday() });
  await page.goto("/log");
  // 1: in org 4S
  await expect(chips(page).filter({ hasText: /^Riverside/ })).toHaveText("Riversiderecent");
  await expect(chips(page).filter({ hasText: /^Ops 4S/ })).toHaveCount(1);
  const names = async () => (await chips(page).allInnerTexts()).map((t) => t.replace(/\s+/g, " ").replace(/ ?(recent|internal)$/, "").trim()).sort();
  await expect(chips(page)).toHaveCount(1 + 5 + 1);
  expect(await names()).toEqual(["Admin", "Internal", "Ops 4S", "PTO", "Riverside", "Sales", "Training"]);
  expect(await names()).not.toContain("Acme Site");
  // 2: switch to org B. T13 (not a verdict): the phone's menu drawer closes on any tap inside it, so its workspace switcher cannot open; the switch is made in the desktop sidebar (same page, widened) and the phone width comes back for /log
  await page.getByRole("button", { name: "Menu" }).tap();
  await page.getByRole("button", { name: /Quick Tenant 4S/ }).first().tap();
  const drawerOffersB = await page.getByRole("button", { name: /Quick Tenant B/ }).waitFor({ state: "visible", timeout: 2000 }).then(() => true, () => false);
  test.info().annotations.push({ type: "t13-note", description: `tapping the workspace name in the phone drawer ${drawerOffersB ? "opened" : "did not open"} the workspace list (the drawer's own onClick closes it)` });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("complementary").getByRole("button", { name: /Quick Tenant 4S/ }).click();
  await page.getByRole("complementary").getByRole("button", { name: /Quick Tenant B/ }).click();
  await page.setViewportSize(PHONE.viewport);
  await page.goto("/log");
  await expect(chips(page).filter({ hasText: /^Acme Site/ })).toHaveText("Acme Siterecent");
  await expect(chips(page).filter({ hasText: /^Ops B/ })).toHaveCount(1);
  await expect(chips(page)).toHaveCount(1 + 5 + 1);
  expect(await names()).toEqual(["Acme Site", "Admin", "Internal", "Ops B", "PTO", "Sales", "Training"]);
  await expect(chips(page).filter({ hasText: /^Riverside/ })).toHaveCount(0);
  // a crafted POST with a 4S projectId while acting in org B
  const crafted = await rafiB.post("time/entries", { data: { projectId: riverside.id, startedAt: new Date().toISOString(), durationSeconds: 3600 } });
  expect(crafted.status()).toBe(400);
  expect(await msg(crafted)).toBe("Project not found in this organization");
  expect((await json<{ projectId: string }[]>(await rafiB.get(`time/entries?userId=${rafi.acct.id}`), "B entries")).map((e) => e.projectId)).toEqual([acme.id]); // nothing written in B
  expect((await entriesOf(a.ownerApi, rafi.acct.id)).map((e) => e.projectId)).toEqual([riverside.id]); // nor in 4S
  await ctx.close();
});

test("TC-96-07 Touch targets and layout at 375px", { tag: "@mobile" }, async ({ page, baseline, caseDrift }) => {
  caseDrift("'375x812 and 360x640 viewports' and 'rotate to landscape' are the Pixel 7 project's context resized with setViewportSize (the browser has no rotation API); landscape is 812x375. The Stop button is measured while a timer runs (started through the API). The toast is raised by logging 1h.");
  const { rafi, riverside } = await team(baseline.orgA.id, "Quick Layout Co");
  await pinAt(page, pinToday());
  await uiSignIn(page, rafi.acct.email, rafi.acct.password);
  const noHScroll = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const heights = async (locator: ReturnType<Page["getByRole"]>) => Promise.all((await locator.all()).map(async (l) => (await l.boundingBox())!.height));

  for (const [w, h] of [[375, 812], [360, 640]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/log");
    await expect(page.getByRole("heading", { name: "Log time" })).toBeVisible();
    // 1: every chip is at least 44px tall, the Log / Start buttons 52px
    const all = chips(page);
    await expect(all).toHaveCount(2 + 5); // Riverside, Dotbox and the five codes
    for (const hh of await heights(all)) expect(hh).toBeGreaterThanOrEqual(44);
    for (const hh of await heights(section(page, "2 · How long").getByRole("button"))) expect(hh).toBeGreaterThanOrEqual(44);
    expect((await page.getByRole("button", { name: /^Log (hours|\S+) for today$/ }).boundingBox())!.height).toBeGreaterThanOrEqual(52);
    expect((await page.getByRole("button", { name: "▶ Start timer instead" }).boundingBox())!.height).toBeGreaterThanOrEqual(52);
    // single column, 16px side padding, no horizontal scroll
    const col = await page.getByRole("heading", { name: "Log time" }).evaluate((el) => {
      const main = el.closest("div.mx-auto")!.getBoundingClientRect();
      return { x: main.x, right: main.right, w: window.innerWidth };
    });
    expect(col.x + 16).toBeLessThanOrEqual(await section(page, "1 · What on").evaluate((el) => el.getBoundingClientRect().x) + 0.5);
    const sec = await section(page, "1 · What on").evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x, right: r.right }; });
    expect(sec.x).toBeCloseTo(16, 0);
    expect(w - sec.right).toBeCloseTo(16, 0);
    await noHScroll();
  }

  // the toast sits fixed at the bottom, inside the viewport (375x812)
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/log");
  await chips(page).filter({ hasText: /^Riverside/ }).tap();
  await section(page, "2 · How long").getByRole("button", { name: "1h", exact: true }).tap();
  await page.getByRole("button", { name: "Log 1h for today" }).tap();
  const toast = page.getByText("Logged 1h today ✓");
  await expect(toast).toBeVisible();
  await expect(toast).toHaveCSS("position", "fixed");
  const tb = (await toast.boundingBox())!;
  expect(tb.y).toBeGreaterThanOrEqual(0);
  expect(tb.y + tb.height).toBeLessThanOrEqual(812);
  expect(812 - (tb.y + tb.height)).toBeLessThan(40); // at the bottom
  expect(tb.x).toBeGreaterThanOrEqual(0);
  expect(tb.x + tb.width).toBeLessThanOrEqual(375);
  await expect(toast).toBeHidden({ timeout: 6000 });

  // Stop button while a timer runs
  await json(await rafi.api.post("time/start", { data: { projectId: riverside.id } }), "start timer");
  await page.reload();
  const stop = page.getByRole("button", { name: "■ Stop timer" });
  await expect(stop).toBeVisible();
  expect((await stop.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await noHScroll();

  // 2: landscape keeps the content scrollable
  await page.setViewportSize({ width: 812, height: 375 });
  await noHScroll();
  const scroller = page.getByRole("heading", { name: "Log time" }).evaluate((el) => {
    const box = el.closest("div.mx-auto") as HTMLElement;
    return { scrollable: box.scrollHeight > box.clientHeight, overflowY: getComputedStyle(box).overflowY };
  });
  expect(await scroller).toEqual({ scrollable: true, overflowY: "auto" });
  const stopTimer = page.getByRole("button", { name: "■ Stop timer" });
  await page.getByRole("button", { name: /^Log (hours|\S+) for today$/ }).scrollIntoViewIfNeeded();
  const lb = (await page.getByRole("button", { name: /^Log (hours|\S+) for today$/ }).boundingBox())!;
  expect(lb.y + lb.height).toBeLessThanOrEqual(375); // the last block can be scrolled into view
  await expect(stopTimer).toBeVisible();
  await json(await rafi.api.post("time/stop"), "stop timer");
});

test("TC-96-09 Week-boundary defect: UTC+12/+13 Monday morning logs into last week", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace with member 'Rafi', set to the team's zone Pacific/Auckland (days and weeks follow the workspace's timezone since 2026-12-21; before, UTC decided and this hour landed in the previous week - the defect this case logged). The phone is Pacific/Auckland with its clock pinned to Mon 28 Sep 2026 08:00 local (= Sun 27 Sep 19:00Z). 'Open Timesheets on desktop' is the same Auckland browser on a desktop viewport, brought to the week of 28 Sep by its header (no assumption about where the page starts). 'Today so far' is not asserted: the page's 14-day 'recent' window follows the real clock, which this pinned date is months away from.");
  const { ws, rafi, riverside } = await team(baseline.orgA.id, "Quick Auckland Co");
  await json(await ws.ownerApi.patch("time/calendar", { data: { timezone: "Pacific/Auckland" } }), "workspace in Auckland");
  const phone = await signedInFixed(browser, rafi.acct, { ...PHONE, pin: "2026-09-27T19:00:00.000Z", timezoneId: "Pacific/Auckland" });
  await phone.page.goto("/log");
  // 1: log 1h
  await chips(phone.page).filter({ hasText: /^Riverside/ }).tap();
  await section(phone.page, "2 · How long").getByRole("button", { name: "1h", exact: true }).tap();
  const [res] = await Promise.all([phone.page.waitForResponse(apiCall("time/entries", "POST")), phone.page.getByRole("button", { name: "Log 1h for today" }).tap()]);
  expect(res.status()).toBe(201);
  const entry = (await res.json()) as { startedAt: string; durationSeconds: number };
  expect(entry.durationSeconds).toBe(3600);
  test.info().annotations.push({ type: "t13-note", description: `startedAt sent and stored: ${entry.startedAt} (the phone's calendar says Mon 28 Sep)` });
  await expect(phone.page.getByText("Logged 1h today ✓")).toBeVisible();
  // the hour must be on Mon 28 Sep, in the week of 28 Sep: anchored at 09:00 UTC on the phone's calendar day (22:00 Monday in Auckland)
  expect(entry.startedAt, "anchored on Mon 28 Sep").toBe("2026-09-28T09:00:00.000Z");
  const w28 = await json<{ rows: { projectId: string; hours: number[] }[]; grandTotal: number }>(await ws.ownerApi.get(`time/timesheet?week=2026-09-28T00:00:00.000Z&userId=${rafi.acct.id}`), "week of 28 Sep");
  expect(w28.rows.find((r) => r.projectId === riverside.id)?.hours[0], "Mon 28 Sep, week of 28 Sep").toBe(1);
  // 2: the desktop timesheet in the same zone, week of 28 Sep
  const desk = await signedInFixed(browser, rafi.acct, { pin: "2026-09-27T19:00:00.000Z", timezoneId: "Pacific/Auckland" });
  await desk.page.getByRole("link", { name: "Timesheets" }).click();
  const header = desk.page.getByText("Sep 28 – Oct 4");
  await expect(desk.page.getByText(/^[A-Z][a-z]{2} \d+ – [A-Z][a-z]{2} \d+$/)).toBeVisible(); // the page has a week
  for (let i = 0; i < 3 && !(await header.isVisible()); i++) {
    const back = !(await desk.page.getByText(/^Sep 21 – /).isVisible()) && !(await desk.page.getByText(/^Sep 14 – /).isVisible());
    await desk.page.getByRole("button", { name: back ? "‹" : "›", exact: true }).click();
  }
  await expect(header).toBeVisible();
  const row = desk.page.locator("tbody").getByRole("row").filter({ hasText: "Riverside" });
  await expect(row, "a Riverside row in the week of 28 Sep").toHaveCount(1);
  await expect(row.getByRole("spinbutton").nth(0), "Mon 28 Sep cell").toHaveValue("1");
  await phone.ctx.close();
  await desk.ctx.close();
});
