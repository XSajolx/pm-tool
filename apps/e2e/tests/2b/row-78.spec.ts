import { spawn } from "node:child_process";
import { join } from "node:path";
import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { E2E_DIR, WEB_URL, stackEnv } from "../../src/stack-env.js";
import { apiLog } from "../1a/auth-helpers.js";
import { ctxFor, json, makeProject, makeTask, pdfBuffer, postInbound, postmarkMail, project, signedIn, withSql, workspace } from "./helpers.js";

type Address = { address: string; token: string; domain: string; configured: boolean };
type TaskRow = { id: string; title: string; description: string | null; createdById?: string; createdBy?: { id: string; name: string } | null; listId: string };
const addressOf = async (api: APIRequestContext, projectId: string) => json<Address>(await api.get(`projects/${projectId}/inbound-email`), "inbound address");
const tasksIn = async (api: APIRequestContext, listId: string) => json<TaskRow[]>(await api.get(`tasks?listId=${listId}`), "tasks of list");
const creatorOf = async (api: APIRequestContext, taskId: string) => {
  const t = await json<TaskRow>(await api.get(`tasks/${taskId}`), "task");
  return t.createdBy?.id ?? t.createdById;
};
const commentsOf = async (api: APIRequestContext, taskId: string) =>
  (await json<{ comments: { id: string; body: string; author: { id: string } }[] }>(await api.get(`tasks/${taskId}`), "task with comments")).comments;
const MESSAGE_403_ADMIN = "Requires role: owner or admin";
const MESSAGE_403_ROLE = "Requires role: owner or admin or member";

/** Workspace 'Sajol' (owner, project lead) with project Riverside; its first list renamed 'Backlog' and a second list 'Doing'. */
async function riverside(orgAId: string, name: string) {
  const ws = await workspace(orgAId, name, "Sajol");
  const proj = await makeProject(ws.ownerApi, "Riverside", { leadId: ws.owner.id });
  await withSql((sql) => sql`update lists set name = 'Backlog' where id = ${proj.listId}`); // ARRANGEMENT: the case names the first list 'Backlog' (position 0); there is no list-rename API
  await json(await ws.ownerApi.post(`spaces/${proj.spaceId}/lists`, { data: { name: "Doing" } }), "list Doing");
  return { ws, proj };
}

test("TC-78-01 Forwarded email becomes a task in the project's first list with attachments", async ({ browser, baseline, caseDrift }) => {
  caseDrift("The webhook (a POST) answers 201 where the case says 200 (NestJS default, no @HttpCode); asserted as 200 or 201, every other clause as written. A throwaway workspace: owner 'Sajol' is the lead of project 'Riverside'; the harness API runs with a local INBOUND_EMAIL_SECRET and INBOUND_EMAIL_DOMAIN (set in playwright.config.ts, never printed). The webhook is posted directly with a Postmark-shaped payload (the provider's own field names) and the secret in the x-inbound-secret header. The first list is renamed 'Backlog' by a DB write (no rename API).");
  test.slow();
  const { ws, proj } = await riverside(baseline.orgA.id, "Email In Co");
  const addr = await addressOf(ws.ownerApi, proj.id);
  expect(addr.configured).toBe(true);
  const pdf = pdfBuffer(1500);
  const before = apiLog().length;

  // 1: the webhook
  const res = await postInbound(postmarkMail({ from: "Mr. Kim <kim@dotbox.kr>", fromName: "Mr. Kim", to: addr.address, subject: "Fwd: Homepage banner copy", text: "Please update the homepage banner copy.", attachments: [{ name: "banner.pdf", type: "application/pdf", bytes: pdf }] }));
  expect([200, 201]).toContain(res.status);
  expect(res.body).toMatchObject({ ok: true, kind: "task", projectId: proj.id });
  const taskId = res.body.taskId as string;
  expect(taskId).toMatch(/^[0-9a-f-]{36}$/);

  // 2, 3: the task in Backlog, its description, its author and its file
  const inBacklog = await tasksIn(ws.ownerApi, proj.listId);
  expect(inBacklog.map((t) => t.id)).toEqual([taskId]);
  const task = await json<TaskRow>(await ws.ownerApi.get(`tasks/${taskId}`), "task");
  expect(task.title).toBe("Homepage banner copy");
  expect(task.description!.startsWith("📧 From Mr. Kim <kim@dotbox.kr>\n\nPlease update the homepage banner copy.")).toBe(true);
  expect(await creatorOf(ws.ownerApi, taskId)).toBe(ws.owner.id);
  const files = await json<{ filename: string; mimeType: string; sizeBytes: number }[]>(await ws.ownerApi.get(`files?taskId=${taskId}`), "task files");
  expect(files.map((f) => [f.filename, f.mimeType, f.sizeBytes])).toEqual([["banner.pdf", "application/pdf", pdf.length]]);
  // the other list stays empty (first list only)
  const doing = (await json<{ lists: { id: string; name: string }[] }[]>(await ws.ownerApi.get("spaces"), "spaces")).flatMap((s) => s.lists).find((l) => l.name === "Doing")!;
  expect(await tasksIn(ws.ownerApi, doing.id)).toEqual([]);
  // the log line written after this request
  await expect.poll(() => apiLog().slice(before)).toContain(`inbound mail -> task ${taskId} in project ${proj.id}`);

  // the UI: the list shows the task, the task page shows its title and file
  const { page, ctx } = await signedIn(browser, ws.owner);
  await page.goto(`/l/${proj.listId}`);
  await expect(page.getByText("Backlog").first()).toBeVisible();
  await expect(page.getByText("Homepage banner copy").first()).toBeVisible();
  await page.goto(`/t/${taskId}`);
  await expect(page.getByText("Homepage banner copy").first()).toBeVisible();
  await expect(page.getByText("banner.pdf").first()).toBeVisible();
  await ctx.close();
});

