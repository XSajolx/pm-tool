import type { Locator, Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { workspace, signedIn } from "../1b/helpers.js";
import {
  MESSAGE_403_ADMIN,
  MESSAGE_403_ROLE,
  anonymous,
  contentPatch,
  ctxFor,
  docOf,
  editorOf,
  emptyPara,
  openDocEditable,
  expectNotFound,
  focusEnd,
  fresh,
  getDoc,
  gotoPublic,
  json,
  makeDoc,
  nodesOf,
  openDoc,
  para,
  path,
  pdfLines,
  pollDoc,
  publicGet,
  recordApi,
  selectedText,
  slashMenu,
  textOf,
  type PmNode,
} from "./helpers.js";

type Snippet = { id: string; name: string; content: PmNode | null; body: string; updatedAt: string };
const snippetBlock = (snippetId: string): PmNode => ({ type: "snippetBlock", attrs: { snippetId } });
const heading = (text: string, level = 2): PmNode => ({ type: "heading", attrs: { level }, content: [{ type: "text", text }] });
const mk = async (api: Awaited<ReturnType<typeof ctxFor>>, name: string, ...paragraphs: string[]) =>
  json<Snippet>(await api.post("snippets", { data: { name, content: docOf(...paragraphs.map((t) => para(t))) } }), "create snippet");

/** Click the right-hand empty space of a block so the caret lands at the end of its text (no keystroke). */
async function clickEndOf(block: Locator) {
  const box = (await block.boundingBox())!;
  await block.click({ position: { x: Math.max(box.width - 4, 1), y: box.height / 2 } });
}

test("TC-66-01 Create a snippet in Settings", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace with an admin renamed Mina stands in for Org A and its snippet library (shared state: the case needs no snippet named 'Payment terms'); two snippets named 'Alpha terms' and 'Zulu terms' make the alphabetical order visible. 'Add snippet' seeds the new snippet with the paragraph 'Write the reusable text here…': the two paragraphs are typed after it (caret at the end of that paragraph, Enter between them), so the first saved paragraph starts with the seed text; POST /snippets answers 201 as the case says");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Snippet workspace", "Sakif");
  const { acct, api: mina } = await ws.add("admin", "Mina");
  await mk(mina, "Alpha terms", "a");
  await mk(mina, "Zulu terms", "z");
  const before = await json<Snippet[]>(await mina.get("snippets"), "snippets before");
  expect(before.map((s) => s.name)).toEqual(["Alpha terms", "Zulu terms"]);

  const { page, ctx } = await signedIn(browser, acct);
  // 1: Settings > Snippets
  await page.goto("/settings?section=snippets");
  await expect(page.getByRole("heading", { name: "Snippets", exact: true })).toBeVisible();
  // 2: name + Add snippet
  await page.getByPlaceholder("New snippet, e.g. Payment terms").fill("Payment terms");
  const created = page.waitForResponse(path("snippets", "POST"));
  await page.getByRole("button", { name: "Add snippet", exact: true }).click();
  expect((await created).status()).toBe(201);
  const rows = page.locator("li").filter({ has: page.getByRole("button", { name: "Delete" }) });
  await expect(rows).toHaveCount(3);
  const nameOf = (i: number) => rows.nth(i).getByRole("textbox").first(); // the name is an inline input
  await expect(nameOf(0)).toHaveValue("Alpha terms"); // alphabetical: Alpha, Payment, Zulu
  await expect(nameOf(1)).toHaveValue("Payment terms");
  await expect(nameOf(2)).toHaveValue("Zulu terms");
  // 3: two paragraphs in the inline editor (opened on creation)
  const ed = editorOf(page);
  await expect(ed).toBeVisible();
  const P1 = "Invoices are due within 30 days.";
  const P2 = "Late payments accrue 1.5% a month.";
  await clickEndOf(ed.locator("p").first());
  const saved = page.waitForResponse((r) => new URL(r.url()).pathname.startsWith("/api/snippets/") && r.request().method() === "PATCH" && r.request().postDataJSON()?.content !== undefined);
  await page.keyboard.type(P1);
  await page.keyboard.press("Enter");
  await page.keyboard.type(P2);
  // the last autosave carries both paragraphs
  await expect.poll(async () => (await json<Snippet[]>(await mina.get("snippets"), "snippets")).find((s) => s.name === "Payment terms")?.body ?? "", { timeout: 15_000 }).toContain(P2);
  expect((await saved).status()).toBe(200);
  // 4: reload; content persists
  await page.reload();
  await expect(page.getByRole("heading", { name: "Snippets", exact: true })).toBeVisible();
  const row = rows.nth(1);
  await expect(row.getByRole("textbox").first()).toHaveValue("Payment terms");
  await row.getByRole("button", { name: "▸" }).click();
  await expect(editorOf(page).locator("p")).toHaveText([`Write the reusable text here…${P1}`, P2]);
  // GET /snippets: name, content, body (plain text), updatedAt
  const list = await json<Snippet[]>(await mina.get("snippets"), "snippets after");
  expect(list.map((s) => s.name)).toEqual(["Alpha terms", "Payment terms", "Zulu terms"]);
  const mine = list.find((s) => s.name === "Payment terms")!;
  expect(Object.keys(mine).sort()).toEqual(["body", "content", "id", "name", "updatedAt"]);
  expect(mine.body).toBe(`Write the reusable text here…${P1}\n${P2}`);
  expect((mine.content as PmNode).content!.map((n) => textOf(n))).toEqual([`Write the reusable text here…${P1}`, P2]);
  expect(Number.isNaN(Date.parse(mine.updatedAt))).toBe(false);
  await ctx.close();
});

