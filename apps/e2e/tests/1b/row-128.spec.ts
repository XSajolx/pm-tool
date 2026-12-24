import type { Page } from "@playwright/test";
import { test, expect as baseExpect } from "../../src/fixtures.js";

// These specs run beside the whole suite on 4 workers; the app can be slow to settle, so web-first assertions get 30 s (the first visit to a route can trigger a Vite dependency re-optimisation and page reload).
const expect = baseExpect.configure({ timeout: 30_000 });
test.describe.configure({ timeout: 90_000 });
import { uiSignIn } from "../1a/auth-helpers.js";
import { json, makeTask, project, workspace } from "./helpers.js";

// `ux-mobile` cases: tagged @mobile (the config runs them only in the Pixel 7 project). The page comes from the project's own context
// (Pixel 7: touch, mobile, 412x915); each case sets the 375 px / 768 px / 1024 px widths of the case with setViewportSize.
test.use({ timezoneId: "UTC", locale: "en-US" });
const MOBILE = { tag: "@mobile" } as const;
const size = (page: Page, width: number, height = 667) => page.setViewportSize({ width, height });
const bar = (page: Page) => page.locator("div.md\\:hidden.border-b").first();
const sidebar = (page: Page) => page.locator("aside").first();
const noHScroll = async (page: Page) => {
  const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  expect(sw).toBeLessThanOrEqual(iw);
};

test("TC-128-01 Mobile bar replaces the sidebar below 768 px", MOBILE, async ({ page, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Mobile Co");
  const rafi = await ws.add("member", "Rafi");
  await project(ws, "Riverside", [{ acct: rafi.acct }]);
  await uiSignIn(page, rafi.acct.email, rafi.acct.password);
  for (const [w, h] of [[375, 667], [412, 915]] as const) {
    await size(page, w, h);
    await page.goto("/projects");
    await expect(page.getByRole("heading", { name: /Projects/i }).first()).toBeVisible();
    await expect(sidebar(page)).toBeHidden();
    const b = bar(page);
    await expect(b).toBeVisible();
    const items = [b.getByRole("button", { name: "Menu" }), b.getByText("4S", { exact: true }), b.getByRole("button", { name: "Search" }), b.getByTestId("mobile-new-task"), b.getByRole("link", { name: "Inbox" }), b.getByTestId("mobile-expense"), b.getByRole("link", { name: /Log time/ })];
    const boxes = [];
    for (const it of items) { await expect(it).toBeVisible(); boxes.push((await it.boundingBox())!); }
    const rowY = boxes[0]!.y + boxes[0]!.height / 2;
    for (const bx of boxes) {
      expect(bx.y).toBeLessThanOrEqual(rowY); // one row: every item spans the row's centre line
      expect(bx.y + bx.height).toBeGreaterThanOrEqual(rowY);
      expect(bx.x).toBeGreaterThanOrEqual(0);
      expect(bx.x + bx.width).toBeLessThanOrEqual(w + 0.5);
    }
    await expect(items[0]!).toHaveText("☰");
    await expect(items[2]!).toHaveText("⌕");
    await expect(items[3]!).toHaveText("＋ Task");
    await expect(items[5]!).toHaveText("🧾");
    await noHScroll(page);
  }
  for (const w of [768, 1024]) {
    await size(page, w, 900);
    await expect(sidebar(page)).toBeVisible();
    await expect(bar(page)).toBeHidden();
  }
  await size(page, 375, 667);
  await expect(bar(page)).toBeVisible(); // control: the bar returns when narrowed again
  await expect(sidebar(page)).toBeHidden();
  await noHScroll(page);
});

test("TC-128-02 Drawer opens from ☰ and closes on backdrop or navigation", MOBILE, async ({ page, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Mobile Drawer Co");
  const rafi = await ws.add("member", "Rafi");
  for (let i = 0; i < 14; i++) await project(ws, `Scroll fill ${i}`, [{ acct: rafi.acct }]);
  await uiSignIn(page, rafi.acct.email, rafi.acct.password);
  await size(page, 375, 667);
  await page.goto("/projects");
  await expect(page.getByText("Scroll fill 0").filter({ visible: true }).first()).toBeVisible();
  const scroller = () => page.evaluate(() => Math.max(0, ...[...document.querySelectorAll<HTMLElement>("*")].filter((e) => e.scrollHeight > e.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)).map((e) => e.scrollTop)));
  // control: with the drawer closed the page behind scrolls
  await page.mouse.move(200, 400);
  await page.mouse.wheel(0, 400);
  await expect.poll(scroller).toBeGreaterThan(0);
  await page.mouse.wheel(0, -2000);
  await expect.poll(scroller).toBe(0);

  const drawer = page.locator("div.fixed.inset-0.z-40");
  await bar(page).getByRole("button", { name: "Menu" }).tap();
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("link", { name: "Time Tracking" })).toBeVisible();
  await expect(drawer.locator("div.bg-black\\/30")).toBeVisible(); // dimmed backdrop
  const sb = await drawer.locator("aside").boundingBox();
  expect(sb!.x).toBeLessThanOrEqual(0.5); // slid in from the left edge, over the page
  await page.mouse.move(340, 400);
  await page.mouse.wheel(0, 400);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); // let the wheel event settle
  expect(await scroller()).toBe(0); // the page behind does not scroll
  // 2: tap the backdrop (right of the 240 px sidebar)
  await page.touchscreen.tap(340, 400);
  await expect(drawer).toBeHidden();
  // 3
  await bar(page).getByRole("button", { name: "Menu" }).tap();
  await expect(drawer).toBeVisible();
  await drawer.getByRole("link", { name: "Time Tracking" }).tap();
  await expect(page).toHaveURL(/\/time$/);
  await expect(drawer).toBeHidden();
});

