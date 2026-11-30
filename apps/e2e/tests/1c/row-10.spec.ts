import { test, expect } from "../../src/fixtures.js";
import { caretIn, contentPatch, docOf, editorOf, emptyPara, expectNotFound, getDoc, gridOf, makeDoc, nodesOf, openDoc, pollDoc, refusalShown, sameDoc, table, textOf } from "./helpers.js";

const MESSAGE_403 = "Requires role: owner or admin or member";
const GRID = [["r1c1", "r1c2", "r1c3"], ["r2c1", "r2c2", "r2c3"], ["r3c1", "r3c2", "r3c3"]];

test("TC-10-01 Insert a 3 × 3 table with header row from the slash menu", async ({ as, api }) => {
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Table insert ${Date.now()}`, docOf(emptyPara()));
  const page = await as("sajol");
  const ed = await openDoc(page, doc.id);
  await ed.click();
  await page.keyboard.type("/table");
  await page.keyboard.press("Enter");

  const t = ed.locator(".tableWrapper table");
  await expect(t).toHaveCount(1);
  await expect(t.getByRole("row")).toHaveCount(3);
  await expect(t.getByRole("columnheader")).toHaveCount(3); // row 1 = <th>
  await expect(t.getByRole("cell")).toHaveCount(6); // rows 2-3 = <td>
  await expect(t.getByRole("row").first().getByRole("columnheader")).toHaveCount(3);
  const th = await t.getByRole("columnheader").first().evaluate((e) => ({ bg: getComputedStyle(e).backgroundColor, w: getComputedStyle(e).fontWeight }));
  expect(th).toEqual({ bg: "rgb(241, 245, 249)", w: "600" });
  expect(await t.getByRole("cell").first().evaluate((e) => getComputedStyle(e).backgroundColor)).toBe("rgba(0, 0, 0, 0)"); // body cells are not grey
  // the caret is in the first header cell: typing lands there
  expect(await caretIn(page, "th")).toBe(true);
  await page.keyboard.type("Name");
  await expect(t.getByRole("columnheader").first()).toHaveText("Name");

  const saved = await pollDoc(sajol, doc.id, (d) => nodesOf(d.content, "table").length === 1 && textOf(d.content!).includes("Name"), "table saved");
  const tbl = nodesOf(saved.content, "table")[0]!;
  expect(tbl.content).toHaveLength(3);
  expect(tbl.content!.map((r) => r.content!.map((c) => c.type))).toEqual([["tableHeader", "tableHeader", "tableHeader"], ["tableCell", "tableCell", "tableCell"], ["tableCell", "tableCell", "tableCell"]]);
});

test("TC-10-03 Table toolbar adds and removes rows/columns", async ({ as, api, caseDrift }) => {
  caseDrift("case says the toolbar is anchored top-start of the table; the BubbleMenu (DocEditor.tsx, placement \"top-start\") anchors to the selection, i.e. above and start-aligned with the cell holding the caret, not the table's left edge. Asserted: above the caret cell, start-aligned with the caret, after every operation");
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Table toolbar ${Date.now()}`, docOf(table(GRID)));
  const page = await as("sajol");
  const ed = await openDoc(page, doc.id);
  const t = ed.locator(".tableWrapper table");
  await ed.getByRole("cell", { name: "r2c2" }).click(); // cell (2,2)
  const bar = page.getByRole("button", { name: "+ Row" }).locator("..");
  const grid = () => t.getByRole("row").evaluateAll((rows) => rows.map((r) => [...r.children].map((c) => c.textContent ?? "")));
  const anchored = async () => {
    const b = (await bar.boundingBox())!;
    const cell = await page.evaluate(() => {
      const caret = window.getSelection()!.getRangeAt(0).getClientRects()[0] ?? (window.getSelection()!.anchorNode as Node).parentElement!.getBoundingClientRect();
      const cell = (window.getSelection()!.anchorNode as Node).parentElement!.closest("td, th")!.getBoundingClientRect();
      return { x: caret.x, y: cell.y };
    });
    expect(Math.abs(b.x - cell.x), "toolbar start edge = caret").toBeLessThanOrEqual(16);
    expect(b.y + b.height, "toolbar sits above the caret cell").toBeLessThanOrEqual(cell.y + 4);
  };
  await expect(bar).toBeVisible();
  await anchored();
  expect(await grid()).toEqual(GRID);

  await page.getByRole("button", { name: "+ Row" }).click();
  expect(await grid()).toEqual([GRID[0], GRID[1], ["", "", ""], GRID[2]]); // 4 rows, the new one directly below row 2
  await anchored();

  await page.getByRole("button", { name: "+ Col" }).click();
  expect(await grid()).toEqual([["r1c1", "r1c2", "", "r1c3"], ["r2c1", "r2c2", "", "r2c3"], ["", "", "", ""], ["r3c1", "r3c2", "", "r3c3"]]); // 4 columns, new one after column 2
  await anchored();

  await page.getByRole("button", { name: "− Row" }).click();
  expect(await grid()).toEqual([["r1c1", "r1c2", "", "r1c3"], ["", "", "", ""], ["r3c1", "r3c2", "", "r3c3"]]); // back to 3 rows, row 2 (r2*) removed
  await anchored();

  // After − Row the caret moves to the row below, so which column "− Col" drops is the caret's (not necessarily column 2); the case only fixes the count.
  const wide = await grid();
  await page.getByRole("button", { name: "− Col" }).click();
  const final = await grid();
  expect(final.map((r) => r.length)).toEqual([3, 3, 3]); // back to 3 columns
  expect([0, 1, 2, 3].map((k) => wide.map((r) => r.filter((_, i) => i !== k)))).toContainEqual(final); // exactly one column removed, nothing else touched
  await anchored();
  await pollDoc(sajol, doc.id, (d) => JSON.stringify(gridOf(d.content)) === JSON.stringify(final), "edited table saved");
});

