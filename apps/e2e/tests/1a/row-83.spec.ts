import { request } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { API_URL, WEB_URL } from "../../src/stack-env.js";
import { apiLog, apiSignIn, bearer, openSettingsSection, subjectOf, uiSignIn, withSql } from "./auth-helpers.js";
import { email, json, makeSpace, makeTask, workspace } from "./b-helpers.js";

/** ARRANGEMENT: the invite e-mail (and its link) has no local sink and no API returns the token, so the test reads it from invitations.token to open the link. */
async function tokenOfInvitation(invitationId: string): Promise<string> {
  const [row] = await withSql((sql) => sql<{ token: string }[]>`select token from invitations where id = ${invitationId}`);
  return row!.token;
}

/** What the public invite link's landing page reads (no credentials: the token is the secret). */
async function landingOf(token: string): Promise<{ status: string; email: string }> {
  const ctx = await request.newContext({ baseURL: `${API_URL}/` });
  try {
    return await json(await ctx.get(`public/invitations/${token}`), "invitation landing");
  } finally {
    await ctx.dispose();
  }
}

test("TC-83-01 Invite a new address as Team member", async ({ blocked }) => {
  blocked("no-email-sink: the expected e-mail (subject 'Sajol invited you to 4S Digital on 4S PM Tool', body '…added you to 4S Digital as a team member…', link '/?invite=<token>') goes through Resend, which has no local sink and no RESEND_API_KEY here; a partial check of the other clauses would not count as a pass");
});

