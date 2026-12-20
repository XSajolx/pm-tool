import { test, expect } from "../../src/fixtures.js";
import { WEB_URL } from "../../src/stack-env.js";
import { fresh, tokenFor } from "../1a/auth-helpers.js";
import { ctxFor } from "../1a/b-helpers.js";
import { bubbleSelect, lineEnd, collectDialogs, contentPatch, docOf, editorOf, exposeDoc, expectNotFound, getDoc, json, linksOf, makeDoc, nodesOf, openDoc, openPortalDoc, para, pollDoc, publicGet, sameDoc, selectLine, selectedText, textOf, watchDocEvents, gotoPublic, type PmNode } from "./helpers.js";

const MESSAGE_403 = "Requires role: owner or admin or member";
const code = (text: string): PmNode => ({ type: "codeBlock", content: [{ type: "text", text }] });

test("TC-4-01 Bubble bar shows on non-empty selection and never inside a code block", async ({ as, api }) => {
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Bubble bar ${Date.now()}`, docOf(para("alpha beta gamma"), code("const x = 1")));
  const page = await as("sajol");
  const ed = await openDoc(page, doc.id);
  const bar = bubbleSelect(page);
  const p = ed.getByText("alpha beta gamma");

  // 1: caret only, no bar
  await p.click();
  expect(await selectedText(page)).toBe("");
  await expect(bar).toBeHidden();

  // 2: drag across the three words
  const box = (await p.boundingBox())!;
  await page.mouse.move(box.x + 1, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width + 40, box.y + box.height / 2, { steps: 6 });
  await page.mouse.up();
  expect(await selectedText(page)).toBe("alpha beta gamma");
  await expect(bar).toBeVisible();
  for (const title of ["Bold (Ctrl+B)", "Italic (Ctrl+I)", "Underline (Ctrl+U)", "Strikethrough", "Inline code", "Highlight", "Link", "Align left", "Align centre", "Align right"]) {
    await expect(page.getByTitle(title, { exact: true })).toBeVisible();
  }
  await expect(page.getByTitle("Text colour").getByRole("button")).toHaveCount(8);
  for (const name of ["✓ Task", "⟲ Snippet", "💬 Comment"]) await expect(page.getByRole("button", { name })).toBeVisible();
  await expect(bar.locator("option")).toHaveText(["Text", "Heading 1", "Heading 2", "Heading 3"]);

  // 3: select inside the code block -> the bar that was just visible goes away (a real transition, not an absent bar)
  const codeBox = (await ed.getByText("const x = 1").boundingBox())!;
  await page.mouse.move(codeBox.x + 1, codeBox.y + codeBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(codeBox.x + codeBox.width + 20, codeBox.y + codeBox.height / 2, { steps: 6 });
  await page.mouse.up();
  expect(await selectedText(page)).toContain("const x = 1");
  await expect(bar).toBeHidden();

  // 4: select again (bar back), then collapse the selection by clicking elsewhere
  await p.dblclick();
  await expect(bar).toBeVisible();
  await page.keyboard.press("Escape");
  await p.click({ position: { x: 5, y: 5 } });
  expect(await selectedText(page)).toBe("");
  await expect(bar).toBeHidden();
});

test("TC-4-02 Inline marks toggle on and off with active state", async ({ as, api, finding }) => {
  finding("Clicking <> after B/I/U/S strips those marks (TipTap's Code mark excludes every other mark; DocEditor.tsx uses StarterKit's Code unchanged), and H then does nothing on code text, so the six marks cannot all be applied to one selection as the case expects. Each mark does work on its own (checked on a second line)");
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Inline marks ${Date.now()}`, docOf(para("launch on 3 Oct"), para("isolated")));
  const page = await as("sajol");
  const ed = await openDoc(page, doc.id);
  const marks = [
    { title: "Bold (Ctrl+B)", tag: "strong", json: "bold" },
    { title: "Italic (Ctrl+I)", tag: "em", json: "italic" },
    { title: "Underline (Ctrl+U)", tag: "u", json: "underline" },
    { title: "Strikethrough", tag: "s", json: "strike" },
    { title: "Inline code", tag: "code", json: "code" },
    { title: "Highlight", tag: "mark", json: "highlight" },
  ];
  // no aria-pressed on the buttons: the active class is the only active-state signal
  const isActive = (title: string) => page.getByTitle(title, { exact: true }).evaluate((b) => b.classList.contains("bubble-btn-active"));
  const marked = (tag: string, line: string) => ed.locator(tag).filter({ hasText: line }).count();

  await ed.getByText("launch on 3 Oct").click();
  await selectLine(page);
  await expect(bubbleSelect(page)).toBeVisible();
  for (const m of marks) {
    await page.getByTitle(m.title, { exact: true }).click();
    expect.soft(await marked(m.tag, "launch on 3 Oct"), `${m.json} applied to the selection`).toBe(1);
    expect.soft(await isActive(m.title), `${m.json} button active`).toBe(true);
  }
  // highlight colour and inline-code look (on the line alone, whatever else is stacked)
  const codeStyle = await ed.locator("code").first().evaluate((e) => ({ f: getComputedStyle(e).fontFamily, bg: getComputedStyle(e).backgroundColor }));
  expect.soft(codeStyle.f).toMatch(/mono|courier/i);
  expect.soft(codeStyle.bg).not.toBe("rgba(0, 0, 0, 0)");
  const markBg = (await ed.locator("mark").count()) ? await ed.locator("mark").first().evaluate((e) => getComputedStyle(e).backgroundColor) : "no <mark> rendered";
  expect.soft(markBg, "highlight colour").toBe("rgb(254, 240, 138)");

  const stored = await pollDoc(sajol, doc.id, (d) => /"type":"code"/.test(JSON.stringify(d.content)), "marks stored");
  const types = new Set(nodesOf(stored.content, "text").flatMap((t) => (t.marks ?? []).map((m) => m.type)));
  for (const m of marks) expect.soft(types.has(m.json), `${m.json} mark in content JSON`).toBe(true);
  expect(stored.body.split("\n")[0]).toBe("launch on 3 Oct");

  // click each button again: its mark and active style go away
  for (const m of marks) {
    await page.getByTitle(m.title, { exact: true }).click();
    expect.soft(await marked(m.tag, "launch on 3 Oct"), `${m.json} removed by second click`).toBe(0);
    expect.soft(await isActive(m.title), `${m.json} button inactive after second click`).toBe(false);
  }

  // Control on the second line: each mark on its own applies and clears, so the failures above are about stacking with <>, not the buttons.
  await ed.getByText("isolated").click();
  await selectLine(page);
  for (const m of marks) {
    const btn = page.getByTitle(m.title, { exact: true });
    await btn.click();
    await expect(ed.locator(m.tag).filter({ hasText: "isolated" })).toHaveCount(1);
    expect(await isActive(m.title)).toBe(true);
    await btn.click();
    await expect(ed.locator(m.tag).filter({ hasText: "isolated" })).toHaveCount(0);
    expect(await isActive(m.title)).toBe(false);
  }
});

