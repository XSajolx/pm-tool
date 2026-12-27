/**
 * Helpers shared by the phase 1c specs (docs editor). Not a spec file. Built on tests/1a/b-helpers.ts; nothing there changes.
 * The editor is a TipTap contentEditable: drive it with real keyboard input and read the saved doc back through the API.
 */
import { expect, request, type APIRequestContext, type Locator, type Page, type Response } from "@playwright/test";
import { io } from "socket.io-client";
import { API_URL } from "../../src/stack-env.js";
import { json, path } from "../1a/b-helpers.js";

export { json, path };

export type PmNode = { type?: string; attrs?: Record<string, any>; content?: PmNode[]; text?: string; marks?: { type: string; attrs?: Record<string, any> }[] };
export type Doc = {
  id: string;
  title: string;
  body: string;
  content: PmNode | null;
  updatedAt: string;
  parentId: string | null;
  projectId: string | null;
  icon: string | null;
  cover: string | null;
  settings: Record<string, any>;
  starred: boolean;
  links: { id: string; entityType: string; entityId: string }[];
  shareToken: string | null;
  createdBy: { id: string; name: string } | null;
  updatedBy: { id: string; name: string } | null;
  children: { id: string; title: string }[];
  parent: { id: string; title: string } | null;
  reviewStatus: "draft" | "in_review" | "approved";
  approverId: string | null;
  access?: string;
  accessUsers?: { id: string; name: string }[];
  accessRoles?: string[];
};

export const para = (...text: string[]): PmNode => ({ type: "paragraph", content: text.map((t) => ({ type: "text", text: t })) });
export const docOf = (...blocks: PmNode[]): PmNode => ({ type: "doc", content: blocks });
/** Flatten visible text of a PM tree, one line per block. */
export function textOf(n: PmNode): string {
  if (n.text) return n.text;
  const parts = (n.content ?? []).map(textOf);
  return parts.join(n.content?.some((c) => c.content || c.type === "paragraph") ? "\n" : "");
}
/** Every node of `type`, depth first. */
export function nodesOf(n: PmNode | null | undefined, type: string, out: PmNode[] = []): PmNode[] {
  if (!n) return out;
  if (n.type === type) out.push(n);
  for (const c of n.content ?? []) nodesOf(c, type, out);
  return out;
}

export async function createDoc(api: APIRequestContext, data: Record<string, unknown>): Promise<Doc> {
  return json<Doc>(await api.post("documents", { data }), "create doc");
}
export async function getDoc(api: APIRequestContext, id: string): Promise<Doc> {
  return json<Doc>(await api.get(`documents/${id}`), "get doc");
}
/** Create a doc whose body mirrors its content (what the editor sends). */
export async function makeDoc(api: APIRequestContext, title: string, content: PmNode | null, extra: Record<string, unknown> = {}): Promise<Doc> {
  return createDoc(api, { title, content, body: content ? textOf(content) : "", ...extra });
}

/** The doc PATCH the editor / title input sends. */
export const docPatch = (id: string) => path(`documents/${id}`, "PATCH");
/** The doc PATCH whose body carries editor content (title-only patches are skipped). */
export const contentPatch = (id: string) => (r: Response) => docPatch(id)(r) && r.request().postDataJSON()?.content !== undefined;

/** Open a doc and wait until the editor is editable and focused-ready. */
export async function openDoc(page: Page, id: string, title?: string): Promise<Locator> {
  await page.goto(`/docs/${id}`);
  const ed = editorOf(page);
  await expect(ed).toBeVisible({ timeout: 30_000 });
  if (title) await expect(page.getByPlaceholder("Untitled")).toHaveValue(title);
  return ed;
}
export const editorOf = (page: Page) => page.locator(".doc-prose[contenteditable]");
export const slashMenu = (page: Page) => page.getByRole("listbox");
export const headerStatus = (page: Page) => page.getByText(/^(Saving…|Edited .+ by .+)$/);

