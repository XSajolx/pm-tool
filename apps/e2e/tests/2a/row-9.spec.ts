import type { Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ROLE, caretInNode, liveOpen, watchFrames, caretIn, contentPatch, docOf, editorOf, emptyPara, expectNotFound, getDoc, headerStatus, lineEnd, makeDoc, nodesOf, openDoc, para, pollDoc, sameDoc, slashMenu, textOf, type PmNode } from "./helpers.js";

const toggleNode = (summary: string, open: boolean, ...content: PmNode[]): PmNode => ({
  type: "toggle",
  attrs: { open },
  content: [{ type: "toggleSummary", content: summary ? [{ type: "text", text: summary }] : undefined }, { type: "toggleContent", content: content.length ? content : [emptyPara()] }],
});
const toggleOf = (c: PmNode | null) => nodesOf(c, "toggle");
const chevron = (page: Page) => editorOf(page).locator(".toggle-chevron");
/** Rotation of the chevron in degrees (the CSS transition ends at 90 for an open toggle). */
const angleOf = (page: Page) =>
  chevron(page).evaluate((el) => {
    const m = new DOMMatrix(getComputedStyle(el).transform === "none" ? "matrix(1,0,0,1,0,0)" : getComputedStyle(el).transform);
    return Math.round((Math.atan2(m.b, m.a) * 180) / Math.PI);
  });

test("TC-9-01 Insert a toggle and type the summary", async ({ as, api }) => {
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Toggle insert ${Date.now()}`, docOf(emptyPara()));
  const page = await as("sajol");
  const ed = await openDoc(page, doc.id);
  await expect(ed.locator(".toggle")).toHaveCount(0); // control: none yet

  // 1: "/toggle" + Enter on the empty line
  await ed.locator("p").first().click();
  await page.keyboard.type("/toggle");
  await expect(slashMenu(page).getByRole("option", { selected: true })).toContainText("Toggle list");
  await page.keyboard.press("Enter");

  // 2: open toggle, placeholder, caret in the summary
  await expect(ed.locator(".toggle")).toHaveCount(1);
  await expect(ed.locator(".toggle")).toHaveClass(/toggle-open/);
  await expect(chevron(page)).toHaveAttribute("aria-label", "Collapse");
  await expect.poll(() => angleOf(page), { message: "chevron rotated 90 degrees" }).toBe(90);
  const summary = ed.locator(".toggle-summary");
  await expect(summary).toHaveAttribute("data-placeholder", "Toggle title");
  await expect(summary).toHaveClass(/is-empty/);
  await caretInNode(page, "toggleSummary");

  // 3: typed text is the (bold) summary
  await page.keyboard.type("Scope details");
  await expect(summary).toHaveText("Scope details");
  expect(Number(await summary.evaluate((el) => getComputedStyle(el).fontWeight))).toBeGreaterThanOrEqual(600);
  const saved = await pollDoc(sajol, doc.id, (d) => toggleOf(d.content).length === 1 && textOf(toggleOf(d.content)[0]!).includes("Scope details"), "toggle saved");
  const [toggle] = toggleOf(saved.content);
  expect(toggle!.attrs).toMatchObject({ open: true });
  expect(toggle!.content!.map((n) => n.type)).toEqual(["toggleSummary", "toggleContent"]);
  expect(textOf(toggle!.content![0]!)).toBe("Scope details");
  expect(toggle!.content![1]!.content!.map((n) => n.type)).toEqual(["paragraph"]);
});

test("TC-9-02 Enter in the summary moves into the content; opens a closed toggle", async ({ as, api, finding }) => {
  finding("after collapsing the toggle with the chevron and clicking its summary, pressing Enter right away acts on the old caret inside the hidden content (the editor selection has not followed the click yet): a new paragraph is added in the hidden content and the toggle stays closed (repeatable; a later key or about 2 s lets the selection catch up and Enter then re-opens it). ToggleSummary Enter keymap reads the stale editor selection");
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Toggle enter ${Date.now()}`, docOf(toggleNode("Summary text", true)));
  const page = await as("sajol");
  const ed = await openDoc(page, doc.id);
  const summary = ed.locator(".toggle-summary");
  const content = ed.locator(".toggle-content");
  await expect(summary).toHaveText("Summary text");

  // 1: caret at the end of the summary, Enter, type
  const box = (await summary.boundingBox())!;
  await summary.click({ position: { x: box.width - 2, y: box.height / 2 } }); // a click in the empty space right of the text puts the caret at the end of the summary
  await page.keyboard.press("Enter");
  await expect.poll(() => caretIn(page, ".toggle-content")).toBe(true);
  await page.keyboard.type("Body text");
  await expect(summary).toHaveText("Summary text"); // not split
  await expect(content).toHaveText("Body text");
  await expect(ed.locator(".toggle-summary")).toHaveCount(1);
  const first = await pollDoc(sajol, doc.id, (d) => textOf(toggleOf(d.content)[0] ?? {}).includes("Body text"), "body typed in the content");
  expect(toggleOf(first.content)[0]!.content!.map((n) => n.type)).toEqual(["toggleSummary", "toggleContent"]);
  expect(textOf(toggleOf(first.content)[0]!.content![0]!)).toBe("Summary text");
  expect(textOf(toggleOf(first.content)[0]!.content![1]!)).toBe("Body text");

  // 2: collapse via the chevron; click the summary; Enter re-opens and moves into the content
  const collapsed = page.waitForResponse(contentPatch(doc.id));
  await chevron(page).click();
  await collapsed;
  await expect(ed.locator(".toggle")).toHaveClass(/toggle-closed/);
  await expect(content).toBeHidden();
  expect(toggleOf((await getDoc(sajol, doc.id)).content)[0]!.attrs!.open).toBe(false);
  await summary.click();
  const reopened = page.waitForResponse(contentPatch(doc.id));
  await page.keyboard.press("Enter");
  await reopened;
  await expect(ed.locator(".toggle")).toHaveClass(/toggle-open/);
  await expect(content).toBeVisible();
  await expect(chevron(page)).toHaveAttribute("aria-label", "Collapse");
  expect(await caretIn(page, ".toggle-content")).toBe(true);
  const final = await getDoc(sajol, doc.id);
  expect(toggleOf(final.content)[0]!.attrs!.open).toBe(true);
  expect(textOf(toggleOf(final.content)[0]!.content![1]!)).toBe("Body text");
});

