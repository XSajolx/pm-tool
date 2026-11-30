import { generateKeyPairSync } from "node:crypto";
import { request } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { API_URL } from "../../src/stack-env.js";
import { PASSWORD_NEW, apiLog, apiSignIn, bearer, forgeToken, fresh, mailTo, uiSignIn, withSql } from "./auth-helpers.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const signInPath = (u: string) => new URL(u).pathname === "/api/auth/sign-in";

test("TC-79-01 Successful e-mail/password sign-in lands in workspace", async ({ page, baseline, caseDrift }) => {
  caseDrift("case says 200; POST answers 201 (NestJS default, no @HttpCode)");
  const rafi = baseline.people.rafi;
  // Hold the sign-in response for a moment so the in-flight button label can be observed.
  await page.route(signInPath as any, async (route) => {
    await sleep(800);
    await route.continue();
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await page.getByLabel("Work email").fill(rafi.email);
  await page.getByLabel("Password", { exact: true }).fill(rafi.password);
  const signInRes = page.waitForResponse((r) => signInPath(r.url()) && r.request().method() === "POST");
  const meRes = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/auth/me");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Please wait…" })).toBeVisible();
  const si = await signInRes;
  expect([200, 201]).toContain(si.status());
  const body = await si.json();
  expect(body.access_token).toBeTruthy();
  expect(body.refresh_token).toBeTruthy();
  expect((await meRes).status()).toBe(200);
  // App shell: sidebar shows the workspace (seeded as "Org A") and the role label.
  const sidebar = page.locator("aside").first();
  await expect(sidebar).toContainText("Org A");
  await expect(sidebar).toContainText("Team member");
  // Index redirects to the first list.
  await page.waitForURL((u) => u.pathname !== "/", { timeout: 15_000 });
  expect(new URL(page.url()).pathname).toMatch(/^\/(l|lists?)\//);
});

test("TC-79-02 Wrong password shows remaining-attempt countdown", async ({ page, baseline }) => {
  const u = await fresh(baseline.orgA.id, "member");
  await page.goto("/");
  await page.getByLabel("Work email").fill(u.email);
  const expected = [
    "Wrong e-mail or password. 4 attempts left before a 15-minute lock.",
    "Wrong e-mail or password. 3 attempts left before a 15-minute lock.",
    "Wrong e-mail or password. 2 attempts left before a 15-minute lock.",
    "Wrong e-mail or password. 1 attempt left before a 15-minute lock.",
  ];
  for (let i = 0; i < 4; i++) {
    await page.getByLabel("Password", { exact: true }).fill(`wrong-password-${i}`);
    const res = page.waitForResponse((r) => signInPath(r.url()));
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    expect((await res).status()).toBe(401);
    await expect(page.getByText(expected[i]!, { exact: true })).toBeVisible();
    // Verifies "sign_in_attempts.failed_count increments 1->4; locked_until null": the case names the row and no API exposes the counter.
    const [row] = await withSql((sql) => sql<{ failed_count: number; locked_until: Date | null }[]>`select failed_count, locked_until from sign_in_attempts where email = ${u.email}`);
    expect(row!.failed_count).toBe(i + 1);
    expect(row!.locked_until).toBeNull();
  }
});

test("TC-79-03 Fifth consecutive failure locks the address for 15 minutes", async ({ baseline }) => {
  const u = await fresh(baseline.orgA.id, "member");
  const secret = `never-logged-${Math.random().toString(36).slice(2)}`;
  for (let i = 0; i < 4; i++) expect((await apiSignIn(u.email, `wrong-${i}`)).status).toBe(401);
  const [pre] = await withSql((sql) => sql<{ failed_count: number }[]>`select failed_count from sign_in_attempts where email = ${u.email}`);
  expect(pre!.failed_count).toBe(4);

  const before = Date.now();
  const fifth = await apiSignIn(u.email, secret);
  expect(fifth.status).toBe(423);
  expect(fifth.body.message).toBe("Too many failed attempts. Try again in 15 minutes.");

  // Verifies "row has failed_count reset to 0 and locked_until ~ now + 15 min": named by the case, not exposed by any API (status only says locked).
  const [row] = await withSql((sql) => sql<{ failed_count: number; locked_until: Date }[]>`select failed_count, locked_until from sign_in_attempts where email = ${u.email}`);
  expect(row!.failed_count).toBe(0);
  const delta = row!.locked_until.getTime() - before;
  expect(delta).toBeGreaterThan(14.5 * 60_000);
  expect(delta).toBeLessThan(15.5 * 60_000);

  await expect.poll(() => apiLog(), { timeout: 5000 }).toContain(`locked ${u.email} for 15 min after 5 failed sign-ins`);
  expect(apiLog()).not.toContain(secret);
});

