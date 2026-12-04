import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import {
  MESSAGE_403_MEMBER,
  MESSAGE_403_ROLE,
  anonymous,
  apiCall,
  bareApi,
  channelLink,
  channelList,
  channelOf,
  channelsOf,
  forgeToken,
  joinChannel,
  json,
  listen,
  makeProject,
  messagesOf,
  mkChannel,
  rawSocket,
  refusal,
  say,
  tickPersonById,
  watchMembers,
  tokenFor,
  withSql,
  composer,
  sendButton,
  type Chan,
} from "./helpers.js";

/** A throwaway project (lead Sajol) with the given extra team members; returns the project and its channel id. */
async function projectWithChannel(sajol: APIRequestContext, name: string, leadId: string, memberIds: string[]) {
  const p = await makeProject(sajol, name, { leadId, color: "#336699" });
  if (memberIds.length) await json(await sajol.post(`projects/${p.id}/members`, { data: { userIds: memberIds } }), "add project members");
  const detail = await json<{ stats: { channelId: string } }>(await sajol.get(`projects/${p.id}`), "project detail");
  return { projectId: p.id, channelId: detail.stats.channelId };
}

test("TC-39-01 Create a public channel; name is slugified and it opens", async ({ as, api, baseline, uid, caseDrift }) => {
  caseDrift("channel name 'Website Redesign' → 'Website Redesign <uid>' (slug website-redesign-<uid>) because channels are made fresh per test with a uid so parallel tests and reruns never share or collide on a name; the slug rule asserted is the case's. The picker row for Rafi is chosen by his user id from the members list the page itself received (other users in Org A are also named Rafi).");
  const tag = uid();
  const slug = `website-redesign-${tag}`;
  const sajolPage = await as("sajol");
  const members = await watchMembers(sajolPage);
  await sajolPage.goto("/chat");
  await sajolPage.getByRole("button", { name: "＋ Channel" }).click();
  await sajolPage.getByPlaceholder("channel-name").fill(`Website Redesign ${tag}`);
  await expect(sajolPage.getByRole("checkbox", { name: /Private/ })).not.toBeChecked();
  await tickPersonById(sajolPage, members, baseline.people.sajol.id, { id: baseline.people.rafi.id, name: "Rafi" });
  const [res] = await Promise.all([sajolPage.waitForResponse(apiCall("chat/channels", "POST")), sajolPage.getByRole("button", { name: "Create", exact: true }).click()]);
  expect(res.status()).toBe(201);
  const created = (await res.json()) as Chan;
  expect(created.name).toBe(slug);
  expect(created.isPrivate).toBe(false);

  // The new channel opens: header "# website-redesign", "👥 2".
  await expect(composer(sajolPage, `# ${slug}`)).toBeVisible();
  await expect(sajolPage.getByRole("button", { name: "👥 2" })).toBeVisible();
  await expect(channelLink(sajolPage, `# ${slug}`)).toBeVisible();

  // It appears under Channels for Rafi.
  const rafiPage = await as("rafi");
  await rafiPage.goto("/chat");
  await expect(channelLink(rafiPage, `# ${slug}`)).toBeVisible();
  expect((await channelOf(await api("rafi"), created.id))?.members.map((m) => m.id).sort()).toEqual([baseline.people.sajol.id, baseline.people.rafi.id].sort());

  // Nadia's Browse lists "# website-redesign · 2" with a Join button (the row shows the name, then the member count, then Join).
  const nadiaPage = await as("nadia");
  await nadiaPage.goto("/chat");
  await nadiaPage.getByRole("button", { name: "Browse", exact: true }).click();
  const row = nadiaPage.getByText(`# ${slug}`, { exact: true }).locator("..");
  await expect(row).toBeVisible();
  await expect(row.getByText("2", { exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: "Join", exact: true })).toBeVisible();
  const browse = await json<{ id: string; memberCount: number; joined: boolean }[]>(await (await api("nadia")).get("chat/browse"), "browse");
  expect(browse.find((c) => c.id === created.id)).toMatchObject({ memberCount: 2, joined: false });
});