/** Click into the editor's last empty paragraph (end of doc) with the caret. */
export async function focusEnd(page: Page) {
  const ed = editorOf(page);
  await ed.click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
}
/** Org B / cross-org refusal: status 404 and message. */
export async function expectNotFound(res: Response | Awaited<ReturnType<APIRequestContext["get"]>>, message = "Document not found") {
  expect(res.status()).toBe(404);
  expect(await res.json()).toMatchObject({ message });
}
export const sameDoc = (a: Doc, b: Doc) => {
  expect(b.updatedAt).toBe(a.updatedAt);
  expect(b.content).toEqual(a.content);
  expect(b.title).toBe(a.title);
  expect(b.body).toBe(a.body);
  expect(b.parentId).toBe(a.parentId);
};

/* ---------------- what leaves the team: share link, client portal ---------------- */

export type Outside = { shareToken: string; portalToken: string; projectId: string };
/** Make `doc` reachable from outside the team: file it under a new project, mark it client-visible, enable the share link and invite "Mr. Kim" (no mail sent). */
export async function exposeDoc(api: APIRequestContext, doc: Doc, tag: string): Promise<Outside> {
  const project = await json<{ id: string }>(await api.post("projects", { data: { name: `Portal ${tag}` } }), "create project");
  await json(await api.patch(`documents/${doc.id}`, { data: { projectId: project.id, clientVisible: true } }), "file doc under project");
  const shared = await json<{ shareToken: string }>(await api.post(`documents/${doc.id}/share`), "enable share");
  const access = await json<{ link: string }>(await api.post("portal/access", { data: { email: `kim-${tag}@orbit-e2e.test`, name: "Mr. Kim", projectIds: [project.id], send: false } }), "portal access");
  return { shareToken: shared.shareToken, portalToken: access.link.split("/portal/")[1]!, projectId: project.id };
}
/** GET a public (token-credentialed) API path with no auth header. */
export async function publicGet(p: string) {
  const ctx = await request.newContext({ baseURL: `${API_URL}/` });
  try {
    const res = await ctx.get(p);
    return { status: res.status(), body: res.headers()["content-type"]?.includes("json") ? await res.json() : null, bytes: await res.body() };
  } finally {
    await ctx.dispose();
  }
}
/** Collect every native dialog (alert/confirm/prompt) the page opens, dismissing each. */
export function collectDialogs(page: Page): string[] {
  const seen: string[] = [];
  page.on("dialog", (d) => {
    seen.push(d.message());
    void d.dismiss();
  });
  return seen;
}

/** Open the client portal link, then the doc named `title` (a doc row is a button). Returns the rendered read-only doc. */
export async function openPortalDoc(page: Page, portalToken: string, title: string): Promise<Locator> {
  await gotoPublic(page, `/portal/${portalToken}`, (p) => p.getByRole("button", { name: title }));
  await page.getByRole("button", { name: title }).click();
  const doc = page.locator(".doc-prose");
  await expect(doc).toBeVisible();
  return doc;
}
/** Poll the saved doc until `ok` holds (autosave is debounced, so the API lags the keystrokes by up to ~1 s). */
export async function pollDoc(api: APIRequestContext, id: string, ok: (d: Doc) => boolean, message = "saved doc state") {
  await expect.poll(async () => ok(await getDoc(api, id)), { message, timeout: 15_000 }).toBe(true);
  return getDoc(api, id);
}
/** Home/End scroll the page on macOS; line start/end there is Cmd+Left/Right. */
const MAC = process.platform === "darwin";
/**
 * Move the caret to the end of its line. A key sent right after a click can beat the editor's own selection sync, so retry until the editor's selection
 * (read from the TipTap instance TipTap itself hangs on the DOM node) really is a caret at the end of its block.
 */
