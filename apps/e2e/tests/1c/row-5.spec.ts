import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { docOf, expectNotFound, getDoc, json, makeDoc, nodesOf, openDoc, para, path, sameDoc, type Doc } from "./helpers.js";

const MESSAGE_403 = "Requires role: owner or admin or member";
type Audit = { entries: { action: string; entityType: string; entityId: string; actor: { id: string; name: string } | null }[] };
/** Audit rows (admin API) for one doc: action + actor name. */
const auditOf = async (admin: APIRequestContext, docId: string) =>
  (await json<Audit>(await admin.get(`audit?entityType=document&q=${docId}&limit=200`), "audit")).entries.filter((e) => e.entityId === docId).map((e) => `${e.action}:${e.actor?.name ?? "-"}`);
const rowsOf = (d: Doc) => nodesOf(d.content, "tableRow");

test("TC-5-01 Rename via title input updates breadcrumb, tree and cards", async ({ as, api }) => {
  const sajol = await api("sajol");
  const uid = Date.now().toString(36);
  const title = `Dotbox launch brief ${uid}`;
  const doc = await makeDoc(sajol, "Untitled document", docOf(para("body")));
  const page = await as("sajol");
  const index = await page.context().newPage(); // the Docs index, open in a second tab
  await index.goto("/docs");
  await expect(index.getByRole("link", { name: "Untitled document" }).first()).toBeVisible();

  await openDoc(page, doc.id, "Untitled document");
  const input = page.getByPlaceholder("Untitled");
  await input.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(title);
  const patched = page.waitForResponse(path(`documents/${doc.id}`, "PATCH"));
  await page.keyboard.press("Enter");
  const res = await patched;
  expect(res.status()).toBe(200);
  expect(res.request().postDataJSON()).toEqual({ title });
  await expect(input).not.toBeFocused(); // the input blurs

  await expect(page.getByText(title, { exact: true })).toHaveCount(1); // breadcrumb leaf (an input's value is not text)
  await expect(page.getByText(title, { exact: true }).locator("..").getByRole("link", { name: "Docs", exact: true })).toBeVisible();
  await expect(page.getByText(/^Edited just now by Sajol$/)).toBeVisible();
  expect((await getDoc(sajol, doc.id)).title).toBe(title);

  await index.reload();
  await expect(index.getByRole("complementary").getByRole("link", { name: title }).last()).toBeVisible(); // tree entry (the Recent list above it can show the same doc)
  await expect(index.getByRole("link", { name: new RegExp(title) }).filter({ hasText: "body" })).toBeVisible(); // card
  await expect(index.getByRole("link", { name: /Untitled document/ }).filter({ hasText: "body" })).toHaveCount(0); // the old title is gone from the card
});

