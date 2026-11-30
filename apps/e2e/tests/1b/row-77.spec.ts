import { test, expect } from "../../src/fixtures.js";
import { ctxFor, json, makeTask, project, signedIn, statusesOf, withSql, workspace } from "./helpers.js";
import type { APIRequestContext } from "@playwright/test";

type Notif = { id: string; verb: string; category: string; title: string; body: string | null; entityType: string; entityId: string; organizationId: string; triggeredBy: { name: string } | null; data: Record<string, any> | null };
type Follow = { userId: string; entityType: string; entityId: string; reason: string; name: string };
const list = async (api: APIRequestContext, tab = "all") => json<Notif[]>(await api.get(`notifications?tab=${tab}`), `list ${tab}`);
const follows = async (api: APIRequestContext) => json<Follow[]>(await api.get("notifications/follows"), "follows");
const followPath = (r: { url(): string; request(): { method(): string } }) => new URL(r.url()).pathname === "/api/notifications/follows" && r.request().method() === "POST";

test("TC-77-01 Follow a task manually and receive its comment, status, property and completion events", async ({ browser, baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Follow Task Co");
  const rafi = await ws.add("member", "Rafi");
  const sajol = await ws.add("admin", "Sajol");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: sajol.acct }]);
  const statuses = await statusesOf(ws.ownerApi, p.spaceId);
  const inProgress = statuses.find((s) => s.name === "In Progress")!;
  const title = `Followed ${uid()}`;
  const t = await makeTask(ws.ownerApi, p.listId, title, { assigneeIds: [sajol.acct.id] });

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto(`/t/${t.id}`);
  const followBtn = page.getByRole("button", { name: "Follow", exact: true });
  const posted = page.waitForResponse(followPath);
  await followBtn.click();
  const res = await posted;
  expect(res.ok()).toBe(true);
  expect(await res.json()).toEqual({ following: true });
  await expect(page.getByRole("button", { name: "Following", exact: true })).toBeVisible();
  const mine = (await follows(rafi.api)).filter((f) => f.entityId === t.id);
  expect(mine).toHaveLength(1);
  expect(mine[0]).toMatchObject({ entityType: "task", userId: rafi.acct.id, reason: "manual" }); // follows row reason manual

  await json(await sajol.api.post(`tasks/${t.id}/comments`, { data: { body: "Looking at this" } }), "comment");
  await json(await sajol.api.patch(`tasks/${t.id}`, { data: { statusId: inProgress.id } }), "status");
  await json(await sajol.api.patch(`tasks/${t.id}`, { data: { priority: "high" } }), "priority");
  await json(await sajol.api.post(`tasks/${t.id}/complete`), "complete");

  const rows = (await list(rafi.api)).filter((n) => n.entityId === t.id);
  expect(rows.map((n) => n.verb).sort()).toEqual(["commented", "completed", "status_changed", "updated"]);
  for (const n of rows) {
    expect(n.triggeredBy?.name, n.verb).toBe("Sajol");
    expect(n.category, n.verb).toBe("other"); // Rafi is not an assignee
  }
  // Replies tab: the comment.
  const replies = (await list(rafi.api, "replies")).filter((n) => n.entityId === t.id);
  expect(replies.map((n) => n.verb)).toEqual(["commented"]);
  // Sajol is the actor of all four and receives none of them.
  const sajolRows = (await list(sajol.api)).filter((n) => n.entityId === t.id && n.triggeredBy?.name === "Sajol");
  expect(sajolRows).toEqual([]);

  // The inbox renders "Sajol <verb label>".
  await page.goto("/inbox");
  const labels = { commented: "commented", status_changed: "changed the status", updated: "made changes", completed: "marked this complete" };
  const inboxRows = page.locator("li").filter({ hasText: title });
  await expect(inboxRows).toHaveCount(4);
  for (const label of Object.values(labels)) await expect(inboxRows.filter({ hasText: `Sajol ${label}` })).toHaveCount(1);
  await ctx.close();
});

