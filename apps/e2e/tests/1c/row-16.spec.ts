import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { contentPatch, docOf, editorOf, expectNotFound, getDoc, json, makeDoc, nodesOf, openDoc, para, path, selectLine, selectedText, type PmNode } from "./helpers.js";

type Comment = { id: string; body: string; quote: string | null; author: { id: string; name: string } | null; replies: Comment[] };
type Audit = { entries: { action: string; entityId: string; actor: { name: string } | null }[] };
const threads = async (api: APIRequestContext, docId: string) => json<Comment[]>(await api.get(`documents/${docId}/comments`), "comments");
const addComment = async (api: APIRequestContext, docId: string, data: Record<string, unknown>) => json<Comment>(await api.post(`documents/${docId}/comments`, { data }), "add comment");
/** Content with the text of each comment wrapped in a comment mark (what the editor saves after "Comment"). */
const markedDoc = (marks: { id: string; text: string }[]): PmNode =>
  docOf(...marks.map((m) => ({ type: "paragraph", content: [{ type: "text", text: m.text, marks: [{ type: "commentMark", attrs: { commentId: m.id } }] }] })));

test("TC-16-01 Comment on a selection creates a thread and a highlight", async ({ as, api }) => {
  test.slow();
  const sajol = await api("sajol");
  const title = `Kickoff notes ${Date.now().toString(36)}`;
  const doc = await makeDoc(sajol, title, docOf(para("Launch is 14 Oct")), { body: "Launch is 14 Oct" });
  const page = await as("sajol");
  const ed = await openDoc(page, doc.id, title);
  const toggle = page.getByTestId("doc-comments-toggle");
  await expect(toggle).toHaveText("💬"); // control: no open comments yet
  await expect(ed.locator(".doc-comment-mark")).toHaveCount(0);

  // 1: select the text
  await ed.getByText("Launch is 14 Oct").click();
  await selectLine(page);
  expect(await selectedText(page)).toBe("Launch is 14 Oct");
  // 2: the floating toolbar's Comment button opens the composer with the quote
  await page.getByRole("button", { name: "💬 Comment" }).click();
  const composer = page.getByTestId("doc-comment-composer");
  await expect(composer).toBeVisible();
  await expect(composer).toContainText("“Launch is 14 Oct”");
  // 3: write it and post
  await composer.getByRole("textbox").fill("Confirm with client");
  const posted = page.waitForResponse(path(`documents/${doc.id}/comments`, "POST"));
  const marked = page.waitForResponse(contentPatch(doc.id)); // the highlight is a content change
  await composer.getByRole("button", { name: "Comment", exact: true }).click();
  const res = await posted;
  expect(res.status()).toBe(201);
  const created = (await res.json()) as Comment;
  expect(created).toMatchObject({ quote: "Launch is 14 Oct", body: "Confirm with client" });
  expect(created.author?.name).toBe("Sajol");
  expect((await marked).status()).toBe(200);

  const mark = ed.locator(`span.doc-comment-mark[data-comment-id="${created.id}"]`);
  await expect(mark).toHaveText("Launch is 14 Oct");
  await expect(toggle).toHaveText("💬 1");
  await expect(composer).toHaveCount(0);

  // the highlight is saved with the doc
  const stored = await getDoc(sajol, doc.id);
  const marks = nodesOf(stored.content, "text").flatMap((t) => t.marks ?? []).filter((m) => m.type === "commentMark");
  expect(marks.map((m) => m.attrs?.commentId)).toEqual([created.id]);

  // 4: reload: highlight and thread are still there
  await page.reload();
  await expect(editorOf(page).locator(`span.doc-comment-mark[data-comment-id="${created.id}"]`)).toHaveText("Launch is 14 Oct");
  await expect(page.getByTestId("doc-comments-toggle")).toHaveText("💬 1");
  await page.getByTestId("doc-comments-toggle").click();
  const panel = page.getByTestId("doc-comments");
  await expect(panel).toContainText("Confirm with client");
  await expect(panel).toContainText("“Launch is 14 Oct”");
  expect((await threads(sajol, doc.id)).map((t) => [t.body, t.quote])).toEqual([["Confirm with client", "Launch is 14 Oct"]]);

  // activity feed: "Sajol commented"
  const audit = await json<Audit>(await sajol.get(`audit?entityType=document&q=${doc.id}&limit=200`), "audit");
  expect(audit.entries.filter((e) => e.entityId === doc.id).map((e) => `${e.actor?.name} ${e.action}`)).toContain("Sajol commented");
});

