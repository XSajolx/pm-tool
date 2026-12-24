import { test, expect } from "../../src/fixtures.js";
import { apiCall, awaitLive, channelLink, channelOf, channelsOf, composer, json, mkChannel, MESSAGE_403_MEMBER, openChannel, refusal, say, sidebarChat, signedIn, workspace } from "./helpers.js";

test("TC-42-01 Unread badge appears live on row and sidebar and clears on open", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sajol', member 'Rafi'): the sidebar total is every unread across the person's channels, so parallel tests posting to the baseline Rafi would move it. Rafi has an older #general first, because /chat opens the first channel by itself and an open channel shows no pill. 'Rafi on /my-work' is the URL the app serves. The case says the read mark answers 200; the POST answers 201 (NestJS default, no @HttpCode) with the same {channelId, lastReadAt}.");
  test.slow();
  const tag = uid();
  const ws = await workspace(baseline.orgA.id, "Unread Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  await mkChannel(ws.ownerApi, `general-${tag}`, { memberIds: [rafi.acct.id] });
  const design = await mkChannel(ws.ownerApi, `design-${tag}`, { memberIds: [rafi.acct.id] });
  const probe = await mkChannel(ws.ownerApi, `probe-${tag}`, { memberIds: [rafi.acct.id] });

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto("/my-work");
  await awaitLive(page, ws.ownerApi, rafi.api, probe.id);
  expect((await channelOf(rafi.api, design.id))?.unreadCount).toBe(0);

  // 1, 2: two posts; the sidebar badge moves without a reload
  await say(ws.ownerApi, design.id, "first post");
  await say(ws.ownerApi, design.id, "second post");
  await expect(sidebarChat(page)).toHaveText(/Chat\s*2/);
  await sidebarChat(page).click();
  const row = channelLink(page, `# design-${tag}`);
  await expect(row).toBeVisible();
  await expect(page.getByTitle("2 unread")).toBeVisible();
  await expect(row.getByText(`# design-${tag}`, { exact: true })).toHaveCSS("font-weight", "600"); // bold row

  // 3: open it: the read mark is sent, the pill and the sidebar total go
  const [read] = await Promise.all([page.waitForResponse(apiCall(`chat/channels/${design.id}/read`, "POST")), row.click()]);
  expect(read.status()).toBe(201);
  expect(await read.json()).toMatchObject({ channelId: design.id, lastReadAt: expect.any(String) });
  await expect(composer(page, `# design-${tag}`)).toBeVisible();
  await expect(page.getByTitle("2 unread")).toHaveCount(0);
  await expect(sidebarChat(page)).toHaveText("Chat");

  // 4: reload: still zero
  await page.reload();
  await expect(composer(page, `# design-${tag}`)).toBeVisible();
  await expect(sidebarChat(page)).toHaveText("Chat");
  expect((await channelOf(rafi.api, design.id))?.unreadCount).toBe(0);
  await ctx.close();
});

