import type { Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ADMIN, anonymous, apiCall, contractTemplatesOf, crm, dotboxCrm, gotoReady, json, mkContract, mkDeal, mkProposal, proposalOf, publicCall, sendProposal, signIn, utcDay, workspace, type ContractTemplate } from "./helpers.js";
import { openSettingsSection } from "../1a/auth-helpers.js";

const LIBRARY = "Contract & proposal templates";
const DEFAULTS = [
  { name: "Service agreement", kind: "service_agreement", description: "Project work for a client: scope, fee, timeline, IP, termination." },
  { name: "Mutual NDA", kind: "nda", description: "Two-way confidentiality before sharing details." },
  { name: "Retainer agreement", kind: "retainer", description: "Ongoing monthly engagement with a fixed fee and included hours." },
  { name: "Independent contractor agreement", kind: "contractor", description: "Hiring a freelancer to work on client projects." },
];
const button = (scope: Page | ReturnType<Page["locator"]>, name: string) => scope.getByRole("button", { name, exact: true });
/** The card of a template: the list item holding its name field. */
const rowOf = (page: Page, name: string) => page.locator("li").filter({ has: page.locator(`input[value="${name}"]`) }); // the name is an input's value; no role or text names it
const defaultsOf = (rows: ContractTemplate[], kind: string) => rows.filter((t) => t.kind === kind && t.isDefault).map((t) => t.name);
const openLibrary = async (page: Page) => {
  await page.goto("/");
  await openSettingsSection(page, LIBRARY);
  await expect(page.getByRole("heading", { name: LIBRARY, exact: true })).toBeVisible();
};

test("TC-159-01 First visit seeds four default contract templates", async ({ browser, baseline, caseDrift, finding }) => {
  caseDrift("'Fresh org with no contract templates' → a throwaway workspace never opened before; Sakif is its owner. 'Other shows None yet.': the page hides the 'Other' group while it is empty (TemplateLibrarySettings.tsx: `if (!rows.length && k.key === \"custom\") return null`), so the clause becomes 'no Other group'. 'Each with a description': a card shows its description in the opened card, so each card is opened. A second workspace is used for a T13 probe of the first-visit race (three concurrent first calls).");
  // T13 probe first: three concurrent first reads in a second fresh workspace must seed once
  const race = await workspace(baseline.orgA.id, "CRM Template Race Co", "Sakif");
  const burst = await Promise.all([1, 2, 3].map(() => race.ownerApi.get("crm/contract-templates")));
  for (const r of burst) expect(r.ok(), "burst read").toBe(true);
  const raced = await contractTemplatesOf(race.ownerApi);
  if (raced.length !== 4) finding(`Three concurrent first GET /crm/contract-templates calls seeded ${raced.length} templates instead of 4: ContractsService.templates (contracts.service.ts:160-168) reads, finds none, then inserts the four defaults, with no lock or unique key, so concurrent first reads each insert them (the same read-then-insert race as the deals board).`);
  test.info().annotations.push({ type: "note", description: `T13: three concurrent first reads in a fresh workspace left ${raced.length} templates` });
  expect.soft(raced, "concurrent first reads seed once").toHaveLength(4);

  const c = await crm(baseline.orgA.id, "CRM Template Seed Co", {});
  const owner = c.ws.ownerApi;
  const { page, ctx } = await signIn(browser, c.ws.owner);
  await openLibrary(page);
  for (const heading of ["Service agreements", "Retainers", "NDAs", "Contractor agreements"]) await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Other", exact: true }), "the empty Other group is hidden").toHaveCount(0);
  await expect(page.getByText("None yet.")).toHaveCount(0);
  for (const d of DEFAULTS) {
    const row = rowOf(page, d.name);
    await expect(row, d.name).toHaveCount(1);
    await expect(row.getByText("Default for this type", { exact: true })).toBeVisible();
    await row.getByRole("button", { name: "▸" }).click();
    await expect(row.getByPlaceholder("One-line description shown when picking a template")).toHaveValue(d.description);
  }
  // 2: the API
  const first = await contractTemplatesOf(owner);
  expect(first.map((t) => [t.name, t.kind, t.isDefault, t.description])).toEqual(DEFAULTS.map((d) => [d.name, d.kind, true, d.description]));
  const second = await contractTemplatesOf(owner);
  expect(second.map((t) => t.id), "a second GET does not reseed").toEqual(first.map((t) => t.id));
  await ctx.close();
});

