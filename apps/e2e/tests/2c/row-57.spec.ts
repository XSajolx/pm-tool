import { test, expect } from "../../src/fixtures.js";
import { anonymousApi, apiCall, crm, dotbox, mkProposal, pdfText, proposalOf, refusal, sendProposal, shortDate, signIn, workspace, joinAsAdmin, type Prop, type Section } from "./helpers.js";

const pdfOf = async (api: import("@playwright/test").APIRequestContext, id: string, version: number) => {
  const res = await api.get(`crm/proposals/${id}/versions/${version}/pdf`);
  expect(res.status(), `PDF of v${version}`).toBe(200);
  expect(res.headers()["content-type"]).toContain("application/pdf");
  return pdfText(await res.body());
};
/** The frozen sections of a version, as the client's own link serves them (no authenticated route returns them). */
const publicView = async (token: string) => {
  const anon = await anonymousApi();
  const res = await anon.get(`public/proposals/${token}`);
  expect(res.status()).toBe(200);
  const b = (await res.json()) as { proposal: { version: number; title: string; total: number; sections: Section[] } };
  await anon.dispose();
  return b.proposal;
};
const TERMS = "50% on acceptance, 50% on launch. Quote valid for 30 days. Payment due within 14 days of invoice.";

test("TC-57-01 First send freezes v1 with content and PDF", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("'storage configured' is the harness's local upload directory (the PDF is served by GET /api/crm/proposals/<id>/versions/1/pdf, which needs the bearer token, so the PDF is fetched through the API and its text read with the 2a PDF helper). POST /send answers 201 where the case says 200 (NestJS default, no @HttpCode). 'Freeze': after the send the working copy is edited (total 6000, Terms 'changed after send') and v1's title, total, PDF text and stored sections (read from the client's own link, the only route that returns a version's sections) are shown unchanged, with the edit visible on the proposal itself as the control. 'Dotbox website' → 'Dotbox website <uid>'.");
  const tag = uid();
  const { ws, sajol } = await crm(baseline.orgA.id, "CRM Proposal Freeze Co", { sajol: true });
  const { deal, kim } = await dotbox(ws.ownerApi, tag, { stage: "Proposal" });
  const p = await mkProposal(ws.ownerApi, deal.id);
  const title = `Dotbox website ${tag} — Dotbox ${tag}`;
  expect(p).toMatchObject({ number: "PRO-0001", status: "draft", total: 5000, currency: "USD", title });

  const { page, ctx } = await signIn(browser, sajol!.acct);
  await page.goto(`/crm/proposals/${p.id}`);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const dialog = page.locator("div").filter({ has: page.getByRole("heading", { name: "Send v1" }) }).last();
  const ticked = dialog.getByRole("checkbox", { name: /Mr\. Kim/ });
  await expect(ticked).toBeChecked(); // pre-ticked
  const [res] = await Promise.all([page.waitForResponse(apiCall(`crm/proposals/${p.id}/send`, "POST")), dialog.getByRole("button", { name: "Send to 1" }).click()]);
  expect(res.status()).toBe(201);

  // header and aside
  await expect(page.getByText("Sent", { exact: true })).toBeVisible();
  await expect(page.getByText("v1", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Sent versions").locator("xpath=..")).toContainText("1");
  const aside = page.locator("aside").filter({ has: page.getByRole("heading", { name: "Versions & recipients" }) });
  const v1 = aside.getByRole("listitem").filter({ hasText: "v1" }).first();
  await expect(v1).toContainText("current");
  await expect(v1).toContainText(`${shortDate(new Date())} · Sajol`);
  await expect(v1.getByRole("link", { name: "PDF ↗" })).toBeVisible();
  await expect(v1).toContainText(`${title} · $5,000.00`);

  // API
  const got = await proposalOf(ws.ownerApi, p.id);
  expect(got.status).toBe("sent");
  expect(got.currentVersion).toBe(1);
  expect(got.versions).toHaveLength(1);
  expect(got.versions[0]).toMatchObject({ version: 1, title, total: 5000, currency: "USD", sentBy: { id: sajol!.acct.id, name: "Sajol" } });
  expect(got.versions[0]!.pdfUrl).toBeTruthy();
  expect(got.versions[0]!.recipients).toHaveLength(1);
  expect(got.versions[0]!.recipients[0]).toMatchObject({ contactId: kim.id, name: "Mr. Kim" });

  // the frozen PDF and content, before and after an edit of the working copy
  const pdf1 = await pdfOf(sajol!.api, p.id, 1);
  expect(pdf1).toContain("Total: USD 5,000.00");
  test.info().annotations.push({ type: "note", description: `T13: the PDF title line reads "${pdf1.split("\n")[0]!.replace(tag, "<uid>").replace(tag, "<uid>")}" - the em dash of the proposal title is printed as "?" (crm/pdf.ts esc() keeps Latin-1 only)` });
  expect(pdf1).toContain(`PRO-0001  ·  Version 1  ·  Dotbox ${tag}`);
  expect(pdf1).toContain("Terms");
  expect(pdf1).toContain("50% on acceptance, 50% on launch.");
  expect(pdf1).not.toContain("changed after send"); // absent now ...
  const sectionsBefore = (await publicView(got.versions[0]!.recipients[0]!.token)).sections;
  expect(sectionsBefore.find((s) => s.title === "Terms")?.body).toBe(TERMS);

  const edited = got.sections.map((s) => (s.title === "Terms" ? { ...s, body: "changed after send" } : s));
  expect((await sajol!.api.patch(`crm/proposals/${p.id}`, { data: { total: 6000, sections: edited } })).status()).toBe(200);
  const live = await proposalOf(sajol!.api, p.id);
  expect(live.total, "control: the working copy did change").toBe(6000);
  expect(live.sections.find((s) => s.title === "Terms")?.body, "control: the working copy's Terms did change").toBe("changed after send");
  const after = await proposalOf(sajol!.api, p.id);
  expect(after.versions).toHaveLength(1);
  expect(after.versions[0]).toMatchObject({ version: 1, title, total: 5000, currency: "USD" });
  const pdf1Again = await pdfOf(sajol!.api, p.id, 1);
  expect(pdf1Again, "v1's PDF text is byte-for-byte what it was").toBe(pdf1);
  expect(pdf1Again).not.toContain("changed after send"); // ... and still absent after the edit that put it in the working copy
  expect(pdf1Again).not.toContain("6,000.00");
  const viewAfter = await publicView(after.versions[0]!.recipients[0]!.token);
  expect(viewAfter.sections, "v1's stored sections are unchanged").toEqual(sectionsBefore);
  expect(viewAfter.total).toBe(5000);
  await ctx.close();
});

test("TC-57-02 Editing after v1 and sending v2 leaves v1 untouched", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("POST /send answers 201 (standing drift). The PDFs are fetched through the API with the bearer token (the aside links point at that same authenticated route) and read with the 2a PDF helper. 'v1 PDF contains the old Terms; v2 contains \"40/60 split\"' is checked on the PDF text, with each 'absent' paired with the other version's text as control. 'Dotbox website' → 'Dotbox website <uid>'.");
  const tag = uid();
  const { ws, sajol } = await crm(baseline.orgA.id, "CRM Proposal V2 Co", { sajol: true });
  const { deal, kim } = await dotbox(ws.ownerApi, tag, { stage: "Proposal" });
  const p = await mkProposal(ws.ownerApi, deal.id);
  const sent = await sendProposal(ws.ownerApi, p.id, [{ contactId: kim.id }]);
  expect(sent.currentVersion).toBe(1);
  expect(sent.sections.find((s) => s.title === "Terms")?.body).toBe(TERMS);
  const title = `Dotbox website ${tag} — Dotbox ${tag}`;

  const { page, ctx } = await signIn(browser, sajol!.acct);
  await page.goto(`/crm/proposals/${p.id}`);
  // 1: Total 6000, Terms '40/60 split', Save sections
  const total = page.getByLabel("Total");
  await total.fill("6000");
  const [tr] = await Promise.all([page.waitForResponse(apiCall(`crm/proposals/${p.id}`, "PATCH")), total.blur()]);
  expect(tr.status()).toBe(200);
  const sectionTitles = await page.getByPlaceholder("Section title").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  const terms = page.getByPlaceholder("Write this section…").nth(sectionTitles.indexOf("Terms"));
  await terms.fill("40/60 split");
  const [sr] = await Promise.all([page.waitForResponse(apiCall(`crm/proposals/${p.id}`, "PATCH")), page.getByRole("button", { name: "Save sections" }).click()]);
  expect(sr.status()).toBe(200);
  // 2: Send v2 to Mr. Kim
  await page.getByRole("button", { name: "Send v2" }).click();
  const dialog = page.locator("div").filter({ has: page.getByRole("heading", { name: "Send v2" }) }).last();
  await expect(dialog.getByRole("checkbox", { name: /Mr\. Kim/ })).toBeChecked();
  const [res] = await Promise.all([page.waitForResponse(apiCall(`crm/proposals/${p.id}/send`, "POST")), dialog.getByRole("button", { name: "Send to 1" }).click()]);
  expect(res.status()).toBe(201);

  // 3: the aside lists v2 [current] then v1 (no badge)
  const aside = page.locator("aside").filter({ has: page.getByRole("heading", { name: "Versions & recipients" }) });
  const cards = aside.getByRole("list").first().getByRole("listitem").filter({ has: page.getByText(/^v[12]$/) });
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText("v2");
  await expect(cards.nth(0)).toContainText("current");
  await expect(cards.nth(0)).toContainText(`${title} · $6,000.00`);
  await expect(cards.nth(1)).toContainText("v1");
  await expect(cards.nth(1)).not.toContainText("current");
  await expect(cards.nth(1)).toContainText(`${title} · $5,000.00`);
  // 4: both PDFs
  const href1 = await cards.nth(1).getByRole("link", { name: "PDF ↗" }).getAttribute("href");
  const href2 = await cards.nth(0).getByRole("link", { name: "PDF ↗" }).getAttribute("href");
  expect(href1).toMatch(new RegExp(`/api/crm/proposals/${p.id}/versions/1/pdf$`));
  expect(href2).toMatch(new RegExp(`/api/crm/proposals/${p.id}/versions/2/pdf$`));
  const pdf1 = await pdfOf(sajol!.api, p.id, 1);
  const pdf2 = await pdfOf(sajol!.api, p.id, 2);
  expect(pdf1).toContain("50% on acceptance, 50% on launch.");
  expect(pdf1).not.toContain("40/60 split");
  expect(pdf1).toContain("Total: USD 5,000.00");
  expect(pdf2).toContain("40/60 split");
  expect(pdf2).not.toContain("50% on acceptance");
  expect(pdf2).toContain("Total: USD 6,000.00");
  // 5: API
  const got = await proposalOf(sajol!.api, p.id);
  expect(got.currentVersion).toBe(2);
  expect(got.versions.map((v) => v.version)).toEqual([2, 1]);
  expect(got.versions[1]!.total).toBe(5000);
  expect(got.versions[0]!.total).toBe(6000);
  await ctx.close();
});

