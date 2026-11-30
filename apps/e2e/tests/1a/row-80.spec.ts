import { test, expect } from "../../src/fixtures.js";
import { WEB_URL } from "../../src/stack-env.js";
import { bearer, forgeToken, fresh, injectSession, newWorkspace, openSettingsSection, subjectOf, tokenFor, uiSignIn } from "./auth-helpers.js";

const GOOGLE = { provider: "google", providers: ["google"] };

test("TC-80-01 Owner sets the Google Workspace domain", async ({ page, baseline }) => {
  // Throwaway workspace (its owner plays Sakif): Org A's ssoDomain is read by other tests running in parallel.
  const ws = await newWorkspace(baseline.orgA.id, "SSO Owner Co");
  const sakif = await bearer(await tokenFor(ws.owner), ws.orgId);
  {
    await uiSignIn(page, ws.owner.email, ws.owner.password);
    await openSettingsSection(page, "Sign-in & SSO");
    const input = page.getByLabel("Google Workspace domain");
    await expect(input).toHaveValue("");
    await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0); // only once the value differs
    await input.fill("4s.digital");
    const save = page.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeVisible();
    const res = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/auth/sso" && r.request().method() === "PATCH");
    await save.click();
    const r = await res;
    expect(r.status()).toBe(200);
    const body = await r.json();
    expect(body.ssoDomain).toBe("4s.digital");
    expect(body).toHaveProperty("googleProviderHint");
    await expect(input).toHaveValue("4s.digital");
    await expect(save).toHaveCount(0);
    expect((await (await sakif.get("auth/sso")).json()).ssoDomain).toBe("4s.digital"); // persisted on the organization
  }
});

test("TC-80-05 Google sign-in on the configured domain auto-joins as Team member", async ({ blocked }) => {
  blocked("third-party-oauth: needs a real Google account chooser and the redirect back from Google ('Redirect returns to the app origin'); a forged Google-provider token cannot exercise that clause");
});

test("TC-80-06 Password sign-up with a matching-domain address never auto-joins", async ({ page, baseline }) => {
  const ws = await newWorkspace(baseline.orgA.id, "SSO Strict Co");
  const ownerToken = await tokenFor(ws.owner);
  const owner = await bearer(ownerToken, ws.orgId);
  expect((await owner.patch("auth/sso", { data: { ssoDomain: "4s.digital" } })).status()).toBe(200);

  const email = `stranger-${Math.random().toString(36).slice(2, 8)}@4s.digital`;
  await page.goto("/");
  await page.getByRole("button", { name: "Create an account" }).click();
  await page.getByLabel("Full name").fill("Stranger Danger");
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill("Sup3r-secret-pw");
  await page.getByRole("button", { name: "Create account" }).click();

  // Signed in (e-mail confirmation is off locally) but belongs to nothing: CreateOrgPage.
  await expect(page.getByRole("heading", { name: "Create your workspace" })).toBeVisible();
  const token = await page.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => /^sb-.*-auth-token$/.test(x))!;
    return (JSON.parse(localStorage.getItem(k)!) as { access_token: string }).access_token;
  });
  const me = await (await bearer(token)).get("auth/me");
  expect(me.status()).toBe(200);
  const body = await me.json();
  expect(body.memberships).toEqual([]);
  const claims = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString());
  expect(claims.app_metadata.provider).toBe("email");

  const people = (await (await owner.get("members?includeDeactivated=true")).json()) as { email: string }[];
  expect(people.map((p) => p.email)).not.toContain(email);
});

