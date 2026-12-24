import { test, expect } from "../../src/fixtures.js";
import { docOf, expectNotFound, getDoc, json, makeDoc, mkProject, openDoc, para, path, type Doc } from "./helpers.js";

type Msg = { body: string; kind: string };

test("TC-17-01 Add a subpage from the ⋯ menu", async ({ as, api }) => {
  test.slow();
  const sajol = await api("sajol");
  const project = await mkProject(sajol, "Riverside"); // throwaway stand-in for the read-only baseline project
  const tag = Date.now().toString(36);
  const title = `Project brief ${tag}`;
  const brief = await makeDoc(sajol, title, docOf(para("brief body")), { projectId: project.id, body: "brief body" });
  expect(brief.children).toHaveLength(0); // control: no subpages yet
  const page = await as("sajol");
  await openDoc(page, brief.id, title);

  // 1: ⋯ > Add subpage
  const created = page.waitForResponse(path("documents", "POST"));
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("button", { name: "Add subpage", exact: true }).click();
  const res = await created;
  expect([200, 201]).toContain(res.status());
  const child = (await res.json()) as Doc;
  expect(child).toMatchObject({ title: "Untitled page", parentId: brief.id, projectId: project.id });

  // 2: navigation, breadcrumb, sidebar
  await expect(page).toHaveURL(new RegExp(`/docs/${child.id}$`));
  await expect(page.getByPlaceholder("Untitled")).toHaveValue("Untitled page");
  const crumb = page.getByText("Untitled page", { exact: true }).locator("..");
  await expect(crumb.getByRole("link")).toHaveText(["Docs", title]);
  await expect(crumb).toHaveText(new RegExp(`^Docs\\s*/\\s*${title}\\s*/\\s*Untitled page`));

  // sidebar: the child is indented under the brief (the page tree lives on the Docs index)
  await page.getByRole("link", { name: "Docs", exact: true }).first().click();
  await expect(page).toHaveURL(/\/docs$/);
  const tree = page.getByRole("complementary");
  const briefLink = tree.getByRole("link", { name: title }).last(); // the Recent list above the tree can show the same doc
  const childLink = tree.getByRole("link", { name: "Untitled page" }).last();
  await expect(briefLink).toBeVisible();
  await expect(childLink).toBeVisible();
  const [bBox, cBox] = [(await briefLink.boundingBox())!, (await childLink.boundingBox())!];
  expect(cBox.x, "child indented under its parent").toBeGreaterThan(bBox.x + 8);
  expect(cBox.y).toBeGreaterThan(bBox.y);

  // 3: back on the brief, the Subpages section lists it
  await briefLink.click();
  await expect(page).toHaveURL(new RegExp(`/docs/${brief.id}$`));
  const subpages = page.getByText("Subpages", { exact: true }).locator("..");
  await expect(subpages.getByRole("link", { name: /Untitled page/ })).toHaveAttribute("href", `/docs/${child.id}`);
  expect((await getDoc(sajol, brief.id)).children.map((c) => c.id)).toEqual([child.id]);

  // the project channel announces it
  const detail = await json<{ stats: { channelId: string } }>(await sajol.get(`projects/${project.id}`), "project");
  const msgs = await json<Msg[]>(await sajol.get(`chat/channels/${detail.stats.channelId}/messages`), "messages");
  expect(msgs.map((m) => m.body)).toContain("shared the doc “Untitled page”");
});

test("TC-17-07 Parent id from another organisation is rejected", async ({ api }) => {
  const sajol = await api("sajol");
  const omar = await api("omar");
  const tag = Date.now().toString(36);
  const orgB = await makeDoc(omar, `Org B parent ${tag}`, docOf(para("b")), { body: "b" });
  const orgA = await makeDoc(sajol, `Org A child ${tag}`, docOf(para("a")), { body: "a" });
  const bBefore = await getDoc(omar, orgB.id);
  const aBefore = await getDoc(sajol, orgA.id);

  // control: an own-org parent works for both calls
  const parent = await makeDoc(sajol, `Org A parent ${tag}`, docOf(para("p")), { body: "p" });
  const okCreate = await sajol.post("documents", { data: { title: `ok ${tag}`, parentId: parent.id } });
  expect(okCreate.ok()).toBe(true);
  const okPatch = await sajol.patch(`documents/${orgA.id}`, { data: { parentId: parent.id } });
  expect(okPatch.status()).toBe(200);
  expect((await getDoc(sajol, orgA.id)).parentId).toBe(parent.id);
  expect((await sajol.patch(`documents/${orgA.id}`, { data: { parentId: null } })).status()).toBe(200); // back to unparented

  // 1: create under an Org B doc
  const title = `x ${tag}`;
  await expectNotFound(await sajol.post("documents", { data: { title, parentId: orgB.id } }));
  // 2: re-parent an Org A doc under an Org B doc
  await expectNotFound(await sajol.patch(`documents/${orgA.id}`, { data: { parentId: orgB.id } }), "Parent document not found");

  // no cross-org parent link is stored, on either side
  expect((await getDoc(sajol, orgA.id)).parentId).toBeNull();
  const bAfter = await getDoc(omar, orgB.id);
  expect(bAfter.children).toEqual([]);
  expect(bAfter.updatedAt).toBe(bBefore.updatedAt);
  const mine = await json<{ title: string; parentId: string | null }[]>(await sajol.get(`documents?q=${encodeURIComponent(title)}`), "list");
  expect(mine.filter((d) => d.title === title)).toEqual([]); // the refused create left no "x" doc behind
  expect(aBefore.parentId).toBeNull();
});