test("TC-159-02 Add a template and make it default within its type only", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'Seeded library' = the four defaults of a throwaway workspace, read once through the API before the page opens. The PATCH response's isDefault is read from the request the 'Make default' click makes.");
  const c = await crm(baseline.orgA.id, "CRM Template Default Co", { sajol: true });
  const admin = c.sajol!.api;
  expect(await contractTemplatesOf(admin)).toHaveLength(4);
  const { page, ctx } = await signIn(browser, c.sajol!.acct);
  await openLibrary(page);
  await expect(rowOf(page, "Service agreement").getByText("Default for this type", { exact: true })).toBeVisible();

  // 1: add under Service agreements
  await expect(page.getByRole("combobox").last()).toHaveValue("service_agreement");
  await page.getByPlaceholder("New template, e.g. Website build SA").fill("Website build SA");
  const [created] = await Promise.all([page.waitForResponse(apiCall("crm/contract-templates", "POST")), button(page, "Add template").click()]);
  expect(created.status()).toBe(201);
  const tpl = (await created.json()) as ContractTemplate;
  expect(tpl).toMatchObject({ name: "Website build SA", kind: "service_agreement", isDefault: false });
  expect(tpl.sections.map((s) => s.title)).toEqual(["Parties", "Terms"]);
  const card = rowOf(page, "Website build SA");
  await expect(card).toHaveCount(1);
  await expect(card.getByText("2 sections", { exact: true })).toBeVisible();
  await expect(card.getByPlaceholder("Section title")).toHaveCount(2);
  await expect(card.getByPlaceholder("Section title").nth(0)).toHaveValue("Parties");
  await expect(card.getByPlaceholder("Section title").nth(1)).toHaveValue("Terms");
  await expect(card.getByText("Default for this type", { exact: true }), "not default yet").toHaveCount(0);

  // 2: make default
  const [patched] = await Promise.all([page.waitForResponse(apiCall(`crm/contract-templates/${tpl.id}`, "PATCH")), button(card, "Make default").click()]);
  expect(patched.status()).toBe(200);
  expect(((await patched.json()) as ContractTemplate).isDefault).toBe(true);
  await expect(card.getByText("Default for this type", { exact: true })).toBeVisible();
  await expect(rowOf(page, "Service agreement").getByText("Default for this type", { exact: true }), "the badge moved").toHaveCount(0);
  // 3: Retainers
  await expect(rowOf(page, "Retainer agreement").getByText("Default for this type", { exact: true })).toBeVisible();
  const rows = await contractTemplatesOf(admin);
  expect(defaultsOf(rows, "service_agreement")).toEqual(["Website build SA"]);
  expect(defaultsOf(rows, "retainer")).toEqual(["Retainer agreement"]);
  expect(defaultsOf(rows, "nda")).toEqual(["Mutual NDA"]);
  expect(defaultsOf(rows, "contractor")).toEqual(["Independent contractor agreement"]);
  await ctx.close();
});

