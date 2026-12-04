import type { Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_MEMBER, apiCall, awaitLiveRow, channelOf, json, messagesOf, mkChannel, openChannel, refusal, say, type Msg } from "./helpers.js";

/** The thread side panel. */
const threadPane = (page: Page) => page.locator("aside").filter({ has: page.getByText("Thread", { exact: true }) });
const replyButton = (page: Page) => page.getByRole("button", { name: "💬 Reply", exact: true });
const repliesLine = (page: Page, text: RegExp) => page.getByRole("button", { name: text });

/** Hover a message in the open channel and open its thread. */
async function openThread(page: Page, body: string) {
  await page.getByText(body, { exact: true }).first().hover();
  await replyButton(page).click();
  await expect(threadPane(page)).toBeVisible();
}

test("TC-40-01 Open a thread and post the first reply", async ({ as, api, baseline, uid }) => {
  const tag = uid();
  const name = `design-${tag}`;
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const ch = await mkChannel(sajol, name, { memberIds: [baseline.people.rafi.id] });
  const root = await say(sajol, ch.id, "Can someone check the login bug?");

  const page = await as("rafi");
  await openChannel(page, `# ${name}`);
  await openThread(page, root.body);
  const pane = threadPane(page);
  await expect(pane.getByText(root.body)).toBeVisible();
  await expect(pane.getByText("0 replies", { exact: true })).toBeVisible();

  await pane.getByPlaceholder("Reply in thread…").fill("on it");
  const [res] = await Promise.all([page.waitForResponse(apiCall(`chat/channels/${ch.id}/messages`, "POST")), pane.getByRole("button", { name: "Reply", exact: true }).click()]);
  expect(res.status()).toBe(201);
  expect(await res.json()).toMatchObject({ body: "on it", parentMessageId: root.id });

  await expect(pane.getByText("1 reply", { exact: true })).toBeVisible();
  await expect(pane.getByText("on it", { exact: true })).toBeVisible();
  await expect(repliesLine(page, /^💬 1 reply · last \d{1,2}:\d{2}/)).toBeVisible();
  // the reply is not in the main list: its text exists once on the page (in the thread), and the channel's top-level messages do not include it
  await expect(page.getByText("on it", { exact: true })).toHaveCount(1);
  expect((await messagesOf(rafi, ch.id)).map((m) => m.body)).toEqual([root.body]);
  expect((await messagesOf(rafi, ch.id))[0]).toMatchObject({ replyCount: 1 });
});

test("TC-40-04 Live reply delivery to an open thread and the parent counter", async ({ as, api, baseline, uid }) => {
  const tag = uid();
  const name = `design-${tag}`;
  const sajolApi = await api("sajol");
  const ch = await mkChannel(sajolApi, name, { memberIds: [baseline.people.rafi.id] });
  const m1 = await say(sajolApi, ch.id, `M1 ${tag}`);
  const probe = await mkChannel(sajolApi, `probe-${tag}`, { memberIds: [baseline.people.rafi.id] });

  const rafi = await as("rafi");
  await openChannel(rafi, `# ${name}`);
  await awaitLiveRow(rafi, sajolApi, await api("rafi"), { id: probe.id, name: `probe-${tag}` }); // Rafi's socket is authenticated before anything is sent live
  await openThread(rafi, m1.body);
  await expect(threadPane(rafi).getByText("0 replies", { exact: true })).toBeVisible();

  // 1, 2: Sajol replies in the same thread; Rafi sees it without reloading
  const sajol = await as("sajol");
  await openChannel(sajol, `# ${name}`);
  await openThread(sajol, m1.body);
  await threadPane(sajol).getByPlaceholder("Reply in thread…").fill("fixed in staging");
  await Promise.all([sajol.waitForResponse(apiCall(`chat/channels/${ch.id}/messages`, "POST")), threadPane(sajol).getByRole("button", { name: "Reply", exact: true }).click()]);
  await expect(threadPane(rafi).getByText("fixed in staging", { exact: true })).toBeVisible();
  await expect(threadPane(rafi).getByText("1 reply", { exact: true })).toBeVisible();
  await expect(repliesLine(rafi, /^💬 1 reply/)).toBeVisible();

  // 3: Rafi closes the thread (channel stays open); Sajol replies again
  await rafi.getByRole("button", { name: "Close thread" }).click();
  await expect(threadPane(rafi)).toHaveCount(0);
  await threadPane(sajol).getByPlaceholder("Reply in thread…").fill("second reply");
  await Promise.all([sajol.waitForResponse(apiCall(`chat/channels/${ch.id}/messages`, "POST")), threadPane(sajol).getByRole("button", { name: "Reply", exact: true }).click()]);
  await expect(repliesLine(rafi, /^💬 2 replies · last \d{1,2}:\d{2}/)).toBeVisible();
  // no new row in Rafi's main list: neither reply is shown, only M1 is
  await expect(rafi.getByText("second reply")).toHaveCount(0);
  await expect(rafi.getByText("fixed in staging")).toHaveCount(0);
  await expect(rafi.getByText(m1.body, { exact: true })).toHaveCount(1);
  expect((await messagesOf(await api("rafi"), ch.id)).map((m) => m.body)).toEqual([m1.body]);
});

