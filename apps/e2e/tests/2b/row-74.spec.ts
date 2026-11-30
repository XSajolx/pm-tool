import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { apiCall, ctxFor, inboxOf, json, listen, makeProject, makeTask, mkChannel, project, say, signedIn, tokenFor, withSql, workspace, type Notice } from "./helpers.js";
import { statusesOf } from "../1b/helpers.js";

type Row = Notice & { readAt: string | null; snoozedTill: string | null };
type Counts = { count: number; mentions: number; assigned: number; approvals: number; alerts: number };
const rowsOf = async (api: APIRequestContext, tab = "all") => json<Row[]>(await api.get(`notifications?tab=${tab}`), `inbox ${tab}`);
const countsOf = async (api: APIRequestContext) => json<Counts>(await api.get("notifications/unread-count"), "unread-count");
const inboxNav = (page: Page) => page.getByRole("button", { name: /^Inbox( \d+)?$/ });
const tabButton = (page: Page, label: string) => page.getByRole("button", { name: new RegExp(`^${label}\\b`) });
const rowOnPage = (page: Page, title: string | RegExp) => page.getByRole("listitem").filter({ hasText: title });
const tomorrowIso = () => new Date(Date.now() + 24 * 3_600_000).toISOString();

test("TC-74-02 Snoozed row leaves live tabs, appears in Later, and is excluded from unread counts", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sajol', member 'Rafi'); Rafi's three unread rows are two task assignments and one chat @mention. Unread styling is the title's font-weight class (the only exposure of that state).");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Snooze Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  await makeTask(ws.ownerApi, p.listId, "Assigned one", { assigneeIds: [rafi.acct.id] });
  await makeTask(ws.ownerApi, p.listId, "Assigned two", { assigneeIds: [rafi.acct.id] });
  const design = await mkChannel(ws.ownerApi, "design", { memberIds: [rafi.acct.id] });
  const ping = await say(ws.ownerApi, design.id, "@Rafi look at this");
  const before = await countsOf(rafi.api);
  expect(before).toMatchObject({ count: 3, mentions: 1 });
  const mention = (await rowsOf(rafi.api)).find((n) => n.entityId === ping.id)!;
  const title = "Sajol mentioned you in #design";

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto("/inbox");
  await expect(inboxNav(page)).toHaveText(/3/);
  // 1: snooze the mention row "In 1 hour"
  const row = rowOnPage(page, title);
  await expect(row).toBeVisible();
  await expect(row.getByText(title, { exact: true })).toHaveClass(/font-semibold/); // unread
  await row.hover();
  await row.getByTitle("Snooze until…").click();
  const [res] = await Promise.all([page.waitForResponse(apiCall(`notifications/${mention.id}/snooze`, "PATCH")), page.getByRole("button", { name: "In 1 hour", exact: true }).click()]);
  expect(res.status()).toBe(200);
  const until = new Date(((await res.json()) as { snoozedTill: string }).snoozedTill).getTime() - Date.now();
  expect(until).toBeGreaterThan(55 * 60_000);
  expect(until).toBeLessThan(65 * 60_000);

  // 2: All and Mentions no longer show it; Later does, without unread styling; badge 2; unread-count.mentions 0
  await expect(rowOnPage(page, title)).toHaveCount(0);
  await expect(inboxNav(page)).toHaveText(/2/);
  await tabButton(page, "Mentions").click();
  await expect(rowOnPage(page, title)).toHaveCount(0);
  await expect(page.getByText("You are all caught up.")).toBeVisible();
  await tabButton(page, "Later").click();
  const parked = rowOnPage(page, title);
  await expect(parked).toBeVisible();
  await expect(parked.getByText(title, { exact: true })).not.toHaveClass(/font-semibold/);
  expect(await countsOf(rafi.api)).toMatchObject({ count: 2, mentions: 0 });
  expect((await rowsOf(rafi.api, "later")).map((n) => n.id)).toEqual([mention.id]);
  expect((await rowsOf(rafi.api)).map((n) => n.id)).not.toContain(mention.id);

  // 3: Restore in Later
  await parked.hover();
  const [back] = await Promise.all([page.waitForResponse(apiCall(`notifications/${mention.id}/restore`, "PATCH")), parked.getByTitle("Restore to inbox").click()]);
  expect(back.status()).toBe(200);
  expect(((await back.json()) as { snoozedTill: string | null }).snoozedTill).toBeNull();
  await expect(inboxNav(page)).toHaveText(/3/);
  await tabButton(page, "All").click();
  await expect(rowOnPage(page, title)).toBeVisible();
  await expect(rowOnPage(page, title).getByText(title, { exact: true })).toHaveClass(/font-semibold/);
  await tabButton(page, "Mentions").click();
  await expect(rowOnPage(page, title)).toBeVisible();
  const restored = (await rowsOf(rafi.api)).find((n) => n.id === mention.id)!;
  expect(restored.readAt).toBeNull();
  expect(restored.snoozedTill).toBeNull();
  expect(await countsOf(rafi.api)).toMatchObject({ count: 3, mentions: 1 });
  await ctx.close();
});