test("TC-57-06 RBAC/auth on version PDFs and send", async ({ baseline, uid, caseDrift, finding }) => {
  finding("GET /api/crm/proposals/<id>/versions/1/pdf answers 200 with the PDF to a guest (Nadia): ProposalsController.pdf() has no @Roles decorator, so any member of the organisation, guests included, can download a sent proposal. The case's note names exactly this (expected 403, 'no @Roles today → 200').");
  caseDrift("POST /send answers 201 (standing drift; the case says 200). 'Dotbox website' → 'Dotbox website <uid>'.");
  const tag = uid();
  const { ws, rafi, nadia } = await crm(baseline.orgA.id, "CRM Proposal PDF Auth Co", { rafi: true, nadia: true });
  const { deal, kim } = await dotbox(ws.ownerApi, tag, { stage: "Proposal" });
  const p = await mkProposal(ws.ownerApi, deal.id);
  await sendProposal(ws.ownerApi, p.id, [{ contactId: kim.id }]);
  const url = `crm/proposals/${p.id}/versions/1/pdf`;

  // 1: Rafi may send
  const send = await rafi!.api.post(`crm/proposals/${p.id}/send`, { data: { recipients: [{ contactId: kim.id }] } });
  expect(send.status()).toBe(201);
  expect(((await send.json()) as Prop).currentVersion).toBe(2);
  // 4 (control first): Rafi gets the PDF
  const asRafi = await rafi!.api.get(url);
  expect(asRafi.status()).toBe(200);
  expect(pdfText(await asRafi.body())).toContain("Total: USD 5,000.00");
  // 2: no token
  const anon = await anonymousApi();
  const noAuth = await anon.get(`crm/proposals/${p.id}/versions/1/pdf`);
  expect(noAuth.status()).toBe(401);
  expect(await refusal(noAuth)).toBe("Missing bearer token");
  await anon.dispose();
  // 3: the guest
  const asNadia = await nadia!.api.get(url);
  expect.soft(asNadia.status(), "GET the version PDF as a guest").toBe(403);
});