test("TC-78-02 Subject reference [PM-142] files the mail as a comment on that task", async ({ baseline, caseDrift }) => {
  caseDrift("The webhook (a POST) answers 201 where the case says 200 (NestJS default, no @HttpCode); asserted as 200 or 201, every other clause as written. A throwaway workspace: owner 'Sajol' (project lead), admin 'Mina' (the member who sends the mail), member 'Rafi' (follows the task). Rafi is added to Riverside so he can follow its task (precondition 'Rafi follows it'). The task's reference is set to 'PM-142' by a DB write (the precondition names that reference). A second mail from an unknown sender shows the author falling back to the lead.");
  test.slow();
  const { ws, proj } = await riverside(baseline.orgA.id, "Email Ref Co");
  const mina = await ws.add("admin", "Mina");
  const rafi = await ws.add("member", "Rafi");
  const t = await makeTask(ws.ownerApi, proj.listId, "Homepage banner copy");
  await withSql((sql) => sql`update tasks set reference = 'PM-142' where id = ${t.id}`); // ARRANGEMENT: the precondition names task PM-142
  await json(await ws.ownerApi.post(`projects/${proj.id}/members`, { data: { userIds: [rafi.acct.id] } }), "Rafi on Riverside"); // a member follows a task only on a project he is on (TC-77-10)
  await json(await rafi.api.post("notifications/follows", { data: { entityType: "task", entityId: t.id } }), "Rafi follows");
  const addr = await addressOf(ws.ownerApi, proj.id);
  const email = (id: string) => withSql((sql) => sql<{ email: string }[]>`select email from users where id = ${id}`).then((r) => r[0]!.email); // ARRANGEMENT: the member's address for the From header
  const minaEmail = await email(mina.acct.id);

  // 1: a member's mail
  const res = await postInbound(postmarkMail({ from: minaEmail, fromName: "Mina", to: addr.address, subject: "Re: [PM-142] Homepage banner copy", text: "Looks good to me." }));
  expect([200, 201]).toContain(res.status);
  expect(res.body).toMatchObject({ ok: true, kind: "comment", taskId: t.id, projectId: proj.id });
  expect(res.body.commentId).toMatch(/^[0-9a-f-]{36}$/);
  // 2: the comment, authored by the sender who is a member; no new task
  const comments = await commentsOf(ws.ownerApi, t.id);
  expect(comments.map((c) => [c.id, c.body, c.author.id])).toEqual([[res.body.commentId, `📧 From Mina <${minaEmail}>\n\nLooks good to me.`, mina.acct.id]]);
  expect((await tasksIn(ws.ownerApi, proj.listId)).map((x) => x.id)).toEqual([t.id]);
  // 3: Rafi's inbox
  const rows = (await json<{ verb: string; entityId: string; title: string; body: string | null }[]>(await rafi.api.get("notifications?tab=alerts"), "alerts")).filter((n) => n.entityId === t.id);
  expect(rows.map((n) => [n.verb, n.title])).toEqual([["commented", "Homepage banner copy"]]);
  // control: an unknown sender is filed under the lead
  const other = await postInbound(postmarkMail({ from: "Someone <someone@dotbox.kr>", fromName: "Someone", to: addr.address, subject: "[PM-142] one more thing", text: "Also check mobile." }));
  expect(other.body).toMatchObject({ ok: true, kind: "comment", taskId: t.id });
  const again = await commentsOf(ws.ownerApi, t.id);
  expect(again.map((c) => c.author.id)).toEqual([mina.acct.id, ws.owner.id]);
  expect((await tasksIn(ws.ownerApi, proj.listId)).map((x) => x.id)).toEqual([t.id]);
});

