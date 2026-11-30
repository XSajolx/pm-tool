import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { test as base, expect, request, type APIRequestContext, type Page } from "@playwright/test";
import { BASELINE_PATH, type Baseline, type Persona } from "./seed.js";
import { storageStatePath } from "./global-setup.js";
import { API_URL, WEB_URL } from "./stack-env.js";

export { expect };
export type { Baseline, Persona };

type Fixtures = {
  /** Browser page already signed in as `persona` (storage state from global setup). Closed after the test. */
  as: (persona: Persona) => Promise<Page>;
  /** API context for `persona`: baseURL .../api, Bearer token + x-org-id of the persona's org. Disposed after the test. */
  api: (persona: Persona) => Promise<APIRequestContext>;
  baseline: Baseline;
  /** 8-char unique suffix for names. */
  uid: () => string;
  /** Mark the test fixme and record annotation {type:"blocked", description: reason}. */
  blocked: (reason: string) => void;
  /** Record annotation {type:"finding", description: note}. */
  finding: (note: string) => void;
  /** Record annotation {type:"case-drift", description: note}. */
  caseDrift: (note: string) => void;
};

const loadBaseline = (): Baseline => JSON.parse(readFileSync(BASELINE_PATH, "utf8"));

// One sign-in per persona per worker, shared by parallel callers; re-signed-in when under 5 minutes of life remain.
const REFRESH_MARGIN_MS = 5 * 60_000;
const tokenCache = new Map<string, { promise: Promise<{ token: string; expMs: number }> }>();
const jwtExpMs = (jwt: string) => (JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString()) as { exp: number }).exp * 1000;

async function signInToken(persona: Persona, email: string, password: string) {
  const ctx = await request.newContext();
  try {
    const res = await ctx.post(`${API_URL}/auth/sign-in`, { data: { email, password } });
    if (!res.ok()) throw new Error(`api(${persona}): sign-in failed (HTTP ${res.status()})`);
    const token = ((await res.json()) as { access_token: string }).access_token;
    return { token, expMs: jwtExpMs(token) };
  } finally {
    await ctx.dispose();
  }
}

async function accessToken(persona: Persona, email: string, password: string): Promise<string> {
  const cached = tokenCache.get(persona);
  if (cached) {
    try {
      const t = await cached.promise;
      if (t.expMs - Date.now() > REFRESH_MARGIN_MS) return t.token;
    } catch {
      /* failed sign-in: fall through and retry */
    }
    // Another caller may already have replaced the stale entry; only the first replaces it.
    if (tokenCache.get(persona) !== cached) return accessToken(persona, email, password);
  }
  const entry = { promise: signInToken(persona, email, password) };
  tokenCache.set(persona, entry);
  return (await entry.promise).token;
}

/** Playwright resolves "/projects" against the origin and drops the /api base path; make a leading slash mean "under baseURL". */
const VERBS = new Set(["get", "post", "put", "patch", "delete", "head", "fetch"]);
function relativeToBase(ctx: APIRequestContext): APIRequestContext {
  return new Proxy(ctx, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, target);
      if (typeof prop !== "string" || typeof v !== "function") return v;
      if (!VERBS.has(prop)) return v.bind(target);
      return (url: unknown, ...rest: unknown[]) => (v as Function).call(target, typeof url === "string" && url.startsWith("/") ? url.slice(1) : url, ...rest);
    },
  });
}

export const test = base.extend<Fixtures>({
  baseline: async ({}, use) => use(loadBaseline()),

  as: async ({ browser, baseline }, use) => {
    const contexts: { close(): Promise<void> }[] = [];
    await use(async (persona) => {
      void baseline.people[persona];
      const ctx = await browser.newContext({ storageState: storageStatePath(persona), baseURL: WEB_URL });
      contexts.push(ctx);
      return ctx.newPage();
    });
    for (const c of contexts) await c.close();
  },

  api: async ({ baseline }, use) => {
    const ctxs: APIRequestContext[] = [];
    await use(async (persona) => {
      const p = baseline.people[persona];
      const token = await accessToken(persona, p.email, p.password);
      const ctx = await request.newContext({
        // trailing slash so relative paths like "/projects" are appended to /api rather than replacing it
        baseURL: `${API_URL}/`,
        extraHTTPHeaders: { authorization: `Bearer ${token}`, "x-org-id": p.orgId },
      });
      ctxs.push(ctx);
      return relativeToBase(ctx);
    });
    for (const c of ctxs) await c.dispose();
  },

  uid: async ({}, use) => use(() => randomBytes(6).toString("base64url").replace(/[-_]/g, "x").slice(0, 8).toLowerCase()),

  blocked: async ({}, use, testInfo) =>
    use((reason) => {
      testInfo.annotations.push({ type: "blocked", description: reason });
      test.fixme(true, reason);
    }),
  finding: async ({}, use, testInfo) => use((note) => void testInfo.annotations.push({ type: "finding", description: note })),
  caseDrift: async ({}, use, testInfo) => use((note) => void testInfo.annotations.push({ type: "case-drift", description: note })),
});
