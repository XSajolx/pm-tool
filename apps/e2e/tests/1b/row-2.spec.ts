import { existsSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "../../src/fixtures.js";
import { E2E_DIR } from "../../src/stack-env.js";
import { json, makeTask, pdfBuffer, pngBuffer, project, signedIn, upload, workspace } from "./helpers.js";

type FileRow = { id: string; filename: string; mimeType: string; sizeBytes: number; url: string; uploadedBy: { id: string; name: string } | null };
const filesOf = async (api: Awaited<ReturnType<typeof workspace>>["ownerApi"], taskId: string) => json<FileRow[]>(await api.get(`files?taskId=${taskId}`), "list files");

test("TC-2-01 Attach two files via the Attach button", async ({ browser, baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Attach Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const title = `Attach target ${uid()}`;
  const task = await makeTask(ws.ownerApi, p.listId, title);

  const { page, ctx } = await signedIn(browser, rafi.acct);
  // Hold the upload for a moment so the transient "Uploading 2…" label can be observed on a local stack.
  await page.route("**/api/files", async (route) => {
    if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 800));
    await route.continue();
  });
  const posts: { status: number; body: any }[] = [];
  page.on("response", async (r) => {
    if (new URL(r.url()).pathname === "/api/files" && r.request().method() === "POST") posts.push({ status: r.status(), body: await r.json().catch(() => null) });
  });

  await page.goto(`/l/${p.listId}`);
  await page.getByText(title, { exact: true }).click();
  const block = page.getByTestId("task-attachments");
  await block.scrollIntoViewIfNeeded();
  await expect(block.getByText("Drop files here, paste a screenshot, or attach from your computer.")).toBeVisible();

  const chooser = page.waitForEvent("filechooser");
  await block.getByRole("button", { name: "📎 Attach" }).click();
  await (await chooser).setFiles([
    { name: "brief.pdf", mimeType: "application/pdf", buffer: pdfBuffer(1_258_291) }, // 1.2 MB as the block formats it
    { name: "mock.png", mimeType: "image/png", buffer: pngBuffer(409_600) }, // 400 KB
  ]);
  await expect(block.getByText("Uploading 2…")).toBeVisible();
  await expect(block.getByText(/Uploading/)).toHaveCount(0);

  await expect(block.getByRole("img", { name: "mock.png" })).toBeVisible(); // the image is a thumbnail, not a chip
  await expect(block.getByRole("link", { name: "mock.png" })).toHaveCount(1); // (the thumbnail's own link)
  const chip = block.locator("a", { hasText: "brief.pdf" }).locator("..");
  await expect(chip).toContainText("📕");
  await expect(chip).toContainText("1.2 MB");
  await expect(chip).toContainText("· Rafi");
  await expect(block.locator("h3 + span")).toHaveText("2"); // count badge
  expect(posts).toHaveLength(2);
  for (const r of posts) {
    expect(r.status).toBe(201);
    expect(typeof r.body.url).toBe("string");
    expect(r.body.url.length).toBeGreaterThan(0);
  }
  // Read-back: both are stored on the task, uploaded by Rafi.
  const stored = await filesOf(ws.ownerApi, task.id);
  expect(stored.map((f) => f.filename).sort()).toEqual(["brief.pdf", "mock.png"]);
  expect(stored.every((f) => f.uploadedBy?.id === rafi.acct.id)).toBe(true);
  await ctx.close();
});