test("TC-9-04 Chevron collapses/expands and the state is persisted for everyone", async ({ as, api }) => {
  test.slow();
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Toggle shared ${Date.now()}`, docOf(para("Before"), toggleNode("Details", true, para("Hidden when closed")), para("After")));
  const pageS = await as("sajol");
  const pageR = await as("rafi");
  const framesS = watchFrames(pageS);
  const framesR = watchFrames(pageR);
  const hops = [await liveOpen(pageS, framesS, doc.id, doc.title), await liveOpen(pageR, framesR, doc.id, doc.title)];
  test.info().annotations.push({ type: "observation", description: `extra in-app opens before each socket was in the doc room: Sajol ${hops[0]}, Rafi ${hops[1]} (a join sent before the socket is authenticated is dropped)` });
  const edS = editorOf(pageS);
  const edR = editorOf(pageR);
  await expect(edS.locator(".toggle-content")).toBeVisible();
  await expect(edR.locator(".toggle-content")).toBeVisible();
  await expect(chevron(pageR)).toHaveAttribute("aria-label", "Collapse");
  await expect(pageR.getByTestId("doc-presence")).toHaveText(/Sajol is here/);
  await expect(pageS.getByTestId("doc-presence")).toHaveText(/Rafi is here/);

  // 1-2: Sajol collapses it; the save carries open:false
  const patch = pageS.waitForResponse(contentPatch(doc.id));
  await chevron(pageS).click();
  const res = await patch;
  expect(res.status()).toBe(200);
  const sent = res.request().postDataJSON().content as PmNode;
  expect(toggleOf(sent)[0]!.attrs).toMatchObject({ open: false });
  await expect(edS.locator(".toggle")).toHaveClass(/toggle-closed/);
  await expect(edS.locator(".toggle-content")).toBeHidden();
  await expect(chevron(pageS)).toHaveAttribute("aria-label", "Expand");
  await expect(edS.locator(".toggle-content")).toHaveCSS("display", "none");
  // Rafi's screen refreshes through doc:changed, no reload
  await expect(edR.locator(".toggle")).toHaveClass(/toggle-closed/);
  await expect(edR.locator(".toggle-content")).toBeHidden();
  await expect(chevron(pageR)).toHaveAttribute("aria-label", "Expand");
  await expect(pageR.getByText(/^Edited .+ by Sajol$/)).toBeVisible();

  // 3: reload both
  for (const [who, page] of [["Sajol", pageS], ["Rafi", pageR]] as const) {
    await page.reload();
    await expect(editorOf(page)).toBeVisible();
    await expect(editorOf(page).locator(".toggle"), who).toHaveClass(/toggle-closed/);
    await expect(chevron(page), who).toHaveAttribute("aria-label", "Expand");
    await expect(editorOf(page).locator(".toggle-content"), who).toBeHidden();
  }
  expect(toggleOf((await getDoc(sajol, doc.id)).content)[0]!.attrs!.open).toBe(false);
});

test("TC-9-07 Guest cannot change toggle content or open state", async ({ as, api }) => {
  test.slow();
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const tag = Date.now().toString(36);
  const content = docOf(toggleNode("Guarded", true, para("Original content")));
  const doc = await makeDoc(sajol, `Toggle guest ${tag}`, content);
  const before = await getDoc(sajol, doc.id);
  // control: a member's identical save is accepted
  const control = await makeDoc(sajol, `Toggle control ${tag}`, content);
  expect((await rafi.patch(`documents/${control.id}`, { data: { content: docOf(toggleNode("Guarded", false, para("Original content"))), body: "Guarded\nOriginal content" } })).status()).toBe(200);

  const page = await as("nadia");
  const answers: import("@playwright/test").Response[] = [];
  page.on("response", (r) => { if (contentPatch(doc.id)(r)) answers.push(r); });
  const ed = await openDoc(page, doc.id);
  await expect(ed.locator(".toggle-content")).toHaveText("Original content"); // the guest can read it

  // 1: chevron, then typing into the content
  const first = page.waitForResponse(contentPatch(doc.id));
  await chevron(page).click();
  expect((await first).status()).toBe(403);
  await expect(ed.locator(".toggle")).toHaveClass(/toggle-closed/); // local view only: the editor accepted the click
  await chevron(page).click(); // open it again locally
  await expect(ed.locator(".toggle-content")).toBeVisible();
  const second = page.waitForResponse((r) => contentPatch(doc.id)(r) && r.request().postDataJSON().body.includes("hack"));
  await ed.locator(".toggle-content p").click();
  await lineEnd(page);
  await page.keyboard.type("hack");
  expect((await second).status()).toBe(403);

  // 2: every attempt was refused with the role message
  expect(answers.length).toBeGreaterThanOrEqual(2);
  for (const a of answers) {
    expect(a.status()).toBe(403);
    expect(await a.json()).toMatchObject({ message: MESSAGE_403_ROLE });
  }
  const header = await headerStatus(page).innerText();
  test.info().annotations.push({ type: "observation", description: `header after the refused saves: "${header}" (case: log it if it shows "Edited just now by Nadia")` });

  // 3: reload: open, original content
  await page.reload();
  await expect(editorOf(page)).toBeVisible();
  await expect(editorOf(page).locator(".toggle")).toHaveClass(/toggle-open/);
  await expect(editorOf(page).locator(".toggle-content")).toHaveText("Original content");
  sameDoc(before, await getDoc(sajol, doc.id));
  expect(toggleOf((await getDoc(sajol, doc.id)).content)[0]!.attrs!.open).toBe(true);
});

test("TC-9-08 Toggle content cannot be written to another org's doc", async ({ as, api }) => {
  const sajol = await api("sajol");
  const omar = await api("omar");
  const tag = Date.now().toString(36);
  const orgB = await makeDoc(omar, `Org B toggle ${tag}`, docOf(toggleNode("Org B summary", true, para("Org B content"))));
  const own = await makeDoc(sajol, `Org A toggle ${tag}`, docOf(toggleNode("Mine", true, para("mine"))));
  const evil = docOf(toggleNode("Hijacked summary", false, para("Org B content")));
  // control: the same payload on an own-org doc is accepted
  expect((await sajol.patch(`documents/${own.id}`, { data: { content: evil, body: "Hijacked summary\nOrg B content" } })).status()).toBe(200);
  expect(textOf(toggleOf((await getDoc(sajol, own.id)).content)[0]!.content![0]!)).toBe("Hijacked summary");

  // 1: Org A token, Org B doc
  await expectNotFound(await sajol.patch(`documents/${orgB.id}`, { data: { content: evil, body: "Hijacked summary\nOrg B content" } }));

  // 2: Org B user reloads: the toggle is unchanged
  const after = await getDoc(omar, orgB.id);
  sameDoc(orgB, after);
  expect(toggleOf(after.content)[0]!.attrs!.open).toBe(true);
  expect(textOf(toggleOf(after.content)[0]!.content![0]!)).toBe("Org B summary");
  const page = await as("omar");
  const ed = await openDoc(page, orgB.id);
  await expect(ed.locator(".toggle")).toHaveClass(/toggle-open/);
  await expect(ed.locator(".toggle-summary")).toHaveText("Org B summary");
  await expect(ed.locator(".toggle-content")).toHaveText("Org B content");
});
