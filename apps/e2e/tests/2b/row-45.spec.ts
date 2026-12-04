import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_MEMBER, apiCall, awaitLive, channelLink, channelList, channelOf, channelsOf, composer, inboxOf, mkChannel, openChannel, refusal, rowsFor, say, sidebarChat, signedIn, workspace } from "./helpers.js";

const bell = (page: import("@playwright/test").Page) => page.getByTitle(/^Notifications: /);

test("TC-45-01 Default is Mentions only: no row for plain posts", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sajol', member 'Rafi') with an older #general first, so that /chat opens #general and #design shows its unread pill as a row. 'Inbox' is the Home page (/inbox).");
  test.slow();
  const tag = uid();
  const name = `design-${tag}`;
  const ws = await workspace(baseline.orgA.id, "Notify Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const general = await mkChannel(ws.ownerApi, `general-${tag}`, { memberIds: [rafi.acct.id] });
  const design = await mkChannel(ws.ownerApi, name, { memberIds: [rafi.acct.id] });

  // 1: the bell reads "@ Mentions"
  const { page, ctx } = await signedIn(browser, rafi.acct);
  await openChannel(page, `# ${name}`);
  await expect(bell(page)).toHaveAttribute("title", "Notifications: Mentions only");
  await expect(bell(page)).toHaveText("@ Mentions");
  expect((await channelOf(rafi.api, design.id))?.notify).toBe("mentions");

  // 2: Sajol posts a plain message, then a mention (Rafi is looking at #general)
  await channelLink(page, `# general-${tag}`).click();
  await expect(composer(page, `# general-${tag}`)).toBeVisible();
  const plain = await say(ws.ownerApi, design.id, "plain post");
  const ping = await say(ws.ownerApi, design.id, "@Rafi ping");

  // 3: the inbox has the mention only
  expect(await rowsFor(rafi.api, plain.id)).toHaveLength(0);
  const mine = (await inboxOf(rafi.api)).filter((n) => n.data?.channelId === design.id);
  expect(mine.map((n) => [n.entityId, n.title])).toEqual([[ping.id, `Sajol mentioned you in #${name}`]]);
  await page.getByRole("link", { name: /^Home/ }).click();
  const rows = page.getByRole("listitem").filter({ hasText: `#${name}` });
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(`Sajol mentioned you in #${name}`);
  await expect(page.getByText("posted in")).toHaveCount(0);
  // ...and the #design row shows unread 2
  await sidebarChat(page).click();
  await expect(channelLink(page, `# ${name}`)).toBeVisible();
  await expect(page.getByTitle("2 unread")).toBeVisible();
  expect((await channelOf(rafi.api, design.id))?.unreadCount).toBe(2);
  void general;
  await ctx.close();
});

test("TC-45-02 All messages: every post lands in the inbox", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sajol', member 'Rafi'); the PATCH answers {channelId, notify:\"all\"} (the case's {notify:\"all\"} plus the channel id). 'Inbox' is the Home page (/inbox).");
  test.slow();
  const tag = uid();
  const name = `design-${tag}`;
  const ws = await workspace(baseline.orgA.id, "Notify All Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const design = await mkChannel(ws.ownerApi, name, { memberIds: [rafi.acct.id] });
  const probe = await mkChannel(ws.ownerApi, `probe-${tag}`, { memberIds: [rafi.acct.id] });

  // 1: bell > All messages
  const { page, ctx } = await signedIn(browser, rafi.acct);
  await openChannel(page, `# ${name}`);
  await bell(page).click();
  const [res] = await Promise.all([page.waitForResponse(apiCall(`chat/channels/${design.id}/notify`, "PATCH")), page.getByRole("button", { name: /All messages/ }).click()]);
  expect(res.status()).toBe(200);
  expect(await res.json()).toMatchObject({ notify: "all" });
  await expect(bell(page)).toHaveText("🔔 All");

  // 2, 3: Rafi has the inbox open; Sajol posts; the row arrives without a reload
  await page.getByRole("link", { name: /^Home/ }).click();
  await expect(page.getByText("You are all caught up.")).toBeVisible();
  await awaitLive(page, ws.ownerApi, rafi.api, probe.id);
  const post = await say(ws.ownerApi, design.id, "brief attached");
  const row = page.getByRole("listitem").filter({ hasText: `Sajol posted in #${name}` });
  await expect(row).toBeVisible();
  await expect(row).toContainText(`in #${name}: brief attached`);
  const rows = await rowsFor(rafi.api, post.id);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ title: `Sajol posted in #${name}`, body: `in #${name}: brief attached`, category: "other", verb: "posted" });
  await ctx.close();
});