test("TC-78-05 Webhook secret enforcement", async ({ baseline, caseDrift }) => {
  caseDrift("The webhook (a POST) answers 201 where the case says 200 (NestJS default, no @HttpCode); asserted as 200 or 201, every other clause as written. The secret is the harness's local value (not 's3cret'), presented as the case says: none, a wrong header, ?secret= and a correct header. Step 4 ('unset INBOUND_EMAIL_SECRET, restart') is done on a second API process started for this test on port 3399 against the same database with the same environment minus INBOUND_EMAIL_SECRET; the shared stack is not restarted. That process is stopped at the end.");
  test.slow();
  const { ws, proj } = await riverside(baseline.orgA.id, "Email Secret Co");
  const addr = await addressOf(ws.ownerApi, proj.id);
  const mail = (subject: string) => postmarkMail({ from: "client@dotbox.kr", fromName: "Client", to: addr.address, subject, text: "body" });
  const titles = async () => (await tasksIn(ws.ownerApi, proj.listId)).map((t) => t.title).sort();

  // 1, 2: refused, nothing created
  const none = await postInbound(mail("no secret"), "none");
  expect(none.status).toBe(401);
  expect(none.body.message).toBe("Bad inbound secret");
  const wrong = await postInbound(mail("wrong secret"), "wrong-header");
  expect(wrong.status).toBe(401);
  expect(wrong.body.message).toBe("Bad inbound secret");
  expect(await titles()).toEqual([]);
  // 3: the secret as ?secret= and as a header: handled
  const q = await postInbound(mail("via query"), "query");
  expect([200, 201]).toContain(q.status);
  expect(q.body).toMatchObject({ ok: true, kind: "task", projectId: proj.id });
  const h = await postInbound(mail("via header"), "header");
  expect([200, 201]).toContain(h.status);
  expect(h.body).toMatchObject({ ok: true, kind: "task", projectId: proj.id });
  expect(await titles()).toEqual(["via header", "via query"]);

  // 4: a second API process without the secret
  const s = stackEnv();
  const REPO = join(E2E_DIR, "..", "..");
  const port = 3399;
  const child = spawn(
    "node",
    ["--import", join(REPO, "apps", "api", "node_modules", "@swc-node", "register", "esm", "esm-register.mjs"), join(REPO, "apps", "api", "src", "main.ts")],
    {
      cwd: join(E2E_DIR, ".api-run"),
      stdio: "ignore",
      env: {
        PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", TMPDIR: process.env.TMPDIR ?? "/tmp", LANG: "en_US.UTF-8", NODE_ENV: "development",
        API_PORT: String(port), DATABASE_URL: s.DATABASE_URL, SUPABASE_URL: s.SUPABASE_URL, SUPABASE_ANON_KEY: s.SUPABASE_ANON_KEY,
        CORS_ORIGIN: WEB_URL, WEB_URL, PUBLIC_API_URL: `http://localhost:${port}`, API_URL: `http://localhost:${port}`, BACKGROUND_JOBS: "off",
        UPLOAD_DIR: join(E2E_DIR, ".uploads"), SWC_NODE_PROJECT: join(REPO, "apps", "api", "tsconfig.json"), INBOUND_EMAIL_DOMAIN: "inbound.orbit-e2e.test",
      },
    },
  );
  try {
    await expect
      .poll(async () => (await fetch(`http://localhost:${port}/api/projects`).then((r) => r.status, () => 0)), { message: "the second API is up", timeout: 90_000 })
      .toBe(401);
    const open = await postInbound(mail("no secret configured"), "none", `http://localhost:${port}/api/`);
    expect([200, 201]).toContain(open.status);
    expect(open.body).toMatchObject({ ok: true, kind: "task", projectId: proj.id });
    expect(await titles()).toEqual(["no secret configured", "via header", "via query"]);
    test.info().annotations.push({ type: "note", description: "T13 (the case asks to record this as a P1 hardening finding): with INBOUND_EMAIL_SECRET unset the webhook accepts unauthenticated mail and creates tasks; there is no refusal and no warning in production mode (inbound-email.controller.ts:30, `if (expected && …)`)." });
  } finally {
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => (child.exitCode !== null ? resolve() : child.once("exit", () => resolve())));
  }
});

