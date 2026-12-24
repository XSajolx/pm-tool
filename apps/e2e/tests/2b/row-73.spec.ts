import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ROLE, apiCall, ctxFor, inboxOf, json, listen, makeTask, messagesOf, mkChannel, openChannel, project, say, signedIn, tokenFor, withSql, workspace, type Notice } from "./helpers.js";
import { statusesOf } from "../1b/helpers.js";
import { openSettingsSection } from "../1a/auth-helpers.js";

type Channels = Record<string, { inApp: boolean; email: boolean; push: boolean }>;
type Prefs = { channels: Channels; digest: Record<string, unknown>; quietHours: unknown };
const prefsOf = async (api: APIRequestContext) => json<Prefs>(await api.get("notifications/preferences"), "preferences");
const gear = (page: import("@playwright/test").Page) => page.getByTitle("Notification settings");

test("TC-73-02 Toggling a switch saves immediately with a partial patch", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace with a member 'Rafi' (preferences are per user, and baseline Rafi's would be shared state). The request is read from the page's own PATCH (page.waitForResponse), not from DevTools.");
  const ws = await workspace(baseline.orgA.id, "Prefs Toggle Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const before = await prefsOf(rafi.api);
  expect(before.channels.comment!.inApp).toBe(true);

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto("/inbox");
  await gear(page).click();
  const box = page.getByRole("checkbox", { name: "Comments on tasks I follow - In-app" });
  await expect(box).toBeChecked();
  const [res] = await Promise.all([page.waitForResponse(apiCall("notifications/preferences", "PATCH")), box.click()]);
  expect(res.status()).toBe(200);
  expect(res.request().postDataJSON()).toEqual({ comment: { inApp: false } });
  const after = (await res.json()) as Prefs;
  const expected = structuredClone(before.channels);
  expected.comment!.inApp = false;
  expect(after.channels).toEqual(expected); // the full matrix, every other value unchanged
  await expect(box).not.toBeChecked();

  // 3: reload and reopen
  await page.reload();
  await gear(page).click();
  await expect(page.getByRole("checkbox", { name: "Comments on tasks I follow - In-app" })).not.toBeChecked();
  expect((await prefsOf(rafi.api)).channels).toEqual(expected);
  await ctx.close();
});

test("TC-73-03 In-app off suppresses the row and the socket event at delivery time", async ({ baseline, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sajol', member 'Rafi', project 'Riverside'); the socket listener is a socket.io client with Rafi's token and the app's handshake, logging every event. Rafi follows T1 through POST /notifications/follows. A control (statusChange.inApp switched back on, then another status change) shows the suppressed event does arrive when not suppressed.");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Prefs Delivery Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const statuses = await statusesOf(ws.ownerApi, p.spaceId);
  const t1 = await makeTask(ws.ownerApi, p.listId, "Task T1");
  await json(await rafi.api.post("notifications/follows", { data: { entityType: "task", entityId: t1.id } }), "follow T1");
  await json(await rafi.api.patch("notifications/preferences", { data: { statusChange: { inApp: false } } }), "statusChange off");
  const live = await listen(await tokenFor(rafi.acct));
  const newEvents = () => live.events.filter((e) => e.name === "notification:new");
  const unread = async () => (await json<{ count: number }>(await rafi.api.get("notifications/unread-count"), "unread")).count;
  try {
    const badge = await unread();
    // 1: Sajol changes T1's status
    await json(await ws.ownerApi.patch(`tasks/${t1.id}`, { data: { statusId: statuses[1]!.id } }), "status change");
    // 3 (run before the assertions of step 2 so that the socket has demonstrably delivered what it was going to): Sajol comments
    await json(await ws.ownerApi.post(`tasks/${t1.id}/comments`, { data: { body: "first comment" } }), "comment");
    await expect.poll(() => newEvents().length, { message: "the comment's notification:new arrived" }).toBe(1);
    // 2: no status row, no status event, badge only moved by the comment
    const alerts = await json<Notice[]>(await rafi.api.get("notifications?tab=alerts"), "alerts");
    expect(alerts.filter((n) => n.entityId === t1.id).map((n) => n.verb)).toEqual(["commented"]);
    expect(newEvents().map((e) => e.payload.verb)).toEqual(["commented"]);
    expect(await unread()).toBe(badge + 1);
    // the opt-out is enforced before insert: no stored row at all (DB read: the API only lists what the inbox shows, which would also hide a row filtered at read time)
    const stored = await withSql((sql) => sql`select verb from notifications where receiver_id = ${rafi.acct.id} and entity_id = ${t1.id}`);
    expect(stored.map((r) => r.verb)).toEqual(["commented"]);

    // control: the same event arrives once the switch is on again
    await json(await rafi.api.patch("notifications/preferences", { data: { statusChange: { inApp: true } } }), "statusChange on");
    await json(await ws.ownerApi.patch(`tasks/${t1.id}`, { data: { statusId: statuses[2]!.id } }), "second status change");
    await expect.poll(() => newEvents().map((e) => e.payload.verb)).toEqual(["commented", "status_changed"]);
    expect((await json<Notice[]>(await rafi.api.get("notifications?tab=alerts"), "alerts")).filter((n) => n.entityId === t1.id).map((n) => n.verb).sort()).toEqual(["commented", "status_changed"]);
  } finally {
    live.close();
  }
});

test("TC-73-07 Only owner/admin can change workspace defaults; the change is audited", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sakif', admin 'Sajol', member 'Rafi', guest 'Nadia', and a second guest 'Kim' for the 'client-role membership' (Orbit has no client membership role; Kim is an Org A guest persona in the seed). The users call in the order Rafi, Nadia, Kim, Sajol, Sakif so that the read-back after the three refusals still shows the default and the two successful saves are then audited; every user sends the same body.");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Defaults Co", "Sakif");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const kim = await ws.add("guest", "Kim");
  const patch = (api: APIRequestContext) => api.patch("notifications/workspace-defaults", { data: { channels: { mention: { email: false } } } });
  const mentionEmail = async (api: APIRequestContext) => (await json<{ channels: Channels }>(await api.get("notifications/workspace-defaults"), "defaults")).channels.mention!.email;
  expect(await mentionEmail(ws.ownerApi)).toBe(true);

  // 1, 2: the refusals first (403, nothing changes), GET open to every member
  for (const [who, api] of [["Rafi", rafi.api], ["Nadia", nadia.api], ["Kim", kim.api]] as const) {
    const res = await patch(api);
    expect(res.status(), `${who} PATCH`).toBe(403);
    expect(((await res.json()) as { message: string }).message, `${who} message`).toBe("Requires role: owner or admin");
    expect(await mentionEmail(ws.ownerApi), `${who}: nothing changed`).toBe(true);
  }
  for (const [who, api] of [["Rafi", rafi.api], ["Nadia", nadia.api], ["Kim", kim.api], ["Sajol", sajol.api], ["Sakif", ws.ownerApi]] as const) {
    expect((await api.get("notifications/workspace-defaults")).status(), `${who} GET`).toBe(200);
  }
  // control: owner/admin save
  const s1 = await patch(sajol.api);
  expect(s1.status()).toBe(200);
  expect(await mentionEmail(rafi.api)).toBe(false);
  const s2 = await patch(ws.ownerApi);
  expect(s2.status()).toBe(200);

  // 3: Rafi's Settings > Notifications renders the table with disabled switches
  const r = await signedIn(browser, rafi.acct);
  await openSettingsSection(r.page, "Notifications");
  const table = r.page.getByTestId("notification-defaults");
  await expect(table.getByRole("checkbox").first()).toBeVisible();
  const boxes = table.locator("table").getByRole("checkbox"); // the 10 types x 3 channels matrix
  expect(await boxes.count()).toBe(30);
  for (let i = 0; i < 30; i++) await expect(boxes.nth(i)).toBeDisabled();
  await expect(table.getByRole("checkbox", { name: "Mentions & assigned comments Email" })).not.toBeChecked();
  await r.ctx.close();
  // control: the owner's switches are enabled
  const o = await signedIn(browser, ws.owner);
  await openSettingsSection(o.page, "Notifications");
  await expect(o.page.getByTestId("notification-defaults").getByRole("checkbox", { name: "Mentions & assigned comments Email" })).toBeEnabled();
  await o.ctx.close();

  // 4: the audit feed has one entry per successful save
  const audit = await json<{ entries: { action: string; actor: { id: string; name: string } | null; changes: { field: string; from: unknown; to: unknown }[] | null }[] }>(await ws.ownerApi.get("audit?entityType=workspace&q=notification_defaults_updated"), "audit");
  const mine = audit.entries.filter((e) => e.action === "notification_defaults_updated");
  expect(mine.map((e) => e.actor?.id).sort()).toEqual([sajol.acct.id, ws.owner.id].sort());
  for (const e of mine) expect(e.changes).toEqual([{ field: "channels.mention", from: null, to: { email: false } }]);
});

test("TC-73-08 Preferences are per (organization, user)", async ({ baseline, uid, caseDrift, finding }) => {
  finding("chat.inApp=false does not suppress the 'posted' row: chat messages insert their inbox rows directly (ChatService.notifyMentions → db.insert(notifications)), bypassing NotificationsService.insertAndPush where the per-type matrix is applied, and the 'all messages' branch explicitly skips the global preference. The case expects Nadia's Org A chat activity row to be suppressed after PATCH /notifications/preferences {chat:{inApp:false}}.");
  caseDrift("two throwaway workspaces stand in for Org A and Org B; Nadia is one fresh account that is a guest in both (a membership row added to the second). In each, a channel where she has notify 'all' gets one plain post (the 'chat activity' row) and one @Nadia mention. The notification_preferences rows are read by SQL because no API lists stored rows.");
  test.slow();
  const tag = uid();
  const a = await workspace(baseline.orgA.id, "Prefs Org A Co", "Sajol");
  const b = await workspace(baseline.orgA.id, "Prefs Org B Co", "Tariq");
  const nadia = await a.add("guest", "Nadia");
  await withSql((sql) => sql`insert into memberships (organization_id, user_id, role) values (${b.orgId}, ${nadia.acct.id}, 'guest')`); // ARRANGEMENT: second membership of the same user
  const nadiaB = await ctxFor(nadia.acct, b.orgId);
  const chA = await mkChannel(a.ownerApi, `general-${tag}`, { memberIds: [nadia.acct.id] });
  const chB = await mkChannel(b.ownerApi, `general-${tag}`, { memberIds: [nadia.acct.id] });
  for (const [api, ch] of [[nadia.api, chA], [nadiaB, chB]] as const) await json(await api.patch(`chat/channels/${ch.id}/notify`, { data: { notify: "all" } }), "notify all");

  // 1: Org A: chat.inApp off
  expect((await prefsOf(nadia.api)).channels.chat!.inApp).toBe(true);
  const set = await json<Prefs>(await nadia.api.patch("notifications/preferences", { data: { chat: { inApp: false } } }), "chat off in A");
  expect(set.channels.chat!.inApp).toBe(false);
  // 2: Org B still has the defaults
  expect((await prefsOf(nadiaB)).channels.chat).toEqual({ inApp: true, email: false, push: false });
  // 3: a plain post and a mention in each
  const aPlain = await say(a.ownerApi, chA.id, `plain A ${tag}`);
  const aPing = await say(a.ownerApi, chA.id, `@Nadia ping A ${tag}`);
  const bPlain = await say(b.ownerApi, chB.id, `plain B ${tag}`);
  const bPing = await say(b.ownerApi, chB.id, `@Nadia ping B ${tag}`);
  const rowsB = (await inboxOf(nadiaB)).filter((n) => n.entityType === "message").map((n) => [n.entityId, n.verb]);
  expect(rowsB).toEqual(expect.arrayContaining([[bPlain.id, "posted"], [bPing.id, "mentioned"]]));
  const rowsA = (await inboxOf(nadia.api)).filter((n) => n.entityType === "message").map((n) => [n.entityId, n.verb]);
  expect(rowsA, "the mention (type 'mention') still arrives in Org A").toEqual(expect.arrayContaining([[aPing.id, "mentioned"]]));
  expect.soft(rowsA, "the plain chat-activity row is suppressed in Org A").not.toEqual(expect.arrayContaining([[aPlain.id, "posted"]]));
  expect((await messagesOf(a.ownerApi, chA.id)).length).toBe(2);

  // 4: the stored rows: one per (organization, user), only where something was saved
  const rows = await withSql((sql) => sql<{ organization_id: string }[]>`select organization_id from notification_preferences where user_id = ${nadia.acct.id}`); // DB read: no API lists the stored rows
  expect(rows.map((r) => r.organization_id)).toEqual([a.orgId]);
  await json(await nadiaB.patch("notifications/preferences", { data: { mention: { email: false } } }), "save in B");
  const two = await withSql((sql) => sql<{ organization_id: string }[]>`select organization_id from notification_preferences where user_id = ${nadia.acct.id}`);
  expect(two.map((r) => r.organization_id).sort()).toEqual([a.orgId, b.orgId].sort());
  expect((await prefsOf(nadia.api)).channels.mention!.email).toBe(true); // B's save did not touch A's row
});
