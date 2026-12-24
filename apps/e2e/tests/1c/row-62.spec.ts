import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ROLE, asInOrg, docOf, expectNotFound, getDoc, json, makeDoc, mkProject, openDoc, para, path, sameDoc } from "./helpers.js";

const NO_ACCESS = "You don't have access to this document";
const ONLY_AUTHOR = "Only the author or an admin can change access";
type Row = { id: string; title: string; excerpt: string; access: string };
type SearchResult = { groups: { type: string; items: { id: string; title: string; subtitle: string }[] }[] };
const list = async (api: APIRequestContext, qs = "") => json<Row[]>(await api.get(`documents${qs}`), `documents${qs}`);
const searchDocs = async (api: APIRequestContext, q: string) => ((await json<SearchResult>(await api.get(`search?q=${encodeURIComponent(q)}`), "search")).groups.find((g) => g.type === "document")?.items ?? []);
const optionsPanel = async (page: Page) => {
  await page.getByRole("button", { name: "Options", exact: true }).click();
  return page.getByText("Access", { exact: true }).locator("..");
};

test("TC-62-01 Restrict a doc to a named user; others lose access everywhere", async ({ as, api, baseline }) => {
  test.slow();
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const tania = await api("tania");
  const mina = await api("mina");
  const karim = await api("karim");
  const p = baseline.people;
  const tag = Date.now().toString(36);
  const project = await mkProject(sajol, "Riverside", [{ id: p.rafi.id, role: "contributor" }, { id: p.tania.id, role: "contributor" }, { id: p.karim.id, role: "contributor" }]); // throwaway stand-in for the baseline project
  const title = `Salary bands ${tag}`;
  const secret = `confidential band table ${tag}`;
  const doc = await makeDoc(rafi, title, docOf(para(secret)), { projectId: project.id, body: secret });
  const open = await makeDoc(sajol, `Team notes ${tag}`, docOf(para("everyone on the project")), { projectId: project.id, body: "everyone on the project" }); // control for Karim's views
  expect((await karim.get(`documents/${doc.id}`)).status()).toBe(200); // before: a default project doc, Karim (on the project) can open it

  // 1-2: Rafi restricts it to Tania
  const rafiPage = await as("rafi");
  await openDoc(rafiPage, doc.id, title);
  const access = await optionsPanel(rafiPage);
  const restrict = rafiPage.waitForResponse(path(`documents/${doc.id}/access`, "PATCH"));
  await access.getByText("🔒 Restricted").click();
  expect((await restrict).status()).toBe(200);
  const tick = rafiPage.waitForResponse(path(`documents/${doc.id}/access`, "PATCH"));
  await access.getByRole("checkbox", { name: /Tania/ }).check();
  const ticked = await tick;
  expect(ticked.status()).toBe(200);
  expect(ticked.request().postDataJSON()).toMatchObject({ access: "restricted", userIds: [p.tania.id] });
  const stored = await getDoc(rafi, doc.id);
  expect(stored).toMatchObject({ access: "restricted", accessUsers: [{ id: p.tania.id }] });
  await rafiPage.goto("/docs");
  await expect(rafiPage.getByRole("link", { name: new RegExp(title) }).filter({ has: rafiPage.getByTitle("Restricted") })).toBeVisible(); // the card shows the lock

  // 3: Tania opens it
  expect((await tania.get(`documents/${doc.id}`)).status()).toBe(200);
  const taniaPage = await as("tania");
  const taniaEd = await openDoc(taniaPage, doc.id, title);
  await expect(taniaEd).toContainText(secret);
  await taniaPage.goto("/docs");
  await expect(taniaPage.getByRole("link", { name: new RegExp(title) }).first()).toBeVisible(); // control: she sees it in grid, tree and search
  expect((await list(tania, `?q=${encodeURIComponent(title)}`)).map((d) => d.id)).toEqual([doc.id]);
  // 4: Mina (admin) opens it
  expect((await mina.get(`documents/${doc.id}`)).status()).toBe(200);
  const minaEd = await openDoc(await as("mina"), doc.id, title);
  await expect(minaEd).toContainText(secret);

  // 5: Karim
  const refused = await karim.get(`documents/${doc.id}`);
  expect(refused.status()).toBe(403);
  expect(await refused.json()).toMatchObject({ message: NO_ACCESS });
  const karimPage = await as("karim");
  await karimPage.goto(`/docs/${doc.id}`);
  await expect(karimPage.getByText("That document could not be found")).toBeVisible();
  await expect(karimPage.getByText(secret)).toHaveCount(0);
  await karimPage.goto("/docs");
  await expect(karimPage.getByRole("link", { name: new RegExp(`Team notes ${tag}`) }).first()).toBeVisible(); // control: the project's open doc is listed
  await expect(karimPage.getByRole("link", { name: new RegExp(title) })).toHaveCount(0); // grid and tree
  // search: the Docs page box, the palette, and the API (no excerpt leak)
  const q = karimPage.waitForResponse((r) => new URL(r.url()).pathname === "/api/documents" && new URL(r.url()).searchParams.get("q") === "Salary bands");
  await karimPage.getByPlaceholder("Search docs…").fill("Salary bands");
  await q;
  await expect(karimPage.getByText(secret)).toHaveCount(0);
  await karimPage.keyboard.press("ControlOrMeta+K");
  const palette = karimPage.getByTestId("global-search");
  const found = karimPage.waitForResponse((r) => new URL(r.url()).pathname === "/api/search" && new URL(r.url()).searchParams.get("q") === title);
  await palette.getByLabel("Search").fill(title);
  await found;
  await expect(palette.getByText(`Nothing matches “${title}”.`)).toBeVisible();
  const kList = await list(karim, `?q=${encodeURIComponent(title)}`);
  const kSearch = await searchDocs(karim, title);
  expect(kList).toEqual([]);
  expect(kSearch).toEqual([]);
  expect(JSON.stringify([kList, kSearch])).not.toContain(secret);
  expect((await list(karim)).map((d) => d.id)).not.toContain(doc.id);
  expect((await list(karim)).map((d) => d.id)).toContain(open.id);
  expect((await searchDocs(tania, title)).map((h) => h.id)).toEqual([doc.id]); // control: the same search finds it for Tania
});

