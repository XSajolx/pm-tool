/**
 * Helpers shared by the phase 2a specs (docs: options panel, embeds, sharing, versions, presence). Not a spec file.
 * Built on tests/1c/helpers.ts (doc creation, editor typing, public-page loading) and tests/1b/helpers.ts; nothing there changes.
 */
import { expect, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { io, type Socket } from "socket.io-client";
import { API_URL, WEB_URL } from "../../src/stack-env.js";
import { json, docOf, para, makeDoc, nodesOf, gotoPublic, publicGet, lineEnd } from "../1c/helpers.js";
import { statusesOf } from "../1b/helpers.js";
import { makeProject, makeTask } from "../1a/b-helpers.js";

export * from "../1c/helpers.js";
export { statusesOf, makeProject, makeTask };
export { withSql } from "../1a/auth-helpers.js";

export const MESSAGE_403_ADMIN = "Requires role: owner or admin";

/** A browser context with no storage state at all (an anonymous visitor in a private window). */
export async function anonymous(browser: Browser): Promise<{ page: Page; ctx: BrowserContext }> {
  const ctx = await browser.newContext({ baseURL: WEB_URL, storageState: { cookies: [], origins: [] } });
  return { page: await ctx.newPage(), ctx };
}

/** Every /api/ answer the page sees: method, path (with query) and status. */
export function recordApi(page: Page) {
  const calls: { method: string; path: string; status: number }[] = [];
  page.on("response", (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith("/api/")) calls.push({ method: r.request().method(), path: u.pathname + u.search, status: r.status() });
  });
  return calls;
}

/** The "Options" button and the panel it opens. */
export const optionsButton = (page: Page) => page.getByRole("button", { name: "Options", exact: true });
export const optionsPanel = (page: Page) => page.locator("aside").filter({ has: page.getByText("Doc options", { exact: true }) });
export async function openOptions(page: Page): Promise<Locator> {
  const panel = optionsPanel(page);
  if (!(await panel.isVisible())) await optionsButton(page).click();
  await expect(panel).toBeVisible();
  return panel;
}
/** The doc settings PATCH (a body that carries `settings`, `icon`, `cover` or `parentId`). */
export const docPatchOf = (id: string) => (r: { url(): string; request(): { method(): string; postDataJSON(): any } }) => new URL(r.url()).pathname === `/api/documents/${id}` && r.request().method() === "PATCH";

/** Audit rows of one doc (admin context): the product's activity feed for it. */
export async function auditOf(admin: APIRequestContext, docId: string, action?: string) {
  const res = await json<{ entries: { action: string; entityId: string; entityType: string; actor?: { name: string } | null; actorName?: string | null; changes?: unknown }[] }>(
    await admin.get(`audit?entityType=document&q=${docId}&limit=200`),
    "audit",
  );
  return res.entries.filter((e) => e.entityId === docId && (!action || e.action === action));
}

/** What the card for a task shows, read from the saved doc. */
export const taskEmbedDoc = (taskId: string) => docOf(para("Before"), { type: "taskEmbed", attrs: { taskId } }, para("After"));
export const listEmbedNode = (listId: string) => ({ type: "listEmbed", attrs: { listId } });

/** A project with one task in a throwaway project (the baseline Riverside stays read-only). */
export async function projectWithTask(admin: APIRequestContext, name: string, title: string, extra: Record<string, unknown> = {}) {
  const p = await makeProject(admin, name);
  const statuses = await statusesOf(admin, p.spaceId);
  const task = await json<{ id: string; reference: string | null; title: string }>(await admin.post("tasks", { data: { listId: p.listId, title, ...extra } }), "create task");
  return { project: p, statuses, task };
}

/** A realtime client for one user, same handshake as the web app. Joins are only sent once authenticated (a join before that is dropped). */
export type Listener = { socket: Socket; events: { name: string; payload: any }[]; join: (docId: string) => Promise<void>; close: () => void };
export async function listen(token: string): Promise<Listener> {
  const socket = io(API_URL.replace(/\/api$/, ""), { auth: { token }, transports: ["websocket"] });
  const events: { name: string; payload: any }[] = [];
  socket.onAny((name, payload) => events.push({ name, payload }));
  // authenticated = the server answers a join on a throwaway id (a socket it has not verified answers { error })
  await expect
    .poll(async () => (socket.connected ? ((await socket.timeout(3000).emitWithAck("doc:join", crypto.randomUUID()).catch(() => null)) as { joined?: string } | null)?.joined !== undefined : false), { message: "socket authenticated", timeout: 20_000 })
    .toBe(true);
  events.length = 0;
  return {
    socket,
    events,
    join: async (docId) => {
      const ack = (await socket.timeout(5000).emitWithAck("doc:join", docId)) as { joined?: string };
      expect(ack.joined).toBe(docId);
    },
    close: () => void socket.close(),
  };
}

