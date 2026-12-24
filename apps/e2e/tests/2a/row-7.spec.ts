import type { Locator, Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ROLE, docOf, docPatchOf, expectNotFound, getDoc, gotoPublic, json, makeDoc, openDoc, openOptions, para, sameDoc, editorOf, type PmNode } from "./helpers.js";

const ACTIVE = /bg-indigo-600/;
const wrapperOf = (page: Page) => page.locator(".doc-editor");
const familyOf = (el: Locator) => el.evaluate((n) => getComputedStyle(n).fontFamily);
const sizeOf = (el: Locator) => el.evaluate((n) => parseFloat(getComputedStyle(n).fontSize));
/** Click a panel option and return the settings PATCH it sent. */
async function pick(page: Page, docId: string, label: string) {
  const sent = page.waitForResponse(docPatchOf(docId));
  await (await openOptions(page)).getByRole("button", { name: label, exact: true }).click();
  return sent;
}

test("TC-7-01 Font family switches instantly and persists", async ({ as, api }) => {
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Font family ${Date.now()}`, docOf(para("Paragraph for the font check")));
  expect(doc.settings).toEqual({}); // default settings
  const page = await as("sajol");
  await openDoc(page, doc.id);
  const panel = await openOptions(page);
  const p = editorOf(page).locator("p").first();
  await expect(panel.getByRole("button", { name: "Sans", exact: true })).toHaveClass(ACTIVE); // default highlighted

  // 1-2: Serif
  const serif = await pick(page, doc.id, "Serif");
  expect(serif.status()).toBe(200);
  expect(serif.request().postDataJSON()).toEqual({ settings: { font: "serif" } });
  await expect(wrapperOf(page)).toHaveClass(/doc-font-serif/);
  expect(await familyOf(p)).toMatch(/Georgia|Times New Roman/);
  await expect(panel.getByRole("button", { name: "Serif", exact: true })).toHaveClass(ACTIVE);
  await expect(panel.getByRole("button", { name: "Sans", exact: true })).not.toHaveClass(ACTIVE);

  // 3: Mono, reload, Sans
  const mono = await pick(page, doc.id, "Mono");
  expect(mono.status()).toBe(200);
  expect(mono.request().postDataJSON()).toEqual({ settings: { font: "mono" } });
  await expect(wrapperOf(page)).toHaveClass(/doc-font-mono/);
  expect(await familyOf(p)).toMatch(/ui-monospace|Consolas/);
  await expect(panel.getByRole("button", { name: "Mono", exact: true })).toHaveClass(ACTIVE);
  expect((await getDoc(sajol, doc.id)).settings).toEqual({ font: "mono" });

  await page.reload();
  await expect(editorOf(page)).toBeVisible();
  await expect(wrapperOf(page)).toHaveClass(/doc-font-mono/); // the last choice is applied after reload
  expect(await familyOf(editorOf(page).locator("p").first())).toMatch(/ui-monospace|Consolas/);

  const sans = await pick(page, doc.id, "Sans");
  expect(sans.status()).toBe(200);
  expect(sans.request().postDataJSON()).toEqual({ settings: { font: "sans" } });
  await expect(wrapperOf(page)).toHaveClass(/doc-font-sans/);
  expect(await familyOf(editorOf(page).locator("p").first())).toMatch(/system-ui|sans-serif/);
  const panelAfter = await openOptions(page);
  await expect(panelAfter.getByRole("button", { name: "Sans", exact: true })).toHaveClass(ACTIVE);
  await expect(panelAfter.getByRole("button", { name: "Mono", exact: true })).not.toHaveClass(ACTIVE);
  expect((await getDoc(sajol, doc.id)).settings).toEqual({ font: "sans" });
});

test("TC-7-02 Text size changes body px and scales headings", async ({ as, api }) => {
  const sajol = await api("sajol");
  const heading = (level: number, text: string): PmNode => ({ type: "heading", attrs: { level }, content: [{ type: "text", text }] });
  const doc = await makeDoc(sajol, `Text size ${Date.now()}`, docOf(heading(1, "Heading one"), heading(2, "Heading two"), heading(3, "Heading three"), para("Body paragraph")));
  const page = await as("sajol");
  const ed = await openDoc(page, doc.id);
  await openOptions(page);
  const p = ed.locator("p").first();
  const h1 = ed.locator("h1");
  await expect(p).toHaveText("Body paragraph");
  expect(await sizeOf(p)).toBe(16); // control: the default is Normal

  for (const [label, key, body, h1px] of [["Small", "sm", 14, 26.6], ["Normal", "md", 16, 30.4], ["Large", "lg", 18, 34.2]] as const) {
    const res = await pick(page, doc.id, label);
    expect(res.status(), label).toBe(200);
    expect(res.request().postDataJSON(), label).toEqual({ settings: { fontSize: key } });
    await expect(wrapperOf(page)).toHaveClass(new RegExp(`doc-size-${key}`));
    expect(await sizeOf(p), `${label} paragraph`).toBe(body);
    expect(await sizeOf(h1), `${label} h1`).toBeCloseTo(h1px, 1);
  }
  expect((await getDoc(sajol, doc.id)).settings).toEqual({ fontSize: "lg" });
});

test("TC-7-05 Guest cannot change font or size", async ({ as, api }) => {
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const tag = Date.now().toString(36);
  const doc = await makeDoc(sajol, `Font guest ${tag}`, docOf(para("guest reads this")), { settings: { font: "serif", fontSize: "sm" } });
  const before = await getDoc(sajol, doc.id);
  // control: a member's identical writes are accepted
  const control = await makeDoc(sajol, `Font control ${tag}`, docOf(para("c")));
  expect((await rafi.patch(`documents/${control.id}`, { data: { settings: { font: "mono" } } })).status()).toBe(200);
  expect((await rafi.patch(`documents/${control.id}`, { data: { settings: { fontSize: "lg" } } })).status()).toBe(200);

  const page = await as("nadia");
  const ed = await openDoc(page, doc.id);
  const panel = await openOptions(page);
  await expect(wrapperOf(page)).toHaveClass(/doc-font-serif/); // control: the guest sees the doc's own settings
  const mono = await pick(page, doc.id, "Mono");
  const large = await pick(page, doc.id, "Large");
  for (const [what, res] of [["Mono", mono], ["Large", large]] as const) {
    expect(res.status(), what).toBe(403);
    expect(await res.json(), what).toMatchObject({ message: MESSAGE_403_ROLE });
  }
  expect(mono.request().postDataJSON()).toEqual({ settings: { font: "mono" } });
  expect(large.request().postDataJSON()).toEqual({ settings: { fontSize: "lg" } });
  // T13 note (not a verdict): is the rejected value left highlighted?
  const highlighted = { mono: await panel.getByRole("button", { name: "Mono", exact: true }).evaluate((b) => b.className.includes("bg-indigo-600")), large: await panel.getByRole("button", { name: "Large", exact: true }).evaluate((b) => b.className.includes("bg-indigo-600")) };
  test.info().annotations.push({ type: "observation", description: `after the refused PATCHes the rejected values highlighted: Mono=${highlighted.mono}, Large=${highlighted.large} (the control reads the cached doc, so it stays on the original value)` });

  await page.reload();
  await expect(ed).toBeVisible();
  await expect(wrapperOf(page)).toHaveClass(/doc-font-serif/);
  await expect(wrapperOf(page)).toHaveClass(/doc-size-sm/);
  expect(await sizeOf(editorOf(page).locator("p").first())).toBe(14);
  sameDoc(before, await getDoc(sajol, doc.id));
  expect((await getDoc(sajol, doc.id)).settings).toEqual({ font: "serif", fontSize: "sm" });
});

test("TC-7-06 Font settings cannot be written across organizations", async ({ as, api }) => {
  const sajol = await api("sajol");
  const omar = await api("omar");
  const tag = Date.now().toString(36);
  const settings = { font: "serif", fontSize: "lg" };
  const orgB = await makeDoc(omar, `Org B fonts ${tag}`, docOf(para("Org B paragraph")), { settings });
  const own = await makeDoc(sajol, `Org A fonts ${tag}`, docOf(para("a")));
  // control: the same PATCH inside an own-org doc is accepted
  expect((await sajol.patch(`documents/${own.id}`, { data: { settings: { font: "mono", fontSize: "sm" } } })).status()).toBe(200);

  // 1: Org A token, Org B doc
  await expectNotFound(await sajol.patch(`documents/${orgB.id}`, { data: { settings: { font: "mono", fontSize: "sm" } } }));

  // 2: Org B user opens the doc and its share link
  const after = await getDoc(omar, orgB.id);
  sameDoc(orgB, after);
  expect(after.settings).toEqual(settings);
  const share = await json<{ shareToken: string }>(await omar.post(`documents/${orgB.id}/share`), "share Org B doc");
  const page = await as("omar");
  await openDoc(page, orgB.id);
  await expect(wrapperOf(page)).toHaveClass(/doc-font-serif/);
  await expect(wrapperOf(page)).toHaveClass(/doc-size-lg/);
  expect(await sizeOf(editorOf(page).locator("p").first())).toBe(18);
  const link = await as("omar");
  await gotoPublic(link, `/d/${share.shareToken}`, (p) => p.locator(".doc-editor"));
  await expect(link.locator(".doc-editor")).toHaveClass(/doc-font-serif/);
  await expect(link.locator(".doc-editor")).toHaveClass(/doc-size-lg/);
  expect(await sizeOf(link.locator(".doc-prose p").first())).toBe(18);
  expect(await familyOf(link.locator(".doc-prose p").first())).toMatch(/Georgia|Times New Roman/);
});