test("TC-4-05 Add, edit and remove a link; default protocol https", async ({ as, api, finding }) => {
  test.slow(); // several browser contexts and a doc round-trip each; the full 1a+1b+1c run keeps four workers busy
  finding("Typing a scheme-less address (dotbox.kr/brief) and pressing Enter adds no link and shows no error: Link.setLink rejects it (TipTap 2.27 isAllowedUri regex refuses 'host/path'), so defaultProtocol 'https' is never applied by the toolbar (DocEditor.tsx applyLink). Steps 2-3 are verified with the full https URL. Also: the Remove button leaves the link in place (its handler calls setLinkValue(\"\") then applyLink(), which still sees the old value and re-applies it)");
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Link ${Date.now()}`, docOf(para("Read the brief now")));
  const page = await as("sajol");
  const ed = await openDoc(page, doc.id);
  const url = page.url();
  const link = page.getByTitle("Link", { exact: true });
  const input = page.getByPlaceholder("Paste a link…");
  const selectBrief = async () => {
    await ed.getByText("Read the brief now").click();
    await lineEnd(page);
    for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowLeft"); // " now"
    for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowLeft"); // "brief"
    expect(await selectedText(page)).toBe("brief");
  };

  // 1: add
  await selectBrief();
  await link.click();
  await input.fill("dotbox.kr/brief");
  await page.keyboard.press("Enter");
  const a = ed.getByRole("link", { name: "brief" });
  await expect(input).toHaveCount(0); // the box closed
  const added = await a.count();
  expect.soft(added, "link created from the scheme-less address").toBe(1);
  if (!added) {
    // carry on with the full URL so the remaining clauses are still checked
    await selectBrief();
    await link.click();
    await input.fill("https://dotbox.kr/brief");
    await page.keyboard.press("Enter");
  }
  await expect(a).toHaveAttribute("href", "https://dotbox.kr/brief");
  const style = await a.evaluate((e) => ({ c: getComputedStyle(e).color, d: getComputedStyle(e).textDecorationLine }));
  expect(style).toEqual({ c: "rgb(79, 70, 229)", d: "underline" });
  await a.click();
  expect(page.url()).toBe(url); // clicking a link in the editor does not navigate
  expect(page.context().pages()).toHaveLength(1);
  await pollDoc(sajol, doc.id, (d) => linksOf(d.content).some((l) => l.href === "https://dotbox.kr/brief"), "link stored");

  // 2: select the linked word, reopen: the input is pre-filled with the existing href
  await a.dblclick();
  expect(await selectedText(page)).toBe("brief");
  await link.click();
  await expect(input).toHaveValue("https://dotbox.kr/brief");

  // 3: edit
  await input.fill("https://dotbox.kr/v2");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(ed.getByRole("link", { name: "brief" })).toHaveAttribute("href", "https://dotbox.kr/v2");
  const edited = await pollDoc(sajol, doc.id, (d) => linksOf(d.content).some((l) => l.href === "https://dotbox.kr/v2"), "link edited");
  expect(linksOf(edited.content)).toEqual([{ text: "brief", href: "https://dotbox.kr/v2" }]); // one range, no leftover old href

  // 4: remove
  await ed.getByRole("link", { name: "brief" }).dblclick();
  await link.click();
  await page.getByRole("button", { name: "Remove" }).click();
  await expect.soft(ed.getByRole("link"), "Remove clears the whole link range").toHaveCount(0);
  await expect.soft.poll(async () => linksOf((await getDoc(sajol, doc.id)).content), { message: "link removed from the stored doc" }).toEqual([]);
  expect((await getDoc(sajol, doc.id)).body).toBe("Read the brief now");
});

test("TC-4-06 javascript: and data: link schemes are rejected", async ({ as, api, browser }) => {
  test.slow(); // several browser contexts and a doc round-trip each; the full 1a+1b+1c run keeps four workers busy
  const sajol = await api("sajol");
  const tag = `${Date.now()}`;
  const title = `Scheme check ${tag}`;
  const doc = await makeDoc(sajol, title, docOf(para("Control link"), para("Script link"), para("Data link")));
  const outside = await exposeDoc(sajol, doc, tag);
  const page = await as("sajol");
  const dialogs = collectDialogs(page);
  const ed = await openDoc(page, doc.id);
  const input = page.getByPlaceholder("Paste a link…");
  const linkLine = async (line: string, href: string, how: "enter" | "apply") => {
    await ed.getByText(line, { exact: true }).click();
    await selectLine(page);
    await page.getByTitle("Link", { exact: true }).click();
    await input.fill(href);
    if (how === "enter") await page.keyboard.press("Enter");
    else await page.getByRole("button", { name: "Apply" }).click();
  };
  await linkLine("Control link", "https://dotbox.kr/ok", "enter"); // positive control: the same flow does make a link
  await expect(ed.getByRole("link", { name: "Control link" })).toHaveAttribute("href", "https://dotbox.kr/ok");
  await linkLine("Script link", "javascript:alert(document.cookie)", "enter");
  await linkLine("Data link", "data:text/html,<script>alert(1)</script>", "apply");
  await expect(ed.locator('a[href^="javascript:" i], a[href^="data:" i]')).toHaveCount(0);
  await expect(ed.getByRole("link")).toHaveCount(1);

  const saved = await pollDoc(sajol, doc.id, (d) => linksOf(d.content).some((l) => l.text === "Control link"), "control link stored");
  expect(linksOf(saved.content).filter((l) => /^(javascript|data):/i.test(l.href.trim()))).toEqual([]);

  // reload, share page, portal: nothing dangerous rendered or executed
  await page.reload();
  await expect(editorOf(page)).toContainText("Script link");
  await expect(editorOf(page).locator('a[href^="javascript:" i], a[href^="data:" i]')).toHaveCount(0);
  const anon = await browser.newContext({ baseURL: WEB_URL });
  const pub = await anon.newPage();
  const pubDialogs = collectDialogs(pub);
  await gotoPublic(pub, `/d/${outside.shareToken}`, (p) => p.getByRole("heading", { name: title }));
  await expect(pub.getByRole("link", { name: "Control link" })).toBeVisible();
  for (const t of ["Script link", "Data link"]) await pub.getByText(t, { exact: true }).click();
  await expect(pub.locator('a[href^="javascript:" i], a[href^="data:" i]')).toHaveCount(0);
  const portal = await openPortalDoc(pub, outside.portalToken, title);
  for (const t of ["Script link", "Data link"]) await portal.getByText(t, { exact: true }).click();
  await expect(portal.locator('a[href^="javascript:" i], a[href^="data:" i]')).toHaveCount(0);
  const pubApi = await publicGet(`public/docs/${outside.shareToken}`);
  expect(pubApi.status).toBe(200);
  expect(linksOf(pubApi.body.content).filter((l) => /^(javascript|data):/i.test(l.href.trim()))).toEqual([]);
  expect(dialogs).toEqual([]);
  expect(pubDialogs).toEqual([]);
  await anon.close();
});

test("TC-4-10 Guest formatting is rejected by the API", async ({ as, api, baseline, caseDrift }) => {
  caseDrift("Orbit has no client membership role (enum owner|admin|member|guest); the case's \"client-role users\" are mapped onto the baseline guest Kim, next to Nadia");
  const sajol = await api("sajol");
  const tag = Date.now();
  const doc = await makeDoc(sajol, `Guest format ${tag}`, docOf(para("Dotbox brief")));
  const before = await getDoc(sajol, doc.id);
  const boldLine = async (who: "sajol" | "nadia", id: string) => {
    const page = await as(who);
    const ed = await openDoc(page, id);
    await ed.getByText("Dotbox brief").click();
    await selectLine(page);
    await expect(bubbleSelect(page)).toBeVisible();
    const res = page.waitForResponse(contentPatch(id));
    await page.getByTitle("Bold (Ctrl+B)", { exact: true }).click();
    return { page, res: await res };
  };

  // Positive control: a member-level user's bold persists through the same UI flow.
  const ctl = await makeDoc(sajol, `Guest format control ${tag}`, docOf(para("Dotbox brief")));
  const ctlRun = await boldLine("sajol", ctl.id);
  expect(ctlRun.res.status()).toBe(200);
  expect(nodesOf((await getDoc(sajol, ctl.id)).content, "text").some((t) => t.marks?.some((m) => m.type === "bold"))).toBe(true);

  const { page, res } = await boldLine("nadia", doc.id);
  expect(res.status()).toBe(403);
  expect(await res.json()).toMatchObject({ message: MESSAGE_403 });
  await expect(page.getByText(/^Edited .+ by Sajol$/)).toBeVisible(); // not "Edited just now by Nadia"
  await page.reload();
  await expect(editorOf(page)).toContainText("Dotbox brief");
  await expect(editorOf(page).locator("strong")).toHaveCount(0);
  const after = await getDoc(sajol, doc.id);
  sameDoc(before, after);

  // "Client-role users get the same 403": Orbit has no client membership role; Kim is the baseline guest.
  const kim = await api("kim");
  const kimRes = await kim.patch(`documents/${doc.id}`, { data: { content: docOf({ type: "paragraph", content: [{ type: "text", text: "Dotbox brief", marks: [{ type: "bold" }] }] }, ), body: "Dotbox brief" } });
  expect(kimRes.status()).toBe(403);
  expect(await kimRes.json()).toMatchObject({ message: MESSAGE_403 });
  sameDoc(before, await getDoc(sajol, doc.id));
  void baseline;
});

test("TC-4-11 Formatted content cannot be written to another organization's doc", async ({ api, baseline }) => {
  const omar = await api("omar");
  const sajol = await api("sajol");
  const colleagueAcct = await fresh(baseline.orgB.id, "member"); // a different Org B user: the page ignores its own user's saves
  const colleague = await ctxFor(colleagueAcct, baseline.orgB.id);
  const tag = Date.now();
  const orgB = await makeDoc(omar, `Org B formatted ${tag}`, docOf(para("Org B original")));
  const formatted = docOf({ type: "paragraph", content: [{ type: "text", text: "pwned", marks: [{ type: "bold" }, { type: "link", attrs: { href: "https://evil.example/" } }] }] });
  const versionsBefore = await json<unknown[]>(await omar.get(`documents/${orgB.id}/versions`), "versions before");

  // An Org B viewer of the doc: a socket joined to the doc's room, as the web app does.
  const watcher = await watchDocEvents(await tokenFor({ ...baseline.people.omar, id: baseline.people.omar.id }), orgB.id);

  // positive control for the write path: the same payload is accepted on a doc in Sajol's own org
  const own = await makeDoc(sajol, `Org A formatted ${tag}`, docOf(para("own")));
  expect((await sajol.patch(`documents/${own.id}`, { data: { content: formatted, body: "pwned" } })).status()).toBe(200);

  await expectNotFound(await sajol.patch(`documents/${orgB.id}`, { data: { content: formatted, body: "pwned" } }));
  await expectNotFound(await sajol.get(`documents/${orgB.id}`));
  const after = await getDoc(omar, orgB.id);
  sameDoc(orgB, after);
  expect(JSON.stringify(after.content)).not.toContain("evil.example");
  expect(await json<unknown[]>(await omar.get(`documents/${orgB.id}/versions`), "versions after")).toEqual(versionsBefore);

  // positive control for the event: an Org B colleague's real save does reach the watcher; the rejected PATCH before it produced nothing
  await json(await colleague.patch(`documents/${orgB.id}`, { data: { content: docOf(para("Org B original"), para("control edit")), body: "Org B original\ncontrol edit" } }), "org B control save");
  await expect.poll(() => watcher.events.some((e) => e.byUserId === colleagueAcct.id), { message: "control doc:changed arrived" }).toBe(true);
  expect(watcher.events, "no doc:changed from the rejected cross-org PATCH").toHaveLength(1);
  watcher.close();
});

test("TC-4-12 Pasted HTML is sanitised to the editor schema", async ({ as, api, browser, finding }) => {
  test.slow(); // several browser contexts and a doc round-trip each; the full 1a+1b+1c run keeps four workers busy
  finding("The pasted <img src=x onerror=...> is not dropped: it becomes an imageBlock node (src \"x\", resolved to /docs/x) because the doc schema accepts images (ImageBlock parses img tags). onerror/onmouseover/javascript: are all gone and nothing executes, but the case expects only \"x\" and the anchor text to survive");
  // Paste mechanism: real clipboard (clipboard-read/clipboard-write granted on the context) + a real Ctrl/Cmd+V keystroke.
  const sajol = await api("sajol");
  const tag = `${Date.now()}`;
  const title = `Paste check ${tag}`;
  const doc = await makeDoc(sajol, title, docOf({ type: "paragraph" }));
  const outside = await exposeDoc(sajol, doc, tag);
  const page = await as("sajol");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const dialogs = collectDialogs(page);
  const ed = await openDoc(page, doc.id);
  const html = `<b onmouseover="alert(1)">x</b><script>alert(2)</script><img src=x onerror=alert(3)><a href="javascript:alert(4)">link</a>`;
  await ed.click();
  await page.evaluate(async (h) => {
    await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([h], { type: "text/html" }), "text/plain": new Blob(["x link"], { type: "text/plain" }) })]);
  }, html);
  const saved = page.waitForResponse(contentPatch(doc.id));
  await page.keyboard.press("ControlOrMeta+V");
  await saved;

  await expect(ed.locator("strong")).toHaveText("x"); // control: the paste did land, with its bold mark
  await expect(ed).toContainText("link");
  await expect(ed.locator("script, [onmouseover], [onerror], a[href^='javascript:' i]")).toHaveCount(0);
  await expect.soft(ed.locator("img"), "the pasted <img src=x> must not survive").toHaveCount(0);
  await ed.locator("strong").hover();
  await ed.getByText("link").click();
  const stored = await getDoc(sajol, doc.id);
  const json_ = JSON.stringify(stored.content);
  for (const bad of ["onmouseover", "onerror", "javascript:", "script", "alert"]) expect(json_.toLowerCase(), bad).not.toContain(bad);
  expect.soft(nodesOf(stored.content, "imageBlock"), "no image node stored").toHaveLength(0);
  expect(textOf(stored.content!).replace(/\s/g, "")).toBe("xlink");
  expect(stored.body.replace(/\s/g, "")).toBe("xlink");
  expect(nodesOf(stored.content, "text").find((t) => t.text === "x")?.marks?.map((m) => m.type)).toContain("bold");

  await page.reload();
  await expect(editorOf(page).locator("strong")).toHaveText("x");
  const anon = await browser.newContext({ baseURL: WEB_URL });
  const pub = await anon.newPage();
  const pubDialogs = collectDialogs(pub);
  await gotoPublic(pub, `/d/${outside.shareToken}`, (p) => p.locator("strong"));
  await expect(pub.locator("strong")).toHaveText("x");
  // scoped to the rendered doc: the page itself carries the dev server's own <script> tags, which are not pasted content
  const pubDoc = pub.locator(".doc-prose");
  await expect(pubDoc).toBeVisible();
  await expect(pubDoc.locator("script, [onmouseover], [onerror], a[href^='javascript:' i]")).toHaveCount(0);
  await expect.soft(pubDoc.locator("img")).toHaveCount(0);
  await pub.getByText("link").click();
  const portal = await openPortalDoc(pub, outside.portalToken, title);
  await expect(portal.locator("strong")).toHaveText("x");
  await expect(portal.locator("script, [onmouseover], [onerror], a[href^='javascript:' i]")).toHaveCount(0);
  await expect.soft(portal.locator("img")).toHaveCount(0);
  const pubApi = await publicGet(`public/docs/${outside.shareToken}`);
  expect(JSON.stringify(pubApi.body.content).toLowerCase()).not.toMatch(/onerror|onmouseover|javascript:|script/);
  expect(dialogs).toEqual([]);
  expect(pubDialogs).toEqual([]);
  // the dialog collector does catch an alert (so the empty lists above are not vacuous)
  await page.evaluate(() => setTimeout(() => alert("control"), 0));
  await expect.poll(() => dialogs.length).toBe(1);
  await anon.close();
});