test("TC-5-05 Duplicate creates \"(copy)\" with content, look and placement preserved", async ({ as, api }) => {
  const sajol = await api("sajol");
  const uid = Date.now().toString(36);
  const project = await json<{ id: string; name: string }>(await sajol.post("projects", { data: { name: `Dotbox ${uid}` } }), "create project");
  const parent = await makeDoc(sajol, `Client docs ${uid}`, docOf(para("parent")));
  const content = docOf(
    para("Launch brief"),
    { type: "table", content: [{ type: "tableRow", content: [{ type: "tableHeader", content: [para("H")] }, { type: "tableHeader", content: [para("I")] }] }, { type: "tableRow", content: [{ type: "tableCell", content: [para("a")] }, { type: "tableCell", content: [para("b")] }] }] },
    { type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [para("done")] }, { type: "taskItem", attrs: { checked: false }, content: [para("todo")] }] },
  );
  const title = `Dotbox launch brief ${uid}`;
  const src = await makeDoc(sajol, title, content, { icon: "🚀", cover: "sunset", settings: { font: "serif", fontSize: "lg", width: "wide" }, parentId: parent.id, projectId: project.id });
  // things that must NOT be copied: a comment, a saved version, a star and an attached link (the source has them, so "empty on the copy" is not vacuous)
  await json(await sajol.post(`documents/${src.id}/comments`, { data: { body: "source comment" } }), "comment");
  await json(await sajol.post(`documents/${src.id}/versions`, { data: { label: "v1" } }), "version");
  await json(await sajol.post(`documents/${src.id}/star`), "star");
  await json(await sajol.post(`documents/${src.id}/links`, { data: { entityType: "project", entityId: project.id } }), "link");
  const source = await getDoc(sajol, src.id);
  expect(source.starred).toBe(true);
  expect(source.links).toHaveLength(1);
  expect(await json<unknown[]>(await sajol.get(`documents/${src.id}/comments`), "src comments")).not.toHaveLength(0);
  expect(await json<unknown[]>(await sajol.get(`documents/${src.id}/versions`), "src versions")).not.toHaveLength(0);

  const page = await as("sajol");
  await openDoc(page, src.id, title);
  const dup = page.waitForResponse(path(`documents/${src.id}/duplicate`, "POST"));
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("button", { name: "Duplicate", exact: true }).click();
  const res = await dup;
  expect([200, 201]).toContain(res.status());
  const copy = (await res.json()) as Doc;
  expect(copy.id).not.toBe(src.id);
  await expect(page).toHaveURL(new RegExp(`/docs/${copy.id}$`));
  await expect(page.getByPlaceholder("Untitled")).toHaveValue(`${title} (copy)`);
  await expect(page.getByTitle("Change icon")).toHaveText("🚀");
  await expect(page.getByText(`${title} (copy)`, { exact: true }).locator("..").getByRole("link")).toHaveText(["Docs", parent.title]); // breadcrumb
  await expect(page.getByRole("combobox").filter({ hasText: "No project" })).toHaveValue(project.id);

  const c = await getDoc(sajol, copy.id);
  expect(c.title).toBe(`${title} (copy)`);
  expect(c.content).toEqual(source.content);
  expect(c.body).toBe(source.body);
  expect([c.icon, c.cover, c.settings, c.parentId, c.projectId]).toEqual([source.icon, source.cover, source.settings, source.parentId, source.projectId]);
  expect(rowsOf(c)).toHaveLength(2);
  expect(nodesOf(c.content, "taskItem")).toHaveLength(2);
  // not copied: comments, versions, star, attached links
  expect(await json<unknown[]>(await sajol.get(`documents/${copy.id}/comments`), "copy comments")).toHaveLength(0);
  expect(await json<unknown[]>(await sajol.get(`documents/${copy.id}/versions`), "copy versions")).toHaveLength(0);
  expect(c.starred).toBe(false);
  expect(c.links).toHaveLength(0);

  // project chat channel line, activity "created", the author follows the copy
  const detail = await json<{ stats: { channelId: string } }>(await sajol.get(`projects/${project.id}`), "project");
  const msgs = await json<{ body: string; kind: string }[]>(await sajol.get(`chat/channels/${detail.stats.channelId}/messages`), "messages");
  expect(msgs.map((m) => m.body)).toContain(`shared the doc “${title} (copy)”`);
  expect(await auditOf(sajol, copy.id)).toContain("created:Sajol");
  const follows = await json<{ entityType: string; entityId: string }[]>(await sajol.get("notifications/follows"), "follows");
  expect(follows.some((f) => f.entityType === "document" && f.entityId === copy.id)).toBe(true);
});

test("TC-5-10 Author deletes a doc with subpages; children re-parent", async ({ as, api }) => {
  const sajol = await api("sajol");
  const uid = Date.now().toString(36);
  const clientDocs = await makeDoc(sajol, `Client docs ${uid}`, docOf(para("parent")));
  const title = `Dotbox launch brief ${uid}`;
  const brief = await makeDoc(sajol, title, docOf(para("brief")), { parentId: clientDocs.id });
  const timeline = await makeDoc(sajol, `Timeline ${uid}`, docOf(para("timeline")), { parentId: brief.id });
  const listed = async (q?: string) => (await json<{ id: string }[]>(await sajol.get(`documents${q ? `?q=${encodeURIComponent(q)}` : ""}`), "list docs")).map((d) => d.id);
  expect(await listed()).toContain(brief.id); // control: listed and searchable before
  expect(await listed(uid)).toContain(brief.id);

  const page = await as("sajol");
  await openDoc(page, brief.id, title);
  const del = page.waitForResponse(path(`documents/${brief.id}`, "DELETE"));
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  const res = await del;
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ id: brief.id, archived: true });
  await expect(page).toHaveURL(/\/docs$/);
  await expect(page.getByRole("link", { name: new RegExp(title) })).toHaveCount(0); // tree and cards
  await expect(page.getByRole("link", { name: new RegExp(`Timeline ${uid}`) }).first()).toBeVisible(); // control: its sibling content is still listed

  expect(await listed()).not.toContain(brief.id);
  expect(await listed(uid)).not.toContain(brief.id);
  expect(await listed(uid)).toContain(timeline.id);
  const archived = await sajol.get(`documents/${brief.id}`); // archive, not hard delete: direct links still open
  expect(archived.status()).toBe(200);
  expect((await archived.json()).title).toBe(title);
  expect(await auditOf(sajol, brief.id)).toContain("deleted:Sajol");

  await openDoc(page, timeline.id, `Timeline ${uid}`);
  const crumb = page.getByText(`Timeline ${uid}`, { exact: true }).locator("..");
  await expect(page.getByText(`Timeline ${uid}`, { exact: true })).toHaveCount(1);
  await expect(crumb.getByRole("link")).toHaveText(["Docs", `Client docs ${uid}`]); // Docs / Client docs / Timeline
  expect((await getDoc(sajol, timeline.id)).parent).toMatchObject({ id: clientDocs.id, title: `Client docs ${uid}` });
});

