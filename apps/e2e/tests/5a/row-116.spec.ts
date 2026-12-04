import { test, expect } from "../../src/fixtures.js";
import { openSettingsSection } from "../1a/auth-helpers.js";
import { MESSAGE_403_ADMIN_OWNER, addMembership, apiCall, ctxFor, healthOf, inboxOf, integrationsOf, plantIntegration, providerOf, signedIn, switchOrg, withSql, workspace, type Notice } from "./helpers.js";

const ALERT = "Google Drive needs reconnecting";
const alertsOf = async (api: Parameters<typeof inboxOf>[0]) => (await inboxOf(api)).filter((n) => n.verb === "integration_failing");
const rowOf = async (orgId: string, provider: string) =>
  (await withSql((sql) => sql<{ status: string; last_error: string | null; last_checked_at: Date | null }[]>`select status, last_error, last_checked_at from integrations where organization_id = ${orgId} and provider = ${provider}`))[0]; // ARRANGEMENT read: compares the stored row before and after a refused call; the list API shows the same fields but not the row identity

test("TC-116-01 Health list shows each service with status and detail", async ({ browser, baseline, caseDrift, blocked }) => {
  caseDrift("a throwaway workspace (owner 'Sakif') with a planted, connected Drive row (a real connect needs Google).");
  const ws = await workspace(baseline.orgA.id, "Health List Co", "Sakif");
  await plantIntegration(ws.orgId, "google_drive", { email: "health@example.test", connectedById: ws.owner.id });
  const health = await healthOf(ws.ownerApi);
  const byId = new Map(health.services.map((s) => [s.id, s]));
  expect([...byId.keys()]).toContain("email");
  expect([...byId.keys()]).toContain("calendar");
  expect([...byId.keys()]).toContain("esign");
  for (const s of health.services) {
    expect(typeof s.label).toBe("string");
    expect(typeof s.detail).toBe("string");
    expect(s, `${s.id} has the optional lastCheckedAt key`).toHaveProperty("lastCheckedAt");
  }
  expect(byId.get("calendar")).toMatchObject({ label: "Google Calendar", detail: "Drive is connected; calendar sync is not part of this build yet", status: "not_set_up" });
  expect(byId.get("esign")!.status).toBe("not_set_up");
  const email = byId.get("email")!;

  const { page, ctx } = await signedIn(browser, ws.owner);
  await openSettingsSection(page, "Connections & health");
  const list = page.getByTestId("service-health");
  await expect(list.getByText("Integration health")).toBeVisible();
  const calendar = list.getByRole("listitem").filter({ hasText: "Google Calendar" });
  await expect(calendar).toContainText("Drive is connected; calendar sync is not part of this build yet");
  await expect(list.getByRole("listitem").filter({ hasText: "E-signature" })).toContainText("Not set up");
  await expect(list.getByRole("listitem").filter({ hasText: email.label })).toBeVisible();
  await ctx.close();
  blocked(`no-email-sink: the Email row clause (pill 'Connected', detail 'Last email succeeded · <time>') needs RESEND_API_KEY and one successful send through Resend, which has no local sink; here the Email row reads status '${email.status}' with detail '${email.detail}'. A partial check of the other rows would not count as a pass. Checked before this point: the Calendar row explains 'Drive is connected; calendar sync is not part of this build yet', the E-sign row shows 'Not set up', and every row has a label, a detail and the lastCheckedAt key (API and page).`);
});

