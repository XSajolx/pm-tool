import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import {
  MESSAGE_403_ADMIN,
  TINY_PNG,
  anonymous,
  apiCall,
  auditOf,
  clientSigners,
  contractAct,
  contractOf,
  contractTemplatesOf,
  crm,
  dealOf,
  dotboxCrm,
  gotoReady,
  inboxRows,
  json,
  makeProject,
  messageOf,
  mkContract,
  mkDeal,
  notesOf,
  notificationsOf,
  openDeal,
  pdfText,
  publicRaw,
  signIn,
  signerUserAgent,
  stageNamed,
  tokenOfSigner,
  typedSignature,
  utcDay,
  type ContractRow,
} from "./helpers.js";
import { pdfRaw } from "../2a/helpers.js";

const LOOPBACK = /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/;
const signPath = (token: string) => `public/contracts/${token}/sign`;
const titleOf = (n: string) => (p: Page) => p.getByRole("heading", { level: 1, name: n, exact: true });
/** The status pill in the contract page's header (next to the number). */
const statusPill = (page: Page, number: string, label: string) => page.getByRole("heading", { name: number, exact: true }).locator("xpath=..").getByText(label, { exact: true });
const button = (scope: Page | ReturnType<Page["locator"]>, name: string) => scope.getByRole("button", { name, exact: true });

/** A workspace named like the case's own, with Sajol (admin), optionally Rafi (member), and company Dotbox with Kim (and Lee). */
async function contractSet(baseline: { orgA: { id: string } }, name: string, opts: { rafi?: boolean; lee?: boolean } = {}) {
  const c = await crm(baseline.orgA.id, name, { sajol: true, rafi: opts.rafi });
  const co = await dotboxCrm(c.sajol!.api, { lee: opts.lee });
  return { ...c, ...co, admin: c.sajol!.api };
}
const sendTo = async (api: APIRequestContext, set: { company: { id: string }; kim: { id: string }; lee?: { id: string } }, extra: Record<string, unknown> = {}) => {
  const c = await mkContract(api, { companyId: set.company.id, contactId: set.kim.id, signers: [{ contactId: set.kim.id }, ...(set.lee ? [{ contactId: set.lee.id }] : [])], ...extra });
  return contractAct(api, c.id, "send");
};
const todayCandidates = (t0: Date, t1: Date) => [utcDay(t0), utcDay(t1)];

test("TC-158-01 Create from template seeds title, deadline, signers and countersign default", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'kim@dotbox.kr' contact 'Kim' and company 'Dotbox' are created in a throwaway workspace with those exact names; the audit 'activity created number CON-0001' is read from GET /audit (admin). POST /crm/contracts answers 201 (NestJS default). 'validUntil ≈ today + 30 d' is compared with the server's own clock on the same machine (±2 minutes).");
  const set = await contractSet(baseline, "CRM Contract Create Co");
  const tpl = (await contractTemplatesOf(set.admin)).find((t) => t.name === "Service agreement")!;
  expect(tpl.kind).toBe("service_agreement");

  const { page, ctx } = await signIn(browser, set.sajol!.acct);
  await page.goto("/crm/contracts");
  await button(page, "New contract").click();
  const dialog = page.locator("form").filter({ has: page.getByRole("heading", { name: "New contract", exact: true }) });
  await dialog.getByRole("button", { name: /^Service agreement/ }).click();
  await dialog.getByLabel("Client company").selectOption({ label: "Dotbox" });
  await dialog.getByLabel("Signs for the client").selectOption({ label: "Kim" });
  const t0 = Date.now();
  const [res] = await Promise.all([page.waitForResponse(apiCall("crm/contracts", "POST")), button(dialog, "Create draft").click()]);
  expect(res.status()).toBe(201);
  const created = (await res.json()) as ContractRow;
  expect(res.request().postDataJSON()).toMatchObject({ templateId: tpl.id, companyId: set.company.id, contactId: set.kim.id });
  await expect(page).toHaveURL(new RegExp(`/crm/contracts/${created.id}$`));

  // the page
  await expect(page.getByRole("heading", { name: "CON-0001", exact: true })).toBeVisible();
  await expect(statusPill(page, "CON-0001", "Draft")).toBeVisible();
  await expect(page.getByLabel("Title")).toHaveValue("Service agreement — Dotbox");
  await expect(page.getByLabel("Type")).toHaveValue("service_agreement");
  await expect(page.getByRole("checkbox", { name: /Countersign required/ })).toBeChecked();
  await expect(page.getByLabel("Signs for us")).toHaveValue(set.sajol!.acct.id);
  await expect(page.getByPlaceholder("Full name")).toHaveValue("Kim");
  await expect(page.getByPlaceholder("Email")).toHaveValue("kim@dotbox.kr");
  await expect(page.getByText('Created from template "Service agreement"')).toBeVisible();
  const titles = page.getByPlaceholder("Section title");
  await expect(titles).toHaveCount(tpl.sections.length);
  for (let i = 0; i < tpl.sections.length; i++) await expect(titles.nth(i)).toHaveValue(tpl.sections[i]!.title);

  // the stored contract
  const c = await contractOf(set.admin, created.id);
  expect(c).toMatchObject({ number: "CON-0001", status: "draft", title: "Service agreement — Dotbox", kind: "service_agreement", requireCountersign: true, templateId: tpl.id });
  expect(Math.abs(new Date(c.validUntil!).getTime() - (t0 + 30 * 86_400_000)), "validUntil = now + 30 days").toBeLessThan(120_000);
  await expect(page.getByLabel("Sign by")).toHaveValue(c.validUntil!.slice(0, 10));
  expect(c.sections, "sections = template sections").toEqual(tpl.sections);
  expect(c.signers).toHaveLength(2);
  const [client, company] = [c.signers.find((s) => s.role === "client")!, c.signers.find((s) => s.role === "company")!];
  expect(client).toMatchObject({ contactId: set.kim.id, name: "Kim", email: "kim@dotbox.kr", token: null, signedAt: null });
  expect(company).toMatchObject({ userId: set.sajol!.acct.id, name: "Sajol", signedAt: null });
  expect(c.events).toHaveLength(1);
  expect(c.events[0]).toMatchObject({ kind: "created", detail: 'Created from template "Service agreement"' });
  const created_ = (await auditOf(set.admin, "contract", c.id)).filter((e) => e.action === "created");
  expect(created_).toHaveLength(1);
  expect(created_[0]!.changes).toEqual([{ field: "number", from: null, to: "CON-0001" }]);
  await ctx.close();
});

