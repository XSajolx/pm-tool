import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { ageMessage, channelList, composer, json, mkChannel, openChannel, pdfBuffer, project, say, signedIn, uploadToChannel, workspace, type Msg } from "./helpers.js";

type Hit = Msg & { channel: { id: string; name: string | null; type: string } };
const searchApi = async (api: APIRequestContext, qs: string) => json<Hit[]>(await api.get(`chat/search?${qs}`), `search ${qs}`);
const panel = (page: Page) => page.getByRole("complementary").filter({ has: page.getByText("Search", { exact: true }) });
const searchBox = (page: Page) => page.getByPlaceholder(/^Search messages…/);
const isSearch = (match: (u: URL) => boolean) => (r: { url(): string; request(): { method(): string } }) => {
  const u = new URL(r.url());
  return u.pathname === "/api/chat/search" && r.request().method() === "GET" && match(u);
};

test("TC-49-01 Basic text search across my channels with highlight", async ({ as, api, baseline, uid, caseDrift, finding }) => {
  finding("step 1: Ctrl/Cmd+K on the chat page opens the chat Search panel but the focus ends up in the app-wide search palette (GlobalSearch.tsx also listens for Ctrl/Cmd+K on window and autofocuses its own input), not in the chat panel's input. The chat panel's input is not focused, so typing goes to the global palette. ChatPage.tsx:56-62 vs components/GlobalSearch.tsx:16/:66.");
  caseDrift("the phrase is 'login bug <uid>' (a unique suffix keeps the result set deterministic in the shared Org A) and the channels are fresh `design-<uid>`, `general-<uid>`, `finance-<uid>`; Rafi is the baseline Rafi, the posts are Sajol's. 'Search' is typed into the panel as 'login bug <uid>', so the highlighted phrase is the whole query.");
  const tag = uid();
  const phrase = `login bug ${tag}`;
  const sajolApi = await api("sajol");
  const design = await mkChannel(sajolApi, `design-${tag}`, { memberIds: [baseline.people.rafi.id] });
  const general = await mkChannel(sajolApi, `general-${tag}`, { memberIds: [baseline.people.rafi.id] });
  const finance = await mkChannel(sajolApi, `finance-${tag}`);
  const a = await say(sajolApi, design.id, `first ${phrase}`);
  const b = await say(sajolApi, general.id, `second ${phrase}`);
  const c = await say(sajolApi, design.id, `third ${phrase}`);
  await say(sajolApi, finance.id, `fourth ${phrase}`);

  const page = await as("rafi");
  await page.goto("/chat");
  await expect(channelList(page).getByRole("link", { name: new RegExp(`design-${tag}`) })).toBeVisible();
  // 1: Ctrl+K opens the panel with focus in the input
  await page.keyboard.press("Control+k");
  await expect(searchBox(page), "the chat Search panel opened").toBeVisible();
  await expect.soft(searchBox(page), "focus is in the chat panel's input").toBeFocused();
  // the app-wide palette opened too and holds the focus; close it so the chat panel can be used (the rest of the case does not depend on it)
  const globalPalette = page.getByPlaceholder("Search tasks, projects, docs, contacts, chat, comments…");
  if (await globalPalette.isVisible()) await page.keyboard.press("Escape");
  await expect(globalPalette).toHaveCount(0);
  await searchBox(page).click();
  // 2: type the phrase and wait for the response
  const [res] = await Promise.all([page.waitForResponse(isSearch((u) => u.searchParams.get("q") === phrase)), searchBox(page).fill(phrase)]);
  expect(res.status()).toBe(200);
  const rows = (await res.json()) as Hit[];
  expect(rows.map((r) => r.id)).toEqual([c.id, b.id, a.id]); // newest first, no #finance row
  // 3: three rows, each with channel, author, date/time and the phrase in <mark>
  const p = panel(page);
  await expect(p.getByText("3 results")).toBeVisible();
  const items = p.getByRole("listitem").filter({ has: page.getByRole("button") });
  await expect(items).toHaveCount(3);
  const expectChannels = [`#design-${tag}`, `#general-${tag}`, `#design-${tag}`];
  for (let i = 0; i < 3; i++) {
    const row = items.nth(i);
    await expect(row).toContainText(expectChannels[i]!);
    await expect(row).toContainText("Sajol");
    await expect(row).toContainText(/(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2} \d{1,2}:\d{2}/);
    await expect(row.locator("mark")).toHaveText(phrase);
  }
  await expect(p.getByText(`#finance-${tag}`)).toHaveCount(0);
  // control: the same phrase does exist in #finance, which only its member can find
  expect((await searchApi(sajolApi, `q=${encodeURIComponent(phrase)}`)).map((r) => r.channel.name).sort()).toEqual([`design-${tag}`, `design-${tag}`, `finance-${tag}`, `general-${tag}`]);
  // clicking the first result goes to that channel
  await items.first().getByRole("button").click();
  await expect(page).toHaveURL(new RegExp(`/chat/${design.id}$`));
  await expect(page.getByPlaceholder(`Message # design-${tag}`)).toBeVisible();
});