test("TC-39-02 Private channel is hidden from Browse and cannot be joined by id", async ({ as, api, uid }) => {
  const tag = uid();
  const name = `leads-2026-${tag}`;
  const rafi = await api("rafi");
  const nadia = await api("nadia");
  const page = await as("rafi");
  await page.goto("/chat");
  await page.getByRole("button", { name: "＋ Channel" }).click();
  await page.getByPlaceholder("channel-name").fill(name);
  await page.getByRole("checkbox", { name: /Private/ }).check();
  const [res] = await Promise.all([page.waitForResponse(apiCall("chat/channels", "POST")), page.getByRole("button", { name: "Create", exact: true }).click()]);
  expect(res.status()).toBe(201);
  const leads = (await res.json()) as Chan;
  expect(leads.isPrivate).toBe(true);
  await expect(channelLink(page, `🔒 ${name}`)).toBeVisible();
  await expect(composer(page, `🔒 ${name}`)).toBeVisible();
  await expect(page.getByText("Private", { exact: true })).toBeVisible(); // header pill

  // Positive control: a public channel made in the same setup does show in Nadia's Browse.
  const pub = await mkChannel(rafi, `pub-${tag}`);

  const nadiaPage = await as("nadia");
  await nadiaPage.goto("/chat");
  await nadiaPage.getByRole("button", { name: "Browse", exact: true }).click();
  await expect(nadiaPage.getByText(`# ${pub.name}`, { exact: true })).toBeVisible();
  await expect(nadiaPage.getByText(name)).toHaveCount(0);
  expect((await json<{ id: string }[]>(await nadia.get("chat/browse"), "browse")).map((c) => c.id)).not.toContain(leads.id);

  const join = await nadia.post(`chat/channels/${leads.id}/join`);
  expect(join.status()).toBe(403);
  expect(await refusal(join)).toBe("This channel is invite-only");
  const msgs = await nadia.get(`chat/channels/${leads.id}/messages`);
  expect(msgs.status()).toBe(403);
  expect(await refusal(msgs)).toBe(MESSAGE_403_MEMBER);

  // Read-back as an Org A persona: still only Rafi in the channel; Nadia has no row for it.
  expect((await channelOf(rafi, leads.id))?.members.map((m) => m.name)).toEqual(["Rafi"]);
  expect(await channelOf(nadia, leads.id)).toBeUndefined();
});

test("TC-39-06 Project channel is auto-created and its members mirror the project team", async ({ as, api, baseline, uid }) => {
  const tag = uid();
  const projectName = `Riverside ${tag}`;
  const channelName = `riverside-${tag}`;
  const sajol = await api("sajol");
  const nadia = await api("nadia");
  const { id: sajolId } = baseline.people.sajol;
  const { projectId, channelId } = await projectWithChannel(sajol, projectName, sajolId, [baseline.people.rafi.id]);

  // 2: Chat > Projects section
  const sajolPage = await as("sajol");
  await sajolPage.goto("/chat");
  const link = channelLink(sajolPage, channelName);
  await expect(link).toBeVisible();
  await expect(channelList(sajolPage).getByText("Projects", { exact: true })).toBeVisible();
  await expect(link.locator("span").first()).toHaveCSS("background-color", "rgb(51, 102, 153)"); // the project colour dot
  await link.click();
  await expect(sajolPage.getByRole("link", { name: `Project · ${projectName}` })).toBeVisible();
  await expect(sajolPage.getByRole("button", { name: "👥 2" })).toBeVisible();
  const row = await channelOf(sajol, channelId);
  expect(row).toMatchObject({ type: "channel", isPrivate: true, projectId });

  // Nadia is on no project yet: no channel, and no reading it.
  const nadiaPage = await as("nadia");
  await nadiaPage.goto("/chat");
  await expect(nadiaPage.getByTestId("chat-channel-list")).toBeVisible();
  await expect(channelLink(nadiaPage, channelName)).toHaveCount(0);
  expect((await nadia.get(`chat/channels/${channelId}/messages`)).status()).toBe(403);

  // 3: Nadia joins the team: she sees the channel with 3 people and can read it.
  await json(await sajol.post(`projects/${projectId}/members`, { data: { userIds: [baseline.people.nadia.id] } }), "add Nadia");
  await nadiaPage.goto("/chat");
  await expect(channelLink(nadiaPage, channelName)).toBeVisible();
  await channelLink(nadiaPage, channelName).click();
  await expect(nadiaPage.getByRole("button", { name: "👥 3" })).toBeVisible();
  expect((await nadia.get(`chat/channels/${channelId}/messages`)).status()).toBe(200);

  // 5: removed again: gone from her list, and the API refuses.
  await json(await sajol.delete(`projects/${projectId}/members/${baseline.people.nadia.id}`), "remove Nadia");
  await nadiaPage.goto("/chat");
  await expect(nadiaPage.getByTestId("chat-channel-list")).toBeVisible();
  await expect(channelLink(nadiaPage, channelName)).toHaveCount(0);
  const gone = await nadia.get(`chat/channels/${channelId}/messages`);
  expect(gone.status()).toBe(403);
  expect(await refusal(gone)).toBe(MESSAGE_403_MEMBER);

  // "unique per project": the DB holds exactly one channel row for the project, after the three team syncs above.
  // DB read: the case names the row ("DB row has ... projectId set (unique per project)"); no API lists a project's channels other than the caller's own.
  const rows = await withSql((sql) => sql<{ n: number }[]>`select count(*)::int as n from channels where project_id = ${projectId}`);
  expect(rows[0]!.n).toBe(1);
  expect((await channelOf(sajol, channelId))?.members.map((m) => m.name).sort()).toEqual(["Rafi", "Sajol"]);
});

