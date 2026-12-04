import type { Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_MEMBER, MESSAGE_403_ROLE, apiCall, awaitLiveRow, channelOf, json, makeProject, messagesOf, mkChannel, openChannel, refusal, say, type Msg } from "./helpers.js";

type Reactions = { messageId: string; reactions: { emoji: string; count: number; reacted: boolean; users: { id: string; name: string }[] }[] };
const react = async (page: Page, text: string, emoji = "👍") => {
  await page.getByText(text, { exact: true }).first().hover();
  await page.getByTitle(`React ${emoji}`).click();
};
const chip = (page: Page, label: string) => page.getByRole("button", { name: label, exact: true });

test("TC-44-01 Add and remove a quick reaction", async ({ as, api, baseline, uid, caseDrift }) => {
  caseDrift("the case says POST …/reactions returns the array of groups; the chat endpoint returns {messageId, parentMessageId, reactions: [groups]} (the wrapper carries the ids the socket broadcast needs) with status 201 (NestJS default, no @HttpCode). Every group field is as the case says; the assertions read `.reactions`. The channel is a fresh `design-<uid>`.");
  const tag = uid();
  const name = `design-${tag}`;
  const sajol = await api("sajol");
  const rafiApi = await api("rafi");
  const ch = await mkChannel(sajol, name, { memberIds: [baseline.people.rafi.id] });
  const m1 = await say(sajol, ch.id, `M1 ${tag}`);

  const page = await as("rafi");
  await openChannel(page, `# ${name}`);
  const [res] = await Promise.all([page.waitForResponse(apiCall(`chat/channels/${ch.id}/messages/${m1.id}/reactions`, "POST")), react(page, m1.body)]);
  expect(res.status()).toBe(201);
  const body = (await res.json()) as Reactions;
  expect(body.messageId).toBe(m1.id);
  expect(body.reactions).toEqual([{ emoji: "👍", count: 1, reacted: true, users: [expect.objectContaining({ id: baseline.people.rafi.id, name: "Rafi" })] }]);

  // 2: the chip, in the "reacted by me" colour (the colour is the only exposure of that state), with the names as its tooltip
  const c = chip(page, "👍 1");
  await expect(c).toBeVisible();
  await expect(c).toHaveClass(/border-indigo-300/);
  await c.hover();
  await expect(c).toHaveAttribute("title", "Rafi");

  // 3: clicking it again takes the reaction back
  const [off] = await Promise.all([page.waitForResponse(apiCall(`chat/channels/${ch.id}/messages/${m1.id}/reactions`, "POST")), c.click()]);
  expect(((await off.json()) as Reactions).reactions).toEqual([]);
  await expect(chip(page, "👍 1")).toHaveCount(0);
  await expect(page.getByTitle("Add reaction")).toHaveCount(0);

  // 4: after a reload the state matches
  await page.reload();
  await expect(page.getByText(m1.body, { exact: true })).toBeVisible();
  await expect(chip(page, "👍 1")).toHaveCount(0);
  expect((await messagesOf(rafiApi, ch.id))[0]!.reactions).toEqual([]);
});

test("TC-44-03 Aggregation and live update for other viewers", async ({ as, api, baseline, uid }) => {
  test.slow();
  const tag = uid();
  const name = `design-${tag}`;
  const sajolApi = await api("sajol");
  const ch = await mkChannel(sajolApi, name, { memberIds: [baseline.people.rafi.id] });
  const m1 = await say(sajolApi, ch.id, `M1 ${tag}`);

  const probe = await mkChannel(sajolApi, `probe-${tag}`, { memberIds: [baseline.people.rafi.id] });
  const rafiApi = await api("rafi");
  const rafi = await as("rafi");
  const sajol = await as("sajol");
  await openChannel(rafi, `# ${name}`);
  await openChannel(sajol, `# ${name}`);
  // both sockets are authenticated before anything is sent live
  await awaitLiveRow(rafi, sajolApi, rafiApi, { id: probe.id, name: `probe-${tag}` });
  await awaitLiveRow(sajol, rafiApi, sajolApi, { id: probe.id, name: `probe-${tag}` });
  await expect(sajol.getByText(m1.body, { exact: true })).toBeVisible();

  // 1, 2: Rafi reacts; Sajol sees a grey "👍 1" appear without reloading
  await react(rafi, m1.body);
  await expect(chip(sajol, "👍 1")).toBeVisible();
  await expect(chip(sajol, "👍 1")).not.toHaveClass(/indigo/);
  await expect(chip(rafi, "👍 1")).toHaveClass(/border-indigo-300/);

  // Sajol clicks the chip: both now see 👍 2, indigo for each, with both names in the tooltip
  await chip(sajol, "👍 1").click();
  for (const page of [sajol, rafi]) {
    await expect(chip(page, "👍 2")).toBeVisible();
    await expect(chip(page, "👍 2")).toHaveClass(/border-indigo-300/);
    await expect(chip(page, "👍 2")).toHaveAttribute("title", /Rafi/);
    await expect(chip(page, "👍 2")).toHaveAttribute("title", /Sajol/);
  }
  const groups = (await messagesOf(sajolApi, ch.id))[0]!.reactions;
  expect(groups).toHaveLength(1);
  expect(groups[0]).toMatchObject({ emoji: "👍", count: 2 });
  expect(groups[0]!.users.map((u) => u.name).sort()).toEqual(["Rafi", "Sajol"]);
});