test("TC-78-07 Regenerate invalidates the old address and is restricted to owner/admin", async ({ browser, baseline, caseDrift }) => {
  caseDrift("The webhook (a POST) answers 201 where the case says 200 (NestJS default, no @HttpCode); asserted as 200 or 201, every other clause as written. A throwaway workspace: owner 'Sajol' is both project lead and the workspace owner who clicks Regenerate (the case's Sakif/Sajol roles are folded into one account), member 'Rafi' (on the project), guest 'Nadia' and a second guest 'Kim' for the 'client-role member' (Orbit has no client membership role). The role guard answers before any project check, so Nadia and Kim are not on the project.");
  test.slow();
  const { ws, proj } = await riverside(baseline.orgA.id, "Email Regen Co");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const kim = await ws.add("guest", "Kim");
  await json(await ws.ownerApi.post(`projects/${proj.id}/members`, { data: { userIds: [rafi.acct.id] } }), "add Rafi");
  const a1 = await addressOf(ws.ownerApi, proj.id);
  const mail = (to: string, subject: string) => postmarkMail({ from: "client@dotbox.kr", fromName: "Client", to, subject, text: "body" });

  // 1: refused for member, guest, second guest; the address is unchanged
  for (const [who, api] of [["Rafi", rafi.api], ["Nadia", nadia.api], ["Kim", kim.api]] as const) {
    const r = await api.post(`projects/${proj.id}/inbound-email/regenerate`);
    expect(r.status(), who).toBe(403);
    expect(((await r.json()) as { message: string }).message, who).toBe(MESSAGE_403_ADMIN);
  }
  expect((await addressOf(ws.ownerApi, proj.id)).address).toBe(a1.address);
  // 2: Rafi's project page has no Regenerate (the address card itself is there: control)
  const r = await signedIn(browser, rafi.acct);
  await r.page.goto(`/projects/${proj.id}`);
  await expect(r.page.getByText(a1.address)).toBeVisible();
  await expect(r.page.getByRole("button", { name: "Regenerate" })).toHaveCount(0);
  await r.ctx.close();
  // 3: the owner clicks Regenerate
  const o = await signedIn(browser, ws.owner);
  await o.page.goto(`/projects/${proj.id}`);
  await expect(o.page.getByText(a1.address)).toBeVisible();
  const [regen] = await Promise.all([o.page.waitForResponse((x) => new URL(x.url()).pathname === `/api/projects/${proj.id}/inbound-email/regenerate` && x.request().method() === "POST"), o.page.getByRole("button", { name: "Regenerate" }).click()]);
  expect([200, 201]).toContain(regen.status());
  const a2 = (await regen.json()) as Address;
  expect(a2.token).not.toBe(a1.token);
  expect(a2.address).not.toBe(a1.address);
  await expect(o.page.getByText(a2.address)).toBeVisible();
  await o.ctx.close();
  // 4: mail to A1 is unknown, mail to A2 makes a task
  const old = await postInbound(mail(a1.address, "to the old address"));
  expect([200, 201]).toContain(old.status);
  expect(old.body).toEqual({ ok: false, reason: "Unknown project address" });
  expect(await tasksIn(ws.ownerApi, proj.listId)).toEqual([]);
  const fresh = await postInbound(mail(a2.address, "to the new address"));
  expect(fresh.body).toMatchObject({ ok: true, kind: "task", projectId: proj.id });
  expect((await tasksIn(ws.ownerApi, proj.listId)).map((t) => t.title)).toEqual(["to the new address"]);
  // 5: the test form: guests refused, the member allowed
  const body = { from: "client@example.com", subject: "A test mail", text: "hello" };
  for (const [who, api] of [["Nadia", nadia.api], ["Kim", kim.api]] as const) {
    const t = await api.post(`projects/${proj.id}/inbound-email/test`, { data: body });
    expect(t.status(), who).toBe(403);
    expect(((await t.json()) as { message: string }).message, who).toBe(MESSAGE_403_ROLE);
  }
  expect((await tasksIn(ws.ownerApi, proj.listId)).map((t) => t.title)).toEqual(["to the new address"]);
  const ok = await rafi.api.post(`projects/${proj.id}/inbound-email/test`, { data: body });
  expect([200, 201]).toContain(ok.status());
  expect(await ok.json()).toMatchObject({ kind: "task", projectId: proj.id });
  expect((await tasksIn(ws.ownerApi, proj.listId)).map((t) => t.title).sort()).toEqual(["A test mail", "to the new address"]);
});