test("TC-39-08 Guest role can post in its channels but cannot create channels or add people", async ({ as, api, baseline, uid, caseDrift }) => {
  caseDrift("case says join answers 200 {joined:true}; POST answers 201 (NestJS default, no @HttpCode) with {id, joined:true}");
  const tag = uid();
  const channelName = `riverside-${tag}`;
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const nadia = await api("nadia");
  const { projectId, channelId } = await projectWithChannel(sajol, `Riverside ${tag}`, baseline.people.sajol.id, [baseline.people.nadia.id]);
  void projectId;
  const pub = await mkChannel(rafi, `open-${tag}`);

  // 1: Nadia posts "status update"
  const page = await as("nadia");
  await page.goto("/chat");
  await channelLink(page, channelName).click();
  await expect(composer(page, `# ${channelName}`)).toBeVisible();
  await composer(page, `# ${channelName}`).fill("status update");
  const [sent] = await Promise.all([page.waitForResponse(apiCall(`chat/channels/${channelId}/messages`, "POST")), sendButton(page).click()]);
  expect(sent.status()).toBe(201);
  await expect(page.getByText("status update", { exact: true })).toBeVisible();
  expect((await messagesOf(sajol, channelId)).map((m) => [m.body, m.author.name])).toContainEqual(["status update", "Nadia"]);

  // 2, 3: refused with the role message. Positive control: a member can do both.
  const create = await nadia.post("chat/channels", { data: { name: `nadia-test-${tag}` } });
  expect(create.status()).toBe(403);
  expect(await refusal(create)).toBe(MESSAGE_403_ROLE);
  const addPeople = await nadia.post(`chat/channels/${channelId}/members`, { data: { userIds: [baseline.people.rafi.id] } });
  expect(addPeople.status()).toBe(403);
  expect(await refusal(addPeople)).toBe(MESSAGE_403_ROLE);
  const control = await mkChannel(rafi, `member-made-${tag}`);
  expect(control.name).toBe(`member-made-${tag}`);

  // Read-back as Org A personas: no channel was made for Nadia's name, and Rafi was not added to riverside.
  expect((await channelsOf(sajol)).map((c) => c.name)).not.toContain(`nadia-test-${tag}`);
  expect((await channelOf(sajol, channelId))?.members.map((m) => m.name).sort()).toEqual(["Nadia", "Sajol"]);
  expect(await channelOf(rafi, channelId)).toBeUndefined();

  // 4: joining a public channel is open to any org member (T13: this matches the code comment "Any org member can join a public named channel"; the case asks to confirm intent).
  const join = await nadia.post(`chat/channels/${pub.id}/join`);
  expect(join.status()).toBe(201);
  expect(await join.json()).toMatchObject({ id: pub.id, joined: true });
  expect((await channelOf(rafi, pub.id))?.members.map((m) => m.name).sort()).toEqual(["Nadia", "Rafi"]);
});