test("TC-83-02 Invitee accepts by signing up with the invited address", async ({ browser, baseline, caseDrift }) => {
  caseDrift("case calls the page 'My Tasks'; the app's sidebar entry and page heading are 'My Work' (/my-work). Same page, same content.");
  const ws = await workspace(baseline.orgA.id, "Invite Co");
  const sajol = await ws.add("admin", "Sajol");
  const newhire = email("newhire");
  const inv = await json<{ id: string; invitationId: string; pending: boolean }>(await sajol.api.post("members/invite", { data: { email: newhire, name: "New Hire", role: "member" } }), "invite");
  expect(inv.pending).toBe(true);
  const space = await makeSpace(ws.ownerApi, "Work");
  const task = await makeTask(ws.ownerApi, space.firstListId, "Pre-assigned to the placeholder", { assigneeIds: [inv.id] });
  const token = await tokenOfInvitation(inv.invitationId);
  const pw = "Str0ngPassw0rd!";
  const logFrom = apiLog().length; // only text written after the sign-up counts

  // 1-3: open the link in a fresh browser, read the banner, sign up.
  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await page.goto(`/?invite=${token}`);
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
  await expect(page.getByText(`Sajol invited you to Invite Co as Team member. Create your account (or sign in) with ${newhire} and you're in.`, { exact: true })).toBeVisible();
  await expect(page.getByLabel("Work email")).toHaveValue(newhire);
  await page.getByLabel("Full name").fill("New Hire");
  await page.getByLabel("Password", { exact: true }).fill(pw);
  const me = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/auth/me" && r.status() === 200);
  await page.getByRole("button", { name: "Create account" }).click();
  await me;

  // 4: /auth/me returns the membership; the pre-assigned task is in My Work.
  const session = await apiSignIn(newhire, pw);
  expect(session.status).toBeLessThan(300);
  const meBody = await json<{ memberships: { organizationId: string; role: string }[] }>(await (await bearer(session.token!)).get("auth/me"), "auth/me");
  expect(meBody.memberships.find((m) => m.organizationId === ws.orgId)?.role).toBe("member");
  await page.goto("/my-work");
  await expect(page.getByRole("heading", { name: "My Work" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Pre-assigned to the placeholder" })).toBeVisible();
  const mine = await json<{ id: string }[]>(await (await bearer(session.token!, ws.orgId)).get("tasks/mine"), "tasks/mine");
  expect(mine.map((t) => t.id)).toContain(task.id);

  // invitations.accepted_at set: the public landing endpoint reports status 'accepted' (it is derived from accepted_at).
  expect((await landingOf(token)).status).toBe("accepted");
  await ctx.close();

  // As Sajol: the 'Invited' badge is gone and the pending list is empty.
  expect(await json<unknown[]>(await sajol.api.get("invitations"), "invitations")).toEqual([]);
  const sctx = await browser.newContext({ baseURL: WEB_URL });
  const spage = await sctx.newPage();
  await uiSignIn(spage, sajol.acct.email, sajol.acct.password);
  await openSettingsSection(spage, "People & roles");
  const row = spage.getByRole("row").filter({ hasText: newhire });
  await expect(row).toBeVisible();
  await expect(row.getByText("Invited", { exact: true })).toHaveCount(0);
  await expect(spage.getByText(/Pending invitations/)).toHaveCount(0);
  await sctx.close();
  const sub = await subjectOf(inv.id);
  expect(sub.startsWith("invite|")).toBe(false);
  await expect.poll(() => apiLog().slice(logFrom), { timeout: 5000 }).toContain(`linked existing user ${newhire} to subject ${sub}`);
});

test("TC-83-05 Member and guest cannot invite, list, resend or revoke", async ({ browser, api, baseline }) => {
  // Positive control: an admin can do all four on a real invitation.
  const ws = await workspace(baseline.orgA.id, "Invite RBAC Co");
  const admin = await ws.add("admin", "Sajol");
  const inv = await json<{ invitationId: string }>(await admin.api.post("members/invite", { data: { email: email("pending"), role: "member" } }), "invite");
  expect((await admin.api.get("invitations")).status()).toBe(200);
  expect((await admin.api.post(`invitations/${inv.invitationId}/resend`)).status()).toBeLessThan(300);

  // UI: the admin sees the invite form and the pending list (control); a member of the same workspace sees neither.
  const member = await ws.add("member", "Rafi");
  const actx = await browser.newContext({ baseURL: WEB_URL });
  const apage = await actx.newPage();
  await uiSignIn(apage, admin.acct.email, admin.acct.password);
  await openSettingsSection(apage, "People & roles");
  await expect(apage.getByRole("heading", { name: "Invite by e-mail" })).toBeVisible();
  await expect(apage.getByRole("button", { name: "Send invite" })).toBeVisible();
  await expect(apage.getByText("Pending invitations · 1")).toBeVisible();
  await actx.close();
  const mctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await mctx.newPage();
  await uiSignIn(page, member.acct.email, member.acct.password);
  await openSettingsSection(page, "People & roles");
  await expect(page.getByRole("heading", { name: "People & roles" })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: admin.acct.email })).toBeVisible(); // the page did render its people table
  await expect(page.getByRole("heading", { name: "Invite by e-mail" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send invite" })).toHaveCount(0);
  await expect(page.getByText(/Pending invitations/)).toHaveCount(0);
  await mctx.close();

  const someId = inv.invitationId; // another workspace's id: the role check must reject before any lookup
  for (const who of ["rafi", "nadia"] as const) {
    const a = await api(who);
    const calls = [
      await a.post("members/invite", { data: { email: email("x"), role: "member" } }),
      await a.get("invitations"),
      await a.post(`invitations/${someId}/resend`),
      await a.delete(`invitations/${someId}`),
    ];
    for (const r of calls) {
      expect(r.status(), `${who} ${r.url()}`).toBe(403);
      expect((await r.json()).message).toBe("Requires role: owner or admin");
    }
  }
  // Nothing was revoked by the denied calls.
  expect((await json<{ id: string }[]>(await admin.api.get("invitations"))).map((i) => i.id)).toContain(inv.invitationId);
});

test("TC-83-07 Revoke stops the link and removes the placeholder membership", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Revoke Co");
  const admin = await ws.add("admin", "Sajol");
  const newhire = email("newhire");
  const inv = await json<{ id: string; invitationId: string }>(await admin.api.post("members/invite", { data: { email: newhire, name: "New Hire", role: "member" } }), "invite");
  const token = await tokenOfInvitation(inv.invitationId);
  // Before: the placeholder is listed with the Invited flag, and the link says pending.
  expect((await json<{ id: string; pending: boolean }[]>(await admin.api.get("members"))).find((m) => m.id === inv.id)?.pending).toBe(true);
  expect((await landingOf(token)).status).toBe("pending");

  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, admin.acct.email, admin.acct.password);
  await openSettingsSection(page, "People & roles");
  const pendingBox = page.locator("li").filter({ hasText: newhire });
  const del = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/invitations/${inv.invitationId}` && r.request().method() === "DELETE");
  await pendingBox.getByRole("button", { name: "Revoke" }).click();
  const res = await del;
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ id: inv.invitationId, revoked: true });
  await expect(page.getByRole("row").filter({ hasText: newhire })).toHaveCount(0); // gone from People
  expect((await json<{ id: string }[]>(await admin.api.get("members?includeDeactivated=true"))).map((m) => m.id)).not.toContain(inv.id); // membership row deleted
  expect(await json<unknown[]>(await admin.api.get("invitations"))).toEqual([]);

  // Feed: invite_revoked.
  const audit = await json<{ entries: { action: string; entityId: string }[] }>(await ws.ownerApi.get("audit"), "audit");
  expect(audit.entries.some((e) => e.action === "invite_revoked" && e.entityId === inv.invitationId)).toBe(true);

  // The link now says revoked (amber banner).
  const ctx2 = await browser.newContext({ baseURL: WEB_URL }); // fresh browser: the admin's session must not be in play
  const link = await ctx2.newPage();
  await link.goto(`/?invite=${token}`);
  const banner = link.getByText("This invitation was revoked. Ask your project manager for a new one.", { exact: true });
  await expect(banner).toBeVisible();
  await expect(banner).toHaveClass(/amber/);

  // Step 4: signing up anyway creates the account but no membership -> CreateOrgPage; no access to the workspace.
  await link.getByRole("button", { name: "Create an account" }).click().catch(() => {}); // the revoked link opens in sign-in mode
  await expect(link.getByRole("heading", { name: "Create your account" })).toBeVisible();
  await link.getByLabel("Full name").fill("New Hire");
  await link.getByLabel("Work email").fill(newhire);
  await link.getByLabel("Password", { exact: true }).fill("Str0ngPassw0rd!");
  await link.getByRole("button", { name: "Create account" }).click();
  await expect(link.getByRole("heading", { name: "Create your workspace" })).toBeVisible({ timeout: 30_000 });
  const s = await apiSignIn(newhire, "Str0ngPassw0rd!");
  const meBody = await json<{ memberships: { organizationId: string }[] }>(await (await bearer(s.token!)).get("auth/me"), "auth/me");
  expect(meBody.memberships.map((m) => m.organizationId)).not.toContain(ws.orgId);
  const scoped = await (await bearer(s.token!, ws.orgId)).get("members");
  expect(scoped.status()).toBe(403);
  await ctx.close();
  await ctx2.close();
});

test("TC-83-12 Invitation operations are tenant-scoped", async ({ baseline }) => {
  // "Dotbox" = a second throwaway workspace; "4S" = the first. Sajol is admin of 4S only.
  const a = await workspace(baseline.orgA.id, "Tenant Four S");
  const b = await workspace(baseline.orgA.id, "Tenant Dotbox");
  const sajol = await a.add("admin", "Sajol");
  const own = await json<{ invitationId: string }>(await sajol.api.post("members/invite", { data: { email: email("own"), role: "member" } }), "invite own");
  const foreign = await json<{ invitationId: string }>(await b.ownerApi.post("members/invite", { data: { email: email("foreign"), role: "member" } }), "invite foreign");

  // Positive control: the same calls on 4S's own invitation work.
  expect((await sajol.api.post(`invitations/${own.invitationId}/resend`)).status()).toBeLessThan(300);

  const resend = await sajol.api.post(`invitations/${foreign.invitationId}/resend`);
  expect(resend.status()).toBe(404);
  expect((await resend.json()).message).toBe("Invitation not found");
  const del = await sajol.api.delete(`invitations/${foreign.invitationId}`);
  expect(del.status()).toBe(404);
  expect((await del.json()).message).toBe("Invitation not found");
  const list = await json<{ id: string }[]>(await sajol.api.get("invitations"));
  expect(list.map((i) => i.id)).toEqual([own.invitationId]);
  // Dotbox's invitation is untouched.
  expect((await json<{ id: string }[]>(await b.ownerApi.get("invitations"))).map((i) => i.id)).toEqual([foreign.invitationId]);
});
