import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ROLE, docOf, docPatchOf, expectNotFound, getDoc, json, makeDoc, openDoc, openOptions, optionsButton, optionsPanel, para, sameDoc, editorOf } from "./helpers.js";

test("TC-6-01 Options button toggles the panel; ✕ and Escape close it", async ({ as, api }) => {
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Panel toggle ${Date.now()}`, docOf(para("text")));
  const page = await as("sajol");
  const ed = await openDoc(page, doc.id);
  const button = optionsButton(page);
  const panel = optionsPanel(page);
  await expect(panel).toBeHidden(); // control: closed to begin with
  await expect(button).not.toHaveClass(/bg-indigo-50/);

  // 1-2: open; the section list in order, on the right, w-80 (320 px)
  await button.click();
  await expect(panel).toBeVisible();
  await expect(panel.getByText("Doc options", { exact: true })).toBeVisible();
  await expect(button).toHaveClass(/bg-indigo-50/); // "highlighted while open"
  const sections = ["Font", "Text size", "Page width", "Icon", "Cover", "Organise", "Review & sign-off", "Versioning", "Access", "Attached to", "Subpages", "Info", "Actions"];
  const ys: number[] = [];
  for (const s of sections) {
    const title = panel.getByText(s, { exact: true });
    await expect(title, `section ${s} appears once`).toHaveCount(1);
    ys.push(await title.evaluate((el) => el.getBoundingClientRect().top)); // the panel scrolls; offscreen tops are still ordered
  }
  // every title exists once and they follow each other top to bottom in the order of the case
  expect(ys).toHaveLength(sections.length);
  expect(ys, "sections appear in the order of the case").toEqual([...ys].sort((a, b) => a - b));
  expect(new Set(ys).size).toBe(sections.length);
  const box = (await panel.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.width).toBe(320);
  expect(Math.round(box.x + box.width), "docked to the right edge").toBe(viewport.width);

  // 3: ✕ closes and un-highlights
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(panel).toBeHidden();
  await expect(button).not.toHaveClass(/bg-indigo-50/);

  // 4: Options again, then Escape with focus in the editor
  await button.click();
  await expect(panel).toBeVisible();
  await expect(button).toHaveClass(/bg-indigo-50/);
  await ed.click();
  await expect(ed).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(button).not.toHaveClass(/bg-indigo-50/);
});

test("TC-6-09 Guest can open the panel but cannot change anything", async ({ as, api, baseline }) => {
  test.slow();
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const tag = Date.now().toString(36);
  const doc = await makeDoc(sajol, `Panel guest ${tag}`, docOf(para("guest sees this")), { icon: "📝", cover: "indigo", settings: { width: "narrow" } });
  const parentCandidate = await makeDoc(sajol, `Parent candidate ${tag}`, docOf(para("p")));
  const before = await getDoc(sajol, doc.id);

  // control: a member's identical writes are accepted (so the 403s below are about the guest role)
  const control = await makeDoc(sajol, `Panel control ${tag}`, docOf(para("c")), { icon: "📝", cover: "indigo" });
  for (const data of [{ cover: "ocean" }, { icon: "🎯" }, { settings: { width: "wide" } }, { parentId: parentCandidate.id }]) {
    expect((await rafi.patch(`documents/${control.id}`, { data })).status(), JSON.stringify(data)).toBe(200);
  }

  const page = await as("nadia");
  const answers: { status: number; body: any; sent: any }[] = [];
  page.on("response", async (r) => {
    if (docPatchOf(doc.id)(r)) answers.push({ status: r.status(), body: await r.json().catch(() => null), sent: r.request().postDataJSON() });
  });
  await openDoc(page, doc.id);
  // 1: open the panel (read access)
  const panel = await openOptions(page);
  await expect(panel.getByRole("button", { name: "Delete doc" })).toBeDisabled(); // "not author/admin"

  // 2: a cover, an icon, "Wide", and a parent page; each click is awaited so the PATCH is counted
  const patched = async (act: () => Promise<unknown>) => {
    const seen = answers.length;
    await act();
    await expect.poll(() => answers.length, { message: "a PATCH answered" }).toBe(seen + 1);
    return answers[seen]!;
  };
  const cover = await patched(() => panel.getByTitle("Ocean").click());
  const icon = await patched(() => panel.getByRole("button", { name: "🎯", exact: true }).click());
  const wide = await patched(() => panel.getByRole("button", { name: "Wide", exact: true }).click());
  const parent = await patched(() => panel.getByText("Parent page", { exact: true }).locator("xpath=following-sibling::select[1]").selectOption(parentCandidate.id));
  for (const [what, a] of Object.entries({ cover, icon, wide, parent })) {
    expect(a.status, what).toBe(403);
    expect(a.body, what).toMatchObject({ message: MESSAGE_403_ROLE });
  }
  expect(cover.sent).toEqual({ cover: "ocean" });
  expect(icon.sent).toEqual({ icon: "🎯" });
  expect(wide.sent).toEqual({ settings: { width: "wide" } });
  expect(parent.sent).toEqual({ parentId: parentCandidate.id });

  // 3: reload: nothing changed (page and API)
  await page.reload();
  await expect(editorOf(page)).toBeVisible();
  await openOptions(page);
  await expect(page.getByRole("button", { name: "Delete doc" })).toBeDisabled();
  sameDoc(before, await getDoc(sajol, doc.id));
  const after = await getDoc(sajol, doc.id);
  expect({ icon: after.icon, cover: after.cover, settings: after.settings, parentId: after.parentId }).toEqual({ icon: "📝", cover: "indigo", settings: { width: "narrow" }, parentId: null });
  expect(baseline.people.nadia.role).toBe("guest");

  // T13 note (not a verdict): what the guest is told about the refusals
  const told = await page.getByRole("alert").count();
  test.info().annotations.push({ type: "observation", description: `guest's four refused panel PATCHes: alerts shown after reload = ${told}; the panel gives no inline message when a write is refused (Segmented/Section read the cached doc, so no control stays on the rejected value)` });
});