test("TC-77-02 Follow a project and receive project_activity for chat-feed events", async ({ browser, baseline, uid, finding }) => {
  finding("Creating a task in a followed project sends Rafi nothing: TasksService.create posts no project event (only completion goes through chatEvents.postForList), although the case lists \"create a task in P\" among the events that must reach followers. Every other listed event (complete a task, stage change, milestone reached, doc created and shared in the project) does produce its project_activity row.");
  const ws = await workspace(baseline.orgA.id, "Follow Project Co");
  const rafi = await ws.add("member", "Rafi");
  const sajol = await ws.add("admin", "Sajol");
  const p = await project(ws, `Riverside ${uid()}`, [{ acct: rafi.acct }, { acct: sajol.acct }]);
  const open = await makeTask(ws.ownerApi, p.listId, `Open ${uid()}`);
  const openFull = await json<{ reference: string | null }>(await ws.ownerApi.get(`tasks/${open.id}`), "task");
  const stage = await json<{ id: string; name: string }>(await ws.ownerApi.post(`projects/${p.id}/stages`, { data: { name: `Design ${uid()}` } }), "stage");
  const milestone = await json<{ id: string; name: string }>(await ws.ownerApi.post(`projects/${p.id}/milestones`, { data: { name: `Beta ${uid()}`, targetDate: new Date(Date.now() + 14 * 86_400_000).toISOString() } }), "milestone");

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto(`/projects/${p.id}`);
  const posted = page.waitForResponse(followPath);
  await page.getByRole("button", { name: /^Follow this project/ }).click();
  expect((await posted).ok()).toBe(true);
  await expect(page.getByRole("button", { name: /^Stop following this project/ })).toBeVisible();

  const created = `Created by Sajol ${uid()}`;
  await json(await sajol.api.post("tasks", { data: { listId: p.listId, title: created } }), "create task");
  await json(await sajol.api.post(`tasks/${open.id}/complete`), "complete task");
  await json(await sajol.api.patch(`stages/${stage.id}`, { data: { status: "active" } }), "stage change");
  await json(await sajol.api.patch(`milestones/${milestone.id}`, { data: { reachedAt: new Date().toISOString() } }), "milestone reached");
  const docTitle = `Spec ${uid()}`;
  const doc = await json<{ id: string }>(await sajol.api.post("documents", { data: { title: docTitle, projectId: p.id } }), "create doc");

  const alerts = (await list(rafi.api, "alerts")).filter((n) => n.entityId === p.id);
  for (const n of alerts) {
    expect(n.verb).toBe("project_activity");
    expect(n.category).toBe("other");
    expect(n.entityType).toBe("project");
    expect(typeof n.data?.link).toBe("string");
  }
  const byTitle = (needle: string) => alerts.filter((n) => n.title.includes(needle));
  expect.soft(byTitle(created), "task created in the project").toHaveLength(1);
  const done = byTitle(`completed ${openFull.reference ? openFull.reference + " " : ""}Open `);
  expect(done, "task completed").toHaveLength(1);
  expect(done[0]!.data?.link).toBe(`/t/${open.id}`);
  expect(byTitle(`started the “${stage.name}” stage`), "stage changed").toHaveLength(1);
  expect(byTitle(`reached the “${milestone.name}” milestone`), "milestone reached").toHaveLength(1);
  const shared = byTitle(`shared the doc “${docTitle}”`);
  expect(shared, "doc created and shared").toHaveLength(1);
  expect(shared[0]!.data?.link).toBe(`/docs/${doc.id}`);
  expect(alerts.every((n) => n.triggeredBy?.name === "Sajol")).toBe(true);

  // Clicking a row opens /projects/P.
  await page.goto("/inbox");
  await page.getByRole("button", { name: /^Alerts/ }).click();
  const row = page.locator("li").filter({ hasText: `shared the doc “${docTitle}”` });
  await expect(row).toBeVisible();
  await row.click();
  await expect(page).toHaveURL(new RegExp(`/projects/${p.id}$`));
  await ctx.close();
});