test("TC-66-02 Insert a snippet with the slash menu", async ({ as, api, baseline }) => {
  test.slow();
  const mina = await api("mina");
  const rafi = await api("rafi");
  const tag = Date.now().toString(36);
  const name = `Payment terms ${tag}`;
  const TEXT = `Net 30 days ${tag}`;
  const snippet = await mk(mina, name, TEXT);
  const doc = await makeDoc(rafi, `Slash snippet ${tag}`, docOf(para("Intro"), emptyPara()), { body: "Intro" });
  expect(baseline.people.rafi.role).toBe("member");

  const page = await as("rafi");
  await openDocEditable(page, doc.id, doc.title);
  await focusEnd(page);
  // 1: "/snippet", Enter
  await page.keyboard.type("/snippet");
  await expect(slashMenu(page)).toBeVisible();
  await page.keyboard.press("Enter");
  // 2: the picker block: choose the snippet
  const block = page.locator(".snippet-block");
  await expect(block.getByText("⟲ Insert snippet")).toBeVisible();
  const saved = page.waitForResponse((r) => contentPatchWith(r, doc.id));
  await block.getByRole("combobox").selectOption({ label: name });
  await expect(block.getByText(`⟲ ${name} · synced`)).toBeVisible();
  await expect(block.getByText(TEXT)).toBeVisible();
  await expect(block.locator("[contenteditable=true]")).toHaveCount(0); // rendered read-only
  // 3: autosave, reload
  expect((await saved).status()).toBe(200);
  const stored = await pollDoc(rafi, doc.id, (d) => nodesOf(d.content, "snippetBlock").length === 1);
  expect(nodesOf(stored.content, "snippetBlock")[0]!.attrs).toEqual({ snippetId: snippet.id });
  await page.reload();
  const again = page.locator(".snippet-block");
  await expect(again.getByText(`⟲ ${name} · synced`)).toBeVisible();
  await expect(again.getByText(TEXT)).toBeVisible();
  await expect(page.locator(".snippet-block")).toHaveCount(1);
});
const contentPatchWith = (r: { url(): string; request(): { method(): string; postDataJSON(): any } }, docId: string) =>
  new URL(r.url()).pathname === `/api/documents/${docId}` && r.request().method() === "PATCH" && JSON.stringify(r.request().postDataJSON()?.content ?? "").includes("snippetId\":\"") && !JSON.stringify(r.request().postDataJSON()?.content).includes('"snippetId":null');

