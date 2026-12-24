import { test, expect } from "../../src/fixtures.js";
import { WEB_URL, stackEnv } from "../../src/stack-env.js";
import { apiSignIn, bearer, enrolTotp, fresh, newWorkspace, openSettingsSection, tokenFor, totp, uiSignIn, withSql } from "./auth-helpers.js";
import { request, type Page } from "@playwright/test";

const BACKUP_CODE = /^[0-9a-f]{5}-[0-9a-f]{5}$/;
const mfaPath = (suffix: string) => (u: string) => new URL(u).pathname === `/api/auth/${suffix}`;

/** Access token of the session the page holds (supabase-js keeps it in localStorage). */
const pageToken = (page: Page) =>
  page.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => /^sb-.*-auth-token$/.test(x))!;
    return (JSON.parse(localStorage.getItem(k)!) as { access_token: string }).access_token;
  });

/** users.mfa_enrolled_at as the product exposes it: GET /auth/mfa .enrolled (exempt from the 2FA gate, so an aal1 token works). */
const isEnrolled = async (u: { id: string; email: string; password: string }) => (await (await bearer(await tokenFor(u))).get("auth/mfa").then((r) => r.json())).enrolled as boolean;

/** Fresh admin who is already enrolled (the case's "Sajol enrolled"). */
async function enrolledAdmin(orgId: string) {
  const u = await fresh(orgId, "admin");
  const mfa = await enrolTotp(u);
  return { ...u, ...mfa };
}