test("TC-128-04 Task panel fits the screen and all fields are reachable", MOBILE, async ({ page, baseline, caseDrift }) => {
  caseDrift("'with the keyboard open' is emulated by shrinking the viewport height to 330 px (what an on-screen keyboard leaves); no real soft keyboard exists in the harness.");
  const ws = await workspace(baseline.orgA.id, "Mobile Task Co");
  const rafi = await ws.add("member", "Rafi");
  const a = await ws.add("member", "Anna");
  const b = await ws.add("member", "Ben");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: a.acct }, { acct: b.acct }]);
  const t = await makeTask(rafi.api, p.listId, "Mobile task", { description: "A long description. ".repeat(40) });
  for (const u of [rafi.acct, a.acct, b.acct]) await json(await rafi.api.post(`tasks/${t.id}/assignees`, { data: { userId: u.id } }), "assignee");
  const cf = await json<{ id: string }>(await ws.ownerApi.post("custom-fields", { data: { entityType: "task", name: "Client ref", type: "text" } }), "custom field");
  await json(await ws.ownerApi.put(`custom-fields/values/task/${t.id}`, { data: { values: { [cf.id]: "REF-1" } } }), "cf value");
  await json(await rafi.api.post("linked-files", { data: { entityType: "task", entityId: t.id, url: "https://drive.google.com/file/d/abc123/view", name: "Brief" } }), "linked file");
  for (let i = 1; i <= 5; i++) await json(await rafi.api.post(`tasks/${t.id}/comments`, { data: { body: `Existing comment ${i}` } }), "comment");

  await uiSignIn(page, rafi.acct.email, rafi.acct.password);
  await size(page, 375, 667);
  await page.goto(`/l/${p.listId}`);
  // the row is one button; at 375 px the title text itself has no visible width in the list (observation in the report), so the row is tapped
  await page.getByRole("button", { name: /^Select task (?:[A-Z]+-\d+ )?Mobile task/ }).tap();
  const panel = page.getByTestId("task-panel");
  await expect(panel).toBeVisible();
  const pb = (await panel.boundingBox())!;
  expect(Math.round(pb.width)).toBe(375); // w-full below the 440 px cap
  await expect(page.locator("div.fixed.inset-0.bg-black\\/20")).toBeVisible(); // backdrop
  // every field is reachable by vertical scroll
  for (const label of ["Status", "Priority", "Start date", "Due date", "Estimate", "Client"]) await expect(panel.getByText(label, { exact: true }).first()).toBeAttached();
  await panel.getByText("Client ref", { exact: false }).first().scrollIntoViewIfNeeded();
  await expect(panel.getByText("Client ref").first()).toBeInViewport();
  await panel.getByText("Brief").first().scrollIntoViewIfNeeded();
  await expect(panel.getByText("Brief").first()).toBeInViewport();
  await panel.getByText("Existing comment 5").scrollIntoViewIfNeeded();
  await expect(panel.getByText("Existing comment 5")).toBeInViewport();
  const composer = panel.getByPlaceholder("Leave a comment… type @ to mention someone");
  await composer.scrollIntoViewIfNeeded();
  await expect(composer).toBeInViewport();
  // edit the title
  const title = panel.locator("textarea").first();
  await title.scrollIntoViewIfNeeded();
  await title.fill("Mobile task renamed");
  await title.blur();
  await expect.poll(async () => (await json<any>(await rafi.api.get(`tasks/${t.id}`), "task")).title).toBe("Mobile task renamed");
  // keyboard open: emulated by shrinking the viewport height to what an on-screen keyboard leaves (Chrome resizes the layout viewport the same way)
  await size(page, 375, 330);
  await composer.scrollIntoViewIfNeeded();
  await composer.tap();
  await expect(composer).toBeInViewport();
  await composer.fill("Typed on mobile");
  await panel.getByRole("button", { name: /^(Comment|Send|Post)/ }).first().tap();
  await expect.poll(async () => (await json<any>(await rafi.api.get(`tasks/${t.id}`), "task")).comments.map((c: any) => c.body)).toContain("Typed on mobile");
  await size(page, 375, 667);
  await noHScroll(page);
});