test("TC-158-02 Send freezes merge fields and mints one link per client signer", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("'made on 2026-09-21' → the send date of the run (server date, UTC); the organisation is named '4S Digital <uid>' for this throwaway workspace, so the quoted Parties text carries that name; 'represented by Kim …' = the first signer's name 'Kim'; 'Open the deal' = the deal drawer, which lists the note and activity. POST /send answers 201 (NestJS default).");
  const tag = uid();
  const orgName = `4S Digital ${tag}`;
  const set = await contractSet(baseline, orgName, { lee: true });
  const admin = set.admin;
  const riverside = await makeProject(admin, "Riverside");
  const stage = await stageNamed(admin, "Proposal");
  const deal = await mkDeal(admin, "Dotbox website", { companyId: set.company.id, contactId: set.kim.id, value: 12000, stageId: stage.id });
  const draft = await mkContract(admin, { companyId: set.company.id, contactId: set.kim.id, dealId: deal.id, projectId: riverside.id, fields: { fee: 12000, currency: "USD", startDate: "2026-10-01", endDate: "2026-12-31" }, signers: [{ contactId: set.kim.id }, { contactId: set.lee!.id }] });
  expect(draft.status).toBe("draft");
  const dealBefore = await dealOf(admin, deal.id);

  const { page, ctx } = await signIn(browser, set.sajol!.acct);
  await page.goto(`/crm/contracts/${draft.id}`);
  const t0 = new Date();
  const [res] = await Promise.all([page.waitForResponse(apiCall(`crm/contracts/${draft.id}/send`, "POST")), button(page, "Send for signature").click()]);
  expect(res.status()).toBe(201);
  const t1 = new Date();
  await expect(statusPill(page, draft.number, "Sent")).toBeVisible();
  await button(page, "Preview").click();

  const c = await contractOf(admin, draft.id);
  expect(c.status).toBe("sent");
  const parties = c.rendered!.find((s) => s.key === "parties")!;
  const date = /made on (\d{4}-\d{2}-\d{2}) between/.exec(parties.body)?.[1];
  expect(todayCandidates(t0, t1), "the send date is today").toContain(date);
  expect(parties.body).toBe(`This Service Agreement (the "Agreement") is made on ${date} between ${orgName} ("Provider") and Dotbox ("Client"), represented by Kim.`);
  await expect(page.getByText(parties.body, { exact: true })).toBeVisible();
  const fee = c.rendered!.find((s) => s.key === "fee")!;
  expect(fee.body).toContain("Client will pay USD 12,000.00 for the Services.");
  await expect(page.getByText(fee.body, { exact: true })).toBeVisible();
  const term = c.rendered!.find((s) => s.key === "term")!;
  expect(term.body).toBe("The Services start on 2026-10-01 and are expected to complete by 2026-12-31, subject to timely feedback and materials from Client.");
  await expect(page.getByText(term.body, { exact: true })).toBeVisible();
  expect(c.rendered!.find((s) => s.key === "services")!.body).toContain("for Riverside (the");
  expect(JSON.stringify(c.rendered), "no merge field is left").not.toMatch(/\{\{/);
  // the working copy keeps its placeholders (the frozen text is a separate column)
  expect(c.sections.find((s) => s.key === "parties")!.body).toContain("{{client}}");

  // the signer rows: two distinct 48-hex tokens, each with a link and a 'Copy link'
  const signers = clientSigners(c);
  expect(signers.map((s) => s.name)).toEqual(["Kim", "Lee"]);
  const tokens = signers.map((s) => s.token!);
  for (const t of tokens) expect(t).toMatch(/^[0-9a-f]{48}$/);
  expect(new Set(tokens).size).toBe(2);
  const aside = page.locator("aside");
  await expect(button(aside, "Copy link")).toHaveCount(2);
  for (let i = 0; i < 2; i++) await expect(aside.getByRole("textbox").nth(i)).toHaveValue(new RegExp(`/c/${tokens[i]}$`));
  // the event
  expect(c.events.filter((e) => e.kind === "sent")).toHaveLength(1);
  expect(c.events.find((e) => e.kind === "sent")!.detail).toBe("Sent to Kim, Lee");
  await expect(aside.getByText("Sent to Kim, Lee", { exact: true })).toBeVisible();

  // the deal: a note and a moved activity clock
  const noteText = `Sent contract CON-0001 (${draft.title}) to Kim, Lee`;
  expect((await notesOf(admin, "deal", deal.id)).filter((n) => n.body === noteText)).toHaveLength(1);
  const dealAfter = await dealOf(admin, deal.id);
  expect(new Date(dealAfter.lastActivityAt).getTime(), "the deal's activity moved").toBeGreaterThan(new Date(dealBefore.lastActivityAt).getTime());
  const drawer = await openDeal(page, deal.id, deal.title);
  await expect(drawer.getByText(noteText, { exact: true })).toBeVisible();
  await ctx.close();
});

test("TC-158-03 Send refused without signer or sections; not a draft", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'Draft without client signers; draft with sections emptied; a sent contract' are made through the API in a throwaway workspace. The Send button's tooltip is its title attribute. The control is a valid draft whose send is accepted; every refused contract is read back unchanged.");
  const set = await contractSet(baseline, "CRM Contract Send Refusals Co");
  const admin = set.admin;
  const noSigner = await mkContract(admin, { title: "No signer" });
  expect(clientSigners(noSigner)).toHaveLength(0);
  const noSections = await mkContract(admin, { title: "No sections", signers: [{ name: "Kim", email: "kim@dotbox.kr" }] });
  const emptied = await json<ContractRow>(await admin.patch(`crm/contracts/${noSections.id}`, { data: { sections: [] } }), "empty the sections");
  expect(emptied.sections).toEqual([]);
  const sent = await sendTo(admin, set, { title: "Already sent" });
  const tokenBefore = clientSigners(sent)[0]!.token;
  const control = await mkContract(admin, { title: "Control", signers: [{ name: "Kim", email: "kim@dotbox.kr" }] });

  // 1: the button and the API
  const { page, ctx } = await signIn(browser, set.sajol!.acct);
  await page.goto(`/crm/contracts/${noSigner.id}`);
  const send = button(page, "Send for signature");
  await expect(send).toBeVisible();
  await expect(send).toBeDisabled();
  await expect(send).toHaveAttribute("title", "Add a client signer");
  await page.goto(`/crm/contracts/${control.id}`);
  await expect(button(page, "Send for signature"), "control: a draft with a signer can be sent").toBeEnabled();
  await ctx.close();
  const r1 = await admin.post(`crm/contracts/${noSigner.id}/send`);
  expect([r1.status(), await r1.json().then((b: any) => b.message)]).toEqual([400, "Add at least one client signer"]);
  // 2
  const r2 = await admin.post(`crm/contracts/${noSections.id}/send`);
  expect([r2.status(), await r2.json().then((b: any) => b.message)]).toEqual([400, "The contract has no sections"]);
  // 3
  const r3 = await admin.post(`crm/contracts/${sent.id}/send`);
  expect([r3.status(), await r3.json().then((b: any) => b.message)]).toEqual([400, "Only a draft can be sent"]);

  // nothing changed
  expect((await contractOf(admin, noSigner.id)).status).toBe("draft");
  const nsAfter = await contractOf(admin, noSections.id);
  expect([nsAfter.status, nsAfter.sentAt, nsAfter.rendered, clientSigners(nsAfter)[0]!.token]).toEqual(["draft", null, null, null]);
  const sentAfter = await contractOf(admin, sent.id);
  expect(sentAfter.status).toBe("sent");
  expect(clientSigners(sentAfter)[0]!.token, "no new link was minted").toBe(tokenBefore);
  expect(sentAfter.events.filter((e) => e.kind === "sent")).toHaveLength(1);
  // control
  expect((await contractAct(admin, control.id, "send")).status).toBe("sent");
});

