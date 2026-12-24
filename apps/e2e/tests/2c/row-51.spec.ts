import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ADMIN, apiCall, auditOf, crm, joinAsAdmin, json, mkCompany, refusal, signIn, workspace } from "./helpers.js";

type CompanyRow = { id: string; name: string; website: string | null; industry: string | null; archivedAt: string | null; phone: string | null; contactCount: number; openDeals: number; wonValue: number; owner: { id: string; name: string } | null };
const companiesOf = async (api: import("@playwright/test").APIRequestContext) => json<CompanyRow[]>(await api.get("crm/companies"), "list companies");

test("TC-51-01 Create a company from the Companies page", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("company 'Dotbox' → 'Dotbox <uid>' (and two neighbours 'Acme <uid>', 'Zulu <uid>' made first) because names carry a uid() suffix and the neighbours give 'appears sorted by name' something to be sorted against. The company page has no activity feed, so the 'created' by Sajol entry is read from the audit log (GET /audit?entityType=company), the only place the entry is exposed.");
  const tag = uid();
  const { ws, sajol } = await crm(baseline.orgA.id, "CRM Companies Co", { sajol: true });
  const name = `Dotbox ${tag}`;
  await mkCompany(ws.ownerApi, `Acme ${tag}`);
  await mkCompany(ws.ownerApi, `Zulu ${tag}`);
  expect((await json<CompanyRow[]>(await ws.ownerApi.get(`crm/companies?q=${encodeURIComponent(name)}`), "precondition")).length, "no company named Dotbox yet").toBe(0);

  const { page, ctx } = await signIn(browser, sajol!.acct);
  await page.getByRole("link", { name: "Companies", exact: true }).click();
  await expect(page).toHaveURL(/\/crm\/companies$/);
  await page.getByRole("button", { name: "New company" }).click();
  const dialog = page.locator("form").filter({ has: page.getByRole("heading", { name: "New company" }) });
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByLabel("Industry").fill("Retail");
  await dialog.getByLabel("Website").fill("dotbox.kr");
  await dialog.getByLabel("Email").fill("hello@dotbox.kr");
  await dialog.getByLabel("Phone").fill("+82 2 1234 5678");
  const [res] = await Promise.all([page.waitForResponse(apiCall("crm/companies", "POST")), dialog.getByRole("button", { name: "Create" }).click()]);
  expect(res.status()).toBe(201);
  const created = await res.json();
  expect(created.owner).toMatchObject({ id: sajol!.acct.id });
  await expect(dialog).toBeHidden();

  const rows = page.getByRole("row").filter({ hasText: tag });
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText(`Acme ${tag}`);
  await expect(rows.nth(1)).toContainText(name); // sorted by name: Acme, Dotbox, Zulu
  await expect(rows.nth(2)).toContainText(`Zulu ${tag}`);
  const row = rows.nth(1);
  await expect(row.getByRole("cell").nth(0)).toHaveText(`${name}dotbox.kr`); // website under the name
  await expect(row.getByRole("cell").nth(1)).toHaveText("Retail");
  await expect(row.getByRole("cell").nth(2)).toHaveText("Sajol");
  await expect(row.getByRole("cell").nth(3)).toHaveText("0");
  await expect(row.getByRole("cell").nth(4)).toHaveText("0");
  await expect(row.getByRole("cell").nth(5)).toHaveText("—");

  const feed = await auditOf(sajol!.api, "company", created.id);
  const entry = feed.find((e) => e.action === "created");
  expect(entry, "a 'created' entry for the company").toBeTruthy();
  expect(entry!.actor).toMatchObject({ id: sajol!.acct.id, name: "Sajol" });
  await ctx.close();
});

test("TC-51-06 RBAC: member can create/edit but not archive; admin can archive", async ({ browser, baseline, uid }) => {
  const tag = uid();
  const { sajol, rafi } = await crm(baseline.orgA.id, "CRM Company RBAC Co", { sajol: true, rafi: true });
  const dotbox = await mkCompany(sajol!.api, `Dotbox ${tag}`);

  // 1-3: Rafi's API calls
  const created = await rafi!.api.post("crm/companies", { data: { name: `Rafi Co ${tag}` } });
  expect(created.status()).toBe(201);
  const patched = await rafi!.api.patch(`crm/companies/${dotbox.id}`, { data: { phone: "123" } });
  expect(patched.status()).toBe(200);
  const del = await rafi!.api.delete(`crm/companies/${dotbox.id}`);
  expect(del.status()).toBe(403);
  expect(await refusal(del)).toBe(MESSAGE_403_ADMIN);
  // the refused delete changed nothing; the edit and the create did land (read back as the admin)
  const afterRefusal = await companiesOf(sajol!.api);
  expect(afterRefusal.find((c) => c.id === dotbox.id)).toMatchObject({ name: `Dotbox ${tag}`, phone: "123", archivedAt: null });
  expect(afterRefusal.map((c) => c.name)).toContain(`Rafi Co ${tag}`);

  // 4: the page for Rafi has editable details and no Remove / Archive control
  const { page, ctx } = await signIn(browser, rafi!.acct);
  await page.goto(`/crm/companies/${dotbox.id}`);
  await expect(page.getByRole("heading", { name: `Dotbox ${tag}` })).toBeVisible();
  await expect(page.getByPlaceholder("—").first()).toBeEnabled(); // control: the details fields are editable for a member
  await expect(page.getByRole("button", { name: /remove|archive|delete/i })).toHaveCount(0);
  await ctx.close();

  // 5: the admin archives it
  const ok = await sajol!.api.delete(`crm/companies/${dotbox.id}`);
  expect(ok.status()).toBe(200);
  expect(await ok.json()).toMatchObject({ id: dotbox.id, archived: true });
  const list = (await companiesOf(sajol!.api)).map((c) => c.name);
  expect(list).not.toContain(`Dotbox ${tag}`);
  expect(list).toContain(`Rafi Co ${tag}`); // control: the list still answers and still has the other company
});