test("TC-159-06 Save as template from a contract with make default", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'CON-0004 (kind retainer) with edited sections' → three plain contracts first, so the retainer draft gets the number CON-0004, then its sections are edited through PATCH. POST /save-template answers 201 (NestJS default).");
  const c = await crm(baseline.orgA.id, "CRM Template Save Co", { sajol: true });
  const admin = c.sajol!.api;
  for (const n of [1, 2, 3]) await mkContract(admin, { title: `Filler ${n}` });
  const retainer = await mkContract(admin, { kind: "retainer", title: "Retainer for save" });
  expect([retainer.number, retainer.kind]).toEqual(["CON-0004", "retainer"]);
  const edited = [
    { key: "parties", title: "Parties", body: "Edited parties for {{client}}" },
    { key: "fee", title: "Monthly fee", body: "Edited fee {{fee}}" },
  ];
  await json(await admin.patch(`crm/contracts/${retainer.id}`, { data: { sections: edited } }), "edit sections");
  const before = await contractTemplatesOf(admin);
  const previous = before.find((t) => t.kind === "retainer" && t.isDefault)!;
  expect(previous.name).toBe("Retainer agreement");

  const { page, ctx } = await signIn(browser, c.sajol!.acct);
  await page.goto(`/crm/contracts/${retainer.id}`);
  await button(page, "Save as template").click();
  const dialog = page.locator("div").filter({ has: page.getByRole("heading", { name: "Save as template", exact: true }) }).last();
  await dialog.getByLabel("Template name").fill("Enterprise retainer");
  await dialog.getByRole("checkbox", { name: /Make it the default for this type/ }).check();
  const [res] = await Promise.all([page.waitForResponse(apiCall(`crm/contracts/${retainer.id}/save-template`, "POST")), button(dialog, "Save template").click()]);
  expect(res.status()).toBe(201);
  expect(res.request().postDataJSON()).toMatchObject({ name: "Enterprise retainer", kind: "retainer", isDefault: true });
  const tpl = (await res.json()) as ContractTemplate;
  expect(tpl).toMatchObject({ name: "Enterprise retainer", kind: "retainer", description: "Saved from CON-0004", isDefault: true });
  expect(tpl.sections).toEqual(edited);
  const rows = await contractTemplatesOf(admin);
  expect(defaultsOf(rows, "retainer"), "the previous default lost the flag").toEqual(["Enterprise retainer"]);
  expect(rows.find((t) => t.id === previous.id)!.isDefault).toBe(false);
  // the library page shows the same
  await openLibrary(page);
  await expect(rowOf(page, "Enterprise retainer").getByText("Default for this type", { exact: true })).toBeVisible();
  await expect(rowOf(page, "Retainer agreement").getByText("Default for this type", { exact: true })).toHaveCount(0);
  await expect(rowOf(page, "Retainer agreement").getByRole("button", { name: "Make default", exact: true }), "control: the old default now offers 'Make default'").toBeVisible();
  await ctx.close();
});

test("TC-159-08 Member can read templates but not manage them", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'Rafi (member)' is a member of a throwaway workspace with Sajol (admin); the library page is opened as Rafi and, as the positive control, as Sajol. 'Type select disabled': the page does not render the type select for a member at all (it is rendered only when the viewer can edit), which also means the member cannot change it. A contract made by Rafi is the target of the save-template call. Nothing changed is read back as the admin.");
  const c = await crm(baseline.orgA.id, "CRM Template Member Co", { sajol: true, rafi: true });
  const admin = c.sajol!.api;
  const rafi = c.rafi!.api;
  const tplBefore = await contractTemplatesOf(admin);
  const target = tplBefore.find((t) => t.name === "Mutual NDA")!;
  // 1: read
  const list = await rafi.get("crm/contract-templates");
  expect(list.status()).toBe(200);
  expect(((await list.json()) as ContractTemplate[]).map((t) => t.id)).toEqual(tplBefore.map((t) => t.id));
  // 2: write
  const mine = await mkContract(rafi, { title: "Rafi draft" });
  for (const [label, res] of [
    ["POST", await rafi.post("crm/contract-templates", { data: { name: "x" } })],
    ["PATCH", await rafi.patch(`crm/contract-templates/${target.id}`, { data: { name: "y" } })],
    ["DELETE", await rafi.delete(`crm/contract-templates/${target.id}`)],
    ["save-template", await rafi.post(`crm/contracts/${mine.id}/save-template`, { data: { name: "From Rafi" } })],
  ] as const) {
    expect(res.status(), label).toBe(403);
    expect(((await res.json()) as { message: string }).message, label).toBe(MESSAGE_403_ADMIN);
  }
  const after = await contractTemplatesOf(admin);
  expect(after, "no template was added, renamed or removed").toEqual(tplBefore);
  // controls: the admin may
  const ok = await admin.post("crm/contract-templates", { data: { name: "x" } });
  expect(ok.status(), "control: an admin can add").toBe(201);

  // 3: the page
  const rs = await signIn(browser, c.rafi!.acct);
  await openLibrary(rs.page);
  const nda = rowOf(rs.page, "Mutual NDA");
  await expect(nda.getByText("Default for this type", { exact: true })).toBeVisible();
  await expect(button(rs.page, "Add template")).toHaveCount(0);
  await expect(rs.page.getByPlaceholder("New template, e.g. Website build SA")).toHaveCount(0);
  await expect(button(nda, "Make default")).toHaveCount(0);
  await expect(button(rs.page.locator("main"), "Delete")).toHaveCount(0);
  await expect(nda.getByRole("combobox"), "no type select").toHaveCount(0);
  await expect(nda.locator(`input[value="Mutual NDA"]`), "the name field is disabled").toBeDisabled();
  await nda.getByRole("button", { name: "▸" }).click();
  await expect(nda.getByPlaceholder("One-line description shown when picking a template")).toBeDisabled();
  await rs.ctx.close();
  const as = await signIn(browser, c.sajol!.acct);
  await openLibrary(as.page);
  const adminNda = rowOf(as.page, "Mutual NDA");
  await expect(button(as.page, "Add template")).toBeVisible();
  await expect(button(adminNda, "Delete")).toBeVisible();
  await expect(adminNda.getByRole("combobox")).toBeVisible();
  await expect(adminNda.locator(`input[value="Mutual NDA"]`)).toBeEnabled();
  await as.ctx.close();
});

