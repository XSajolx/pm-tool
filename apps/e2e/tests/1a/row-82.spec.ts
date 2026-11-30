import { test, expect } from "../../src/fixtures.js";
import { WEB_URL } from "../../src/stack-env.js";
import { bearer, fresh, newWorkspace, openSettingsSection, rename, tokenFor, uiSignIn, withSql } from "./auth-helpers.js";

const NOTICE = "You can view these settings. Only owners and admins can change them.";
const path = (p: string, method: string) => (r: { url(): string; request(): { method(): string } }) => new URL(r.url()).pathname === `/api/${p}` && r.request().method() === method;

type Audit = { entries: { action: string; entityType: string; entityId: string; actor: { id: string; name: string } | null; changes: { field: string; from: unknown; to: unknown }[] }[] };

test("TC-82-01 Owner promotes a team member to project manager", async ({ browser, baseline }) => {
  // Throwaway workspace: promoting the baseline Rafi would change every later test that signs in as him.
  const ws = await newWorkspace(baseline.orgA.id, "Roles Co");
  const rafi = await fresh(ws.orgId, "member");
  await rename(ws.owner.id, "Sakif");
  await rename(rafi.id, "Rafi");
  const rafiApi = await bearer(await tokenFor(rafi), ws.orgId); // "already signed in"
  expect((await rafiApi.get("invitations")).status()).toBe(403);

  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, ws.owner.email, ws.owner.password);
  await openSettingsSection(page, "People & roles");
  const row = page.getByRole("row").filter({ hasText: rafi.email });
  await expect(row.getByRole("combobox")).toHaveValue("member");
  const patch = page.waitForResponse(path(`members/${rafi.id}/role`, "PATCH"));
  await row.getByRole("combobox").selectOption({ label: "Project manager" });
  const res = await patch;
  expect(res.status()).toBe(200);
  expect(await res.json()).toMatchObject({ role: "admin", previousRole: "member" });
  await expect(row.getByRole("combobox")).toHaveValue("admin");
  await expect(row.getByRole("combobox").locator("option:checked")).toHaveText("Project manager");

  // Activity feed (Settings > Audit log): role_changed member -> admin by Sakif.
  await openSettingsSection(page, "Audit log");
  const feed = page.getByTestId("audit-log").getByRole("row").filter({ hasText: "role changed" });
  await expect(feed.first()).toContainText("Sakif");
  await expect(feed.first()).toContainText("member → admin");
  const audit = (await (await (await bearer(await tokenFor(ws.owner), ws.orgId)).get("audit")).json()) as Audit;
  const entry = audit.entries.find((e) => e.action === "role_changed" && e.entityId === rafi.id)!;
  expect(entry.actor?.id).toBe(ws.owner.id);
  expect(entry.changes).toEqual([{ field: "role", from: "member", to: "admin" }]);
  await ctx.close();

  // Rafi's existing token: the new role is read on the next request, no re-login.
  expect((await rafiApi.get("invitations")).status()).toBe(200);
});

test("TC-82-04 Member sees People & roles read-only", async ({ as, api, baseline }) => {
  const page = await as("rafi");
  await page.goto("/");
  await openSettingsSection(page, "People & roles");
  await expect(page.getByText(NOTICE)).toBeVisible();
  const nadiaRow = page.getByRole("row").filter({ hasText: baseline.people.nadia.email });
  await expect(nadiaRow).toContainText("Client guest"); // role as plain text
  await expect(page.getByRole("table").first().locator("select")).toHaveCount(0); // roles are text, not selects
  await expect(page.getByRole("button", { name: /invite/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Transfer ownership" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Deactivate" })).toHaveCount(0);

  const rafi = await api("rafi");
  const role = await rafi.patch(`/members/${baseline.people.nadia.id}/role`, { data: { role: "admin" } });
  expect(role.status()).toBe(403);
  expect((await role.json()).message).toBe("Requires role: owner or admin");
  const xfer = await rafi.post(`/members/${baseline.people.nadia.id}/transfer-ownership`);
  expect(xfer.status()).toBe(403);
  expect((await xfer.json()).message).toBe("Requires role: owner");
  // ...and nothing moved.
  const members = (await (await (await api("sakif")).get("/members")).json()) as { id: string; role: string }[];
  expect(members.find((m) => m.id === baseline.people.nadia.id)?.role).toBe("guest");
});

