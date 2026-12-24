import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.{spec,test}.ts"],
    // db/index.ts builds a lazy postgres client at import time. Tests never query it,
    // but it must not see a real DATABASE_URL: point it at a closed local port.
    env: { DATABASE_URL: "postgres://test:test@127.0.0.1:1/test", DB_POOL_MAX: "1" },
  },
});
