import { defineConfig, devices } from "@playwright/test";
import { join } from "node:path";
import { API_PORT, API_URL, E2E_DIR, WEB_PORT, WEB_URL, assertLocalStack, stackEnv } from "./src/stack-env.js";

const s = stackEnv();
assertLocalStack(s);
const REPO = join(E2E_DIR, "..", "..");

// Both servers get the LOCAL stack explicitly: the repo-root .env points at hosted services, so nothing is left to dotenv.
const apiEnv = ({
  API_PORT: String(API_PORT),
  DATABASE_URL: s.DATABASE_URL,
  SUPABASE_URL: s.SUPABASE_URL,
  SUPABASE_ANON_KEY: s.SUPABASE_ANON_KEY,
  CORS_ORIGIN: WEB_URL,
  WEB_URL,
  PUBLIC_API_URL: `http://localhost:${API_PORT}`,
  BACKGROUND_JOBS: "off",
  UPLOAD_DIR: join(E2E_DIR, ".uploads"),
});
const webEnv = ({
  VITE_API_URL: `http://localhost:${API_PORT}`, // the app appends /api itself
  VITE_SUPABASE_URL: s.SUPABASE_URL,
  VITE_SUPABASE_ANON_KEY: s.SUPABASE_ANON_KEY,
  VITE_REALTIME: "on",
});

export default defineConfig({
  testDir: "./tests",
  globalSetup: "./src/global-setup.ts",
  workers: 4,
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
      command: "node --import @swc-node/register/esm-register src/main.ts",
      cwd: join(REPO, "apps", "api"),
      port: API_PORT,
      env: apiEnv,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: `pnpm exec vite --port ${WEB_PORT} --strictPort`,
      cwd: join(REPO, "apps", "web"),
      port: WEB_PORT,
      env: webEnv,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
