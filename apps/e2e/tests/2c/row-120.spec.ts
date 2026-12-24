import { test, expect } from "../../src/fixtures.js";
import { WEB_URL } from "../../src/stack-env.js";
import { apiLog } from "../1a/auth-helpers.js";
import { accessOf, apiCall, auditOf, crm, guestProject, inviteClient, json, localDay, makeProject, mkMilestone, openAnon, publicCall, refusal, riverside, signIn, workspace, type AccessRow } from "./helpers.js";
import type { APIRequestContext } from "@playwright/test";

type Engagement = { id: string; kind: string }[];
const engagementOf = async (admin: APIRequestContext, projectId: string) => json<Engagement>(await admin.get(`portal/engagement/${projectId}`), "engagement");
const clientsRow = (page: import("@playwright/test").Page, email: string) => page.getByTestId("client-access").getByRole("listitem").filter({ hasText: email });
const ACTIONS = ["Copy link", "Resend", "Revoke"] as const;

async function withProject(baseline: { orgA: { id: string } }, name: string, who: { rafi?: boolean; nadia?: boolean; kim?: boolean } = {}) {
  const c = await crm(baseline.orgA.id, name, { sajol: true, ...who });
  const proj = await makeProject(c.ws.ownerApi, "Riverside", { leadId: c.sajol!.acct.id });
  return { ...c, proj };
}

test("TC-120-01 Invite a client with name and expiry sends the email and lists an active link", async ({ browser, baseline, uid, caseDrift, blocked }) => {
  caseDrift("Expiry '2026-10-31' is in the past on the run date; it becomes a date 45 days after the run date (the case's own '2026-10-31T23:59:59.000Z' / '10/31/2026' pattern is kept, with that date). 'kim@dotbox.com' → 'kim-<uid>@dotbox.com'. 'Sajol shared the <Org> client portal with you' is read from the API's own send log line (the mailer logs recipient and subject when no mail provider is configured), not from a mailbox.");
  const tag = uid();
  const f = await withProject(baseline, "CRM Invite Co");
  const email = `kim-${tag}@dotbox.com`;
  const day = localDay(45);
  const logStart = apiLog().length;
  const { page, ctx } = await signIn(browser, f.sajol!.acct);
  await page.goto(`/projects/${f.proj.id}`);
  const card = page.getByTestId("client-access");
  await expect(card.getByText("No client links yet.")).toBeVisible();
  // 1-2: the form
  await page.getByPlaceholder("client@company.com").fill(email);
  await page.getByPlaceholder("Name (optional)").fill("Mr. Kim");
  await page.getByLabel("Expiry date").fill(day);
  const [res] = await Promise.all([page.waitForResponse(apiCall("portal/access", "POST")), page.getByRole("button", { name: "Invite", exact: true }).click()]);
  expect(res.status()).toBe(201);
  const row = (await res.json()) as AccessRow;
  expect(row.status).toBe("active");
  expect(row.expiresAt).toBe(`${day}T23:59:59.000Z`);
  expect(row.link).toMatch(new RegExp(`^${WEB_URL}/portal/[A-Za-z0-9_-]{32}$`));
  expect(row.email).toBe(email);
  expect(row.name).toBe("Mr. Kim");
  // the card
  const li = clientsRow(page, email);
  await expect(li).toHaveCount(1);
  await expect(li).toContainText(`Mr. Kim · ${email}`);
  const until = new Date(row.expiresAt!).toLocaleDateString("en-US", { timeZone: "UTC" }); // the day that was picked, wherever the reader is
  const sentOn = new Date().toLocaleDateString("en-US");
  await expect(li).toContainText(`until ${until} · never opened · sent ${sentOn}`);
  await expect(li.getByText("active", { exact: true })).toBeVisible();
  for (const a of ACTIONS) await expect(li.getByRole("button", { name: a })).toBeVisible();
  // the API list agrees
  const listed = (await accessOf(f.ws.ownerApi, f.proj.id)).find((a) => a.id === row.id)!;
  expect(listed).toMatchObject({ status: "active", name: "Mr. Kim", lastOpenedAt: null });
  expect(listed.lastSentAt).toBeTruthy();
  // 3: what the mailer was asked to send (the log line is the only trace of an app e-mail on this stack)
  const subject = `Sajol shared the CRM Invite Co client portal with you`;
  await expect.poll(() => apiLog().slice(logStart).includes(`[email not configured] to=${email} subject="${subject}"`), { message: "the mailer's log line for this invite" }).toBe(true);
  test.info().annotations.push({ type: "note", description: "T13: the API log shows the invite was handed to the mailer with the recipient and the subject 'Sajol shared the <Org> client portal with you'; the body is not logged" });
  await ctx.close();
  blocked(`no-email-sink: the e-mail clause of step 3 ('Email to kim@dotbox.com ... body includes "Riverside", "This link works until 10/31/2026" and "Keep the link private; it is your access." with the /portal/<token> link'): the mailer has no provider here (RESEND_API_KEY unset) and only logs recipient and subject, so the body can't be read; every other clause (POST 201 body, expiresAt, link shape, row text, active pill, list) was checked and passed`);
});