test("TC-44-04 Guest role cannot react; non-member cannot react", async ({ as, api, baseline, uid }) => {
  const tag = uid();
  const channelName = `riverside-${tag}`;
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const project = await makeProject(sajol, `Riverside ${tag}`, { leadId: baseline.people.sajol.id });
  await json(await sajol.post(`projects/${project.id}/members`, { data: { userIds: [baseline.people.nadia.id] } }), "add Nadia");
  const riverside = (await json<{ stats: { channelId: string } }>(await sajol.get(`projects/${project.id}`), "project")).stats.channelId;
  const post = await say(sajol, riverside, `status ${tag}`);
  const leads = await mkChannel(sajol, `leads-2026-${tag}`, { isPrivate: true });
  const l1 = await say(sajol, leads.id, "L1 private");

  // 1: Nadia clicks 👍 in the UI
  const page = await as("nadia");
  await page.goto("/chat");
  await page.getByTestId("chat-channel-list").getByRole("link", { name: channelName }).click();
  await expect(page.getByText(post.body, { exact: true })).toBeVisible();
  const [res] = await Promise.all([page.waitForResponse(apiCall(`chat/channels/${riverside}/messages/${post.id}/reactions`, "POST")), react(page, post.body)]);
  expect(res.status()).toBe(403);
  expect(((await res.json()) as { message: string }).message).toBe(MESSAGE_403_ROLE);
  await expect(page.getByRole("button", { name: /^👍/ }).filter({ hasText: /\d/ })).toHaveCount(0);

  // 2: Rafi, not in #leads-2026
  const refused = await rafi.post(`chat/channels/${leads.id}/messages/${l1.id}/reactions`, { data: { emoji: "👍" } });
  expect(refused.status()).toBe(403);
  expect(await refusal(refused)).toBe(MESSAGE_403_MEMBER);

  // Read-back as an Org A member: neither message gained a reaction. Control: a member's reaction on the same message works.
  expect((await messagesOf(sajol, riverside)).find((m) => m.id === post.id)!.reactions).toEqual([]);
  expect((await messagesOf(sajol, leads.id)).find((m) => m.id === l1.id)!.reactions).toEqual([]);
  const ok = await sajol.post(`chat/channels/${riverside}/messages/${post.id}/reactions`, { data: { emoji: "👍" } });
  expect(ok.status()).toBe(201);
  expect(((await ok.json()) as Reactions).reactions[0]).toMatchObject({ emoji: "👍", count: 1 });
});

test("TC-44-05 Reactions on messages of another organisation", async ({ api, uid, caseDrift }) => {
  caseDrift("Org B message G1 in #general-b → a message by baseline Omar (the Org B persona) in a fresh `general-b-<uid>` because the seed has no pre-made #general-b; Omar also reacts to G1 first so the empty answer for Rafi is not vacuous.");
  const tag = uid();
  const rafi = await api("rafi");
  const omar = await api("omar");
  const gb = await mkChannel(omar, `general-b-${tag}`);
  const g1 = await say(omar, gb.id, `G1 ${tag}`);
  const design = await mkChannel(rafi, `design-${tag}`);
  // Control: G1 does carry a real reaction (Omar's own), so an empty answer for Rafi means the org filter held.
  const own = await omar.post(`chat/channels/${gb.id}/messages/${g1.id}/reactions`, { data: { emoji: "👍" } });
  expect(own.status()).toBe(201);
  expect((await json<unknown[]>(await omar.get(`reactions/message/${g1.id}`), "Omar's view")).length).toBe(1);

  const r1 = await rafi.post(`chat/channels/${gb.id}/messages/${g1.id}/reactions`, { data: { emoji: "👍" } });
  expect(r1.status()).toBe(403);
  const r2 = await rafi.post(`chat/channels/${design.id}/messages/${g1.id}/reactions`, { data: { emoji: "👍" } });
  expect(r2.status()).toBe(404);
  expect(await refusal(r2)).toBe("Message not found");
  const r3 = await rafi.get(`reactions/message/${g1.id}`);
  expect(r3.status()).toBe(200);
  expect(await r3.json()).toEqual([]);

  // Read-back as Org B: still exactly Omar's one reaction.
  const after = (await messagesOf(omar, gb.id)).find((m: Msg) => m.id === g1.id)!;
  expect(after.reactions).toHaveLength(1);
  expect(after.reactions[0]).toMatchObject({ emoji: "👍", count: 1 });
  expect(after.reactions[0]!.users.map((u) => u.name)).toEqual(["Omar"]);
  expect((await channelOf(rafi, design.id))?.members.map((m) => m.name)).toEqual(["Rafi"]);
});