test("TC-39-09 Non-member is refused over REST and over the socket", async ({ api, baseline, uid }) => {
  const tag = uid();
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const leads = await mkChannel(sajol, `leads-2026-${tag}`, { isPrivate: true });
  const control = await mkChannel(sajol, `watch-${tag}`, { memberIds: [baseline.people.rafi.id] });
  await say(sajol, control.id, "positive control: Rafi can read this");

  // 1, 2: REST
  const read = await rafi.get(`chat/channels/${leads.id}/messages`);
  expect(read.status()).toBe(403);
  expect(await refusal(read)).toBe(MESSAGE_403_MEMBER);
  const write = await rafi.post(`chat/channels/${leads.id}/messages`, { data: { body: "hi" } });
  expect(write.status()).toBe(403);
  expect(await refusal(write)).toBe(MESSAGE_403_MEMBER);
  expect((await messagesOf(rafi, control.id)).map((m) => m.body)).toEqual(["positive control: Rafi can read this"]);
  expect(await messagesOf(sajol, leads.id)).toEqual([]); // nothing was written by the refused POST

  // 3: the socket
  const l = await listen(await tokenFor(baseline.people.rafi));
  try {
    expect(await joinChannel(l, leads.id)).toEqual({ error: "forbidden" });
    expect(await joinChannel(l, control.id)).toEqual({ joined: control.id });
    await say(sajol, leads.id, "secret in leads");
    const visible = await say(sajol, control.id, "visible in watch");
    // The control message arrived (it was sent after the leads one, so a leak would have arrived first).
    await expect.poll(() => l.events.filter((e) => e.name === "message:new").map((e) => e.payload.id)).toContain(visible.id);
    expect(l.events.filter((e) => e.name === "message:new").map((e) => e.payload.channelId)).toEqual([control.id]);
  } finally {
    l.close();
  }

  // 4: no token / an expired token: the server disconnects the socket right away. Control: the valid-token socket above stayed connected and answered joins.
  const none = await rawSocket({});
  await expect.poll(() => none.log.some((e) => e.startsWith("disconnect:io server disconnect"))).toBe(true);
  none.close();
  const expired = forgeToken({ exp: Math.floor(Date.now() / 1000) - 60, iat: Math.floor(Date.now() / 1000) - 3600 });
  const old = await rawSocket({ token: expired.token });
  await expect.poll(() => old.log.some((e) => e.startsWith("disconnect:io server disconnect"))).toBe(true);
  old.close();
});

test("TC-39-10 Cross-organisation isolation of channels and DM invites", async ({ api, baseline, uid, finding, caseDrift }) => {
  caseDrift("Tariq (Org B) → baseline Omar (the Org B persona) because the seed has no user named Tariq; the Org B channel #general-b is a fresh `general-b-<uid>` made by Omar.");
  finding("GET /chat/channels/<Org B channel>/messages from an Org A member answers 403 \"Not a member of this channel\", not 404 \"Channel not found\" (the case: the org filter comes before membership). No data leaks, and the join call does answer 404. chat.service.ts listMessages() calls assertMember(channelId, userId) before any org check.");
  const tag = uid();
  const rafi = await api("rafi");
  const omar = await api("omar");
  const gb = await mkChannel(omar, `general-b-${tag}`);
  const own = await mkChannel(rafi, `own-${tag}`);
  const before = (await channelOf(omar, gb.id))!;
  expect(before.members.map((m) => m.id)).toEqual([baseline.people.omar.id]);

  // 1: Org B's channel through Org A's session. The case expects 404 "Channel not found" for both; the messages call answers 403 (membership is checked before the org filter).
  const read = await rafi.get(`chat/channels/${gb.id}/messages`);
  const join = await rafi.post(`chat/channels/${gb.id}/join`);
  expect(join.status()).toBe(404);
  expect(await refusal(join)).toBe("Channel not found");
  expect.soft(read.status()).toBe(404);
  expect.soft(await refusal(read)).toBe("Channel not found");

  // 2: DM with a person in another org
  const dm = await rafi.post("chat/dm", { data: { userId: baseline.people.omar.id } });
  expect(dm.status()).toBe(400);
  expect(await refusal(dm)).toBe("Someone you picked isn't in this workspace");

  // 3: a channel naming an Org B member: created, Tariq (Omar) silently dropped
  const mixed = await mkChannel(rafi, `mixed-${tag}`, { memberIds: [baseline.people.omar.id] });
  expect((await channelOf(rafi, mixed.id))?.members.map((m) => m.id)).toEqual([baseline.people.rafi.id]);
  expect(await channelOf(omar, mixed.id)).toBeUndefined();

  // 4: browse lists no Org B channel (control: Rafi's own new channel is listed)
  const browse = await json<{ id: string }[]>(await rafi.get("chat/browse"), "browse");
  expect(browse.map((c) => c.id)).toContain(own.id);
  expect(browse.map((c) => c.id)).not.toContain(gb.id);

  // Read-back: Org B's channel is unchanged (still only Omar), and Rafi did not join it.
  expect((await channelOf(omar, gb.id))?.members.map((m) => m.id)).toEqual([baseline.people.omar.id]);
  expect(await channelOf(rafi, gb.id)).toBeUndefined();
  expect((await json<{ id: string }[]>(await omar.get("chat/browse"), "omar browse")).map((c) => c.id)).not.toContain(own.id);
});