test("TC-128-05 Chat shows list and thread as separate screens with a back link", MOBILE, async ({ page, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Mobile Chat Co");
  const rafi = await ws.add("member", "Rafi");
  const general = await json<{ id: string }>(await ws.ownerApi.post("chat/channels", { data: { name: "general", memberIds: [rafi.acct.id] } }), "general");
  await json(await ws.ownerApi.post("chat/channels", { data: { name: "riverside", memberIds: [rafi.acct.id] } }), "riverside");
  await json(await ws.ownerApi.post(`chat/channels/${general.id}/messages`, { data: { body: "hello general" } }), "msg");
  await uiSignIn(page, rafi.acct.email, rafi.acct.password);
  await size(page, 375, 667);
  await page.goto("/chat");
  const list = page.getByTestId("chat-channel-list");
  await expect(list).toBeVisible();
  await expect(list.getByText("general")).toBeVisible();
  await expect(list.getByText("riverside")).toBeVisible();
  await page.waitForLoadState("networkidle"); // channels loaded: an auto-jump effect would have fired by now
  await expect(page).toHaveURL(/\/chat$/);
  await expect(page.getByTestId("chat-back")).toBeHidden();
  await expect(page.getByText("hello general")).toHaveCount(0);
  // 2
  await list.getByText("general").first().tap();
  await expect(page).toHaveURL(new RegExp(`/chat/${general.id}$`));
  await expect(page.getByText("hello general")).toBeVisible();
  await expect(page.getByTestId("chat-back")).toBeVisible();
  await expect(page.getByTestId("chat-back")).toHaveText("‹ Channels");
  await expect(list).toBeHidden();
  // 3
  await page.getByTestId("chat-back").tap();
  await expect(page).toHaveURL(/\/chat$/);
  await expect(list).toBeVisible();
  await expect(page.getByText("hello general")).toHaveCount(0);
  // 4: 1024 px, list and thread side by side, no back link
  await size(page, 1024, 800);
  await page.goto(`/chat/${general.id}`);
  await expect(list).toBeVisible();
  await expect(page.getByText("hello general")).toBeVisible();
  await expect(page.getByTestId("chat-back")).toBeHidden();
  const lb = (await list.boundingBox())!;
  const tb = (await page.getByText("hello general").boundingBox())!;
  expect(tb.x).toBeGreaterThanOrEqual(lb.x + lb.width - 1);
});
