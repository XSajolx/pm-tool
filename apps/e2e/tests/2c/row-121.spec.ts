import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { openDoc } from "../1c/helpers.js";
import { apiCall, countTitled, createDoc, crm, docOf, getDoc, inboxRows, inviteClient, json, makeProject, messageOf, mkMilestone, notificationsOf, openAnon, para, publicCall, signIn } from "./helpers.js";

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const decisionsPath = (token: string, projectId: string) => `public/portal/${token}/projects/${projectId}/decisions`;
type Engagement = { id: string; kind: string; label: string | null; entityId: string | null; note: string | null }[];
const engagementOf = async (api: APIRequestContext, projectId: string) => json<Engagement>(await api.get(`portal/engagement/${projectId}`), "engagement");
const milestoneRow = async (api: APIRequestContext, projectId: string, id: string) => {
  const row = (await json<any[]>(await api.get(`projects/${projectId}/milestones`), "milestones")).find((m) => m.id === id);
  expect(row, `milestone ${id}`).toBeTruthy();
  return row as { id: string; clientDecision: string | null; clientDecidedAt: string | null; clientDecidedBy: string | null; clientDecisionNote: string | null };
};

/** A doc in the project, flagged client-visible afterwards (create does not take the flag). */
async function visibleDoc(api: APIRequestContext, projectId: string, title: string) {
  const doc = await createDoc(api, { title, content: docOf(para(title)), body: title, projectId });
  await json(await api.patch(`documents/${doc.id}`, { data: { clientVisible: true } }), "flag doc client-visible");
  return doc;
}

/** A workspace with Sajol (admin, project lead), Rafi (member on the project) and Mina (admin, not involved); Riverside with a client link. */
async function portalSet(baseline: { orgA: { id: string } }, name: string) {
  const c = await crm(baseline.orgA.id, name, { sajol: true, rafi: true });
  const mina = await c.ws.add("admin", "Mina");
  const proj = await makeProject(c.ws.ownerApi, "Riverside", { leadId: c.sajol!.acct.id });
  await json(await c.ws.ownerApi.post(`projects/${proj.id}/members`, { data: { userIds: [c.rafi!.acct.id] } }), "add Rafi to Riverside");
  const invite = await inviteClient(c.ws.ownerApi, [proj.id]);
  return { ...c, mina, proj, ...invite };
}

test("TC-121-01 Approve a milestone with a note from the portal", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'Mr. Kim (kim@dotbox.com)' → the access row's name 'Mr. Kim' with a generated client address, so the expected text quotes that address; POST …/decisions answers 201 where the case says 200 (NestJS default, no @HttpCode); 'Riverside', 'Sajol' (lead and creator) and 'Rafi' (requested sign-off) live in a throwaway workspace. 'Query milestones row in the DB/API' is read through GET /projects/:id/milestones, which returns the three client-decision columns.");
  const f = await portalSet(baseline, "CRM Portal Approve Co");
  const ms = await mkMilestone(f.sajol!.api, f.proj.id, "Design sign-off", { clientVisible: true, targetDate: "2027-03-01T00:00:00.000Z" });
  await json(await f.rafi!.api.post(`milestones/${ms.id}/signoff`, { data: {} }), "Rafi requests sign-off");
  const who = `Mr. Kim (${f.row.email})`;

  const { page, ctx } = await openAnon(browser, `/portal/${f.token}`, (p) => p.getByRole("heading", { level: 1, name: "Riverside", exact: true }));
  const row = page.getByRole("listitem").filter({ hasText: "Design sign-off" });
  await expect(row).toHaveCount(1);
  await expect(row.getByText(/Approved by/)).toHaveCount(0);
  await row.getByRole("button", { name: "✓ Approve", exact: true }).click();
  await row.getByPlaceholder("Add a note (optional)").fill("Looks great");
  const [res] = await Promise.all([page.waitForResponse(apiCall(decisionsPath(f.token, f.proj.id), "POST")), row.getByRole("button", { name: "Confirm approval", exact: true }).click()]);
  expect([200, 201]).toContain(res.status());
  const body = (await res.json()) as { ok: boolean; decision: string; decidedAt: string };
  expect(body).toEqual({ ok: true, decision: "approved", decidedAt: expect.any(String) });
  expect(res.request().postDataJSON()).toEqual({ kind: "milestone", id: ms.id, decision: "approved", note: "Looks great" });

  // 3: the row after the refetch
  await expect(row).toContainText(`✓ Approved by ${who} on ${fmtDate(body.decidedAt)} · “Looks great”`);

  // 4: the stored row
  const stored = await milestoneRow(f.ws.ownerApi, f.proj.id, ms.id);
  expect(stored.clientDecision).toBe("approved");
  expect(stored.clientDecidedBy).toBe(who);
  expect(stored.clientDecisionNote).toBe("Looks great");
  expect(stored.clientDecidedAt).toBe(body.decidedAt);
  await ctx.close();
});