test("TC-42-02 \"New messages\" divider sits above the first unread and stays put", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sajol', member 'Rafi') with an older #general first. An earlier message M0 (before Rafi's read mark T0) is added so that 'directly above M1' is visible as: M0, the divider, M1.");
  test.slow();
  const tag = uid();
  const ws = await workspace(baseline.orgA.id, "Divider Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  await mkChannel(ws.ownerApi, `general-${tag}`, { memberIds: [rafi.acct.id] });
  const design = await mkChannel(ws.ownerApi, `design-${tag}`, { memberIds: [rafi.acct.id] });
  await mkChannel(ws.ownerApi, `random-${tag}`, { memberIds: [rafi.acct.id] });
  await say(ws.ownerApi, design.id, "M0 old");
  await json(await rafi.api.post(`chat/channels/${design.id}/read`), "Rafi reads at T0");
  for (const m of ["M1", "M2", "M3"]) await say(ws.ownerApi, design.id, m);

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await openChannel(page, `# design-${tag}`);
  const divider = page.getByText("New messages", { exact: true });
  // S1: the old code read each y with its own boundingBox() call while the list was still scrolling to the bottom under load, so M-rows and the divider were
  // measured at different scroll offsets (divider 191.5 vs M1 154.75). Read all rows in ONE evaluate (one layout), and only once two consecutive reads agree.
  const ys = async (...texts: string[]) => {
    const read = () => page.evaluate((ts) => ts.map((t) => { const el = [...document.querySelectorAll("body *")].filter((e) => (e.textContent ?? "").trim() === t).pop(); return el ? el.getBoundingClientRect().y : NaN; }), ["New messages", ...texts]);
    let prev = await read();
    for (let i = 0; i < 40; i++) {
      await page.waitForTimeout(100);
      const cur = await read();
      if (cur.every((v, k) => v === prev[k]) && cur.every((v) => !Number.isNaN(v))) return { divider: cur[0]!, at: Object.fromEntries(texts.map((t, k) => [t, cur[k + 1]!])) as Record<string, number> };
      prev = cur;
    }
    throw new Error(`layout of ${texts.join(", ")} never settled: ${JSON.stringify(prev)}`);
  };
  await expect(page.getByText("M3", { exact: true })).toBeVisible();
  await expect(divider).toHaveCount(1);
  const l1 = await ys("M0 old", "M1", "M2");
  expect(l1.at["M0 old"]).toBeLessThan(l1.divider);
  expect(l1.divider).toBeLessThan(l1.at["M1"]!);
  expect(l1.at["M1"]).toBeLessThan(l1.at["M2"]!);

  // 3: M4 arrives while the channel is open: appended at the bottom, divider unmoved
  await say(ws.ownerApi, design.id, "M4");
  await expect(page.getByText("M4", { exact: true })).toBeVisible();
  await expect(divider).toHaveCount(1);
  const l2 = await ys("M1", "M3", "M4");
  expect(l2.divider).toBeLessThan(l2.at["M1"]!);
  expect(l2.at["M4"]).toBeGreaterThan(l2.at["M3"]!);

  // 4: away to #random and back: everything was read, so no divider
  await channelLink(page, `# random-${tag}`).click();
  await expect(composer(page, `# random-${tag}`)).toBeVisible();
  await channelLink(page, `# design-${tag}`).click();
  await expect(composer(page, `# design-${tag}`)).toBeVisible();
  await expect(page.getByText("M4", { exact: true })).toBeVisible();
  await expect(divider).toHaveCount(0);
  expect((await channelOf(rafi.api, design.id))?.unreadCount).toBe(0);
  await ctx.close();
});

test("TC-42-07 Non-member cannot mark read", async ({ api, uid }) => {
  const tag = uid();
  const sajol = await api("sajol");
  const nadia = await api("nadia");
  const finance = await mkChannel(sajol, `finance-${tag}`);
  const before = (await channelOf(sajol, finance.id))!;

  const res = await nadia.post(`chat/channels/${finance.id}/read`);
  expect(res.status()).toBe(403);
  expect(await refusal(res)).toBe(MESSAGE_403_MEMBER);
  expect((await channelsOf(nadia)).map((c) => c.id)).not.toContain(finance.id);

  // Read-back as an Org A member: the channel's read marks and members are unchanged.
  const after = (await channelOf(sajol, finance.id))!;
  expect(after.lastReadAt).toBe(before.lastReadAt);
  expect(after.members.map((m) => m.name)).toEqual(["Sajol"]);
  // Control: a member can mark it read.
  const ok = await sajol.post(`chat/channels/${finance.id}/read`);
  expect(ok.status()).toBe(201);
  expect(await ok.json()).toMatchObject({ channelId: finance.id });
  expect((await channelOf(sajol, finance.id))?.lastReadAt).not.toBeNull();
});

test("TC-42-08 Read marks are scoped to the tenant", async ({ api, uid, caseDrift }) => {
  caseDrift("Org B channel #general-b → a fresh `general-b-<uid>` made by baseline Omar (the Org B persona; the seed has no pre-made #general-b).");
  const tag = uid();
  const rafi = await api("rafi");
  const omar = await api("omar");
  const gb = await mkChannel(omar, `general-b-${tag}`);
  await say(omar, gb.id, "hello org b");
  const before = (await channelOf(omar, gb.id))!;
  expect(before.lastReadAt).toBeNull();

  const res = await rafi.post(`chat/channels/${gb.id}/read`);
  expect(res.status()).toBe(403);
  expect(await refusal(res)).toBe(MESSAGE_403_MEMBER);

  // Org B rows untouched; Rafi has no row for it.
  const after = (await channelOf(omar, gb.id))!;
  expect(after.lastReadAt).toBeNull();
  expect(after.members.map((m) => m.name)).toEqual(["Omar"]);
  expect((await channelsOf(rafi)).map((c) => c.id)).not.toContain(gb.id);
  // Control: the channel's own member can mark it read.
  expect((await omar.post(`chat/channels/${gb.id}/read`)).status()).toBe(201);
  expect((await channelOf(omar, gb.id))?.lastReadAt).not.toBeNull();
});