export async function lineEnd(page: Page) {
  await expect(async () => {
    await page.keyboard.press(MAC ? "Meta+ArrowRight" : "End");
    const atEnd = await page.evaluate(() => {
      const ed = (document.querySelector(".doc-prose[contenteditable]") as any).editor;
      const { empty, $from } = ed.state.selection;
      return empty && $from.parentOffset === $from.parent.content.size;
    });
    expect(atEnd).toBe(true);
  }).toPass();
}
/** Select the whole current line with the keyboard (retried the same way: the editor's selection must end up being exactly that block's text). */
export async function selectLine(page: Page) {
  await expect(async () => {
    await page.keyboard.press(MAC ? "Meta+ArrowLeft" : "Home");
    await page.keyboard.press(MAC ? "Shift+Meta+ArrowRight" : "Shift+End");
    const ok = await page.evaluate(() => {
      const ed = (document.querySelector(".doc-prose[contenteditable]") as any).editor;
      const { empty, $from, $to } = ed.state.selection;
      return !empty && $from.parent === $to.parent && $from.parentOffset === 0 && $to.parentOffset === $to.parent.content.size;
    });
    expect(ok).toBe(true);
  }).toPass();
}
export const selectedText = (page: Page) => page.evaluate(() => window.getSelection()!.toString());
export const bubbleSelect = (page: Page) => page.getByRole("combobox", { name: "Text style" });
/** All link marks in a saved doc: [text, href]. */
export function linksOf(c: PmNode | null): { text: string; href: string }[] {
  const out: { text: string; href: string }[] = [];
  const walk = (n: PmNode) => {
    for (const m of n.marks ?? []) if (m.type === "link") out.push({ text: n.text ?? "", href: String(m.attrs?.href ?? "") });
    for (const x of n.content ?? []) walk(x);
  };
  if (c) walk(c);
  return out;
}

/**
 * Listen for the "doc:changed" signal a viewer of `docId` would get (socket.io, same handshake as the web app). Waits until the join is acknowledged:
 * the server rejects a join that arrives before it has finished authenticating the socket, so the join is retried.
 */
export async function watchDocEvents(token: string, docId: string) {
  const socket = io(API_URL.replace(/\/api$/, ""), { auth: { token }, transports: ["websocket"] });
  const events: { docId: string; byUserId: string; updatedAt: string }[] = [];
  socket.on("doc:changed", (e) => events.push(e));
  await expect
    .poll(async () => (socket.connected ? ((await socket.timeout(3000).emitWithAck("doc:join", docId).catch(() => null)) as { joined?: string } | null)?.joined === docId : false), { message: "joined the doc room", timeout: 20_000 })
    .toBe(true);
  return { events, close: () => void socket.close() };
}

/**
 * Caret to the start of the doc. Clicks into the first block first: a click elsewhere followed at once by the
 * shortcut can lose the race with ProseMirror's own post-click selection sync, which puts the caret back where
 * the click landed (TC-8-01 then typed into the last paragraph, about 1 run in 10 under load).
 */
export async function docStart(page: Page) {
  const ed = editorOf(page);
  await ed.locator(":scope > *").first().click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowUp" : "Control+Home");
  await expect
    .poll(() => page.evaluate(() => {
      const first = document.querySelector(".doc-prose[contenteditable]")?.firstElementChild;
      const at = window.getSelection()?.anchorNode;
      return !!first && !!at && first.contains(at);
    }), { message: "the caret is in the doc's first block" })
    .toBe(true);
}
export const emptyPara = (): PmNode => ({ type: "paragraph" });
export const taskList = (...items: { text: string; checked?: boolean }[]): PmNode => ({
  type: "taskList",
  content: items.map((i) => ({ type: "taskItem", attrs: { checked: Boolean(i.checked) }, content: [para(i.text)] })),
});
export const checkedOf = (c: PmNode | null) => nodesOf(c, "taskItem").map((i) => Boolean(i.attrs?.checked));
/** Visible sign that a refused save was reported to the user (an alert/status, or text naming the refusal). */
export const refusalShown = (page: Page) => page.getByRole("alert").or(page.getByText(/requires role|couldn.?t save|could not save|not saved|read-only|read only|permission/i));

