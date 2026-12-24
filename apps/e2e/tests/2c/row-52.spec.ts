import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ADMIN, apiCall, auditOf, crm, json, mkCompany, mkContact, refusal, signIn, workspace, type Ct } from "./helpers.js";

const contactsOf = async (api: import("@playwright/test").APIRequestContext, query = "") => json<(Ct & { firstName: string; lastName: string | null })[]>(await api.get(`crm/contacts${query}`), "list contacts");

test("TC-52-01 Create a primary contact under a company", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("company 'Dotbox' → 'Dotbox <uid>'. The 'contact:created' activity is read from the audit log (GET /audit?entityType=contact), the only place it is exposed.");
  const tag = uid();
  const { ws, sajol } = await crm(baseline.orgA.id, "CRM Contacts Co", { sajol: true });
  const dotbox = await mkCompany(ws.ownerApi, `Dotbox ${tag}`);
  expect(await contactsOf(ws.ownerApi, `?companyId=${dotbox.id}`), "Dotbox starts with no contacts").toHaveLength(0);

  const { page, ctx } = await signIn(browser, sajol!.acct);
  await page.goto(`/crm/companies/${dotbox.id}`);
  await expect(page.getByRole("button", { name: /^contacts$/i })).toBeVisible(); // the Contacts tab (no count yet; the label is capitalised by CSS)
  await page.getByRole("button", { name: "+ Add contact" }).click();
  const dialog = page.locator("form").filter({ has: page.getByRole("heading", { name: "New contact" }) });
  await dialog.getByLabel("First name").fill("Mr.");
  await dialog.getByLabel("Last name").fill("Kim");
  await dialog.getByLabel("Job title").fill("CEO");
  await dialog.getByLabel("Email").fill(`kim-${tag}@dotbox.kr`);
  await dialog.getByLabel("Phone").fill("+82 2 1234");
  await dialog.getByLabel("Primary contact for this company").check();
  const [res] = await Promise.all([page.waitForResponse(apiCall("crm/contacts", "POST")), dialog.getByRole("button", { name: "Create" }).click()]);
  expect(res.status()).toBe(201);
  const body = await res.json();
  expect(body).toMatchObject({ fullName: "Mr. Kim", isPrimary: true, company: { name: `Dotbox ${tag}` } });
  await expect(dialog).toBeHidden();

  const row = page.getByRole("listitem").filter({ hasText: "Mr. Kim" });
  await expect(row).toHaveCount(1);
  await expect(row.getByText("MK", { exact: true })).toBeVisible();
  await expect(row.getByText("Primary", { exact: true })).toBeVisible();
  await expect(row).toContainText(`CEO · kim-${tag}@dotbox.kr · +82 2 1234`);
  await expect(page.getByRole("button", { name: /^contacts \(1\)$/i })).toBeVisible();

  // Companies table: Contacts column = 1
  await page.getByRole("link", { name: "Companies", exact: true }).first().click();
  const companyRow = page.getByRole("row").filter({ hasText: `Dotbox ${tag}` });
  await expect(companyRow.getByRole("cell").nth(3)).toHaveText("1");

  const feed = await auditOf(sajol!.api, "contact", body.id);
  expect(feed.map((e) => e.action)).toContain("created");
  await ctx.close();
});

