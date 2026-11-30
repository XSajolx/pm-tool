/** Local-stack env for the e2e run. Refuses anything that is not loopback. Secrets stay in memory / child env only. */
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const E2E_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const API_PORT = 3334;
export const WEB_PORT = 5174;
export const API_URL = `http://localhost:${API_PORT}/api`;
export const WEB_URL = `http://localhost:${WEB_PORT}`;
/** Phase 2b row 78: the inbound-mail webhook secret and address domain the harness API starts with (a local-only test value; specs read it from here and never print it). */
export const INBOUND_EMAIL_SECRET = "e2e-local-inbound-webhook-secret";
export const INBOUND_EMAIL_DOMAIN = "inbound.orbit-e2e.test";

export type StackEnv = {
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  DATABASE_URL: string;
  MAIL_URL: string;
};

const isLocal = (url: string) => ["localhost", "127.0.0.1"].includes(new URL(url).hostname);

export function assertLocalStack(env: Pick<StackEnv, "SUPABASE_URL" | "DATABASE_URL">) {
  if (!isLocal(env.SUPABASE_URL)) throw new Error("e2e: refusing, SUPABASE_URL host is not localhost/127.0.0.1");
  if (!isLocal(env.DATABASE_URL)) throw new Error("e2e: refusing, DATABASE_URL host is not localhost/127.0.0.1");
}

let cached: StackEnv | undefined;
export function stackEnv(): StackEnv {
  if (cached) return cached;
  const out = execFileSync("bash", [join(E2E_DIR, "scripts", "stack.sh"), "env"], { encoding: "utf8" });
  const get = (k: string) => out.match(new RegExp(`^${k}=(.*)$`, "m"))?.[1] ?? "";
  const env: StackEnv = {
    SUPABASE_URL: get("SUPABASE_URL"),
    SUPABASE_ANON_KEY: get("SUPABASE_ANON_KEY"),
    SUPABASE_SERVICE_ROLE_KEY: get("SUPABASE_SERVICE_ROLE_KEY"),
    DATABASE_URL: get("DATABASE_URL"),
    MAIL_URL: get("MAIL_URL"),
  };
  if (!env.SUPABASE_URL || !env.DATABASE_URL) throw new Error("e2e: local stack env incomplete (run: pnpm --filter @pm/e2e stack up)");
  assertLocalStack(env);
  cached = env;
  return env;
}