export const table = (rows: string[][], header = true): PmNode => ({
  type: "table",
  content: rows.map((r, i) => ({ type: "tableRow", content: r.map((t) => ({ type: header && i === 0 ? "tableHeader" : "tableCell", content: [para(t)] })) })),
});
/** Text grid of the first table in a saved doc. */
export const gridOf = (c: PmNode | null) => nodesOf(c, "table")[0]?.content?.map((r) => (r.content ?? []).map((cell) => textOf(cell))) ?? [];
export const callout = (variant: string, ...lines: string[]): PmNode => ({ type: "callout", attrs: { variant }, content: lines.map((l) => para(l)) });
/** Does the browser selection sit inside an element matching `css`? */
export const caretIn = (page: Page, css: string) => page.evaluate((sel) => !!window.getSelection()!.anchorNode && !!(window.getSelection()!.anchorNode as Node).parentElement?.closest(sel), css);

/** What an anonymous page saw (API answers, failed requests, page errors): attached to the error of a public-page assertion so a failure explains itself. */
export function watchPage(page: Page): () => string {
  const log: string[] = [];
  page.on("response", (r) => {
    if (r.url().includes("/api/")) log.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
  });
  page.on("requestfailed", (r) => log.push(`FAILED ${r.url().slice(0, 100)} ${r.failure()?.errorText}`));
  page.on("pageerror", (e) => log.push(`PAGEERROR ${e.message.slice(0, 200)}`));
  page.on("console", (m) => { if (["error", "warning"].includes(m.type()) || /optimiz|reload/i.test(m.text())) log.push(`CONSOLE ${m.type()} ${m.text().slice(0, 200)}`); });
  page.on("response", (r) => { if (r.status() >= 400) log.push(`HTTP ${r.status()} ${r.url().slice(0, 140)}`); });
  page.on("framenavigated", (f) => log.push(`NAV ${f.url().slice(0, 100)}`));
  const pending = new Set<string>();
  page.on("request", (r) => pending.add(r.url()));
  page.on("requestfinished", (r) => pending.delete(r.url()));
  page.on("requestfailed", (r) => pending.delete(r.url()));
  return () => `${log.join("\n")}\nPENDING: ${[...pending].map((u) => u.slice(0, 120)).join(" | ")}`;
}

/**
 * Open a public (token) page and wait for `ready`. In the full run the first load of a public route sometimes stays on "Loading…" although its API call answered 200
 * (seen only next to the 1b specs, never alone, no console or page error): reload up to three times before giving up, and say what the page saw if it never settles.
 */
export async function gotoPublic(page: Page, url: string, ready: (p: Page) => Locator) {
  const seen = watchPage(page);
  await page.goto(url);
  for (let attempt = 1; ; attempt++) {
    try {
      await expect(ready(page)).toBeVisible({ timeout: 15_000 });
      return;
    } catch (e) {
      if (attempt === 3) throw new Error(`${(e as Error).message}\n--- what the public page saw ---\n${seen()}\n--- body ---\n${(await page.locator("body").innerText().catch(() => "?")).slice(0, 400)}`);
      await page.reload();
    }
  }
}

/* ---------------- batch 6b: code blocks, uploads, mentions, comments, search, access, stars ---------------- */
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type { Browser } from "@playwright/test";
import { E2E_DIR, WEB_URL } from "../../src/stack-env.js";
import { uiSignIn, fresh, tokenFor, bearer, apiSignIn, rename } from "../1a/auth-helpers.js";
import { ctxFor } from "../1a/b-helpers.js";

export const MESSAGE_403_ROLE = "Requires role: owner or admin or member";
export const codeBlock = (text: string, language: string | null = null): PmNode => ({ type: "codeBlock", attrs: { language }, content: text ? [{ type: "text", text }] : undefined });

