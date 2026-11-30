import { test, expect } from "../../src/fixtures.js";
import { callout, caretIn, contentPatch, docOf, editorOf, emptyPara, exposeDoc, expectNotFound, focusEnd, getDoc, headerStatus, json, lineEnd, makeDoc, nodesOf, openDoc, openPortalDoc, para, path, pollDoc, publicGet, sameDoc, textOf, docStart, gotoPublic } from "./helpers.js";

const MESSAGE_403 = "Requires role: owner or admin or member";

test("TC-11-01 Each banner variant inserts with the right icon and colour", async ({ as, api, finding }) => {
  finding("Right after insert the banner is empty, and the Placeholder extension (includeChildren) decorates the empty banner itself: its ::before shows the text \"Type '/' for blocks, or just start writing…\" over the variant icon, overlapping the paragraph's own placeholder (DocEditor.tsx docExtensions + doc-editor.css .callout::before). The icon only appears once text is typed. Colour, classes, data-callout, internal label and caret placement are as the case says");
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Banners ${Date.now()}`, docOf(emptyPara(), emptyPara(), emptyPara(), emptyPara(), emptyPara()));
  const page = await as("sajol");
  const ed = await openDoc(page, doc.id);
  await ed.click();
  await docStart(page);
  const variants = [
    { label: "Info banner", v: "info", icon: "💡", bg: "rgb(238, 242, 255)" },
    { label: "Warning banner", v: "warning", icon: "⚠️", bg: "rgb(255, 251, 235)" },
    { label: "Success banner", v: "success", icon: "✅", bg: "rgb(236, 253, 245)" },
    { label: "Note banner", v: "note", icon: "📝", bg: "rgb(241, 245, 249)" },
    { label: "Internal note", v: "internal", icon: "🔒", bg: "rgba(0, 0, 0, 0)" }, // internal uses a striped background-image
  ];
  for (const [i, c] of variants.entries()) {
    await page.keyboard.type(`/${c.label}`);
    await expect(page.getByRole("listbox").getByRole("option", { selected: true })).toContainText(c.label);
    await page.keyboard.press("Enter");
    const box = ed.locator(`[data-callout="${c.v}"]`);
    await expect(box).toHaveCount(1);
    await expect(box).toHaveClass(new RegExp(`callout callout-${c.v}`));
    expect(await caretIn(page, `[data-callout="${c.v}"]`), `${c.v}: caret inside on insert`).toBe(true);
    const look = await box.evaluate((e) => ({ bg: getComputedStyle(e).backgroundColor, img: getComputedStyle(e).backgroundImage, before: getComputedStyle(e, "::before").content, after: getComputedStyle(e, "::after").content, border: getComputedStyle(e).borderTopStyle }));
    expect.soft(look.before, `${c.v} icon shown on the freshly inserted banner`).toBe(`"${c.icon}"`);
    expect(look.bg, `${c.v} colour`).toBe(c.bg);
    if (c.v === "internal") {
      expect(look.img).toContain("repeating-linear-gradient");
      expect(look.border).toBe("dashed");
      expect(look.after).toBe('"Internal — hidden from clients"');
    } else {
      expect(look.border).toBe("solid");
      expect(look.after, `${c.v} has no internal label`).toBe("none");
    }
    await page.keyboard.type("x"); // once the banner has text the icon is there
    expect(await box.evaluate((e) => getComputedStyle(e, "::before").content), `${c.v} icon once it has text`).toBe(`"${c.icon}"`);
    if (i < variants.length - 1) await page.keyboard.press("ArrowDown"); // out of the banner, onto the next empty line
  }
  const saved = await pollDoc(sajol, doc.id, (d) => nodesOf(d.content, "callout").length === 5, "5 banners saved");
  expect(nodesOf(saved.content, "callout").map((c) => c.attrs?.variant)).toEqual(variants.map((c) => c.v));
});

test("TC-11-02 Enter adds paragraphs inside; Enter on an empty trailing paragraph exits", async ({ as, api }) => {
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Banner enter ${Date.now()}`, docOf(callout("warning", "First line")));
  const page = await as("sajol");
  const ed = await openDoc(page, doc.id);
  const box = ed.locator('[data-callout="warning"]');
  await box.getByText("First line").click();
  await lineEnd(page);

  await page.keyboard.press("Enter");
  await page.keyboard.type("Line 2");
  await expect(box.locator("p")).toHaveText(["First line", "Line 2"]);
  await page.keyboard.press("Enter"); // empty paragraph, still inside
  await expect(box.locator("p")).toHaveCount(3);
  await page.keyboard.press("Enter"); // on the empty trailing paragraph: leaves the banner
  await expect(box.locator("p")).toHaveText(["First line", "Line 2"]); // the empty paragraph is gone
  await page.keyboard.type("Outside");
  await expect(box).not.toContainText("Outside");
  await expect(ed.locator("p").filter({ hasText: /^Outside$/ })).toHaveCount(1);

  const saved = await pollDoc(sajol, doc.id, (d) => textOf(d.content!).includes("Outside"), "saved");
  expect(saved.content!.content!.map((n) => n.type)).toEqual(["callout", "paragraph"]);
  expect(nodesOf(saved.content, "callout")[0]!.content!.map((p) => textOf(p))).toEqual(["First line", "Line 2"]);
  expect(textOf(saved.content!.content![1]!)).toBe("Outside");
});

