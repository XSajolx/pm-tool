import { test, expect } from "../../src/fixtures.js";
import { auditOf, docOf, expectNotFound, getDoc, json, makeDoc, openDoc, para, path, pollDoc, textOf } from "./helpers.js";

type Version = { id: string; reason: string; label: string | null; title: string; words: number };
const rowsOf = (page: import("@playwright/test").Page) => page.getByTestId("doc-version-row");

test("TC-21-04 Preview and restore a version; restore is itself undoable", async ({ as, api, finding }) => {
  finding("After \"Restore this version\" the open editor keeps showing the old text (\"Beta\") until the page is reloaded, although the restore succeeded and the API holds \"Alpha\": DocPage.onRestored bumps the editor key and invalidates the doc query in the same tick, so the editor remounts from the not-yet-refetched cached doc (DocsPage.tsx onRestored / DocEditor content prop is read once)");
  test.slow();
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  const doc = await makeDoc(sajol, `Versions ${tag}`, docOf(para("Alpha")), { body: "Alpha" });
  // precondition: V1 holds "Alpha"; the doc now reads "Beta"
  const v1 = await json<Version>(await sajol.post(`documents/${doc.id}/versions`, { data: { label: "V1" } }), "save V1");
  expect((await sajol.patch(`documents/${doc.id}`, { data: { content: docOf(para("Beta")), body: "Beta" } })).status()).toBe(200);
  expect((await getDoc(sajol, doc.id)).body).toBe("Beta");

  const page = await as("sajol");
  await openDoc(page, doc.id);
  const ed = page.locator('.doc-prose[contenteditable="true"]'); // the history preview is a second (read-only) .doc-prose
  await expect(ed).toHaveText("Beta");

  // 1-2: History, click V1: a read-only preview of "Alpha"
  await page.getByTestId("doc-history-toggle").click();
  const history = page.getByTestId("doc-history");
  await expect(history).toBeVisible();
  await rowsOf(page).filter({ hasText: "V1" }).click();
  const preview = history.locator(".doc-prose");
  await expect(preview).toHaveText("Alpha");
  await expect(preview).toHaveAttribute("contenteditable", "false");
  await expect(ed).toHaveText("Beta"); // the live doc is untouched by previewing

  // 3: Restore this version
  const restoring = page.waitForResponse(path(`documents/${doc.id}/versions/${v1.id}/restore`, "POST"));
  await history.getByRole("button", { name: "Restore this version" }).click();
  const res = await restoring;
  expect([200, 201]).toContain(res.status());
  expect(await res.json()).toEqual({ restored: v1.id });

  // 4: editor, header, list, activity
  await expect.soft(ed, "the editor shows the restored text").toHaveText("Alpha");
  await expect(page.getByText(/^Edited just now by Sajol$/)).toBeVisible();
  expect((await getDoc(sajol, doc.id)).body).toBe("Alpha"); // the restore itself worked
  await expect(rowsOf(page).first()).toContainText("Before a restore");
  const list = await json<(Version & { createdAt: string })[]>(await sajol.get(`documents/${doc.id}/versions`), "versions");
  expect(list[0]).toMatchObject({ reason: "restore" });
  await rowsOf(page).first().click();
  await expect(history.locator(".doc-prose")).toHaveText("Beta"); // the saved copy of what was replaced
  const restored = await auditOf(sajol, doc.id, "version_restored");
  expect(restored).toHaveLength(1);

  // 5: restore the "Before a restore" version: Beta is back, and a second "Before a restore" row appears
  const beforeRows = await rowsOf(page).filter({ hasText: "Before a restore" }).count();
  expect(beforeRows).toBe(1);
  const again = page.waitForResponse(path(`documents/${doc.id}/versions/${list[0]!.id}/restore`, "POST"));
  await history.getByRole("button", { name: "Restore this version" }).click();
  expect([200, 201]).toContain((await again).status());
  await expect(rowsOf(page).filter({ hasText: "Before a restore" })).toHaveCount(2);
  const after = await pollDoc(sajol, doc.id, (d) => d.body === "Beta", "Beta restored");
  // the editor held "Beta" all along (stale), so only a reload shows what the restore really did to the page
  await page.reload();
  await expect(page.locator('.doc-prose[contenteditable="true"]')).toHaveText("Beta");
  expect(textOf(after.content!)).toBe("Beta");
  expect(await auditOf(sajol, doc.id, "version_restored")).toHaveLength(2);
  const final = await json<Version[]>(await sajol.get(`documents/${doc.id}/versions`), "versions");
  expect(final.filter((v) => v.reason === "restore")).toHaveLength(2);
});

test("TC-21-08 Version ids are scoped to the doc and organisation", async ({ api }) => {
  const sajol = await api("sajol");
  const omar = await api("omar");
  const tag = Date.now().toString(36);
  const docA = await makeDoc(sajol, `Versions A ${tag}`, docOf(para("A text")), { body: "A text" });
  const otherA = await makeDoc(sajol, `Versions X ${tag}`, docOf(para("X text")), { body: "X text" });
  const docB = await makeDoc(omar, `Versions B ${tag}`, docOf(para("B text")), { body: "B text" });
  const vA = await json<Version>(await sajol.post(`documents/${docA.id}/versions`, { data: { label: "own" } }), "own version");
  const vX = await json<Version>(await sajol.post(`documents/${otherA.id}/versions`, { data: { label: "VX" } }), "VX");
  const vB = await json<Version>(await omar.post(`documents/${docB.id}/versions`, { data: { label: "VB" } }), "VB");
  const docBefore = await getDoc(sajol, docA.id);
  const bBefore = await getDoc(omar, docB.id);

  // control: an own version of the same doc is readable and restorable
  expect((await sajol.get(`documents/${docA.id}/versions/${vA.id}`)).status()).toBe(200);
  expect([200, 201]).toContain((await sajol.post(`documents/${docA.id}/versions/${vA.id}/restore`)).status());
  const afterControl = await getDoc(sajol, docA.id);
  expect(afterControl.body).toBe("A text");

  // 1: an Org B version id on an Org A doc
  const notFound = async (res: Awaited<ReturnType<typeof sajol.get>>, message: string) => {
    expect(res.status()).toBe(404);
    expect(await res.json()).toMatchObject({ message });
  };
  await notFound(await sajol.get(`documents/${docA.id}/versions/${vB.id}`), "Version not found");
  await notFound(await sajol.post(`documents/${docA.id}/versions/${vB.id}/restore`), "Version not found");
  // 2: another Org A doc's version id
  await notFound(await sajol.get(`documents/${docA.id}/versions/${vX.id}`), "Version not found");
  await notFound(await sajol.post(`documents/${docA.id}/versions/${vX.id}/restore`), "Version not found");
  const docAfter = await getDoc(sajol, docA.id);
  expect(docAfter.content).toEqual(docBefore.content);
  expect(docAfter.body).toBe("A text");
  expect(docAfter.title).toBe(docBefore.title);
  // the other versions' docs are untouched too
  expect((await getDoc(sajol, otherA.id)).body).toBe("X text");
  const bAfter = await getDoc(omar, docB.id);
  expect(bAfter.content).toEqual(bBefore.content);
  expect(bAfter.updatedAt).toBe(bBefore.updatedAt);

  // 3: the version list of an Org B doc
  await expectNotFound(await sajol.get(`documents/${docB.id}/versions`));
  expect((await omar.get(`documents/${docB.id}/versions`)).status()).toBe(200); // control: Org B can list them
});