test("TC-158-05 Typed signature records name, title, time, IP and device", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'Kim Min-jun' signs through the page (typed); the stored device string is read from the database because no API exposes it (the signer shape stops at signatureIp), and compared with the browser's own navigator.userAgent. 'client IP (x-forwarded-for first hop)': the browser reaches the API directly, so its IP is the loopback address; the first-hop rule is checked with a second signer (Lee) who signs through the API with 'x-forwarded-for: 203.0.113.7, 10.9.9.9' and a 700-character user agent (T13 probe). The inbox is read through GET /notifications of the contract's creator (Sajol).");
  const set = await contractSet(baseline, "CRM Contract Typed Sign Co", { lee: true });
  const admin = set.admin;
  const sent = await sendTo(admin, set, { title: "Typed signature contract" });
  const kimToken = tokenOfSigner(sent, "Kim");
  const leeToken = tokenOfSigner(sent, "Lee");

  const { page, ctx } = await anonymous(browser);
  await gotoReady(page, `/c/${kimToken}`, titleOf("Typed signature contract"));
  const ua = await page.evaluate(() => navigator.userAgent);
  const t0 = Date.now();
  await button(page, "Type").click();
  await page.getByPlaceholder("Full legal name").fill("Kim Min-jun");
  await page.getByPlaceholder("Title / role (optional)").fill("CEO");
  const signBtn = button(page, "Sign agreement");
  await expect(signBtn, "disabled until the agreement is ticked").toBeDisabled();
  await page.getByRole("checkbox", { name: /I have read this agreement/ }).check();
  await expect(signBtn).toBeEnabled();
  const [res] = await Promise.all([page.waitForResponse(apiCall(signPath(kimToken), "POST")), signBtn.click()]);
  expect(res.status()).toBe(201);
  expect(res.request().postDataJSON()).toMatchObject({ signatureType: "typed", name: "Kim Min-jun", title: "CEO", agreed: true });
  await expect(page.getByText("You have signed", { exact: true })).toBeVisible();
  await expect(page.getByText(/Signed by Kim Min-jun, CEO on/)).toBeVisible();

  // the stored signature, read back through the admin API
  const c = await contractOf(admin, sent.id);
  const kim = c.signers.find((s) => s.name === "Kim")!;
  expect(Math.abs(new Date(kim.signedAt!).getTime() - t0), "signed now").toBeLessThan(120_000);
  expect(kim).toMatchObject({ signatureType: "typed", signatureName: "Kim Min-jun", signatureTitle: "CEO", signatureImage: null });
  expect(kim.signatureIp, "the client's IP").toMatch(LOOPBACK);
  const stored = await signerUserAgent(kim.id); // DB: the signer shape does not expose signature_user_agent
  expect(stored!.length).toBeLessThanOrEqual(500);
  expect(stored).toBe(ua);
  const ev = c.events.filter((e) => e.kind === "signed");
  expect(ev).toHaveLength(1);
  expect(ev[0]).toMatchObject({ detail: "Kim Min-jun signed (typed)" });
  expect(ev[0]!.ip).toMatch(LOOPBACK);
  expect(c.status, "one of two clients signed and nobody countersigned: not executed").not.toBe("signed");
  // the inbox of the creator
  const inbox = inboxRows(await notificationsOf(set.sajol!.api), sent.id, "contract_signed");
  expect(inbox).toHaveLength(1);
  expect(inbox[0]!.title).toBe("Kim Min-jun signed contract CON-0001");

  // as admin: the audit trail and the signer row
  const team = await signIn(browser, set.sajol!.acct);
  await team.page.goto(`/crm/contracts/${sent.id}`);
  const aside = team.page.locator("aside");
  await expect(aside.getByText("Kim Min-jun signed (typed)")).toBeVisible();
  await expect(aside.getByText(new RegExp(`signed as Kim Min-jun \\(typed\\) .*${kim.signatureIp!.replace(/[.:]/g, "\\$&")}`))).toBeVisible();
  await team.ctx.close();

  // T13 probe: the first hop of x-forwarded-for, and the 500-character cap on the device string
  const longUa = "Orbit-E2E/1.0 " + "x".repeat(686);
  expect(longUa).toHaveLength(700);
  const lee = await publicRaw("post", signPath(leeToken), { data: typedSignature("Lee Ji-woo", { title: "COO" }), headers: { "x-forwarded-for": "203.0.113.7, 10.9.9.9", "user-agent": longUa } });
  expect(lee.status).toBe(201);
  const leeRow = clientSigners(await contractOf(admin, sent.id)).find((s) => s.name === "Lee")!;
  expect(leeRow.signatureIp).toBe("203.0.113.7");
  const leeUa = await signerUserAgent(leeRow.id);
  expect(leeUa!.length).toBe(500);
  expect(leeUa).toBe(longUa.slice(0, 500));
  test.info().annotations.push({ type: "note", description: "T13: a second signer (Lee) was signed through the API with x-forwarded-for '203.0.113.7, 10.9.9.9' (stored IP 203.0.113.7, the first hop) and a 700-character user agent (stored 500 characters)" });
  await ctx.close();
});

