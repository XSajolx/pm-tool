import { test, expect } from "../../src/fixtures.js";
import { WEB_URL } from "../../src/stack-env.js";
import {
  MESSAGE_403_ROLE,
  caretIn,
  codeBlock,
  collectDialogs,
  contentPatch,
  docOf,
  editorOf,
  emptyPara,
  exposeDoc,
  expectNotFound,
  focusEnd,
  getDoc,
  gotoPublic,
  headerStatus,
  makeDoc,
  nodesOf,
  openDoc,
  openPortalDoc,
  para,
  pollDoc,
  sameDoc,
  slashMenu,
  type PmNode,
} from "./helpers.js";

const grant = (page: import("@playwright/test").Page) => page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: WEB_URL });
const readClipboard = (page: import("@playwright/test").Page) => page.evaluate(() => navigator.clipboard.readText());

test("TC-12-01 Insert a code block via slash menu and via ``` shortcut", async ({ as, api }) => {
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Code insert ${Date.now()}`, docOf(emptyPara(), emptyPara()));
  const page = await as("rafi");
  const ed = await openDoc(page, doc.id);
  await expect(ed.locator(".code-block")).toHaveCount(0); // control: none before

  // 1: "/code" + Enter on the first (empty) paragraph
  await ed.locator("p").first().click();
  await page.keyboard.type("/code");
  await expect(slashMenu(page).getByRole("option", { selected: true })).toContainText("Code block");
  await page.keyboard.press("Enter");
  await expect(ed.locator(".code-block")).toHaveCount(1);
  expect(await caretIn(page, ".code-block pre code")).toBe(true);
  await page.keyboard.type("first block");

  // 2: on a new line type ``` and press Enter
  await focusEnd(page);
  await page.keyboard.type("```");
  await page.keyboard.press("Enter");
  await expect(ed.locator(".code-block")).toHaveCount(2);
  expect(await caretIn(page, ".code-block pre code")).toBe(true);
  await page.keyboard.type("second block");

  // 3: both blocks have the bar (select "plain", button "Copy") and a <pre><code> body
  const blocks = ed.locator(".code-block");
  for (let i = 0; i < 2; i++) {
    const b = blocks.nth(i);
    await expect(b.getByRole("combobox")).toHaveValue("plain");
    await expect(b.getByRole("button", { name: "Copy", exact: true })).toBeVisible();
    await expect(b.locator("pre > code")).toHaveCount(1);
  }
  await expect(blocks.nth(0).locator("pre > code")).toHaveText("first block");
  await expect(blocks.nth(1).locator("pre > code")).toHaveText("second block");

  const saved = await pollDoc(sajol, doc.id, (d) => nodesOf(d.content, "codeBlock").length === 2 && textOfBlocks(d.content) === "first block|second block");
  const nodes = nodesOf(saved.content, "codeBlock");
  expect(nodes.map((n) => n.type)).toEqual(["codeBlock", "codeBlock"]);
  expect(nodes.map((n) => n.attrs?.language ?? null)).toEqual([null, null]);
});
const textOfBlocks = (c: PmNode | null) => nodesOf(c, "codeBlock").map((n) => (n.content ?? []).map((t) => t.text).join("")).join("|");