test("TC-159-09 Cross-tenant templates are isolated", async ({ baseline, uid, caseDrift, finding }) => {
  finding("POST /crm/contracts with a templateId that belongs to another organisation answers 201 and builds the contract from the caller's own default template, where the case expects 400/404 'Template not found'. ContractsService.create (contracts.service.ts:255) looks the id up only among the caller's templates and silently falls back to the kind's default (then to any template) instead of refusing an unknown id. No Org A text reaches the new contract.");
  caseDrift("'Org A / Mina admin of org B' → two throwaway workspaces; Mina is an admin added to the second. Step 3 is exactly as the case words it: the answer is 200 {removed:true}, 'ideally 404' is recorded as a T13 note, and the assertion is that Org A's row is untouched.");
  const tag = uid();
  const a = await crm(baseline.orgA.id, "CRM Template Tenant A Co", { sajol: true });
  const b = await crm(baseline.orgA.id, "CRM Template Tenant B Co", {});
  const mina = await b.ws.add("admin", "Mina");
  const SENTINEL = `Org-A-only-text-${tag}`;
  expect(await contractTemplatesOf(a.sajol!.api), "Org A's own library is seeded first").toHaveLength(4);
  const aTpl = await json<ContractTemplate>(await a.sajol!.api.post("crm/contract-templates", { data: { name: `Org A template ${tag}`, kind: "service_agreement", sections: [{ key: "x", title: "Only A", body: SENTINEL }], isDefault: true } }), "Org A template");
  const aRows = await contractTemplatesOf(a.sajol!.api);
  const aBefore = aRows.find((t) => t.id === aTpl.id)!;
  expect(aRows).toHaveLength(5);

  // 1: Mina's list is Org B's own, seeded separately
  const bRows = await contractTemplatesOf(mina.api);
  expect(bRows).toHaveLength(4);
  expect(bRows.map((t) => t.name)).toEqual(DEFAULTS.map((d) => d.name));
  const aIds = new Set(aRows.map((t) => t.id));
  expect(bRows.filter((t) => aIds.has(t.id)), "no Org A template in Org B's list").toEqual([]);
  expect(JSON.stringify(bRows)).not.toContain(SENTINEL);
  // 2: PATCH
  const p = await mina.api.patch(`crm/contract-templates/${aTpl.id}`, { data: { name: "hack" } });
  expect([p.status(), ((await p.json()) as { message: string }).message]).toEqual([404, "Template not found"]);
  // 3: DELETE
  const d = await mina.api.delete(`crm/contract-templates/${aTpl.id}`);
  expect(d.status()).toBe(200);
  expect(await d.json()).toEqual({ id: aTpl.id, removed: true });
  test.info().annotations.push({ type: "note", description: "T13: DELETE of another organisation's template answers 200 {removed:true}; the case's 'ideally 404' is not met (the call is filtered by organisation, so nothing is removed)" });
  const aAfter = (await contractTemplatesOf(a.sajol!.api)).find((t) => t.id === aTpl.id);
  expect(aAfter, "Org A's template is still listed").toEqual(aBefore);
  expect(aAfter!.archivedAt).toBeNull();
  // 4: use it for a contract
  const mk = await mina.api.post("crm/contracts", { data: { templateId: aTpl.id } });
  const made = mk.ok() ? ((await mk.json()) as { sections: unknown }) : null;
  if (made) expect(JSON.stringify(made.sections), "no Org A text reaches the new contract").not.toContain(SENTINEL);
  expect.soft([400, 404], "the case expects a refusal").toContain(mk.status());
  if (!mk.ok()) expect.soft(((await mk.json()) as { message: string }).message).toBe("Template not found");
  // control: Org B's own template id is accepted
  const own = await mina.api.post("crm/contracts", { data: { templateId: bRows[0]!.id } });
  expect(own.status(), "control: own template").toBe(201);
});