test("TC-121-02 Request changes on a document requires a note", async ({ browser, baseline, caseDrift, finding }) => {
  caseDrift("POST …/decisions answers 201 where the case says 200 (NestJS default). 'Scope' is the client-visible doc of a throwaway workspace. 'Team doc shows changes requested with the note' is read from the document the API returns (clientDecision / clientDecisionNote); the doc page itself has no place that shows a client decision, see the finding.");
  const f = await portalSet(baseline, "CRM Portal Changes Co");
  const admin = f.ws.ownerApi;
  const doc = await visibleDoc(admin, f.proj.id, "Scope");
  const NOTE = "Section 3 is missing pricing tiers";
  const TITLE = "Client requested changes: Scope";
  const before = { sajol: countTitled(await notificationsOf(f.sajol!.api), TITLE), sakif: countTitled(await notificationsOf(admin), TITLE) };
  expect(before).toEqual({ sajol: 0, sakif: 0 });

  const { page, ctx } = await openAnon(browser, `/portal/${f.token}`, (p) => p.getByRole("heading", { level: 1, name: "Riverside", exact: true }));
  const posts: string[] = [];
  page.on("request", (r) => r.method() === "POST" && r.url().includes("/decisions") && posts.push(r.url()));
  const row = page.getByRole("listitem").filter({ hasText: "Scope" });
  await expect(row).toHaveCount(1);
  await row.getByRole("button", { name: "Request changes", exact: true }).click();
  // 2: an empty note is blocked by the browser (the field is required)
  const field = row.getByPlaceholder("What should change?");
  await expect(field).toHaveAttribute("required", "");
  await row.getByRole("button", { name: "Send request", exact: true }).click();
  expect(await field.evaluate((el: HTMLInputElement) => el.validity.valueMissing), "the browser flags the empty required field").toBe(true);
  await expect(field).toBeVisible();
  expect(posts, "nothing was sent").toEqual([]);
  expect((await getDoc(admin, doc.id) as any).clientDecision, "the doc is unchanged").toBeNull();
  // 3: with the note
  await field.fill(NOTE);
  const [res] = await Promise.all([page.waitForResponse(apiCall(decisionsPath(f.token, f.proj.id), "POST")), row.getByRole("button", { name: "Send request", exact: true }).click()]);
  expect([200, 201]).toContain(res.status());
  expect(await res.json()).toEqual({ ok: true, decision: "changes_requested", decidedAt: expect.any(String) });
  await expect(row.getByText("Changes requested", { exact: true })).toBeVisible();
  await ctx.close();

  // the team's side: the document carries the decision and its note
  const stored = (await getDoc(admin, doc.id)) as any;
  expect(stored.clientDecision).toBe("changes_requested");
  expect(stored.clientDecisionNote).toBe(NOTE);
  expect(stored.clientDecidedBy).toBe(`Mr. Kim (${f.row.email})`);
  // the notification, to the lead and to the creator of the doc
  expect(countTitled(await notificationsOf(f.sajol!.api), TITLE), "Sajol (lead)").toBe(1);
  expect(countTitled(await notificationsOf(admin), TITLE), "Sakif (creator)").toBe(1);
  const note = inboxRows(await notificationsOf(f.sajol!.api), doc.id, "client_changes_requested");
  expect(note).toHaveLength(1);
  expect(note[0]!.title).toBe(TITLE);
  expect(note[0]!.body).toBe(`Mr. Kim (${f.row.email}) · Riverside · “${NOTE}”`);

  // the team doc page: the case says it shows the change request with its note
  finding("The team's document page shows no client decision: DocsPage.tsx and the doc editor never read clientDecision / clientDecisionNote (they appear only in PortalProjectView and the milestone row of ProjectPage). The decision is stored and returned by GET /documents/:id, and the inbox carries the notification, but nothing on the document says 'changes requested' or shows the note.");
  const { page: team, ctx: tctx } = await signIn(browser, f.sajol!.acct);
  await openDoc(team, doc.id, "Scope");
  await expect.soft(team.getByText(NOTE)).toBeVisible();
  await tctx.close();
});