test("TC-10-09 Guest cannot edit tables", async ({ as, api, finding }) => {
  finding("For a guest the table toolbar (+ Row, + Col, - Row ...) is shown and enabled, the editor accepts typing, the rejected save (403) is silent, and no error appears (DocEditor.tsx never reads the role; the save mutation has no onError). The API refuses every write and the table is unchanged after reload");
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Table guest ${Date.now()}`, docOf(table(GRID)));
  const before = await getDoc(sajol, doc.id);
  const page = await as("nadia");
  const statuses: number[] = [];
  page.on("response", (r) => {
    if (r.request().method() === "PATCH" && new URL(r.url()).pathname === `/api/documents/${doc.id}`) statuses.push(r.status());
  });
  const ed = await openDoc(page, doc.id);
  await expect(ed.getByRole("cell", { name: "r2c2" })).toBeVisible(); // control: the guest can read it
  const first = page.waitForResponse(contentPatch(doc.id));
  await ed.getByRole("cell", { name: "r2c2" }).click();
  await page.keyboard.type("hack");
  const res = await first;
  expect(res.status()).toBe(403);
  expect(await res.json()).toMatchObject({ message: MESSAGE_403 });
  const row = page.getByRole("button", { name: "+ Row" });
  await expect.soft(row, "the toolbar should not offer writes to a guest").toBeHidden();
  if (await row.isVisible()) {
    const second = page.waitForResponse(contentPatch(doc.id));
    await row.click();
    expect((await second).status()).toBe(403);
  }
  await expect.soft(refusalShown(page).first(), "the rejection is shown to the guest").toBeVisible();
  expect(statuses.length).toBeGreaterThan(0);
  expect(statuses.every((s) => s === 403), `every save attempt was refused (${statuses.join(",")})`).toBe(true);

  await page.reload();
  await expect(editorOf(page).getByRole("cell", { name: "r2c2" })).toBeVisible();
  const after = await getDoc(sajol, doc.id);
  sameDoc(before, after);
  expect(gridOf(after.content)).toEqual(GRID);
  expect(nodesOf(after.content, "tableRow")).toHaveLength(3);
});

test("TC-10-10 Table content cannot be written across organizations", async ({ as, api }) => {
  const omar = await api("omar");
  const sajol = await api("sajol");
  const tag = Date.now();
  const orgB = await makeDoc(omar, `Org B table ${tag}`, docOf(table(GRID)));
  const replacement = docOf(table([["pwned"]]));

  const own = await makeDoc(sajol, `Org A table ${tag}`, docOf(table(GRID)));
  expect((await sajol.patch(`documents/${own.id}`, { data: { content: replacement, body: "pwned" } })).status()).toBe(200); // control
  expect(gridOf((await getDoc(sajol, own.id)).content)).toEqual([["pwned"]]);

  await expectNotFound(await sajol.patch(`documents/${orgB.id}`, { data: { content: replacement, body: "pwned" } }));
  const after = await getDoc(omar, orgB.id);
  sameDoc(orgB, after);
  expect(gridOf(after.content)).toEqual(GRID);

  const page = await as("omar");
  const ed = await openDoc(page, orgB.id);
  await expect(ed.getByRole("row")).toHaveCount(3);
  await expect(ed.getByRole("cell", { name: "r2c2" })).toBeVisible();
});