test("TC-74-05 Mute a task from the task panel silences comments, status changes and mentions for me only", async ({ browser, baseline, blocked, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sajol', members 'Rafi' and 'Nadia'); Nadia is a member here (a guest cannot change a task's status). Rafi and Sajol follow task T through POST /notifications/follows. The socket logs are socket.io clients with the app's handshake. A control: after Rafi unmutes, the same kind of event reaches him.");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Mute Task Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("member", "Nadia");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: nadia.acct }]);
  const statuses = await statusesOf(ws.ownerApi, p.spaceId);
  const t = await makeTask(ws.ownerApi, p.listId, "Task T");
  for (const api of [rafi.api, ws.ownerApi]) await json(await api.post("notifications/follows", { data: { entityType: "task", entityId: t.id } }), "follow T");
  const lr = await listen(await tokenFor(rafi.acct));
  const ls = await listen(await tokenFor(ws.owner));
  const ln = await listen(await tokenFor(nadia.acct));
  const { page, ctx } = await signedIn(browser, rafi.acct);
  try {
    // 1: Rafi mutes T from the task page
    await page.goto(`/t/${t.id}`);
    const [res] = await Promise.all([page.waitForResponse(apiCall("notifications/mutes", "POST")), page.getByRole("button", { name: "Mute", exact: true }).click()]);
    expect(await res.json()).toEqual({ muted: true });
    expect(res.request().postDataJSON()).toEqual({ entityType: "task", entityId: t.id });
    await expect(page.getByRole("button", { name: "Muted", exact: true })).toBeVisible();

    // 2: Nadia comments, changes status, and mentions both
    const rowsBefore = { rafi: await rowsOf(rafi.api), sajol: await rowsOf(ws.ownerApi) };
    await json(await nadia.api.post(`tasks/${t.id}/comments`, { data: { body: "just a comment" } }), "comment");
    await json(await nadia.api.patch(`tasks/${t.id}`, { data: { statusId: statuses[1]!.id } }), "status");
    await json(await nadia.api.post(`tasks/${t.id}/comments`, { data: { body: "@Rafi @Sajol please check", mentionedUserIds: [rafi.acct.id, ws.owner.id] } }), "mention comment");

    // 3: Sajol gets commented, status_changed, mentioned; Rafi nothing; Nadia (actor) nothing
    const sajolNew = async () => (await rowsOf(ws.ownerApi)).filter((n) => !rowsBefore.sajol.some((o) => o.id === n.id) && n.entityId === t.id).map((n) => n.verb).sort();
    await expect.poll(sajolNew).toEqual(["commented", "mentioned", "status_changed"]);
    await expect.poll(() => ls.events.filter((e) => e.name === "notification:new").length).toBe(3);
    expect((await rowsOf(rafi.api)).map((n) => n.id)).toEqual(rowsBefore.rafi.map((n) => n.id));
    expect(lr.events.filter((e) => e.name === "notification:new" || e.name === "notification:push")).toEqual([]);
    expect((await rowsOf(nadia.api)).filter((n) => n.entityId === t.id)).toEqual([]);
    expect(ln.events.filter((e) => e.name === "notification:new")).toEqual([]);
    expect(ls.events.some((e) => e.name === "notification:push" && e.payload.verb === "mentioned")).toBe(true); // Sajol's push for the mention

    // control: after Rafi unmutes, a comment reaches him
    const [off] = await Promise.all([page.waitForResponse(apiCall(`notifications/mutes/task/${t.id}`, "DELETE")), page.getByRole("button", { name: "Muted", exact: true }).click()]);
    expect(await off.json()).toEqual({ muted: false });
    await json(await nadia.api.post(`tasks/${t.id}/comments`, { data: { body: "after unmute" } }), "comment after unmute");
    await expect.poll(async () => (await rowsOf(rafi.api)).filter((n) => n.entityId === t.id).map((n) => n.verb)).toEqual(["commented"]);
  } finally {
    lr.close();
    ls.close();
    ln.close();
    await ctx.close();
  }
  blocked("no-email-sink: the case also expects that Rafi gets no e-mail and Sajol gets a mention e-mail; app e-mails go through Resend, which has no local sink and no Mailpit route, so those two clauses cannot be checked. Everything else (mute POST, button state, rows, socket events, Nadia gets nothing, the unmute control) passed before this point.");
});