test("TC-79-04 Locked address rejects even the correct password without contacting Supabase", async ({ baseline }) => {
  const u = await fresh(baseline.orgA.id, "member");
  for (let i = 0; i < 5; i++) await apiSignIn(u.email, `wrong-${i}`);
  // Arrange: 7.5 minutes left on the lock, so "rounded up" (8) is distinguishable from the full 15.
  await withSql((sql) => sql`update sign_in_attempts set locked_until = now() + interval '450 seconds' where email = ${u.email}`);
  const statusOf = async () => (await (await (await request.newContext()).get(`${API_URL}/auth/sign-in/status`, { params: { email: u.email } })).json()) as { locked: boolean; lockedUntil: string | null };
  const lockBefore = await statusOf();
  expect(lockBefore.locked).toBe(true);

  const res = await apiSignIn(u.email, u.password);
  expect(res.status).toBe(423);
  expect(res.body.message).toBe("Too many failed attempts. Try again in 8 minutes.");
  expect(res.token).toBeUndefined();

  // No password grant reached Supabase (no API shows outbound calls; auth.users.last_sign_in_at is the stored trace the case's "no request" clause leaves): it stamps last_sign_in_at on any successful password grant, and the correct password was used.
  const [au] = await withSql((sql) => sql<{ last_sign_in_at: Date | null }[]>`select last_sign_in_at from auth.users where email = ${u.email}`);
  expect(au!.last_sign_in_at).toBeNull();
  // The lock is not extended.
  const lockAfter = await statusOf();
  expect(lockAfter.lockedUntil).toBe(lockBefore.lockedUntil);
});

