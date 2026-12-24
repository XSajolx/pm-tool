/** The providers run (E2E_PROVIDERS=1): made-up keys for the fake services in fake-providers.mjs. None of these values is a real credential. */
export const PROVIDERS = process.env.E2E_PROVIDERS === "1";
export const FAKE_PORT = 3346;
export const PROVIDER_ENV = {
  RESEND_API_KEY: "e2e-local-mail",
  STRIPE_SECRET_KEY: "sk_test_e2e_local",
  STRIPE_WEBHOOK_SECRET: "e2e-local-webhook",
  CRON_SECRET: "e2e-local-cron",
  GOOGLE_CLIENT_ID: "e2e-google",
  GOOGLE_CLIENT_SECRET: "e2e-google-secret",
  DROPBOX_APP_KEY: "e2e-dropbox",
  DROPBOX_APP_SECRET: "e2e-dropbox-secret",
};