test("TC-57-07 Tenant isolation: versions and PDFs of another org", async ({ baseline, uid, caseDrift }) => {
  caseDrift("two throwaway workspaces stand in for Org A and Org B; Sakif owns A and is an admin of B (an invitation adds the membership, so the send reaches the service rather than the role guard). 'Dotbox' carries a uid() suffix.");
  const tag = uid();
  const A = await workspace(baseline.orgA.id, "CRM Proposal Tenant A", "Sakif");
  const B = await workspace(baseline.orgA.id, "CRM Proposal Tenant B", "Bob");
  const { deal, kim } = await dotbox(A.ownerApi, tag, { stage: "Proposal" });
  const pa = await mkProposal(A.ownerApi, deal.id);
  await sendProposal(A.ownerApi, pa.id, [{ contactId: kim.id }]);
  const sakifInB = await joinAsAdmin(B, A.owner);

  // control: A reads its own proposal and PDF
  expect((await proposalOf(A.ownerApi, pa.id)).versions).toHaveLength(1);
  expect(await pdfOf(A.ownerApi, pa.id, 1)).toContain("Total: USD 5,000.00");
  // 1: GET through org B
  const get = await sakifInB.get(`crm/proposals/${pa.id}`);
  expect(get.status()).toBe(404);
  expect(await refusal(get)).toBe("Proposal not found");
  // 2: the PDF
  const pdf = await sakifInB.get(`crm/proposals/${pa.id}/versions/1/pdf`);
  expect(pdf.status()).toBe(404);
  expect(await refusal(pdf)).toBe("No PDF for that version");
  // 3: send
  const send = await sakifInB.post(`crm/proposals/${pa.id}/send`, { data: { recipients: [{ name: "Eve", email: "eve@example.com" }] } });
  expect(send.status()).toBe(404);
  // nothing happened to A's proposal
  const after = await proposalOf(A.ownerApi, pa.id);
  expect(after.currentVersion).toBe(1);
  expect(after.versions).toHaveLength(1);
  expect(after.versions[0]!.recipients.map((r) => r.name)).toEqual(["Mr. Kim"]);
});