test("TC-11-04 Internal note is stripped from share link, portal and PDF", async ({ as, api }) => {
  test.slow(); // several browser contexts and a doc round-trip each; the full 1a+1b+1c run keeps four workers busy
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  const title = `Banner export ${tag}`;
  const SECRET = `Client owes 2 invoices ${tag}`;
  const content = docOf(callout("info", "Public info"), callout("internal", SECRET));
  const doc = await makeDoc(sajol, title, content, { body: `Public info\n${SECRET}` });
  const outside = await exposeDoc(sajol, doc, tag);
  const hasSecret = (x: unknown) => JSON.stringify(x).includes(SECRET);
  const pdfText = (b: Buffer) => b.toString("latin1");

  // control: the team's own copy still has the internal note
  const team = await getDoc(sajol, doc.id);
  expect(hasSecret(team.content)).toBe(true);
  expect(nodesOf(team.content, "callout").map((c) => c.attrs?.variant)).toEqual(["info", "internal"]);

  // 1: share link
  const shared = await publicGet(`public/docs/${outside.shareToken}`);
  expect(shared.status).toBe(200);
  expect(hasSecret(shared.body.content)).toBe(false);
  expect(shared.body.body).not.toContain(SECRET);
  expect(shared.body.body).toContain("Public info");
  expect(nodesOf(shared.body.content, "callout").map((c) => c.attrs?.variant)).toEqual(["info"]);

  // 2: portal as Mr. Kim: JSON and the rendered page
  const kimJson = await publicGet(`public/portal/${outside.portalToken}/projects/${outside.projectId}/docs/${doc.id}`);
  expect(kimJson.status).toBe(200);
  expect(hasSecret(kimJson.body.content)).toBe(false);
  expect(kimJson.body.body).not.toContain(SECRET);
  expect(kimJson.body.body).toContain("Public info");
  const kim = await as("kim"); // any browser context works for the token link; Kim is the persona the case names
  const portal = await openPortalDoc(kim, outside.portalToken, title);
  await expect(portal).toContainText("Public info");
  await expect(portal).not.toContainText(SECRET);
  await expect(kim.locator("body")).not.toContainText(SECRET);

  // share page, rendered
  const anon = await as("kim");
  await gotoPublic(anon, `/d/${outside.shareToken}`, (p) => p.getByRole("heading", { name: title }));
  await expect(anon.locator("body")).toContainText("Public info");
  await expect(anon.locator("body")).not.toContainText(SECRET);

  // 3: PDFs: public and the team's own export, via the PDF button
  const pubPdf = await publicGet(`public/docs/${outside.shareToken}/pdf`);
  expect(pubPdf.status).toBe(200);
  expect(pdfText(pubPdf.bytes)).toContain("Public info"); // the PDF text is readable, so the absence below is meaningful
  expect(pdfText(pubPdf.bytes)).not.toContain("Client owes");
  const teamPage = await as("sajol");
  await openDoc(teamPage, doc.id, title);
  const teamPdf = teamPage.waitForResponse(path(`documents/${doc.id}/pdf`, "GET"));
  await teamPage.getByRole("button", { name: "PDF", exact: true }).click();
  const pdfRes = await teamPdf;
  expect(pdfRes.status()).toBe(200);
  const teamBytes = await (await sajol.get(`documents/${doc.id}/pdf`)).body(); // the page hands the PDF to a blob window; read the same export directly
  expect(pdfText(teamBytes)).toContain("Public info");
  expect(pdfText(teamBytes)).not.toContain("Client owes");

  // 4: team search still finds the doc through its internal text
  const found = await json<{ id: string }[]>(await sajol.get(`documents?q=${encodeURIComponent(`owes 2 invoices ${tag}`)}`), "search");
  expect(found.map((d) => d.id)).toContain(doc.id);
});