test("TC-77-09 Follows are per user and cannot be created or removed for someone else", async ({ baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Follow Rbac Co");
  const rafi = await ws.add("member", "Rafi");
  const sajol = await ws.add("admin", "Sajol");
  const nadia = await ws.add("guest", "Nadia");
  const p = await project(ws, `Riverside ${uid()}`, [{ acct: rafi.acct }, { acct: sajol.acct }, { acct: nadia.acct, role: "viewer" }]);
  const t = await makeTask(ws.ownerApi, p.listId, `Shared ${uid()}`);
  const body = (userId?: string) => ({ data: { entityType: "task", entityId: t.id, ...(userId ? { userId } : {}) } });

  expect((await sajol.api.post("notifications/follows", body())).ok()).toBe(true);
  expect((await follows(sajol.api)).some((f) => f.entityId === t.id && f.userId === sajol.acct.id)).toBe(true);

  // Step 1: Rafi names Sajol as the follower; the follow is Rafi's own.
  const forOther = await rafi.api.post("notifications/follows", body(sajol.acct.id));
  expect(forOther.ok()).toBe(true);
  const rafiFollows = (await follows(rafi.api)).filter((f) => f.entityId === t.id);
  expect(rafiFollows).toHaveLength(1);
  expect(rafiFollows[0]!.userId).toBe(rafi.acct.id);
  expect((await follows(sajol.api)).filter((f) => f.entityId === t.id)).toHaveLength(1); // no second row for Sajol

  // Step 2: Rafi unfollows: only his row goes.
  expect((await rafi.api.delete(`notifications/follows/task/${t.id}`)).ok()).toBe(true);
  expect((await follows(rafi.api)).filter((f) => f.entityId === t.id)).toEqual([]);
  // Step 3.
  const sajolAfter = (await follows(sajol.api)).filter((f) => f.entityId === t.id);
  expect(sajolAfter).toHaveLength(1);
  expect(sajolAfter[0]!.userId).toBe(sajol.acct.id);

  // Any role, a guest included, may follow and unfollow for themselves.
  const guestFollow = await nadia.api.post("notifications/follows", body());
  expect(guestFollow.ok()).toBe(true);
  expect((await follows(nadia.api)).some((f) => f.entityId === t.id && f.userId === nadia.acct.id)).toBe(true);
  expect((await nadia.api.delete(`notifications/follows/task/${t.id}`)).ok()).toBe(true);
  expect((await follows(nadia.api)).some((f) => f.entityId === t.id)).toBe(false);
  expect((await follows(sajol.api)).filter((f) => f.entityId === t.id)).toHaveLength(1); // still there
});

test("TC-77-10 Following an entity you cannot access must not leak its activity", async ({ baseline, uid, finding }) => {
  finding("POST /notifications/follows accepts a project the caller cannot open: The follow is accepted (201) for Rafi (org member, not a project member; GET /projects/P is 404 for him) and for guest Nadia, and, which is what fails the case (it tolerates an accepted follow only if nothing is delivered), every later project event is fanned out to him as project_activity, with task titles and doc names in the title. NotificationsController.follow / NotificationsService.follow (notifications.controller.ts:106, notifications.service.ts:612) have no access check and notifyFollowers (notifications.service.ts:657) fans out to every follows row without re-checking access: a P0 broken-access-control defect, as the case predicts.");
  const ws = await workspace(baseline.orgA.id, "Follow Leak Co");
  const rafi = await ws.add("member", "Rafi");
  const sajol = await ws.add("member", "Sajol");
  const mina = await ws.add("member", "Mina");
  const nadia = await ws.add("guest", "Nadia");
  const p = await project(ws, `Secret ${uid()}`, [{ acct: sajol.acct }, { acct: mina.acct }]);
  const secretTask = `Secret task ${uid()}`;
  const secretDoc = `Secret doc ${uid()}`;
  const t = await makeTask(ws.ownerApi, p.listId, secretTask);
  // Preconditions: neither Rafi nor Nadia can open the project.
  expect((await rafi.api.get(`projects/${p.id}`)).status()).toBe(404);
  expect((await nadia.api.get(`projects/${p.id}`)).status()).toBe(404);

  // Positive control: a project member who follows does get the activity (so "no rows" below cannot be vacuous).
  expect((await mina.api.post("notifications/follows", { data: { entityType: "project", entityId: p.id } })).ok()).toBe(true);

  const attempt = await rafi.api.post("notifications/follows", { data: { entityType: "project", entityId: p.id } });
  const attemptN = await nadia.api.post("notifications/follows", { data: { entityType: "project", entityId: p.id } });
  await json(await sajol.api.post(`tasks/${t.id}/complete`), "complete");
  await json(await sajol.api.post("documents", { data: { title: secretDoc, projectId: p.id } }), "doc");

  const minaRows = (await list(mina.api, "alerts")).filter((n) => n.entityId === p.id);
  expect(minaRows.map((n) => n.title).join("|")).toContain(secretTask); // control

  // The case accepts either a refused follow or, at minimum, no project_activity delivered: only a leak fails it. Whether the follow itself was accepted is context.
  const refused = [attempt.status(), attemptN.status()].every((c) => c === 403 || c === 404);
  const leaked = JSON.stringify(await list(rafi.api, "alerts"));
  expect.soft(leaked, "no project_activity delivered to Rafi (task title)").not.toContain(secretTask);
  expect.soft(leaked, "no project_activity delivered to Rafi (doc name)").not.toContain(secretDoc);
  expect.soft(JSON.stringify(await list(nadia.api, "alerts")), "nothing delivered to the guest either").not.toContain(secretTask);
  if (!refused) console.log(`TC-77-10 context: follow accepted (Rafi ${attempt.status()}, Nadia ${attemptN.status()})`);
});

test("TC-77-11 Cross-organization follow attempts produce no notifications in either workspace", async ({ baseline, uid, finding }) => {
  finding("POST /notifications/follows accepts a task from another workspace: Nadia (Org A only) is given a follow row for Org B's task TB, and when Mina (Org B) comments on TB a notifications row for receiver Nadia is written with Org B's organization_id (a non-member of that workspace). The follow endpoint checks neither that the entity exists in the caller's workspace nor that the caller may see it (notifications.service.ts:612 follow(), controller notifications.controller.ts:106); followersOf (notifications.service.ts:651) is not scoped by organization, so fan-out crosses the tenant boundary. A P0 defect, as the case predicts.");
  const a = await workspace(baseline.orgA.id, "Follow Tenant A");
  const b = await workspace(baseline.orgA.id, "Follow Tenant B");
  const nadia = await a.add("guest", "Nadia");
  const mina = await b.add("member", "Mina");
  const pb = await project(b, `Beta ${uid()}`, [{ acct: mina.acct }]);
  const tb = await makeTask(b.ownerApi, pb.listId, `TB ${uid()}`);

  // Positive control: an Org B member who follows TB is notified by Mina's comment (the path works).
  const watcher = await b.add("member", "Watcher");
  await json(await b.ownerApi.post(`projects/${pb.id}/members`, { data: { userIds: [watcher.acct.id] } }), "add watcher");
  expect((await watcher.api.post("notifications/follows", { data: { entityType: "task", entityId: tb.id } })).ok()).toBe(true);

  const attempt = await nadia.api.post("notifications/follows", { data: { entityType: "task", entityId: tb.id } });
  await json(await mina.api.post(`tasks/${tb.id}/comments`, { data: { body: "Org B only" } }), "comment");

  expect((await list(watcher.api)).some((n) => n.entityId === tb.id && n.verb === "commented")).toBe(true); // control

  expect.soft([400, 403, 404], "Nadia's cross-organization follow is refused").toContain(attempt.status());
  expect.soft(await list(nadia.api), "nothing in her Org A inbox").toEqual([]);
  // The case inspects the notifications table: a row for a non-member of Org B must not exist at all. Another workspace's rows are
  // invisible to every API call Nadia can make (she is not a member of Org B), so this clause needs the table.
  const rows = await withSql((sql) => sql`select organization_id, title from notifications where receiver_id = ${nadia.acct.id}`);
  expect.soft(rows, "no notifications row for Nadia in any organization").toEqual([]);
});
