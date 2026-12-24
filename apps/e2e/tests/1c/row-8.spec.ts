import { test, expect } from "../../src/fixtures.js";
import { checkedOf, contentPatch, docOf, docStart, editorOf, emptyPara, expectNotFound, getDoc, headerStatus, lineEnd, makeDoc, nodesOf, openDoc, pollDoc, refusalShown, sameDoc, taskList, textOf } from "./helpers.js";

const MESSAGE_403 = "Requires role: owner or admin or member";

test("TC-8-01 Insert a checklist from the slash menu and from the \"[ ] \" shortcut", async ({ as, api }) => {
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Checklist insert ${Date.now()}`, docOf(emptyPara(), emptyPara(), emptyPara()));
  const page = await as("sajol");
  const ed = await openDoc(page, doc.id);
  await ed.click();
  await docStart(page);

  // 1: slash menu
  await page.keyboard.type("/check");
  await page.keyboard.press("Enter");
  const items = ed.locator('li[data-checked]');
  await expect(items).toHaveCount(1);
  await expect(ed.getByRole("checkbox")).toHaveCount(1);
  await expect(items.first()).toHaveText("");
  expect(await page.evaluate(() => !!window.getSelection()!.anchorNode?.parentElement?.closest('li[data-checked]'))).toBe(true); // caret inside the new item

  // 2: "[ ] " shortcut on the next empty line
  await page.keyboard.press("ArrowDown");
  await page.keyboard.type("[ ] Ship it");
  await expect(items).toHaveCount(2);
  await expect(items.nth(1)).toHaveText("Ship it");
  await expect(ed.getByRole("checkbox").nth(1)).not.toBeChecked();

  // 3: "[x] " shortcut on the last empty line
  await page.keyboard.press("ArrowDown");
  await page.keyboard.type("[x] Done item");
  await expect(items).toHaveCount(3);
  await expect(items.nth(2)).toHaveText("Done item");
  await expect(items.nth(2)).toHaveAttribute("data-checked", "true");
  await expect(ed.getByRole("checkbox").nth(2)).toBeChecked();
  const done = await items.nth(2).locator("p").evaluate((e) => ({ d: getComputedStyle(e).textDecorationLine, c: getComputedStyle(e).color }));
  expect(done.d).toBe("line-through");
  expect(done.c).toBe("rgb(122, 137, 159)"); // hsl(215 16% 55%)
  // the unchecked ones are not struck through (control for the style check)
  expect(await items.nth(1).locator("p").evaluate((e) => getComputedStyle(e).textDecorationLine)).toBe("none");

  const saved = await pollDoc(sajol, doc.id, (d) => checkedOf(d.content).length === 3 && textOf(d.content!).includes("Done item"), "checklist saved");
  expect(nodesOf(saved.content, "taskList").length).toBeGreaterThan(0);
  expect(checkedOf(saved.content)).toEqual([false, false, true]);
  expect(nodesOf(saved.content, "taskItem").map((i) => textOf(i))).toEqual(["", "Ship it", "Done item"]);
});

test("Regression (TC-8-01 flake): a key pressed right after picking a slash item is not swallowed by the closed menu", async ({ as, api }) => {
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Checklist insert ${Date.now()}`, docOf(emptyPara(), emptyPara(), emptyPara()));
  const page = await as("sajol");
  const ed = await openDoc(page, doc.id);
  await ed.click();
  await docStart(page);

  // Enter picks "Checklist"; ArrowDown arrives before React re-renders (as in the run-1 failure, ~85 ms apart)
  await page.keyboard.type("/check");
  const swallowed = await page.evaluate(() => {
    const el = document.querySelector(".doc-prose[contenteditable]")!;
    const fire = (key: string) => { const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }); el.dispatchEvent(e); return e.defaultPrevented; };
    fire("Enter");
    return fire("ArrowDown"); // same task: React has not re-rendered yet
  });
  await expect(ed.locator("li[data-checked]")).toHaveCount(1);
  expect(swallowed, "ArrowDown right after picking a slash item is left to the editor").toBe(false);
});