/** Wait until a page has received a realtime frame that contains `needle` (the web app's own socket, seen from the browser). */
export function watchFrames(page: Page) {
  const received: string[] = [];
  page.on("websocket", (ws) => {
    ws.on("framereceived", (f) => received.push(typeof f.payload === "string" ? f.payload : f.payload.toString("utf8")));
  });
  return {
    received,
    /** frames of one socket.io event, parsed */
    events: (name: string) =>
      received
        .filter((f) => f.startsWith("42") && f.includes(`"${name}"`))
        .map((f) => JSON.parse(f.slice(2)) as [string, any])
        .map(([, payload]) => payload),
  };
}

/**
 * Put the browser caret at the end of the text of the element matching `css`, judged by the DOM selection itself. The editor's own state can lag a click on a collapsed
 * toggle (ProseMirror reads the DOM selection again on the next key), so the editor-state checks in 1c's lineEnd would be satisfied by the stale state.
 */
export async function domCaretToEnd(page: Page, css: string) {
  const mac = process.platform === "darwin";
  await expect(async () => {
    await page.keyboard.press(mac ? "Meta+ArrowRight" : "End");
    const atEnd = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      const s = window.getSelection();
      if (!el || !s || !s.isCollapsed || !s.anchorNode || !el.contains(s.anchorNode)) return false;
      const n = s.anchorNode;
      return n.nodeType === Node.TEXT_NODE ? s.anchorOffset === (n.textContent ?? "").length : s.anchorOffset >= n.childNodes.length;
    }, css);
    expect(atEnd).toBe(true);
  }).toPass();
}

/** Wait until the editor's own selection sits in a node of `type` (a click's selection sync can lag the click itself). */
export async function caretInNode(page: Page, type: string) {
  await expect
    .poll(() => page.evaluate(() => (document.querySelector(".doc-prose[contenteditable]") as any).editor.state.selection.$from.parent.type.name), { message: `caret in ${type}` })
    .toBe(type);
}

/**
 * Open a doc so that this browser's socket is really in the doc's room. The web app joins as soon as its socket connects, but the server drops a join that arrives
 * before it has verified the token and nothing retries it, so after a plain page.goto the join is lost most of the time (no presence, no live refresh).
 * The join succeeds when the socket is already authenticated, so: load the Docs index first (that opens the socket), then reach the doc by an in-app link, and
 * repeat the in-app hop until the server's own presence frame for this doc arrives. Returns the number of extra hops (reported as a T13 note).
 */
export async function liveOpen(page: Page, frames: ReturnType<typeof watchFrames>, docId: string, title: string, attempts = 5): Promise<number> {
  const seen = () => frames.events("doc:presence").some((p) => p.docId === docId);
  await page.goto("/docs");
  const link = page.getByRole("link", { name: title }).first();
  await expect(link).toBeVisible({ timeout: 30_000 });
  for (let hop = 0; hop < attempts; hop++) {
    if (hop > 0) await page.getByRole("link", { name: "Docs", exact: true }).first().click();
    await link.click();
    await expect(page.locator(".doc-prose[contenteditable]")).toBeVisible({ timeout: 30_000 });
    const joined = await expect.poll(seen, { timeout: 4000 }).toBe(true).then(() => true, () => false);
    if (joined) return hop;
  }
  throw new Error(`no presence frame for the doc after ${attempts} in-app opens`);
}

/* ---------------- embeds on the public page (rows 14 and 22) ---------------- */

/** A throwaway project with a task that has a title, an assignee and a status, and a shared doc embedding that task and that task's list. */
export async function sharedEmbedDoc(admin: APIRequestContext, tag: string, assigneeId: string) {
  const { project, statuses, task } = await projectWithTask(admin, `Embeds ${tag}`, `Secret roadmap item ${tag}`, { assigneeIds: [assigneeId] });
  const content = docOf(para("Embeds below"), { type: "taskEmbed", attrs: { taskId: task.id } }, listEmbedNode(project.listId), para("end"));
  const doc = await makeDoc(admin, `Embed share ${tag}`, content);
  const { shareToken } = await json<{ shareToken: string }>(await admin.post(`documents/${doc.id}/share`), "share doc");
  return { project, statuses, task, doc, shareToken };
}

export const NOT_AVAILABLE_TASK = "This task is no longer available.";
export const NOT_AVAILABLE_LIST = "This list is no longer available.";

/**
 * The anonymous view of a shared doc with a task embed and a list embed: the public JSON carries ids only, the page asks for the task and the list and is refused
 * (401) every time, and no task data reaches the screen. Positive controls: the lookups were really made, and the public call itself answered 200.
 */
