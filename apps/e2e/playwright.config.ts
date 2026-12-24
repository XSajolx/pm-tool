import { defineConfig, devices } from "@playwright/test";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { FAKE_PORT, PROVIDERS, PROVIDER_ENV } from "./src/providers.js";
import { API_PORT, API_URL, E2E_DIR, INBOUND_EMAIL_DOMAIN, INBOUND_EMAIL_SECRET, WEB_PORT, WEB_URL, assertLocalStack, stackEnv } from "./src/stack-env.js";

const s = stackEnv();
assertLocalStack(s);
const REPO = join(E2E_DIR, "..", "..");

// Both servers run under `env -i`: nothing is inherited from the developer shell or the repo-root .env (hosted DB, S3, Stripe, mail...).
// Only an allowlist of what Node needs plus the explicit LOCAL values below.
const sh = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
const cleanEnv = (vars: Record<string, string>) =>
  "env -i " + Object.entries({ PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", TMPDIR: process.env.TMPDIR ?? "/tmp", LANG: "en_US.UTF-8", NODE_ENV: "development", ...vars }).map(([k, v]) => `${k}=${sh(v)}`).join(" ");

// The API loads <cwd>/.env, else <cwd>/../../.env (dotenv never overrides, so a var left unset could still come from the hosted .env).
// Run it from a scratch cwd holding an EMPTY .env so the repo-root file is never read.
const API_CWD = join(E2E_DIR, ".api-run");
mkdirSync(API_CWD, { recursive: true });
writeFileSync(join(API_CWD, ".env"), "");
// the swc loader resolves its own package from cwd
if (!existsSync(join(API_CWD, "node_modules"))) symlinkSync(join(REPO, "apps", "api", "node_modules"), join(API_CWD, "node_modules"));

const apiEnv = {
  API_PORT: String(API_PORT),
  DATABASE_URL: s.DATABASE_URL,
  SUPABASE_URL: s.SUPABASE_URL,
  SUPABASE_ANON_KEY: s.SUPABASE_ANON_KEY,
  CORS_ORIGIN: WEB_URL,
  WEB_URL,
  PUBLIC_API_URL: `http://localhost:${API_PORT}`,
  API_URL: `http://localhost:${API_PORT}`,
  BACKGROUND_JOBS: "off",
  INBOUND_EMAIL_SECRET,
  INBOUND_EMAIL_DOMAIN,
  UPLOAD_DIR: join(E2E_DIR, ".uploads"),
  SWC_NODE_PROJECT: join(REPO, "apps", "api", "tsconfig.json"),
};
// `pnpm e2e:providers`: tests/providers only, against an API whose outside services (e-mail, Stripe, Google, Dropbox) are faked in memory.
// A run of its own, one test at a time, because these tests also run the scheduled jobs, which act on every workspace.
if (PROVIDERS) Object.assign(apiEnv, PROVIDER_ENV, { FAKE_PROVIDERS_PORT: String(FAKE_PORT), NODE_OPTIONS: `--import ${pathToFileURL(join(E2E_DIR, "src", "fake-providers.mjs"))}` });
const webEnv = {
  VITE_API_URL: `http://localhost:${API_PORT}`, // the app appends /api itself
  VITE_SUPABASE_URL: s.SUPABASE_URL,
  VITE_SUPABASE_ANON_KEY: s.SUPABASE_ANON_KEY,
  VITE_REALTIME: "on",
};

export default defineConfig({
  testDir: PROVIDERS ? "./tests/providers" : "./tests",
  testIgnore: PROVIDERS ? [] : ["**/providers/**"],
  globalSetup: "./src/global-setup.ts",
  workers: PROVIDERS ? 1 : 4,
  retries: 0,
  fullyParallel: true,
  reporter: [["list"], ["json", { outputFile: "test-results/report.json" }]],
  outputDir: "test-results/artifacts",
  use: { baseURL: WEB_URL, trace: "retain-on-failure" },
  projects: [
    { name: "desktop", grepInvert: /@mobile/, use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "mobile", grep: /@mobile/, use: { ...devices["Pixel 7"] } },
  ],
  webServer: [
    {
      command: `${cleanEnv(apiEnv)} node --import ${sh(join(REPO, "apps", "api", "node_modules", "@swc-node", "register", "esm", "esm-register.mjs"))} ${sh(join(REPO, "apps", "api", "src", "main.ts"))} > ${sh(join(API_CWD, "api.log"))} 2>&1`, // the API log is read by cases that assert on log lines
      cwd: API_CWD,
      port: API_PORT,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: `${cleanEnv(webEnv)} pnpm exec vite --port ${WEB_PORT} --strictPort`,
      cwd: join(REPO, "apps", "web"),
      port: WEB_PORT,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