test("TC-80-07 Look-alike and sub-domains do not match", async ({ browser, baseline }) => {
  // A Google claim cannot be produced locally, so it is simulated: tokens carrying app_metadata.provider='google' signed with the local stack's own key.
  const ws = await newWorkspace(baseline.orgA.id, "SSO Lookalike Co");
  const owner = await bearer(await tokenFor(ws.owner), ws.orgId);
  expect((await owner.patch("auth/sso", { data: { ssoDomain: "4s.digital" } })).status()).toBe(200);

  const tag = Math.random().toString(36).slice(2, 8);
  const lookalikes = [`x${tag}@4s.digital.evil.com`, `x${tag}@evil-4s.digital`, `x${tag}@mail.4s.digital`, `x${tag}@4sdigital.com`];
  for (const email of lookalikes) {
    const { token, payload } = forgeToken({ email, app_metadata: GOOGLE, user_metadata: { name: "Look Alike" } });
    const me = await (await bearer(token)).get("auth/me");
    expect(me.status(), email).toBe(200);
    expect((await me.json()).memberships, email).toEqual([]);

    const ctx = await browser.newContext({ baseURL: WEB_URL });
    const p = await ctx.newPage();
    await injectSession(p, token, payload);
    await p.goto("/");
    await expect(p.getByRole("heading", { name: "Create your workspace" }), email).toBeVisible();
    await ctx.close();
  }
  const people = (await (await owner.get("members?includeDeactivated=true")).json()) as { email: string }[];
  for (const email of lookalikes) expect(people.map((x) => x.email)).not.toContain(email);

  // Control: the exact domain, same simulation, does join (so the test above is not vacuous).
  const real = forgeToken({ email: `x${tag}@4s.digital`, app_metadata: GOOGLE });
  const joined = await (await bearer(real.token)).get("auth/me");
  const memberships = (await joined.json()).memberships as { organizationId: string; role: string }[];
  expect(memberships.find((m) => m.organizationId === ws.orgId)?.role).toBe("member");
});

test("TC-80-09 Deactivated member is not re-joined by SSO", async ({ page, baseline }) => {
  // Google sign-in is simulated with a Google-provider token for the real account (see TC-80-07).
  const ws = await newWorkspace(baseline.orgA.id, "SSO Offboard Co");
  const owner = await bearer(await tokenFor(ws.owner), ws.orgId);
  const rafi = await fresh(ws.orgId, "member");
  const domain = rafi.email.split("@")[1]!;
  expect((await owner.patch("auth/sso", { data: { ssoDomain: domain } })).status()).toBe(200);
  const deact = await owner.post(`members/${rafi.id}/deactivate`, { data: {} });
  expect(deact.status()).toBeLessThan(300);

  const { token, payload } = forgeToken({ sub: await subjectOf(rafi.id), email: rafi.email, app_metadata: GOOGLE });
  const api = await bearer(token, ws.orgId);
  const me = await (await bearer(token)).get("auth/me");
  expect(me.status()).toBe(200);
  const memberships = (await me.json()).memberships as { organizationId: string; accessEnded: boolean; role: string }[];
  const mine = memberships.filter((m) => m.organizationId === ws.orgId);
  expect(mine).toHaveLength(1); // not re-joined as a second row, and not removed
  expect(mine[0]!.accessEnded).toBe(true);
  expect(mine[0]!.role).toBe("member");

  const scoped = await api.get("members");
  expect(scoped.status()).toBe(403);
  expect((await scoped.json()).code).toBe("access_ended");

  await injectSession(page, token, payload);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Your access to SSO Offboard Co has ended" })).toBeVisible();
  // Still deactivated (not re-joined): the People list says so.
  const people = (await (await owner.get("members?includeDeactivated=true")).json()) as { id: string; accessEnded: boolean }[];
  expect(people.find((m) => m.id === rafi.id)?.accessEnded).toBe(true);
});

test("TC-80-11 Member and guest cannot change the SSO domain", async ({ as, api }) => {
  const page = await as("rafi");
  await page.goto("/");
  await openSettingsSection(page, "Sign-in & SSO");
  await expect(page.getByText("You can view these settings. Only owners and admins can change them.")).toBeVisible();
  await expect(page.getByLabel("Google Workspace domain")).toBeDisabled();

  const rafi = await api("rafi");
  const nadia = await api("nadia");
  for (const who of [rafi, nadia]) {
    const res = await who.patch("/auth/sso", { data: { ssoDomain: "rafi.example" } });
    expect(res.status()).toBe(403);
    expect((await res.json()).message).toBe("Requires role: owner or admin");
  }
  const read = await rafi.get("/auth/sso");
  expect(read.status()).toBe(200);
  expect((await read.json()).ssoDomain).not.toBe("rafi.example");
});

test("TC-80-12 Admin of one workspace cannot set another workspace's domain", async ({ api, baseline }) => {
  const sajol = await api("sajol");
  const res = await sajol.patch("/auth/sso", { headers: { "x-org-id": baseline.orgB.id }, data: { ssoDomain: "4s.digital" } });
  expect(res.status()).toBe(403);
  expect((await res.json()).message).toBe("Not a member of this organization");
  const orgB = await (await api("omar")).get("/auth/sso");
  expect((await orgB.json()).ssoDomain).toBeNull();
});