test("TC-82-05 Guest is blocked from finance, rates, reports and settings writes", async ({ api, baseline, uid, caseDrift, finding }) => {
  finding("GET /api/finance/invoices (the invoice list) answers 200 to a guest instead of 403 'Requires role: owner or admin': InvoicesController.list/summary/settings/:id carry no @Roles decorator (the rates, reports and SSO routes are guarded and do answer 403). Baseline has no invoices, so the guest saw an empty list; with invoices present the same route would return them.");
  caseDrift("Paths differ from the case: GET /api/invoices is GET /api/finance/invoices, GET /api/rates is GET /api/finance/rates, GET /api/reports/utilisation is GET /api/finance/reports/utilization (US spelling). The first would 404 before any guard; I used the real routes. Expectation unchanged.");
  const nadia = await api("nadia");
  const denied = [
    await nadia.get("/finance/invoices"),
    await nadia.get("/finance/rates"),
    await nadia.get("/finance/reports/utilization"),
    await nadia.patch("/auth/sso", { data: { ssoDomain: "guest.example" } }),
  ];
  for (const r of denied) {
    expect.soft(r.status(), r.url()).toBe(403);
    if (r.status() === 403) expect((await r.json()).message).toBe("Requires role: owner or admin");
  }
  const space = await nadia.post("/spaces", { data: { name: `guest-space-${uid()}` } });
  expect(space.status()).toBe(403);
  expect((await space.json()).message).toBe("Requires role: owner or admin or member");

  // Spaces: 200, but a project-less space is omitted for guests.
  const emptyName = `empty-space-${uid()}`;
  const made = await (await api("sakif")).post("/spaces", { data: { name: emptyName } });
  expect(made.status()).toBeLessThan(300);
  const emptyId = ((await made.json()) as { id: string }).id;
  const list = await nadia.get("/spaces");
  expect(list.status()).toBe(200);
  const ids = ((await list.json()) as { id: string }[]).map((s) => s.id);
  expect(ids).toContain(baseline.projects.riverside.spaceId);
  expect(ids).not.toContain(emptyId);
});

test("TC-82-07 Transfer ownership end to end", async ({ browser, baseline, finding }) => {
  finding("POST /api/members/:id/transfer-ownership answers 201 Created, not the 200 the case expects (Nest POST default). Body {ownerId, previousOwnerRole:'admin'}, role swap, owner_id, feed row and UI all match.");
  const ws = await newWorkspace(baseline.orgA.id, "Handover Co");
  const sajol = await fresh(ws.orgId, "admin");
  await rename(ws.owner.id, "Sakif");
  await rename(sajol.id, "Sajol");

  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, ws.owner.email, ws.owner.password);
  await openSettingsSection(page, "People & roles");
  const row = page.getByRole("row").filter({ hasText: sajol.email });
  await row.getByRole("button", { name: "Transfer ownership" }).click();
  await expect(row.getByText("Make Sajol the owner? You become a project manager.")).toBeVisible();
  const done = page.waitForResponse(path(`members/${sajol.id}/transfer-ownership`, "POST"));
  await row.getByRole("button", { name: "Transfer", exact: true }).click();
  const res = await done;
  expect.soft(res.status()).toBe(200);
  expect(await res.json()).toEqual({ ownerId: sajol.id, previousOwnerRole: "admin" });

  const roles = await withSql((sql) => sql<{ user_id: string; role: string }[]>`select user_id, role from memberships where organization_id = ${ws.orgId}`);
  expect(roles.find((m) => m.user_id === sajol.id)?.role).toBe("owner");
  expect(roles.find((m) => m.user_id === ws.owner.id)?.role).toBe("admin");
  const [org] = await withSql((sql) => sql<{ owner_id: string }[]>`select owner_id from organizations where id = ${ws.orgId}`);
  expect(org!.owner_id).toBe(sajol.id);
  const audit = (await (await (await bearer(await tokenFor(ws.owner), ws.orgId)).get("audit")).json()) as Audit;
  expect(audit.entries.some((e) => e.action === "ownership_transferred" && e.entityId === sajol.id && e.actor?.id === ws.owner.id)).toBe(true);

  await page.reload();
  await openSettingsSection(page, "People & roles");
  await expect(page.getByRole("button", { name: "Transfer ownership" })).toHaveCount(0);
  const newOwnerRow = page.getByRole("row").filter({ hasText: sajol.email });
  await expect(newOwnerRow).toContainText("Owner");
  await expect(newOwnerRow.getByRole("combobox")).toHaveCount(0);
  await ctx.close();
});

