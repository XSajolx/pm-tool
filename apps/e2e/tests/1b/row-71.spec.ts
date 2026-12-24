import { randomUUID } from "node:crypto";
import { request, type Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { API_URL } from "../../src/stack-env.js";
import { forgeToken, injectSession, subjectOf, uiSignIn } from "../1a/auth-helpers.js";
import { addMembership, seedNotification } from "./c-helpers.js";
import { ctxFor, json, makeTask, path, project, signedIn, workspace } from "./helpers.js";

type Counts = { count: number; all: number; mentions: number; assigned: number; approvals: number; alerts: number; replies: number };
type Row = { id: string; organizationId: string; title: string; readAt: string | null; archivedAt: string | null; snoozedTill: string | null; isImportant: boolean };

const homeLink = (page: Page) => page.getByRole("link", { name: /^Home/ });
const rowOf = (page: Page, title: string) => page.locator("li").filter({ hasText: title });
/** Every URL the page navigates to (client-side history changes included), so a deep link that the app then resolves elsewhere is still seen. */
const navLog = (page: Page) => {
  const urls: string[] = [];
  page.on("framenavigated", (f) => {
    if (f === page.mainFrame()) urls.push(new URL(f.url()).pathname);
  });
  return urls;
};
/**
 * The case's task deep link is /t/:taskId. That route is a stable link that resolves the task's list and replaces itself with
 * /l/:listId?task=:taskId (TaskOpenPage), so a URL check made at the wrong moment sees either one. Assert both: the app did go to
 * /t/:taskId, and the URL settles on the task's list with its panel open.
 */
async function expectTaskDeepLink(page: Page, urls: string[], taskId: string, listId: string) {
  await expect(page).toHaveURL(new RegExp(`/l/${listId}\\?task=${taskId}$`));
  expect(urls, "the app navigated to /t/:taskId").toContain(`/t/${taskId}`);
}

test("TC-71-01 Sidebar badge equals live unread count and updates after opening a row", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("'the app navigates to the entity': the task link /t/:taskId resolves to the task's list with its panel open (/l/:listId?task=:taskId); the test checks the app went to /t/:taskId and waits for that settled URL.");
  const ws = await workspace(baseline.orgA.id, "Inbox Badge Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const task = await makeTask(ws.ownerApi, p.listId, `Badge task ${uid()}`); // not assigned to Rafi: his rows are exactly the seeded ones
  const mk = (title: string, o: object = {}) => seedNotification({ orgId: ws.orgId, receiverId: rafi.acct.id, title, entityType: "task", entityId: task.id, ...o });
  const unread = [`U1 ${uid()}`, `U2 ${uid()}`, `U3 ${uid()}`];
  const ids = [await mk(unread[0]!, { ageSec: 30 }), await mk(unread[1]!, { ageSec: 40 }), await mk(unread[2]!, { ageSec: 50 })];
  await mk(`R1 ${uid()}`, { read: true, ageSec: 60 });
  await mk(`R2 ${uid()}`, { read: true, ageSec: 70 });
  // Rows that must never be counted: archived and snoozed-into-the-future (both unread).
  await mk(`Archived ${uid()}`, { archived: true, ageSec: 80 });
  await mk(`Snoozed ${uid()}`, { snoozedTill: new Date(Date.now() + 86_400_000), ageSec: 90 });

  const rafiApi = await ctxFor(rafi.acct, ws.orgId);
  const counts = await json<Counts>(await rafiApi.get("notifications/unread-count"), "unread-count");
  expect(counts).toMatchObject({ count: 3, all: 3 });

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await expect(homeLink(page)).toHaveText(/Home\s*3$/);
  await page.goto("/inbox");
  const urls = navLog(page);
  const first = rowOf(page, unread[0]!); // newest unread row
  await expect(first).toBeVisible();
  const read = page.waitForResponse(path(`notifications/${ids[0]}/read`, "PATCH"));
  await first.click();
  const res = await read;
  expect(res.status()).toBe(200);
  expect((await res.json()).readAt).not.toBeNull();
  await expectTaskDeepLink(page, urls, task.id, p.listId); // navigated to the entity

  await page.goto("/inbox");
  await expect(homeLink(page)).toHaveText(/Home\s*2$/);
  expect((await json<Counts>(await rafiApi.get("notifications/unread-count"), "unread-count")).count).toBe(2);
  await ctx.close();
});

test("TC-71-03 Clicking a row marks it read and deep-links per entity type", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("task -> /t/:taskId: that link resolves to the task's list with its panel open (/l/:listId?task=:taskId); the test checks the app went to /t/:taskId and waits for that settled URL. Every other entity type is checked on its own URL as written.");
  const ws = await workspace(baseline.orgA.id, "Inbox Links Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const task = await makeTask(ws.ownerApi, p.listId, `Link task ${uid()}`);
  const doc = await json<{ id: string }>(await ws.ownerApi.post("documents", { data: { title: `Link doc ${uid()}` } }), "create doc");
  const projectId = p.id;
  const channelId = randomUUID();
  const invoiceId = randomUUID();
  const sheetId = randomUUID();
  const milestoneId = randomUUID();
  const messageId = randomUUID();
  const cases = [
    { label: "task", entityType: "task", entityId: task.id, data: null, url: `/t/${task.id}` },
    { label: "document", entityType: "document", entityId: doc.id, data: null, url: `/docs/${doc.id}` },
    { label: "project", entityType: "project", entityId: projectId, data: null, url: `/projects/${projectId}` },
    { label: "milestone", entityType: "milestone", entityId: milestoneId, data: { projectId }, url: `/projects/${projectId}` },
    { label: "message", entityType: "message", entityId: messageId, data: { channelId }, url: `/chat/${channelId}` },
    { label: "invoice", entityType: "invoice", entityId: invoiceId, data: null, url: `/finance/invoices/${invoiceId}` },
    { label: "timesheet", entityType: "timesheet", entityId: sheetId, data: null, url: `/timesheets` },
  ].map((c, i) => ({ ...c, title: `${c.label} row ${uid()}`, ageSec: 10 + i }));
  for (const c of cases) await seedNotification({ orgId: ws.orgId, receiverId: rafi.acct.id, title: c.title, entityType: c.entityType, entityId: c.entityId, data: c.data, verb: "updated", ageSec: c.ageSec });
  const rafiApi = await ctxFor(rafi.acct, ws.orgId);
  expect((await json<Counts>(await rafiApi.get("notifications/unread-count"), "count")).count).toBe(7);

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto("/inbox");
  const urls = navLog(page);
  await expect(page.getByRole("button", { name: /^All/ })).toBeVisible();
  let remaining = cases.length;
  for (const c of cases) {
    const row = rowOf(page, c.title);
    await expect(row, `${c.label} row visible`).toBeVisible();
    await expect(row.locator("span").first()).toHaveClass(/bg-indigo-500/); // unread dot
    await expect(row.getByText(c.title, { exact: true })).toHaveClass(/font-semibold/);
    const read = page.waitForResponse(path(`notifications/${await idOf(rafiApi, c.title)}/read`, "PATCH"));
    await row.click();
    expect((await read).status()).toBe(200);
    if (c.entityType === "task") await expectTaskDeepLink(page, urls, task.id, p.listId);
    else await expect(page, `${c.label} deep link`).toHaveURL(new RegExp(`${c.url.replace(/\//g, "\\/")}$`));
    remaining--;
    expect((await json<Counts>(await rafiApi.get("notifications/unread-count"), "count")).count, `badge after ${c.label}`).toBe(remaining);
    await page.goto("/inbox");
    const again = rowOf(page, c.title);
    await expect(again).toBeVisible();
    await expect(again.locator("span").first()).toHaveClass(/bg-slate-200/); // grey dot
    await expect(again.getByText(c.title, { exact: true })).not.toHaveClass(/font-semibold/);
    await expect(homeLink(page)).toHaveText(remaining ? new RegExp(`Home\\s*${remaining}$`) : /^Home$/);
  }
  await ctx.close();
});

async function idOf(api: Awaited<ReturnType<typeof ctxFor>>, title: string) {
  const rows = await json<Row[]>(await api.get("notifications?tab=all"), "list");
  return rows.find((r) => r.title === title)!.id;
}

test("TC-71-10 A member cannot read, archive or flag another member's notification", async ({ baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Inbox Rbac Co");
  const rafi = await ws.add("member", "Rafi");
  const sajol = await ws.add("admin", "Sajol");
  const title = `N1 ${uid()}`;
  const n1 = await seedNotification({ orgId: ws.orgId, receiverId: sajol.acct.id, title });
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();

  // Positive control: the same row list works for its owner and shows N1 unread.
  const before = await json<Row[]>(await sajol.api.get("notifications?tab=all"), "Sajol list");
  expect(before.find((r) => r.id === n1)).toMatchObject({ readAt: null, archivedAt: null, snoozedTill: null, isImportant: false });

  const attempts = [
    await rafi.api.patch(`notifications/${n1}/read`),
    await rafi.api.patch(`notifications/${n1}/archive`),
    await rafi.api.patch(`notifications/${n1}/important`),
    await rafi.api.patch(`notifications/${n1}/restore`),
    await rafi.api.patch(`notifications/${n1}/snooze`, { data: { until: tomorrow } }),
  ];
  for (const r of attempts) {
    expect(r.status()).toBe(200);
    const body = (await r.text()).trim();
    expect(body === "" || body === "null", `body "${body}" is null`).toBe(true);
  }
  // An id that does not exist answers the same way (no existence oracle).
  const ghost = await rafi.api.patch(`notifications/${randomUUID()}/read`);
  expect(ghost.status()).toBe(200);
  expect((await ghost.text()).trim()).toBe(await attempts[0]!.text().then((t) => t.trim()));

  const rafiList = await json<Row[]>(await rafi.api.get("notifications?tab=all"), "Rafi list");
  expect(rafiList.map((r) => r.id)).not.toContain(n1);
  const after = await json<Row[]>(await sajol.api.get("notifications?tab=all"), "Sajol list");
  expect(after.find((r) => r.id === n1)).toMatchObject({ readAt: null, archivedAt: null, snoozedTill: null, isImportant: false });
  expect((await json<Counts>(await sajol.api.get("notifications/unread-count"), "count")).count).toBe(1);
});

test("TC-71-11 Cross-organization isolation of inbox rows and counts", async ({ browser, baseline, uid }) => {
  const a = await workspace(baseline.orgA.id, "Inbox Tenant A");
  const b = await workspace(baseline.orgA.id, "Inbox Tenant B");
  const rafi = await a.add("member", "Rafi");
  const sakif = a.owner; // owner of A and also of B
  await addMembership(b.orgId, sakif.id, "owner");
  const aTitles = [1, 2, 3, 4].map((i) => `A${i} ${uid()}`);
  const aIds: string[] = [];
  for (const t of aTitles) aIds.push(await seedNotification({ orgId: a.orgId, receiverId: sakif.id, title: t }));
  const bTitle = `B1 ${uid()}`;
  await seedNotification({ orgId: b.orgId, receiverId: sakif.id, title: bTitle });

  const inA = await ctxFor(sakif, a.orgId);
  const inB = await ctxFor(sakif, b.orgId);
  const listA = await json<Row[]>(await inA.get("notifications"), "list A");
  expect(listA).toHaveLength(4);
  expect(listA.every((r) => r.organizationId === a.orgId)).toBe(true);
  expect((await json<Counts>(await inA.get("notifications/unread-count"), "count A")).count).toBe(4);
  const listB = await json<Row[]>(await inB.get("notifications"), "list B");
  expect(listB.map((r) => r.title)).toEqual([bTitle]);
  expect(listB[0]!.organizationId).toBe(b.orgId);
  expect((await json<Counts>(await inB.get("notifications/unread-count"), "count B")).count).toBe(1);

  // UI: the badge follows the active workspace.
  for (const [orgId, n] of [[a.orgId, 4], [b.orgId, 1]] as const) {
    const ctx = await browser.newContext({ baseURL: "http://localhost:5174" });
    const page = await ctx.newPage();
    await uiSignIn(page, sakif.email, sakif.password);
    // The app clears the stored workspace while signed out, so pick the active one after sign-in and reload. Wait for the
    // signed-in shell first: until /auth/me has answered, the app may still write its default workspace over ours.
    await expect(homeLink(page)).toBeVisible({ timeout: 15_000 });
    await page.evaluate((id: string) => localStorage.setItem("pm:activeOrgId", id), orgId);
    await page.reload();
    await expect.poll(() => page.evaluate(() => localStorage.getItem("pm:activeOrgId")), { message: "the wanted workspace stuck" }).toBe(orgId);
    await expect(homeLink(page)).toHaveText(new RegExp(`Home\\s*${n}$`));
    await ctx.close();
  }

  // Step 3: an Org A row id through Org B's context is not found there (null) and stays unread in A.
  const cross = await inB.patch(`notifications/${aIds[0]}/read`);
  expect(cross.status()).toBe(200);
  expect((await cross.text()).trim() === "" || (await cross.text()).trim() === "null").toBe(true);
  expect((await json<Counts>(await inA.get("notifications/unread-count"), "count A")).count).toBe(4);
  // Control: the same call in its own org does mark it read.
  expect((await json<Row>(await inA.patch(`notifications/${aIds[0]}/read`), "read in A")).readAt).not.toBeNull();

  // Step 4: Rafi has no membership in B.
  const rafiInB = await ctxFor(rafi.acct, b.orgId);
  const denied = await rafiInB.get("notifications");
  expect([403, 404]).toContain(denied.status());
  expect(await denied.text()).not.toContain(bTitle);
  const rafiInA = await ctxFor(rafi.acct, a.orgId);
  expect((await rafiInA.get("notifications")).status()).toBe(200); // control: his own org works
});

test("TC-71-12 Every inbox endpoint requires authentication", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Inbox Auth Co");
  const rafi = await ws.add("member", "Rafi");
  const anon = await request.newContext({ baseURL: `${API_URL}/` });
  const id = randomUUID();
  const calls = (c: typeof anon) => [
    () => c.get("notifications"),
    () => c.get("notifications/unread-count"),
    () => c.post("notifications/read-all", { data: {} }),
    () => c.post("notifications/clear-all", { data: {} }),
    () => c.patch(`notifications/${id}/read`),
  ];
  for (const call of calls(anon)) {
    const r = await call();
    expect(r.status()).toBe(401);
    expect(await r.text()).not.toMatch(/"title"|"receiverId"/);
  }
  // Expired JWT (signed by the local key, exp in the past).
  const now = Math.floor(Date.now() / 1000);
  const expired = forgeToken({ sub: await subjectOf(rafi.acct.id), email: rafi.acct.email, iat: now - 7200, exp: now - 3600 });
  const expiredCtx = await request.newContext({ baseURL: `${API_URL}/`, extraHTTPHeaders: { authorization: `Bearer ${expired.token}`, "x-org-id": ws.orgId } });
  for (const call of calls(expiredCtx)) expect((await call()).status()).toBe(401);
  // Control: a valid token for the same user reaches the same routes.
  const valid = forgeToken({ sub: await subjectOf(rafi.acct.id), email: rafi.acct.email });
  const validCtx = await request.newContext({ baseURL: `${API_URL}/`, extraHTTPHeaders: { authorization: `Bearer ${valid.token}`, "x-org-id": ws.orgId } });
  expect((await validCtx.get("notifications/unread-count")).status()).toBe(200);

  // The web app: no session -> sign-in form, no sidebar badge; expired injected session -> same.
  for (const inject of [false, true]) {
    const ctx = await browser.newContext({ baseURL: "http://localhost:5174" });
    const page = await ctx.newPage();
    if (inject) await injectSession(page, expired.token, expired.payload);
    await page.goto("/inbox");
    await expect(page.getByLabel("Work email")).toBeVisible();
    await expect(page.getByRole("link", { name: /^Home/ })).toHaveCount(0);
    await ctx.close();
  }
});