test("TC-66-04 Editing a snippet updates every doc that embeds it", async ({ browser, baseline, caseDrift, finding }) => {
  finding("A doc that is already open does not pick up an edited snippet: after more than 10 s and repeated tab focus/visibility events D2 still shows the old snippet text; only a fresh load (D1, or a reload of D2) shows the new text. The app's QueryClient sets refetchOnWindowFocus: false (apps/web/src/main.tsx:387) and SnippetBlock's query (apps/web/src/components/doc/SnippetBlock.tsx) only sets staleTime 10 s, so nothing refetches it on focus. The other clauses (D1 fresh, no PATCH on either doc, updatedAt unchanged) hold.");
  caseDrift("a throwaway workspace with an admin renamed Mina; the snippet holds one single-word paragraph so changing S's text is a double-click on that word and typing the new one; \"focus the tab\" is a second tab taking and giving back the front plus focus/visibilitychange events, repeated until the new text shows or 35 s have passed (no fixed wait)");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Snippet sync workspace", "Sakif");
  const { acct, api: mina } = await ws.add("admin", "Mina");
  const tag = Date.now().toString(36);
  const OLD = `Oldword${tag}`;
  const NEW = `Newword${tag}`;
  const S = await mk(mina, "Payment terms", OLD);
  const embed = docOf(para("Before"), snippetBlock(S.id), para("After"));
  const d1 = await makeDoc(mina, `Sync one ${tag}`, embed);
  const d2 = await makeDoc(mina, `Sync two ${tag}`, embed);
  const before = { d1: (await getDoc(mina, d1.id)).updatedAt, d2: (await getDoc(mina, d2.id)).updatedAt };

  const { page: reader, ctx } = await signedIn(browser, acct);
  const readerCalls = recordApi(reader);
  // D2 is already open (and loaded the old text) before the change
  await openDocEditable(reader, d2.id, d2.title);
  await expect(reader.locator(".snippet-block").getByText(OLD)).toBeVisible();
  const other = await ctx.newPage();
  const otherCalls = recordApi(other);

  // 1: Mina changes S's text in Settings
  await other.bringToFront(); // a background tab keeps no text selection
  await other.goto("/settings?section=snippets");
  await other.getByRole("button", { name: "▸" }).click(); // the workspace has the one snippet
  const ed = editorOf(other);
  await expect(ed.getByText(OLD)).toBeVisible();
  // the first double click on a not yet focused snippet editor selects nothing (focus re-renders it); repeat until the word is selected
  await expect(async () => {
    await ed.getByText(OLD, { exact: true }).dblclick();
    expect(await selectedText(other)).toBe(OLD);
  }).toPass();
  const saved = other.waitForResponse((r) => new URL(r.url()).pathname === `/api/snippets/${S.id}` && r.request().method() === "PATCH");
  await other.keyboard.type(NEW);
  expect((await saved).status()).toBe(200);
  expect((await json<Snippet>(await mina.get(`snippets/${S.id}`), "snippet")).body).toBe(NEW);

  // 2a: D1, fresh load
  await openDocEditable(other, d1.id, d1.title);
  await expect(other.locator(".snippet-block").getByText(NEW)).toBeVisible();
  await expect(other.locator(".snippet-block").getByText(OLD)).toHaveCount(0);
  // 2b: D2, already open: more than 10 s after it loaded (the snippet query's stale time), focus the tab until it refetches
  let d2Refreshed = true;
  const focusUntilNew = async () => {
    await other.bringToFront();
    await reader.bringToFront();
    await reader.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("visibilitychange"));
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    });
    await expect(reader.locator(".snippet-block").getByText(NEW)).toBeVisible({ timeout: 1500 });
  };
  await expect(async () => focusUntilNew()).toPass({ timeout: 35_000 }).catch(() => {
    d2Refreshed = false;
  });
  expect.soft(d2Refreshed, "the already-open D2 shows the new snippet text after the tab is focused again (>10 s)").toBe(true);
  if (!d2Refreshed) {
    await expect(reader.locator(".snippet-block").getByText(OLD), "observation: D2 still shows the old text").toBeVisible();
    await reader.reload(); // control: the new text is there for a fresh load of the same doc
    await expect(reader.locator(".snippet-block").getByText(NEW)).toBeVisible();
  }

  // neither doc was written
  const after = { d1: (await getDoc(mina, d1.id)).updatedAt, d2: (await getDoc(mina, d2.id)).updatedAt };
  expect(after).toEqual(before);
  expect(readerCalls.filter((c) => c.method === "PATCH" && c.path.startsWith("/api/documents/"))).toEqual([]);
  expect(otherCalls.filter((c) => c.method === "PATCH" && c.path.startsWith("/api/documents/"))).toEqual([]);
  // control: the page does watch the API (the snippet PATCH was seen on the settings tab)
  expect(otherCalls.some((c) => c.method === "PATCH" && c.path === `/api/snippets/${S.id}`)).toBe(true);
  await ctx.close();
});