test("TC-121-03 Lead, requester and creator each get exactly one inbox notification", async ({ browser, baseline, caseDrift }) => {
  caseDrift("POST …/decisions answers 201 where the case says 200 (NestJS default). Mina is an uninvolved admin of the same throwaway workspace; Sakif (owner, also uninvolved) is counted as a second negative. 'Inbox' is read through GET /notifications (the receiver's own rows) and 'count notifications rows for the entity' = the rows of that endpoint with that entityId and verb. Nothing in this case needs an e-mail.");
  const f = await portalSet(baseline, "CRM Portal Inbox Co");
  const ms = await mkMilestone(f.sajol!.api, f.proj.id, "Design sign-off", { clientVisible: true });
  await json(await f.rafi!.api.post(`milestones/${ms.id}/signoff`, { data: { approverId: f.sajol!.acct.id } }), "Rafi requests sign-off");
  const stored0 = await milestoneRow(f.ws.ownerApi, f.proj.id, ms.id);
  expect(stored0).toMatchObject({ clientDecision: null });
  const m = (await json<any[]>(await f.ws.ownerApi.get(`projects/${f.proj.id}/milestones`), "milestones")).find((x) => x.id === ms.id);
  expect(m.createdById, "Sajol created the milestone").toBe(f.sajol!.acct.id);
  expect(m.signoffRequestedById, "Rafi requested the sign-off").toBe(f.rafi!.acct.id);
  const inboxes = { Sajol: f.sajol!.api, Rafi: f.rafi!.api, Mina: f.mina.api, Sakif: f.ws.ownerApi };
  const count = async (api: APIRequestContext) => inboxRows(await notificationsOf(api), ms.id, "client_approved").length;
  for (const [n, api] of Object.entries(inboxes)) expect(await count(api), `before: ${n}`).toBe(0);
  // the control: the sign-off request did reach its approver, so counting the milestone's rows works
  expect(inboxRows(await notificationsOf(f.sajol!.api), ms.id, "milestone_signoff_requested")).toHaveLength(1);

  // 1: approve as the guest, in the portal
  const { page, ctx } = await openAnon(browser, `/portal/${f.token}`, (p) => p.getByRole("heading", { level: 1, name: "Riverside", exact: true }));
  const row = page.getByRole("listitem").filter({ hasText: "Design sign-off" });
  await row.getByRole("button", { name: "✓ Approve", exact: true }).click();
  await row.getByPlaceholder("Add a note (optional)").fill("Looks great");
  const [res] = await Promise.all([page.waitForResponse(apiCall(decisionsPath(f.token, f.proj.id), "POST")), row.getByRole("button", { name: "Confirm approval", exact: true }).click()]);
  expect([200, 201]).toContain(res.status());
  await expect(row).toContainText("✓ Approved by");
  await ctx.close();

  // 2-3: exactly one each
  expect(await count(f.sajol!.api), "Sajol is lead and creator: one row").toBe(1);
  expect(await count(f.rafi!.api), "Rafi requested the sign-off").toBe(1);
  expect(await count(f.mina.api), "Mina is uninvolved").toBe(0);
  expect(await count(f.ws.ownerApi), "Sakif is uninvolved").toBe(0);
  for (const api of [f.sajol!.api, f.rafi!.api]) {
    const [n] = inboxRows(await notificationsOf(api), ms.id, "client_approved");
    expect(n!.title).toBe("Client approved: Design sign-off");
    expect(n!.body).toBe(`Mr. Kim (${f.row.email}) · Riverside · “Looks great”`);
  }
  expect(countTitled(await notificationsOf(f.sajol!.api), "Client approved: Design sign-off")).toBe(1);
});