test("TC-49-02 Tokens from:/in:/has:/after:/before: narrow results", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("the panel is opened with its 🔍 Search button, not Ctrl+K (Ctrl+K also opens the app-wide palette, see TC-49-01). A throwaway workspace: owner 'Sajol', member 'Rafi' (the searcher: 'from:me' is Rafi), channels `design` and `other`; message dates are set by a DB write on created_at (arrangement). Extra messages (an Oct file post, an `other` file post) are added so that each token has something to exclude, and every token gets a positive control through the API.");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Search Tokens Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const design = await mkChannel(ws.ownerApi, "design", { memberIds: [rafi.acct.id] });
  const other = await mkChannel(ws.ownerApi, "other", { memberIds: [rafi.acct.id] });
  const withFile = async (api: APIRequestContext, channelId: string, body: string, name: string) => {
    const up = await json<{ id: string }>(await uploadToChannel(api, channelId, name, "application/pdf", pdfBuffer(2048)), `upload ${name}`);
    return say(api, channelId, body, { attachmentIds: [up.id] });
  };
  const s1 = await withFile(ws.ownerApi, design.id, "Spec for review", "spec.pdf");
  const s2 = await say(ws.ownerApi, design.id, "Spec notes, text only");
  const r1 = await withFile(rafi.api, design.id, "My mockups", "mock.pdf");
  const s3 = await withFile(ws.ownerApi, design.id, "Late spec", "late.pdf");
  const o1 = await withFile(ws.ownerApi, other.id, "Other file", "other.pdf");
  await ageMessage(s1.id, "2026-09-10T10:00:00Z");
  await ageMessage(s2.id, "2026-08-20T10:00:00Z");
  await ageMessage(r1.id, "2026-09-12T10:00:00Z");
  await ageMessage(s3.id, "2026-10-05T10:00:00Z");
  await ageMessage(o1.id, "2026-09-11T10:00:00Z");

  // controls through the API (one token dropped at a time, each must add exactly its excluded row)
  const ids = async (qs: string) => (await searchApi(rafi.api, qs)).map((h) => h.id).sort();
  const base = `from=${ws.owner.id}&in=${design.id}&has=file&after=2026-09-01&before=2026-09-30`;
  expect(await ids(base)).toEqual([s1.id]);
  expect(await ids(base.replace(`from=${ws.owner.id}&`, ""))).toEqual([s1.id, r1.id].sort()); // from dropped: Rafi's file post appears
  expect(await ids(base.replace(`in=${design.id}&`, ""))).toEqual([s1.id, o1.id].sort()); // in dropped: the other channel's file post appears
  expect(await ids(base.replace("has=file&", ""))).toEqual([s1.id]); // has dropped: s2 is before the window, so nothing new (see next line)
  expect(await ids(base.replace("has=file&", "").replace("&after=2026-09-01", ""))).toEqual([s1.id, s2.id].sort());
  expect(await ids(base.replace("&after=2026-09-01", ""))).toEqual([s1.id]); // file-only without after: still s1 (s2 has no file, s3 is after before)
  expect(await ids(base.replace("&before=2026-09-30", ""))).toEqual([s1.id, s3.id].sort());

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto("/chat");
  await expect(channelList(page).getByRole("link", { name: "# design" })).toBeVisible();
  await page.getByTitle("Search messages (Ctrl+K)").click();
  // 1
  const typed = "from:sajol in:design has:file after:2026-09-01 before:2026-09-30";
  const [res] = await Promise.all([
    page.waitForResponse(isSearch((u) => u.searchParams.get("from") === ws.owner.id && u.searchParams.get("in") === design.id && u.searchParams.get("has") === "file" && u.searchParams.get("after") === "2026-09-01" && u.searchParams.get("before") === "2026-09-30")),
    searchBox(page).fill(typed),
  ]);
  expect(((await res.json()) as Hit[]).map((h) => h.id)).toEqual([s1.id]);
  const items = panel(page).getByRole("listitem").filter({ has: page.getByRole("button") });
  await expect(items).toHaveCount(1);
  await expect(items.first()).toContainText("Spec for review");
  await expect(items.first()).toContainText("📎 1 file");
  await expect(items.first()).toContainText("Sep 10");
  // 2
  const [res2] = await Promise.all([page.waitForResponse(isSearch((u) => u.searchParams.get("from") === rafi.acct.id && u.searchParams.get("has") === "file" && !u.searchParams.has("in"))), searchBox(page).fill("from:me has:file")]);
  expect(((await res2.json()) as Hit[]).map((h) => h.id)).toEqual([r1.id]);
  await expect(items).toHaveCount(1);
  await expect(items.first()).toContainText("My mockups");
  await expect(items.first()).toContainText("Sep 12");
  await ctx.close();
});