export async function expectEmbedsHiddenFromPublic(browser: Browser, f: Awaited<ReturnType<typeof sharedEmbedDoc>>, assigneeFirstName: string) {
  const shared = await publicGet(`public/docs/${f.shareToken}`);
  expect(shared.status).toBe(200);
  expect(nodesOf(shared.body.content, "taskEmbed").map((n) => n.attrs)).toEqual([{ taskId: f.task.id }]);
  expect(nodesOf(shared.body.content, "listEmbed").map((n) => n.attrs)).toEqual([{ listId: f.project.listId }]);
  expect(JSON.stringify(shared.body)).not.toContain(f.task.title);

  const { page, ctx } = await anonymous(browser);
  const calls = recordApi(page);
  await gotoPublic(page, `/d/${f.shareToken}`, (p) => p.getByRole("heading", { name: f.doc.title }));
  await expect(page.getByText(NOT_AVAILABLE_TASK)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(NOT_AVAILABLE_LIST)).toBeVisible({ timeout: 30_000 });
  const lookups = calls.filter((c) => /^\/api\/(tasks|spaces|search)\b/.test(c.path));
  expect(lookups.some((c) => c.path.startsWith(`/api/tasks/${f.task.id}`)), "the card asked for the task").toBe(true);
  expect(lookups.some((c) => c.path.startsWith("/api/spaces") || c.path.startsWith("/api/tasks?listId=")), "the list block asked for its list").toBe(true);
  expect(lookups.filter((c) => c.status !== 401), "every /tasks, /spaces and /search call is refused with 401").toEqual([]);
  expect(calls.find((c) => c.path === `/api/public/docs/${f.shareToken}`)?.status, "control: the public call itself works").toBe(200);
  const body = page.locator("body");
  await expect(body).not.toContainText(f.task.title);
  await expect(body).not.toContainText(assigneeFirstName);
  for (const s of f.statuses) await expect(body, `status ${s.name}`).not.toContainText(new RegExp(`\\b${s.name}\\b`, "i"));
  await ctx.close();
}

/** Index of the paragraph (among the editor's top-level `p`) that holds the browser caret, or -1. */
export const caretParagraphIndex = (page: Page) =>
  page.evaluate(() => {
    const s = window.getSelection();
    const p = (s?.anchorNode as Node | null)?.parentElement?.closest("p");
    return p ? [...document.querySelectorAll(".doc-prose[contenteditable] p")].indexOf(p) : -1;
  });

/** Caret at the very end of the document's last paragraph: click that paragraph, then go to its end (judged on the editor's own selection). */
export async function caretAtDocEnd(page: Page) {
  await page.locator(".doc-prose[contenteditable]").locator("p").last().click();
  await lineEnd(page);
}

/* ---------------- batch 7b: PDF text, rows 63 to 70 ---------------- */

/**
 * Text of a PDF made by the API's own writer (crm/pdf.ts): uncompressed content streams, one `(text) Tj` per line, Latin-1. Returns the lines of each page, in order,
 * with the PDF string escapes undone. No dependency: the writer never compresses, and `pdfRaw` is kept to prove that (an `/Filter` would make the extract empty).
 */
export const pdfRaw = (bytes: Buffer | Uint8Array) => Buffer.from(bytes).toString("latin1");
export function pdfPages(bytes: Buffer | Uint8Array): string[][] {
  const raw = pdfRaw(bytes);
  expect(raw.startsWith("%PDF-"), "the body is a PDF").toBe(true);
  expect(raw, "the PDF is uncompressed, so its text can be read directly").not.toContain("/FlateDecode");
  const pages: string[][] = [];
  for (const m of raw.matchAll(/stream\n([\s\S]*?)\nendstream/g)) {
    const lines: string[] = [];
    for (const t of m[1]!.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)) lines.push(t[1]!.replace(/\\([()\\])/g, "$1"));
    pages.push(lines);
  }
  return pages;
}
export const pdfLines = (bytes: Buffer | Uint8Array) => pdfPages(bytes).flat();
/** The PDF's text as one string (lines joined by newlines). */
export const pdfText = (bytes: Buffer | Uint8Array) => pdfLines(bytes).join("\n");
/** `#rrggbb` as the PDF colour operands the writer prints (three decimals). */
export const pdfRgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => (v / 255).toFixed(3)).join(" ");
};
/** The project's chat channel messages (admin context). */
export async function projectChannelMessages(admin: APIRequestContext, projectId: string) {
  const detail = await json<{ stats: { channelId: string } }>(await admin.get(`projects/${projectId}`), "project");
  return json<{ body: string; type?: string }[]>(await admin.get(`chat/channels/${detail.stats.channelId}/messages`), "channel messages");
}

/**
 * Like 1c's openDoc, for a doc that holds read-only blocks (a snippet block renders its own `.doc-prose` with contenteditable="false", so the plain
 * `.doc-prose[contenteditable]` selector matches more than the editor). Waits for the one editable editor and the title.
 */
export async function openDocEditable(page: Page, id: string, title?: string): Promise<Locator> {
  await page.goto(`/docs/${id}`);
  const ed = page.locator('.doc-prose[contenteditable="true"]');
  await expect(ed).toBeVisible({ timeout: 30_000 });
  if (title) await expect(page.getByPlaceholder("Untitled")).toHaveValue(title);
  return ed;
}