test("TC-5-11 Non-author member cannot delete; owner can", async ({ as, api, finding }) => {
  test.slow(); // several browser contexts and a doc round-trip each; the full 1a+1b+1c run keeps four workers busy
  finding("On the Docs index card menu the Delete item is enabled for a non-author member; the request is refused with 403 but the UI shows no error and no message (the card's delete mutation has no onError, DocsPage.tsx), so the failure is silent. Everything else in the case holds");
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const uid = Date.now().toString(36);
  const title = `Dotbox launch brief ${uid}`;
  const doc = await makeDoc(sajol, title, docOf(para("authored by Sajol")));

  // 1: Rafi opens the doc: Delete (menu) and Delete doc (Options > Actions) are disabled
  const page = await as("rafi");
  await openDoc(page, doc.id, title);
  await page.getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("button", { name: "Delete", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Duplicate", exact: true })).toBeEnabled(); // control: the menu itself works
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await expect(page.getByRole("button", { name: "Delete doc" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Duplicate doc" })).toBeEnabled();

  // 2: API
  const direct = await rafi.delete(`documents/${doc.id}`);
  expect(direct.status()).toBe(403);
  expect(await direct.json()).toMatchObject({ message: "Only the author or an admin can delete this document" });

  // 3: the Docs index card: enabled, refused with 403, doc stays, error should be visible
  await page.goto("/docs");
  const card = page.getByRole("link", { name: new RegExp(title) }).filter({ hasText: "authored by Sajol" });
  await card.hover();
  await card.getByRole("button", { name: "More actions" }).click();
  const del = page.getByRole("button", { name: "Delete", exact: true });
  await expect(del).toBeEnabled();
  const refused = page.waitForResponse(path(`documents/${doc.id}`, "DELETE"));
  await del.click();
  const r = await refused;
  expect(r.status()).toBe(403);
  expect(await r.json()).toMatchObject({ message: "Only the author or an admin can delete this document" });
  expect((await sajol.get(`documents/${doc.id}`)).status()).toBe(200);
  expect((await getDoc(sajol, doc.id)).title).toBe(title);
  expect((await json<{ id: string }[]>(await rafi.get("documents"), "list")).map((d) => d.id)).toContain(doc.id);
  await expect.soft(page.getByText(/only the author|can.?t delete|couldn.?t delete|not allowed|failed/i), "the UI surfaces the refusal").toBeVisible();

  // 4: the owner deletes from the doc page
  const owner = await as("sakif");
  await openDoc(owner, doc.id, title);
  const ok = owner.waitForResponse(path(`documents/${doc.id}`, "DELETE"));
  await owner.getByRole("button", { name: "More actions" }).click();
  await owner.getByRole("button", { name: "Delete", exact: true }).click();
  const o = await ok;
  expect(o.status()).toBe(200);
  expect(await o.json()).toEqual({ id: doc.id, archived: true });
  expect((await json<{ id: string }[]>(await sajol.get("documents"), "list")).map((d) => d.id)).not.toContain(doc.id);
});

test("TC-5-12 Guest and client roles are blocked from every doc action", async ({ api, caseDrift }) => {
  caseDrift("Orbit has no client membership role (enum owner|admin|member|guest); the case's \"client-role membership\" is mapped onto the baseline guest Kim, next to Nadia");
  const sajol = await api("sajol");
  const uid = Date.now().toString(36);
  const newParent = await makeDoc(sajol, `Move target ${uid}`, docOf(para("target")));
  const mk = () => makeDoc(sajol, `Guarded ${uid}`, docOf(para("guarded")));
  const doc = await mk();
  const before = await getDoc(sajol, doc.id);
  const auditBefore = await auditOf(sajol, doc.id);
  const attempts = (a: APIRequestContext, id: string) => [
    ["PATCH title", () => a.patch(`documents/${id}`, { data: { title: "x" } })],
    ["POST duplicate", () => a.post(`documents/${id}/duplicate`)],
    ["PATCH parentId", () => a.patch(`documents/${id}`, { data: { parentId: newParent.id } })],
    ["DELETE", () => a.delete(`documents/${id}`)],
  ] as const;

  // Positive control: the same four calls succeed for a member-level user on a throwaway doc.
  const rafi = await api("rafi");
  const ctlDoc = await makeDoc(rafi, `Guarded control ${uid}`, docOf(para("guarded"))); // Rafi is its author, so DELETE is his to do
  const outcomes: Record<string, number> = {};
  for (const [name, call] of attempts(rafi, ctlDoc.id)) outcomes[name] = (await call()).status();
  expect(outcomes).toMatchObject({ "PATCH title": 200, "PATCH parentId": 200, DELETE: 200 });
  expect([200, 201]).toContain(outcomes["POST duplicate"]);

  for (const who of ["nadia", "kim"] as const) {
    const a = await api(who);
    for (const [name, call] of attempts(a, doc.id)) {
      const res = await call();
      expect(res.status(), `${who} ${name}`).toBe(403);
      expect(await res.json(), `${who} ${name}`).toMatchObject({ message: MESSAGE_403 });
    }
  }
  const after = await getDoc(sajol, doc.id);
  sameDoc(before, after);
  expect(after.settings).toEqual(before.settings);
  expect(await auditOf(sajol, doc.id)).toEqual(auditBefore); // no activity rows written
  const same = (await json<{ title: string }[]>(await sajol.get(`documents?q=${encodeURIComponent(`Guarded ${uid}`)}`), "list")).filter((d) => d.title.startsWith(`Guarded ${uid}`));
  expect(same.map((d) => d.title)).toEqual([`Guarded ${uid}`]); // no copy was made by the refused guests
});

test("TC-5-13 Actions against another organization's doc return 404", async ({ api }) => {
  const sajol = await api("sajol");
  const omar = await api("omar");
  const uid = Date.now().toString(36);
  const orgB = await makeDoc(omar, `Org B doc ${uid}`, docOf(para("B only")));
  const parent = await makeDoc(sajol, `Org A parent ${uid}`, docOf(para("parent")));
  const orgA = await makeDoc(sajol, `Org A doc ${uid}`, docOf(para("A only")), { parentId: parent.id });
  const bBefore = await getDoc(omar, orgB.id);
  const aBefore = await getDoc(sajol, orgA.id);

  // Positive control: the same calls work on Sajol's own docs.
  expect((await sajol.patch(`documents/${orgA.id}`, { data: { title: `Org A doc ${uid} renamed` } })).status()).toBe(200);
  const ctlDup = await sajol.post(`documents/${orgA.id}/duplicate`);
  expect([200, 201]).toContain(ctlDup.status());

  await expectNotFound(await sajol.patch(`documents/${orgB.id}`, { data: { title: "pwned" } }));
  await expectNotFound(await sajol.post(`documents/${orgB.id}/duplicate`));
  await expectNotFound(await sajol.delete(`documents/${orgB.id}`));
  await expectNotFound(await sajol.patch(`documents/${orgA.id}`, { data: { parentId: orgB.id } }), "Parent document not found");

  sameDoc(bBefore, await getDoc(omar, orgB.id));
  const aAfter = await getDoc(sajol, orgA.id);
  expect(aAfter.parentId).toBe(parent.id);
  expect(aAfter.content).toEqual(aBefore.content);
  const bList = await json<{ title: string; id: string }[]>(await omar.get("documents"), "org B list");
  expect(bList.filter((d) => d.title.includes(`Org B doc ${uid}`)).map((d) => d.id)).toEqual([orgB.id]); // not archived, no copy made
});
