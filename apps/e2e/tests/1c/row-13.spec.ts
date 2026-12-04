import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { withSql } from "../1a/auth-helpers.js";
import { MESSAGE_403_ROLE, contentPatch, docOf, dropFile, editorOf, expectNotFound, filesUnder, getDoc, headerStatus, json, makeDoc, mkProject, nodesOf, openDoc, para, path, pngBytes, pollDoc, sameDoc, uploadPrefix, type Doc } from "./helpers.js";

type Attachment = { id: string; mimeType: string; documentId: string | null; filename: string; url: string; sizeBytes: number };
type Audit = { entries: { action: string; entityType: string; entityId: string; actor: { id: string; name: string } | null }[] };
const png = { name: "diagram.png", mime: "image/png" };

/** Attachment rows of one doc, by uploader. ARRANGEMENT-FREE READ: the case names "attachments row"; no API lists a doc's attachments (GET /files takes channelId or taskId only). */
const attachmentRows = (docId: string, uploaderId?: string) =>
  withSql((sql) => sql<{ id: string; uploaded_by_id: string }[]>`select id, uploaded_by_id from attachments where document_id = ${docId} ${uploaderId ? sql`and uploaded_by_id = ${uploaderId}` : sql``}`);
const upload = (api: APIRequestContext, documentId: string, bytes = pngBytes(2000)) => api.post("files", { multipart: { file: { name: "probe.png", mimeType: "image/png", buffer: bytes }, documentId } });