test("TC-74-06 Project mute covers its tasks, docs, milestones and project activity", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sajol', member 'Rafi' who is lead of project 'Riverside', so he follows it, and who is assigned task T in a stage of the project and follows docs D0-D2). Each of three rounds (before the mute = control, muted, after unmute) fires the five events with fresh docs and milestones (a doc edit by the same actor inside an hour is not announced twice, and a milestone is claimed once per reminder). The reminder sweep is the global POST /notifications/reminders/sweep (every org); the ledger rows are read by SQL because no API lists them.");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Mute Project Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const proj = await makeProject(ws.ownerApi, "Riverside", { leadId: rafi.acct.id });
  const done = (await statusesOf(ws.ownerApi, proj.spaceId)).find((s) => s.category === "done")!;
  await json(await ws.ownerApi.post(`projects/${proj.id}/stages`, { data: { name: "Build" } }), "stage");
  const stage = (await json<{ id: string; name: string }[]>(await ws.ownerApi.get(`projects/${proj.id}/stages`), "stages"))[0]!;
  const taskT = await makeTask(ws.ownerApi, proj.listId, "Task T", { assigneeIds: [rafi.acct.id], stageId: stage.id });
  await json(await rafi.api.post("notifications/follows", { data: { entityType: "project", entityId: proj.id } }), "follow project");
  const fire = async (n: number) => {
    const doc = await json<{ id: string }>(await ws.ownerApi.post("documents", { data: { title: `Doc ${n}`, projectId: proj.id } }), "doc");
    await json(await rafi.api.post("notifications/follows", { data: { entityType: "document", entityId: doc.id } }), "follow doc");
    const ms = await json<{ id: string }>(await ws.ownerApi.post(`projects/${proj.id}/milestones`, { data: { name: `M${n}`, targetDate: new Date(Date.now() + 20 * 3_600_000).toISOString() } }), "milestone");
    const extra = await makeTask(ws.ownerApi, proj.listId, `Done task ${n}`);
    await json(await ws.ownerApi.patch(`tasks/${extra.id}`, { data: { statusId: done.id } }), "complete a task"); // project_activity
    await json(await ws.ownerApi.post(`tasks/${taskT.id}/comments`, { data: { body: `comment ${n}` } }), "comment on T"); // commented
    await json(await ws.ownerApi.patch(`documents/${doc.id}`, { data: { body: `edited ${n}` } }), "edit doc"); // doc_edited
    await json(await ws.ownerApi.post(`milestones/${ms.id}/signoff`, { data: { approverId: rafi.acct.id } }), "request sign-off"); // milestone_signoff_requested
    const sw = await json<{ sent: number }>(await ws.ownerApi.post("notifications/reminders/sweep"), "sweep"); // due_soon (lead)
    expect(sw.sent).toBeGreaterThanOrEqual(1);
    const ledger = await withSql((sql) => sql`select kind from reminders where receiver_id = ${rafi.acct.id} and entity_type = 'milestone' and entity_id = ${ms.id}`); // DB read: the reminder ledger is not exposed by any API
    return { doc: doc.id, ms: ms.id, ledger: ledger.map((r) => r.kind) };
  };
  const verbsSince = async (known: Set<string>) => (await rowsOf(rafi.api)).filter((n) => !known.has(n.id)).map((n) => n.verb).sort();
  const known = async () => new Set((await rowsOf(rafi.api)).map((n) => n.id));

  // round 0 (control): nothing muted, every event reaches him
  const k0 = await known();
  const r0 = await fire(0);
  const delivered = await verbsSince(k0);
  for (const v of ["project_activity", "commented", "doc_edited", "milestone_signoff_requested", "due_soon"]) expect(delivered, `control round delivers ${v}`).toContain(v);
  expect(r0.ledger).toEqual(["due_soon"]);

  // round 1: Rafi mutes the project from its header
  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto(`/projects/${proj.id}`);
  const [mres] = await Promise.all([page.waitForResponse(apiCall("notifications/mutes", "POST")), page.getByTitle(/^Mute this project/).click()]);
  expect(await mres.json()).toEqual({ muted: true });
  await expect(page.getByTitle("Unmute this project")).toBeVisible();
  const mutes = await json<{ entityType: string; entityId: string; name: string }[]>(await rafi.api.get("notifications/mutes"), "mutes");
  expect(mutes.map((m) => [m.entityType, m.entityId, m.name])).toEqual([["project", proj.id, "Riverside"]]);
  const k1 = await known();
  const r1 = await fire(1);
  expect(await verbsSince(k1)).toEqual([]);
  expect(r1.ledger, "the sweep still wrote its ledger row for Rafi's milestone").toEqual(["due_soon"]);

  // round 2: unmute restores delivery
  const [ures] = await Promise.all([page.waitForResponse(apiCall(`notifications/mutes/project/${proj.id}`, "DELETE")), page.getByTitle("Unmute this project").click()]);
  expect(await ures.json()).toEqual({ muted: false });
  expect(await json(await rafi.api.get("notifications/mutes"), "mutes")).toEqual([]);
  const k2 = await known();
  await fire(2);
  const after = await verbsSince(k2);
  for (const v of ["project_activity", "commented", "doc_edited", "milestone_signoff_requested", "due_soon"]) expect(after, `after unmute: ${v}`).toContain(v);
  await ctx.close();
});