test("TC-52-02 Only one primary contact per company (server demotes the previous one)", async ({ browser, baseline, uid, caseDrift, finding }) => {
  finding("Opened from the company page, 'Edit contact' does not know the contact's company: the Company select shows 'No company' and the 'Primary contact for this company' checkbox is not rendered (it only shows when a company is selected), so Ms. Lee cannot be made primary from the UI as step 2 says. CompanyPage passes the raw company.contacts row (companyId only) to ContactDialog, which reads contact.company?.id. Saving that dialog would also send companyId: null.");
  caseDrift("company 'Dotbox' → 'Dotbox <uid>'. Because the checkbox is missing (finding), the server rule itself is exercised with PATCH /crm/contacts/<lee> {isPrimary: true} (a T13 probe, not the case's UI step) and the Contacts tab and the API are then read as the case says in steps 3 and 4.");
  const tag = uid();
  const { ws, sajol } = await crm(baseline.orgA.id, "CRM Primary Co", { sajol: true });
  const dotbox = await mkCompany(ws.ownerApi, `Dotbox ${tag}`);
  const kim = await mkContact(ws.ownerApi, "Mr.", { lastName: "Kim", companyId: dotbox.id, isPrimary: true });
  const lee = await mkContact(ws.ownerApi, "Ms.", { lastName: "Lee", companyId: dotbox.id });
  const before = await contactsOf(ws.ownerApi, `?companyId=${dotbox.id}`);
  expect(before.find((c) => c.id === kim.id)?.isPrimary).toBe(true);
  expect(before.find((c) => c.id === lee.id)?.isPrimary).toBe(false);

  const { page, ctx } = await signIn(browser, sajol!.acct);
  await page.goto(`/crm/companies/${dotbox.id}`);
  await page.getByRole("listitem").filter({ hasText: "Ms. Lee" }).click();
  const dialog = page.locator("form").filter({ has: page.getByRole("heading", { name: "Edit contact" }) });
  await expect(dialog.getByLabel("First name")).toHaveValue("Ms.");
  const primary = dialog.getByLabel("Primary contact for this company");
  await expect.soft(primary, "the Primary checkbox is offered for a contact that belongs to Dotbox").toBeVisible();
  test.info().annotations.push({ type: "note", description: `T13: the dialog's Company select shows "${await dialog.getByLabel("Company").evaluate((el) => (el as HTMLSelectElement).selectedOptions[0]?.textContent)}" for a contact of Dotbox` });
  if (await primary.isVisible()) {
    await primary.check();
    const [res] = await Promise.all([page.waitForResponse(apiCall(`crm/contacts/${lee.id}`, "PATCH")), dialog.getByRole("button", { name: "Save" }).click()]);
    expect(res.status()).toBe(200);
    await expect(dialog).toBeHidden();
  } else {
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    expect((await sajol!.api.patch(`crm/contacts/${lee.id}`, { data: { isPrimary: true } })).status()).toBe(200); // T13 probe of the server rule
  }

  await page.reload();
  const leeRow = page.getByRole("listitem").filter({ hasText: "Ms. Lee" });
  const kimRow = page.getByRole("listitem").filter({ hasText: "Mr. Kim" });
  await expect(leeRow).toHaveCount(1);
  await expect(kimRow).toHaveCount(1);
  await expect(leeRow.getByText("Primary", { exact: true })).toBeVisible();
  await expect(kimRow.getByText("Primary", { exact: true })).toHaveCount(0);

  const after = await contactsOf(sajol!.api, `?companyId=${dotbox.id}`);
  expect(after).toHaveLength(2);
  expect(after.filter((c) => c.isPrimary).map((c) => c.id)).toEqual([lee.id]);
  await ctx.close();
});

