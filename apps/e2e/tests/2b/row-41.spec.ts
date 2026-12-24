import { test, expect } from "../../src/fixtures.js";
import { uiSignIn } from "../1a/auth-helpers.js";
import { WEB_URL } from "../../src/stack-env.js";
import { apiCall, awaitLive, requestPath, sidebarChat, channelOf, composer, inboxOf, json, mkChannel, openChannel, rowsFor, say, sendButton, signedIn, workspace, type Msg } from "./helpers.js";

test("TC-41-01 Picker suggests channel members and inserts the mention", async ({ as, api, baseline, uid, caseDrift }) => {
  caseDrift("the baseline display names are first names only: 'Sajol Ahmed' is 'Sajol' and 'Sakif …' is 'Sakif', so the popover rows read '@Sajol' / '@Sakif', the inserted text is '@Sajol ' and the inbox body is 'in #design…: @Sajol please review'. The channel is a fresh `design-<uid>`. Following the steps literally stores a double space ('@Sajol  please review': the picker inserts '@Sajol ' and the step types ' please review'), so the body is matched with \\s+.");
  const tag = uid();
  const name = `design-${tag}`;
  const rafiApi = await api("rafi");
  const ch = await mkChannel(rafiApi, name, { memberIds: [baseline.people.sajol.id, baseline.people.sakif.id, baseline.people.nadia.id] });
  expect((await channelOf(rafiApi, ch.id))?.members.map((m) => m.name).sort()).toEqual(["Nadia", "Rafi", "Sajol", "Sakif"]); // Mina is not in it

  const page = await as("rafi");
  await openChannel(page, `# ${name}`);
  await composer(page, `# ${name}`).fill("@s");
  const suggestions = page.getByRole("button", { name: /^S @(Sajol|Sakif)$/ });
  await expect(suggestions).toHaveCount(2);
  await expect(page.getByRole("button", { name: /@(Rafi|Mina|Nadia)\b/ })).toHaveCount(0);
  const names = (await suggestions.allInnerTexts()).map((t) => t.replace(/^S\s*@/, "").trim());
  expect(names.sort()).toEqual(["Sajol", "Sakif"]);
  const ordered = (await suggestions.allInnerTexts()).map((t) => t.replace(/^S\s*@/, "").trim());
  const picked = ordered[1]!; // ArrowDown once moves from the first to the second row
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(composer(page, `# ${name}`)).toHaveValue(`@${picked} `);
  await composer(page, `# ${name}`).pressSequentially(" please review");
  const pickedKey = picked.toLowerCase() as "sajol" | "sakif";
  const [req] = await Promise.all([page.waitForRequest(requestPath(`chat/channels/${ch.id}/messages`, "POST")), sendButton(page).click()]);
  expect(req.postDataJSON()).toMatchObject({ mentionedUserIds: [baseline.people[pickedKey].id] });

  // 4: the picked person's inbox
  const inbox = await as(pickedKey);
  await inbox.goto("/inbox");
  const row = inbox.getByRole("listitem").filter({ hasText: `Rafi mentioned you in #${name}` });
  await expect(row).toBeVisible();
  await expect(row).toContainText(new RegExp(`in #${name}: @${picked}\\s+please review`));
  await row.click();
  await expect(inbox).toHaveURL(new RegExp(`/chat/${ch.id}$`));
  const rows = (await inboxOf(await api(pickedKey))).filter((n) => n.data?.channelId === ch.id);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.body).toMatch(new RegExp(`^in #${name}: @${picked}\\s+please review$`));
});

test("TC-41-03 @channel reaches every member; direct mention wins", async ({ api, baseline, uid }) => {
  const tag = uid();
  const name = `design-${tag}`;
  const sajol = await api("sajol");
  const ch = await mkChannel(sajol, name, { memberIds: [baseline.people.rafi.id, baseline.people.nadia.id] });
  const msg = await say(sajol, ch.id, "@channel standup in 5, @Rafi you drive");

  const rafiRows = await rowsFor(await api("rafi"), msg.id);
  expect(rafiRows).toHaveLength(1);
  expect(rafiRows[0]).toMatchObject({ title: `Sajol mentioned you in #${name}`, data: { how: "you" } });
  const nadiaRows = await rowsFor(await api("nadia"), msg.id);
  expect(nadiaRows).toHaveLength(1);
  expect(nadiaRows[0]!.title).toBe(`Sajol mentioned @channel in #${name}`);
  expect(nadiaRows[0]!.body!.startsWith(`@channel in #${name}: `)).toBe(true);
  expect(nadiaRows[0]!.data?.how).toBe("channel");
  expect(await rowsFor(sajol, msg.id)).toHaveLength(0);
});