test("TC-78-08 Address lookup and test form are scoped to the caller's organization", async ({ baseline, caseDrift }) => {
  caseDrift("The webhook (a POST) answers 201 where the case says 200 (NestJS default, no @HttpCode); asserted as 200 or 201, every other clause as written. Two throwaway workspaces stand in for Org A (project PA, member 'Rafi') and Org B (project PB); Sakif is one account that is owner of both (a second owner membership row is added). Rafi's e-mail is the webhook's From in step 3.");
  test.slow();
  const a = await riverside(baseline.orgA.id, "Email Scope A Co");
  const rafi = await a.ws.add("member", "Rafi");
  const b = await workspace(baseline.orgA.id, "Email Scope B Co", "Boris");
  const pb = await makeProject(b.ownerApi, "Harbor B", { leadId: b.owner.id });
  await withSql((sql) => sql`insert into memberships (organization_id, user_id, role) values (${a.ws.orgId}, ${b.owner.id}, 'owner')`); // ARRANGEMENT: Sakif owns both
  const sakifInA = await ctxFor(b.owner, a.ws.orgId);
  const bAddr = await addressOf(b.ownerApi, pb.id);
  const rafiEmail = (await withSql((sql) => sql<{ email: string }[]>`select email from users where id = ${rafi.acct.id}`))[0]!.email; // ARRANGEMENT: Rafi's address for the From header

  // 1, 2: org-scoped lookups
  const s1 = await rafi.api.get(`projects/${pb.id}/inbound-email`);
  expect(s1.status()).toBe(404);
  expect(((await s1.json()) as { message: string }).message).toBe("Project not found");
  const s1b = await rafi.api.post(`projects/${pb.id}/inbound-email/test`, { data: { from: "client@example.com", subject: "probe", text: "x" } });
  expect(s1b.status()).toBe(404);
  expect(((await s1b.json()) as { message: string }).message).toBe("Project not found");
  const s2 = await sakifInA.get(`projects/${pb.id}/inbound-email`);
  expect(s2.status()).toBe(404);
  expect(((await s2.json()) as { message: string }).message).toBe("Project not found");
  expect(await tasksIn(b.ownerApi, pb.listId)).toEqual([]);
  // control: the same calls on a project of the caller's own organization work
  expect((await rafi.api.get(`projects/${a.proj.id}/inbound-email`)).status()).toBe(200);
  expect((await b.ownerApi.get(`projects/${pb.id}/inbound-email`)).status()).toBe(200);

  // 3: mail to PB's address from Rafi's e-mail: a task in Org B made by PB's lead
  const res = await postInbound(postmarkMail({ from: rafiEmail, fromName: "Rafi", to: bAddr.address, subject: "From an Org A member", text: "hello" }));
  expect([200, 201]).toContain(res.status);
  expect(res.body).toMatchObject({ ok: true, kind: "task", projectId: pb.id });
  expect((await tasksIn(b.ownerApi, pb.listId)).map((t) => t.id)).toEqual([res.body.taskId]);
  expect(await creatorOf(b.ownerApi, res.body.taskId)).toBe(b.owner.id);
  expect(await tasksIn(a.ws.ownerApi, a.proj.listId)).toEqual([]); // nothing in Org A

  // T13 (the case's P2 note): an Org A member who is not on project PA reads PA's address by id
  const probe = await rafi.api.get(`projects/${a.proj.id}/inbound-email`);
  test.info().annotations.push({ type: "note", description: `T13: Rafi, who is not a member of project PA, GET /projects/PA/inbound-email answers ${probe.status()} (the case notes that any member of the organization can read any project's address by id; it should follow project access) - P2.` });
});