test("TC-40-05 Non-member cannot read a thread", async ({ api, uid }) => {
  const tag = uid();
  const sajol = await api("sajol");
  const nadia = await api("nadia");
  const finance = await mkChannel(sajol, `finance-${tag}`);
  const f1 = await say(sajol, finance.id, "F1 budget question");
  await say(sajol, finance.id, "F1 first reply", { parentMessageId: f1.id });

  // Control: a member reads the thread.
  const thread = await json<{ root: Msg; replies: Msg[] }>(await sajol.get(`chat/channels/${finance.id}/messages/${f1.id}/replies`), "thread");
  expect(thread.replies.map((r) => r.body)).toEqual(["F1 first reply"]);

  const read = await nadia.get(`chat/channels/${finance.id}/messages/${f1.id}/replies`);
  expect(read.status()).toBe(403);
  expect(await refusal(read)).toBe(MESSAGE_403_MEMBER);
  const write = await nadia.post(`chat/channels/${finance.id}/messages`, { data: { body: "hi", parentMessageId: f1.id } });
  expect(write.status()).toBe(403);
  expect(await refusal(write)).toBe(MESSAGE_403_MEMBER);

  // Read-back as a member: the thread still has one reply, and Nadia is not in the channel.
  const after = await json<{ replies: Msg[] }>(await sajol.get(`chat/channels/${finance.id}/messages/${f1.id}/replies`), "thread");
  expect(after.replies.map((r) => r.body)).toEqual(["F1 first reply"]);
  expect((await channelOf(sajol, finance.id))?.members.map((m) => m.name)).toEqual(["Sajol"]);
});

test("TC-40-06 Thread on a message of another organisation", async ({ api, baseline, uid, caseDrift }) => {
  caseDrift("Org B channel #general-b with message G1 → a fresh `general-b-<uid>` made by baseline Omar (the Org B persona) because the seed has no pre-made #general-b; Rafi's own channel stands in for #design.");
  const tag = uid();
  const rafi = await api("rafi");
  const omar = await api("omar");
  const gb = await mkChannel(omar, `general-b-${tag}`);
  const g1 = await say(omar, gb.id, `G1 secret ${tag}`);
  await say(omar, gb.id, `G1 reply secret ${tag}`, { parentMessageId: g1.id });
  const design = await mkChannel(rafi, `design-${tag}`);
  const a1 = await say(rafi, design.id, `A1 ${tag}`);

  // Controls: Omar reads his own thread; Rafi reads a thread in his own channel.
  const own = await json<{ replies: Msg[] }>(await omar.get(`chat/channels/${gb.id}/messages/${g1.id}/replies`), "Org B thread");
  expect(own.replies).toHaveLength(1);
  await json(await rafi.get(`chat/channels/${design.id}/messages/${a1.id}/replies`), "Org A thread");

  // 1: Org B's channel: not a member
  const r1 = await rafi.get(`chat/channels/${gb.id}/messages/${g1.id}/replies`);
  expect(r1.status()).toBe(403);
  expect(await r1.text()).not.toContain("secret");
  // 2: own channel, foreign message id
  const r2 = await rafi.get(`chat/channels/${design.id}/messages/${g1.id}/replies`);
  expect(r2.status()).toBe(404);
  expect(await refusal(r2)).toBe("Message not found");
  expect(await r2.text()).not.toContain("secret");

  // Read-back as Org B: the thread is unchanged.
  const after = await json<{ replies: Msg[] }>(await omar.get(`chat/channels/${gb.id}/messages/${g1.id}/replies`), "Org B thread");
  expect(after.replies.map((r) => r.body)).toEqual([`G1 reply secret ${tag}`]);
  void baseline;
});