test("TC-41-04 @here reaches only members with an open socket", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sajol', member 'Rafi', guest 'Nadia'): the @here audience is every user with a socket open anywhere on the server, so the baseline Rafi/Nadia could be online in a parallel test. Step 3's VITE_REALTIME=off is a build-time web flag the shared stack cannot flip per test; it is emulated by aborting every /socket.io request and closing every socket.io websocket of the clients, which is what the flag does (no socket is ever opened).");
  test.slow();
  const tag = uid();
  const ws = await workspace(baseline.orgA.id, "Here Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const channel = await mkChannel(ws.ownerApi, `design-${tag}`, { memberIds: [rafi.acct.id, nadia.acct.id] });
  const probe = await mkChannel(ws.ownerApi, `probe-${tag}`, { memberIds: [rafi.acct.id, nadia.acct.id] });

  // 1, 2: Rafi has a tab open (his socket is connected); Nadia is signed out
  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.getByRole("link", { name: /^Home/ }).click(); // in-app navigation: a reload would drop the socket the app opened at sign-in (see the T13 note below)
  await awaitLive(page, ws.ownerApi, rafi.api, probe.id);
  const here = await say(ws.ownerApi, channel.id, "@here quick sync?");
  await expect(page.getByRole("listitem").filter({ hasText: `Sajol mentioned @here in #design-${tag}` })).toBeVisible(); // live, no reload
  const rafiRows = await rowsFor(rafi.api, here.id);
  expect(rafiRows).toHaveLength(1);
  expect(rafiRows[0]).toMatchObject({ title: `Sajol mentioned @here in #design-${tag}`, data: { how: "here" } });
  expect(await rowsFor(nadia.api, here.id)).toHaveLength(0);
  // ...and still none after she signs in and opens her inbox
  const n = await signedIn(browser, nadia.acct);
  await n.page.getByRole("link", { name: /^Home/ }).click();
  await expect(n.page.getByText("You are all caught up.")).toBeVisible();
  await expect(n.page.getByText("mentioned @here")).toHaveCount(0);
  // Let her socket finish authenticating before the tab is closed. T13 (product, task 8c): if a tab closes while the gateway is still verifying its token, handleConnection
  // adds the identity after handleDisconnect has already run (chat.gateway.ts:45-80), so the person stays in the online set for good (seen: @here reached an offline Nadia for 20 s+).
  // The case does not close a tab that early, so this test does not either.
  // (Her sidebar total already counts the unread @here post, so the proof is that a probe message raises it, which only a live authenticated socket can do.)
  const chatTotal = async () => Number((await sidebarChat(n.page).innerText()).replace(/\D/g, "") || 0);
  await expect(async () => {
    const before = await chatTotal();
    await say(ws.ownerApi, probe.id, "live probe");
    await expect.poll(chatTotal, { timeout: 2_000 }).toBeGreaterThan(before);
  }).toPass({ timeout: 30_000 });
  expect(await rowsFor(nadia.api, here.id)).toHaveLength(0);
  await n.ctx.close();
  await ctx.close();

  // 3: no socket for anyone in the channel.
  // Ruling (task 8c): the race was test-side. The case's precondition is that nobody in the channel has a socket, but the two contexts closed just above are still in the
  // server's online set (chat.controller.ts onlineUserIds) until it processes their disconnect, so an @here sent at once could still reach them. The case states no time within
  // which a closed socket must be dropped, so this is not a product defect. No API or UI exposes presence (it is in memory only), so the precondition is awaited through the
  // product's own audience rule: an @here in a throwaway probe channel, repeated until it reaches neither Rafi nor Nadia. A socket the server never drops fails this wait.
  const offlineProbe = await mkChannel(ws.ownerApi, `offline-probe-${tag}`, { memberIds: [rafi.acct.id, nadia.acct.id] });
  await expect
    .poll(
      async () => {
        const m = await say(ws.ownerApi, offlineProbe.id, "@here anyone?");
        return (await rowsFor(rafi.api, m.id)).length + (await rowsFor(nadia.api, m.id)).length;
      },
      { message: "the server no longer counts Rafi or Nadia as online", timeout: 20_000 },
    )
    .toBe(0);
  const channel2 = await mkChannel(ws.ownerApi, `design2-${tag}`, { memberIds: [rafi.acct.id, nadia.acct.id] });
  const offCtx = await browser.newContext({ baseURL: WEB_URL });
  await offCtx.route("**/socket.io/**", (r) => r.abort());
  await offCtx.routeWebSocket(/socket\.io/, (ws) => void ws.close()); // the websocket transport is not covered by route()
  const off = await offCtx.newPage();
  await uiSignIn(off, rafi.acct.email, rafi.acct.password);
  await off.goto("/inbox");
  await expect(off.getByText("You are all caught up.").or(off.getByRole("listitem").first())).toBeVisible();
  const quiet = await say(ws.ownerApi, channel2.id, "@here quick sync?");
  expect(await rowsFor(rafi.api, quiet.id)).toHaveLength(0);
  expect(await rowsFor(nadia.api, quiet.id)).toHaveLength(0);
  // control: the same setup does deliver a direct mention, so "no rows" is not a broken path
  const direct = await say(ws.ownerApi, channel2.id, "@Rafi are you there?");
  expect(await rowsFor(rafi.api, direct.id)).toHaveLength(1);
  await offCtx.close();
});