test("TC-62-02 Default project doc follows project membership", async ({ api, baseline }) => {
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const tag = Date.now().toString(36);
  const harbour = await mkProject(sajol, "Harbour"); // throwaway; Rafi is not a member
  const doc = await makeDoc(sajol, `Kickoff notes ${tag}`, docOf(para("harbour kickoff")), { projectId: harbour.id, body: "harbour kickoff" });
  const state = async () => {
    const get = await rafi.get(`documents/${doc.id}`);
    const pdf = await rafi.get(`documents/${doc.id}/pdf`);
    const listed = await list(rafi, `?projectId=${harbour.id}`);
    return { get: get.status(), pdf: pdf.status(), pdfBytes: pdf.ok() ? (await pdf.body()).subarray(0, 4).toString("latin1") : null, listed: listed.map((d) => d.id) };
  };

  // 1: not a member
  expect(await state()).toEqual({ get: 403, pdf: 403, pdfBytes: null, listed: [] });
  // 2-3: Sajol adds Rafi
  await json(await sajol.post(`projects/${harbour.id}/members`, { data: { userIds: [baseline.people.rafi.id] } }), "add Rafi");
  const member = await state();
  expect({ ...member, listed: member.listed.includes(doc.id) }).toEqual({ get: 200, pdf: 200, pdfBytes: "%PDF", listed: true }); // the project's own starter-kit docs are listed too
  // 4: removed again: back to 403/403/[] immediately
  expect((await sajol.delete(`projects/${harbour.id}/members/${baseline.people.rafi.id}`)).ok()).toBe(true);
  expect(await state()).toEqual({ get: 403, pdf: 403, pdfBytes: null, listed: [] });
});

test("TC-62-05 Author and admins always keep access to a restricted doc", async ({ as, api }) => {
  test.slow();
  const rafi = await api("rafi");
  const karim = await api("karim");
  const tag = Date.now().toString(36);
  const title = `Restricted R ${tag}`;
  const doc = await makeDoc(rafi, title, docOf(para("first line")), { body: "first line" });
  await json(await rafi.patch(`documents/${doc.id}/access`, { data: { access: "restricted", userIds: [] } }), "restrict with an empty list");
  expect(await getDoc(rafi, doc.id)).toMatchObject({ access: "restricted", accessUsers: [], accessRoles: [] });

  // 1: Rafi opens R and edits a line
  const rafiPage = await as("rafi");
  const ed = await openDoc(rafiPage, doc.id, title);
  await ed.getByText("first line").click();
  await rafiPage.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
  const saved = rafiPage.waitForResponse((r) => path(`documents/${doc.id}`, "PATCH")(r) && r.request().postDataJSON()?.content !== undefined);
  await rafiPage.keyboard.type(" edited by Rafi");
  expect((await saved).status()).toBe(200);
  expect((await getDoc(rafi, doc.id)).body).toContain("edited by Rafi");
  const rafiAccess = await optionsPanel(rafiPage);
  for (const radio of await rafiAccess.getByRole("radio").all()) await expect(radio).toBeEnabled();

  // 2-3: Sakif (owner) and Mina (admin) open R, radios enabled
  for (const who of ["sakif", "mina"] as const) {
    const page = await as(who);
    const view = await openDoc(page, doc.id, title);
    await expect(view).toContainText("edited by Rafi");
    const access = await optionsPanel(page);
    await expect(access.getByRole("radio")).toHaveCount(2);
    for (const radio of await access.getByRole("radio").all()) await expect(radio, `${who}'s access radios`).toBeEnabled();
  }
  // 4: Karim (member) is refused, in the API and in the browser
  const refused = await karim.get(`documents/${doc.id}`);
  expect(refused.status()).toBe(403);
  expect(await refused.json()).toMatchObject({ message: NO_ACCESS });
  const karimPage = await as("karim");
  await karimPage.goto(`/docs/${doc.id}`);
  await expect(karimPage.getByText("That document could not be found")).toBeVisible();
});