test("TC-81-01 Enrol TOTP from Settings and receive ten backup codes", async ({ page, baseline, caseDrift }) => {
  caseDrift("case says 200; POST answers 201 (NestJS default, no @HttpCode)");
  const u = await fresh(baseline.orgA.id, "admin");
  await uiSignIn(page, u.email, u.password);
  await openSettingsSection(page, "Security & 2FA");
  await expect(page.getByText("Two-factor authentication is off.")).toBeVisible();
  await page.getByRole("button", { name: "Set up authenticator app" }).click();
  await expect(page.getByAltText("Authenticator QR code")).toBeVisible();
  const secret = (await page.locator("code.select-all").innerText()).trim();
  expect(secret).toMatch(/^[A-Z2-7]{16,}$/);

  await page.getByPlaceholder("123 456").fill(totp(secret));
  const enrolled = page.waitForResponse((r) => mfaPath("mfa/enrolled")(r.url()));
  await page.getByRole("button", { name: "Turn on 2FA" }).click();
  const res = await enrolled;
  expect([200, 201]).toContain(res.status());
  const body = await res.json();
  expect(body.codes).toHaveLength(10);
  for (const c of body.codes) expect(c).toMatch(BACKUP_CODE);
  expect(body.left).toBe(10);
  expect(await isEnrolled(u)).toBe(true); // users.mfa_enrolled_at set

  await expect(page.getByText("Two-factor authentication is on.", { exact: true })).toBeVisible();
  for (const c of body.codes) await expect(page.getByText(c, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "I've saved them" }).click();
  await expect(page.getByText("✓ Two-factor authentication is on. 10 backup codes left.")).toBeVisible();
  await expect(page.getByRole("button", { name: "New backup codes" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Turn off 2FA" })).toBeVisible();
});

test("TC-81-02 Enrolled user must pass the Two-factor check on every new sign-in", async ({ page, baseline }) => {
  const u = await enrolledAdmin(baseline.orgA.id);
  await uiSignIn(page, u.email, u.password);
  await expect(page.getByRole("heading", { name: "Two-factor check" })).toBeVisible();
  await expect(page.getByText(`Enter the 6-digit code from your authenticator app for ${u.email}.`)).toBeVisible();
  await expect(page.locator("aside")).toHaveCount(0); // no sidebar, no data

  await page.getByPlaceholder("123 456").fill(totp(u.secret));
  const me = page.waitForResponse((r) => mfaPath("me")(r.url()) && r.status() === 200);
  await page.getByRole("button", { name: "Continue" }).click();
  expect((await (await me).json()).mfa.verified).toBe(true);
  await expect(page.locator("aside").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Two-factor check" })).toHaveCount(0);
});

test("TC-81-03 Wrong TOTP code keeps the gate closed", async ({ page, baseline }) => {
  const u = await enrolledAdmin(baseline.orgA.id);
  await uiSignIn(page, u.email, u.password);
  await expect(page.getByRole("heading", { name: "Two-factor check" })).toBeVisible();
  const box = page.getByPlaceholder("123 456");
  const error = page.locator("p.text-red-700");

  await box.fill("000000");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(error).toHaveText(/invalid totp code/i);
  await expect(page.getByRole("heading", { name: "Two-factor check" })).toBeVisible();

  await box.fill(totp(u.secret, Date.now() - 5 * 60_000));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(error).toHaveText(/invalid totp code/i);
  await expect(page.getByRole("heading", { name: "Two-factor check" })).toBeVisible();

  const gated = await (await bearer(await pageToken(page), baseline.orgA.id)).get("members");
  expect(gated.status()).toBe(401);
  expect((await gated.json()).code).toBe("mfa_required");
});

test("TC-81-04 First-factor-only (aal1) token is blocked from every org-scoped route", async ({ baseline, api, uid, caseDrift }) => {
  caseDrift("The case names GET /api/invoices; the invoice list lives at GET /api/finance/invoices (there is no /api/invoices route, it would 404 before any guard runs). I used /api/finance/invoices; the expectation (401 mfa_required, no handler runs) is unchanged.");
  const u = await enrolledAdmin(baseline.orgA.id);
  const aal1 = await tokenFor(u);
  const ctx = await bearer(aal1, baseline.orgA.id);
  const spaceName = `mfa-blocked-${uid()}`;
  const calls = [
    await ctx.get("members"),
    await ctx.get("spaces"),
    await ctx.post("spaces", { data: { name: spaceName } }),
    await ctx.get("finance/invoices"),
  ];
  for (const res of calls) {
    expect(res.status()).toBe(401);
    expect(await res.json()).toMatchObject({ code: "mfa_required", message: "Enter your two-factor code to continue" });
  }
  // POST /spaces never ran.
  const spaces = (await (await (await api("sakif")).get("/spaces")).json()) as { name: string }[];
  expect(spaces.map((s) => s.name)).not.toContain(spaceName);

  expect((await ctx.get("auth/me")).status()).toBe(200);
  expect((await ctx.get("auth/mfa")).status()).toBe(200);
});

test("TC-81-05 Backup code verifies the session for 12 hours", async ({ page, baseline, caseDrift }) => {
  caseDrift("case says 200; POST answers 201 (NestJS default, no @HttpCode)");
  const u = await enrolledAdmin(baseline.orgA.id);
  await uiSignIn(page, u.email, u.password);
  await expect(page.getByRole("heading", { name: "Two-factor check" })).toBeVisible();
  await page.getByRole("button", { name: "Use a backup code" }).click();
  await page.getByPlaceholder("xxxxx-xxxxx").fill(u.codes[0]!);
  const used = page.waitForResponse((r) => mfaPath("mfa/backup/use")(r.url()));
  const before = Date.now();
  await page.getByRole("button", { name: "Continue" }).click();
  const res = await used;
  expect([200, 201]).toContain(res.status());
  expect(await res.json()).toEqual({ verified: true, left: 9 });
  await expect(page.locator("aside").first()).toBeVisible();

  await page.reload();
  await expect(page.locator("aside").first()).toBeVisible(); // same session still verified after refresh
  await expect(page.getByRole("heading", { name: "Two-factor check" })).toHaveCount(0);

  const claims = JSON.parse(Buffer.from((await pageToken(page)).split(".")[1]!, "base64url").toString());
  // Verifies "row in mfa_backup_sessions with expires_at ~ now+12h" and "used code has used_at set": named by the case, no API exposes either.
  const [sess] = await withSql((sql) => sql<{ session_id: string; expires_at: Date }[]>`select session_id, expires_at from mfa_backup_sessions where user_id = ${u.id}`);
  expect(sess!.session_id).toBe(claims.session_id);
  const hours = (sess!.expires_at.getTime() - before) / 3_600_000;
  expect(hours).toBeGreaterThan(11.9);
  expect(hours).toBeLessThan(12.1);
  const codes = await withSql((sql) => sql<{ used_at: Date | null }[]>`select used_at from mfa_backup_codes where user_id = ${u.id}`);
  expect(codes.filter((c) => c.used_at)).toHaveLength(1);
  expect(codes).toHaveLength(10);

  await openSettingsSection(page, "Security & 2FA");
  await expect(page.getByText("✓ Two-factor authentication is on. 9 backup codes left.")).toBeVisible();
});

test("TC-81-06 Backup code cannot be replayed", async ({ browser, baseline }) => {
  const u = await enrolledAdmin(baseline.orgA.id);
  // Precondition: the code was already used (first session).
  const first = await bearer(await tokenFor(u));
  const used = await first.post("auth/mfa/backup/use", { data: { code: u.codes[0] } });
  expect(used.status()).toBeLessThan(300);
  const leftBefore = (await (await first.get("auth/mfa")).json()).backupCodesLeft;
  expect(leftBefore).toBe(9);

  // Second browser, new aal1 session.
  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, u.email, u.password);
  await expect(page.getByRole("heading", { name: "Two-factor check" })).toBeVisible();
  await page.getByRole("button", { name: "Use a backup code" }).click();
  await page.getByPlaceholder("xxxxx-xxxxx").fill(u.codes[0]!);
  const res = page.waitForResponse((r) => mfaPath("mfa/backup/use")(r.url()));
  await page.getByRole("button", { name: "Continue" }).click();
  const r = await res;
  expect(r.status()).toBe(403);
  expect((await r.json()).message).toBe("That backup code isn't valid (or was already used)");
  await expect(page.getByText("That backup code isn't valid (or was already used)")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Two-factor check" })).toBeVisible(); // still gated
  const gated = await (await bearer(await pageToken(page), baseline.orgA.id)).get("members");
  expect(gated.status()).toBe(401);
  expect((await (await first.get("auth/mfa")).json()).backupCodesLeft).toBe(leftBefore);
  await ctx.close();
});

test("TC-81-10 Disabling 2FA requires a verified session", async ({ page, baseline }) => {
  const u = await enrolledAdmin(baseline.orgA.id);
  const aal1 = await bearer(await tokenFor(u));
  const denied = await aal1.delete("auth/mfa");
  expect(denied.status()).toBe(403);
  expect((await denied.json()).message).toBe("Verify your second factor first");
  expect(await isEnrolled(u)).toBe(true); // mfa_enrolled_at unchanged

  await uiSignIn(page, u.email, u.password);
  await page.getByPlaceholder("123 456").fill(totp(u.secret));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.locator("aside").first()).toBeVisible();
  await openSettingsSection(page, "Security & 2FA");
  const del = page.waitForResponse((r) => mfaPath("mfa")(r.url()) && r.request().method() === "DELETE");
  await page.getByRole("button", { name: "Turn off 2FA" }).click();
  const r = await del;
  expect(r.status()).toBe(200);
  expect(await r.json()).toEqual({ enrolled: false });
  await expect(page.getByText("Two-factor authentication is off.")).toBeVisible();

  expect(await isEnrolled(u)).toBe(false);
  // Factors unenrolled in Supabase: Supabase's own /user endpoint lists none.
  const sess = await apiSignIn(u.email, u.password);
  const sb = await request.newContext();
  const sbUser = await sb.get(`${stackEnv().SUPABASE_URL}/auth/v1/user`, { headers: { apikey: stackEnv().SUPABASE_ANON_KEY, authorization: `Bearer ${sess.token}` } });
  expect(((await sbUser.json()) as { factors?: unknown[] }).factors ?? []).toHaveLength(0);
  await sb.dispose();
  // Verifies "mfa_backup_codes and mfa_backup_sessions rows deleted": named by the case; no API exposes the sessions table.
  expect(await withSql((sql) => sql`select 1 from mfa_backup_codes where user_id = ${u.id}`)).toHaveLength(0);
  expect(await withSql((sql) => sql`select 1 from mfa_backup_sessions where user_id = ${u.id}`)).toHaveLength(0);
});

test("TC-81-13 Workspace policy forces enrolment for the selected role", async ({ browser, baseline }) => {
  // A throwaway workspace: ticking 'admin' on Org A would lock every baseline admin out of the rest of the run.
  const ws = await newWorkspace(baseline.orgA.id, "Policy Co");
  const admin = await fresh(ws.orgId, "admin");
  const member = await fresh(ws.orgId, "member");
  const adminToken = await tokenFor(admin);

  const ownerCtx = await browser.newContext({ baseURL: WEB_URL });
  const ownerPage = await ownerCtx.newPage();
  await uiSignIn(ownerPage, ws.owner.email, ws.owner.password);
  await openSettingsSection(ownerPage, "Security & 2FA");
  const policy = ownerPage.waitForResponse((r) => mfaPath("mfa/policy")(r.url()) && r.request().method() === "PATCH");
  await ownerPage.getByRole("checkbox", { name: "admin" }).click(); // controlled input: it ticks once the PATCH has answered
  const pr = await policy;
  expect(pr.status()).toBe(200);
  expect(pr.request().postDataJSON()).toEqual({ roles: ["admin"] });
  await expect(ownerPage.getByRole("checkbox", { name: "admin" })).toBeChecked();
  await ownerCtx.close();

  const blocked = await (await bearer(adminToken, ws.orgId)).get("members");
  expect(blocked.status()).toBe(403);
  expect(await blocked.json()).toMatchObject({ code: "mfa_enrollment_required", message: "This workspace requires two-factor authentication for your role" });

  const adminCtx = await browser.newContext({ baseURL: WEB_URL });
  const adminPage = await adminCtx.newPage();
  await uiSignIn(adminPage, admin.email, admin.password);
  await expect(adminPage.getByRole("heading", { name: "Set up two-factor authentication" })).toBeVisible();
  await expect(adminPage.getByText("Your workspace requires it for your role.")).toBeVisible();
  await adminPage.reload();
  await expect(adminPage.getByRole("heading", { name: "Set up two-factor authentication" })).toBeVisible();
  await adminCtx.close();

  const memberCtx = await browser.newContext({ baseURL: WEB_URL });
  const memberPage = await memberCtx.newPage();
  await uiSignIn(memberPage, member.email, member.password);
  await expect(memberPage.locator("aside").first()).toBeVisible();
  await expect(memberPage.getByRole("heading", { name: "Set up two-factor authentication" })).toHaveCount(0);
  expect((await (await bearer(await tokenFor(member), ws.orgId)).get("members")).status()).toBe(200);
  await memberCtx.close();
});

test("TC-81-14 Only owner/admin can change the 2FA policy", async ({ as, api }) => {
  const page = await as("rafi");
  await page.goto("/");
  await openSettingsSection(page, "Security & 2FA");
  await expect(page.getByText("People in these roles must set up 2FA before they can use the workspace.")).toBeVisible();
  for (const role of ["owner", "admin", "member", "guest"]) await expect(page.getByRole("checkbox", { name: role, exact: true })).toBeDisabled();

  const denied = await (await api("rafi")).patch("/auth/mfa/policy", { data: { roles: ["owner"] } });
  expect(denied.status()).toBe(403);
  expect((await denied.json()).message).toBe("Requires role: owner or admin");

  const read = await (await api("nadia")).get("/auth/mfa/policy");
  expect(read.status()).toBe(200);
  expect(Array.isArray((await read.json()).mfaRequiredRoles)).toBe(true);
});

test("TC-81-16 2FA policy is per workspace", async ({ page, baseline }) => {
  const strict = await newWorkspace(baseline.orgA.id, "Strict Co");
  const dotbox = await newWorkspace(baseline.orgA.id, "Dotbox Co");
  const setPolicy = await (await bearer(await tokenFor(strict.owner), strict.orgId)).patch("auth/mfa/policy", { data: { roles: ["admin"] } });
  expect(setPolicy.status()).toBe(200);

  // Admin in both workspaces, not enrolled.
  const u = await fresh(dotbox.orgId, "admin");
  await withSql((sql) => sql`insert into memberships (organization_id, user_id, role) values (${strict.orgId}, ${u.id}, 'admin')`);
  const token = await tokenFor(u);

  const inDotbox = await (await bearer(token, dotbox.orgId)).get("members");
  expect(inDotbox.status()).toBe(200);
  const inStrict = await (await bearer(token, strict.orgId)).get("members");
  expect(inStrict.status()).toBe(403);
  expect((await inStrict.json()).code).toBe("mfa_enrollment_required");

  const me = (await (await (await bearer(token)).get("auth/me")).json()) as { memberships: { organizationId: string; mfaRequired: boolean }[] };
  expect(me.memberships.find((m) => m.organizationId === strict.orgId)?.mfaRequired).toBe(true);
  expect(me.memberships.find((m) => m.organizationId === dotbox.orgId)?.mfaRequired).toBe(false);

  // Web: start in Dotbox (works), switch to Strict Co (enrol gate).
  await page.addInitScript((id) => localStorage.setItem("pm:activeOrgId", id), dotbox.orgId);
  await uiSignIn(page, u.email, u.password);
  const aside = page.locator("aside").first();
  await expect(aside).toContainText("Dotbox Co");
  await expect(page.getByRole("heading", { name: "Set up two-factor authentication" })).toHaveCount(0);
  await aside.getByRole("button", { name: /Dotbox Co/ }).click();
  await page.getByRole("button", { name: /Strict Co/ }).click();
  await expect(page.getByRole("heading", { name: "Set up two-factor authentication" })).toBeVisible();
  await expect(page.getByText("Your workspace requires it for your role.")).toBeVisible();
});
