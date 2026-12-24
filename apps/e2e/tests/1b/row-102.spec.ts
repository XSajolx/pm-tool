import { test, expect as baseExpect } from "../../src/fixtures.js";

// These specs run beside the whole suite on 4 workers; the app can be slow to settle, so web-first assertions get 30 s (the first visit to a route can trigger a Vite dependency re-optimisation and page reload).
const expect = baseExpect.configure({ timeout: 30_000 });
test.describe.configure({ timeout: 90_000 });
import { signedInAt } from "./c-helpers.js";
import { json, makeTask, project, withSql, workspace } from "./helpers.js";

const FEED = '[data-testid="project-activity"]';

test("TC-102-01 Feed shows recent events across kinds, newest first, grouped by day", async ({ browser, baseline, caseDrift }) => {
  caseDrift("the case lists the first six entries as only the six named verbs; the feed also records the creation events of the same milestone/task and the stage/project set-up, which sit between them. The six verbs are asserted in that order (as an ordered subsequence of the feed), the first three entries exactly. 'Created the task' and 'commented on' are on different tasks (a comment cannot predate its own task).");
  const ws = await workspace(baseline.orgA.id, "Feed Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Feed Project");
  const stages = await json<{ id: string }[]>(await ws.ownerApi.get(`projects/${p.id}/stages`), "stages");
  const docs = await json<{ id: string }[]>(await ws.ownerApi.get(`documents?projectId=${p.id}`), "docs");
  expect(docs.length).toBeGreaterThan(0);
  // Yesterday's events (oldest first): member added, stage started, milestone reached; plus the task that gets commented on today
  await json(await ws.ownerApi.post(`projects/${p.id}/members`, { data: { userIds: [rafi.acct.id] } }), "add member");
  await json(await ws.ownerApi.patch(`stages/${stages[0]!.id}`, { data: { status: "active" } }), "start stage");
  const ms = await json<{ id: string }>(await ws.ownerApi.post(`projects/${p.id}/milestones`, { data: { name: "Beta ready" } }), "milestone");
  await json(await ws.ownerApi.patch(`milestones/${ms.id}`, { data: { reachedAt: new Date().toISOString() } }), "reach milestone");
  const older = await makeTask(ws.ownerApi, p.listId, "Older task");
  // ARRANGEMENT: the feed's day grouping needs events from yesterday; move everything so far back one day (no API sets an event's time)
  await withSql((sql) => sql`update activity_log set created_at = created_at - interval '1 day' where organization_id = ${ws.orgId}`);
  // Today's events (oldest first): doc edited, comment, task created
  await json(await ws.ownerApi.patch(`documents/${docs[0]!.id}`, { data: { body: "<p>edited body</p>" } }), "edit doc");
  await json(await ws.ownerApi.post(`tasks/${older.id}/comments`, { data: { body: "a comment" } }), "comment");
  await makeTask(ws.ownerApi, p.listId, "Newest task");

  const { page, ctx } = await signedInAt(browser, ws.owner);
  await page.goto(`/projects/${p.id}`);
  const feed = page.locator(FEED);
  await feed.scrollIntoViewIfNeeded();
  const heads = feed.locator("p.uppercase");
  await expect(heads.nth(0)).toHaveText(/^Today$/i);
  const all = await heads.allTextContents();
  const yIdx = all.findIndex((t) => /^Yesterday$/i.test(t));
  expect(yIdx).toBeGreaterThan(0);
  const items = feed.locator("li");
  const texts = (await items.allTextContents()).map((t) => t.replace(/\s+/g, " "));
  expect(texts[0]).toContain("created the task");
  expect(texts[1]).toContain("commented on");
  expect(texts[2]).toContain("edited the doc");
  const verbs = ["created the task", "commented on", "edited the doc", "reached the milestone", "started the stage", "added Rafi to the team"];
  let at = -1;
  for (const v of verbs) {
    const i = texts.findIndex((t, k) => k > at && t.includes(v));
    expect(i, `verb "${v}" after position ${at}`).toBeGreaterThan(at);
    at = i;
  }
  // today's group holds the first three, yesterday's the rest
  const todayCount = await feed.locator("div.mb-3").first().locator("li").count();
  expect(todayCount).toBe(3);
  // each entry has an avatar and a relative time
  for (const li of await items.all()) {
    expect(await li.locator("> *").nth(1).evaluate((n) => n.tagName)).not.toBe("P");
    await expect(li.locator("span[title]").last()).toHaveText(/^(just now|\d+[mh] ago|\d+d ago)$/);
  }
  // chip counts of the kinds sum to All
  const chip = async (label: string) => {
    const t = (await feed.getByRole("button", { name: new RegExp(`^${label}`) }).first().innerText()).trim();
    return Number(t.replace(/\D+/g, "") || 0);
  };
  const total = await chip("All");
  let sum = 0;
  for (const k of ["Tasks", "Comments", "Docs", "Milestones", "Stages", "Team & details"]) sum += await chip(k);
  expect(total).toBe(texts.length);
  expect(sum).toBe(total);
  await ctx.close();
});