test("TC-12-02 Code is stored verbatim with no marks, links or HTML", async ({ as, api }) => {
  test.slow();
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  const title = `Code verbatim ${tag}`;
  const doc = await makeDoc(sajol, title, docOf(codeBlock("")), { body: "" });
  const outside = await exposeDoc(sajol, doc, tag);
  const page = await as("sajol");
  const dialogs = collectDialogs(page);
  const ed = await openDoc(page, doc.id, title);
  const typed = "<img src=x onerror=alert(1)> **bold** https://dotbox.kr";

  await ed.locator(".code-block pre code").click();
  const saved = page.waitForResponse(contentPatch(doc.id));
  await page.keyboard.type(typed);
  expect((await saved).status()).toBe(200);
  await expect(ed.locator(".code-block pre code")).toHaveText(typed);
  await expect(ed.locator(".code-block img, .code-block strong, .code-block a, .code-block b")).toHaveCount(0);

  const stored = await pollDoc(sajol, doc.id, (d) => textOfBlocks(d.content) === typed);
  const node = nodesOf(stored.content, "codeBlock")[0]!;
  expect(node.content).toHaveLength(1);
  expect(node.content![0]!.text).toBe(typed);
  expect(node.content![0]!.marks ?? []).toEqual([]);
  expect(JSON.stringify(stored.content)).not.toMatch(/"type":"(image|imageBlock|link)"|"marks"/);

  // reload: still literal
  await page.reload();
  await expect(editorOf(page).locator(".code-block pre code")).toHaveText(typed);
  await expect(editorOf(page).locator(".code-block img, .code-block strong, .code-block a")).toHaveCount(0);

  // share page and portal view
  const anon = await as("kim");
  const anonDialogs = collectDialogs(anon);
  await gotoPublic(anon, `/d/${outside.shareToken}`, (p) => p.getByRole("heading", { name: title }));
  await expect(anon.locator("pre")).toHaveText(typed);
  await expect(anon.locator("pre img, pre strong, pre a, pre b")).toHaveCount(0);
  await expect(anon.locator(".doc-prose img[src='x']")).toHaveCount(0);

  const kim = await as("kim");
  const kimDialogs = collectDialogs(kim);
  const portal = await openPortalDoc(kim, outside.portalToken, title);
  await expect(portal.locator("pre")).toHaveText(typed);
  await expect(portal.locator("pre img, pre strong, pre a, pre b")).toHaveCount(0);
  await expect(portal.locator("img[src='x']")).toHaveCount(0);
  expect([dialogs, anonDialogs, kimDialogs].flat(), "nothing executed on any view").toEqual([]);
});

test("TC-12-04 Copy button copies the whole block and shows feedback", async ({ as, api }) => {
  const sajol = await api("sajol");
  const lines = ["function total(items) {", "  let sum = 0;", "    return sum;"];
  const text = lines.join("\n");
  const doc = await makeDoc(sajol, `Code copy ${Date.now()}`, docOf(para("before"), codeBlock(text)), { body: `before\n${text}` });
  const page = await as("rafi");
  await grant(page);
  const patches: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "PATCH" && new URL(r.url()).pathname === `/api/documents/${doc.id}`) patches.push(r.url());
  });
  await openDoc(page, doc.id);
  const block = editorOf(page).locator(".code-block");
  await expect(block.locator("pre code")).toHaveText(text); // three lines, indentation kept in the DOM
  const copy = block.getByRole("button", { name: /^(Copy|Copied)$/ });
  await expect(copy).toHaveText("Copy");
  await page.evaluate(() => navigator.clipboard.writeText("sentinel before copy")); // control: the clipboard really changes

  await copy.click();
  const t0 = Date.now();
  await expect(copy).toHaveText("Copied");
  expect(await readClipboard(page)).toBe(text); // exact three lines, newlines and indentation
  await expect(copy).toHaveText("Copy", { timeout: 5000 });
  const copiedFor = Date.now() - t0;
  expect(copiedFor, "'Copied' reverts after about 1.5 s").toBeGreaterThanOrEqual(1200);
  expect(copiedFor).toBeLessThanOrEqual(3000);

  // paste into a text field
  await page.evaluate(() => {
    const t = document.createElement("textarea");
    t.id = "paste-target";
    document.body.append(t);
    t.focus();
  });
  await page.keyboard.press("ControlOrMeta+V");
  await expect(page.locator("#paste-target")).toHaveValue(text);

  // the copy changed nothing in the editor: no PATCH (the autosave delay is 0.8 s, already passed), doc untouched
  expect(patches).toEqual([]);
  await expect(headerStatus(page)).toHaveText(/^Edited .+ by Sajol$/);
  expect((await getDoc(sajol, doc.id)).content).toEqual(docOf(para("before"), codeBlock(text)));
});