test("TC-52-06 RBAC: only owner/admin can remove a contact", async ({ browser, baseline, uid, caseDrift, finding }) => {
  finding("The Remove confirmation, opened from the company page, reads \"Remove undefined? They will disappear from lists but stay on past records.\" instead of \"Remove Mr. Kim? …\": CompanyPage hands ContactDialog the raw company.contacts row, which has no fullName (only the /crm/contacts list shapes one). The DELETE itself answers 200 {archived: true} and the contact leaves the list.");
  caseDrift("company 'Dotbox' → 'Dotbox <uid>'.");
  const tag = uid();
  const { sajol, rafi } = await crm(baseline.orgA.id, "CRM Contact RBAC Co", { sajol: true, rafi: true });
  const dotbox = await mkCompany(sajol!.api, `Dotbox ${tag}`);
  const kim = await mkContact(sajol!.api, "Mr.", { lastName: "Kim", companyId: dotbox.id });

  // 1: Rafi's Edit contact dialog has no Remove (control: it has Save, so the dialog is fully rendered)
  const r = await signIn(browser, rafi!.acct);
  await r.page.goto(`/crm/companies/${dotbox.id}`);
  await r.page.getByRole("listitem").filter({ hasText: "Mr. Kim" }).click();
  await expect(r.page.getByRole("heading", { name: "Edit contact" })).toBeVisible();
  await expect(r.page.getByRole("button", { name: "Save" })).toBeVisible();
  await expect(r.page.getByRole("button", { name: "Remove" })).toHaveCount(0);
  await r.ctx.close();
  // 2: the API refuses
  const del = await rafi!.api.delete(`crm/contacts/${kim.id}`);
  expect(del.status()).toBe(403);
  expect(await refusal(del)).toBe(MESSAGE_403_ADMIN);
  expect((await contactsOf(sajol!.api)).map((c) => c.id), "the refused delete removed nothing").toContain(kim.id);

  // 3: Sajol removes (confirm text asserted)
  const s = await signIn(browser, sajol!.acct);
  await s.page.goto(`/crm/companies/${dotbox.id}`);
  await s.page.getByRole("listitem").filter({ hasText: "Mr. Kim" }).click();
  await expect(s.page.getByRole("heading", { name: "Edit contact" })).toBeVisible();
  const confirm = new Promise<string>((resolve) =>
    s.page.once("dialog", async (d) => {
      resolve(d.message());
      await d.accept();
    }),
  );
  const [res] = await Promise.all([s.page.waitForResponse(apiCall(`crm/contacts/${kim.id}`, "DELETE")), s.page.getByRole("button", { name: "Remove" }).click()]);
  expect.soft(await confirm).toBe("Remove Mr. Kim? They will disappear from lists but stay on past records.");
  expect(res.status()).toBe(200);
  expect(await res.json()).toMatchObject({ archived: true });
  await s.ctx.close();
  // 4: absent from the list
  expect((await contactsOf(sajol!.api)).map((c) => c.id)).not.toContain(kim.id);
});

test("TC-52-08 Tenant isolation on contacts and their company link", async ({ baseline, uid, caseDrift }) => {
  caseDrift("two throwaway workspaces stand in for Org A and Org B; Sakif owns A (all calls use x-org-id = A, so no membership in B is needed). 'Dotbox', 'Acme', 'Bob' carry a uid() suffix.");
  const tag = uid();
  const A = await workspace(baseline.orgA.id, "CRM Contact Tenant A", "Sakif");
  const B = await workspace(baseline.orgA.id, "CRM Contact Tenant B", "Bob");
  const dotbox = await mkCompany(A.ownerApi, `Dotbox ${tag}`);
  const acme = await mkCompany(B.ownerApi, `Acme ${tag}`);
  const bob = await mkContact(B.ownerApi, `Bob${tag}`, { companyId: acme.id });

  // 1: A's Eve with B's company is refused (control: Eve with A's own company is created)
  const bad = await A.ownerApi.post("crm/contacts", { data: { firstName: "Eve", companyId: acme.id } });
  expect(bad.status()).toBe(400);
  expect(await refusal(bad)).toBe("Company not found in this organization");
  const good = await A.ownerApi.post("crm/contacts", { data: { firstName: "Eve", companyId: dotbox.id } });
  expect(good.status()).toBe(201);
  // 2, 3: Bob through A
  const get = await A.ownerApi.get(`crm/contacts/${bob.id}`);
  expect(get.status()).toBe(404);
  expect(await refusal(get)).toBe("Contact not found");
  const patch = await A.ownerApi.patch(`crm/contacts/${bob.id}`, { data: { firstName: "Hacked" } });
  expect(patch.status()).toBe(404);
  // 4: the list filtered by B's company id is empty in A (control: B sees Bob under it)
  expect(await contactsOf(A.ownerApi, `?companyId=${acme.id}`)).toEqual([]);
  expect((await contactsOf(B.ownerApi, `?companyId=${acme.id}`)).map((c) => c.id)).toEqual([bob.id]);
  // Bob is unchanged and Eve never got B's company
  expect((await contactsOf(B.ownerApi)).find((c) => c.id === bob.id)?.firstName).toBe(`Bob${tag}`);
  expect((await contactsOf(A.ownerApi)).filter((c) => c.firstName === "Eve")).toHaveLength(1);
});
