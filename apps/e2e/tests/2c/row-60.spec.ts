import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ADMIN, apiCall, auditOf, crm, dealOf, dotbox, json, joinAsAdmin, localDay, mkProposal, openDeal, proposalOf, publicCall, refusal, sendProposal, signIn, stagesOf, workspace } from "./helpers.js";

type Proj = { id: string; name: string; companyId: string | null; clientName: string | null; leadId: string | null; budgetAmount: number | null; currency: string; startDate: string | null; endDate: string | null; description: string | null; lead?: { id: string; name: string } | null };
const projectsOf = async (api: APIRequestContext) => json<{ id: string; name: string }[]>(await api.get("projects"), "projects");
const projectOf = async (api: APIRequestContext, id: string) => json<Proj>(await api.get(`projects/${id}`), "project");
const MILESTONES = "1. Kickoff & discovery\n2. Design sign-off\n3. Build & QA\n4. Launch";
const NAMES = ["Kickoff & discovery", "Design sign-off", "Build & QA", "Launch"];

/** A deal in Won with an accepted proposal (total 6000, a Milestones section), made the way a client would: send, then sign the public link. */
async function acceptedDeal(ws: Awaited<ReturnType<typeof crm>>, tag: string, closeDay: string) {
  const { company, kim, deal } = await dotbox(ws.rafi!.api, tag, { stage: "Proposal", value: 5000 });
  expect((await ws.rafi!.api.patch(`crm/deals/${deal.id}`, { data: { expectedCloseDate: `${closeDay}T00:00:00.000Z` } })).status()).toBe(200);
  const p = await mkProposal(ws.sajol!.api, deal.id);
  const sections = [...p.sections.filter((s) => !/milestone/i.test(s.title)), { key: "milestones", title: "Milestones", body: MILESTONES }];
  expect((await ws.sajol!.api.patch(`crm/proposals/${p.id}`, { data: { total: 6000, sections } })).status()).toBe(200);
  const sent = await sendProposal(ws.sajol!.api, p.id, [{ contactId: kim.id }]);
  const ok = await publicCall("post", `public/proposals/${sent.versions[0]!.recipients[0]!.token}/accept`, { signerName: "Mr. Kim", signerTitle: "CEO", agreed: true });
  expect(ok.status).toBe(201);
  expect((await proposalOf(ws.sajol!.api, p.id)).status).toBe("accepted");
  return { company, kim, deal, p };
}

