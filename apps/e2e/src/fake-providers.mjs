/**
 * Loaded into the test API with `node --import` (E2E_PROVIDERS=1 only). Calls to Resend, Stripe, Google and Dropbox are
 * answered here, in memory: nothing leaves the machine, and no product code knows about it. Tests read and steer it over
 * a loopback control port. Any other host that is not loopback is refused, so a forgotten provider fails loudly.
 */
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

const mail = [], calls = [], sessions = new Map();
let broken = {}; // host -> status every call to it answers with
const id = (p) => p + randomBytes(9).toString("hex");
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const hosts = {
  "api.resend.com": (url, req) => {
    if (url.pathname === "/domains") return reply({ data: [] });
    mail.push(JSON.parse(req.body));
    return reply({ id: id("mail_") });
  },
  "api.stripe.com": (url, req) => {
    const existing = sessions.get(url.pathname.split("/").pop());
    if (req.method === "GET") return existing ? reply(existing) : reply({ error: { message: "No such checkout.session" } }, 404);
    const f = new URLSearchParams(req.body), s = id("cs_test_");
    sessions.set(s, { id: s, url: `https://checkout.stripe.com/c/pay/${s}`, payment_status: "unpaid", payment_intent: null, currency: f.get("line_items[0][price_data][currency]"), amount_total: Number(f.get("line_items[0][price_data][unit_amount]")), metadata: { invoiceId: f.get("metadata[invoiceId]") }, success_url: f.get("success_url"), customer_details: null });
    return reply(sessions.get(s));
  },
  "oauth2.googleapis.com": (url) => (url.pathname === "/token" ? reply({ access_token: `ya29.${id("")}`, refresh_token: `1//${id("")}`, expires_in: 3600, scope: "drive.readonly" }) : reply({})),
  "www.googleapis.com": (url) => (url.pathname.endsWith("/about") ? reply({ user: { emailAddress: "files@orbit-e2e.test", displayName: "Files" } }) : reply({ name: "Brief.pdf", mimeType: "application/pdf", modifiedTime: "2026-09-01T10:00:00Z", size: "2048" })),
  "api.dropboxapi.com": (url) => {
    if (url.pathname === "/oauth2/token") return reply({ access_token: `sl.${id("")}`, refresh_token: id("dbx"), expires_in: 14400 });
    if (url.pathname.endsWith("/get_current_account")) return reply({ email: "box@orbit-e2e.test", name: { display_name: "Box" } });
    return reply({});
  },
};

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return realFetch(input, init);
  const fake = hosts[url.hostname];
  if (!fake) throw new Error(`e2e: refused a call to ${url.hostname}`);
  const req = { method: init.method ?? "GET", body: init.body == null ? "" : String(init.body) };
  calls.push({ host: url.hostname, method: req.method, path: url.pathname, search: url.search });
  return broken[url.hostname] ? reply({ error: "invalid_grant", message: "down" }, broken[url.hostname]) : fake(url, req);
};

createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  const data = raw ? JSON.parse(raw) : {};
  let out = null;
  if (req.url === "/mail") out = mail;
  if (req.url === "/calls") out = calls;
  if (req.url === "/broken") out = broken = data;
  if (req.url === "/pay") out = Object.assign(sessions.get(data.id), { payment_status: "paid", payment_intent: id("pi_"), customer_details: { email: "kim@orbit-e2e.test" } });
  res.writeHead(out ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(out));
}).listen(Number(process.env.FAKE_PROVIDERS_PORT), "127.0.0.1").unref();