test("TC-158-06 Drawn signature requires a PNG data URL and size limit", async ({ browser, baseline, caseDrift, finding }) => {
  finding("The executed/public PDF does not show a drawn signature image: crm/pdf.ts has no image support and ContractsService.render (contracts.service.ts:486-491) prints only the text '(drawn signature on file)', so 'PDF shows the image' fails. The image is stored and shown on the public page and the contract page.");
  finding("A 320,000-character PNG data URL answers 413 Payload Too Large, not 400 'Signature image is too large': the API sets no body-size option (main.ts / app.setup.ts have no json limit), so the framework's default JSON body limit (about 100 kB) stops the request before the zod schema (max 300,000) or validateSignature (contracts.service.ts:662) can answer. The same limit makes every drawn image above ~100 kB unusable although the product allows up to 300,000.");
  caseDrift("The over-limit message: the case itself notes that the zod max (300,000) also answers 400; the test asserts 400 and records the actual answer. 'Real small PNG' = the 1x1 PNG a canvas would export, sent through the API for a second signer (Lee) as the positive control; Kim then draws on the canvas with the mouse. Refused calls are read back as the admin: Kim's signer row stays unsigned.");
  const set = await contractSet(baseline, "CRM Contract Drawn Sign Co", { lee: true });
  const admin = set.admin;
  const sent = await sendTo(admin, set, { title: "Drawn signature contract" });
  const kimToken = tokenOfSigner(sent, "Kim");
  const leeToken = tokenOfSigner(sent, "Lee");
  const unsigned = async () => clientSigners(await contractOf(admin, sent.id)).find((s) => s.name === "Kim")!.signedAt;

  const { page, ctx } = await anonymous(browser);
  await gotoReady(page, `/c/${kimToken}`, titleOf("Drawn signature contract"));
  // 1: Draw, empty canvas, agree: Sign stays disabled
  await button(page, "Draw").click();
  await page.getByRole("checkbox", { name: /I have read this agreement/ }).check();
  await expect(button(page, "Sign agreement")).toBeDisabled();
  expect(await unsigned()).toBeNull();

  // 2: a JPEG data URL
  const jpeg = await publicRaw("post", signPath(kimToken), { data: { signatureType: "drawn", name: "Kim Min-jun", agreed: true, image: "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBD" } });
  expect([jpeg.status, messageOf(jpeg)]).toEqual([400, "Draw your signature first"]);
  // a drawn signature with no image at all
  const none = await publicRaw("post", signPath(kimToken), { data: { signatureType: "drawn", name: "Kim Min-jun", agreed: true, image: null } });
  expect([none.status, messageOf(none)]).toEqual([400, "Draw your signature first"]);
  // 3: 320,000 characters of PNG data URL
  const huge = "data:image/png;base64," + "A".repeat(320_000 - "data:image/png;base64,".length);
  expect(huge).toHaveLength(320_000);
  const big = await publicRaw("post", signPath(kimToken), { data: { signatureType: "drawn", name: "Kim Min-jun", agreed: true, image: huge } });
  expect.soft(big.status, "the case expects 400").toBe(400);
  expect.soft(JSON.stringify(big.body) + big.text, "the case expects 'Signature image is too large' (or the schema's 300,000 limit)").toMatch(/too large|300000/i);
  test.info().annotations.push({ type: "note", description: `T13: the 320,000-character PNG data URL answered HTTP ${big.status} ${big.text.slice(0, 120).replace(/\s+/g, " ")}` });
  expect(await unsigned(), "none of the refused calls signed").toBeNull();
  // the control: a real, small PNG data URL is accepted (second signer)
  const ok = await publicRaw("post", signPath(leeToken), { data: { signatureType: "drawn", name: "Lee Ji-woo", agreed: true, image: TINY_PNG } });
  expect(ok.status, "control: a small PNG is accepted").toBe(201);
  const leeRow = clientSigners(await contractOf(admin, sent.id)).find((s) => s.name === "Lee")!;
  expect(leeRow).toMatchObject({ signatureType: "drawn", signatureImage: TINY_PNG });
  expect(await unsigned()).toBeNull();

  // 4: draw a real signature and sign
  const canvas = page.locator("canvas");
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + 80);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + 30 + i * 18, box.y + 80 + (i % 2 ? -25 : 25), { steps: 3 });
  await page.mouse.up();
  await page.getByPlaceholder("Full legal name").fill("Kim Min-jun");
  const signBtn = button(page, "Sign agreement");
  await expect(signBtn).toBeEnabled();
  const [res] = await Promise.all([page.waitForResponse(apiCall(signPath(kimToken), "POST")), signBtn.click()]);
  expect(res.status()).toBe(201);
  const sentImage = (res.request().postDataJSON() as { image: string }).image;
  expect(sentImage).toMatch(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/);
  await expect(page.getByText("You have signed", { exact: true })).toBeVisible();
  const kim = clientSigners(await contractOf(admin, sent.id)).find((s) => s.name === "Kim")!;
  expect(kim).toMatchObject({ signatureType: "drawn", signatureImage: sentImage, signatureName: "Kim Min-jun" });
  await expect(page.getByAltText("signature").first()).toBeVisible();

  // the PDF: the marker text is there (positive control), the image is not embedded
  const pdf = await publicRaw("get", `public/contracts/${kimToken}/pdf`);
  expect(pdf.status).toBe(200);
  expect(pdfText(pdf.bytes), "control: the PDF lists the drawn signature").toContain("(drawn signature on file)");
  expect.soft(/\/Subtype\s*\/Image/.test(pdfRaw(pdf.bytes)), "the PDF embeds the drawn signature as an image").toBe(true);
  await ctx.close();
});