test("TC-60-01 Convert a won deal with an accepted proposal", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("POST /crm/deals/<id>/convert answers 201 where the case says 200 (NestJS default, no @HttpCode). 'Sajol signed in on 2026-09-21' and 'expected close 2026-12-31' → the run date and a close date 100 days after it, so the verdict does not depend on when the suite runs; the milestone targets (case: ≈ Oct 16, Nov 10, Dec 5, Dec 31) are therefore checked as start + (end − start) × i/4 for i = 1..4 (±2 s), the same even spacing. 'Dotbox website' → 'Dotbox website <uid>'. The accepted proposal is produced the real way (send, then the client signs the public link), which also moves the deal to Won. Activity 'converted' is read from GET /audit.");
  const tag = uid();
  const ws = await crm(baseline.orgA.id, "CRM Convert Co", { sajol: true, rafi: true });
  const closeDay = localDay(100);
  const { company, deal } = await acceptedDeal(ws, tag, closeDay);
  const title = `Dotbox website ${tag}`;
  const pre = await dealOf(ws.sajol!.api, deal.id);
  expect(pre.project).toBeNull();
  expect((await stagesOf(ws.sajol!.api)).find((s) => s.id === pre.stageId)?.kind, "the accepted proposal moved the deal to Won").toBe("won");

  const { page, ctx } = await signIn(browser, ws.sajol!.acct);
  // 1-2: the drawer, Convert to project
  const drawer = await openDeal(page, deal.id, title);
  const t0 = Date.now();
  const [res] = await Promise.all([page.waitForResponse(apiCall(`crm/deals/${deal.id}/convert`, "POST")), drawer.getByRole("button", { name: "Convert to project" }).click()]);
  expect(res.status()).toBe(201);
  const converted = (await res.json()) as { project: { id: string; name: string } };
  expect(converted.project).toEqual({ id: expect.any(String), name: title });
  // 3: "Delivered as <project>" is a link to it
  const link = drawer.getByRole("link", { name: title, exact: true });
  await expect(drawer.getByText("Delivered as")).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/projects/${converted.project.id}$`));

  // the project record
  const pr = await projectOf(ws.sajol!.api, converted.project.id);
  expect(pr.name).toBe(title);
  expect(pr.companyId).toBe(company.id);
  expect(pr.clientName).toBe(`Dotbox ${tag}`);
  expect(pr.leadId).toBe(ws.rafi!.acct.id);
  expect(pr.budgetAmount).toBe(6000);
  expect(pr.currency).toBe("USD");
  expect(Math.abs(new Date(pr.startDate!).getTime() - t0), "start = the day of the conversion").toBeLessThan(10 * 60_000);
  expect(pr.endDate).toBe(`${closeDay}T00:00:00.000Z`);
  expect(pr.description).toBe("From proposal PRO-0001 (accepted).");
  // 4: the milestones, client-visible, evenly spaced between start and end
  const ms = await json<{ id: string; name: string; targetDate: string | null; clientVisible: boolean }[]>(await ws.sajol!.api.get(`projects/${pr.id}/milestones`), "milestones");
  expect(ms.map((m) => m.name)).toEqual(NAMES);
  expect(ms.every((m) => m.clientVisible)).toBe(true);
  const start = new Date(pr.startDate!).getTime();
  const end = new Date(pr.endDate!).getTime();
  ms.forEach((m, i) => expect(Math.abs(new Date(m.targetDate!).getTime() - (start + ((end - start) * (i + 1)) / 4)), `milestone ${i + 1} target`).toBeLessThan(2000));
  expect(ms[3]!.targetDate).toBe(pr.endDate);
  // ... on the project page
  await expect(page.getByText("From proposal PRO-0001 (accepted).")).toBeVisible();
  const msRows = page.getByRole("listitem").filter({ has: page.getByRole("checkbox", { name: "Client-visible" }) });
  await expect(msRows).toHaveCount(4);
  for (const [i, n] of NAMES.entries()) {
    await expect(msRows.nth(i).getByRole("button", { name: n, exact: true })).toBeVisible();
    await expect(msRows.nth(i).getByRole("checkbox", { name: "Client-visible" })).toBeChecked();
  }
  await expect(page.getByText("of $6,000.00")).toBeVisible();
  // 5: the company's Projects tab
  await page.goto(`/crm/companies/${company.id}`);
  await page.getByRole("button", { name: /^projects/i }).click();
  const row = page.getByRole("link").and(page.locator(`[href="/projects/${pr.id}"]`)); // the sidebar lists the project too, so the link is picked by its target
  await expect(row).toBeVisible();
  await expect(row).toContainText("Rafi");
  await expect(row).toContainText("$6,000.00");
  // the deal and its activity
  const d = await dealOf(ws.sajol!.api, deal.id);
  expect(d.project).toEqual({ id: pr.id, name: title });
  expect((await auditOf(ws.sajol!.api, "deal", deal.id)).filter((e) => e.action === "converted")).toHaveLength(1);
  await ctx.close();
});

test("TC-60-05 Second conversion is rejected", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("The first conversion that arranges 'Deal already converted' is a POST /crm/deals/<id>/convert by Sajol (201, NestJS default). 'Dotbox website' → 'Dotbox website <uid>'.");
  const tag = uid();
  const ws = await crm(baseline.orgA.id, "CRM Convert Twice Co", { sajol: true, rafi: true });
  const { deal } = await dotbox(ws.rafi!.api, tag, { stage: "Won" });
  const title = `Dotbox website ${tag}`;
  const first = await json<{ project: { id: string; name: string } }>(await ws.sajol!.api.post(`crm/deals/${deal.id}/convert`), "first convert");
  const before = await projectsOf(ws.ws.ownerApi);
  expect(before.filter((p) => p.name === title)).toHaveLength(1);

  // 1: the drawer shows the link, no button
  const { page, ctx } = await signIn(browser, ws.sajol!.acct);
  const drawer = await openDeal(page, deal.id, title);
  await expect(drawer.getByText("Delivered as")).toBeVisible();
  await expect(drawer.getByRole("link", { name: title, exact: true })).toHaveAttribute("href", `/projects/${first.project.id}`);
  await expect(drawer.getByRole("button", { name: "Convert to project" })).toHaveCount(0);
  await ctx.close();
  // 2: the API
  const res = await ws.sajol!.api.post(`crm/deals/${deal.id}/convert`);
  expect(res.status()).toBe(400);
  expect(await refusal(res)).toBe("This deal already has a project");
  const after = await projectsOf(ws.ws.ownerApi);
  expect(after.filter((p) => p.name === title), "no extra project").toHaveLength(1);
  expect(after.map((p) => p.id).sort()).toEqual(before.map((p) => p.id).sort());
  expect((await dealOf(ws.ws.ownerApi, deal.id)).project?.id).toBe(first.project.id);
});

test("TC-60-06 RBAC: only owner/admin can convert", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("Step 3's POST answers 201 where the case says 200 (NestJS default). 'Rafi (member) owns the Won deal' → Rafi creates the deal directly in Won. 'Dotbox website' → 'Dotbox website <uid>'.");
  const tag = uid();
  const ws = await crm(baseline.orgA.id, "CRM Convert RBAC Co", { sajol: true, rafi: true });
  const { deal } = await dotbox(ws.rafi!.api, tag, { stage: "Won" });
  const title = `Dotbox website ${tag}`;
  expect(deal.ownerId).toBe(ws.rafi!.acct.id);

  // 1: Rafi's drawer
  const { page, ctx } = await signIn(browser, ws.rafi!.acct);
  const drawer = await openDeal(page, deal.id, title);
  await expect(drawer.getByText("An admin can convert this deal into a project once it is won.", { exact: true })).toBeVisible();
  await expect(drawer.getByRole("button", { name: "Convert to project" })).toHaveCount(0);
  await ctx.close();
  // 2: Rafi's POST
  const refused = await ws.rafi!.api.post(`crm/deals/${deal.id}/convert`);
  expect(refused.status()).toBe(403);
  expect(await refusal(refused)).toBe(MESSAGE_403_ADMIN);
  expect((await projectsOf(ws.ws.ownerApi)).filter((p) => p.name === title), "nothing was created").toHaveLength(0);
  expect((await dealOf(ws.ws.ownerApi, deal.id)).project).toBeNull();
  // 3: Sajol's POST (the positive control: the same call, the same deal, an admin)
  const ok = await ws.sajol!.api.post(`crm/deals/${deal.id}/convert`);
  expect(ok.status()).toBe(201);
  const pid = ((await ok.json()) as { project: { id: string } }).project.id;
  const pr = await projectOf(ws.ws.ownerApi, pid);
  expect(pr.leadId, "lead is the deal owner, not the admin who converted").toBe(ws.rafi!.acct.id);
  expect(pr.leadId).not.toBe(ws.sajol!.acct.id);
});

test("TC-60-08 Tenant isolation: convert only within the acting org", async ({ baseline, uid, caseDrift }) => {
  caseDrift("'Sakif also in org B' → the Org A workspace owner is made an admin of a second throwaway workspace B. Step 2's POST answers 201 (NestJS default, case says 200). 'Org A's default stage template' = a template created for the workspace with isDefault: its stage names are the new project's stages. 'No project created anywhere' is read as the project lists of both workspaces, and as the deal still having no project.");
  const tag = uid();
  const a = await crm(baseline.orgA.id, "CRM Convert Tenant A", {});
  const b = await workspace(baseline.orgA.id, "CRM Convert Tenant B", "Omar");
  const sakifInB = await joinAsAdmin(b, a.ws.owner);
  const tpl = ["Discover", "Design", "Deliver"];
  await json(await a.ws.ownerApi.post("stage-templates", { data: { name: `A default ${tag}`, stages: tpl, isDefault: true } }), "A's default template");
  const { deal } = await dotbox(a.ws.ownerApi, tag, { stage: "Won" });
  const title = `Dotbox website ${tag}`;
  // B has a project of its own (the positive control for B's list)
  await json(await b.ownerApi.post("projects", { data: { name: `B own ${tag}` } }), "B project");
  const bBefore = await projectsOf(sakifInB);
  const aBefore = await projectsOf(a.ws.ownerApi);
  expect(bBefore.map((p) => p.name)).toContain(`B own ${tag}`);

  // 1: from B
  const res = await sakifInB.post(`crm/deals/${deal.id}/convert`);
  expect(res.status()).toBe(404);
  expect(await refusal(res)).toBe("Deal not found");
  expect((await projectsOf(sakifInB)).map((p) => p.id).sort()).toEqual(bBefore.map((p) => p.id).sort());
  expect((await projectsOf(a.ws.ownerApi)).map((p) => p.id).sort(), "no project in A either").toEqual(aBefore.map((p) => p.id).sort());
  expect((await dealOf(a.ws.ownerApi, deal.id)).project).toBeNull();
  // 2: from A
  const ok = await a.ws.ownerApi.post(`crm/deals/${deal.id}/convert`);
  expect(ok.status()).toBe(201);
  const pid = ((await ok.json()) as { project: { id: string } }).project.id;
  expect((await projectsOf(a.ws.ownerApi)).map((p) => p.name)).toContain(title);
  const stages = await json<{ name: string }[]>(await a.ws.ownerApi.get(`projects/${pid}/stages`), "project stages");
  expect(stages.map((s) => s.name)).toEqual(tpl);
  // 3: B unchanged
  expect((await projectsOf(sakifInB)).map((p) => p.id).sort()).toEqual(bBefore.map((p) => p.id).sort());
  expect((await projectsOf(sakifInB)).map((p) => p.name)).not.toContain(title);
});