test("TC-102-09 Non-members get 404; viewers can read", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Feed Rbac Co");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const x = await project(ws, "Project X", []);
  const y = await project(ws, "Project Y", [{ acct: nadia.acct, role: "viewer" }]);
  await makeTask(ws.ownerApi, y.listId, "Y task");
  // 1: Rafi is on neither; control: the owner reads X's feed
  expect((await ws.ownerApi.get(`projects/${x.id}/activity`)).status()).toBe(200);
  const r = await rafi.api.get(`projects/${x.id}/activity`);
  expect(r.status()).toBe(404);
  expect((await r.json()).message).toBe("Project not found");
  // 2: Nadia (viewer on Y) reads the feed read-only
  const { page, ctx } = await signedInAt(browser, nadia.acct);
  await page.goto(`/projects/${y.id}`);
  const feed = page.locator(FEED);
  await feed.scrollIntoViewIfNeeded();
  await expect(feed.locator("li").first()).toBeVisible();
  await expect(feed.locator("li").filter({ hasText: "created the task" })).toHaveCount(1);
  await expect(feed.locator("input, textarea, select")).toHaveCount(0);
  // the only buttons are the read-only kind filters (no edit/delete/add controls)
  for (const t of await feed.getByRole("button").allInnerTexts()) expect(t.trim()).toMatch(/^(All|Tasks|Comments|Docs|Milestones|Stages|Team & details)\d*$/);
  await ctx.close();
});

test("TC-102-10 Cross-organization isolation of the feed", async ({ baseline, finding }) => {
  finding("GET /projects/<other org's project id>/activity answers 200 {entries:[],statuses:{},users:{}} for an admin/owner instead of 404 (same cause as TC-99-10): ProjectAccessService.assertProject lets owners/admins through for any id and ActivityService.listForProject returns an empty feed when the project is not in the caller's org. No Org B data is returned.");
  const a = await workspace(baseline.orgA.id, "Feed Tenant A");
  const b = await workspace(baseline.orgA.id, "Feed Tenant B");
  const pa = await project(a, "A Project");
  const pb = await project(b, "Secret Zebra Project");
  const tb = await makeTask(b.ownerApi, pb.listId, "Zebra only task");
  const zed = await b.add("member", "Zed Bee");
  await json(await b.ownerApi.post(`projects/${pb.id}/members`, { data: { userIds: [zed.acct.id] } }), "B member");
  const rafi = await a.add("member", "Rafi Aye");
  await json(await a.ownerApi.post(`projects/${pa.id}/members`, { data: { userIds: [rafi.acct.id] } }), "A member");
  const ta = await makeTask(a.ownerApi, pa.listId, "A task");
  const sts = await json<{ id: string }[]>(await a.ownerApi.get(`spaces/${pa.spaceId}/statuses`), "A statuses");
  await json(await a.ownerApi.patch(`tasks/${ta.id}`, { data: { statusId: sts[1]!.id } }), "A status change");
  // controls: each owner's own feed carries own-org entries; B's feed carries B's task
  const own = await json<any>(await a.ownerApi.get(`projects/${pa.id}/activity`), "A feed");
  expect(own.entries.length).toBeGreaterThan(0);
  const theirs = await json<any>(await b.ownerApi.get(`projects/${pb.id}/activity`), "B feed");
  expect(JSON.stringify(theirs)).toContain("Zebra only task");
  // 1
  const res = await a.ownerApi.get(`projects/${pb.id}/activity`);
  const body = await res.text();
  expect(body).not.toContain("Zebra");
  expect(body).not.toContain(tb.id);
  expect.soft(res.status(), "GET another org's project feed").toBe(404);
  // 2: the maps of an Org A feed hold only Org A names
  const names = [...Object.values(own.users ?? {}), ...Object.values(own.statuses ?? {})].map(String);
  expect(names).toContain("Rafi Aye"); // control: the maps are populated
  expect(names.length).toBeGreaterThan(1);
  expect(names).not.toContain("Zed Bee");
  expect(JSON.stringify(own)).not.toContain(b.owner.id);
  const bUsers = Object.keys(theirs.users ?? {});
  for (const id of bUsers) expect(Object.keys(own.users ?? {})).not.toContain(id);
});