test("TC-62-06 Non-author member cannot change access", async ({ as, api, baseline }) => {
  const rafi = await api("rafi");
  const tania = await api("tania");
  const tag = Date.now().toString(36);
  const title = `Rafi's restricted doc ${tag}`;
  const doc = await makeDoc(rafi, title, docOf(para("body")), { body: "body" });
  await json(await rafi.patch(`documents/${doc.id}/access`, { data: { access: "restricted", userIds: [baseline.people.tania.id] } }), "restrict to Tania");
  const before = await getDoc(rafi, doc.id);

  // 1-2: Tania opens Options > Access; everything is disabled
  const page = await as("tania");
  await openDoc(page, doc.id, title);
  const access = await optionsPanel(page);
  await expect(access.getByRole("radio")).toHaveCount(2);
  for (const radio of await access.getByRole("radio").all()) await expect(radio).toBeDisabled();
  const boxes = access.locator("input[type=checkbox]"); // the role chips and the people list
  expect(await boxes.count()).toBeGreaterThan(4);
  for (const box of await boxes.all()) await expect(box).toBeDisabled();
  await expect(access.getByText("Only the author or an admin can change access.")).toBeVisible();
  // control: the author sees the same panel enabled
  const authorPage = await as("rafi");
  await openDoc(authorPage, doc.id, title);
  const authorAccess = await optionsPanel(authorPage);
  for (const radio of await authorAccess.getByRole("radio").all()) await expect(radio).toBeEnabled();
  await expect(authorAccess.getByText("Only the author or an admin can change access.")).toHaveCount(0);

  // 3: Tania's token
  const res = await tania.patch(`documents/${doc.id}/access`, { data: { access: "default" } });
  expect(res.status()).toBe(403);
  expect(await res.json()).toMatchObject({ message: ONLY_AUTHOR });
  const after = await getDoc(rafi, doc.id);
  expect(after).toMatchObject({ access: "restricted", accessUsers: before.accessUsers });
  sameDoc(before, after);
});

test("TC-62-07 Guest cannot open project docs they are not shared on", async ({ api, baseline }) => {
  const sajol = await api("sajol");
  const nadia = await api("nadia");
  const tag = Date.now().toString(36);
  const riverside = await mkProject(sajol, "Riverside", [{ id: baseline.people.nadia.id, role: "viewer" }]); // Nadia's only project
  const harbour = await mkProject(sajol, "Harbour"); // Nadia is not a member
  const h = await makeDoc(sajol, `Harbour default doc ${tag}`, docOf(para("h")), { projectId: harbour.id, body: "h" });
  const r2 = await makeDoc(sajol, `Guests-only doc ${tag}`, docOf(para("r2")), { body: "r2" });
  await json(await sajol.patch(`documents/${r2.id}/access`, { data: { access: "restricted", roles: ["guest"] } }), "restrict to the Guests chip");
  const riversideDoc = await makeDoc(sajol, `Riverside default doc ${tag}`, docOf(para("rd")), { projectId: riverside.id, body: "rd" });
  const r2Before = await getDoc(sajol, r2.id);

  // 1-2
  const noH = await nadia.get(`documents/${h.id}`);
  expect(noH.status()).toBe(403);
  expect(await noH.json()).toMatchObject({ message: NO_ACCESS });
  expect((await nadia.get(`documents/${r2.id}`)).status()).toBe(200);
  // 3: the guest role is blocked from writing
  const patch = await nadia.patch(`documents/${r2.id}`, { data: { title: "x" } });
  expect(patch.status()).toBe(403);
  expect(await patch.json()).toMatchObject({ message: MESSAGE_403_ROLE });
  sameDoc(r2Before, await getDoc(sajol, r2.id));
  // 4: her document list
  const ids = (await list(nadia)).map((d) => d.id);
  expect(ids).toContain(r2.id);
  expect(ids).toContain(riversideDoc.id);
  expect(ids).not.toContain(h.id);
  expect((await list(nadia, `?projectId=${harbour.id}`)).map((d) => d.id)).toEqual([]);
});