test("TC-158-08 Countersign completes the contract, stores PDF and notifies", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'Sakif is company signer' = the workspace owner Sakif who created the contract; the client signed through the API first (typed 'Kim Min-jun'). 'storage' = the stored key (pdfKey, returned by the API) and the stored PDF's text, read through GET /crm/contracts/:id/pdf, which serves the stored file once pdfKey is set; the 'absent' checks are paired with the same checks on the PDF rendered before the countersignature. The inbox is the creator's GET /notifications. POST /countersign answers 201 (NestJS default). Nothing here involves e-mail.");
  const set = await contractSet(baseline, "CRM Contract Countersign Co");
  const owner = set.ws.ownerApi;
  const sent = await sendTo(owner, set, { title: "Countersign contract" });
  expect(sent.signers.find((s) => s.role === "company")).toMatchObject({ userId: set.ws.owner.id, name: "Sakif" });
  const kimToken = tokenOfSigner(sent, "Kim");
  const client = await publicRaw("post", signPath(kimToken), { data: typedSignature("Kim Min-jun", { title: "CEO" }) });
  expect(client.status).toBe(201);
  const mid = await contractOf(owner, sent.id);
  expect(mid.status, "client signed, countersignature still missing").not.toBe("signed");
  expect(mid.pdfKey).toBeNull();
  // the on-demand PDF before: the company line is unsigned (control for the 'absent' checks)
  const before = await owner.get(`crm/contracts/${sent.id}/pdf`);
  expect(before.ok()).toBe(true);
  const beforeText = pdfText(await before.body());
  expect(beforeText).toContain("(not yet signed)");
  expect(beforeText).toContain("/s/ Kim Min-jun");
  expect(beforeText).not.toContain("/s/ Sadiqul Sakif");
  expect(beforeText).not.toContain("All parties signed");

  const { page, ctx } = await signIn(browser, set.ws.owner);
  await page.goto(`/crm/contracts/${sent.id}`);
  await button(page, "Countersign").click();
  const dialog = page.locator("div").filter({ has: page.getByRole("heading", { name: "Countersign CON-0001", exact: true }) }).last();
  await button(dialog, "Type").click();
  await dialog.getByPlaceholder("Full legal name").fill("Sadiqul Sakif");
  await dialog.getByRole("checkbox", { name: /I am authorised to sign/ }).check();
  const [res] = await Promise.all([page.waitForResponse(apiCall(`crm/contracts/${sent.id}/countersign`, "POST")), button(dialog, "Sign").click()]);
  expect(res.status()).toBe(201);
  expect(res.request().postDataJSON()).toMatchObject({ signatureType: "typed", name: "Sadiqul Sakif", agreed: true });

  // status, events, stored key
  await expect(statusPill(page, "CON-0001", "Signed")).toBeVisible();
  const c = await contractOf(owner, sent.id);
  expect(c.status).toBe("signed");
  expect(c.signedAt).toBeTruthy();
  expect(c.events.map((e) => e.kind)).toEqual(expect.arrayContaining(["countersigned", "completed"]));
  expect(c.events.find((e) => e.kind === "completed")!.detail).toBe("All parties signed — contract executed");
  expect(c.events.find((e) => e.kind === "countersigned")!.detail).toBe("Sadiqul Sakif signed for the company (typed)");
  expect(c.pdfKey).toBe(`${set.ws.orgId}/contracts/${sent.id}/CON-0001-signed.pdf`);
  await expect(page.getByText("Executed PDF", { exact: true })).toBeVisible();
  await expect(page.locator("dl").getByRole("button", { name: "open", exact: true })).toBeVisible();
  // the stored PDF
  const after = await owner.get(`crm/contracts/${sent.id}/pdf`);
  expect(after.ok()).toBe(true);
  const afterBytes = await after.body();
  expect(afterBytes.subarray(0, 5).toString()).toBe("%PDF-");
  const afterText = pdfText(afterBytes).replace(/\s+/g, " ");
  expect(afterText).toContain("/s/ Kim Min-jun");
  expect(afterText).toContain("/s/ Sadiqul Sakif");
  expect(afterText).toContain("countersigned: Sadiqul Sakif signed for the company (typed)");
  // the PDF writer keeps to Latin-1: the event text's em dash prints as "?" (T13)
  expect(afterText).toContain("completed: All parties signed ? contract executed");
  expect(afterText).toContain("Audit trail");
  expect(afterText, "no unsigned line is left").not.toContain("(not yet signed)");
  expect(afterText).toContain("Executed ");
  // the inbox, and the client's page
  const inbox = inboxRows(await notificationsOf(owner), sent.id, "contract_completed");
  expect(inbox).toHaveLength(1);
  expect(inbox[0]!.title).toBe("Contract CON-0001 is fully signed 🎉");
  const guest = await anonymous(browser);
  await gotoReady(guest.page, `/c/${kimToken}`, titleOf("Countersign contract"));
  await expect(guest.page.getByText("Fully executed", { exact: true })).toBeVisible();
  await guest.ctx.close();
  await ctx.close();
});

test("TC-158-10 Decline with reason; cannot sign afterwards", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'Creator inbox' = Sajol, who created the contract; 'admin sees Declined and can Delete' = the admin opens the page, sees the Declined pill and the Delete button, and deletes it (the call and the list are then read back). POST /decline answers 201 (NestJS default).");
  const set = await contractSet(baseline, "CRM Contract Decline Co");
  const admin = set.admin;
  const sent = await sendTo(admin, set, { title: "Decline contract" });
  const token = tokenOfSigner(sent, "Kim");

  const { page, ctx } = await anonymous(browser);
  await gotoReady(page, `/c/${token}`, titleOf("Decline contract"));
  await expect(button(page, "Sign agreement")).toBeVisible();
  await button(page, "Decline").click();
  await page.getByPlaceholder("Reason (optional)").fill("Fee too high");
  const [res] = await Promise.all([page.waitForResponse(apiCall(`public/contracts/${token}/decline`, "POST")), button(page, "Confirm decline").click()]);
  expect(res.status()).toBe(201);
  await expect(page.getByText(/You declined this contract on/)).toBeVisible();
  await expect(button(page, "Sign agreement"), "the sign box is gone").toHaveCount(0);

  const c = await contractOf(admin, sent.id);
  expect(c).toMatchObject({ status: "declined", declineReason: "Fee too high" });
  expect(c.declinedAt).toBeTruthy();
  const ev = c.events.filter((e) => e.kind === "declined");
  expect(ev).toHaveLength(1);
  expect(ev[0]!.detail).toBe("Kim declined: Fee too high");
  expect(ev[0]!.ip).toMatch(LOOPBACK);
  const inbox = inboxRows(await notificationsOf(admin), sent.id, "contract_declined");
  expect(inbox).toHaveLength(1);
  expect([inbox[0]!.title, inbox[0]!.body]).toEqual(["Kim declined contract CON-0001", "Fee too high"]);
  // 2: sign afterwards
  const again = await publicRaw("post", signPath(token), { data: typedSignature("Kim Min-jun") });
  expect([again.status, messageOf(again)]).toEqual([400, "This contract can no longer be signed"]);
  expect(clientSigners(await contractOf(admin, sent.id))[0]!.signedAt, "still unsigned").toBeNull();

  // 3: the admin's view
  const team = await signIn(browser, set.sajol!.acct);
  await team.page.goto(`/crm/contracts/${sent.id}`);
  await expect(statusPill(team.page, "CON-0001", "Declined")).toBeVisible();
  await expect(team.page.getByText("declined", { exact: false }).first()).toBeVisible();
  const del = button(team.page, "Delete");
  await expect(del).toBeVisible();
  await expect(del).toBeEnabled();
  const [dres] = await Promise.all([team.page.waitForResponse(apiCall(`crm/contracts/${sent.id}`, "DELETE")), del.click()]);
  expect(dres.status()).toBe(200);
  await expect(team.page).toHaveURL(/\/crm\/contracts$/);
  expect((await json<{ id: string }[]>(await admin.get("crm/contracts"), "contracts")).map((x) => x.id)).not.toContain(sent.id);
  await team.ctx.close();
  await ctx.close();
});