test("TC-120-04 Revoke stops access immediately and is auditable", async ({ browser, baseline, caseDrift, finding }) => {
  finding("Step 4: the project's activity feed does not show the revocation. guest_revoked (and guest_invited) are recorded with entityType 'invitation' (PortalService.revokeAccess), but ActivityService.listForProject only selects list/project/stage/milestone/document/task entities, so GET /projects/<id>/activity and the feed on the project page never list it. The entry exists in the organisation audit log (GET /audit?entityType=invitation) with the email and Sajol as actor, which is asserted and passes.");
  caseDrift("'Guest has the portal open in another browser' = a fresh context with no storage that opened the portal first; 'curl' = a request with no credentials; the guest sees the API's own message ('This link isn't valid any more') under the heading. 'Open the project activity feed' → the project's activity (GET /projects/<id>/activity, which the feed on the project page renders) AND the audit log (GET /audit), because that is where guest_revoked is recorded.");
  const f = await withProject(baseline, "CRM Revoke Co");
  const r = await riverside(f.ws.ownerApi, { leadId: f.sajol!.acct.id });
  const row = (await accessOf(f.ws.ownerApi, r.project.id)).find((a) => a.email === r.access.email)!;

  const guest = await openAnon(browser, `/portal/${r.token}`, (pg) => pg.getByRole("heading", { level: 1, name: "Riverside", exact: true }));
  const { page, ctx } = await signIn(browser, f.sajol!.acct);
  await page.goto(`/projects/${r.project.id}`);
  const li = clientsRow(page, row.email);
  await expect(li.getByText("active", { exact: true })).toBeVisible();
  // 1: Revoke
  const [res] = await Promise.all([page.waitForResponse(apiCall(`portal/access/${row.id}`, "DELETE")), li.getByRole("button", { name: "Revoke" }).click()]);
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ id: row.id, revoked: true });
  await expect(li.getByText("revoked", { exact: true })).toBeVisible();
  for (const a of ACTIONS) await expect(li.getByRole("button", { name: a })).toHaveCount(0);
  expect((await accessOf(f.ws.ownerApi, r.project.id)).find((a) => a.id === row.id)!.status).toBe("revoked");
  // 2: the guest reloads
  await guest.page.reload();
  await expect(guest.page.getByRole("heading", { name: "This link isn't valid" })).toBeVisible({ timeout: 5000 });
  await expect(guest.page.getByText("This link isn't valid any more")).toBeVisible();
  await expect(guest.page.getByRole("heading", { level: 1, name: "Riverside" })).toHaveCount(0);
  // 3: curl
  const c = await guestProject(r.token, r.project.id);
  expect(c.status).toBe(404);
  // control: a second, still active link of the same project works
  const other = await inviteClient(f.ws.ownerApi, [r.project.id]);
  expect((await guestProject(other.token, r.project.id)).status).toBe(200);
  // 4: auditable
  const audit = (await auditOf(f.ws.ownerApi, "invitation", row.id)).filter((e) => e.action === "guest_revoked");
  expect(audit).toHaveLength(1);
  expect(audit[0]!.actor?.id).toBe(f.sajol!.acct.id);
  expect(audit[0]!.changes).toEqual([{ field: "email", from: row.email, to: null }]);
  const feed = await json<{ entries: { action: string; entityType: string }[] }>(await f.ws.ownerApi.get(`projects/${r.project.id}/activity`), "project activity");
  expect.soft(feed.entries.filter((e) => e.action === "guest_revoked"), "the project's activity feed lists guest_revoked").toHaveLength(1);
  await ctx.close();
  await guest.ctx.close();
});