test("TC-6-10 Panel settings cannot be written to another org's doc", async ({ as, api }) => {
  const sajol = await api("sajol");
  const omar = await api("omar");
  const tag = Date.now().toString(36);
  const orgB = await makeDoc(omar, `Org B panel ${tag}`, docOf(para("b only")), { icon: "📌", cover: "forest", settings: { width: "narrow", font: "serif", fontSize: "sm" } });
  const own = await makeDoc(sajol, `Org A panel ${tag}`, docOf(para("a")));
  // control: the same PATCH on an own-org doc is accepted
  const ok = await json<{ settings: { width: string }; icon: string; cover: string }>(await sajol.patch(`documents/${own.id}`, { data: { settings: { width: "wide" }, icon: "🔥", cover: "ocean" } }), "own patch");
  expect(ok).toMatchObject({ settings: { width: "wide" }, icon: "🔥", cover: "ocean" });

  // 1: Org A token, Org B doc id
  await expectNotFound(await sajol.patch(`documents/${orgB.id}`, { data: { settings: { width: "wide" }, icon: "🔥", cover: "ocean" } }));

  // 2: Org B user opens the doc: original width, icon, cover (API and screen)
  const after = await getDoc(omar, orgB.id);
  sameDoc(orgB, after);
  expect({ icon: after.icon, cover: after.cover, settings: after.settings }).toEqual({ icon: "📌", cover: "forest", settings: { width: "narrow", font: "serif", fontSize: "sm" } });
  const page = await as("omar");
  await openDoc(page, orgB.id, orgB.title);
  await expect(page.getByTitle("Change icon")).toHaveText("📌");
  const panel = await openOptions(page);
  await expect(panel.getByRole("button", { name: "Narrow", exact: true })).toHaveClass(/bg-indigo-600/);
  await expect(panel.getByRole("button", { name: "Wide", exact: true })).not.toHaveClass(/bg-indigo-600/);
  await expect(panel.getByTitle("Forest")).toHaveClass(/ring-2/);
  await expect(panel.getByTitle("Ocean")).not.toHaveClass(/ring-2/);
});