test("TC-66-07 Share link and PDF expand snippets inline", async ({ api, browser, caseDrift }) => {
  caseDrift("the doc and snippet are tagged throwaways in Org A; the PDF is read from the public endpoint named in step 3");
  test.slow();
  const mina = await api("mina");
  const tag = Date.now().toString(36);
  const P1 = `Snippet para one ${tag}`;
  const P2 = `Snippet para two ${tag}`;
  const H1 = `Heading one ${tag}`;
  const H2 = `Heading two ${tag}`;
  const S = await mk(mina, `Terms ${tag}`, P1, P2);
  const doc = await makeDoc(mina, `Expand ${tag}`, docOf(heading(H1), snippetBlock(S.id), heading(H2)), { body: `${H1}\n${H2}` });
  const { shareToken } = await json<{ shareToken: string }>(await mina.post(`documents/${doc.id}/share`), "share");
  expect(nodesOf((await getDoc(mina, doc.id)).content, "snippetBlock")).toHaveLength(1); // control: the team's copy keeps the reference

  // 1: the JSON, in order
  const pub = await publicGet(`public/docs/${shareToken}`);
  expect(pub.status).toBe(200);
  expect((pub.body.content as PmNode).content!.map((n) => [n.type, textOf(n)])).toEqual([["heading", H1], ["paragraph", P1], ["paragraph", P2], ["heading", H2]]);
  expect(nodesOf(pub.body.content, "snippetBlock")).toEqual([]);
  expect(JSON.stringify(pub.body)).not.toContain("snippetBlock");
  // 2: the page
  const anon = await anonymous(browser);
  await gotoPublic(anon.page, `/d/${shareToken}`, (p) => p.getByRole("heading", { name: doc.title }));
  await expect(anon.page.locator(".doc-prose").locator("h2, p")).toHaveText([H1, P1, P2, H2]);
  await expect(anon.page.locator(".snippet-block")).toHaveCount(0);
  await anon.ctx.close();
  // 3: the PDF text, in order
  const pdf = await publicGet(`public/docs/${shareToken}/pdf`);
  expect(pdf.status).toBe(200);
  const lines = pdfLines(pdf.bytes);
  const at = [H1, P1, P2, H2].map((t) => lines.findIndex((l) => l.includes(t)));
  expect(at.every((i) => i >= 0), `all four in the PDF: ${JSON.stringify(at)}`).toBe(true);
  expect([...at].sort((a, b) => a - b), "in document order").toEqual(at);
});

test("TC-66-08 Role gates on snippet endpoints", async ({ api }) => {
  const nadia = await api("nadia");
  const rafi = await api("rafi");
  const mina = await api("mina");
  const tag = Date.now().toString(36);
  const S = await mk(mina, `Gate ${tag}`, "original");
  const names = async () => (await json<Snippet[]>(await mina.get("snippets"), "snippets")).map((s) => s.name);
  const before = await names();

  // 1: Nadia (guest): POST 403, PATCH 403, GET 200
  const nPost = await nadia.post("snippets", { data: { name: `x ${tag}` } });
  expect(nPost.status()).toBe(403);
  expect(await nPost.json()).toMatchObject({ message: MESSAGE_403_ROLE });
  const nPatch = await nadia.patch(`snippets/${S.id}`, { data: { name: `hacked ${tag}` } });
  expect(nPatch.status()).toBe(403);
  expect(await nPatch.json()).toMatchObject({ message: MESSAGE_403_ROLE });
  const nGet = await nadia.get("snippets");
  expect(nGet.status()).toBe(200);
  expect(((await nGet.json()) as Snippet[]).map((s) => s.name)).toContain(`Gate ${tag}`); // control: the read really returns the library
  expect(await names()).toEqual(before); // nothing changed
  expect((await json<Snippet>(await mina.get(`snippets/${S.id}`), "snippet")).name).toBe(`Gate ${tag}`);

  // 2: Rafi (member): POST 201, PATCH 200, DELETE 403
  const rPost = await rafi.post("snippets", { data: { name: `Rafi ${tag}`, content: docOf(para("r")) } });
  expect(rPost.status()).toBe(201);
  const mine = (await rPost.json()) as Snippet;
  const rPatch = await rafi.patch(`snippets/${mine.id}`, { data: { name: `Rafi edited ${tag}` } });
  expect(rPatch.status()).toBe(200);
  expect(((await rPatch.json()) as Snippet).name).toBe(`Rafi edited ${tag}`);
  const rDelete = await rafi.delete(`snippets/${mine.id}`);
  expect(rDelete.status()).toBe(403);
  expect(await rDelete.json()).toMatchObject({ message: MESSAGE_403_ADMIN });
  expect(await names(), "still there after the refused delete").toContain(`Rafi edited ${tag}`);

  // 3: Mina (admin): DELETE 200
  const mDelete = await mina.delete(`snippets/${mine.id}`);
  expect(mDelete.status()).toBe(200);
  expect(await names()).not.toContain(`Rafi edited ${tag}`);
  expect((await mina.get(`snippets/${mine.id}`)).status()).toBe(404);
});