test("TC-12-08 Guest cannot edit code but can copy", async ({ as, api }) => {
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const make = (name: string) => makeDoc(sajol, `${name} ${Date.now()}`, docOf(para("intro"), codeBlock("select 1;")), { body: "intro\nselect 1;" });

  // control: a member's edit and language change save (same flow, same doc shape)
  const own = await make("Code member");
  const member = await as("rafi");
  const edM = await openDoc(member, own.id);
  const okType = member.waitForResponse(contentPatch(own.id));
  await edM.locator(".code-block pre code").click();
  await member.keyboard.press("End");
  await member.keyboard.type(" -- ok");
  expect((await okType).status()).toBe(200);
  const okLang = member.waitForResponse(contentPatch(own.id));
  await edM.locator(".code-block").getByRole("combobox").selectOption("sql");
  expect((await okLang).status()).toBe(200);
  const savedByMember = await getDoc(rafi, own.id);
  expect(nodesOf(savedByMember.content, "codeBlock")[0]!.attrs?.language).toBe("sql");

  // the case: Nadia
  const doc = await make("Code guest");
  const before = await getDoc(sajol, doc.id);
  const page = await as("nadia");
  await grant(page);
  const ed = await openDoc(page, doc.id);
  await expect(ed.locator(".code-block pre code")).toHaveText("select 1;"); // control: the guest can read it

  const typed = page.waitForResponse(contentPatch(doc.id));
  await ed.locator(".code-block pre code").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" -- guest");
  const typedRes = await typed;
  expect(typedRes.status()).toBe(403);
  expect(await typedRes.json()).toMatchObject({ message: MESSAGE_403_ROLE });

  const lang = page.waitForResponse(contentPatch(doc.id));
  await ed.locator(".code-block").getByRole("combobox").selectOption("sql");
  const langRes = await lang;
  expect(langRes.status()).toBe(403);
  expect(await langRes.json()).toMatchObject({ message: MESSAGE_403_ROLE });
  // the UI never shows a successful save for Nadia
  await expect(headerStatus(page)).toHaveText(/^Edited .+ by Sajol$/);
  await expect(page.getByText(/Edited just now by Nadia/)).toHaveCount(0);

  // nothing persisted
  const after = await getDoc(sajol, doc.id);
  sameDoc(before, after);
  expect(nodesOf(after.content, "codeBlock")[0]!.attrs?.language ?? null).toBeNull();
  await page.reload();
  await expect(editorOf(page).locator(".code-block pre code")).toHaveText("select 1;");
  await expect(editorOf(page).locator(".code-block").getByRole("combobox")).toHaveValue("plain");

  // Copy still works (client side)
  await page.evaluate(() => navigator.clipboard.writeText("sentinel"));
  const copy = editorOf(page).locator(".code-block").getByRole("button", { name: /^(Copy|Copied)$/ });
  await copy.click();
  await expect(copy).toHaveText("Copied");
  expect(await readClipboard(page)).toBe("select 1;");
});

test("TC-12-09 Code content cannot be written to another org's doc", async ({ as, api }) => {
  const sajol = await api("sajol");
  const omar = await api("omar");
  const tag = Date.now();
  const orgB = await makeDoc(omar, `Org B code ${tag}`, docOf(para("b only")), { body: "b only" });
  const code = docOf(codeBlock("rm -rf /", "bash"));

  const own = await makeDoc(sajol, `Org A code ${tag}`, docOf(para("a")), { body: "a" });
  const ctl = await sajol.patch(`documents/${own.id}`, { data: { content: code, body: "rm -rf /" } }); // control: the same payload on an own-org doc
  expect(ctl.status()).toBe(200);
  expect(nodesOf((await getDoc(sajol, own.id)).content, "codeBlock")).toHaveLength(1);

  await expectNotFound(await sajol.patch(`documents/${orgB.id}`, { data: { content: code, body: "rm -rf /" } }));
  const after = await getDoc(omar, orgB.id);
  sameDoc(orgB, after);
  expect(nodesOf(after.content, "codeBlock")).toHaveLength(0);

  // Org B user reloads
  const page = await as("omar");
  const ed = await openDoc(page, orgB.id);
  await expect(ed).toContainText("b only");
  await expect(ed.locator(".code-block")).toHaveCount(0);
  await expect(ed).not.toContainText("rm -rf");
});