test("TC-8-02 Enter creates items; Enter on an empty item exits the list", async ({ as, api }) => {
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Checklist enter ${Date.now()}`, docOf(taskList({ text: "First item" })));
  const page = await as("sajol");
  const ed = await openDoc(page, doc.id);
  await ed.getByText("First item").click();
  await lineEnd(page);
  const items = ed.locator('li[data-checked]');

  await page.keyboard.press("Enter");
  await page.keyboard.type("Second");
  await expect(items).toHaveCount(2);
  await expect(items.nth(1)).toHaveText("Second");
  await expect(ed.getByRole("checkbox").nth(1)).not.toBeChecked();

  await page.keyboard.press("Enter"); // a third, empty item
  await expect(items).toHaveCount(3);
  await page.keyboard.press("Enter"); // Enter on the empty item leaves the list
  await expect(items).toHaveCount(2);
  await page.keyboard.type("Paragraph after");
  await expect(ed.locator("p").filter({ hasText: /^Paragraph after$/ })).toHaveCount(1);
  await expect(items.filter({ hasText: "Paragraph after" })).toHaveCount(0); // plain paragraph, not a list item

  const saved = await pollDoc(sajol, doc.id, (d) => textOf(d.content!).includes("Paragraph after"), "saved");
  expect(saved.content!.content!.map((n) => n.type)).toEqual(["taskList", "paragraph"]);
  expect(nodesOf(saved.content, "taskItem").map((i) => textOf(i))).toEqual(["First item", "Second"]);
  expect(checkedOf(saved.content)).toEqual([false, false]);
  expect(textOf(saved.content!.content![1]!)).toBe("Paragraph after");
});

test("TC-8-03 Checkbox toggles state, styling and autosaves", async ({ as, api }) => {
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Checklist toggle ${Date.now()}`, docOf(taskList({ text: "one" }, { text: "two" }, { text: "three" })));
  const page = await as("sajol");
  const ed = await openDoc(page, doc.id);
  const items = ed.locator('li[data-checked]');
  const box = () => ed.getByRole("checkbox").nth(1);
  let patches = 0;
  page.on("request", (r) => {
    if (r.method() === "PATCH" && new URL(r.url()).pathname === `/api/documents/${doc.id}`) patches++;
  });

  // 1: tick item 2
  const saved = page.waitForResponse(contentPatch(doc.id));
  await box().click();
  await expect(items.nth(1)).toHaveAttribute("data-checked", "true");
  const struck = await items.nth(1).locator("p").evaluate((e) => ({ d: getComputedStyle(e).textDecorationLine, c: getComputedStyle(e).color }));
  expect(struck).toEqual({ d: "line-through", c: "rgb(122, 137, 159)" });
  await expect(items.nth(0)).toHaveAttribute("data-checked", "false");
  await expect(headerStatus(page)).toHaveText("Saving…");
  const res = await saved;
  expect(res.status()).toBe(200);
  const sent = res.request().postDataJSON();
  expect(nodesOf(sent.content, "taskItem").map((i) => Boolean(i.attrs?.checked))).toEqual([false, true, false]);
  await expect(headerStatus(page)).toHaveText(/^Edited just now by Sajol$/);
  expect(patches, "exactly one PATCH for one tick").toBe(1);
  expect(checkedOf((await getDoc(sajol, doc.id)).content)).toEqual([false, true, false]);

  // 3: reload: the tick persists
  await page.reload();
  await expect(box()).toBeChecked();
  await expect(items.nth(1)).toHaveAttribute("data-checked", "true");

  // 4: untick
  const again = page.waitForResponse(contentPatch(doc.id));
  await box().click();
  const res2 = await again;
  expect(res2.status()).toBe(200);
  await expect(box()).not.toBeChecked();
  await expect(items.nth(1)).toHaveAttribute("data-checked", "false");
  expect(checkedOf((await getDoc(sajol, doc.id)).content)).toEqual([false, false, false]);
});

test("TC-8-06 Guest cannot tick or edit checklist items", async ({ as, api, finding }) => {
  finding("A guest's rejected checklist save (403) is silent: the checkbox stays ticked and the typed text stays in the editor, the editor is not read-only, and no error appears anywhere on the page (DocsPage.tsx save mutation has no onError). The header does not say \"Edited just now by Nadia\", but the rejection is not surfaced either");
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Checklist guest ${Date.now()}`, docOf(taskList({ text: "alpha" }, { text: "beta" })));
  const before = await getDoc(sajol, doc.id);
  const page = await as("nadia");
  const ed = await openDoc(page, doc.id);
  await expect(ed).toContainText("alpha"); // control: the guest can read it
  const saved = page.waitForResponse(contentPatch(doc.id));
  await ed.getByRole("checkbox").first().click();
  const res = await saved;
  expect(res.status()).toBe(403);
  expect(await res.json()).toMatchObject({ message: MESSAGE_403 });
  const typed = page.waitForResponse(contentPatch(doc.id));
  await ed.getByText("beta").click();
  await lineEnd(page);
  await page.keyboard.type(" more");
  expect((await typed).status()).toBe(403);
  await expect.soft(refusalShown(page).first(), "the rejection is shown to the guest").toBeVisible();
  await expect(headerStatus(page)).toHaveText(/^Edited .+ by Sajol$/); // never "Edited just now by Nadia"

  await page.reload();
  await expect(editorOf(page).getByRole("checkbox").first()).not.toBeChecked();
  await expect(editorOf(page)).not.toContainText("more");
  const after = await getDoc(sajol, doc.id);
  sameDoc(before, after);
  expect(checkedOf(after.content)).toEqual([false, false]);
});

test("TC-8-07 Checklist state cannot be written to another org's doc", async ({ as, api }) => {
  const omar = await api("omar");
  const sajol = await api("sajol");
  const tag = Date.now();
  const orgB = await makeDoc(omar, `Org B checklist ${tag}`, docOf(taskList({ text: "b1" }, { text: "b2" })));
  const allChecked = docOf(taskList({ text: "b1", checked: true }, { text: "b2", checked: true }));

  const own = await makeDoc(sajol, `Org A checklist ${tag}`, docOf(taskList({ text: "a1" }, { text: "a2" })));
  expect((await sajol.patch(`documents/${own.id}`, { data: { content: docOf(taskList({ text: "a1", checked: true }, { text: "a2", checked: true })), body: "a1\na2" } })).status()).toBe(200); // control
  expect(checkedOf((await getDoc(sajol, own.id)).content)).toEqual([true, true]);

  await expectNotFound(await sajol.patch(`documents/${orgB.id}`, { data: { content: allChecked, body: "b1\nb2" } }));
  const after = await getDoc(omar, orgB.id);
  sameDoc(orgB, after);
  expect(checkedOf(after.content)).toEqual([false, false]);

  const page = await as("omar");
  const ed = await openDoc(page, orgB.id);
  await expect(ed.getByRole("checkbox")).toHaveCount(2);
  await expect(ed.getByRole("checkbox").first()).not.toBeChecked();
  await expect(ed.getByRole("checkbox").last()).not.toBeChecked();
});