test("TC-41-06 Non-members are never suggested or notified", async ({ as, api, baseline, uid }) => {
  const tag = uid();
  const name = `design-${tag}`;
  const rafiApi = await api("rafi");
  const minaApi = await api("mina");
  const sajolApi = await api("sajol");
  const ch = await mkChannel(rafiApi, name, { memberIds: [baseline.people.sajol.id] });
  const page = await as("rafi");
  await openChannel(page, `# ${name}`);

  // 1: the popover. Control: "@sa" does suggest a member; "@mi" suggests nobody.
  const box = composer(page, `# ${name}`);
  await box.fill("@sa");
  await expect(page.getByRole("button", { name: /@Sajol/ })).toBeVisible();
  await box.fill("@mi");
  await expect(page.getByRole("button", { name: /@Mina/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^\S* @/ })).toHaveCount(0);

  // 2: send "@Mina please approve"
  await box.fill("@Mina please approve");
  const [res] = await Promise.all([page.waitForResponse(apiCall(`chat/channels/${ch.id}/messages`, "POST")), sendButton(page).click()]);
  expect(res.status()).toBe(201);
  const sent = (await res.json()) as Msg;
  await expect(page.getByText("@Mina please approve", { exact: true })).toBeVisible();
  // Control for "no highlight": a member's mention in the same channel IS highlighted (its own element).
  const ctl = await say(rafiApi, ch.id, "ping @Sajol");
  await expect(page.getByText("@Sajol", { exact: true })).toBeVisible();
  await expect(page.getByText("@Mina", { exact: true })).toHaveCount(0);

  // 3: forced id
  const forced = await say(rafiApi, ch.id, "hi", { mentionedUserIds: [baseline.people.mina.id] });
  // 4: Mina has no rows for either; Sajol (member) has one for the control message
  expect(await rowsFor(minaApi, sent.id)).toHaveLength(0);
  expect(await rowsFor(minaApi, forced.id)).toHaveLength(0);
  expect((await inboxOf(minaApi)).filter((n) => n.data?.channelId === ch.id)).toHaveLength(0);
  expect(await rowsFor(sajolApi, ctl.id)).toHaveLength(1);
});

test("TC-41-10 Cross-organisation mention ids are ignored", async ({ as, api, baseline, uid, caseDrift }) => {
  caseDrift("Tariq (Org B) is the Org B baseline persona Omar, so the body is '@Omar hi' and the forced id is Omar's.");
  const tag = uid();
  const name = `design-${tag}`;
  const rafi = await api("rafi");
  const omar = await api("omar");
  const sajol = await api("sajol");
  const ch = await mkChannel(rafi, name, { memberIds: [baseline.people.sajol.id] });

  const res = await rafi.post(`chat/channels/${ch.id}/messages`, { data: { body: "@Omar hi", mentionedUserIds: [baseline.people.omar.id] } });
  expect(res.status()).toBe(201);
  const msg = (await res.json()) as Msg;
  expect(msg.body).toBe("@Omar hi"); // stored as typed
  expect((await json<Msg[]>(await rafi.get(`chat/channels/${ch.id}/messages`), "messages")).map((m) => m.body)).toEqual(["@Omar hi"]);

  // 2: Omar (Org B) has no row for it, in his own org or any inbox tab he can read
  expect(await rowsFor(omar, msg.id)).toHaveLength(0);
  expect((await inboxOf(omar)).filter((n) => n.entityId === msg.id || n.data?.channelId === ch.id)).toHaveLength(0);

  // no highlight in the UI; control: a member's mention is highlighted
  const ctl = await say(rafi, ch.id, "ping @Sajol");
  const page = await as("rafi");
  await openChannel(page, `# ${name}`);
  await expect(page.getByText("@Omar hi", { exact: true })).toBeVisible();
  await expect(page.getByText("@Sajol", { exact: true })).toBeVisible();
  await expect(page.getByText("@Omar", { exact: true })).toHaveCount(0);
  expect(await rowsFor(sajol, ctl.id)).toHaveLength(1);
  expect(await rowsFor(omar, msg.id)).toHaveLength(0);
});
