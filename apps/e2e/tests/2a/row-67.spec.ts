import { test, expect } from "../../src/fixtures.js";
import { workspace, signedIn, project as projectIn } from "../1b/helpers.js";
import {
  MESSAGE_403_ADMIN,
  anonymous,
  callout,
  ctxFor,
  docOf,
  expectNotFound,
  fresh,
  getDoc,
  gotoPublic,
  json,
  makeDoc,
  mkProject,
  openDoc,
  openDocEditable,
  para,
  path,
  pdfLines,
  pdfPages,
  pdfRaw,
  pdfRgb,
  publicGet,
  type PmNode,
} from "./helpers.js";

const BRAND = "#0f766e";
const FOOTER = "4S Digital · hello@4s.digital";
const PAGE_H = "841.89";

/** A workspace named "4S Digital" with the case's branding, an admin renamed Sajol, project Riverside and its kit's "Statement of work" doc, approved. */
async function brandedWorkspace(baseline: { orgA: { id: string } }, approve = true) {
  const ws = await workspace(baseline.orgA.id, `4S Digital ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, "Sakif"); // a unique name at creation (equal names collide on the slug), renamed below
  const { acct, api: sajol } = await ws.add("admin", "Sajol");
  await json(await sajol.patch("branding", { data: { name: "4S Digital", brandColor: BRAND, brandFooter: FOOTER } }), "branding");
  const project = await projectIn(ws, "Riverside");
  const docs = await json<{ id: string; title: string }[]>(await sajol.get(`documents?projectId=${project.id}`), "project docs");
  const sow = docs.find((d) => d.title === "Statement of work")!;
  expect(sow, "the kit's Statement of work").toBeTruthy();
  if (approve) {
    await json(await sajol.post(`documents/${sow.id}/review`, { data: { approverId: ws.owner.id } }), "request sign-off");
    await json(await ws.ownerApi.post(`documents/${sow.id}/review/decision`, { data: { approve: true } }), "approve");
  }
  return { ws, acct, sajol, project, sow };
}

test("TC-67-01 Export a branded PDF from the doc header", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace named '4S Digital' with an admin renamed Sajol, project 'Riverside' and the starter kit's 'Statement of work' stand in for the baseline (branding is shared state); the doc is approved by the workspace owner; '<today>' is the doc's own last-updated date (UTC, what the PDF prints), read from the API, so the verdict does not depend on the run date. The teal band, title, subtitle and footer are proven from the PDF's drawing operators and text lines; nothing is judged by eye");
  test.slow();
  const { acct, sajol, sow } = await brandedWorkspace(baseline);
  const doc = await getDoc(sajol, sow.id);
  expect(doc.reviewStatus).toBe("approved");

  // 1-2: open the doc, click "PDF"
  const { page, ctx } = await signedIn(browser, acct);
  await openDoc(page, sow.id, "Statement of work");
  const popup = page.waitForEvent("popup");
  const sent = page.waitForResponse(path(`documents/${sow.id}/pdf`, "GET"));
  await page.getByRole("button", { name: "PDF", exact: true }).click();
  const res = await sent;
  // 3: response headers
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toBe("application/pdf");
  expect(res.headers()["content-disposition"]).toBe('inline; filename="Statement_of_work.pdf"');
  const tab = await popup;
  await tab.close(); // the tab is the browser's own PDF viewer on a blob; headless Chromium does not render it, so what it shows is read from the PDF bytes below
  // 4: page 1 and the footer, from the PDF itself (the same export, read directly: the tab holds a blob)
  const direct = await sajol.get(`documents/${sow.id}/pdf`);
  expect(direct.status()).toBe(200);
  const bytes = await direct.body();
  const raw = pdfRaw(bytes);
  const pages = pdfPages(bytes);
  expect(pages).toHaveLength(1);
  const updated = new Date(doc.updatedAt).toISOString().slice(0, 10);
  const lines = pages[0]!;
  expect(lines).toContain("Statement of work"); // the title, on the band
  expect(lines).toContain(`4S Digital  ·  Riverside  ·  Approved  ·  Updated ${updated}`);
  expect(lines).toContain("4S Digital · hello@4s.digital  ·  4S Digital");
  expect(lines).toContain("Page 1 of 1");
  // the band: the brand colour filled across the full page width at the top, and the title drawn after it in white
  expect(raw).toContain(`${pdfRgb(BRAND)} rg 0 ${(Number(PAGE_H) - 70).toFixed(2)} 595.28 70 re f`);
  expect(raw.indexOf(`${pdfRgb(BRAND)} rg 0 ${(Number(PAGE_H) - 70).toFixed(2)} 595.28 70 re f`)).toBeLessThan(raw.indexOf("1 1 1 rg BT /F2 16 Tf"));
  expect(raw).toMatch(/1 1 1 rg BT \/F2 16 Tf [\d.]+ [\d.]+ Td \(Statement of work\) Tj/);
  // the footer rule carries the brand colour too
  expect(raw).toContain(`${pdfRgb(BRAND)} rg 56 42.00 483.28 1 re f`);
  await ctx.close();
});

test("TC-67-04 PDF strips internal blocks and expands snippets", async ({ as, api }) => {
  test.slow();
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  const S1 = `Terms paragraph one ${tag}`;
  const S2 = `Terms paragraph two ${tag}`;
  const snippet = await json<{ id: string }>(await sajol.post("snippets", { data: { name: "Payment terms", content: docOf(para(S1), para(S2)) } }), "snippet");
  const content: PmNode = docOf(para(`Before ${tag}`), callout("internal", `SECRET ${tag}`), { type: "snippetBlock", attrs: { snippetId: snippet.id } }, para(`After ${tag}`));
  const doc = await makeDoc(sajol, `Export check ${tag}`, content, { body: `Before ${tag}\nSECRET ${tag}\nAfter ${tag}` });
  expect(JSON.stringify((await getDoc(sajol, doc.id)).content), "control: the doc itself holds the internal note").toContain("SECRET");

  // 1: header "PDF"
  const page = await as("sajol");
  await openDocEditable(page, doc.id, doc.title);
  const popup = page.waitForEvent("popup");
  const sent = page.waitForResponse(path(`documents/${doc.id}/pdf`, "GET"));
  await page.getByRole("button", { name: "PDF", exact: true }).click();
  const res = await sent;
  expect(res.status()).toBe(200);
  await (await popup).close();
  // 2: its text (the same export, read directly: the tab holds a blob)
  const direct = await sajol.get(`documents/${doc.id}/pdf`);
  expect(direct.status()).toBe(200);
  const lines = pdfLines(await direct.body());
  expect(lines.filter((l) => l.includes("SECRET"))).toEqual([]);
  const at = [`Before ${tag}`, S1, S2, `After ${tag}`].map((t) => lines.findIndex((l) => l.includes(t)));
  expect(at.every((i) => i >= 0), `Before, both snippet paragraphs and After are in the PDF: ${JSON.stringify(at)}`).toBe(true);
  expect([...at].sort((a, b) => a - b), "the snippet's paragraphs sit at the block's position").toEqual(at);
  expect(lines.some((l) => l.includes("synced") || l.includes("Insert snippet")), "no editor chrome in the PDF").toBe(false);
});

test("TC-67-05 Public PDF from the share page, and after revocation", async ({ browser, baseline, caseDrift }) => {
  caseDrift("throwaway workspace '4S Digital' with an admin renamed Sajol and its kit's 'Statement of work' (branding is shared state); the in-app export is read through the API with the same session for the comparison");
  test.slow();
  const { acct, sajol, sow } = await brandedWorkspace(baseline);
  const { shareToken: T } = await json<{ shareToken: string }>(await sajol.post(`documents/${sow.id}/share`), "share");
  const internal = await sajol.get(`documents/${sow.id}/pdf`);
  expect(internal.status()).toBe(200);

  // 1: /d/T in a private window; "Download PDF"
  const anon = await anonymous(browser);
  await gotoPublic(anon.page, `/d/${T}`, (p) => p.getByRole("heading", { name: "Statement of work" }));
  const link = anon.page.getByRole("link", { name: "Download PDF" });
  const response = anon.ctx.waitForEvent("response", { predicate: (r) => new URL(r.url()).pathname === `/api/public/docs/${T}/pdf` });
  const tab = anon.ctx.waitForEvent("page");
  await link.click();
  const served = await response;
  expect(served.status()).toBe(200);
  expect(served.headers()["content-type"]).toBe("application/pdf");
  expect(served.request().headers()["authorization"], "served without any credential").toBeUndefined();
  await (await tab).close();
  const publicBytes = (await publicGet(`public/docs/${T}/pdf`)).bytes;
  // identical branding to the internal export
  const a = pdfLines(await internal.body());
  const b = pdfLines(publicBytes);
  expect(b).toEqual(a);
  expect(b).toContain("4S Digital · hello@4s.digital  ·  4S Digital");
  expect(pdfRaw(publicBytes)).toContain(`${pdfRgb(BRAND)} rg 0 771.89 595.28 70 re f`);
  expect(pdfRaw(publicBytes)).toBe(pdfRaw(await internal.body()));
  await anon.ctx.close();

  // 2: Sajol turns sharing off
  const { page, ctx } = await signedIn(browser, acct);
  await openDoc(page, sow.id, "Statement of work");
  await page.getByRole("button", { name: /^(Share|🔗 Shared)$/ }).click();
  const off = page.waitForResponse(path(`documents/${sow.id}/share`, "DELETE"));
  await page.getByRole("button", { name: "Turn off sharing" }).click();
  expect((await off).status()).toBe(200);
  // 3: the PDF URL again
  const gone = await publicGet(`public/docs/${T}/pdf`);
  expect(gone.status).toBe(404);
  expect(gone.body).toMatchObject({ message: "This link is not valid" });
  await ctx.close();
});

test("TC-67-06 Only owners/admins can change branding; guests may still export", async ({ baseline, browser, caseDrift }) => {
  caseDrift("throwaway workspace with Rafi (member), Nadia (guest) and Sajol (admin) as renamed throwaway users: PATCH /branding writes the workspace's brand, which is shared state in Org A. Nadia is a viewer on a project whose doc she exports");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Branding Co", "Sakif");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const before = await json<{ brandColor: string }>(await sajol.api.get("branding"), "branding before");
  const project = await mkProject(sajol.api, "Riverside", [{ id: nadia.acct.id, role: "viewer" }]);
  const doc = await makeDoc(sajol.api, "Visible doc", docOf(para("Visible to the guest")), { projectId: project.id });
  expect((await getDoc(nadia.api, doc.id)).title).toBe("Visible doc");

  // 1: Rafi: inputs disabled; the API refuses
  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto("/settings?section=branding");
  await expect(page.getByRole("heading", { name: "Branding", exact: true })).toBeVisible();
  await expect(page.getByLabel(/Workspace name/)).toBeDisabled();
  await expect(page.getByLabel(/Logo URL/)).toBeDisabled();
  await expect(page.getByLabel(/Favicon URL/)).toBeDisabled();
  await expect(page.getByLabel(/Footer line/)).toBeDisabled();
  await expect(page.locator('input[type="color"]')).toBeDisabled();
  const boxes = page.getByRole("heading", { name: "Branding", exact: true }).locator("..").locator("input");
  await expect(boxes).toHaveCount(6); // name, colour picker, colour text, logo, favicon, footer
  for (const box of await boxes.all()) await expect(box).toBeDisabled();
  const rPatch = await rafi.api.patch("branding", { data: { brandColor: "#000000" } });
  expect(rPatch.status()).toBe(403);
  expect(await rPatch.json()).toMatchObject({ message: MESSAGE_403_ADMIN });
  await ctx.close();
  // control: the same page for the admin has live inputs
  const admin = await signedIn(browser, sajol.acct);
  await admin.page.goto("/settings?section=branding");
  await expect(admin.page.getByLabel(/Workspace name/)).toBeEnabled();
  await expect(admin.page.getByLabel(/Footer line/)).toBeEnabled();
  await admin.ctx.close();
  // 2: Nadia
  const nPatch = await nadia.api.patch("branding", { data: { brandColor: "#000000" } });
  expect(nPatch.status()).toBe(403);
  expect(await nPatch.json()).toMatchObject({ message: MESSAGE_403_ADMIN });
  expect((await json<{ brandColor: string }>(await sajol.api.get("branding"), "branding after refusals")).brandColor, "nothing changed").toBe(before.brandColor);
  // 3: Nadia exports a doc she can see
  const pdf = await nadia.api.get(`documents/${doc.id}/pdf`);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  expect(pdfLines(await pdf.body())).toContain("Visible to the guest");
  // 4: Sajol
  const sPatch = await sajol.api.patch("branding", { data: { brandColor: "#000000" } });
  expect(sPatch.status()).toBe(200);
  expect(await sPatch.json()).toMatchObject({ brandColor: "#000000" });
  expect((await json<{ brandColor: string }>(await rafi.api.get("branding"), "branding read by a member")).brandColor).toBe("#000000");
});

test("TC-67-07 PDF route enforces doc visibility and tenancy", async ({ api, baseline }) => {
  const sajol = await api("sajol");
  const karim = await api("karim");
  const bAdmin = await ctxFor(await fresh(baseline.orgB.id, "admin"), baseline.orgB.id);
  const tag = Date.now().toString(36);
  const R = await makeDoc(sajol, `Restricted R ${tag}`, docOf(para("Only for Sajol")));
  await json(await sajol.patch(`documents/${R.id}/access`, { data: { access: "restricted", userIds: [baseline.people.sajol.id] } }), "restrict R to Sajol");
  const B1 = await makeDoc(bAdmin, `B1 ${tag}`, docOf(para("Org B")));
  const open = await makeDoc(sajol, `Open doc ${tag}`, docOf(para("Everyone")));

  // control: Karim can export a doc he may see
  const ok = await karim.get(`documents/${open.id}/pdf`);
  expect(ok.status()).toBe(200);
  expect(pdfRaw(await ok.body()).startsWith("%PDF-")).toBe(true);
  // 1: R as Karim
  const r = await karim.get(`documents/${R.id}/pdf`);
  expect(r.status()).toBe(403);
  expect(r.headers()["content-type"]).not.toContain("pdf");
  expect(await r.json()).toMatchObject({ message: "You don't have access to this document" });
  // 2: B1 as Karim
  await expectNotFound(await karim.get(`documents/${B1.id}/pdf`));
  // 3: R as Sajol
  const s = await sajol.get(`documents/${R.id}/pdf`);
  expect(s.status()).toBe(200);
  expect(pdfLines(await s.body())).toContain("Only for Sajol");
});