test("TC-13-01 Drag-and-drop PNG inserts an image block at the drop position", async ({ as, api, baseline, finding }) => {
  finding("POST /files answers 201 with image/png but the response has no documentId: FilesService.shape() (apps/api/src/modules/files/files.service.ts:147) returns taskId and channelId but not documentId (or expenseId). The row itself is stored with document_id set (read back from attachments below), the doc embeds the file and serves it");
  test.slow();
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const project = await mkProject(sajol, "Riverside", [{ id: baseline.people.rafi.id, role: "contributor" }]); // throwaway stand-in for the read-only baseline project
  const doc = await makeDoc(rafi, "QA checklist", docOf(para("Paragraph one"), para("Paragraph two"), para("Paragraph three")), { projectId: project.id, body: "Paragraph one\nParagraph two\nParagraph three" });
  const bytes = pngBytes(400_000);
  expect(bytes.length).toBeGreaterThan(390_000);
  const page = await as("rafi");
  const ed = await openDoc(page, doc.id, "QA checklist");
  await expect(ed.locator("img")).toHaveCount(0); // control: no image before the drop

  const up = page.waitForResponse(path("files", "POST"));
  const saved = page.waitForResponse(contentPatch(doc.id));
  await dropFile(ed.getByText("Paragraph two"), { ...png, bytes });
  const res = await up;
  expect(res.status()).toBe(201);
  const att = (await res.json()) as Attachment;
  expect(att.mimeType).toBe("image/png");
  expect.soft(att.documentId, "response carries documentId").toBe(doc.id);
  // DB read, clause "documentId set": the stored row; no API lists a doc's attachments
  expect((await withSql((sql) => sql<{ document_id: string }[]>`select document_id from attachments where id = ${att.id}`))[0]?.document_id).toBe(doc.id);
  expect(att.sizeBytes).toBe(bytes.length);

  const img = ed.locator("[data-type=imageBlock] img");
  await expect(img).toHaveCount(1);
  await expect(img).toHaveAttribute("src", att.url);
  expect((await saved).status()).toBe(200);
  await expect(headerStatus(page)).toHaveText(/^Edited just now by Rafi$/);

  // position: the image is where the drop happened (inside/after paragraph two, before paragraph three)
  const order = await ed.locator("p, [data-type=imageBlock]").evaluateAll((els) => els.map((e) => (e.matches("[data-type=imageBlock]") ? "IMG" : e.textContent)));
  expect(order).toEqual(["Paragraph one", "Paragraph two", "IMG", "Paragraph three"]);
  const stored = await pollDoc(rafi, doc.id, (d) => nodesOf(d.content, "imageBlock").length === 1);
  const blocks = stored.content!.content!.map((n) => (n.type === "imageBlock" ? "IMG" : n.type === "paragraph" ? (n.content ?? []).map((t) => t.text).join("") : n.type));
  expect(blocks).toEqual(["Paragraph one", "Paragraph two", "IMG", "Paragraph three"]); // between paragraphs two and three, no paragraph split
  expect(nodesOf(stored.content, "imageBlock")[0]!.attrs).toMatchObject({ src: att.url, fileId: att.id });

  // the bytes are really served, and kept in the doc's storage prefix
  const served = await page.evaluate(async (u) => {
    const r = await fetch(u);
    return { status: r.status, type: r.headers.get("content-type"), size: (await r.arrayBuffer()).byteLength };
  }, att.url);
  expect(served).toEqual({ status: 200, type: "image/png", size: bytes.length });
  expect(filesUnder(uploadPrefix(baseline.orgA.id, doc.id))).toHaveLength(1);

  // reload: the image is still there and decodes
  await page.reload();
  const again = editorOf(page).locator("[data-type=imageBlock] img");
  await expect(again).toHaveCount(1);
  await expect.poll(() => again.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBeGreaterThan(0);

  // activity feed: an "edited" row by Rafi
  const audit = await json<Audit>(await sajol.get(`audit?entityType=document&q=${doc.id}&limit=200`), "audit");
  expect(audit.entries.filter((e) => e.entityId === doc.id).map((e) => `${e.action}:${e.actor?.name}`)).toContain("edited:Rafi");
});

test("TC-13-07 Guest cannot upload into a doc", async ({ as, api, baseline }) => {
  const sajol = await api("sajol");
  const nadiaApi = await api("nadia");
  const rafiApi = await api("rafi");
  const doc = await makeDoc(sajol, `Kickoff notes ${Date.now()}`, docOf(para("Agenda")), { body: "Agenda" });
  const before = await getDoc(sajol, doc.id);

  // control: a member's upload to the same doc works (so the refusals below are about the role, not the request)
  const ok = await upload(rafiApi, doc.id);
  expect(ok.status()).toBe(201);
  expect(await attachmentRows(doc.id, baseline.people.rafi.id)).toHaveLength(1);
  const prefix = uploadPrefix(baseline.orgA.id, doc.id);
  expect(filesUnder(prefix)).toHaveLength(1);

  // 1-2: drop in the editor as Nadia
  const page = await as("nadia");
  const ed = await openDoc(page, doc.id);
  await expect(ed).toContainText("Agenda");
  const up = page.waitForResponse(path("files", "POST"));
  await dropFile(ed.getByText("Agenda"), { ...png, bytes: pngBytes(2000) });
  const res = await up;
  expect(res.status()).toBe(403);
  expect(await res.json()).toMatchObject({ message: MESSAGE_403_ROLE });
  await expect(ed.locator("[data-type=imageBlock], img")).toHaveCount(0);

  // 3: POST /files directly with Nadia's token
  const direct = await upload(nadiaApi, doc.id);
  expect(direct.status()).toBe(403);
  expect(await direct.json()).toMatchObject({ message: MESSAGE_403_ROLE });

  // no block inserted (also after a reload), nothing stored from Nadia, doc untouched
  await page.reload();
  await expect(editorOf(page).locator("[data-type=imageBlock], img")).toHaveCount(0);
  expect(await attachmentRows(doc.id, baseline.people.nadia.id)).toHaveLength(0);
  expect(await attachmentRows(doc.id)).toHaveLength(1); // only Rafi's control upload
  expect(filesUnder(prefix)).toHaveLength(1);
  sameDoc(before, await getDoc(sajol, doc.id));
});

test("TC-13-08 Upload targeting another organisation's doc is refused", async ({ api, baseline }) => {
  const sajol = await api("sajol");
  const omar = await api("omar");
  const doc = await makeDoc(sajol, `Org A upload target ${Date.now()}`, docOf(para("a")), { body: "a" });
  const before: Doc = await getDoc(sajol, doc.id);
  const prefix = uploadPrefix(baseline.orgA.id, doc.id);
  expect(filesUnder(prefix)).toHaveLength(0);

  const res = await upload(omar, doc.id);
  await expectNotFound(res);
  expect(await attachmentRows(doc.id)).toHaveLength(0);
  expect(filesUnder(prefix)).toHaveLength(0);
  expect(filesUnder(uploadPrefix(baseline.orgB.id, doc.id))).toHaveLength(0); // nor was it written under Org B's own prefix
  sameDoc(before, await getDoc(sajol, doc.id));

  // control: Org A's own member can upload to this very doc, and both checks above then see it (they are not vacuous)
  const ok = await upload(sajol, doc.id);
  expect(ok.status()).toBe(201);
  expect(await attachmentRows(doc.id)).toHaveLength(1);
  expect(filesUnder(prefix)).toHaveLength(1);
});