test("TC-121-06 Decision on a record that is not client-visible or is trashed is rejected", async ({ baseline, caseDrift }) => {
  caseDrift("'DB rows' are read through the API: GET /projects/:id/milestones for M1, and GET /documents/:id for D1 (which still answers for a trashed doc); 'no portal_events' = the project's engagement list (GET /portal/engagement) is unchanged; 'no notifications' = the inbox of the lead and the owner is unchanged. The positive control is a client-visible milestone and doc of the same project, whose decisions are accepted and then do appear in the engagement list and the inboxes.");
  const f = await portalSet(baseline, "CRM Portal Hidden Decide Co");
  const admin = f.ws.ownerApi;
  const m1 = await mkMilestone(admin, f.proj.id, "Hidden milestone", { clientVisible: false });
  const d1 = await visibleDoc(admin, f.proj.id, "Trashed doc");
  expect((await admin.delete(`documents/${d1.id}`)).ok(), "trash D1").toBe(true);
  const m2 = await mkMilestone(admin, f.proj.id, "Shown milestone", { clientVisible: true });
  const d2 = await visibleDoc(admin, f.proj.id, "Shown doc");
  const inbox = async () => (await notificationsOf(f.sajol!.api)).length + (await notificationsOf(admin)).length;
  const events0 = (await engagementOf(admin, f.proj.id)).length;
  const inbox0 = await inbox();

  const r1 = await publicCall("post", decisionsPath(f.token, f.proj.id), { kind: "milestone", id: m1.id, decision: "approved" });
  expect([r1.status, messageOf(r1)]).toEqual([404, "Milestone not found"]);
  const r2 = await publicCall("post", decisionsPath(f.token, f.proj.id), { kind: "document", id: d1.id, decision: "approved" });
  expect([r2.status, messageOf(r2)]).toEqual([404, "Document not found"]);

  // 3: nothing changed
  expect(await milestoneRow(admin, f.proj.id, m1.id)).toMatchObject({ clientDecision: null, clientDecidedAt: null, clientDecidedBy: null, clientDecisionNote: null });
  const trashed = (await json<any>(await admin.get(`documents/${d1.id}`), "trashed doc")) as { archivedAt: string | null; clientDecision: string | null; clientDecidedAt: string | null };
  expect(trashed.archivedAt, "D1 is in the trash").toBeTruthy();
  expect([trashed.clientDecision, trashed.clientDecidedAt]).toEqual([null, null]);
  expect((await engagementOf(admin, f.proj.id)).length, "no portal event").toBe(events0);
  expect(await inbox(), "no notification").toBe(inbox0);

  // the control: the same calls on visible records are accepted and leave their traces
  const ok1 = await publicCall("post", decisionsPath(f.token, f.proj.id), { kind: "milestone", id: m2.id, decision: "approved" });
  const ok2 = await publicCall("post", decisionsPath(f.token, f.proj.id), { kind: "document", id: d2.id, decision: "approved" });
  expect([ok1.status, ok2.status]).toEqual([201, 201]);
  expect((await engagementOf(admin, f.proj.id)).length).toBe(events0 + 2);
  expect(await inbox()).toBeGreaterThan(inbox0);
  expect((await milestoneRow(admin, f.proj.id, m2.id)).clientDecision).toBe("approved");
});