test("TC-49-04 Guest only searches channels she belongs to; in: is ignored for others", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("the panel is opened with its 🔍 Search button, not Ctrl+K (see TC-49-01). A throwaway workspace: owner 'Sajol', guest 'Nadia' (Org A's guest persona; throwaway so that no baseline channel gets the word) on project 'riverside' only, channel `finance` without her. Step 3 is recorded as the case asks (T13 note): the filter is ignored and her own channels are searched.");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Guest Search Co", "Sajol");
  const nadia = await ws.add("guest", "Nadia");
  const p = await project(ws, "riverside", [{ acct: nadia.acct, role: "viewer" }]);
  const chans = await json<{ id: string; projectId: string | null }[]>(await nadia.api.get("chat/channels"), "nadia channels");
  const river = chans.find((c) => c.projectId === p.id)!;
  const finance = await mkChannel(ws.ownerApi, "finance");
  const mine = await say(ws.ownerApi, river.id, "Kickoff notes for the site");
  const fin = await say(ws.ownerApi, finance.id, "Q3 budget is approved");

  // control: a member of #finance finds the word, also with the in: filter
  expect((await searchApi(ws.ownerApi, "q=budget")).map((h) => h.id)).toEqual([fin.id]);
  expect((await searchApi(ws.ownerApi, `q=budget&in=${finance.id}`)).map((h) => h.id)).toEqual([fin.id]);

  // 1: the UI
  const { page, ctx } = await signedIn(browser, nadia.acct);
  await openChannel(page, "riverside", "# riverside");
  await expect(page.getByText(mine.body, { exact: true })).toBeVisible();
  await page.getByTitle("Search messages (Ctrl+K)").click();
  await expect(searchBox(page)).toBeFocused();
  const [res] = await Promise.all([page.waitForResponse(isSearch((u) => u.searchParams.get("q") === "budget")), searchBox(page).fill("budget")]);
  expect(await res.json()).toEqual([]);
  await expect(panel(page).getByText("No messages match.")).toBeVisible();
  await ctx.close();
  // 2: in = a channel that is not hers is dropped; the word is not in riverside
  expect(await searchApi(nadia.api, `q=budget&in=${finance.id}`)).toEqual([]);
  // 3: no q: the filter alone is dropped too, and her own channels are searched
  const three = await searchApi(nadia.api, `in=${finance.id}`);
  expect(three.map((h) => h.id)).toEqual([mine.id]);
  expect(three.every((h) => h.channel.id === river.id)).toBe(true);
});

test("TC-49-05 Cross-organisation search isolation", async ({ as, api, baseline, uid, caseDrift }) => {
  caseDrift("the panel is opened with its 🔍 Search button, not Ctrl+K (see TC-49-01). Org B #general-b → a fresh `general-b-<uid>` made by baseline Omar, with the word 'secret-b-<uid>'. Step 2 as written ('[]') holds only for a caller with nothing to search: the filter is dropped when it is not the caller's (TC-49-04 documents that), so for baseline Rafi, who has own channels, the result is his own messages only; the assertion is: no row from the Org B channel, every row from a channel of his. The literal [] is shown for a throwaway member with no channel.");
  const tag = uid();
  const word = `secret-b-${tag}`;
  const omar = await api("omar");
  const rafi = await api("rafi");
  const sajol = await api("sajol");
  const gb = await mkChannel(omar, `general-b-${tag}`);
  const secret = await say(omar, gb.id, `the ${word} plan`);
  const own = await mkChannel(sajol, `own-${tag}`, { memberIds: [baseline.people.rafi.id] });
  const ownWord = `secret-a-${tag}`;
  const ownMsg = await say(sajol, own.id, `the ${ownWord} plan`);

  // controls: Omar finds his message; Rafi finds the same kind of word in his own org
  expect((await searchApi(omar, `q=${word}`)).map((h) => h.id)).toEqual([secret.id]);
  expect((await searchApi(rafi, `q=${ownWord}`)).map((h) => h.id)).toEqual([ownMsg.id]);

  // 1: the UI as Rafi
  const page = await as("rafi");
  await page.goto("/chat");
  await expect(channelList(page).getByRole("link", { name: new RegExp(`own-${tag}`) })).toBeVisible();
  await page.getByTitle("Search messages (Ctrl+K)").click();
  await expect(searchBox(page)).toBeFocused();
  const [res] = await Promise.all([page.waitForResponse(isSearch((u) => u.searchParams.get("q") === word)), searchBox(page).fill(word)]);
  expect(await res.json()).toEqual([]);
  await expect(panel(page).getByText("No messages match.")).toBeVisible();
  // 2: q empty, in = the Org B channel
  const mineChannels = (await json<{ id: string }[]>(await rafi.get("chat/channels"), "rafi channels")).map((c) => c.id);
  const two = await searchApi(rafi, `q=&in=${gb.id}`);
  expect(two.some((h) => h.channel.id === gb.id)).toBe(false);
  expect(two.some((h) => h.id === secret.id)).toBe(false);
  expect(two.every((h) => mineChannels.includes(h.channel.id))).toBe(true);
  // the literal [] for someone with no channel at all
  const ws = await workspace(baseline.orgA.id, "Search Nobody Co", "Sajol");
  const loner = await ws.add("member", "Loner");
  expect(await searchApi(loner.api, `q=&in=${gb.id}`)).toEqual([]);
});
