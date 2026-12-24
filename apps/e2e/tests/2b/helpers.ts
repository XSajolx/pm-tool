/**
 * Helpers shared by the phase 2b specs (chat). Not a spec file. Built on tests/1a/b-helpers.ts, tests/1b/helpers.ts and tests/2a/helpers.ts; nothing there changes.
 *
 * Channels are always made with a `uid()` suffix, so a test never posts into, renames or archives a baseline channel.
 * Realtime cases use two browser contexts (two personas) and Playwright's auto-waiting expects; there are no fixed sleeps.
 */
import { expect, request, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { API_URL, INBOUND_EMAIL_SECRET } from "../../src/stack-env.js";
import { json, makeProject, makeTask, requestPath } from "../1a/b-helpers.js";
import { project, signedIn, workspace, ctxFor, withSql, pngBuffer, pdfBuffer, type Account, type Ws } from "../1b/helpers.js";
import { anonymous, listen, type Listener } from "../2a/helpers.js";
import { tokenFor, forgeToken } from "../1a/auth-helpers.js";

export { json, makeProject, makeTask, requestPath, project, signedIn, workspace, ctxFor, withSql, pngBuffer, pdfBuffer, anonymous, listen, tokenFor, forgeToken };
export type { Account, Ws, Listener };

export const MESSAGE_403_MEMBER = "Not a member of this channel";
export const MESSAGE_403_ROLE = "Requires role: owner or admin or member";

export type Chan = {
  id: string;
  name: string | null;
  type: "channel" | "dm";
  isPrivate: boolean;
  projectId: string | null;
  topic?: string | null;
};
export type ChanRow = Chan & {
  unreadCount: number;
  lastReadAt: string | null;
  notify: "all" | "mentions" | "muted";
  members: { id: string; name: string }[];
  project: { id: string; name: string; color: string } | null;
};
export type Msg = {
  id: string;
  channelId: string;
  body: string;
  parentMessageId: string | null;
  replyCount: number;
  lastReplyAt: string | null;
  author: { id: string; name: string };
  attachments: { id: string; filename: string; mimeType: string; sizeBytes: number; url: string }[];
  reactions: { emoji: string; count: number; reacted: boolean; users: { id: string; name: string }[] }[];
};
export type Notice = { id: string; title: string; body: string | null; verb: string; category: string; entityType: string; entityId: string; data: { channelId?: string; messageId?: string; how?: string } | null };

/** POST /chat/channels (a helper call: `ok()` is asserted). */
export async function mkChannel(api: APIRequestContext, name: string, opts: { isPrivate?: boolean; memberIds?: string[] } = {}): Promise<Chan> {
  return json<Chan>(await api.post("chat/channels", { data: { name, ...opts } }), `create channel ${name}`);
}

/** POST /chat/channels/:id/messages (a helper call: `ok()` is asserted). */
export async function say(api: APIRequestContext, channelId: string, body: string, extra: { parentMessageId?: string; mentionedUserIds?: string[]; attachmentIds?: string[] } = {}): Promise<Msg> {
  return json<Msg>(await api.post(`chat/channels/${channelId}/messages`, { data: { body, ...extra } }), `post "${body}"`);
}

export const channelsOf = async (api: APIRequestContext) => json<ChanRow[]>(await api.get("chat/channels"), "list channels");
export async function channelOf(api: APIRequestContext, id: string): Promise<ChanRow | undefined> {
  return (await channelsOf(api)).find((c) => c.id === id);
}
export const messagesOf = async (api: APIRequestContext, channelId: string) => json<Msg[]>(await api.get(`chat/channels/${channelId}/messages`), "list messages");
export const inboxOf = async (api: APIRequestContext, tab = "all") => json<Notice[]>(await api.get(`notifications?tab=${tab}`), "inbox");
/** Inbox rows that are about one chat message. */
export const rowsFor = async (api: APIRequestContext, messageId: string) => (await inboxOf(api)).filter((n) => n.entityType === "message" && n.entityId === messageId);

/** The error message of a refused call (NestJS puts it in `message`). */
export async function refusal(res: Awaited<ReturnType<APIRequestContext["get"]>>): Promise<string> {
  const b = (await res.json()) as { message?: string | string[] };
  return Array.isArray(b.message) ? b.message.join("; ") : (b.message ?? "");
}

/** A POST/PATCH matcher for page.waitForResponse (exact pathname under /api, plus method). */
export const apiCall = (p: string | RegExp, method: string) => (r: { url(): string; request(): { method(): string } }) => {
  const pathname = new URL(r.url()).pathname.replace(/^\/api\//, "");
  return r.request().method() === method && (typeof p === "string" ? pathname === p : p.test(pathname));
};

/* ---------------- UI ---------------- */

export const channelList = (page: Page) => page.getByTestId("chat-channel-list");
/** The sidebar row for a channel; `label` is what the row shows ("# name", "🔒 name", or the bare name for a project channel). */
export const channelLink = (page: Page, label: string) =>
  channelList(page).getByRole("link", { name: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?: \\d+\\+?)?$`) }); // the unread pill is part of the link's name
/** The main composer of the open channel (the thread composer has its own placeholder). */
export const composer = (page: Page, title: string) => page.getByPlaceholder(`Message ${title}`);
export const sendButton = (page: Page) => page.getByRole("button", { name: /^(Send|Uploading…)$/ });
/** The sidebar's own Chat link (its name carries the unread total when there is one). */
export const sidebarChat = (page: Page) => page.getByRole("link", { name: /^Chat( \d+\+?)?$/ });

/**
 * Open a channel from the chat list (client-side navigation, like a click): go to /chat unless already there, click the row and wait for the composer.
 * `label` is the row text, `title` the header/composer title ("# name").
 */
export async function openChannel(page: Page, label: string, title = label): Promise<void> {
  if (!/\/chat(\/|$)/.test(new URL(page.url()).pathname)) await page.goto("/chat");
  await channelLink(page, label).click();
  await expect(composer(page, title)).toBeVisible();
}

/** Hover a message so its toolbar shows, and return the toolbar's button by title. */
export async function hoverMessage(page: Page, text: string): Promise<Locator> {
  const msg = page.getByText(text, { exact: true }).first();
  await msg.hover();
  return msg;
}

/** The message row (the whole block incl. toolbar and chips) that holds `text`. */
export const messageRow = (page: Page, text: string) =>
  page
    .getByText(text, { exact: true })
    .first()
    .locator("xpath=ancestor::div[contains(@class,'group')][1]");

/** Tick a person under "Add people" by name. */
export async function tickPerson(page: Page, name: string) {
  await page.locator("label").filter({ has: page.getByText(name, { exact: true }) }).getByRole("checkbox").check();
}

/**
 * Record the members list the page itself receives (GET /api/members), so a picker row can be tied to a user id without assuming any order:
 * the picker renders exactly that response, minus the signed-in person. Call before the page loads; read `latest()` once the picker is on screen.
 */
export async function watchMembers(page: Page) {
  let latest: { id: string; name: string; email: string }[] | null = null;
  await page.route("**/api/members", async (route) => {
    const res = await route.fetch();
    if (route.request().method() === "GET") latest = (await res.json()) as typeof latest;
    await route.fulfill({ response: res });
  });
  return { latest: () => latest };
}

/**
 * Tick the picker row of one user (by id). Rows with the same display name are told apart by their place in the response the page rendered (see watchMembers);
 * the id is looked up in that response and the number of same-named rows on screen is checked against it.
 */
export async function tickPersonById(page: Page, watch: Awaited<ReturnType<typeof watchMembers>>, selfId: string, person: { id: string; name: string }) {
  const rows = page.locator("label").filter({ has: page.getByText(person.name, { exact: true }) });
  await expect(rows.first()).toBeVisible();
  await expect.poll(() => watch.latest()?.length ?? 0, { message: "the page received its members list" }).toBeGreaterThan(0);
  const sameName = watch.latest()!.filter((m) => m.id !== selfId && m.name === person.name);
  const at = sameName.findIndex((m) => m.id === person.id);
  expect(at, `${person.name} (${person.id}) is in the list the picker shows`).toBeGreaterThanOrEqual(0);
  await expect(rows).toHaveCount(sameName.length);
  await rows.nth(at).getByRole("checkbox").check();
}

/**
 * Like awaitLive, for a person who has other unread chat (a baseline persona shared with parallel tests, whose sidebar total can already show a number):
 * the proof is the probe channel's own row in the open chat list getting an unread pill, then being marked read again.
 */
export async function awaitLiveRow(page: Page, sender: APIRequestContext, receiver: APIRequestContext, probe: { id: string; name: string }): Promise<void> {
  const row = (re: RegExp) => channelList(page).getByRole("link", { name: re });
  await expect(async () => {
    await say(sender, probe.id, "live probe");
    await expect(row(new RegExp(`^# ${probe.name} \\d+`))).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await json(await receiver.post(`chat/channels/${probe.id}/read`), "mark probe read");
  await expect(row(new RegExp(`^# ${probe.name}$`))).toBeVisible();
}

/** Wait until a realtime message is visible in the open channel. */
export async function seen(page: Page, body: string) {
  await expect(page.getByText(body, { exact: true }).first()).toBeVisible();
}

/* ---------------- sockets ---------------- */

/** Ask a listener to join a chat channel; resolves to the server's ack. */
export async function joinChannel(l: Listener, channelId: string): Promise<{ joined?: string; error?: string }> {
  return (await l.socket.timeout(5000).emitWithAck("join", channelId)) as { joined?: string; error?: string };
}

/** A raw socket with the given handshake auth; reports connect/disconnect so a refused handshake can be observed. */
export async function rawSocket(auth: Record<string, unknown>) {
  const { io } = await import("socket.io-client");
  const socket = io(API_URL.replace(/\/api$/, ""), { auth, transports: ["websocket"], reconnection: false });
  const log: string[] = [];
  socket.on("connect", () => log.push("connect"));
  socket.on("disconnect", (reason) => log.push(`disconnect:${reason}`));
  socket.on("connect_error", (e) => log.push(`connect_error:${e.message}`));
  return { socket, log, close: () => void socket.close() };
}

/** A bare API context with an arbitrary Authorization header (and no org header). */
export async function bareApi(headers: Record<string, string> = {}): Promise<APIRequestContext> {
  return request.newContext({ baseURL: `${API_URL}/`, extraHTTPHeaders: headers });
}

/** Multipart upload to POST /files for a chat channel. */
export async function uploadToChannel(api: APIRequestContext, channelId: string, name: string, mimeType: string, buffer: Buffer) {
  return api.post("files", { multipart: { file: { name, mimeType, buffer }, channelId } });
}

/**
 * Wait until this page's own socket is authenticated and in the person's room (the server drops a join / push that arrives before it has verified the socket).
 * A throwaway probe channel the person is in gets a message until the page's sidebar Chat badge moves; the badge is driven by the socket's "chat:unread" push, so seeing it
 * proves the page is live. The probe is then marked read through the receiver's API so the badge goes back to nothing. Each retry is a normal expect retry, not a sleep.
 */
export async function awaitLive(page: Page, sender: APIRequestContext, receiver: APIRequestContext, probeChannelId: string): Promise<void> {
  await expect(async () => {
    await say(sender, probeChannelId, "live probe");
    await expect(sidebarChat(page)).toHaveText(/\d/, { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await json(await receiver.post(`chat/channels/${probeChannelId}/read`), "mark probe read");
  await expect(sidebarChat(page)).toHaveText("Chat");
}

/* ---------------- batch 8b additions ---------------- */

/** ARRANGEMENT: back-date a message (the case needs messages on named days; no API sets created_at). */
export async function ageMessage(messageId: string, iso: string): Promise<void> {
  await withSql((sql) => sql`update messages set created_at = ${iso}::timestamptz where id = ${messageId}`);
}

/** The pins side panel of the open channel (header reads "Pinned <n>"). */
export const pinsPanel = (page: Page) => page.getByRole("complementary").filter({ has: page.getByText(/^Pinned\s*\d+$/) });

/** Hover a message and click its toolbar button by title; the POST it triggers is awaited together with the click (no race). */
export async function toolbarClick(page: Page, text: string, title: string | RegExp): Promise<void> {
  await messageRow(page, text).hover();
  await messageRow(page, text).getByTitle(title).click();
}

/** The id of a project's chat channel (admin context; the project detail carries it). */
export async function projectChannelOf(api: APIRequestContext, projectId: string): Promise<string> {
  return (await json<{ stats: { channelId: string } }>(await api.get(`projects/${projectId}`), "project")).stats.channelId;
}

/* ---------------- inbound mail (row 78) ---------------- */

export type MailAttachment = { name: string; type: string; bytes: Buffer };
/** A Postmark-shaped inbound payload (the provider's own field names). */
export function postmarkMail(m: { from: string; fromName?: string; to: string; subject: string; text?: string; attachments?: MailAttachment[] }) {
  return {
    From: m.from,
    FromName: m.fromName ?? "",
    To: m.to,
    OriginalRecipient: m.to,
    Subject: m.subject,
    TextBody: m.text ?? "",
    Attachments: (m.attachments ?? []).map((a) => ({ Name: a.name, ContentType: a.type, Content: a.bytes.toString("base64"), ContentLength: a.bytes.length })),
  };
}

/**
 * POST the inbound-mail webhook directly. `secret` says how the shared secret is presented: "header" / "query" use the harness's local secret, "wrong-header" sends a wrong one,
 * "none" sends none. The secret is never logged. `baseUrl` lets a second API instance be addressed.
 */
export async function postInbound(payload: unknown, secret: "header" | "query" | "wrong-header" | "none" = "header", baseUrl = `${API_URL}/`) {
  const ctx = await request.newContext({ baseURL: baseUrl, extraHTTPHeaders: secret === "header" ? { "x-inbound-secret": INBOUND_EMAIL_SECRET } : secret === "wrong-header" ? { "x-inbound-secret": "not-the-secret" } : {} });
  try {
    const res = await ctx.post(secret === "query" ? `public/inbound/email?secret=${encodeURIComponent(INBOUND_EMAIL_SECRET)}` : "public/inbound/email", { data: payload });
    const text = await res.text();
    let body: any = null;
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: res.status(), body };
  } finally {
    await ctx.dispose();
  }
}