test("TC-2-06 Guest cannot upload or delete attachments", async ({ browser, baseline, uid, finding }) => {
  finding("The guest's Attachments block still renders the 📎 Attach button and a × on each file, and an empty task shows the contributor hint 'Drop files here, paste a screenshot, or attach from your computer.' instead of 'No attachments.'. TaskCollaboration.tsx:223 renders <TaskAttachments taskId={taskId} /> without canEdit, so TaskAttachments.tsx's canEdit defaults to true for every role. The API half holds: guest POST /files and DELETE /files/:id both answer 403.");
  const ws = await workspace(baseline.orgA.id, "Guest Files Co");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: nadia.acct, role: "viewer" }]);
  const withFile = `Has file ${uid()}`;
  const empty = `No file ${uid()}`;
  const t1 = await makeTask(ws.ownerApi, p.listId, withFile);
  await makeTask(ws.ownerApi, p.listId, empty);
  // Positive control: a contributor can upload to the same task.
  const up = await upload(rafi.api, t1.id, "spec.pdf", "application/pdf", pdfBuffer(2048));
  expect(up.status()).toBe(201);
  const fileId = ((await up.json()) as FileRow).id;

  const { page, ctx } = await signedIn(browser, nadia.acct);
  await page.goto(`/l/${p.listId}`);
  await page.getByText(withFile, { exact: true }).click();
  const block = page.getByTestId("task-attachments");
  await expect(block.getByRole("link", { name: "spec.pdf" })).toBeVisible(); // the guest does see the list
  await expect.soft(block.getByRole("button", { name: "📎 Attach" }), "guest sees an Attach button").toHaveCount(0);
  await expect.soft(block.getByTitle("Remove"), "guest sees a remove × on the file").toHaveCount(0);

  await page.keyboard.press("Escape");
  await page.getByText(empty, { exact: true }).click();
  await expect.soft(page.getByTestId("task-attachments").getByText("No attachments.", { exact: true })).toBeVisible();
  await ctx.close();

  const post = await upload(nadia.api, t1.id, "evil.pdf", "application/pdf", pdfBuffer(1024));
  expect(post.status()).toBe(403);
  const del = await nadia.api.delete(`files/${fileId}`);
  expect(del.status()).toBe(403);
  // Nothing moved; the guest can still read.
  const after = await json<FileRow[]>(await nadia.api.get(`files?taskId=${t1.id}`), "guest list");
  expect(after.map((f) => f.filename)).toEqual(["spec.pdf"]);
});