test("TC-39-14 Client portal has no chat surface or API access", async ({ browser, api, baseline, uid, caseDrift }) => {
  caseDrift("Mr. Kim's guest link is made through POST /portal/access for a throwaway project (the baseline Kim persona is an Org A guest account, not a portal visitor); the 'portal session' is the browser context that opened the link.");
  const tag = uid();
  const sajol = await api("sajol");
  const name = `Riverside ${tag}`;
  const p = await makeProject(sajol, name, { leadId: baseline.people.sajol.id });
  const detail = await json<{ stats: { channelId: string } }>(await sajol.get(`projects/${p.id}`), "project detail");
  await say(sajol, detail.stats.channelId, `internal chat ${tag}`);
  const access = await json<{ link: string }>(await sajol.post("portal/access", { data: { email: `kim-${tag}@orbit-e2e.test`, name: "Mr. Kim", projectIds: [p.id], send: false } }), "portal access");
  const token = access.link.split("/portal/")[1]!;

  // 1: open the portal; no chat navigation or message content
  const { page, ctx } = await anonymous(browser);
  // Opening the link is retried as a whole: on a busy full run the portal page was seen answering 200 (8 ms) and still sitting on "Opening your portal…" for 20 s, which a fresh load clears.
  let attempts = 0;
  await expect(async () => {
    if (++attempts === 2) test.info().annotations.push({ type: "note", description: "TC-39-14: the portal page stayed on its loading text on the first load and the retry (fresh load) was needed" });
    await page.goto(`/portal/${token}`);
    await expect(page.getByText(name).first()).toBeVisible({ timeout: 8_000 }); // the portal rendered (control)
  }).toPass({ timeout: 60_000 });
  await expect(page.getByRole("link", { name: /chat/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /chat/i })).toHaveCount(0);
  await expect(page.getByText(`internal chat ${tag}`)).toHaveCount(0);
  await expect(page.getByTestId("chat-channel-list")).toHaveCount(0);

  // 2: the portal token is not an API credential. Control: the token itself is valid for the portal API, and a persona token works on the same routes.
  const guestHome = await (await bareApi()).get(`public/portal/${token}`);
  expect(guestHome.status()).toBe(200);
  const portalOnly = await bareApi({ authorization: `Bearer ${token}` });
  const list = await portalOnly.get("chat/channels");
  expect(list.status()).toBe(401);
  const msgs = await portalOnly.get(`chat/channels/${detail.stats.channelId}/messages`);
  expect(msgs.status()).toBe(401);
  expect((await sajol.get(`chat/channels/${detail.stats.channelId}/messages`)).status()).toBe(200);
  expect((await messagesOf(sajol, detail.stats.channelId)).map((m) => m.body)).toEqual([`internal chat ${tag}`]);

  // 3: /chat with only the portal session lands on the sign-in form
  await page.goto("/chat");
  await expect(page.getByLabel("Work email")).toBeVisible();
  await expect(page.getByTestId("chat-channel-list")).toHaveCount(0);
  await ctx.close();
});
