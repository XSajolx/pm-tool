import { test, expect } from "../../src/fixtures.js";
import { WEB_URL } from "../../src/stack-env.js";
import { apiSignIn, bearer, openSettingsSection } from "../1a/auth-helpers.js";
import { email as uniqueEmail } from "../1a/b-helpers.js";
import { NOTIF_CHANNELS, NOTIF_ROWS, addMembership, apiCall, auditOf, defaultsOf, inboxOf, insideWindow, json, listen, makeTask, outsideWindow, prefsOf, project, signedIn, switchOrg, tokenFor, withSql, workspace, MESSAGE_403_ADMIN_OWNER } from "./helpers.js";

const gear = (page: import("@playwright/test").Page) => page.getByTitle("Notification settings");
const NO_EMAIL = "no-email-sink: the e-mail clause ('no email is sent', 'mailer log shows skipped/held', 'at 09:00 Dhaka a new mention emails normally'): app e-mail goes through Resend, which has no local sink and no RESEND_API_KEY here, so an e-mail can neither be received nor shown as skipped; a partial check of the other clauses would not count as a pass.";

test("TC-111-01 Toggle a default channel and persist", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace whose owner is named 'Sakif' (the baseline owner's workspace-wide defaults are shared state). Property changes > Email is OFF by default, so there is nothing to untick: it is ticked through the API first (arrangement) and then unticked in the UI as the case says. The case's audit row is read from GET /audit and from the Audit log page.");
  const ws = await workspace(baseline.orgA.id, "Defaults Toggle Co", "Sakif");
  await json(await ws.ownerApi.patch("notifications/workspace-defaults", { data: { channels: { propertyChange: { email: true } } } }), "arrange: email on");
  expect((await defaultsOf(ws.ownerApi)).channels.propertyChange!.email).toBe(true);

  const { page, ctx } = await signedIn(browser, ws.owner);
  await openSettingsSection(page, "Notifications");
  const box = page.getByTestId("notification-defaults").getByRole("checkbox", { name: "Property changes Email" });
  await expect(box).toBeChecked();
  const [res] = await Promise.all([page.waitForResponse(apiCall("notifications/workspace-defaults", "PATCH")), box.click()]);
  expect(res.status()).toBe(200);
  expect(res.request().postDataJSON()).toEqual({ channels: { propertyChange: { email: false } } });
  await expect(box).not.toBeChecked();

  await page.reload();
  await openSettingsSection(page, "Notifications");
  const again = page.getByTestId("notification-defaults").getByRole("checkbox", { name: "Property changes Email" });
  await expect(again).toBeVisible();
  await expect(again).not.toBeChecked();
  expect((await defaultsOf(ws.ownerApi)).channels.propertyChange).toEqual({ inApp: true, email: false, push: false });

  // audit row "notification defaults updated" with field channels.propertyChange (the arrangement's own row has to: {email: true})
  const rows = (await auditOf(ws.ownerApi, "entityType=workspace&q=notification_defaults_updated")).entries.filter((e) => e.action === "notification_defaults_updated");
  const mine = rows.filter((e) => e.changes.length === 1 && e.changes[0]!.field === "channels.propertyChange" && e.changes[0]!.from === null && JSON.stringify(e.changes[0]!.to) === '{"email":false}');
  expect(mine).toHaveLength(1);
  expect(mine[0]!.actor?.id).toBe(ws.owner.id);
  await openSettingsSection(page, "Audit log");
  const uiRow = page.getByTestId("audit-log").getByRole("row").filter({ hasText: "notification defaults updated" }).filter({ hasText: '{"email":false}' });
  await expect(uiRow).toHaveCount(1);
  await expect(uiRow).toContainText("channels.propertyChange");
  await ctx.close();
});