test("TC-2-07 Member cannot delete another member's upload; admin can", async ({ browser, baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Delete Files Co");
  const rafi = await ws.add("member", "Rafi");
  const sajol = await ws.add("admin", "Sajol");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const title = `Delete target ${uid()}`;
  const task = await makeTask(ws.ownerApi, p.listId, title);
  const f1 = (await (await upload(sajol.api, task.id, "sajol-plan.pdf", "application/pdf", pdfBuffer(2048))).json()) as FileRow & { url: string };
  const f2 = (await (await upload(rafi.api, task.id, "rafi-notes.pdf", "application/pdf", pdfBuffer(2048))).json()) as FileRow;

  // Rafi (member) tries to remove Sajol's file.
  const a = await signedIn(browser, rafi.acct);
  await a.page.goto(`/l/${p.listId}`);
  await a.page.getByText(title, { exact: true }).click();
  const blockA = a.page.getByTestId("task-attachments");
  const chip1 = blockA.locator("a", { hasText: "sajol-plan.pdf" }).locator("..");
  const denied = a.page.waitForResponse((r) => r.url().includes(`/api/files/${f1.id}`) && r.request().method() === "DELETE");
  await chip1.getByTitle("Remove").click();
  const res = await denied;
  expect(res.status()).toBe(403);
  expect(((await res.json()) as { message: string }).message).toBe("Only the uploader or an admin can delete this file");
  const msg = blockA.getByText("Only the uploader or an admin can delete this file");
  await expect(msg).toBeVisible();
  await expect(msg).toHaveCSS("color", "rgb(220, 38, 38)"); // text-red-600
  await expect(chip1).toBeVisible(); // the file remains
  expect((await filesOf(ws.ownerApi, task.id)).map((f) => f.id)).toContain(f1.id);
  await a.ctx.close();

  // Sajol (admin) removes Rafi's file.
  // Verifies "removed from storage": the case names the stored bytes; no API exposes the object store, so check the local UPLOAD_DIR the harness sets.
  const keyPath = join(E2E_DIR, ".uploads", ws.orgId, "tasks", task.id, `${f2.id}-rafi-notes.pdf`);
  expect(existsSync(keyPath), "bytes are on disk before the delete").toBe(true);
  const b = await signedIn(browser, sajol.acct);
  await b.page.goto(`/l/${p.listId}`);
  await b.page.getByText(title, { exact: true }).click();
  const blockB = b.page.getByTestId("task-attachments");
  const chip2 = blockB.locator("a", { hasText: "rafi-notes.pdf" }).locator("..");
  const removed = b.page.waitForResponse((r) => r.url().includes(`/api/files/${f2.id}`) && r.request().method() === "DELETE");
  await chip2.getByTitle("Remove").click();
  const ok = await removed;
  expect(ok.status()).toBe(200);
  expect(await ok.json()).toMatchObject({ deleted: true });
  await expect(blockB.getByRole("link", { name: "rafi-notes.pdf" })).toHaveCount(0);
  expect((await filesOf(ws.ownerApi, task.id)).map((f) => f.id)).toEqual([f1.id]);
  expect(existsSync(keyPath), "bytes are gone from storage after the delete").toBe(false);
  await b.ctx.close();
});

test("TC-2-08 Attachment list respects project visibility", async ({ baseline, uid, finding }) => {
  finding("POST /files with a taskId on a project the member is not on answers 201 and stores the file on that task (GET /files?taskId= does correctly answer 404 'Task not found'). FilesController.upload (files.controller.ts) never calls access.assertTask, and FilesService.upload (files.service.ts:46) only checks that the task is in the caller's organization.");
  const ws = await workspace(baseline.orgA.id, "Visibility Files Co");
  const rafi = await ws.add("member", "Rafi");
  const mine = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const harbour = await project(ws, "Harbour", []); // Rafi is not on it
  const h3 = await makeTask(ws.ownerApi, harbour.listId, `H-3 ${uid()}`);
  const seeded = await upload(ws.ownerApi, h3.id, "harbour-spec.pdf", "application/pdf", pdfBuffer(2048));
  expect(seeded.status()).toBe(201);
  const own = await makeTask(ws.ownerApi, mine.listId, `Own task ${uid()}`);

  // Positive control: on a project he is on, Rafi lists and uploads.
  expect((await rafi.api.get(`files?taskId=${own.id}`)).status()).toBe(200);
  expect((await upload(rafi.api, own.id, "ok.pdf", "application/pdf", pdfBuffer(1024))).status()).toBe(201);

  const list = await rafi.api.get(`files?taskId=${h3.id}`);
  expect(list.status()).toBe(404);
  expect(((await list.json()) as { message: string }).message).toBe("Task not found");

  const post = await upload(rafi.api, h3.id, "smuggled.pdf", "application/pdf", pdfBuffer(1024));
  expect.soft([403, 404], `POST /files into a task on a project Rafi is not on answered ${post.status()}`).toContain(post.status());
  // No file is stored: the owner still sees only the seeded one.
  expect.soft((await filesOf(ws.ownerApi, h3.id)).map((f) => f.filename)).toEqual(["harbour-spec.pdf"]);
});

test("TC-2-09 Cross-organization upload and listing is blocked", async ({ baseline, uid, finding }) => {
  finding("GET /files?taskId=<org A task> answers 404 'Task not found' for a plain member of org B but 200 [] for an org B owner/admin, not the 404 the case expects. FilesController.list calls access.assertTask, whose isAdmin shortcut (project-access.service.ts:69) returns before any task lookup, then FilesService.listForTask just filters by org and returns []. No org A data leaks (POST and DELETE do answer 404 for both roles).");
  const a = await workspace(baseline.orgA.id, "Org A Files");
  const b = await workspace(baseline.orgA.id, "Org B Files", "Olga");
  const pa = await project(a, "Riverside", []);
  const ta = await makeTask(a.ownerApi, pa.listId, `T-A ${uid()}`);
  const seeded = (await (await upload(a.ownerApi, ta.id, "a-secret.pdf", "application/pdf", pdfBuffer(2048))).json()) as FileRow;
  // A plain member of org B and the org B owner: neither may touch org A.
  const bMember = await b.add("member", "Bea");

  for (const [who, api] of [["member", bMember.api], ["owner", b.ownerApi]] as const) {
    const post = await upload(api, ta.id, "x.pdf", "application/pdf", pdfBuffer(512));
    expect(post.status(), `${who}: POST`).toBe(404);
    expect(((await post.json()) as { message: string }).message, `${who}: POST message`).toBe("Task not found");
    const get = await api.get(`files?taskId=${ta.id}`);
    expect.soft(get.status(), `${who}: GET /files?taskId=<org A task> answered ${get.status()} ${get.ok() ? await get.text() : ""}`).toBe(404);
    const del = await api.delete(`files/${seeded.id}`);
    expect(del.status(), `${who}: DELETE`).toBe(404);
    expect(((await del.json()) as { message: string }).message, `${who}: DELETE message`).toBe("File not found");
  }
  // Nothing changed in org A.
  expect((await filesOf(a.ownerApi, ta.id)).map((f) => f.id)).toEqual([seeded.id]);
});
