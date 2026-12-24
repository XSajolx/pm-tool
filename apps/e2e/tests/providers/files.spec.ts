import { test } from "../../src/fixtures.js";
import { API_URL } from "../../src/stack-env.js";
import { expect, integrationsOf, json, makeTask, project, providerOf, withSql, workspace, type Ws } from "../5a/helpers.js";
import { breakHost, callsTo } from "./helpers.js";

const start = async (ws: Ws, provider: string) => new URL((await json<{ url: string }>(await ws.ownerApi.post(`integrations/${provider}/start`), "start")).url);
/** The provider sends the browser back; where Orbit sends it next. */
const comeBack = async (provider: string, state: string, code = "ok") => (await fetch(`${API_URL}/integrations/${provider}/callback?code=${code}&state=${encodeURIComponent(state)}`, { redirect: "manual" })).headers.get("location")!;
const connect = async (ws: Ws, provider: string) => comeBack(provider, (await start(ws, provider)).searchParams.get("state")!);

test("TC-112-01/05/11 Google Drive connects once; the reply cannot be replayed, altered or used for another service", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Drive Co", "Sajol");
  const url = await start(ws, "google_drive");
  expect(url.host).toBe("accounts.google.com");
  expect(url.searchParams.get("access_type")).toBe("offline");
  const state = url.searchParams.get("state")!;
  expect(Buffer.from(state, "base64url").toString("utf8")).not.toContain(ws.orgId);
  expect(await comeBack("dropbox", state)).toContain("expired");
  expect(await comeBack("google_drive", `${state.slice(0, -4)}AAAA`)).toContain("expired");
  expect(await comeBack("google_drive", state)).toContain("connected=google_drive");
  expect(await comeBack("google_drive", state), "a second use").toContain("expired");
  expect(providerOf(await integrationsOf(ws.ownerApi), "google_drive")).toMatchObject({ status: "connected", accountEmail: "files@orbit-e2e.test", connectedBy: { id: ws.owner.id } });
  const [row] = await withSql((sql) => sql<{ access_token: string; refresh_token: string }[]>`select access_token, refresh_token from integrations where organization_id = ${ws.orgId}`);
  expect(row!.access_token + row!.refresh_token).not.toMatch(/ya29|1\/\//);
});

test("TC-112-02/10 Dropbox connects for one workspace only", async ({ baseline }) => {
  const a = await workspace(baseline.orgA.id, "Box A Co", "Sajol");
  const b = await workspace(baseline.orgA.id, "Box B Co", "Omar");
  expect(await connect(a, "dropbox")).toContain("connected=dropbox");
  expect(providerOf(await integrationsOf(a.ownerApi), "dropbox")).toMatchObject({ status: "connected", accountEmail: "box@orbit-e2e.test" });
  expect(providerOf(await integrationsOf(b.ownerApi), "dropbox").status).toBe("disconnected");
});

test("TC-116-02, TC-124-01, TC-112-03 a healthy check, a linked file's details, a lost grant, and disconnecting", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Drive Life Co", "Sajol");
  const drive = async () => providerOf(await integrationsOf(ws.ownerApi), "google_drive") as unknown as { status: string; lastError: string | null };
  await connect(ws, "google_drive");
  await json(await ws.ownerApi.post("integrations/google_drive/check"), "check");
  expect(await drive()).toMatchObject({ status: "connected", lastError: null });

  const p = await project(ws, "Riverside");
  const t = await makeTask(ws.ownerApi, p.listId, "Brief");
  const files = await json<Record<string, unknown>[]>(await ws.ownerApi.post("linked-files", { data: { entityType: "task", entityId: t.id, url: "https://drive.google.com/file/d/abc123/view" } }), "link");
  expect(files[0]).toMatchObject({ provider: "google_drive", name: "Brief.pdf", mimeType: "application/pdf", lastModifiedAt: "2026-09-01T10:00:00.000Z" });
  expect(files[0]!.lastCheckedAt).toBeTruthy();

  const mend = await breakHost("www.googleapis.com", 401);
  try {
    await ws.ownerApi.post("integrations/google_drive/check");
    expect((await drive()).status).toBe("needs_reconnect");
  } finally {
    await mend();
  }
  await connect(ws, "google_drive");
  const before = (await callsTo("oauth2.googleapis.com")).filter((c) => c.path === "/revoke").length;
  await json(await ws.ownerApi.delete("integrations/google_drive"), "disconnect");
  expect((await callsTo("oauth2.googleapis.com")).filter((c) => c.path === "/revoke")).toHaveLength(before + 1);
  expect((await drive()).status).toBe("disconnected");
});