test("TC-45-03 Muted: no rows even for direct mentions, no badge", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sajol', member 'Rafi') with an older #general first. 'Inbox' is the Home page (/inbox). The 'grey label' is the row's muted text colour class (the colour is the only exposure of that state).");
  test.slow();
  const tag = uid();
  const ws = await workspace(baseline.orgA.id, "Notify Muted Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  await mkChannel(ws.ownerApi, `general-${tag}`, { memberIds: [rafi.acct.id] });
  const design = await mkChannel(ws.ownerApi, `design-${tag}`, { memberIds: [rafi.acct.id] });
  const rnd = await mkChannel(ws.ownerApi, `random-${tag}`, { memberIds: [rafi.acct.id] });
  const probe = await mkChannel(ws.ownerApi, `probe-${tag}`, { memberIds: [rafi.acct.id] });

  // 1: bell > Muted in #random, then on to #design
  const { page, ctx } = await signedIn(browser, rafi.acct);
  await openChannel(page, `# random-${tag}`);
  await bell(page).click();
  const [res] = await Promise.all([page.waitForResponse(apiCall(`chat/channels/${rnd.id}/notify`, "PATCH")), page.getByRole("button", { name: /^🔕 Muted/ }).click()]);
  expect(await res.json()).toMatchObject({ notify: "muted" });
  await expect(bell(page)).toHaveText(/Muted/);
  await channelLink(page, `# design-${tag}`).click();
  await expect(composer(page, `# design-${tag}`)).toBeVisible();
  await awaitLive(page, ws.ownerApi, rafi.api, probe.id);

  // 2: Sajol posts both messages in #random
  const urgent = await say(ws.ownerApi, rnd.id, "@Rafi urgent");
  const hands = await say(ws.ownerApi, rnd.id, "@channel all hands");

  // 3: no rows, no pill, no sidebar badge; the count is kept (hidden, not reset)
  expect(await rowsFor(rafi.api, urgent.id)).toHaveLength(0);
  expect(await rowsFor(rafi.api, hands.id)).toHaveLength(0);
  expect((await inboxOf(rafi.api)).filter((n) => n.data?.channelId === rnd.id)).toHaveLength(0);
  await expect.poll(async () => (await channelOf(rafi.api, rnd.id))?.unreadCount).toBe(2);
  expect((await channelOf(rafi.api, rnd.id))?.notify).toBe("muted");
  const row = channelList(page).getByRole("link", { name: new RegExp(`random-${tag}`) });
  await expect(row).toBeVisible();
  await expect(row.getByTitle("Muted")).toHaveText("🔕");
  await expect(row.getByText(`# random-${tag}`, { exact: true })).toHaveClass(/text-slate-400/);
  await expect(row.getByTitle("2 unread")).toHaveCount(0);
  await expect(page.getByTitle("2 unread")).toHaveCount(0);
  await expect(sidebarChat(page)).toHaveText("Chat");
  await page.getByRole("link", { name: /^Home/ }).click();
  await expect(page.getByText("You are all caught up.")).toBeVisible();

  // Control: the same Rafi, same setup, is told about a mention in a channel that is not muted.
  const heard = await say(ws.ownerApi, design.id, "@Rafi are you there?");
  expect(await rowsFor(rafi.api, heard.id)).toHaveLength(1);
  await expect(page.getByRole("listitem").filter({ hasText: `Sajol mentioned you in #design-${tag}` })).toBeVisible();
  await ctx.close();
});

test("TC-45-06 Non-member and cross-org channel", async ({ api, uid, caseDrift }) => {
  caseDrift("Org B channel #general-b → a fresh `general-b-<uid>` made by baseline Omar (the Org B persona; the seed has no pre-made #general-b); #finance is a fresh `finance-<uid>`.");
  const tag = uid();
  const sajol = await api("sajol");
  const nadia = await api("nadia");
  const omar = await api("omar");
  const finance = await mkChannel(sajol, `finance-${tag}`);
  const gb = await mkChannel(omar, `general-b-${tag}`);

  const r1 = await nadia.patch(`chat/channels/${finance.id}/notify`, { data: { notify: "muted" } });
  expect(r1.status()).toBe(403);
  expect(await refusal(r1)).toBe(MESSAGE_403_MEMBER);
  const r2 = await nadia.patch(`chat/channels/${gb.id}/notify`, { data: { notify: "all" } });
  expect(r2.status()).toBe(403);
  expect(await refusal(r2)).toBe(MESSAGE_403_MEMBER);

  // No rows written: members' settings are unchanged, and Nadia has no row for either channel.
  expect((await channelOf(sajol, finance.id))?.notify).toBe("mentions");
  expect((await channelOf(omar, gb.id))?.notify).toBe("mentions");
  const mine = (await channelsOf(nadia)).map((c) => c.id);
  expect(mine).not.toContain(finance.id);
  expect(mine).not.toContain(gb.id);
  // Control: a member can change it.
  const ok = await sajol.patch(`chat/channels/${finance.id}/notify`, { data: { notify: "all" } });
  expect(ok.status()).toBe(200);
  expect(await ok.json()).toMatchObject({ notify: "all" });
  expect((await channelOf(sajol, finance.id))?.notify).toBe("all");
});