test("TC-159-11 Proposal merge fields resolve into the frozen sent version", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'starting 2026-09-21' → the send date of the run (server date, UTC); 'Contact: Kim …' = the contact's name 'Kim'. The template also holds '{{unknown_field}}' (left visible) and '{{project}}' (a known field with no value, which prints a blank line of underscores) to cover 'unknown placeholders left visible'. 'Open the admin working copy' = the proposal's own page, whose section text field holds the template's text.");
  const c = await crm(baseline.orgA.id, "CRM Proposal Merge Co", { sajol: true });
  const admin = c.sajol!.api;
  const { company, kim } = await dotboxCrm(admin);
  const deal = await mkDeal(admin, "Dotbox website", { companyId: company.id, contactId: kim.id, value: 4000 });
  const BODY = "{{client}} will pay {{fee}} starting {{date}}. Contact: {{contact}}. Ref: {{unknown_field}}. Site: {{project}}.";
  const tpl = await json<{ id: string }>(await admin.post("crm/proposal-templates", { data: { name: "Pay line", sections: [{ key: "pay", title: "Payment", body: BODY }], isDefault: true } }), "proposal template");
  const proposal = await mkProposal(admin, deal.id, { templateId: tpl.id });
  expect(proposal.sections).toEqual([{ key: "pay", title: "Payment", body: BODY }]);
  expect([proposal.total, proposal.currency]).toEqual([4000, "USD"]);
  const t0 = new Date();
  const sent = await sendProposal(admin, proposal.id, [{ contactId: kim.id }]);
  const t1 = new Date();
  const token = sent.versions[0]!.recipients[0]!.token;

  // the frozen version through the public API and the page
  const pub = await publicCall("get", `public/proposals/${token}`);
  expect(pub.status).toBe(200);
  const frozen = pub.body.proposal.sections as { key: string; body: string }[];
  const date = /starting (\d{4}-\d{2}-\d{2})\./.exec(frozen[0]!.body)?.[1];
  expect([utcDay(t0), utcDay(t1)], "the send date is today").toContain(date);
  const EXPECTED = `Dotbox will pay USD 4,000.00 starting ${date}. Contact: Kim. Ref: {{unknown_field}}. Site: ________.`;
  expect(frozen[0]!.body).toBe(EXPECTED);
  const { page, ctx } = await anonymous(browser);
  await gotoReady(page, `/p/${token}`, (p) => p.getByText("Proposal PRO-0001 · version 1", { exact: true }));
  await expect(page.getByText(EXPECTED, { exact: true })).toBeVisible();
  await expect(page.getByText("{{client}}")).toHaveCount(0);
  await ctx.close();

  // the working copy keeps its placeholders
  const working = await proposalOf(admin, proposal.id);
  expect(working.sections[0]!.body).toBe(BODY);
  const team = await signIn(browser, c.sajol!.acct);
  await team.page.goto(`/crm/proposals/${proposal.id}`);
  await expect(team.page.locator("textarea").first()).toHaveValue(BODY);
  await team.ctx.close();
});