test("TC-111-02 New member inherits the workspace defaults", async ({ browser, baseline, caseDrift }) => {
  caseDrift("propertyChange.email=false and chat.push=false are the built-in defaults already, so on their own they would show nothing inherited. Task completed > Email is also switched ON as a workspace default (built-in: off) so that an inherited value is distinguishable; every one of the 30 switches is compared with the workspace matrix. Throwaway workspace with owner 'Sakif'; the invitee signs up through the invite link (the invite e-mail has no sink, so the token is read from invitations.token: arrangement).");
  const ws = await workspace(baseline.orgA.id, "Defaults Inherit Co", "Sakif");
  await json(await ws.ownerApi.patch("notifications/workspace-defaults", { data: { channels: { propertyChange: { email: false }, chat: { push: false }, taskCompleted: { email: true } } } }), "set defaults");
  const matrix = (await defaultsOf(ws.ownerApi)).channels;
  expect(matrix.propertyChange!.email).toBe(false);
  expect(matrix.chat!.push).toBe(false);
  expect(matrix.taskCompleted!.email).toBe(true);

  const newhire = uniqueEmail("newhire");
  const inv = await json<{ invitationId: string }>(await ws.ownerApi.post("members/invite", { data: { email: newhire, name: "New Hire", role: "member" } }), "invite");
  // ARRANGEMENT: the invite e-mail has no sink and no API returns the token.
  const [row] = await withSql((sql) => sql<{ token: string }[]>`select token from invitations where id = ${inv.invitationId}`);
  const pw = "Str0ngPassw0rd!";
  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await page.goto(`/?invite=${row!.token}`);
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
  await page.getByLabel("Full name").fill("New Hire");
  await page.getByLabel("Password", { exact: true }).fill(pw);
  const me = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/auth/me" && r.status() === 200);
  await page.getByRole("button", { name: "Create account" }).click();
  await me;

  await page.goto("/inbox");
  await gear(page).click();
  // the case's two switches, then the whole matrix
  await expect(page.getByRole("checkbox", { name: "Property changes - Email" })).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Chat activity - Push" })).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Task completed - Email" })).toBeChecked(); // the distinguishing inherited value
  for (const [key, label] of NOTIF_ROWS) {
    for (const [ch, chLabel] of NOTIF_CHANNELS) {
      const box = page.getByRole("checkbox", { name: `${label} - ${chLabel}`, exact: true });
      if (matrix[key]![ch as "inApp" | "email" | "push"]) await expect(box, `${label} ${chLabel} on`).toBeChecked();
      else await expect(box, `${label} ${chLabel} off`).not.toBeChecked();
    }
  }
  const session = await apiSignIn(newhire, pw);
  expect(session.status).toBeLessThan(300);
  const mine = await prefsOf(await bearer(session.token!, ws.orgId));
  expect(mine.channels).toEqual(matrix);
  await ctx.close();
});

test("TC-111-04 Quiet hours suppress email and push but not in-app", async ({ baseline, caseDrift, blocked }) => {
  caseDrift("the quiet window is 20:00-08:00 Asia/Dhaka in the case and 'now' is 23:00 Dhaka. The server decides with its own real clock (page.clock cannot move it, and no page is used), so the window is chosen around the real current Dhaka time: from 2 hours before to 3 hours after now (margin of at least 2 h on each side, the same 'crosses midnight' logic). The 'at 09:00 Dhaka' control uses a window that starts 4 hours from now, so now is outside it. Throwaway workspace: owner 'Sajol' writes the comment, member 'Rafi' is the receiver; his e-mail switch for mentions is the built-in ON.");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Quiet Hours Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const t = await makeTask(ws.ownerApi, p.listId, "Quiet ping");
  expect((await prefsOf(rafi.api)).channels.mention).toEqual({ inApp: true, email: true, push: true });
  const l = await listen(await tokenFor(rafi.acct));
  try {
    const set = await json<{ quietHours: Record<string, unknown> }>(await ws.ownerApi.patch("notifications/workspace-defaults", { data: { quietHours: insideWindow() } }), "quiet window around now");
    expect(set.quietHours).toMatchObject({ enabled: true, timezone: "Asia/Dhaka" });
    expect((await prefsOf(rafi.api)).workspaceQuietHours).toMatchObject({ enabled: true, timezone: "Asia/Dhaka" });
    const mentions = async () => (await inboxOf(rafi.api)).filter((n) => n.verb === "mentioned");

    // 1-2: inside the window
    await json(await ws.ownerApi.post(`tasks/${t.id}/comments`, { data: { body: "@Rafi quiet round one", mentionedUserIds: [rafi.acct.id] } }), "mention inside the window");
    await expect.poll(async () => (await mentions()).length, { message: "in-app row lands inside the quiet window" }).toBe(1);
    await expect.poll(() => l.events.filter((e) => e.name === "notification:new" && e.payload.verb === "mentioned").length).toBe(1);

    // control: window moved away from now, a new mention is pushed (so an absent push above is a real absence)
    await json(await ws.ownerApi.patch("notifications/workspace-defaults", { data: { quietHours: outsideWindow() } }), "quiet window away from now");
    await json(await ws.ownerApi.post(`tasks/${t.id}/comments`, { data: { body: "@Rafi quiet round two", mentionedUserIds: [rafi.acct.id] } }), "mention outside the window");
    await expect.poll(async () => (await mentions()).length).toBe(2);
    await expect.poll(() => l.events.filter((e) => e.name === "notification:push" && e.payload.verb === "mentioned").length, { message: "control: push outside the window" }).toBe(1);

    // the one push belongs to round two: it comes after round two's in-app event, and round one produced none
    const news = l.events.map((e, i) => ({ e, i })).filter((x) => x.e.name === "notification:new" && x.e.payload.verb === "mentioned");
    const pushes = l.events.map((e, i) => ({ e, i })).filter((x) => x.e.name === "notification:push");
    expect(news).toHaveLength(2);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.i, "push comes after the second in-app event, none after the first").toBeGreaterThan(news[1]!.i);
  } finally {
    l.close();
  }
  blocked(NO_EMAIL + " Checked before this point: the in-app row (and its socket event) lands inside the window, no push event is emitted inside it, and the control mention outside the window gives one push event.");
});

