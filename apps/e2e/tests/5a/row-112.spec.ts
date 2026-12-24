import { request } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { API_URL, WEB_URL } from "../../src/stack-env.js";
import { openSettingsSection } from "../1a/auth-helpers.js";
import { MESSAGE_403_ADMIN_OWNER, addMembership, apiCall, auditOf, ctxFor, healthOf, integrationsOf, plantIntegration, providerOf, signedIn, switchOrg, withSql, workspace } from "./helpers.js";

const OAUTH = "third-party-oauth";
const NOT_SET_UP = (name: string, env: string) => `${name} is not configured on this stack (${env} are not in the API's environment, so POST /integrations/<provider>/start answers 400 and no consent URL can be built)`;

/** The integrations row as stored. ARRANGEMENT / clause read: tokens are never exposed by any API (that is what row 112-11 asserts), so the stored columns can only be read from the table. */
const rowOf = async (orgId: string, provider: string) =>
  (await withSql((sql) => sql<{ status: string; access_token: string | null; refresh_token: string | null; expires_at: Date | null; last_error: string | null; last_checked_at: Date | null; account_email: string | null }[]>`select status, access_token, refresh_token, expires_at, last_error, last_checked_at, account_email from integrations where organization_id = ${orgId} and provider = ${provider}`))[0];

test("TC-112-01 Connect Google Drive end to end", async ({ browser, baseline, blocked }) => {
  const ws = await workspace(baseline.orgA.id, "Drive Connect Co", "Sakif");
  const before = providerOf(await integrationsOf(ws.ownerApi), "google_drive");
  const { page, ctx } = await signedIn(browser, ws.owner);
  await openSettingsSection(page, "Connections & health");
  const card = page.getByTestId("integration-google_drive");
  await expect(card).toContainText("Not connected");
  const start = await ws.ownerApi.post("integrations/google_drive/start");
  const startBody = ((await start.json()) as { message?: string }).message ?? "";
  await ctx.close();
  expect(before.status).toBe("disconnected");
  expect(before.configured, "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not set on this stack").toBe(false);
  expect(start.status()).toBe(400);
  expect(startBody).toContain("GOOGLE_CLIENT_ID");
  blocked(`${OAUTH}: ${NOT_SET_UP("Google Drive", "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET")}; and even with them the consent screen, 'Allow' on Google, the redirect back with a code, the token exchange and the account e-mail all need a real Google account. The start response (client_id, redirect_uri, access_type=offline, state), the return notice 'Google Drive connected.', the account/connected-by line and the 'integration connected' audit row all depend on that, so none can be checked locally. Observed before this point: the card is 'Not connected' with configured=false, and POST start answers 400 naming GOOGLE_CLIENT_ID.`);
});

test("TC-112-02 Connect Dropbox end to end", async ({ browser, baseline, blocked }) => {
  const ws = await workspace(baseline.orgA.id, "Dropbox Connect Co", "Sakif");
  const before = providerOf(await integrationsOf(ws.ownerApi), "dropbox");
  const start = await ws.ownerApi.post("integrations/dropbox/start");
  const startBody = ((await start.json()) as { message?: string }).message ?? "";
  expect(before.status).toBe("disconnected");
  expect(before.configured).toBe(false);
  expect(start.status()).toBe(400);
  expect(startBody).toContain("DROPBOX_APP_KEY"); // T13: the product's variable is DROPBOX_APP_KEY / DROPBOX_APP_SECRET; the case says DROPBOX_CLIENT_ID/SECRET
  void browser;
  blocked(`${OAUTH}: ${NOT_SET_UP("Dropbox", "DROPBOX_APP_KEY / DROPBOX_APP_SECRET")}; the Dropbox approval page, the return with a code, the token exchange (token_access_type=offline refresh token, stored sealed) and the account e-mail all need a real Dropbox account. T13 note: the product reads DROPBOX_APP_KEY / DROPBOX_APP_SECRET, the case names DROPBOX_CLIENT_ID/SECRET. Observed before this point: configured=false and POST start answers 400 naming DROPBOX_APP_KEY.`);
});