test("TC-66-09 Snippets are organisation-scoped", async ({ as, api, browser, baseline }) => {
  test.slow();
  const sajol = await api("sajol");
  const bAdmin = await ctxFor(await fresh(baseline.orgB.id, "admin"), baseline.orgB.id);
  const tag = Date.now().toString(36);
  const SECRET_B = `Org B confidential terms ${tag}`;
  const A_TEXT = `Org A shared terms ${tag}`;
  const sB = await mk(bAdmin, `B snippet ${tag}`, SECRET_B);
  const sA = await mk(sajol, `A snippet ${tag}`, A_TEXT);

  // 1: direct access to S_B as Sajol
  await expectNotFound(await sajol.get(`snippets/${sB.id}`), "Snippet not found");
  await expectNotFound(await sajol.patch(`snippets/${sB.id}`, { data: { name: "taken over" } }), "Snippet not found");
  // 2: the list
  const names = (await json<Snippet[]>(await sajol.get("snippets"), "list")).map((s) => s.id);
  expect(names).toContain(sA.id); // control
  expect(names).not.toContain(sB.id);
  expect((await json<Snippet>(await bAdmin.get(`snippets/${sB.id}`), "B view")).name, "Org B's snippet is untouched").toBe(`B snippet ${tag}`);

  // the Org A doc, hand-edited to embed S_B (and S_A as the control)
  const doc = await makeDoc(sajol, `Foreign snippet ${tag}`, docOf(para("Lead"), snippetBlock(sB.id), snippetBlock(sA.id)), { body: "Lead" });
  expect(nodesOf((await getDoc(sajol, doc.id)).content, "snippetBlock").map((n) => n.attrs?.snippetId)).toEqual([sB.id, sA.id]);

  // 3: open it
  const page = await as("sajol");
  await openDocEditable(page, doc.id, doc.title);
  await expect(page.locator(".snippet-block").getByText("⟲ Snippet no longer exists")).toBeVisible();
  await expect(page.locator(".snippet-block").getByText(`⟲ A snippet ${tag} · synced`)).toBeVisible(); // control: Org A's own snippet shows
  await expect(page.locator("body")).not.toContainText(SECRET_B);

  // 4: share it; the public view
  const { shareToken } = await json<{ shareToken: string }>(await sajol.post(`documents/${doc.id}/share`), "share");
  const pub = await publicGet(`public/docs/${shareToken}`);
  expect(pub.status).toBe(200);
  expect(JSON.stringify(pub.body)).not.toContain(SECRET_B);
  expect((pub.body.content as PmNode).content!.map((n) => textOf(n))).toEqual(["Lead", A_TEXT]); // the foreign block expands to nothing, Org A's own to its text
  expect(nodesOf(pub.body.content, "snippetBlock")).toEqual([]);
  const anon = await anonymous(browser);
  await gotoPublic(anon.page, `/d/${shareToken}`, (p) => p.getByRole("heading", { name: doc.title }));
  await expect(anon.page.getByText(A_TEXT)).toBeVisible();
  await expect(anon.page.locator("body")).not.toContainText(SECRET_B);
  await anon.ctx.close();
});