test("TC-121-07 Decision on a record from a different project of the same org is rejected", async ({ baseline, caseDrift }) => {
  caseDrift("'Token covers Riverside only', Harbour and M_H live in a throwaway workspace. The positive control approves a visible Riverside milestone with the same token.");
  const c = await crm(baseline.orgA.id, "CRM Portal Other Project Co", { sajol: true });
  const admin = c.ws.ownerApi;
  const riverside = await makeProject(admin, "Riverside");
  const harbour = await makeProject(admin, "Harbour");
  const { token } = await inviteClient(admin, [riverside.id]);
  const mH = await mkMilestone(admin, harbour.id, "Harbour milestone", { clientVisible: true });
  const mR = await mkMilestone(admin, riverside.id, "Riverside milestone", { clientVisible: true });

  const r1 = await publicCall("post", decisionsPath(token, riverside.id), { kind: "milestone", id: mH.id, decision: "approved" });
  expect([r1.status, messageOf(r1)], "project mismatch").toEqual([404, "Milestone not found"]);
  const r2 = await publicCall("post", decisionsPath(token, harbour.id), { kind: "milestone", id: mH.id, decision: "approved" });
  expect([r2.status, messageOf(r2)], "token not granted").toEqual([404, "Project not found"]);
  expect(await milestoneRow(admin, harbour.id, mH.id)).toMatchObject({ clientDecision: null, clientDecidedAt: null, clientDecidedBy: null });
  expect((await engagementOf(admin, harbour.id)).length, "nothing logged on Harbour").toBe(0);

  const ok = await publicCall("post", decisionsPath(token, riverside.id), { kind: "milestone", id: mR.id, decision: "approved" });
  expect(ok.status, "control").toBe(201);
  expect((await milestoneRow(admin, riverside.id, mR.id)).clientDecision).toBe("approved");
  expect(await milestoneRow(admin, harbour.id, mH.id)).toMatchObject({ clientDecision: null });
});

test("TC-121-08 Cross-organisation decision is impossible", async ({ baseline, caseDrift }) => {
  caseDrift("'Org A / Org B' → two throwaway workspaces (each with its own lead, milestone and portal link); 'no Org B user receives a notification' is counted for Org B's lead and owner. The control is a decision in Org B with Org B's own link, which does notify Org B's lead, so the counting can see a notification.");
  const a = await crm(baseline.orgA.id, "CRM Portal Tenant A Co", { sajol: true });
  const b = await crm(baseline.orgA.id, "CRM Portal Tenant B Co", { sajol: true });
  const pA = await makeProject(a.ws.ownerApi, "Riverside A", { leadId: a.sajol!.acct.id });
  const pB = await makeProject(b.ws.ownerApi, "Riverside B", { leadId: b.sajol!.acct.id });
  const tokenA = (await inviteClient(a.ws.ownerApi, [pA.id])).token;
  const tokenB = (await inviteClient(b.ws.ownerApi, [pB.id])).token;
  const mB = await mkMilestone(b.ws.ownerApi, pB.id, "Org B milestone", { clientVisible: true });
  const mB2 = await mkMilestone(b.ws.ownerApi, pB.id, "Org B control", { clientVisible: true });
  const inboxB = async () => (await notificationsOf(b.sajol!.api)).length + (await notificationsOf(b.ws.ownerApi)).length;
  const before = await inboxB();
  const eventsB = (await engagementOf(b.ws.ownerApi, pB.id)).length;

  const r1 = await publicCall("post", decisionsPath(tokenA, pB.id), { kind: "milestone", id: mB.id, decision: "approved" });
  expect(r1.status, "token A on project B").toBe(404);
  const r2 = await publicCall("post", decisionsPath(tokenA, pA.id), { kind: "milestone", id: mB.id, decision: "approved" });
  expect(r2.status, "token A on project A with a milestone of B").toBe(404);
  expect([messageOf(r1), messageOf(r2)]).toEqual(["Project not found", "Milestone not found"]);
  expect(await milestoneRow(b.ws.ownerApi, pB.id, mB.id)).toMatchObject({ clientDecision: null, clientDecidedAt: null, clientDecidedBy: null, clientDecisionNote: null });
  expect(await inboxB(), "no Org B user was notified").toBe(before);
  expect((await engagementOf(b.ws.ownerApi, pB.id)).length).toBe(eventsB);

  // control
  const ok = await publicCall("post", decisionsPath(tokenB, pB.id), { kind: "milestone", id: mB2.id, decision: "approved" });
  expect(ok.status).toBe(201);
  expect(await inboxB(), "Org B's own link notifies Org B").toBeGreaterThan(before);
  expect(await milestoneRow(b.ws.ownerApi, pB.id, mB.id)).toMatchObject({ clientDecision: null });
});