test("TC-120-05 Expired link answers 403 with guidance and shows the expired pill", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'expiresAt = now − 1 hour (set via API or DB)': set through POST /portal/access, which accepts a past date. 'No portal_events row is written' is read through GET /portal/engagement/<project> (the API that lists the events), with a control that an active link does write one.");
  const f = await withProject(baseline, "CRM Expired Co");
  const admin = f.ws.ownerApi;
  const past = new Date(Date.now() - 3600_000).toISOString();
  const { row, token } = await inviteClient(admin, [f.proj.id], { expiresAt: past });
  expect(row.status).toBe("expired");
  const before = (await engagementOf(admin, f.proj.id)).length;

  // 1: the Client access card
  const { page, ctx } = await signIn(browser, f.sajol!.acct);
  await page.goto(`/projects/${f.proj.id}`);
  const li = clientsRow(page, row.email);
  const pill = li.getByText("expired", { exact: true });
  await expect(pill).toBeVisible();
  await expect(pill, "amber").toHaveClass(/text-amber-800/);
  for (const a of ACTIONS) await expect(li.getByRole("button", { name: a })).toHaveCount(0);
  await ctx.close();
  // 2: the guest's page
  const guest = await openAnon(browser, `/portal/${token}`, (pg) => pg.getByRole("heading", { name: "This link isn't valid" }));
  await expect(guest.page.getByText("This link has expired - ask your project manager for a new one")).toBeVisible();
  await guest.ctx.close();
  // 3: curl
  const c = await publicCall("get", `public/portal/${token}`);
  expect(c.status).toBe(403);
  expect(c.body.message).toBe("This link has expired - ask your project manager for a new one");
  expect((await publicCall("get", `public/portal/${token}/projects/${f.proj.id}`)).status).toBe(403);
  expect((await engagementOf(admin, f.proj.id)).length, "no event for the expired link").toBe(before);
  // control: an active link of the same project does log an event
  const live = await inviteClient(admin, [f.proj.id]);
  expect((await publicCall("get", `public/portal/${live.token}`)).status).toBe(200);
  expect((await engagementOf(admin, f.proj.id)).length).toBe(before + 1);
});