test("TC-62-08 Doc ids from another organisation are invisible", async ({ api, baseline }) => {
  const sajol = await api("sajol");
  const omar = await api("omar");
  const tag = Date.now().toString(36);
  const b1 = await makeDoc(omar, `Org B doc ${tag}`, docOf(para("b1")), { body: "b1" });
  const before = await getDoc(omar, b1.id);
  const a1 = await makeDoc(sajol, `Org A doc ${tag}`, docOf(para("a1")), { body: "a1" });

  // control: the same three calls succeed on an own-org doc
  expect((await sajol.get(`documents/${a1.id}`)).status()).toBe(200);
  expect((await sajol.patch(`documents/${a1.id}/access`, { data: { access: "default" } })).status()).toBe(200);
  expect((await sajol.get(`documents/${a1.id}/pdf`)).status()).toBe(200);

  // 1-3: 404 "Document not found" (not 403)
  await expectNotFound(await sajol.get(`documents/${b1.id}`));
  await expectNotFound(await sajol.patch(`documents/${b1.id}/access`, { data: { access: "default" } }));
  await expectNotFound(await sajol.get(`documents/${b1.id}/pdf`));
  // 4: Org B's id in x-org-id with Sajol's token
  const p = baseline.people.sajol;
  const asB = await asInOrg(p.email, p.password, baseline.orgB.id);
  const refused = await asB.get(`documents/${b1.id}`);
  expect([401, 403]).toContain(refused.status());
  expect(await refused.text()).not.toContain(`Org B doc ${tag}`);
  await asB.dispose();
  sameDoc(before, await getDoc(omar, b1.id));
});

test("TC-62-12 Content PATCH by a viewer without access is refused", async ({ api, finding }) => {
  finding("P0: the document write paths never check the viewer. As Karim (a member with no access to a doc restricted to Sajol, who gets 403 on GET) PATCH title answers 200 (title became \"pwned\"), PATCH content answers 200 (content replaced), POST /duplicate answers 201 (an unrestricted copy of the doc is created, readable by anyone, so the restricted text leaks) and POST /links answers 201 (a project link was added). Cause: documents.controller.ts update/duplicate/addLink/removeLink/archive pass no viewer and DocumentsService.update()/duplicate()/addLink() call this.get(orgId, id) without the viewer (documents.service.ts: update l.199, addLink l.529, duplicate l.547; removeLink l.541 and archive l.562 likewise), while read paths (get, pdf, list, share, comments) do pass it. The case itself expects this to be a P0 defect");
  const sajol = await api("sajol");
  const karim = await api("karim");
  const tag = Date.now().toString(36);
  const riverside = await mkProject(sajol, "Riverside");
  const r = await makeDoc(sajol, `Restricted R ${tag}`, docOf(para("sajol only")), { body: "sajol only" });
  await json(await sajol.patch(`documents/${r.id}/access`, { data: { access: "restricted", userIds: [] } }), "restrict to its author");
  const before = await getDoc(sajol, r.id);
  expect((await karim.get(`documents/${r.id}`)).status()).toBe(403); // control: Karim cannot even read it

  const calls = {
    title: await karim.patch(`documents/${r.id}`, { data: { title: "pwned" } }),
    content: await karim.patch(`documents/${r.id}`, { data: { content: docOf(para("pwned body")), body: "x" } }),
    duplicate: await karim.post(`documents/${r.id}/duplicate`),
    link: await karim.post(`documents/${r.id}/links`, { data: { entityType: "project", entityId: riverside.id } }),
  };
  const statuses = Object.fromEntries(Object.entries(calls).map(([k, v]) => [k, v.status()]));
  expect.soft(statuses, "PATCH title, PATCH content, duplicate, add link").toEqual({ title: 403, content: 403, duplicate: 403, link: 403 });
  const after = await getDoc(sajol, r.id);
  expect.soft(after.title).toBe(before.title);
  expect.soft(after.content).toEqual(before.content);
  expect.soft(after.links).toEqual(before.links);
  // a copy of a doc Karim cannot read would be readable by him
  const copies = (await list(sajol, `?q=${encodeURIComponent(`${before.title} (copy)`)}`)).filter((d) => d.title === `${before.title} (copy)`);
  expect.soft(copies, "no copy of R was made").toEqual([]);
  // beyond the four calls: put R back, then let Karim duplicate it again and read the copy (can he reach the restricted text?)
  await sajol.patch(`documents/${r.id}`, { data: { title: before.title, content: before.content, body: before.body } });
  const second = await karim.post(`documents/${r.id}/duplicate`);
  if (second.ok()) {
    const copy = (await second.json()) as { id: string };
    const read = await karim.get(`documents/${copy.id}`);
    expect.soft(read.ok() && JSON.stringify((await read.json()).content).includes("sajol only"), "Karim can read the restricted text through a copy he made").toBe(false);
  }
});