test("TC-16-05 Only the author or an admin can delete a comment", async ({ as, api }) => {
  test.slow();
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const tag = Date.now().toString(36);
  const doc = await makeDoc(sajol, `Comment delete ${tag}`, docOf(para("seed")), { body: "seed" });
  const c1 = await addComment(sajol, doc.id, { body: "C1 by Sajol", quote: "alpha one" });
  const c2 = await addComment(rafi, doc.id, { body: "C2 by Rafi", quote: "beta two" });
  expect((await sajol.patch(`documents/${doc.id}`, { data: { content: markedDoc([{ id: c1.id, text: "alpha one" }, { id: c2.id, text: "beta two" }]), body: "alpha one\nbeta two" } })).status()).toBe(200);

  const page = await as("rafi");
  const ed = await openDoc(page, doc.id);
  const mark = (id: string) => ed.locator(`span.doc-comment-mark[data-comment-id="${id}"]`);
  await expect(mark(c1.id)).toHaveText("alpha one");
  await expect(mark(c2.id)).toHaveText("beta two");
  await page.getByTestId("doc-comments-toggle").click();
  const panel = page.getByTestId("doc-comments");
  const thread = (id: string) => panel.locator(`[data-thread="${id}"]`);
  await expect(thread(c1.id)).toContainText("C1 by Sajol");

  // 1: Rafi clicks x on C1 -> 403, C1 stays
  const refused = page.waitForResponse(path(`documents/${doc.id}/comments/${c1.id}`, "DELETE"));
  await thread(c1.id).getByTitle("Delete").first().click();
  const r1 = await refused;
  expect(r1.status()).toBe(403);
  expect(await r1.json()).toMatchObject({ message: "Only the author or an admin can delete this comment" });
  await expect(thread(c1.id)).toBeVisible();
  await expect(mark(c1.id)).toHaveCount(1);
  expect((await threads(sajol, doc.id)).map((t) => t.id)).toEqual([c1.id, c2.id]);

  // 2: Rafi clicks x on C2 -> deleted, highlight removed
  const deleted = page.waitForResponse(path(`documents/${doc.id}/comments/${c2.id}`, "DELETE"));
  await thread(c2.id).getByTitle("Delete").first().click();
  const r2 = await deleted;
  expect(r2.status()).toBe(200);
  expect(await r2.json()).toEqual({ id: c2.id, deleted: true });
  await expect(thread(c2.id)).toHaveCount(0);
  await expect(mark(c2.id)).toHaveCount(0);
  await expect(mark(c1.id)).toHaveCount(1);
  expect((await threads(sajol, doc.id)).map((t) => t.id)).toEqual([c1.id]);

  // 3: Sakif (owner) deletes C1
  const owner = await as("sakif");
  await openDoc(owner, doc.id);
  await owner.getByTestId("doc-comments-toggle").click();
  const ownerThread = owner.getByTestId("doc-comments").locator(`[data-thread="${c1.id}"]`);
  await expect(ownerThread).toContainText("C1 by Sajol");
  const gone = owner.waitForResponse(path(`documents/${doc.id}/comments/${c1.id}`, "DELETE"));
  await ownerThread.getByTitle("Delete").first().click();
  const r3 = await gone;
  expect(r3.status()).toBe(200);
  expect(await r3.json()).toEqual({ id: c1.id, deleted: true });
  await expect(ownerThread).toHaveCount(0);
  expect(await threads(sajol, doc.id)).toEqual([]);
});

test("TC-16-07 Comments on a doc from another organisation", async ({ api }) => {
  const sajol = await api("sajol");
  const omar = await api("omar");
  const tag = Date.now();
  const orgB = await makeDoc(omar, `Org B comments ${tag}`, docOf(para("b")), { body: "b" });
  const bComment = await addComment(omar, orgB.id, { body: "Org B secret thread" });
  const orgA = await makeDoc(sajol, `Org A comments ${tag}`, docOf(para("a")), { body: "a" });

  // control: the same three calls on an own-org doc work (GET, POST, reply to a thread of the same doc)
  const own = await addComment(sajol, orgA.id, { body: "own thread" });
  expect((await sajol.get(`documents/${orgA.id}/comments`)).status()).toBe(200);
  const reply = await sajol.post(`documents/${orgA.id}/comments`, { data: { body: "own reply", parentId: own.id } });
  expect(reply.status()).toBe(201);
  const ownBefore = await threads(sajol, orgA.id);

  // 1-2: Org B doc
  const list = await sajol.get(`documents/${orgB.id}/comments`);
  await expectNotFound(list);
  expect(await list.text()).not.toContain("Org B secret thread");
  await expectNotFound(await sajol.post(`documents/${orgB.id}/comments`, { data: { body: "intrusion" } }));
  // 3: parentId from another organisation, on an Org A doc
  const bad = await sajol.post(`documents/${orgA.id}/comments`, { data: { body: "adopted", parentId: bComment.id } });
  await expectNotFound(bad, "Thread not found");

  // nothing changed on either side
  expect((await threads(omar, orgB.id)).map((t) => [t.id, t.body, t.replies.length])).toEqual([[bComment.id, "Org B secret thread", 0]]);
  expect(await threads(sajol, orgA.id)).toEqual(ownBefore);
});