test("TC-120-07 Revoked token cannot be reused, replayed or resurrected", async ({ baseline, caseDrift }) => {
  caseDrift("Step 3's resend and step 4's PATCH/POST are made as the workspace owner (Sajol's role is admin; both can resend). 'No events logged / no decision saved' are read from GET /portal/engagement/<project> and from the milestone's own clientDecision. The 20 replays are issued one after another.");
  const f = await withProject(baseline, "CRM Revoked Co");
  const admin = f.ws.ownerApi;
  const ms = await mkMilestone(admin, f.proj.id, "Design sign-off", { clientVisible: true });
  const { row, token } = await inviteClient(admin, [f.proj.id]);
  // control: the token works and logs an event while active
  expect((await guestProject(token, f.proj.id)).status).toBe(200);
  expect((await publicCall("post", `public/portal/${token}/projects/${f.proj.id}/decisions`, { kind: "milestone", id: ms.id, decision: "approved" })).status).toBeLessThan(300);
  const events = (await engagementOf(admin, f.proj.id)).length;
  expect(events).toBeGreaterThan(0);
  // the decision's timestamp is the baseline the revoked token must not change
  const decidedBefore = (await json<{ id: string; clientDecidedAt: string | null }[]>(await admin.get(`projects/${f.proj.id}/milestones`), "milestones")).find((m) => m.id === ms.id)!.clientDecidedAt;
  expect(decidedBefore, "control: the active token's decision was saved").toBeTruthy();

  expect((await admin.delete(`portal/access/${row.id}`)).status()).toBe(200);
  // 1: 20 replays
  for (let i = 0; i < 20; i++) {
    const r = await publicCall("get", `public/portal/${token}`);
    expect(r.status, `replay ${i + 1}`).toBe(404);
  }
  // 2: a decision with the revoked token
  const d = await publicCall("post", `public/portal/${token}/projects/${f.proj.id}/decisions`, { kind: "milestone", id: ms.id, decision: "changes_requested", note: "after revoke" });
  expect(d.status).toBe(404);
  expect((await engagementOf(admin, f.proj.id)).length, "no further events").toBe(events);
  const after = (await json<{ id: string; clientDecision: string | null; clientDecidedAt: string | null; clientDecisionNote: string | null }[]>(await admin.get(`projects/${f.proj.id}/milestones`), "milestones")).find((m) => m.id === ms.id)!;
  expect(after.clientDecision, "the revoked token's decision was not saved").toBe("approved");
  expect(after.clientDecidedAt).toBe(decidedBefore);
  expect(after.clientDecisionNote).not.toBe("after revoke");
  // 3: resend
  const rs = await admin.post(`portal/access/${row.id}/resend`);
  expect(rs.status()).toBe(400);
  expect(await refusal(rs)).toBe("This link was revoked - create a new one");
  // 4: un-revoke attempts
  for (const call of [admin.patch(`portal/access/${row.id}`, { data: { revokedAt: null } }), admin.post(`portal/access/${row.id}`, { data: {} }), admin.put(`portal/access/${row.id}`, { data: {} })]) {
    const r = await call;
    expect(r.status()).toBe(404);
    expect(await refusal(r)).toMatch(/Cannot (PATCH|POST|PUT) /);
  }
  expect((await accessOf(admin, f.proj.id)).find((a) => a.id === row.id)!.status, "still revoked").toBe("revoked");
  expect((await publicCall("get", `public/portal/${token}`)).status).toBe(404);
});

test("TC-120-09 Guest and client roles cannot create, resend or revoke links", async ({ browser, baseline, caseDrift }) => {
  caseDrift("Orbit has no client membership role (the ruling maps 'client' to a second guest): 'Nadia (guest) and a client-role user' = Nadia and Kim, both guest-role workspace members and project members of Riverside. The row they try to resend and revoke is one the workspace owner made. The positive control is the owner's own create/resend/revoke on the same project.");
  const f = await withProject(baseline, "CRM Invite RBAC Co", { nadia: true, kim: true });
  const admin = f.ws.ownerApi;
  for (const g of [f.nadia!, f.kim!]) await json(await admin.post(`projects/${f.proj.id}/members`, { data: { userIds: [g.acct.id] } }), "add guest to project");
  const { row } = await inviteClient(admin, [f.proj.id]);
  const rowsBefore = (await accessOf(admin, f.proj.id)).length;

  for (const [name, who] of [["Nadia", f.nadia!], ["Kim", f.kim!]] as const) {
    const c1 = await who.api.post("portal/access", { data: { email: `x-${name.toLowerCase()}@orbit-e2e.test`, projectIds: [f.proj.id], send: false } });
    expect(c1.status(), `${name} create`).toBe(403);
    const c2 = await who.api.post(`portal/access/${row.id}/resend`);
    expect(c2.status(), `${name} resend`).toBe(403);
    const c3 = await who.api.delete(`portal/access/${row.id}`);
    expect(c3.status(), `${name} revoke`).toBe(403);
  }
  const after = await accessOf(admin, f.proj.id);
  expect(after).toHaveLength(rowsBefore);
  expect(after.find((a) => a.id === row.id)!.status).toBe("active");
  // 4: the UI: the list without the form or the buttons; the owner has both (control)
  for (const who of [f.nadia!, f.kim!]) {
    const { page, ctx } = await signIn(browser, who.acct);
    await page.goto(`/projects/${f.proj.id}`);
    const card = page.getByTestId("client-access");
    await expect(card.getByRole("listitem").filter({ hasText: row.email })).toHaveCount(1);
    await expect(page.getByTestId("client-invite-form")).toHaveCount(0);
    for (const a of ACTIONS) await expect(card.getByRole("button", { name: a })).toHaveCount(0);
    await ctx.close();
  }
  const own = await signIn(browser, f.sajol!.acct);
  await own.page.goto(`/projects/${f.proj.id}`);
  await expect(own.page.getByTestId("client-invite-form")).toBeVisible();
  for (const a of ACTIONS) await expect(own.page.getByTestId("client-access").getByRole("button", { name: a })).toHaveCount(1);
  await own.ctx.close();
  expect((await admin.post(`portal/access/${row.id}/resend`)).status()).toBeLessThan(300);
});