test("TC-158-11 Deadline expiry on open and on sign", async ({ browser, baseline, caseDrift }) => {
  test.slow(); // two public contract loads in a row, each may spend gotoReady's 15 s retry
  caseDrift("'validUntil = yesterday (set via PATCH before send or DB)' is set through the API on create, which accepts a past date, so neither the server clock nor the database is touched. The case's second message variant ('The signing deadline has passed…' while the status is still sent) is probed with a second contract nobody opened (T13). 'Back to draft' is clicked because the case names it ('resets expiredAt'). The control for 'sign UI hidden' is the same page of a contract that has not expired.");
  const set = await contractSet(baseline, "CRM Contract Expiry Co", { lee: true });
  const admin = set.admin;
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  const expiring = await sendTo(admin, set, { title: "Expiring contract", validUntil: yesterday });
  const unopened = await sendTo(admin, set, { title: "Unopened expired contract", validUntil: yesterday });
  const valid = await sendTo(admin, set, { title: "Valid contract" });
  expect(expiring.status).toBe("sent");
  const token = tokenOfSigner(expiring, "Kim");
  const validToken = tokenOfSigner(valid, "Kim");

  // control: a live contract shows the sign box
  const live = await anonymous(browser);
  await gotoReady(live.page, `/c/${validToken}`, titleOf("Valid contract"));
  await expect(button(live.page, "Sign agreement")).toBeVisible();
  await live.ctx.close();

  // 1: open the expired one
  const { page, ctx } = await anonymous(browser);
  await gotoReady(page, `/c/${token}`, titleOf("Expiring contract"));
  await expect(page.getByText("Expired", { exact: true })).toBeVisible();
  await expect(button(page, "Sign agreement")).toHaveCount(0);
  await expect(page.getByText("The signing deadline has passed.", { exact: false })).toBeVisible();
  const c = await contractOf(admin, expiring.id);
  expect(c.status).toBe("expired");
  expect(c.expiredAt).toBeTruthy();
  const ev = c.events.filter((e) => e.kind === "expired");
  expect(ev).toHaveLength(1);
  expect(ev[0]!.detail).toBe("Signing deadline passed");
  // 2: sign with valid data
  const res = await publicRaw("post", signPath(token), { data: typedSignature("Kim Min-jun") });
  expect([res.status, messageOf(res)]).toEqual([400, "This contract has expired — ask for a fresh one"]);
  expect(clientSigners(await contractOf(admin, expiring.id))[0]!.signedAt).toBeNull();
  // T13: a past deadline on a contract nobody opened (status still sent)
  expect((await contractOf(admin, unopened.id)).status).toBe("sent");
  const early = await publicRaw("post", signPath(tokenOfSigner(unopened, "Kim")), { data: typedSignature("Kim Min-jun") });
  expect([early.status, messageOf(early)]).toEqual([400, "The signing deadline has passed — ask the sender for a fresh contract"]);
  test.info().annotations.push({ type: "note", description: "T13: a contract with a past deadline that nobody had opened (status still 'sent') refuses the signature with 'The signing deadline has passed — ask the sender for a fresh contract'" });

  // 3: the admin
  const team = await signIn(browser, set.sajol!.acct);
  await team.page.goto(`/crm/contracts/${expiring.id}`);
  await expect(statusPill(team.page, "CON-0001", "Expired")).toBeVisible();
  await expect(button(team.page, "Delete")).toBeVisible();
  const back = button(team.page, "Back to draft");
  await expect(back).toBeVisible();
  const [rres] = await Promise.all([team.page.waitForResponse(apiCall(`crm/contracts/${expiring.id}/reopen`, "POST")), back.click()]);
  expect(rres.status()).toBe(201);
  const after = await contractOf(admin, expiring.id);
  expect(after.status).toBe("draft");
  expect(after.expiredAt, "expiredAt is reset").toBeNull();
  await expect(statusPill(team.page, "CON-0001", "Draft")).toBeVisible();
  await team.ctx.close();
  await ctx.close();
});

test("TC-158-12 Back to draft clears links; refused after a signature", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'viewCount 0' is meaningful only after a view, so the old link is opened once through the API before the reset (viewCount 1 → 0). 'rendered null' etc. are read from GET /crm/contracts/:id. The 404 page is the web page /c/<token>; the API's own text is 'This link is not valid'. POST /reopen answers 201 (NestJS default).");
  const set = await contractSet(baseline, "CRM Contract Reopen Co", { lee: true });
  const admin = set.admin;
  const a = await sendTo(admin, set, { title: "Contract A" });
  const b = await sendTo(admin, set, { title: "Contract B" });
  const tokenA = tokenOfSigner(a, "Kim");
  const view = await publicRaw("get", `public/contracts/${tokenA}`);
  expect(view.status).toBe(200);
  const viewed = await contractOf(admin, a.id);
  expect(clientSigners(viewed)[0]).toMatchObject({ viewCount: 1 });
  expect(viewed.rendered).not.toBeNull();
  // B has one signature
  const bSign = await publicRaw("post", signPath(tokenOfSigner(b, "Lee")), { data: typedSignature("Lee Ji-woo") });
  expect(bSign.status).toBe(201);

  // A: Back to draft
  const team = await signIn(browser, set.sajol!.acct);
  await team.page.goto(`/crm/contracts/${a.id}`);
  const [res] = await Promise.all([team.page.waitForResponse(apiCall(`crm/contracts/${a.id}/reopen`, "POST")), button(team.page, "Back to draft").click()]);
  expect(res.status()).toBe(201);
  await expect(statusPill(team.page, "CON-0001", "Draft")).toBeVisible();
  const reset = await contractOf(admin, a.id);
  expect(reset).toMatchObject({ status: "draft", rendered: null, sentAt: null, viewedAt: null });
  for (const s of clientSigners(reset)) expect(s).toMatchObject({ token: null, viewCount: 0, sentAt: null, viewedAt: null });
  const reopened = reset.events.filter((e) => e.kind === "reopened");
  expect(reopened).toHaveLength(1);
  expect(reopened[0]!.detail).toBe("Pulled back to draft");
  // the old link
  const old = await anonymous(browser);
  // the page sometimes stays on "Loading…" under load; only the page load is retried (annotated), the verdicts below run after it
  await gotoReady(old.page, `/c/${tokenA}`, (p) => p.getByRole("heading", { name: "This link isn't valid", exact: true }));
  await expect(old.page.getByText("It may have been withdrawn or replaced. Ask the sender for a fresh link.", { exact: true })).toBeVisible();
  const api = await publicRaw("get", `public/contracts/${tokenA}`);
  expect([api.status, messageOf(api)]).toEqual([404, "This link is not valid"]);
  await old.ctx.close();

  // B: refused after a signature
  const r = await admin.post(`crm/contracts/${b.id}/reopen`);
  expect([r.status(), await r.json().then((x: any) => x.message)]).toEqual([400, "Someone has already signed — create a new contract instead"]);
  const bAfter = await contractOf(admin, b.id);
  expect(bAfter.status).not.toBe("draft");
  expect(bAfter.rendered).not.toBeNull();
  expect(clientSigners(bAfter).every((s) => s.token), "B's links still work").toBe(true);
  await team.ctx.close();
});