test("TC-112-03 Disconnect revokes and clears tokens", async ({ browser, baseline, caseDrift, blocked }) => {
  caseDrift("a throwaway workspace (owner 'Sakif') whose Google Drive row is planted through the DB (a real connect needs Google). Its two token columns hold text that is not a sealed blob, so the product's open() cannot read it and Disconnect has no token to send to oauth2.googleapis.com/revoke: no call to Google is made, by design of this test.");
  const ws = await workspace(baseline.orgA.id, "Drive Disconnect Co", "Sakif");
  await plantIntegration(ws.orgId, "google_drive", { email: "drive-owner@example.test", name: "Drive Owner", connectedById: ws.owner.id, accessToken: "plain-not-sealed-access", refreshToken: "plain-not-sealed-refresh", lastError: "stale error" });
  const planted = await rowOf(ws.orgId, "google_drive");
  expect([planted!.access_token, planted!.refresh_token, planted!.last_error]).toEqual(["plain-not-sealed-access", "plain-not-sealed-refresh", "stale error"]);

  const { page, ctx } = await signedIn(browser, ws.owner);
  await openSettingsSection(page, "Connections & health");
  const card = page.getByTestId("integration-google_drive");
  await expect(card).toContainText("Connected");
  await expect(card).toContainText("drive-owner@example.test");
  const [res] = await Promise.all([page.waitForResponse(apiCall("integrations/google_drive", "DELETE")), card.getByRole("button", { name: "Disconnect" }).click()]);
  expect(res.status()).toBe(200);
  const list = (await res.json()) as Awaited<ReturnType<typeof integrationsOf>>;
  expect(providerOf(list, "google_drive")).toMatchObject({ status: "disconnected", lastError: null }); // T13 (not a verdict): the disconnected row keeps its account e-mail and connectedBy in the list; the card hides them
  await expect(card.getByText("Not connected", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Connect Google Drive" })).toBeVisible();

  // clause 'row has accessToken/refreshToken/expiresAt/lastError null': tokens are never returned by an API, so this is read from the table
  const after = await rowOf(ws.orgId, "google_drive");
  expect(after).toMatchObject({ status: "disconnected", access_token: null, refresh_token: null, expires_at: null, last_error: null });

  // audit row
  const rows = (await auditOf(ws.ownerApi, "entityType=integration")).entries.filter((e) => e.action === "integration_disconnected");
  expect(rows).toHaveLength(1);
  expect(rows[0]!.changes).toEqual([{ field: "provider", from: "google_drive", to: null }]);
  await openSettingsSection(page, "Audit log");
  await page.getByLabel("Type").selectOption({ label: "Connections" });
  const uiRow = page.getByTestId("audit-log").getByRole("row").filter({ hasText: "integration disconnected" });
  await expect(uiRow).toHaveCount(1);
  await expect(uiRow).toContainText("provider: google_drive → —");
  await ctx.close();
  blocked(`${OAUTH}: the clause 'a POST to oauth2.googleapis.com/revoke was attempted'. The product only calls Google's revoke endpoint when it can unseal a stored access token, and a sealed token is only ever written by the real OAuth callback; a planted row cannot make that call without sending a call to a real Google endpoint, which this suite must not do. Checked before this point: DELETE answers 200 with the list showing google_drive 'disconnected' (lastError null), the stored row's access_token, refresh_token and last_error went from set to null (expires_at null), the card shows 'Not connected' with 'Connect Google Drive', and the audit row 'integration disconnected' with 'provider: google_drive → —' is listed under Type = Connections.`);
});

test("TC-112-05 Expired or unknown OAuth state is rejected", async ({ browser, baseline, caseDrift, blocked }) => {
  caseDrift("a throwaway workspace (owner 'Sakif'). The forged-state half is run for real; a row is planted first (Drive, connected) so 'no integration row is created or modified' has something to compare.");
  const ws = await workspace(baseline.orgA.id, "OAuth State Co", "Sakif");
  await plantIntegration(ws.orgId, "google_drive", { email: "state-check@example.test", connectedById: ws.owner.id });
  const rowBefore = await rowOf(ws.orgId, "google_drive");
  const listBefore = await integrationsOf(ws.ownerApi);

  // 2: a forged state, no bearer token (the callback is public: the browser comes back from Google)
  const anon = await request.newContext({ baseURL: `${API_URL}/` });
  const forged = await anon.get("integrations/google_drive/callback?code=abc&state=forged", { maxRedirects: 0 });
  expect(forged.status()).toBe(302);
  const expected = `${WEB_URL}/settings?section=connections&error=Sign-in%20expired%2C%20try%20again`;
  expect(forged.headers()["location"]).toBe(expected);
  // the same again: nothing to replay, same answer
  const again = await anon.get("integrations/google_drive/callback?code=abc&state=forged", { maxRedirects: 0 });
  expect([again.status(), again.headers()["location"]]).toEqual([302, expected]);
  // an unknown state for the other provider is refused the same way
  const other = await anon.get("integrations/dropbox/callback?code=abc&state=forged", { maxRedirects: 0 });
  expect([other.status(), other.headers()["location"]]).toEqual([302, expected]);
  await anon.dispose();

  const { page, ctx } = await signedIn(browser, ws.owner);
  await page.goto(forged.headers()["location"]!);
  await expect(page.getByText("Sign-in expired, try again", { exact: true })).toBeVisible();
  await expect.poll(() => new URL(page.url()).search, { message: "URL query is cleaned" }).toBe("");
  await expect(page.getByTestId("integration-google_drive")).toContainText("state-check@example.test");
  await ctx.close();
  // nothing created or modified
  expect(await integrationsOf(ws.ownerApi)).toEqual(listBefore);
  expect(await rowOf(ws.orgId, "google_drive")).toEqual(rowBefore);
  expect(await rowOf(ws.orgId, "dropbox")).toBeUndefined();
  blocked(`${OAUTH}: the first half ('start the flow and wait 11 minutes before approving') and 'the state nonce cannot be replayed (deleted on first use)' need a state issued by POST /integrations/google_drive/start, which answers 400 here because GOOGLE_CLIENT_ID/SECRET are not configured (and a real approval); the 11-minute expiry also runs on the server's own clock. Checked before this point: a forged state (Drive and Dropbox, twice) redirects 302 to /settings?section=connections&error=Sign-in%20expired%2C%20try%20again, the red notice 'Sign-in expired, try again' shows and the query is cleaned, and the planted row and the list are unchanged.`);
});

test("TC-112-09 Member cannot connect, check or disconnect", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sakif', admin 'Sajol' (who 'connected' Drive), member 'Rafi'. 'Drive connected' is a planted row (a real connect needs Google) with no usable token, so no request can reach Google. Controls: the owner's POST start answers 400 (the role gate is passed; the provider is just not configured), and the owner's POST check / DELETE on Dropbox, which is not connected, answer 404 'Not connected' without any network call.");
  const ws = await workspace(baseline.orgA.id, "Drive RBAC Co", "Sakif");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  await plantIntegration(ws.orgId, "google_drive", { email: "team-drive@example.test", name: "Team Drive", connectedById: sajol.acct.id });
  const before = await integrationsOf(ws.ownerApi);
  const row = await rowOf(ws.orgId, "google_drive");
  expect(providerOf(before, "google_drive")).toMatchObject({ status: "connected", accountEmail: "team-drive@example.test" });

  // 1: the card shows status and account but no buttons
  const { page, ctx } = await signedIn(browser, rafi.acct);
  await openSettingsSection(page, "Connections & health");
  const card = page.getByTestId("integration-google_drive");
  await expect(card.getByText("Connected", { exact: true })).toBeVisible();
  await expect(card).toContainText("team-drive@example.test");
  await expect(card).toContainText("connected by Sajol on ");
  await expect(card.getByRole("button")).toHaveCount(0);
  await expect(page.getByTestId("integration-dropbox").getByRole("button")).toHaveCount(0);
  await ctx.close();

  // 2: the three calls
  for (const [label, res] of [
    ["POST start", await rafi.api.post("integrations/google_drive/start")],
    ["POST check", await rafi.api.post("integrations/google_drive/check")],
    ["DELETE", await rafi.api.delete("integrations/google_drive")],
  ] as const) {
    expect(res.status(), label).toBe(403);
    expect(((await res.json()) as { message: string }).message, label).toBe(MESSAGE_403_ADMIN_OWNER);
  }
  expect((await rafi.api.get("integrations")).status()).toBe(200);
  // nothing changed
  expect(await integrationsOf(ws.ownerApi)).toEqual(before);
  expect(await rowOf(ws.orgId, "google_drive")).toEqual(row);

  // controls: the same three calls are not refused by the role gate for the owner
  const start = await ws.ownerApi.post("integrations/google_drive/start");
  expect(start.status()).toBe(400);
  expect(((await start.json()) as { message: string }).message).toContain("isn't set up");
  for (const res of [await ws.ownerApi.post("integrations/dropbox/check"), await ws.ownerApi.delete("integrations/dropbox")]) {
    expect(res.status()).toBe(404);
    expect(((await res.json()) as { message: string }).message).toBe("Not connected");
  }
});

test("TC-112-10 Connections are per organisation", async ({ browser, baseline, uid, caseDrift, blocked }) => {
  caseDrift("two throwaway workspaces: A (owner 'Sakif', Drive 'connected' by a planted row, because a real connect needs Google) and B (owner 'Omar', with Sakif added as admin by a DB insert - arrangement). The last clause 'connecting in org B creates a separate row (unique org+provider)' cannot be done through OAuth here, so B's connection is planted by a second DB insert for the same provider; the test then shows the two organisations' lists each carry their own account, and A's is untouched. The connect action itself is not exercised.");
  const tag = uid();
  const nameA = `Conn Tenant A ${tag}`;
  const nameB = `Conn Tenant B ${tag}`;
  const a = await workspace(baseline.orgA.id, nameA, "Sakif");
  const b = await workspace(baseline.orgA.id, nameB, "Omar");
  await addMembership(b.orgId, a.owner.id, "admin");
  const emailA = `drive-a-${tag}@example.test`;
  const emailB = `drive-b-${tag}@example.test`;
  await plantIntegration(a.orgId, "google_drive", { email: emailA, name: `Account A ${tag}`, connectedById: a.owner.id });
  const inA = await ctxFor(a.owner, a.orgId);
  const inB = await ctxFor(a.owner, b.orgId); // Sakif with org B's x-org-id header
  expect(providerOf(await integrationsOf(inA), "google_drive")).toMatchObject({ status: "connected", accountEmail: emailA, connectedBy: { id: a.owner.id } }); // control: A has it

  // 1: switch to org B and open the section
  const { page, ctx } = await signedIn(browser, a.owner);
  await switchOrg(page, nameA);
  await openSettingsSection(page, "Connections & health");
  await expect(page.getByTestId("integration-google_drive")).toContainText(emailA); // control in the UI
  const listB = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/integrations" && r.request().headers()["x-org-id"] === b.orgId);
  await switchOrg(page, nameB);
  expect((await listB).status()).toBe(200);
  for (const provider of ["google_drive", "dropbox"]) {
    const card = page.getByTestId(`integration-${provider}`);
    await expect(card.getByText("Not connected", { exact: true })).toBeVisible();
    await expect(card).not.toContainText(emailA);
  }
  await ctx.close();

  // 2: GET /api/integrations with org B's header
  const res = await inB.get("integrations");
  expect(res.status()).toBe(200);
  const text = await res.text();
  const bList = JSON.parse(text) as Awaited<ReturnType<typeof integrationsOf>>;
  for (const provider of ["google_drive", "dropbox"]) expect(providerOf(bList, provider)).toMatchObject({ status: "disconnected", accountEmail: null, accountName: null, connectedBy: null, connectedAt: null, lastCheckedAt: null, lastError: null });
  expect(text).not.toContain(emailA);
  expect(text).not.toContain(a.owner.id); // connectedBy of A's row

  // a separate row for B (planted: see the drift note)
  await plantIntegration(b.orgId, "google_drive", { email: emailB, name: `Account B ${tag}`, connectedById: b.owner.id });
  expect(providerOf(await integrationsOf(inB), "google_drive")).toMatchObject({ status: "connected", accountEmail: emailB });
  expect(providerOf(await integrationsOf(inA), "google_drive")).toMatchObject({ status: "connected", accountEmail: emailA, accountName: `Account A ${tag}` });
  const rows = await withSql((sql) => sql<{ organization_id: string }[]>`select organization_id from integrations where provider = 'google_drive' and organization_id in (${a.orgId}, ${b.orgId})`);
  expect(rows.map((r) => r.organization_id).sort()).toEqual([a.orgId, b.orgId].sort());
  blocked("third-party-oauth: connecting in org B creates a separate row - the connect action needs a live Google/Dropbox OAuth round-trip; B's row here is a DB insert. Checked before this point: org B shows Not connected for both providers (UI and API) with no org A email or connectedBy, and with a row in each org the two lists carry their own accounts.");
});

test("TC-112-11 Tokens are encrypted at rest and never returned", async ({ baseline, caseDrift, blocked }) => {
  caseDrift("a throwaway workspace (owner 'Sakif') with a planted Drive row whose token columns hold the recognisable strings 'ya29.e2e-planted-access' and '1//e2e-planted-refresh' (unsealed text the product cannot read, so nothing is ever sent anywhere).");
  const ws = await workspace(baseline.orgA.id, "Drive Secrets Co", "Sakif");
  const access = "ya29.e2e-planted-access-" + Date.now();
  const refresh = "1//e2e-planted-refresh-" + Date.now();
  await plantIntegration(ws.orgId, "google_drive", { email: "secret@example.test", name: "Secret", connectedById: ws.owner.id, accessToken: access, refreshToken: refresh });
  const list = await ws.ownerApi.get("integrations");
  const health = await ws.ownerApi.get("integrations/health");
  expect([list.status(), health.status()]).toEqual([200, 200]);
  const bodies = [await list.text(), await health.text()];
  expect(bodies[0]).toContain("secret@example.test"); // control: the planted row is in the answer
  expect(providerOf(await healthOf(ws.ownerApi).then((h) => h.providers), "google_drive").accountEmail).toBe("secret@example.test");
  for (const body of bodies) {
    expect(body).not.toContain(access);
    expect(body).not.toContain(refresh);
    expect(body).not.toMatch(/accessToken|refreshToken|access_token|refresh_token|expiresAt|expires_at|scopes|clientSecret/i);
  }
  for (const row of JSON.parse(bodies[0]!) as Record<string, unknown>[]) expect(Object.keys(row).sort()).toEqual(["accountEmail", "accountName", "configured", "connectedAt", "connectedBy", "externalId", "kind", "label", "lastCheckedAt", "lastError", "provider", "requiredEnv", "status"]);
  blocked(`${OAUTH}: the clauses 'DB columns hold sealed base64 blobs, not ya29.… tokens' and 'logs never print tokens or client secrets'. A sealed token is only written by the real OAuth callback (token exchange with Google); a planted row holds whatever the test wrote, so reading it back proves nothing about the product's encryption, and no real token ever passes through the API log. Checked before this point: GET /integrations and GET /integrations/health answer 200 with status, account, dates and lastError only - no token, expiry, scope or secret field and neither planted token string appears in either body (control: the planted account e-mail does).`);
});