test("TC-51-07 RBAC: guest and client roles cannot read the CRM", async ({ browser, baseline, uid, caseDrift, finding }) => {
  finding("Guests can read the CRM: the sidebar shows the CRM section with Companies, GET /crm/companies and GET /crm/companies/<id> answer 200 with the company data (no @Roles on the CompaniesController GET handlers), and /crm/companies lists the company. The case's note names exactly this as the defect.");
  caseDrift("'Mr. Kim (client role)' → a second guest named 'Kim': Orbit has no client membership role, so the seed (and the other phases) use a guest. Company 'Dotbox' → 'Dotbox <uid>'.");
  const tag = uid();
  const { ws, nadia, kim } = await crm(baseline.orgA.id, "CRM Guest Co", { nadia: true, kim: true });
  const dotbox = await mkCompany(ws.ownerApi, `Dotbox ${tag}`);
  // control: a staff member reads the same routes with 200
  expect((await ws.ownerApi.get("crm/companies")).status()).toBe(200);
  expect((await ws.ownerApi.get(`crm/companies/${dotbox.id}`)).status()).toBe(200);

  const { page, ctx } = await signIn(browser, nadia!.acct);
  await expect(page.getByRole("link", { name: "Inbox", exact: true }).or(page.getByRole("link", { name: "Home" })).first()).toBeVisible(); // the shell is up (control for the sidebar check)
  expect.soft(await page.getByText("CRM", { exact: true }).count(), "a CRM section in the guest's sidebar").toBe(0);
  for (const who of [nadia!, kim!]) {
    const list = await who.api.get("crm/companies");
    expect.soft(list.status(), `${who.acct.email}: GET /crm/companies`).toBe(403);
    const one = await who.api.get(`crm/companies/${dotbox.id}`);
    expect.soft(one.status(), `${who.acct.email}: GET /crm/companies/<id>`).toBe(403);
  }
  const listed = page.waitForResponse(apiCall("crm/companies", "GET"));
  await page.goto("/crm/companies");
  await listed;
  await expect(page.getByRole("table").or(page.getByText("No companies yet."))).toBeVisible(); // the list has rendered, so the next check cannot pass on an empty page
  await expect.soft(page.getByRole("row").filter({ hasText: `Dotbox ${tag}` }), "the company is not shown to the guest").toHaveCount(0);
  await ctx.close();
});

test("TC-51-08 Tenant isolation: company ids from another organisation are invisible", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("two throwaway workspaces stand in for Org A and Org B; Sakif is one account that owns A and is an admin of B (added by invitation, so the DELETE reaches the service rather than the role guard). Step 5 (switch org in the sidebar to A and reload) is done in the UI; 'Dotbox' → 'Dotbox <uid>'.");
  const tag = uid();
  const A = await workspace(baseline.orgA.id, "CRM Tenant A", "Sakif");
  const B = await workspace(baseline.orgA.id, "CRM Tenant B", "Bob");
  const dotbox = await mkCompany(A.ownerApi, `Dotbox ${tag}`);
  const acme = await mkCompany(B.ownerApi, `Acme ${tag}`);
  const sakifInB = await joinAsAdmin(B, A.owner);

  // 1: org B's list is only Acme
  expect((await companiesOf(sakifInB)).map((c) => c.name)).toEqual([`Acme ${tag}`]);
  // 2-4: A's id through org B
  const get = await sakifInB.get(`crm/companies/${dotbox.id}`);
  expect(get.status()).toBe(404);
  expect(await refusal(get)).toBe("Company not found");
  const patch = await sakifInB.patch(`crm/companies/${dotbox.id}`, { data: { name: "pwned" } });
  expect(patch.status()).toBe(404);
  const del = await sakifInB.delete(`crm/companies/${dotbox.id}`);
  expect(del.status()).toBe(404);
  // control: the same calls on B's own company work
  expect((await sakifInB.get(`crm/companies/${acme.id}`)).status()).toBe(200);

  // 5: back in A (UI): unchanged and unarchived
  const { page, ctx } = await signIn(browser, A.owner);
  await page.locator("aside button").first().click();
  await page.locator("aside div.absolute button").filter({ hasText: "CRM Tenant B" }).click();
  await expect(page.locator("aside button").first()).toContainText("CRM Tenant B");
  await page.locator("aside button").first().click();
  await page.locator("aside div.absolute button").filter({ hasText: "CRM Tenant A" }).click();
  await expect(page.locator("aside button").first()).toContainText("CRM Tenant A");
  await page.goto("/crm/companies");
  await expect(page.getByRole("row").filter({ hasText: `Dotbox ${tag}` })).toHaveCount(1);
  await expect(page.getByText("pwned")).toHaveCount(0);
  const back = (await companiesOf(A.ownerApi)).find((c) => c.id === dotbox.id);
  expect(back).toMatchObject({ name: `Dotbox ${tag}`, archivedAt: null });
  await ctx.close();
});