test("TC-158-14 Member can draft but not send, countersign, reopen, delete", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'Open the contract page as Rafi': the draft and a sent contract are both opened, because the buttons differ by status; the control is the same two pages as Sajol (admin), who sees every button the member does not. 'Sent contract' for the countersign/reopen refusals is sent by the admin first; every refusal is read back unchanged as the admin. 'PATCH …/company-signer' and 'DELETE' hit the member's own draft, and the admin's identical calls are the positive controls.");
  const set = await contractSet(baseline, "CRM Contract Member Co", { rafi: true });
  const admin = set.admin;
  const rafi = set.rafi!.api;
  const tpl = (await json<{ id: string; kind: string }[]>(await rafi.get("crm/contract-templates"), "templates as Rafi")).find((t) => t.kind === "service_agreement")!;

  // 1: draft
  const made = await rafi.post("crm/contracts", { data: { templateId: tpl.id } });
  expect(made.status()).toBe(201);
  const draft = (await made.json()) as ContractRow;
  const patched = await rafi.patch(`crm/contracts/${draft.id}`, { data: { title: "Member draft", sections: [{ key: "a", title: "Parties", body: "Text for {{client}}" }], signers: [{ name: "Kim", email: "kim@dotbox.kr" }] } });
  expect(patched.status()).toBe(200);
  const member = await contractOf(admin, draft.id);
  expect(member.title).toBe("Member draft");
  expect(clientSigners(member)).toHaveLength(1);
  // 2: the admin-only actions, as Rafi
  const send = await rafi.post(`crm/contracts/${draft.id}/send`);
  expect([send.status(), (await send.json()).message]).toEqual([403, MESSAGE_403_ADMIN]);
  expect((await contractOf(admin, draft.id)).status).toBe("draft");
  const spare = await mkContract(rafi, { title: "Spare draft", signers: [{ name: "Kim", email: "kim@dotbox.kr" }] });
  const cs = await rafi.patch(`crm/contracts/${spare.id}/company-signer`, { data: { userId: set.sajol!.acct.id } });
  expect([cs.status(), (await cs.json()).message]).toEqual([403, MESSAGE_403_ADMIN]);
  expect(spare.signers.find((s) => s.role === "company")!.userId, "still Rafi").toBe(set.rafi!.acct.id);
  expect((await contractOf(admin, spare.id)).signers.find((s) => s.role === "company")!.userId).toBe(set.rafi!.acct.id);
  const del = await rafi.delete(`crm/contracts/${spare.id}`);
  expect([del.status(), (await del.json()).message]).toEqual([403, MESSAGE_403_ADMIN]);
  expect((await json<{ id: string }[]>(await admin.get("crm/contracts"), "contracts")).map((x) => x.id)).toContain(spare.id);
  // on a sent contract: countersign and reopen
  const sent = await contractAct(admin, draft.id, "send");
  const cnt = await rafi.post(`crm/contracts/${sent.id}/countersign`, { data: typedSignature("Rafi") });
  expect([cnt.status(), (await cnt.json()).message]).toEqual([403, MESSAGE_403_ADMIN]);
  const reo = await rafi.post(`crm/contracts/${sent.id}/reopen`);
  expect([reo.status(), (await reo.json()).message]).toEqual([403, MESSAGE_403_ADMIN]);
  const after = await contractOf(admin, sent.id);
  expect(after.status).toBe("sent");
  expect(after.signers.find((s) => s.role === "company")!.signedAt).toBeNull();
  expect(after.events.filter((e) => e.kind === "reopened")).toHaveLength(0);
  // controls: the admin's identical calls work
  expect((await admin.patch(`crm/contracts/${spare.id}/company-signer`, { data: { userId: set.sajol!.acct.id } })).status()).toBe(200);
  expect((await admin.delete(`crm/contracts/${spare.id}`)).status()).toBe(200);
  expect((await admin.post(`crm/contracts/${sent.id}/countersign`, { data: typedSignature("Sajol") })).status(), "control: an admin can countersign").toBe(201);

  // 3: the contract pages
  const second = await mkContract(admin, { title: "Second draft", signers: [{ name: "Kim", email: "kim@dotbox.kr" }] });
  const sent2 = await contractAct(admin, (await mkContract(admin, { title: "Second sent", signers: [{ name: "Kim", email: "kim@dotbox.kr" }] })).id, "send");
  const draftButtons = ["Send for signature", "Save as template", "Delete"];
  const sentButtons = ["Countersign", "Back to draft"];
  const rafiSession = await signIn(browser, set.rafi!.acct);
  await rafiSession.page.goto(`/crm/contracts/${second.id}`);
  await expect(statusPill(rafiSession.page, "CON-0003", "Draft")).toBeVisible();
  await expect(rafiSession.page.getByRole("button", { name: /^(Saved|Save changes)$/ }), "Save is there").toBeVisible();
  for (const n of draftButtons) await expect(button(rafiSession.page, n), `Rafi: ${n}`).toHaveCount(0);
  await rafiSession.page.goto(`/crm/contracts/${sent2.id}`);
  await expect(statusPill(rafiSession.page, "CON-0004", "Sent")).toBeVisible();
  for (const n of [...sentButtons, "Save as template", "Delete"]) await expect(button(rafiSession.page, n), `Rafi on a sent contract: ${n}`).toHaveCount(0);
  await rafiSession.ctx.close();
  // the controls: Sajol sees them
  const adminSession = await signIn(browser, set.sajol!.acct);
  await adminSession.page.goto(`/crm/contracts/${second.id}`);
  await expect(statusPill(adminSession.page, "CON-0003", "Draft")).toBeVisible();
  for (const n of draftButtons) await expect(button(adminSession.page, n), `Sajol: ${n}`).toBeVisible();
  await adminSession.page.goto(`/crm/contracts/${sent2.id}`);
  await expect(statusPill(adminSession.page, "CON-0004", "Sent")).toBeVisible();
  for (const n of sentButtons) await expect(button(adminSession.page, n), `Sajol on a sent contract: ${n}`).toBeVisible();
  await adminSession.ctx.close();
});