test("TC-116-02 Manual Check now on a healthy provider", async ({ browser, baseline, caseDrift, blocked }) => {
  caseDrift("a throwaway workspace (owner 'Sakif') with a planted, connected Drive row (a real connect needs Google).");
  const ws = await workspace(baseline.orgA.id, "Health Check Co", "Sakif");
  await plantIntegration(ws.orgId, "google_drive", { email: "healthy@example.test", connectedById: ws.owner.id });
  const { page, ctx } = await signedIn(browser, ws.owner);
  await openSettingsSection(page, "Connections & health");
  const card = page.getByTestId("integration-google_drive");
  await expect(card.getByText("Connected", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Check now" })).toBeVisible(); // not clicked: see the blocked reason
  await ctx.close();
  blocked("third-party-oauth: 'Check now on a healthy provider' means the product asks Google (GET www.googleapis.com/drive/v3/about with a valid access token) and gets a 200; a valid token can only come from a real Google consent and the call would go to a real Google endpoint, which this suite must not do. So 'pill stays Connected', 'Last checked <now>' and 'lastError null' after a successful check cannot be produced. (Pressing Check now on a stack row would instead take the local 'no usable token' failure path, which is the other case, 116-03.) Checked before this point: the connected card shows a Check now button.");
});

test("TC-116-03 Revoked grant flips to Needs reconnect and alerts admins once", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sakif', admin 'Sajol', member 'Rafi'. The REVOKED GRANT cannot be made (it is done on a Google account's security page, and a real check would call Google). The grant is gone locally instead: the Drive row is planted as connected with no access or refresh token, so Check now takes the product's own 'no usable token' failure path (freshToken throws 'expired: no refresh token' before any network call). That is the same code path as a rejected grant after the error is raised: the message matches the product's /invalid_grant|expired|revoked|401/ rule, the status flips to Needs reconnect, and the admins are alerted once. Differences from the case: the card's last error reads 'expired: no refresh token' instead of 'invalid_grant…', and the notification body is that message followed by ' - open Settings › Connections to reconnect or retry.'. The scheduled sweep is not used (it is global); Check now / Retry are the per-organisation triggers the case names.");
  const ws = await workspace(baseline.orgA.id, "Health Revoked Co", "Sakif");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  await plantIntegration(ws.orgId, "google_drive", { email: "revoked@example.test", connectedById: ws.owner.id });
  const everyone = [["Sakif", ws.ownerApi], ["Sajol", sajol.api], ["Rafi", rafi.api]] as const;
  const before = new Map<string, number>();
  for (const [who, api] of everyone) {
    before.set(who, (await inboxOf(api)).length);
    expect(await alertsOf(api), `${who} starts without an alert`).toEqual([]);
  }

  const { page, ctx } = await signedIn(browser, ws.owner);
  await openSettingsSection(page, "Connections & health");
  const card = page.getByTestId("integration-google_drive");
  await expect(card.getByText("Connected", { exact: true })).toBeVisible();
  const [res] = await Promise.all([page.waitForResponse(apiCall("integrations/google_drive/check", "POST")), card.getByRole("button", { name: "Check now" }).click()]);
  expect(res.ok()).toBe(true);
  const listed = (await res.json()) as Awaited<ReturnType<typeof integrationsOf>>;
  expect(providerOf(listed, "google_drive")).toMatchObject({ status: "needs_reconnect", lastError: "expired: no refresh token" });
  expect(providerOf(listed, "google_drive").lastCheckedAt).not.toBeNull();

  // 1: status, error and buttons on the card
  await expect(card.getByText("Needs reconnect", { exact: true })).toBeVisible();
  await expect(card.getByText("Last error: expired: no refresh token", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Reconnect", exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Disconnect", exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Check now" })).toHaveCount(0);

  // 2: one notification each for the owner and the admin, none for the member
  const expectBody = "expired: no refresh token - open Settings › Connections to reconnect or retry.";
  const check = async (label: string) => {
    for (const [who, api] of [["Sakif", ws.ownerApi], ["Sajol", sajol.api]] as const) {
      const got: Notice[] = await alertsOf(api);
      expect(got, `${label}: ${who} has exactly one alert`).toHaveLength(1);
      expect(got[0]).toMatchObject({ title: ALERT, body: expectBody, entityType: "integration" });
      expect(got[0]!.body!.endsWith("open Settings › Connections to reconnect or retry.")).toBe(true);
      expect((got[0]!.data as { link?: string; provider?: string }).link).toBe("/settings?section=connections");
      expect((got[0]!.data as { provider?: string }).provider).toBe("google_drive");
      expect((await inboxOf(api)).length, `${who}: only that one row is new`).toBe(before.get(who)! + 1);
    }
    expect(await alertsOf(rafi.api), `${label}: the member gets nothing`).toEqual([]);
    expect((await inboxOf(rafi.api)).length, `${label}: Rafi's inbox is unchanged`).toBe(before.get("Rafi"));
  };
  await check("after the first check");

  // 3: Retry again: still needs reconnect, no second alert
  const [again] = await Promise.all([page.waitForResponse(apiCall("integrations/google_drive/check", "POST")), card.getByRole("button", { name: "Retry", exact: true }).click()]);
  expect(again.ok()).toBe(true);
  expect(providerOf((await again.json()) as Awaited<ReturnType<typeof integrationsOf>>, "google_drive")).toMatchObject({ status: "needs_reconnect", lastError: "expired: no refresh token" });
  await expect(card.getByText("Needs reconnect", { exact: true })).toBeVisible();
  await check("after Retry");
  await ctx.close();
});

test("TC-116-11 Member sees health but cannot check", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sakif', member 'Rafi'. The Drive row is planted as 'needs reconnect' with the last error 'Google Drive 401' so 'last errors visible' has something to show (a real failure needs Google). Controls: the owner sees the Retry / Reconnect / Disconnect buttons, and the owner's POST email/check is accepted (with no RESEND_API_KEY the product answers without any network call); the owner's check on Dropbox, which is not connected, is 404 'Not connected'.");
  const ws = await workspace(baseline.orgA.id, "Health RBAC Co", "Sakif");
  const rafi = await ws.add("member", "Rafi");
  await plantIntegration(ws.orgId, "google_drive", { status: "needs_reconnect", email: "rbac@example.test", connectedById: ws.owner.id, lastError: "Google Drive 401", checkedAt: new Date(Date.now() - 3_600_000) });
  const listBefore = await integrationsOf(ws.ownerApi);
  const healthBefore = await healthOf(ws.ownerApi);
  const rowBefore = await rowOf(ws.orgId, "google_drive");
  const email = healthBefore.services.find((s) => s.id === "email")!;

  // 1: pills, details, last errors visible; no buttons
  const { page, ctx } = await signedIn(browser, rafi.acct);
  await openSettingsSection(page, "Connections & health");
  const connections = page.getByTestId("connections");
  const card = connections.getByTestId("integration-google_drive");
  await expect(card.getByText("Needs reconnect", { exact: true })).toBeVisible();
  await expect(card).toContainText("rbac@example.test");
  await expect(card.getByText("Last error: Google Drive 401", { exact: true })).toBeVisible();
  const services = connections.getByTestId("service-health");
  const emailItem = services.getByRole("listitem").filter({ hasText: email.label });
  await expect(emailItem).toContainText(email.detail);
  await expect(emailItem.getByText("Not set up", { exact: true })).toBeVisible();
  await expect(services.getByRole("listitem")).toHaveCount(healthBefore.services.length);
  await expect(connections.getByRole("button")).toHaveCount(0); // no Check now / Retry / Reconnect / Disconnect / Connect anywhere
  await ctx.close();

  // 2: both calls refused, nothing changed
  for (const [label, path] of [["email", "integrations/email/check"], ["google_drive", "integrations/google_drive/check"]] as const) {
    const res = await rafi.api.post(path);
    expect(res.status(), label).toBe(403);
    expect(((await res.json()) as { message: string }).message, label).toBe(MESSAGE_403_ADMIN_OWNER);
  }
  expect(await integrationsOf(ws.ownerApi)).toEqual(listBefore);
  expect(await healthOf(ws.ownerApi)).toEqual(healthBefore);
  expect(await rowOf(ws.orgId, "google_drive")).toEqual(rowBefore);
  expect((await healthOf(rafi.api)).services.find((s) => s.id === "email")).toEqual(email); // the member can read the health list

  // controls
  const o = await signedIn(browser, ws.owner);
  await openSettingsSection(o.page, "Connections & health");
  const oc = o.page.getByTestId("integration-google_drive");
  for (const name of ["Retry", "Reconnect", "Disconnect"]) await expect(oc.getByRole("button", { name, exact: true })).toBeVisible();
  await o.ctx.close();
  expect((await ws.ownerApi.post("integrations/email/check")).ok()).toBe(true);
  const ghost = await ws.ownerApi.post("integrations/dropbox/check");
  expect(ghost.status()).toBe(404);
  expect(((await ghost.json()) as { message: string }).message).toBe("Not connected");
});

test("TC-116-12 Health and alerts are per organisation", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("two throwaway workspaces: A (owner 'Sakif', admin 'Mina') and B (owner 'Omar'); 'Mina is admin in both' is one fresh admin named Mina whose B membership is a DB insert (arrangement). 'Org A Drive failing' is made the way the product makes it, with Check now on a connected row that has no usable token (it flips to Needs reconnect and alerts A's admins; no call to Google: see TC-116-03), and the Drive rows are planted (a real connect needs Google). Org B's Drive row is never checked. 'A provider only connected in org A' is Dropbox, planted in A.");
  const tag = uid();
  const nameA = `Health Tenant A ${tag}`;
  const nameB = `Health Tenant B ${tag}`;
  const a = await workspace(baseline.orgA.id, nameA, "Sakif");
  const b = await workspace(baseline.orgA.id, nameB, "Omar");
  const mina = await a.add("admin", "Mina");
  await addMembership(b.orgId, mina.acct.id, "admin");
  const minaB = await ctxFor(mina.acct, b.orgId);
  await plantIntegration(a.orgId, "google_drive", { email: `drive-a-${tag}@example.test`, connectedById: a.owner.id });
  await plantIntegration(a.orgId, "dropbox", { email: `dropbox-a-${tag}@example.test`, connectedById: a.owner.id });
  await plantIntegration(b.orgId, "google_drive", { email: `drive-b-${tag}@example.test`, connectedById: b.owner.id });
  const dropboxA = await rowOf(a.orgId, "dropbox");
  const driveB = await rowOf(b.orgId, "google_drive");

  // org A's Drive fails (and A's admins are told)
  const failed = await a.ownerApi.post("integrations/google_drive/check");
  expect(failed.ok()).toBe(true);
  expect(providerOf((await failed.json()) as Awaited<ReturnType<typeof integrationsOf>>, "google_drive")).toMatchObject({ status: "needs_reconnect", lastError: "expired: no refresh token" });
  expect(await alertsOf(mina.api), "the failing alert is in org A's inbox context").toHaveLength(1);
  expect((await alertsOf(mina.api))[0]!.title).toBe(ALERT);

  // 1: org B in the UI
  const { page, ctx } = await signedIn(browser, mina.acct);
  await switchOrg(page, nameA);
  await openSettingsSection(page, "Connections & health");
  await expect(page.getByTestId("integration-google_drive").getByText("Needs reconnect", { exact: true })).toBeVisible(); // control: A shows the failure
  await expect(page.getByTestId("connections")).toContainText("Last error: expired: no refresh token");
  const listB = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/integrations" && r.request().headers()["x-org-id"] === b.orgId);
  await switchOrg(page, nameB);
  expect((await listB).status()).toBe(200);
  const drive = page.getByTestId("integration-google_drive");
  await expect(drive.getByText("Connected", { exact: true })).toBeVisible();
  await expect(drive).toContainText(`drive-b-${tag}@example.test`);
  await expect(page.getByTestId("connections")).not.toContainText("expired: no refresh token");
  await expect(page.getByTestId("connections")).not.toContainText("Last error");
  await expect(page.getByTestId("connections")).not.toContainText(`drive-a-${tag}@example.test`);
  // 2: Mina's inbox in org B (the page), and by API in both orgs
  await page.goto("/inbox");
  await expect(page.getByRole("button", { name: "Mark all read" })).toBeVisible();
  await expect(page.getByTitle("Notification settings")).toBeVisible();
  await expect(page.getByRole("complementary").getByRole("button").first()).toContainText(nameB);
  await expect(page.getByText(ALERT)).toHaveCount(0);
  // control: the same inbox page in org A holds the alert
  await switchOrg(page, nameA);
  await page.goto("/inbox");
  await expect(page.getByRole("complementary").getByRole("button").first()).toContainText(nameA);
  await expect(page.getByText(ALERT)).toHaveCount(1);
  await ctx.close();
  expect(await alertsOf(minaB), "no alert in org B").toEqual([]);
  expect(await alertsOf(mina.api), "the one alert is still in org A").toHaveLength(1);
  expect(await alertsOf(b.ownerApi), "nor for org B's owner").toEqual([]);

  // POST check in org B for a provider only connected in org A
  const ghost = await minaB.post("integrations/dropbox/check");
  expect(ghost.status()).toBe(404);
  expect(((await ghost.json()) as { message: string }).message).toBe("Not connected");
  expect(providerOf(await integrationsOf(minaB), "dropbox").status).toBe("disconnected");
  expect(await rowOf(a.orgId, "dropbox"), "org A's Dropbox row is untouched").toEqual(dropboxA);
  expect(await rowOf(b.orgId, "google_drive"), "org B's Drive row is untouched").toEqual(driveB);
  expect(providerOf(await integrationsOf(minaB), "google_drive")).toMatchObject({ status: "connected", lastError: null });
});
