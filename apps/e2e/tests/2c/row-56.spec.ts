import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ADMIN, apiCall, auditOf, crm, dotbox, json, mkProposal, openDeal, proposalOf, refusal, signIn, utcDay, workspace, type Prop, type Section } from "./helpers.js";

const TEMPLATE_TITLES = ["Scope of work", "Milestones", "Timeline", "Exclusions", "Assumptions", "Terms"];
type Template = { id: string; name: string; isDefault: boolean; sections: Section[] };
const templatesOf = async (api: import("@playwright/test").APIRequestContext) => json<Template[]>(await api.get("crm/proposal-templates"), "templates");

test("TC-56-01 Create a proposal from a deal with the default template", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("'Dotbox website' → 'Dotbox website <uid>' (so the title and meta carry the suffix); the throwaway workspace has no proposals, so the number is PRO-0001. 'Valid until = today + 30' is compared as the UTC date of now + 30 days, which is how the server stores and the page slices it. Deal activity 'proposal_created' is read from the audit log (GET /audit?entityType=deal).");
  const tag = uid();
  const { ws, sajol } = await crm(baseline.orgA.id, "CRM Proposal Create Co", { sajol: true });
  const { deal } = await dotbox(ws.ownerApi, tag, { stage: "Proposal" });
  expect(await json<unknown[]>(await ws.ownerApi.get("crm/proposals"), "proposals"), "no proposals in the org yet").toHaveLength(0);
  const title = `Dotbox website ${tag}`;

  const { page, ctx } = await signIn(browser, sajol!.acct);
  const drawer = await openDeal(page, deal.id, title);
  await drawer.getByRole("button", { name: "+ New proposal from template" }).click();
  const dialog = page.locator("form").filter({ has: page.getByRole("heading", { name: "New proposal" }) });
  await expect(dialog.getByLabel("Template")).toHaveValue(""); // Default template
  await expect(dialog.getByLabel("Title (optional)")).toHaveValue("");
  const [res] = await Promise.all([page.waitForResponse(apiCall("crm/proposals", "POST")), dialog.getByRole("button", { name: "Create" }).click()]);
  expect(res.status()).toBe(201);
  const made = (await res.json()) as Prop;
  await expect(page).toHaveURL(new RegExp(`/crm/proposals/${made.id}$`));

  await expect(page.getByText("PRO-0001", { exact: true })).toBeVisible();
  await expect(page.getByText("Draft", { exact: true })).toBeVisible();
  await expect(page.getByText(/^v\d+$/)).toHaveCount(0); // no version shown
  await expect(page.locator('input[value$=" Dotbox ' + tag + '"]')).toHaveValue(`${title} — Dotbox ${tag}`);
  const meta = page.getByText("🏢").locator("xpath=..");
  await expect(meta).toContainText(`🏢 Dotbox ${tag}`);
  await expect(meta).toContainText("👤 Mr. Kim");
  await expect(meta).toContainText(`💼 ${title}`);
  await expect(meta).toContainText("by Sajol");
  await expect(page.getByLabel("Total")).toHaveValue("5000");
  await expect(page.getByLabel("Currency")).toHaveValue("USD");
  await expect(page.getByLabel("Valid until")).toHaveValue(utcDay(new Date(Date.now() + 30 * 86_400_000)));
  await expect(page.getByPlaceholder("Section title")).toHaveCount(6);
  expect(await page.getByPlaceholder("Section title").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).toEqual(TEMPLATE_TITLES);

  const stored = await proposalOf(ws.ownerApi, made.id);
  expect(stored).toMatchObject({ number: "PRO-0001", status: "draft", currentVersion: 0, total: 5000, currency: "USD", title: `${title} — Dotbox ${tag}` });
  expect(stored.sections.map((s) => s.title)).toEqual(TEMPLATE_TITLES);
  const feed = (await auditOf(ws.ownerApi, "deal", deal.id)).filter((e) => e.action === "proposal_created");
  expect(feed).toHaveLength(1);
  expect(feed[0]!.changes).toEqual([{ field: "proposal", from: null, to: "PRO-0001" }]);

  // the drawer lists PRO-0001 [Draft]
  const again = await openDeal(page, deal.id, title);
  const link = again.getByRole("link", { name: /PRO-0001/ });
  await expect(link).toBeVisible();
  await expect(link).toContainText("Draft");
  await ctx.close();
});