test("TC-121-09 Expired or revoked token cannot decide", async ({ baseline, caseDrift }) => {
  caseDrift("'Two tokens: one expired, one revoked' are made through POST /portal/access (a past expiresAt is accepted, so the server clock is untouched) and DELETE /portal/access/:id. Messages: the case writes 'This link has expired…'; the product's text is 'This link has expired - ask your project manager for a new one'. Records are read back as the owner; the control is an active token deciding on a second milestone.");
  const c = await crm(baseline.orgA.id, "CRM Portal Dead Links Co", { sajol: true });
  const admin = c.ws.ownerApi;
  const proj = await makeProject(admin, "Riverside", { leadId: c.sajol!.acct.id });
  const m1 = await mkMilestone(admin, proj.id, "Design sign-off", { clientVisible: true });
  const m2 = await mkMilestone(admin, proj.id, "Control milestone", { clientVisible: true });
  const expired = await inviteClient(admin, [proj.id], { expiresAt: new Date(Date.now() - 3600_000).toISOString() });
  expect(expired.row.status).toBe("expired");
  const revoked = await inviteClient(admin, [proj.id]);
  expect((await admin.delete(`portal/access/${revoked.row.id}`)).ok(), "revoke").toBe(true);
  const active = await inviteClient(admin, [proj.id]);
  const inbox0 = (await notificationsOf(c.sajol!.api)).length + (await notificationsOf(admin)).length;
  const events0 = (await engagementOf(admin, proj.id)).length;

  const r1 = await publicCall("post", decisionsPath(expired.token, proj.id), { kind: "milestone", id: m1.id, decision: "approved" });
  expect([r1.status, messageOf(r1)]).toEqual([403, "This link has expired - ask your project manager for a new one"]);
  const r2 = await publicCall("post", decisionsPath(revoked.token, proj.id), { kind: "milestone", id: m1.id, decision: "approved" });
  expect([r2.status, messageOf(r2)]).toEqual([404, "This link isn't valid any more"]);
  expect(await milestoneRow(admin, proj.id, m1.id)).toMatchObject({ clientDecision: null, clientDecidedAt: null, clientDecidedBy: null, clientDecisionNote: null });
  expect((await engagementOf(admin, proj.id)).length, "no event").toBe(events0);
  expect((await notificationsOf(c.sajol!.api)).length + (await notificationsOf(admin)).length, "no notification").toBe(inbox0);

  const ok = await publicCall("post", decisionsPath(active.token, proj.id), { kind: "milestone", id: m2.id, decision: "approved" });
  expect(ok.status, "control").toBe(201);
  expect((await milestoneRow(admin, proj.id, m2.id)).clientDecision).toBe("approved");
  expect((await engagementOf(admin, proj.id)).length).toBe(events0 + 1);
});
