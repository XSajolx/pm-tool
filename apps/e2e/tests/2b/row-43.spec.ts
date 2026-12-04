import { request } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { API_URL } from "../../src/stack-env.js";
import { MESSAGE_403_MEMBER, MESSAGE_403_ROLE, apiCall, composer, json, makeProject, messagesOf, mkChannel, openChannel, pdfBuffer, pngBuffer, refusal, requestPath, say, sendButton, uploadToChannel, withSql, type Msg } from "./helpers.js";

type Uploaded = { id: string; filename: string; mimeType: string; sizeBytes: number; url: string };
const attachButton = (page: import("@playwright/test").Page) => page.getByRole("button", { name: "📎", exact: true });
const filePosts = (page: import("@playwright/test").Page) => {
  const seen: { status: number; body: () => Promise<any> }[] = [];
  page.on("response", (r) => {
    if (r.request().method() === "POST" && new URL(r.url()).pathname === "/api/files") seen.push({ status: r.status(), body: () => r.json() });
  });
  return seen;
};
/** Hold every POST /api/files until `release()`; then pass it on or abort it. */
async function holdUploads(page: import("@playwright/test").Page, then: "continue" | "abort") {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route("**/api/files", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await gate;
    return then === "abort" ? route.abort() : route.continue();
  });
  return release;
}

/** Click a file link: it opens in a new tab and that tab's request for the bytes is answered 200 with the stored content type. */
async function openInNewTab(page: import("@playwright/test").Page, link: import("@playwright/test").Locator) {
  const ctx = page.context();
  const [popup, resp] = await Promise.all([ctx.waitForEvent("page"), ctx.waitForEvent("response", (r) => /\/api\/files\/[0-9a-f-]{36}\/raw$/.test(new URL(r.url()).pathname)), link.click()]);
  await popup.close().catch(() => undefined);
  return resp;
}

test("TC-43-01 Attach via 📎 and send; card and inline image render", async ({ as, api, uid, caseDrift }) => {
  caseDrift("brief.pdf is a 1.2 MB file of PDF bytes with mime application/pdf and mock.png a valid PNG padded to 300 KB, both generated at test time. The channel is a fresh `design-<uid>`.");
  const tag = uid();
  const name = `design-${tag}`;
  const rafi = await api("rafi");
  const ch = await mkChannel(rafi, name);
  const PDF_BYTES = 1_258_291; // 1.2 MB as the app prints it (bytes / 1048576, one decimal)
  const pdf = { name: "brief.pdf", mimeType: "application/pdf", buffer: pdfBuffer(PDF_BYTES) };
  const png = { name: "mock.png", mimeType: "image/png", buffer: pngBuffer(300 * 1024) };

  const page = await as("rafi");
  const uploads = filePosts(page);
  await openChannel(page, `# ${name}`);
  const release = await holdUploads(page, "continue");
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), attachButton(page).click()]);
  await chooser.setFiles([pdf, png]);

  // 2: while uploading, both chips say so and Send is "Uploading…" and disabled
  await expect(page.getByText("uploading…", { exact: true })).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Uploading…" })).toBeDisabled();
  await composer(page, `# ${name}`).fill("latest brief");
  await expect(page.getByRole("button", { name: "Uploading…" })).toBeDisabled();
  release();
  await expect(page.getByText("1.2 MB")).toBeVisible();
  await expect(page.getByText("300 KB")).toBeVisible();
  await expect(page.getByText("uploading…", { exact: true })).toHaveCount(0);
  await expect(sendButton(page)).toBeEnabled();
  await expect(sendButton(page)).toHaveText("Send");
  expect(uploads.map((u) => u.status)).toEqual([201, 201]);
  const files = (await Promise.all(uploads.map((u) => u.body()))) as Uploaded[];
  expect(files.map((f) => f.filename).sort()).toEqual(["brief.pdf", "mock.png"]);

  // 3: send
  const [req, res] = await Promise.all([page.waitForRequest(requestPath(`chat/channels/${ch.id}/messages`, "POST")), page.waitForResponse(apiCall(`chat/channels/${ch.id}/messages`, "POST")), sendButton(page).click()]);
  expect((req.postDataJSON() as { attachmentIds: string[] }).attachmentIds.sort()).toEqual(files.map((f) => f.id).sort());
  expect(res.status()).toBe(201);
  const sent = (await res.json()) as Msg;
  expect(sent.attachments.map((a) => a.filename).sort()).toEqual(["brief.pdf", "mock.png"]);

  const image = page.getByRole("img", { name: "mock.png" });
  await expect(image).toBeVisible();
  expect(await image.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  await expect(image).toHaveCSS("max-height", "256px"); // max-h-64
  const card = page.getByRole("link", { name: "📕 brief.pdf 1.2 MB" });
  await expect(card).toBeVisible();

  // 4: both open in a new tab; the bytes come back with the right content type
  const raw = await request.newContext();
  for (const [link, mime, bytes] of [
    [card, "application/pdf", PDF_BYTES],
    [image.locator(".."), "image/png", 300 * 1024],
  ] as const) {
    const href = (await link.getAttribute("href"))!;
    expect(new URL(href, API_URL).pathname).toMatch(/\/api\/files\/[0-9a-f-]{36}\/raw$/);
    const opened = await openInNewTab(page, link);
    expect(opened.status()).toBe(200);
    expect(opened.headers()["content-type"]).toBe(mime);
    const got = await raw.get(new URL(href, API_URL).toString(), { maxRedirects: 0 });
    expect(got.status()).toBe(200);
    expect(got.headers()["content-type"]).toBe(mime);
    expect((await got.body()).length).toBe(bytes);
  }
  await raw.dispose();
});