test("TC-111-09 Member cannot change defaults", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sakif', member 'Rafi' (the baseline Rafi's own preferences are shared state). The workspace quiet hours are switched on first (arrangement) so that the quiet form's time boxes would be enabled for an admin: a 'disabled' reading is then not just the form's own 'quiet hours are off' state. Control: the owner's boxes are enabled and the owner's PATCH works (made after the read-back).");
  const ws = await workspace(baseline.orgA.id, "Defaults RBAC Co", "Sakif");
  const rafi = await ws.add("member", "Rafi");
  await json(await ws.ownerApi.patch("notifications/workspace-defaults", { data: { quietHours: { enabled: true, start: "21:00", end: "07:00" } } }), "arrange quiet hours on");
  const before = await defaultsOf(rafi.api);
  expect(before.quietHours).toMatchObject({ enabled: true, start: "21:00", end: "07:00" });

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await openSettingsSection(page, "Notifications");
  const panel = page.getByTestId("notification-defaults");
  await expect(panel.getByRole("checkbox", { name: "Property changes Email" })).toBeVisible();
  const boxes = panel.locator("table").getByRole("checkbox");
  expect(await boxes.count()).toBe(30);
  for (let i = 0; i < 30; i++) await expect(boxes.nth(i)).toBeDisabled();
  await expect(panel.getByRole("checkbox", { name: "Quiet hours" })).toBeChecked();
  await expect(panel.getByRole("checkbox", { name: "Quiet hours" })).toBeDisabled();
  await expect(panel.getByLabel("Quiet from")).toBeDisabled();
  await expect(panel.getByLabel("Quiet until")).toBeDisabled();
  await expect(panel.getByLabel("Timezone")).toBeDisabled();
  await ctx.close();

  // the API
  const denied = await rafi.api.patch("notifications/workspace-defaults", { data: { channels: { propertyChange: { email: true } }, quietHours: { enabled: false } } });
  expect(denied.status()).toBe(403);
  expect(((await denied.json()) as { message: string }).message).toBe(MESSAGE_403_ADMIN_OWNER);
  expect(await defaultsOf(ws.ownerApi), "nothing changed").toEqual(before);
  // Rafi can still change his own preferences
  const own = await rafi.api.patch("notifications/preferences", { data: { propertyChange: { email: true } } });
  expect(own.status()).toBe(200);
  expect((await prefsOf(rafi.api)).channels.propertyChange!.email).toBe(true);
  expect((await defaultsOf(ws.ownerApi)).channels.propertyChange!.email, "his own switch did not touch the workspace default").toBe(false);

  // control: the owner sees enabled boxes and can save
  const o = await signedIn(browser, ws.owner);
  await openSettingsSection(o.page, "Notifications");
  await expect(o.page.getByTestId("notification-defaults").getByRole("checkbox", { name: "Property changes Email" })).toBeEnabled();
  await expect(o.page.getByTestId("notification-defaults").getByLabel("Quiet from")).toBeEnabled();
  await o.ctx.close();
  expect((await ws.ownerApi.patch("notifications/workspace-defaults", { data: { channels: { propertyChange: { email: true } } } })).status()).toBe(200);
  expect((await defaultsOf(rafi.api)).channels.propertyChange!.email).toBe(true);
});

