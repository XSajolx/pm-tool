/**
 * Shared helpers for the row 79-82 (auth, SSO, 2FA, roles) specs. Not a spec file.
 * Everything here talks to the LOCAL stack only (stackEnv refuses anything that is not loopback).
 */
import { createHmac, createPrivateKey, randomUUID, sign as cryptoSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { expect, request, type APIRequestContext, type Page } from "@playwright/test";
import { freshUser, type OrgRole, type SeedEnv } from "../../src/seed.js";
import { API_URL, E2E_DIR, stackEnv } from "../../src/stack-env.js";

export const API_LOG = join(E2E_DIR, ".api-run", "api.log");
export const PASSWORD_NEW = "Str0ngPassw0rd!";

export function seedEnv(): SeedEnv {
  const e = stackEnv();
  return { SUPABASE_URL: e.SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: e.SUPABASE_SERVICE_ROLE_KEY, DATABASE_URL: e.DATABASE_URL, API_URL };
}

/**
 * Local Postgres. Allowed to ARRANGE preconditions, and to VERIFY a clause only when the case's expected text itself names stored state
 * (a table/column/row) that no API or UI exposes. Anything the product exposes is verified through the API/UI, never here.
 */
export async function withSql<T>(fn: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(stackEnv().DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
}

export type Account = { id: string; email: string; password: string };

export const fresh = (orgId: string, role: OrgRole): Promise<Account> => freshUser(seedEnv(), orgId, role);

/** Real sign-in through POST /auth/sign-in. */
export async function apiSignIn(email: string, password: string) {
  const ctx = await request.newContext();
  try {
    const res = await ctx.post(`${API_URL}/auth/sign-in`, { data: { email, password } });
    const text = await res.text();
    let body: any = {};
    try {
      body = JSON.parse(text);
    } catch {
      /* not json */
    }
    return { status: res.status(), body, token: body.access_token as string | undefined, refresh: body.refresh_token as string | undefined };
  } finally {
    await ctx.dispose();
  }
}

/** GET /auth/sign-in/status: is the address locked, and until when. */
export async function signInStatus(email: string): Promise<{ locked: boolean; lockedUntil: string | null }> {
  const ctx = await request.newContext();
  try {
    return (await (await ctx.get(`${API_URL}/auth/sign-in/status`, { params: { email } })).json()) as { locked: boolean; lockedUntil: string | null };
  } finally {
    await ctx.dispose();
  }
}

/** last_sign_in_at of a Supabase account, read through the local Supabase admin API (service-role key, local stack only). */
export async function supabaseLastSignIn(authId: string): Promise<string | null> {
  const env = stackEnv();
  const ctx = await request.newContext();
  try {
    const res = await ctx.get(`${env.SUPABASE_URL}/auth/v1/admin/users/${authId}`, { headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` } });
    return ((await res.json()) as { last_sign_in_at?: string | null }).last_sign_in_at ?? null;
  } finally {
    await ctx.dispose();
  }
}

export async function tokenFor(a: Account): Promise<string> {
  const r = await apiSignIn(a.email, a.password);
  if (!r.token) throw new Error(`sign-in failed for a fresh account (HTTP ${r.status})`);
  return r.token;
}

/** API context with an explicit bearer token and (optionally) x-org-id. Paths are relative, no leading slash. */
export async function bearer(token: string, orgId?: string, extra: Record<string, string> = {}): Promise<APIRequestContext> {
  return request.newContext({ baseURL: `${API_URL}/`, extraHTTPHeaders: { authorization: `Bearer ${token}`, ...(orgId ? { "x-org-id": orgId } : {}), ...extra } });
}

/** A new workspace owned by a throwaway user (Org A membership removed so the owner belongs to this workspace only). */
export async function newWorkspace(orgAId: string, name = "Throwaway Workspace") {
  const owner = await fresh(orgAId, "member");
  await withSql((sql) => sql`delete from memberships where user_id = ${owner.id} and organization_id = ${orgAId}`);
  const token = await tokenFor(owner);
  const ctx = await bearer(token);
  const res = await ctx.post("auth/organizations", { data: { name } });
  if (res.status() >= 300) throw new Error(`create workspace failed: HTTP ${res.status()}`);
  const org = (await res.json()) as { id: string };
  await ctx.dispose();
  return { orgId: org.id, owner };
}

export async function rename(userId: string, name: string) {
  await withSql((sql) => sql`update users set name = ${name} where id = ${userId}`);
}

/** Sign in through the real form. Resolves once the form is gone (shell, 2FA gate or create-workspace page). */
export async function uiSignIn(page: Page, email: string, password: string) {
  await page.goto("/");
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByLabel("Work email").waitFor({ state: "detached", timeout: 30_000 });
}

export async function openSettingsSection(page: Page, label: string) {
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(`^${label}`) }).click();
}

/* ---------------- TOTP (RFC 6238: HMAC-SHA1, 6 digits, 30 s step; what Supabase Auth issues) ---------------- */

function base32Decode(s: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of s.replace(/=+$/, "").replace(/\s/g, "").toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

export function totp(secret: string, atMs = Date.now()): string {
  const counter = Math.floor(atMs / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", base32Decode(secret)).update(buf).digest();
  const off = h[h.length - 1]! & 0xf;
  const n = ((h[off]! & 0x7f) << 24) | (h[off + 1]! << 16) | (h[off + 2]! << 8) | h[off + 3]!;
  return String(n % 1_000_000).padStart(6, "0");
}

/** Enrol a TOTP factor straight against Supabase Auth + the API (precondition arrangement for "Sajol enrolled"). */
export async function enrolTotp(a: Account): Promise<{ secret: string; codes: string[]; lastCode: string }> {
  const env = stackEnv();
  const ctx = await request.newContext();
  try {
    const s = await apiSignIn(a.email, a.password);
    const h = { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${s.token}`, "content-type": "application/json" };
    const base = `${env.SUPABASE_URL}/auth/v1/factors`;
    const enr = await ctx.post(base, { headers: h, data: { factor_type: "totp", friendly_name: `e2e-${Date.now()}` } });
    if (!enr.ok()) throw new Error(`mfa enrol failed: HTTP ${enr.status()} ${await enr.text()}`);
    const f = (await enr.json()) as { id: string; totp: { secret: string } };
    const ch = (await (await ctx.post(`${base}/${f.id}/challenge`, { headers: h, data: {} })).json()) as { id: string };
    const code = totp(f.totp.secret);
    const ver = await ctx.post(`${base}/${f.id}/verify`, { headers: h, data: { challenge_id: ch.id, code } });
    if (!ver.ok()) throw new Error(`mfa verify failed: HTTP ${ver.status()} ${await ver.text()}`);
    const aal2 = ((await ver.json()) as { access_token: string }).access_token;
    const done = await ctx.post(`${API_URL}/auth/mfa/enrolled`, { headers: { authorization: `Bearer ${aal2}` } });
    if (!done.ok()) throw new Error(`POST /auth/mfa/enrolled failed: HTTP ${done.status()}`);
    const { codes } = (await done.json()) as { codes: string[] };
    return { secret: f.totp.secret, codes, lastCode: code };
  } finally {
    await ctx.dispose();
  }
}

/* ---------------- local mail catcher (Mailpit, MAIL_URL) ---------------- */

export async function mailTo(email: string, subjectLike: RegExp, timeoutMs = 20_000): Promise<{ text: string; html: string; subject: string }> {
  const base = stackEnv().MAIL_URL;
  const ctx = await request.newContext();
  try {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const list = (await (await ctx.get(`${base}/api/v1/search`, { params: { query: `to:${email}` } })).json()) as { messages?: { ID: string; Subject: string }[] };
      const hit = list.messages?.find((m) => subjectLike.test(m.Subject));
      if (hit) {
        const msg = (await (await ctx.get(`${base}/api/v1/message/${hit.ID}`)).json()) as { Text: string; HTML: string; Subject: string };
        return { text: msg.Text, html: msg.HTML, subject: msg.Subject };
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`no e-mail to ${email} matching ${subjectLike} within ${timeoutMs} ms`);
  } finally {
    await ctx.dispose();
  }
}

/* ---------------- forged tokens (signed with the LOCAL stack's throwaway signing key) ---------------- */

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

export function signingJwk() {
  return (JSON.parse(readFileSync(join(E2E_DIR, "supabase", "signing_keys.json"), "utf8")) as any[])[0];
}

/** A structurally valid Supabase-style access token. `over` replaces claims (set a key to undefined to drop it). */
export function forgeToken(over: Record<string, unknown>, opts: { key?: ReturnType<typeof signingJwk>; kid?: string } = {}) {
  const jwk = opts.key ?? signingJwk();
  const now = Math.floor(Date.now() / 1000);
  const payload: Record<string, unknown> = {
    iss: `${stackEnv().SUPABASE_URL}/auth/v1`,
    aud: "authenticated",
    sub: randomUUID(),
    role: "authenticated",
    aal: "aal1",
    session_id: randomUUID(),
    iat: now,
    exp: now + 3600,
    ...over,
  };
  const header = { alg: "ES256", typ: "JWT", kid: opts.kid ?? jwk.kid };
  const input = `${b64(header)}.${b64(payload)}`;
  const sig = cryptoSign("sha256", Buffer.from(input), { key: createPrivateKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" });
  return { token: `${input}.${sig.toString("base64url")}`, payload };
}

/** A session in localStorage as supabase-js would have left it, so the app boots signed in with a forged token. */
export async function injectSession(page: Page, token: string, payload: Record<string, any>) {
  const env = stackEnv();
  const key = `sb-${new URL(env.SUPABASE_URL).hostname.split(".")[0]}-auth-token`;
  const session = {
    access_token: token,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: payload.exp,
    refresh_token: "forged-not-refreshable",
    user: { id: payload.sub, aud: "authenticated", role: "authenticated", email: payload.email, app_metadata: payload.app_metadata ?? {}, user_metadata: payload.user_metadata ?? {}, created_at: new Date().toISOString() },
  };
  await page.addInitScript(([k, v]) => localStorage.setItem(k as string, v as string), [key, JSON.stringify(session)]);
}

/** Auth subject (JWT sub) of an app user, needed to forge a token for an existing account. */
export async function subjectOf(userId: string): Promise<string> {
  const [row] = await withSql((sql) => sql<{ auth_subject: string }[]>`select auth_subject from users where id = ${userId}`);
  return row!.auth_subject;
}

export function apiLog(): string {
  try {
    return readFileSync(API_LOG, "utf8");
  } catch {
    return "";
  }
}

export { expect };