test("TC-79-10 Forgot-password flow end to end", async ({ page, baseline, caseDrift }) => {
  caseDrift("case says 200; POST answers 201 (NestJS default, no @HttpCode)");
  const u = await fresh(baseline.orgA.id, "member");
  await page.goto("/");
  await page.getByRole("button", { name: "Forgot password?" }).click();
  await expect(page.getByRole("heading", { name: "Reset your password" })).toBeVisible();
  await page.getByLabel("Work email").fill(u.email);
  await page.getByRole("button", { name: "Email me a reset link" }).click();
  await expect(page.getByText("If that address has an account, a reset link is on its way. It expires in an hour.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible(); // mode returned to sign-in

  const mail = await mailTo(u.email, /reset|recover/i);
  const link = (mail.html.match(/href="([^"]+)"/g) ?? []).map((h) => h.slice(6, -1).replace(/&amp;/g, "&")).find((h) => /verify|recovery/.test(h));
  expect(link, "reset link in the e-mail").toBeTruthy();
  await page.goto(link!);
  await expect(page).toHaveURL(/\/reset-password/);
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  await expect(page.getByText(`Signed in as ${u.email}`)).toBeVisible();

  await page.getByLabel("New password").fill(PASSWORD_NEW);
  await page.getByLabel("Confirm").fill(PASSWORD_NEW);
  await page.getByRole("button", { name: "Set new password" }).click();
  await expect(page.getByText("Password updated. Taking you to your workspace…")).toBeVisible();
  const t0 = Date.now();
  await page.waitForURL((url) => url.pathname !== "/reset-password", { timeout: 5000 });
  expect(Date.now() - t0).toBeLessThan(3000); // "within ~1.2 s" plus load time

  const ok = await apiSignIn(u.email, PASSWORD_NEW);
  expect([200, 201]).toContain(ok.status);
  expect(ok.token).toBeTruthy();
  const old = await apiSignIn(u.email, u.password);
  expect(old.status).toBe(401);
});

test("TC-79-14 Forged, tampered, expired or wrong-audience JWT is rejected with a generic 401", async ({ baseline, api }) => {
  const valid = await apiSignIn(baseline.people.rafi.email, baseline.people.rafi.password);
  const [h, p, s] = valid.token!.split(".") as [string, string, string];
  const payload = JSON.parse(Buffer.from(p, "base64url").toString());
  const now = Math.floor(Date.now() / 1000);
  const strangerKey = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" }) as any;

  // Control: the same claims signed with the real key are accepted, so the rejections below are about the defect named, not a bad signature.
  const control = forgeToken({ sub: payload.sub, email: payload.email });
  expect((await (await bearer(control.token, baseline.orgA.id)).get("members")).status()).toBe(200);

  const tokens: [string, string, RegExp][] = [
    ["tampered payload", `${h}.${Buffer.from(JSON.stringify({ ...payload, email: "sakif@orbit-e2e.test" })).toString("base64url")}.${s}`, /signature/i],
    ["different key / unknown kid", forgeToken({ sub: payload.sub, email: payload.email }, { key: strangerKey, kid: "not-a-known-kid" }).token, /no applicable key|signature/i],
    ["expired", forgeToken({ sub: payload.sub, email: payload.email, iat: now - 7200, exp: now - 3600 }).token, /exp/i],
    ["aud=anon", forgeToken({ sub: payload.sub, email: payload.email, aud: "anon" }).token, /aud/i],
    ["foreign issuer", forgeToken({ sub: payload.sub, email: payload.email, iss: "https://evil.example/auth/v1" }).token, /iss/i],
  ];
  for (const [label, tok, reason] of tokens) {
    const logFrom = apiLog().length; // only text written after this request counts
    const ctx = await bearer(tok, baseline.orgA.id);
    const res = await ctx.get("members");
    const text = await res.text();
    expect(res.status(), label).toBe(401);
    expect(JSON.parse(text).message, label).toBe("Invalid or expired token");
    expect(text.toLowerCase(), `${label}: body must not carry a reason`).not.toMatch(/signature|audience|issuer|claim|jwks|kid|"exp"/);
    // The reason lives only in the API debug log.
    await expect.poll(() => apiLog().slice(logFrom), { message: `${label}: debug log line`, timeout: 5000 }).toMatch(new RegExp(`token rejected: .*(?:${reason.source})`, "i"));
    // No handler ran: a write with the same token creates nothing.
    const write = await ctx.post("spaces", { data: { name: `forged-${label.replace(/\W/g, "")}` } });
    expect(write.status(), label).toBe(401);
    await ctx.dispose();
  }
  const spacesAfter = (await (await (await api("sakif")).get("/spaces")).json()) as { name: string }[];
  expect(spacesAfter.some((x) => x.name.startsWith("forged-"))).toBe(false);

  const anon = await request.newContext({ baseURL: `${API_URL}/` });
  const none = await anon.get("members", { headers: { "x-org-id": baseline.orgA.id } });
  expect(none.status()).toBe(401);
  expect((await none.json()).message).toBe("Missing bearer token");
  await anon.dispose();
});

test("TC-79-15 Role and identity come only from the verified token + membership, never from client headers", async ({ api, baseline }) => {
  const nadia = await api("nadia");
  const spoof = { "x-org-id": baseline.orgA.id, "x-user-id": baseline.people.sakif.id, "x-role": "owner" };
  const ssoBefore = await (await (await api("sakif")).get("/auth/sso")).json();

  const inv = await nadia.get("/invitations", { headers: spoof });
  expect(inv.status()).toBe(403);
  expect((await inv.json()).message).toBe("Requires role: owner or admin");

  const sso = await nadia.patch("/auth/sso", { headers: spoof, data: { ssoDomain: "spoof.example" } });
  expect(sso.status()).toBe(403);
  expect((await sso.json()).message).toBe("Requires role: owner or admin");

  // Role really came from the membership row: nothing changed.
  const ssoAfter = await (await (await api("sakif")).get("/auth/sso")).json();
  expect(ssoAfter.ssoDomain).toBe(ssoBefore.ssoDomain);
});

test("TC-79-16 Valid token cannot act in a workspace the user is not a member of", async ({ baseline }) => {
  const rafi = baseline.people.rafi;
  const token = (await apiSignIn(rafi.email, rafi.password)).token!;
  const orgB = await (await bearer(token, baseline.orgB.id)).get("members");
  const random = await (await bearer(token, "3f0c8c1e-6a52-4f55-9c1d-0a7a6a1b2c3d")).get("members");
  const none = await (await bearer(token)).get("members");
  expect(orgB.status()).toBe(403);
  expect(random.status()).toBe(403);
  const [a, b] = [await orgB.json(), await random.json()];
  expect(a.message).toBe("Not a member of this organization");
  expect(b).toEqual(a);
  expect(none.status()).toBe(400);
  expect((await none.json()).message).toBe("Missing x-org-id header");
});