test("TC-43-03 25 MB limit and generic failure messaging", async ({ as, api, uid, caseDrift }) => {
  caseDrift("the 'API offline' step is a held request that is then aborted for POST /api/files only (the page keeps its other calls), which is what the browser sees when the API is unreachable for that upload.");
  test.slow();
  const tag = uid();
  const name = `design-${tag}`;
  const rafi = await api("rafi");
  const ch = await mkChannel(rafi, name);
  const MB = 1024 * 1024;
  const page = await as("rafi");
  const uploads = filePosts(page);
  await openChannel(page, `# ${name}`);
  const attach = async (f: { name: string; mimeType: string; buffer: Buffer }) => {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), attachButton(page).click()]);
    await chooser.setFiles([f]);
  };
  // "no attachments row": the case names the row. DB read, because GET /files lists only uploads already sent with a message and no API shows an unsent one.
  const rowsFor = async () => (await withSql((sql) => sql<{ n: number }[]>`select count(*)::int as n from attachments where channel_id = ${ch.id}`))[0]!.n;

  // 1: 30 MB
  await attach({ name: "huge.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(30 * MB, 0x61) });
  await expect(page.getByText("Too large (25 MB max)")).toBeVisible();
  expect(uploads.map((u) => u.status)).toEqual([413]);
  expect(await rowsFor()).toBe(0);

  // 2: 24.9 MB goes through
  await attach({ name: "big.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(Math.round(24.9 * MB), 0x62) });
  await expect(page.getByText("24.9 MB")).toBeVisible();
  expect(uploads.map((u) => u.status)).toEqual([413, 201]);
  expect(await rowsFor()).toBe(1); // control: the same read sees a row when the upload was accepted

  // 3: the upload cannot reach the API: Send stays disabled while the chip is uploading, then the chip says "Upload failed" and × removes it
  await composer(page, `# ${name}`).fill("see attached");
  const release = await holdUploads(page, "abort");
  await attach({ name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await expect(page.getByText("uploading…", { exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Uploading…" })).toBeDisabled();
  release();
  await expect(page.getByText("Upload failed")).toBeVisible();
  await expect(sendButton(page)).toBeEnabled(); // the failed chip no longer blocks sending
  const chip = page.getByText("note.txt").locator("..");
  await chip.getByRole("button", { name: "Remove file" }).click();
  await expect(page.getByText("note.txt")).toHaveCount(0);
  expect(await rowsFor()).toBe(1);
});

test("TC-43-04 Guest role cannot upload; non-member cannot upload", async ({ as, api, baseline, uid }) => {
  const tag = uid();
  const channelName = `riverside-${tag}`;
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const nadia = await api("nadia");
  const project = await makeProject(sajol, `Riverside ${tag}`, { leadId: baseline.people.sajol.id });
  await json(await sajol.post(`projects/${project.id}/members`, { data: { userIds: [baseline.people.nadia.id] } }), "add Nadia");
  const riverside = (await json<{ stats: { channelId: string } }>(await sajol.get(`projects/${project.id}`), "project")).stats.channelId;
  const leads = await mkChannel(sajol, `leads-2026-${tag}`, { isPrivate: true });
  // an existing file card in riverside, posted by a member
  const up = await json<Uploaded>(await uploadToChannel(sajol, riverside, "scope.pdf", "application/pdf", pdfBuffer(2048)), "member upload");
  await say(sajol, riverside, "scope attached", { attachmentIds: [up.id] });

  // 1: Nadia picks a file
  const page = await as("nadia");
  const uploads = filePosts(page);
  await page.goto("/chat");
  await page.getByTestId("chat-channel-list").getByRole("link", { name: channelName }).click();
  await expect(composer(page, `# ${channelName}`)).toBeVisible();
  const card = page.getByRole("link", { name: /scope\.pdf/ });
  await expect(card).toBeVisible();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), attachButton(page).click()]);
  await chooser.setFiles([{ name: "mine.txt", mimeType: "text/plain", buffer: Buffer.from("hello") }]);
  await expect(page.getByText("Upload failed")).toBeVisible();
  expect(uploads.map((u) => u.status)).toEqual([403]);
  expect(((await uploads[0]!.body()) as { message: string }).message).toBe(MESSAGE_403_ROLE);

  // 2: Rafi uploads to a private channel he is not in
  const refused = await uploadToChannel(rafi, leads.id, "x.txt", "text/plain", Buffer.from("hello"));
  expect(refused.status()).toBe(403);
  expect(await refusal(refused)).toBe(MESSAGE_403_MEMBER);

  // 3: viewing a file is by unguessable id: Nadia's click opens it
  const opened = await openInNewTab(page, card);
  expect(new URL(opened.url()).pathname).toBe(`/api/files/${up.id}/raw`);
  expect(opened.status()).toBe(200);
  const raw = await request.newContext();
  const got = await raw.get(`${API_URL}/files/${up.id}/raw`);
  expect(got.status()).toBe(200);
  expect(got.headers()["content-type"]).toBe("application/pdf");
  await raw.dispose();

  // Read-back as an Org A member: nothing new in either channel; control: a member's upload to the same channels is accepted.
  expect((await json<Uploaded[]>(await sajol.get(`files?channelId=${riverside}`), "files")).map((f) => f.filename)).toEqual(["scope.pdf"]);
  expect(await json<Uploaded[]>(await sajol.get(`files?channelId=${leads.id}`), "files")).toEqual([]);
  expect((await withSql((sql) => sql<{ n: number }[]>`select count(*)::int as n from attachments where channel_id in (${riverside}, ${leads.id})`))[0]!.n).toBe(1); // DB read: unsent uploads are not listed by any API
  expect((await uploadToChannel(sajol, leads.id, "ok.txt", "text/plain", Buffer.from("hello"))).status()).toBe(201);
});

test("TC-43-08 Attachment bindings are scoped to org and channel", async ({ api, uid, caseDrift }) => {
  caseDrift("Org B attachment B1 → a file uploaded by baseline Omar (the Org B persona) to a fresh `general-b-<uid>`, and A1 → a file Rafi uploads to a fresh `general-<uid>` (the seed has no pre-made #general / Org B channel).");
  const tag = uid();
  const rafi = await api("rafi");
  const omar = await api("omar");
  const design = await mkChannel(rafi, `design-${tag}`);
  const general = await mkChannel(rafi, `general-${tag}`);
  const gb = await mkChannel(omar, `general-b-${tag}`);
  const a1 = await json<Uploaded>(await uploadToChannel(rafi, general.id, "a1.txt", "text/plain", Buffer.from("org a file")), "upload A1");
  const b1 = await json<Uploaded>(await uploadToChannel(omar, gb.id, "b1.txt", "text/plain", Buffer.from("org b file")), "upload B1");

  const res = await rafi.post(`chat/channels/${design.id}/messages`, { data: { body: "x", attachmentIds: [a1.id, b1.id] } });
  expect(res.status()).toBe(201);
  const msg = (await res.json()) as Msg;
  expect(msg.attachments).toEqual([]);
  const listed = await messagesOf(rafi, design.id);
  expect(listed).toHaveLength(1);
  expect(listed[0]!.attachments).toEqual([]);
  expect(await json<Uploaded[]>(await rafi.get(`files?channelId=${design.id}`), "files")).toEqual([]);

  // Neither file was bound: each can still be sent from its own channel (this is also the control that binding works), and Org B's file is untouched.
  const own = await say(rafi, general.id, "a1 here", { attachmentIds: [a1.id] });
  expect(own.attachments.map((a) => a.id)).toEqual([a1.id]);
  const theirs = await say(omar, gb.id, "b1 here", { attachmentIds: [b1.id] });
  expect(theirs.attachments.map((a) => a.id)).toEqual([b1.id]);
  expect(await json<Uploaded[]>(await rafi.get(`files?channelId=${design.id}`), "files")).toEqual([]);
});