test("TC-120-11 Cross-organisation ids are rejected on create, resend and revoke", async ({ baseline, uid, caseDrift, finding }) => {
  finding("Steps 1 and 4: for an owner or admin, ProjectAccessService.assertProject lets any project id through (canSeeProject returns true when visibleProjectIds is null, without checking the project exists in the organisation). So POST /portal/access with org B's project id answers 400 'Pick at least one project' (the answer for any unknown id) instead of 404 'Project not found', and GET /portal/access?projectId=<P_B> answers 200 [] instead of 404. Nothing of org B is disclosed (a random unknown id answers identically, which the test asserts) and no row is created; steps 2 and 3 answer 404 'Access link not found' as the case says.");
  caseDrift("'No email is sent' is read from the API log: the mailer writes one '[email not configured] to=<address>' line for every send it is asked to make, so the log text written after the requests must not mention org B's invitee, while a resend by B's own owner (the control) does write one. 'Org B project id P_B and access id A_B' are created by a second throwaway workspace's owner.");
  const tag = uid();
  const a = await withProject(baseline, "CRM Invite Tenant A");
  const b = await workspace(baseline.orgA.id, "CRM Invite Tenant B", "Omar");
  const pb = await makeProject(b.ownerApi, "Beta");
  const victim = `victim-${tag}@orbit-e2e.test`;
  const { row: ab } = await inviteClient(b.ownerApi, [pb.id], { email: victim, send: false });
  const bBefore = (await accessOf(b.ownerApi, pb.id)).find((x) => x.id === ab.id)!;
  expect(bBefore.status).toBe("active");
  const logStart = apiLog().length;

  const sajol = a.sajol!.api;
  const r1 = await sajol.post("portal/access", { data: { email: `z-${tag}@orbit-e2e.test`, projectIds: [pb.id] } });
  expect.soft(r1.status()).toBe(404);
  expect.soft(await refusal(r1)).toBe("Project not found");
  const rUnknown = await sajol.post("portal/access", { data: { email: `z-${tag}@orbit-e2e.test`, projectIds: ["00000000-0000-4000-8000-000000000000"] } });
  expect(r1.status(), "an unknown id answers like org B's id (no existence is confirmed)").toBe(rUnknown.status());
  expect(await refusal(r1)).toBe(await refusal(rUnknown));
  const r2 = await sajol.post(`portal/access/${ab.id}/resend`);
  expect(r2.status()).toBe(404);
  expect(await refusal(r2)).toBe("Access link not found");
  const r3 = await sajol.delete(`portal/access/${ab.id}`);
  expect(r3.status()).toBe(404);
  expect(await refusal(r3)).toBe("Access link not found");
  const r4 = await sajol.get(`portal/access?projectId=${pb.id}`);
  expect.soft(r4.status()).toBe(404);
  expect(await r4.text(), "B's row is not disclosed by the answer").not.toContain(victim);
  // B's row is untouched, and nothing was mailed
  const bAfter = (await accessOf(b.ownerApi, pb.id)).find((x) => x.id === ab.id)!;
  expect(bAfter).toEqual(bBefore);
  expect(bAfter.revokedAt).toBeNull();
  expect((await accessOf(b.ownerApi, pb.id)), "no row was added to B").toHaveLength(1);
  expect(apiLog().slice(logStart), "the mailer was not asked to send to B's invitee or to the new address").not.toMatch(new RegExp(`to=(${victim}|z-${tag}@)`));
  // control: B's own owner resending does reach the mailer
  expect((await b.ownerApi.post(`portal/access/${ab.id}/resend`)).status()).toBeLessThan(300);
  await expect.poll(() => apiLog().slice(logStart).includes(`[email not configured] to=${victim}`), { message: "control: a legitimate resend is logged" }).toBe(true);
});