test("TC-82-08 Only the owner can transfer ownership", async ({ as, api, baseline }) => {
  const sajol = await api("sajol");
  const res = await sajol.post(`/members/${baseline.people.sajol.id}/transfer-ownership`);
  expect(res.status()).toBe(403);
  expect((await res.json()).message).toBe("Requires role: owner");

  const page = await as("sajol");
  await page.goto("/");
  await openSettingsSection(page, "People & roles");
  const sakifRow = page.getByRole("row").filter({ hasText: baseline.people.sakif.email });
  await expect(sakifRow).toBeVisible();
  await expect(sakifRow.getByRole("button", { name: "Transfer ownership" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Transfer ownership" })).toHaveCount(0);
});

test("TC-82-12 Role change is tenant-scoped by member lookup", async ({ api, baseline }) => {
  // Case's "Mr. Kim, member of Dotbox only" = Omar, member of Org B only (Orbit's Kim is an Org A guest).
  const res = await (await api("sajol")).patch(`/members/${baseline.people.omar.id}/role`, { data: { role: "admin" } });
  expect(res.status()).toBe(404);
  expect((await res.json()).message).toBe("Member not found");
  const omar = (await (await (await api("omar")).get("/auth/me")).json()) as { memberships: { organizationId: string; role: string }[] };
  expect(omar.memberships.find((m) => m.organizationId === baseline.orgB.id)?.role).toBe("member");
});

test("TC-82-13 Role change with a foreign x-org-id is refused", async ({ api, baseline }) => {
  const sajol = await api("sajol");
  const foreign = { "x-org-id": baseline.orgB.id };
  const role = await sajol.patch(`/members/${baseline.people.omar.id}/role`, { headers: foreign, data: { role: "admin" } });
  expect(role.status()).toBe(403);
  expect((await role.json()).message).toBe("Not a member of this organization");
  const xfer = await sajol.post(`/members/${baseline.people.omar.id}/transfer-ownership`, { headers: foreign });
  expect(xfer.status()).toBe(403);
  expect((await xfer.json()).message).toBe("Not a member of this organization");
  const rows = await withSql((sql) => sql<{ user_id: string; role: string }[]>`select user_id, role from memberships where organization_id = ${baseline.orgB.id}`);
  expect(rows.find((m) => m.user_id === baseline.people.omar.id)?.role).toBe("member");
  const [org] = await withSql((sql) => sql<{ owner_id: string }[]>`select owner_id from organizations where id = ${baseline.orgB.id}`);
  expect(org!.owner_id).toBe(baseline.people.omar.id);
});

test("TC-82-14 Demotion takes effect on the very next request", async ({ browser, baseline }) => {
  const ws = await newWorkspace(baseline.orgA.id, "Demotion Co");
  const sajol = await fresh(ws.orgId, "admin");
  const owner = await bearer(await tokenFor(ws.owner), ws.orgId);

  // Sajol's open tab on Settings > Invoicing.
  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, sajol.email, sajol.password);
  await openSettingsSection(page, "Invoicing");
  const prefix = page.getByLabel("Prefix");
  await expect(prefix).toBeEnabled();
  const token = await page.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => /^sb-.*-auth-token$/.test(x))!;
    return (JSON.parse(localStorage.getItem(k)!) as { access_token: string }).access_token;
  });
  const before = (await (await owner.get("finance/invoices/settings")).json()) as { prefix: string };

  // Sakif demotes Sajol to Team member.
  expect((await owner.patch(`members/${sajol.id}/role`, { data: { role: "member" } })).status()).toBe(200);

  // Same token, next request: refused straight away.
  const inv = await (await bearer(token, ws.orgId)).get("invitations");
  expect(inv.status()).toBe(403);
  expect((await inv.json()).message).toBe("Requires role: owner or admin");
  // ...and a save from the still-open tab.
  await prefix.fill("ZZ-");
  const save = page.waitForResponse(path("finance/invoices/settings", "PATCH"));
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const sr = await save;
  expect(sr.status()).toBe(403);
  expect((await sr.json()).message).toBe("Requires role: owner or admin");
  expect(((await (await owner.get("finance/invoices/settings")).json()) as { prefix: string }).prefix).toBe(before.prefix);

  // After /auth/me refreshes the UI is read-only.
  await page.reload();
  await openSettingsSection(page, "Invoicing");
  await expect(page.getByText(NOTICE)).toBeVisible();
  await expect(page.getByLabel("Prefix")).toBeDisabled();
  await ctx.close();
});