test("TC-158-15 Cross-tenant contract and signer contact blocked", async ({ baseline, caseDrift }) => {
  caseDrift("'Mina admin of org B' → an admin named Mina added to a second throwaway workspace (the baseline Mina belongs to Org A). Each organisation has its own contract, contact and company, so both sides' data exist; the controls are the same calls with the caller's own records, and Org A's contract is read back unchanged.");
  const a = await contractSet(baseline, "CRM Contract Tenant A Co");
  const b = await crm(baseline.orgA.id, "CRM Contract Tenant B Co", { sajol: false });
  const mina = await b.ws.add("admin", "Mina");
  const bCo = await dotboxCrm(mina.api, { companyName: "Dotbox B" });
  const aContract = await mkContract(a.admin, { companyId: a.company.id, contactId: a.kim.id, title: "Org A contract" });
  const bDraft = await mkContract(mina.api, { companyId: bCo.company.id, contactId: bCo.kim.id, title: "Org B contract" });
  const bBefore = await contractOf(mina.api, bDraft.id);
  const bCount = (await json<unknown[]>(await mina.api.get("crm/contracts"), "B contracts")).length;

  // 1: Org A's contract from Org B
  for (const [label, res] of [
    ["GET", await mina.api.get(`crm/contracts/${aContract.id}`)],
    ["GET pdf", await mina.api.get(`crm/contracts/${aContract.id}/pdf`)],
    ["POST send", await mina.api.post(`crm/contracts/${aContract.id}/send`)],
  ] as const) {
    expect(res.status(), label).toBe(404);
    expect(((await res.json()) as { message: string }).message, label).toBe("Contract not found");
  }
  const aAfter = await contractOf(a.admin, aContract.id);
  expect([aAfter.status, aAfter.sentAt, clientSigners(aAfter)[0]!.token]).toEqual(["draft", null, null]);
  expect((await a.admin.get(`crm/contracts/${aContract.id}/pdf`)).status(), "control: Org A reads its own PDF").toBe(200);
  // 2: a foreign contact as signer
  const r2 = await mina.api.patch(`crm/contracts/${bDraft.id}`, { data: { signers: [{ contactId: a.kim.id }] } });
  expect([r2.status(), ((await r2.json()) as { message: string }).message]).toEqual([400, "Unknown contact"]);
  const bAfter = await contractOf(mina.api, bDraft.id);
  expect(clientSigners(bAfter).map((s) => s.id), "B's signers did not change").toEqual(clientSigners(bBefore).map((s) => s.id));
  const okPatch = await mina.api.patch(`crm/contracts/${bDraft.id}`, { data: { signers: [{ contactId: bCo.kim.id }] } });
  expect(okPatch.status(), "control: B's own contact").toBe(200);
  // 3: a foreign company
  const r3 = await mina.api.post("crm/contracts", { data: { companyId: a.company.id } });
  expect([r3.status(), ((await r3.json()) as { message: string }).message]).toEqual([400, "Company not found in this organization"]);
  expect((await json<unknown[]>(await mina.api.get("crm/contracts"), "B contracts")).length, "nothing was created").toBe(bCount);
  expect((await mina.api.post("crm/contracts", { data: { companyId: bCo.company.id } })).status(), "control: B's own company").toBe(201);
});

test("TC-158-16 Public token handling and content safety", async ({ browser, baseline, caseDrift }) => {
  caseDrift("The case's '<script>alert(1)</script>' cannot execute when set as HTML text, so a stronger payload (an <img onerror> and an <svg onload> that set window.__xss and call alert) is added to a second section; a dialog listener and the window flag fail the test, and a control page proves the detector fires when the same markup is inserted as HTML. 'Other signers' emails/IPs': Lee signs through the API from 203.0.113.9 so there is an IP and an e-mail to leak; the check covers the JSON of Kim's link. The public PDF is checked for rendering and noted (T13) for what it prints about signers.");
  const set = await contractSet(baseline, "CRM Contract Safety Co", { lee: true });
  const admin = set.admin;
  const IMG = `<img src=x onerror="window.__xss=1;alert('xss-img')">`;
  const SVG = `<svg onload="window.__xss=2;alert('xss-svg')"></svg>`;
  const draft = await mkContract(admin, { title: "Safety contract", companyId: set.company.id, contactId: set.kim.id, signers: [{ contactId: set.kim.id }, { contactId: set.lee!.id }] });
  await json(await admin.patch(`crm/contracts/${draft.id}`, { data: { sections: [{ key: "a", title: "Notes", body: "Hello {{client}}: <script>alert(1)</script>" }, { key: "b", title: "More", body: `${IMG} ${SVG}` }] } }), "sections with payloads");
  const sent = await contractAct(admin, draft.id, "send");
  const kimToken = tokenOfSigner(sent, "Kim");
  const leeToken = tokenOfSigner(sent, "Lee");
  const lee = await publicRaw("post", signPath(leeToken), { data: typedSignature("Lee Ji-woo"), headers: { "x-forwarded-for": "203.0.113.9" } });
  expect(lee.status).toBe(201);

  // 1: invalid tokens, with the valid one as the control
  const short = await publicRaw("get", "public/contracts/abc");
  expect([short.status, messageOf(short)]).toEqual([404, "This link is not valid"]);
  const random = await publicRaw("get", `public/contracts/${"0123456789abcdef".repeat(3)}`);
  expect([random.status, messageOf(random)]).toEqual([404, "This link is not valid"]);
  const shortPdf = await publicRaw("get", "public/contracts/abc/pdf");
  expect(shortPdf.status).toBe(404);
  const good = await publicRaw("get", `public/contracts/${kimToken}`);
  expect(good.status, "control: the real token").toBe(200);

  // 2: the page
  const detector = await anonymous(browser);
  const fired: string[] = [];
  detector.page.on("dialog", (d) => {
    fired.push(d.message());
    void d.dismiss();
  });
  await detector.page.setContent("<div id=x></div>");
  await detector.page.evaluate((html) => ((document.getElementById("x") as HTMLElement).innerHTML = html), IMG);
  await expect.poll(() => fired.length, "control: the detector sees the payload run when it is inserted as HTML").toBeGreaterThan(0);
  await detector.ctx.close();

  const { page, ctx } = await anonymous(browser);
  const dialogs: string[] = [];
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  await gotoReady(page, `/c/${kimToken}`, titleOf("Safety contract"));
  await expect(page.getByText("Hello Dotbox: <script>alert(1)</script>", { exact: true })).toBeVisible();
  await expect(page.getByText(`${IMG} ${SVG}`, { exact: true })).toBeVisible();
  await expect(page.getByText("{{client}}")).toHaveCount(0);
  await expect(page.locator("img[src='x']")).toHaveCount(0);
  await expect(page.locator("svg[onload]")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss), "no payload ran").toBeUndefined();
  await page.waitForTimeout(500);
  expect(dialogs, "no alert").toEqual([]);
  await ctx.close();

  // 3: the PDF and the JSON
  const pdf = await publicRaw("get", `public/contracts/${kimToken}/pdf`);
  expect(pdf.status).toBe(200);
  expect(pdf.contentType).toContain("application/pdf");
  const text = pdfText(pdf.bytes).replace(/\s+/g, " ");
  expect(text).toContain("<script>alert(1)</script>");
  expect(text).toContain("Hello Dotbox:");
  const json_ = good.text;
  expect(json_, "control: the viewer's own signer row").toContain("kim@dotbox.kr");
  expect(json_, "control: signer names are shown").toContain("Lee");
  expect(json_).not.toContain("lee@dotbox.kr");
  expect(json_).not.toContain(set.sajol!.acct.email);
  expect(json_).not.toContain("203.0.113.9");
  expect(good.body.contract.parties.filter((p: { me: boolean }) => p.me)).toHaveLength(1);
  expect(Object.keys(good.body.contract.parties[0]).sort()).toEqual(["me", "name", "role", "signatureImage", "signatureType", "signedAt", "title"]);
  test.info().annotations.push({ type: "note", description: `T13: the public PDF of this contract prints each signer's IP for signers who have signed (${text.includes("IP 203.0.113.9") ? "IP 203.0.113.9 of Lee is in Kim's PDF" : "no signer IP found"}); the public JSON does not` });
});
