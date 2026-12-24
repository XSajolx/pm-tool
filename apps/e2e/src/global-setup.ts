/**
 * Global setup: refuse non-local hosts -> drop stale auth files -> reset `public` schema -> migrate -> seed -> UI sign-in per persona.
 * Playwright starts webServer (the API) BEFORE this runs, so the reset happens under a live API; the API holds no schema state.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { chromium, type FullConfig } from "@playwright/test";
import postgres from "postgres";
import { BASELINE_PATH, seedBaseline, type Persona } from "./seed.js";
import { API_URL, E2E_DIR, WEB_URL, assertLocalStack, stackEnv } from "./stack-env.js";

export const AUTH_DIR = join(E2E_DIR, ".auth");
export const storageStatePath = (p: Persona) => join(AUTH_DIR, `${p}.json`);

export default async function globalSetup(_config: FullConfig) {
  const env = stackEnv();
  assertLocalStack(env);

  // A failed seed must never leave last run's baseline / sessions usable.
  rmSync(AUTH_DIR, { recursive: true, force: true });
  mkdirSync(AUTH_DIR, { recursive: true });

  const sql = postgres(env.DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    // Prune throwaway users made by freshUser() (fresh-<8 hex>@orbit-e2e.test) so the seed's auth-user paging cap (10,000) is never reached.
    // Local DB only (assertLocalStack above); baseline personas do not match the pattern. App rows that reference them live in `public`, which is dropped just below.
    const pruned = await sql`delete from auth.users where email ~ ${"^fresh-[0-9a-f]{8}@orbit-e2e\\.test$"}`;
    console.log(`global setup: pruned ${pruned.count} throwaway auth users`);
    // Wipe only what the app owns; Supabase's own schemas (auth, storage, ...) stay. Drizzle's journal lives in `drizzle`.
    await sql.unsafe("drop schema if exists drizzle cascade; drop schema if exists public cascade; create schema public;");
    await sql.unsafe("grant usage on schema public to postgres, anon, authenticated, service_role; grant all on schema public to postgres, service_role;");
  } finally {
    await sql.end();
  }

  execFileSync("pnpm", ["--filter", "@pm/api", "db:migrate"], {
    cwd: join(E2E_DIR, "..", ".."),
    env: { ...process.env, DATABASE_URL: env.DATABASE_URL, DATABASE_MIGRATE_URL: env.DATABASE_URL },
    stdio: ["ignore", "ignore", "inherit"],
  });

  const baseline = await seedBaseline({ ...env, API_URL });

  const browser = await chromium.launch();
  try {
    for (const [persona, person] of Object.entries(baseline.people) as [Persona, (typeof baseline.people)[Persona]][]) {
      const ctx = await browser.newContext({ baseURL: WEB_URL });
      const page = await ctx.newPage();
      await page.goto("/");
      await page.getByLabel("Work email").fill(person.email);
      await page.getByLabel("Password", { exact: true }).fill(person.password);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.getByLabel("Work email").waitFor({ state: "detached", timeout: 30_000 });
      await ctx.storageState({ path: storageStatePath(persona) });
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
}

export { BASELINE_PATH };