test("TC-11-08 Guest cannot add or edit banners", async ({ as, api }) => {
  const sajol = await api("sajol");
  const tag = Date.now();
  const doc = await makeDoc(sajol, `Banner guest ${tag}`, docOf(para("Intro line"), emptyPara()));
  const before = await getDoc(sajol, doc.id);
  const run = async (who: "sajol" | "nadia", id: string) => {
    const page = await as(who);
    const ed = await openDoc(page, id);
    await focusEnd(page);
    await page.keyboard.type("/Success banner");
    await expect(page.getByRole("listbox").getByRole("option", { selected: true })).toContainText("Success banner");
    await page.keyboard.press("Enter");
    await expect(ed.locator('[data-callout="success"]')).toHaveCount(1);
    const res = page.waitForResponse(contentPatch(id));
    await page.keyboard.type("Guest text");
    return { page, ed, res: await res };
  };
  // control: a member's identical edit is saved
  const ctl = await makeDoc(sajol, `Banner control ${tag}`, docOf(para("Intro line"), emptyPara()));
  const c = await run("sajol", ctl.id);
  expect(c.res.status()).toBe(200);
  expect(nodesOf((await getDoc(sajol, ctl.id)).content, "callout").map((x) => x.attrs?.variant)).toEqual(["success"]);

  const { page, res } = await run("nadia", doc.id);
  expect(res.status()).toBe(403);
  expect(await res.json()).toMatchObject({ message: MESSAGE_403 });
  await expect(headerStatus(page)).toHaveText(/^Edited .+ by Sajol$/); // not "Edited just now by Nadia"
  await page.reload();
  await expect(editorOf(page)).toContainText("Intro line");
  await expect(editorOf(page).locator('[data-callout="success"]')).toHaveCount(0);
  const after = await getDoc(sajol, doc.id);
  sameDoc(before, after);
  expect(nodesOf(after.content, "callout")).toHaveLength(0);
});

test("TC-11-09 Banner content cannot be written to another org's doc", async ({ as, api }) => {
  const omar = await api("omar");
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  const made = await makeDoc(omar, `Org B banners ${tag}`, docOf(callout("info", "B public")));
  const shared = await json<{ shareToken: string }>(await omar.post(`documents/${made.id}/share`), "org B share");
  const orgB = await getDoc(omar, made.id); // after enabling the share (that touches updatedAt)
  const shareBefore = await publicGet(`public/docs/${shared.shareToken}`);
  expect(shareBefore.status).toBe(200);
  const payload = docOf(callout("internal", "Sajol was here"));

  const own = await makeDoc(sajol, `Org A banners ${tag}`, docOf(para("own")));
  expect((await sajol.patch(`documents/${own.id}`, { data: { content: payload, body: "Sajol was here" } })).status()).toBe(200); // control

  await expectNotFound(await sajol.patch(`documents/${orgB.id}`, { data: { content: payload, body: "Sajol was here" } }));
  const after = await getDoc(omar, orgB.id);
  sameDoc(orgB, after);
  expect(nodesOf(after.content, "callout").map((c) => c.attrs?.variant)).toEqual(["info"]);
  const page = await as("omar");
  const ed = await openDoc(page, orgB.id);
  await expect(ed.locator('[data-callout="info"]')).toHaveCount(1);
  await expect(ed.locator('[data-callout="internal"]')).toHaveCount(0);
  const shareAfter = await publicGet(`public/docs/${shared.shareToken}`);
  expect(shareAfter.status).toBe(200);
  expect(shareAfter.body.content).toEqual(shareBefore.body.content);
  expect(shareAfter.body.updatedAt).toBe(shareBefore.body.updatedAt);
  expect(JSON.stringify(shareAfter.body)).not.toContain("Sajol was here");
});