/** A real, valid RGB PNG of about `approxBytes` (random pixels do not compress, so the file size is predictable). */
export function pngBytes(approxBytes = 400_000): Buffer {
  const side = Math.ceil(Math.sqrt(approxBytes / 3));
  const raw = Buffer.alloc((1 + side * 3) * side);
  for (let y = 0; y < side; y++) randomBytes(side * 3).copy(raw, y * (1 + side * 3) + 1); // filter byte 0 + random pixels
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(side, 0);
  ihdr.writeUInt32BE(side, 4);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 0 })), chunk("IEND", Buffer.alloc(0))]);
}
/** Drop `file` on the centre of `target` the way the browser does for a file dragged in from the desktop (a DataTransfer built in the page). */
export async function dropFile(target: Locator, file: { name: string; mime: string; bytes: Buffer }) {
  await target.evaluate(
    (el, f) => {
      const bytes = Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], f.name, { type: f.mime }));
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }));
    },
    { name: file.name, mime: file.mime, b64: file.bytes.toString("base64") },
  );
}
/** Where the local API keeps uploaded bytes: <UPLOAD_DIR>/<orgId>/docs/<docId>/ (playwright.config.ts sets UPLOAD_DIR). */
export const uploadPrefix = (orgId: string, docId: string) => join(E2E_DIR, ".uploads", orgId, "docs", docId);
export const filesUnder = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);

export type Notice = { id: string; verb: string; title: string; category: string; entityId: string; data: { documentId?: string } | null; organizationId: string; triggeredBy: { name: string } | null };
/** The caller's inbox (all tabs but "cleared"), in the org of the API context. */
export async function inboxOf(api: APIRequestContext): Promise<Notice[]> {
  return json<Notice[]>(await api.get("notifications"), "inbox");
}
export const noticesFor = (list: Notice[], docId: string, verb?: string) => list.filter((n) => (n.data?.documentId === docId || n.entityId === docId) && (!verb || n.verb === verb));

/** A project made through the API (admin context). `members` are added, with a role when given. Names need not be unique. */
export async function mkProject(api: APIRequestContext, name: string, members: { id: string; role?: "lead" | "contributor" | "viewer" }[] = []) {
  const p = await json<{ id: string; name: string }>(await api.post("projects", { data: { name } }), "create project");
  for (const m of members) {
    await json(await api.post(`projects/${p.id}/members`, { data: { userIds: [m.id] } }), "add project member");
    if (m.role) await json(await api.patch(`projects/${p.id}/members/${m.id}/role`, { data: { role: m.role } }), "set project role");
  }
  return p;
}
/** Org A API context for a persona's token but another org header (a member of org A probing org B). */
export async function asInOrg(email: string, password: string, orgId: string) {
  const r = await apiSignIn(email, password);
  if (!r.token) throw new Error(`sign-in failed (HTTP ${r.status})`);
  return bearer(r.token, orgId);
}
/** A throwaway user of `orgId` with an API context and a signed-in browser page (for cases that need an empty inbox / stars / visits of their own). */
export async function signedInFresh(browser: Browser, orgId: string, role: "owner" | "admin" | "member" | "guest", name: string) {
  const acct = await fresh(orgId, role);
  await rename(acct.id, name);
  const api = await ctxFor(acct, orgId);
  const context = await browser.newContext({ baseURL: WEB_URL });
  const page = await context.newPage();
  await uiSignIn(page, acct.email, acct.password);
  return { acct, api, page, context };
}
export { tokenFor, ctxFor, bearer, fresh, rename };

/** Listen for the live "notification:new" pushes the server sends to one user's personal room (same handshake as the web app). `flush()` returns once everything the server sent before it has arrived. */
export async function watchPushes(token: string) {
  const socket = io(API_URL.replace(/\/api$/, ""), { auth: { token }, transports: ["websocket"] });
  const pushes: Notice[] = [];
  socket.on("notification:new", (n) => pushes.push(n));
  const roundTrip = async () => ((await socket.timeout(3000).emitWithAck("doc:join", crypto.randomUUID()).catch(() => null)) as { joined?: string } | null)?.joined;
  await expect.poll(async () => (socket.connected ? Boolean(await roundTrip()) : false), { message: "socket authenticated", timeout: 20_000 }).toBe(true);
  return { pushes, flush: roundTrip, close: () => void socket.close() };
}