test("TC-74-10 A user cannot snooze/restore another user's row or unmute on their behalf", async ({ baseline, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sajol', member 'Rafi', guest 'Nadia'); N1 is Rafi's 'assigned' row for task T, which he then mutes. A control shows that Rafi himself can snooze and restore N1.");
  const ws = await workspace(baseline.orgA.id, "Snooze Scope Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const t = await makeTask(ws.ownerApi, p.listId, "Task T", { assigneeIds: [rafi.acct.id] });
  const n1 = (await rowsOf(rafi.api)).find((n) => n.entityId === t.id)!;
  await json(await rafi.api.post("notifications/mutes", { data: { entityType: "task", entityId: t.id } }), "mute T");
  const mutesBefore = await json<{ id: string }[]>(await rafi.api.get("notifications/mutes"), "mutes");
  expect(mutesBefore).toHaveLength(1);

  // 1: Nadia snoozes and restores N1: 200 with no row, nothing changes
  const sn = await nadia.api.patch(`notifications/${n1.id}/snooze`, { data: { until: tomorrowIso() } });
  expect(sn.status()).toBe(200);
  expect(["", "null"]).toContain(await sn.text());
  const re = await nadia.api.patch(`notifications/${n1.id}/restore`);
  expect(re.status()).toBe(200);
  expect(["", "null"]).toContain(await re.text());
  // 2: Nadia unmutes T "on his behalf": {muted:false}, but Rafi's mute row survives
  const un = await nadia.api.delete(`notifications/mutes/task/${t.id}`);
  expect(un.status()).toBe(200);
  expect(await un.json()).toEqual({ muted: false });
  // 3: Rafi's own view is unchanged
  const mutesAfter = await json<{ id: string }[]>(await rafi.api.get("notifications/mutes"), "mutes");
  expect(mutesAfter.map((m) => m.id)).toEqual(mutesBefore.map((m) => m.id));
  const mine = (await rowsOf(rafi.api)).find((n) => n.id === n1.id)!;
  expect(mine.snoozedTill).toBeNull();
  expect((await rowsOf(rafi.api, "later")).map((n) => n.id)).not.toContain(n1.id);
  // control: the owner of the row can snooze it and restore it
  const own = await json<Row>(await rafi.api.patch(`notifications/${n1.id}/snooze`, { data: { until: tomorrowIso() } }), "own snooze");
  expect(own.snoozedTill).not.toBeNull();
  expect((await rowsOf(rafi.api, "later")).map((n) => n.id)).toEqual([n1.id]);
  await json(await rafi.api.patch(`notifications/${n1.id}/restore`), "own restore");
  expect((await rowsOf(rafi.api)).map((n) => n.id)).toContain(n1.id);
});

test("TC-74-11 Mutes and snoozes are scoped per organization", async ({ baseline, caseDrift }) => {
  caseDrift("two throwaway workspaces stand in for Org A and Org B; Nadia is one fresh account that is a member of both (a second membership row is added). 'Same title' tasks are both called 'Shared title'. Her Org A row is her assignment to TA.");
  test.slow();
  const a = await workspace(baseline.orgA.id, "Scope A Co", "Sajol");
  const b = await workspace(baseline.orgA.id, "Scope B Co", "Tariq");
  const nadia = await a.add("member", "Nadia");
  await withSql((sql) => sql`insert into memberships (organization_id, user_id, role) values (${b.orgId}, ${nadia.acct.id}, 'member')`); // ARRANGEMENT: second membership of the same user
  const nadiaB = await ctxFor(nadia.acct, b.orgId);
  const pa = await project(a, "Riverside", [{ acct: nadia.acct }]);
  const pb = await project(b, "Riverside");
  const ta = await makeTask(a.ownerApi, pa.listId, "Shared title", { assigneeIds: [nadia.acct.id] });
  const tb = await makeTask(b.ownerApi, pb.listId, "Shared title");

  // 1: Org A: mute TA, snooze a row
  await json(await nadia.api.post("notifications/mutes", { data: { entityType: "task", entityId: ta.id } }), "mute TA");
  const rowA = (await rowsOf(nadia.api)).find((n) => n.entityId === ta.id)!;
  await json(await nadia.api.patch(`notifications/${rowA.id}/snooze`, { data: { until: tomorrowIso() } }), "snooze");
  expect((await json<{ entityId: string }[]>(await nadia.api.get("notifications/mutes"), "A mutes")).map((m) => m.entityId)).toEqual([ta.id]); // control: A has them
  expect((await rowsOf(nadia.api, "later")).map((n) => n.id)).toEqual([rowA.id]);
  // 2: Org B lists are empty
  expect(await json(await nadiaB.get("notifications/mutes"), "B mutes")).toEqual([]);
  expect(await rowsOf(nadiaB, "later")).toEqual([]);
  // 3: a comment on TB mentioning her arrives in her Org B inbox
  await json(await b.ownerApi.post(`tasks/${tb.id}/comments`, { data: { body: "@Nadia please look", mentionedUserIds: [nadia.acct.id] } }), "mention in B");
  const inB = await rowsOf(nadiaB);
  expect(inB.filter((n) => n.entityId === tb.id).map((n) => n.verb)).toEqual(["mentioned"]);
  expect(inB.some((n) => n.entityId === ta.id)).toBe(false);
  expect((await rowsOf(nadia.api)).some((n) => n.entityId === tb.id)).toBe(false);
});