test("TC-56-03 Edit sections: add, reorder, remove, save, preview", async ({ browser, baseline, uid, caseDrift, finding }) => {
  finding("After a successful PATCH (200) the \"Save sections\" button does not disappear when a section was added in the session: it stays until a reload, although the save persisted. ProposalPage derives `dirty` from JSON.stringify(sections) !== JSON.stringify(p.sections); the added section is {key, title, body} locally but comes back from the jsonb column as {key, body, title} (jsonb orders keys by length), so the strings never match again. Reload shows no button.");
  caseDrift("the draft PRO-0001 is made through the API in a throwaway workspace; 'Support' is added at the end, so moving it up twice puts it fifth, above Assumptions' former place, and removing Assumptions leaves Scope, Milestones, Timeline, Exclusions, Support, Terms.");
  const tag = uid();
  const { ws, rafi } = await crm(baseline.orgA.id, "CRM Proposal Edit Co", { rafi: true });
  const { deal } = await dotbox(ws.ownerApi, tag);
  const p = await mkProposal(ws.ownerApi, deal.id);
  expect(p.number).toBe("PRO-0001");

  const { page, ctx } = await signIn(browser, rafi!.acct);
  await page.goto(`/crm/proposals/${p.id}`);
  const titles = () => page.getByPlaceholder("Section title").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  const save = page.getByRole("button", { name: "Save sections" });
  await expect(page.getByPlaceholder("Section title")).toHaveCount(6);
  await expect(save, "not dirty yet").toHaveCount(0);

  // 1-4
  await page.getByPlaceholder("Write this section…").first().fill("Build 5 pages");
  await expect(save).toBeVisible();
  await page.getByRole("button", { name: "+ Add section" }).click();
  await expect(page.getByPlaceholder("Section title")).toHaveCount(7);
  await page.getByPlaceholder("Section title").nth(6).fill("Support");
  await page.getByTitle("Move up", { exact: true }).nth(6).click();
  await page.getByTitle("Move up", { exact: true }).nth(5).click();
  expect(await titles()).toEqual(["Scope of work", "Milestones", "Timeline", "Exclusions", "Support", "Assumptions", "Terms"]);
  await page.getByTitle("Remove section", { exact: true }).nth(5).click();
  expect(await titles()).toEqual(["Scope of work", "Milestones", "Timeline", "Exclusions", "Support", "Terms"]);
  await expect(save).toBeVisible();
  // 5: preview shows the edited content read-only, Edit returns
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByPlaceholder("Section title")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Support", exact: true })).toBeVisible();
  await expect(page.getByText("Build 5 pages", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Assumptions" })).toHaveCount(0);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByPlaceholder("Section title")).toHaveCount(6);
  await expect(page.getByPlaceholder("Write this section…").first()).toHaveValue("Build 5 pages");
  // 6: save
  const [res] = await Promise.all([page.waitForResponse(apiCall(`crm/proposals/${p.id}`, "PATCH")), save.click()]);
  expect(res.status()).toBe(200);
  expect(res.request().postDataJSON().sections).toHaveLength(6);
  await expect.soft(save, "the Save sections button disappears once saved").toHaveCount(0);
  // 7: reload
  await page.reload();
  await expect(page.getByPlaceholder("Section title")).toHaveCount(6);
  await expect(save, "control: after a reload nothing is dirty").toHaveCount(0);
  await expect(page.getByPlaceholder("Section title")).toHaveCount(6);
  expect(await titles()).toEqual(["Scope of work", "Milestones", "Timeline", "Exclusions", "Support", "Terms"]);
  await expect(page.getByPlaceholder("Write this section…").first()).toHaveValue("Build 5 pages");
  const stored = await proposalOf(ws.ownerApi, p.id);
  expect(stored.sections.map((s) => s.title)).toEqual(["Scope of work", "Milestones", "Timeline", "Exclusions", "Support", "Terms"]);
  expect(stored.sections[0]!.body).toBe("Build 5 pages");
  expect(stored.sections.map((s) => s.key)).toEqual(["scope", "milestones", "timeline", "exclusions", expect.stringMatching(/^s\d+$/), "terms"]);
  await ctx.close();
});

test("TC-56-08 RBAC: member vs admin on proposals and templates", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sakif', admin 'Sajol', member 'Rafi'). Standing drift: POSTs answer 201 where the case says 2xx. Step 4's note ('the button is visible to members (UI/permission mismatch; flag)') is recorded as a T13 note. Rafi's template PATCH/DELETE target the default template; Sajol's repeat uses a template she creates herself.");
  const tag = uid();
  const { sajol, rafi } = await crm(baseline.orgA.id, "CRM Proposal RBAC Co", { sajol: true, rafi: true });
  const { deal, kim } = await dotbox(sajol!.api, tag);
  const p = await mkProposal(sajol!.api, deal.id);
  const [defaultTemplate] = await templatesOf(sajol!.api);
  expect(defaultTemplate!.isDefault).toBe(true);

  // 1: Rafi may create, edit and send
  const made = await rafi!.api.post("crm/proposals", { data: { dealId: deal.id } });
  expect(made.status()).toBe(201);
  expect((await rafi!.api.patch(`crm/proposals/${p.id}`, { data: { total: 1234 } })).status()).toBe(200);
  const sent = await rafi!.api.post(`crm/proposals/${p.id}/send`, { data: { recipients: [{ contactId: kim.id }] } });
  expect(sent.status()).toBeLessThan(300);
  const afterSend = await proposalOf(sajol!.api, p.id);
  expect(afterSend).toMatchObject({ total: 1234, status: "sent", currentVersion: 1 });
  // 2, 3, 5: the admin-only calls are refused for Rafi
  const refused = [
    await rafi!.api.post("crm/proposal-templates", { data: { name: "x" } }),
    await rafi!.api.patch(`crm/proposal-templates/${defaultTemplate!.id}`, { data: { name: "hacked" } }),
    await rafi!.api.delete(`crm/proposal-templates/${defaultTemplate!.id}`),
    await rafi!.api.post(`crm/proposals/${p.id}/save-template`, { data: { name: "x" } }),
    await rafi!.api.delete(`crm/proposals/${p.id}`),
  ];
  for (const r of refused) {
    expect(r.status(), r.url()).toBe(403);
    expect(await refusal(r)).toBe(MESSAGE_403_ADMIN);
  }
  expect((await templatesOf(sajol!.api)).map((t) => [t.id, t.name])).toEqual([[defaultTemplate!.id, defaultTemplate!.name]]); // nothing created, renamed or removed
  expect((await json<{ id: string }[]>(await sajol!.api.get("crm/proposals"), "proposals")).map((x) => x.id), "the refused delete archived nothing").toContain(p.id);

  // 4: the UI offers "Save as template" to a member, and shows the 403 in red
  const r = await signIn(browser, rafi!.acct);
  await r.page.goto(`/crm/proposals/${p.id}`);
  await r.page.getByRole("button", { name: "Save as template" }).click();
  const dialog = r.page.locator("div").filter({ has: r.page.getByRole("heading", { name: "Save as template" }) }).last();
  await dialog.getByRole("button", { name: "Save template" }).click();
  const msg = r.page.locator("p").filter({ hasText: MESSAGE_403_ADMIN });
  await expect(msg).toBeVisible();
  await expect(msg).toHaveCSS("color", "rgb(220, 38, 38)"); // red
  test.info().annotations.push({ type: "note", description: `T13: the Save as template button is rendered for a member although the endpoint is admin-only (UI/permission mismatch the case asks to flag). The dialog's red text is the raw response body: ${await msg.textContent()}` });
  await r.ctx.close();
  expect((await templatesOf(sajol!.api)).map((t) => t.id)).toEqual([defaultTemplate!.id]);

  // 6: Sajol repeats 2, 3 and 5
  const t = await sajol!.api.post("crm/proposal-templates", { data: { name: `Admin template ${tag}` } });
  expect(t.status()).toBe(201);
  const tid = ((await t.json()) as { id: string }).id;
  const renamed = await sajol!.api.patch(`crm/proposal-templates/${tid}`, { data: { name: `Renamed ${tag}` } });
  expect(renamed.status()).toBe(200);
  expect(((await renamed.json()) as Template).name).toBe(`Renamed ${tag}`);
  const saved = await sajol!.api.post(`crm/proposals/${p.id}/save-template`, { data: { name: `From proposal ${tag}` } });
  expect(saved.status()).toBeLessThan(300);
  expect((await templatesOf(sajol!.api)).map((x) => x.name)).toEqual(expect.arrayContaining([`Renamed ${tag}`, `From proposal ${tag}`]));
  expect((await sajol!.api.delete(`crm/proposal-templates/${tid}`)).status()).toBe(200);
  const archived = await sajol!.api.delete(`crm/proposals/${p.id}`);
  expect(archived.status()).toBe(200);
  expect((await json<{ id: string }[]>(await sajol!.api.get("crm/proposals"), "proposals")).map((x) => x.id)).not.toContain(p.id);
});

test("TC-56-10 Tenant isolation on create, template choice and links", async ({ baseline, uid, caseDrift, finding }) => {
  finding("PATCH /crm/proposals/<A's proposal> {companyId: <org B's company>} answers 200 and the proposal now carries B's company: GET /crm/proposals/<id> returns company {id, name: 'Acme ...'} from the other organisation. ProposalsService.update() writes companyId/contactId without the organisation check that deals and contacts do, and get() joins the company without an organisation filter. The case itself notes this and expects 400 'Company not found in this organization'.");
  caseDrift("two throwaway workspaces stand in for Org A and Org B; Sakif owns A and every call uses x-org-id = A. Org B's template TB is given a distinctive section so that 'A's default template is used (TB ignored, not leaked)' can be checked by content.");
  const tag = uid();
  const A = await workspace(baseline.orgA.id, "CRM Proposal Tenant A", "Sakif");
  const B = await workspace(baseline.orgA.id, "CRM Proposal Tenant B", "Bob");
  const { deal: da } = await dotbox(A.ownerApi, tag);
  const { deal: db, company: cb } = await dotbox(B.ownerApi, `b${tag}`);
  const [ta] = await templatesOf(A.ownerApi);
  const tbRes = await B.ownerApi.post("crm/proposal-templates", { data: { name: `B template ${tag}`, sections: [{ key: "b", title: `B secret ${tag}`, body: "only in B" }] } });
  expect(tbRes.status()).toBe(201);
  const tb = (await tbRes.json()) as Template;
  const pb = await mkProposal(B.ownerApi, db.id);
  const pa = await mkProposal(A.ownerApi, da.id);

  // 1: B's deal
  const r1 = await A.ownerApi.post("crm/proposals", { data: { dealId: db.id } });
  expect(r1.status()).toBe(404);
  expect(await refusal(r1)).toBe("Deal not found");
  // 2: B's template on A's deal: created from A's default template
  const r2 = await A.ownerApi.post("crm/proposals", { data: { dealId: da.id, templateId: tb.id } });
  expect(r2.status()).toBe(201);
  const p2 = (await r2.json()) as Prop;
  expect(p2.templateId).toBe(ta!.id);
  expect(p2.sections.map((s) => s.title)).toEqual(ta!.sections.map((s) => s.title));
  expect(JSON.stringify(p2)).not.toContain(`B secret ${tag}`);
  // 4: B's proposal (control: B reads it)
  expect((await proposalOf(B.ownerApi, pb.id)).id).toBe(pb.id);
  const r4 = await A.ownerApi.get(`crm/proposals/${pb.id}`);
  expect(r4.status()).toBe(404);
  expect(await refusal(r4)).toBe("Proposal not found");
  // 3: B's company on A's proposal
  const r3 = await A.ownerApi.patch(`crm/proposals/${pa.id}`, { data: { companyId: cb.id } });
  expect.soft(r3.status(), "PATCH /crm/proposals/<A's proposal> {companyId: B's company}").toBe(400);
  if (r3.status() === 400) expect(await refusal(r3)).toBe("Company not found in this organization");
  const after = await proposalOf(A.ownerApi, pa.id);
  expect.soft(after.company?.name ?? null, "A's proposal does not show B's company").not.toBe(`Dotbox b${tag}`);
});