test("TC-111-10 Defaults and quiet hours are per organisation", async ({ browser, baseline, uid, caseDrift, blocked }) => {
  caseDrift("two throwaway workspaces: A (owner 'Sakif') and B (owner 'Omar', with Sakif added as admin by a DB insert - arrangement, no API adds an existing user without an invite e-mail). The quiet window in A is chosen around the real current Dhaka time (the server uses its own clock; the case's '23:00 Dhaka' cannot be set). 'A user who is only in org B' is 'Bob'; 'Alice' is only in A. The org switch is the sidebar's workspace menu.");
  test.slow();
  const tag = uid();
  const nameA = `Tenant Quiet A ${tag}`;
  const nameB = `Tenant Quiet B ${tag}`;
  const a = await workspace(baseline.orgA.id, nameA, "Sakif");
  const b = await workspace(baseline.orgA.id, nameB, "Omar");
  await addMembership(b.orgId, a.owner.id, "admin");
  const alice = await a.add("member", "Alice");
  const bob = await b.add("member", "Bob");
  const pa = await project(a, "Riverside", [{ acct: alice.acct }]);
  const pb = await project(b, "Acme", [{ acct: bob.acct }]);
  const ta = await makeTask(a.ownerApi, pa.listId, "A quiet ping");
  const tb = await makeTask(b.ownerApi, pb.listId, "B quiet ping");

  // 1: quiet hours in A
  await json(await a.ownerApi.patch("notifications/workspace-defaults", { data: { quietHours: insideWindow() } }), "A quiet");
  expect((await defaultsOf(a.ownerApi)).quietHours.enabled).toBe(true);

  // 2: the section in A, then in B
  const { page, ctx } = await signedIn(browser, a.owner);
  await switchOrg(page, nameA);
  await openSettingsSection(page, "Notifications");
  await expect(page.getByTestId("notification-defaults").getByRole("checkbox", { name: "Quiet hours" })).toBeChecked();
  const bDefaults = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/notifications/workspace-defaults" && r.request().headers()["x-org-id"] === b.orgId);
  await switchOrg(page, nameB);
  expect((await bDefaults).status()).toBe(200);
  const quietBox = page.getByTestId("notification-defaults").getByRole("checkbox", { name: "Quiet hours" });
  await expect(quietBox).toBeVisible();
  await expect(quietBox).not.toBeChecked();
  await ctx.close();
  expect((await defaultsOf(b.ownerApi)).quietHours.enabled).toBe(false);
  expect((await defaultsOf(a.ownerApi)).quietHours.enabled).toBe(true);

  // 3: a notification for a user who is only in B (push goes out) and one for a user only in A (push held); in-app lands in both
  const la = await listen(await tokenFor(alice.acct));
  const lb = await listen(await tokenFor(bob.acct));
  try {
    await json(await a.ownerApi.post(`tasks/${ta.id}/comments`, { data: { body: "@Alice", mentionedUserIds: [alice.acct.id] } }), "mention Alice");
    await json(await b.ownerApi.post(`tasks/${tb.id}/comments`, { data: { body: "@Bob", mentionedUserIds: [bob.acct.id] } }), "mention Bob");
    await expect.poll(async () => (await inboxOf(alice.api)).filter((n) => n.verb === "mentioned").length).toBe(1);
    await expect.poll(async () => (await inboxOf(bob.api)).filter((n) => n.verb === "mentioned").length).toBe(1);
    await expect.poll(() => lb.events.filter((e) => e.name === "notification:push" && e.payload.verb === "mentioned").length, { message: "org B is not quiet: Bob is pushed" }).toBe(1);
    await expect.poll(() => la.events.filter((e) => e.name === "notification:new").length).toBe(1);
    // control: A's window moved away from now, Alice's next mention is pushed (so the absence above is real)
    await json(await a.ownerApi.patch("notifications/workspace-defaults", { data: { quietHours: outsideWindow() } }), "A quiet moved");
    await json(await a.ownerApi.post(`tasks/${ta.id}/comments`, { data: { body: "@Alice again", mentionedUserIds: [alice.acct.id] } }), "mention Alice again");
    await expect.poll(() => la.events.filter((e) => e.name === "notification:push" && e.payload.verb === "mentioned").length, { message: "control: Alice is pushed once A is not quiet" }).toBe(1);
    const aNew = la.events.map((e, i) => ({ e, i })).filter((x) => x.e.name === "notification:new");
    const aPush = la.events.map((e, i) => ({ e, i })).filter((x) => x.e.name === "notification:push");
    expect(aNew).toHaveLength(2);
    expect(aPush).toHaveLength(1);
    expect(aPush[0]!.i, "A's only push comes after A's second in-app event: the first mention was held").toBeGreaterThan(aNew[1]!.i);
  } finally {
    la.close();
    lb.close();
  }
  blocked(NO_EMAIL + " Checked before this point: org B shows the quiet hours box unticked and org A's is ticked (UI and API), a mention for the B-only user gives an in-app row and a push, a mention for the A-only user gives an in-app row and no push until A's window is moved (control).");
});
