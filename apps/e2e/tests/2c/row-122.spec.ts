import { request, type APIRequestContext } from "@playwright/test";
import { API_URL } from "../../src/stack-env.js";
import { test, expect } from "../../src/fixtures.js";
import { accessOf, apiCall, crm, gotoReady, anonymous, inviteClient, json, makeProject, mkMilestone, riverside, signIn } from "./helpers.js";

type Engagement = { id: string; kind: string; who: string; label: string | null; entityType: string | null; entityId: string | null; note: string | null; createdAt: string }[];
const engagementOf = async (api: APIRequestContext, projectId: string) => json<Engagement>(await api.get(`portal/engagement/${projectId}`), "engagement");
const heading = (name: string) => (p: import("@playwright/test").Page) => p.getByRole("heading", { level: 1, name, exact: true });

test("TC-122-01 Opening the portal is logged and stamps last opened", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'kim@dotbox.com' → a generated client address, name 'Mr. Kim' (the row text reads the name); 'Riverside' is the project of a throwaway workspace. The guest's page load is counted like the proposal view of TC-58-02: each load logs two 'opened' events (the portal home and the project), so the expected number is 2 for the rendering load plus whatever earlier stuck loads logged before a bounded reload (counted from the log after it settles).");
  const c = await crm(baseline.orgA.id, "CRM Engagement Open Co", { sajol: true });
  const admin = c.ws.ownerApi;
  const r = await riverside(admin, { leadId: c.sajol!.acct.id });
  expect(r.access.lastOpenedAt, "never opened (API)").toBeNull();

  // 1: the access row says "never opened"
  const team = await signIn(browser, c.sajol!.acct);
  await team.page.goto(`/projects/${r.project.id}`);
  const card = team.page.getByTestId("client-access");
  const accessRow = card.getByRole("listitem").filter({ hasText: r.access.email });
  await expect(accessRow).toContainText("never opened");
  await expect(team.page.getByTestId("client-engagement")).toHaveCount(0);
  await expect(card.getByText("No portal activity yet.")).toBeVisible();

  // 2: the guest opens the portal (a fresh context, no storage)
  const { page, ctx } = await anonymous(browser);
  const t0 = Date.now();
  // Ruling (S1): TC-122-06 fails every time alone (a real finding, 200 where the case says 404); TC-122-01 passes alone and failed only under load: a TEST defect.
  // The count formula assumed 2 events per load plus 2 per reload, but under load the page can stay on its loading text with 0, 1 or 2 events logged for that load
  // (at 2 workers it stuck with the events logged and never rendered, so waiting longer cannot help and a bounded reload is needed). So the count is taken from
  // the log itself: before each bounded reload we let the log settle (unchanged for 1.5 s) and record how many events the earlier loads wrote; the load that
  // finally renders the heading wrote exactly one more pair (home + project). expected total = events written before the last reload + 2. The clause is not weakened:
  // a missing, duplicated or mislabelled event for the rendering load still fails, and with no reload the total must be exactly 2.
  // The per-label counts are recorded at the settled snapshot too, so the rendering load must add exactly one home and one project event.
  const split = (es: Engagement) => ({ homes: es.filter((e) => e.label === null).length, projects: es.filter((e) => e.label === "Riverside").length });
  let prior = { logged: 0, homes: 0, projects: 0 };
  const retries = await gotoReady(page, `/portal/${r.token}`, heading("Riverside"), async () => {
    let settled: Engagement = [];
    let n = -1;
    for (let stable = 0; stable < 3; ) {
      await page.waitForTimeout(500);
      settled = await engagementOf(admin, r.project.id);
      stable = settled.length === n ? stable + 1 : 0;
      n = settled.length;
    }
    prior = { logged: n, ...split(settled) };
    return true;
  });
  const events = await engagementOf(admin, r.project.id);
  expect(events, `home + project events of the rendering load, after ${prior.logged} written by ${retries} earlier stuck load(s)`).toHaveLength(prior.logged + 2);
  for (const e of events) {
    expect(e.kind).toBe("opened");
    expect(e.who).toBe("Mr. Kim");
  }
  const { homes, projects } = split(events);
  expect(homes + projects, "every event is the portal home (no label) or the project open (its name)").toBe(events.length);
  expect([homes - prior.homes, projects - prior.projects], "the rendering load added exactly one portal home (no label) and one project open (its name)").toEqual([1, 1]);
  if (retries > 0)
    test.info().annotations.push({ type: "note", description: `TC-122-01: the portal load was retried ${retries} time(s); before the last reload the log had settled at ${prior.logged} event(s) (${prior.homes} home, ${prior.projects} project); after it ${events.length} (${homes} home, ${projects} project)` });

  // 3: Sajol reloads Project Riverside
  await team.page.reload();
  const rows = team.page.getByTestId("client-engagement").getByRole("listitem");
  await expect(rows).toHaveCount(events.length);
  for (let i = 0; i < events.length; i++) await expect(rows.nth(i)).toContainText("Mr. Kim opened the portal");
  const after = (await accessOf(admin, r.project.id))[0]!;
  expect(after.lastOpenedAt, "stamped").toBeTruthy();
  expect(Math.abs(new Date(after.lastOpenedAt!).getTime() - t0), "stamped by this visit").toBeLessThan(120_000);
  await expect(card.getByRole("listitem").filter({ hasText: r.access.email })).toContainText(`last opened ${new Date(after.lastOpenedAt!).toLocaleString()}`);
  await expect(card.getByRole("listitem").filter({ hasText: r.access.email })).not.toContainText("never opened");
  await team.ctx.close();
  await ctx.close();
});

test("TC-122-02 Viewing a document is logged with its title", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'Guest on the portal; doc \"Scope\" shared' = the portal of a throwaway Riverside whose client-visible doc is 'Scope'. The 'opened' events of the page loads are not counted here; the doc click is awaited as its own response and must add exactly one 'viewed_doc' event. The portal_events row is read through GET /portal/engagement, which returns kind, entityType, entityId and label.");
  const c = await crm(baseline.orgA.id, "CRM Engagement Doc Co", { sajol: true });
  const admin = c.ws.ownerApi;
  const r = await riverside(admin, { leadId: c.sajol!.acct.id });
  expect((await engagementOf(admin, r.project.id)).filter((e) => e.kind === "viewed_doc")).toHaveLength(0);

  const { page, ctx } = await anonymous(browser);
  await gotoReady(page, `/portal/${r.token}`, heading("Riverside"));
  const docRow = page.getByRole("listitem").filter({ has: page.getByRole("button", { name: /Scope/ }) });
  await expect(docRow).toHaveCount(1);
  // 1: click Scope
  const [res] = await Promise.all([page.waitForResponse(apiCall(`public/portal/${r.token}/projects/${r.project.id}/docs/${r.doc.id}`, "GET")), docRow.getByRole("button", { name: /Scope/ }).click()]);
  expect(res.status()).toBe(200);
  await expect(page.getByText("Scope paragraph")).toBeVisible();

  // 2: the team's engagement card
  const viewed = (await engagementOf(admin, r.project.id)).filter((e) => e.kind === "viewed_doc");
  expect(viewed).toHaveLength(1);
  expect(viewed[0]).toMatchObject({ kind: "viewed_doc", entityType: "document", entityId: r.doc.id, label: "Scope", who: "Mr. Kim" });
  const team = await signIn(browser, c.sajol!.acct);
  await team.page.goto(`/projects/${r.project.id}`);
  const li = team.page.getByTestId("client-engagement").getByRole("listitem").filter({ hasText: "Mr. Kim viewed Scope" });
  await expect(li).toHaveCount(1);
  await expect(li.locator("span").first(), "the indigo dot").toHaveClass(/bg-indigo-400/);
  // control: the 'opened' rows have the grey dot, so the class check tells the kinds apart
  await expect(team.page.getByTestId("client-engagement").getByRole("listitem").filter({ hasText: "opened the portal" }).first().locator("span").first()).toHaveClass(/bg-slate-300/);
  await team.ctx.close();
  await ctx.close();
});

test("TC-122-06 Engagement events are isolated per organisation", async ({ browser, baseline, caseDrift, finding }) => {
  finding("An Org A admin asking GET /portal/engagement/<Org B project> gets 200 with an empty list, where the case expects 404. ProjectAccessService.canSeeProject (access/project-access.service.ts:42-44) answers true for any admin before it looks at the project, so assertProject never checks that the project belongs to the organisation; the list is empty only because PortalService.engagement filters by organizationId. No Org B event leaks.");
  caseDrift("'Org A admin / Org B project' → two throwaway workspaces, each with an admin and a Riverside the client opened; 'Query portal_events' is read through GET /portal/engagement of each organisation (event ids are disjoint, and each list holds exactly its own organisation's events). Both organisations' events exist, so an absent foreign row means something.");
  const a = await crm(baseline.orgA.id, "CRM Engagement Tenant A Co", { sajol: true });
  const b = await crm(baseline.orgA.id, "CRM Engagement Tenant B Co", { sajol: true });
  const pA = await makeProject(a.ws.ownerApi, "Riverside A", { leadId: a.sajol!.acct.id });
  const pB = await makeProject(b.ws.ownerApi, "Riverside B", { leadId: b.sajol!.acct.id });
  const tokenA = (await inviteClient(a.ws.ownerApi, [pA.id])).token;
  const tokenB = (await inviteClient(b.ws.ownerApi, [pB.id])).token;
  for (const [token, label] of [[tokenA, "Riverside A"], [tokenB, "Riverside B"]] as const) {
    const { page, ctx } = await anonymous(browser);
    await gotoReady(page, `/portal/${token}`, heading(label));
    await ctx.close();
  }
  const evA = await engagementOf(a.sajol!.api, pA.id);
  const evB = await engagementOf(b.sajol!.api, pB.id);
  expect(evA.length, "Org A has events").toBeGreaterThanOrEqual(2);
  expect(evB.length, "Org B has events").toBeGreaterThanOrEqual(2);

  // 1: an Org A admin asks for Org B's project
  const res = await a.sajol!.api.get(`portal/engagement/${pB.id}`);
  expect.soft(res.status(), "the case expects 404").toBe(404);
  const foreign = res.ok() ? ((await res.json()) as Engagement) : [];
  expect(foreign, "whatever the status, no Org B event is returned").toEqual([]);
  // control: Org B's own admin gets Org B's events from the same route
  expect((await b.sajol!.api.get(`portal/engagement/${pB.id}`)).status()).toBe(200);

  // 2: every event Org A's route returns belongs to Org A, and none of Org B's does
  const idsA = new Set(evA.map((e) => e.id));
  const idsB = new Set(evB.map((e) => e.id));
  expect([...idsA].filter((id) => idsB.has(id)), "no event id in both").toEqual([]);
  expect(new Set(evA.map((e) => e.label).filter(Boolean))).toEqual(new Set(["Riverside A"]));
  expect(new Set(evB.map((e) => e.label).filter(Boolean))).toEqual(new Set(["Riverside B"]));
  // Org B's admin asking for Org A's project gets the same refusal
  const reverse = await b.sajol!.api.get(`portal/engagement/${pA.id}`);
  expect.soft(reverse.status(), "the case expects 404").toBe(404);
  expect(reverse.ok() ? await reverse.json() : [], "no Org A event is returned to Org B").toEqual([]);
});

test("TC-122-07 Guest token cannot read the engagement endpoint", async ({ baseline, caseDrift }) => {
  caseDrift("'Active guest token; no team session' = an access made by POST /portal/access in a throwaway workspace, used as the bearer value. The control is a team admin reading the same URL (200 with the events), and the guest endpoint accepting the same token, so the 401 is about the route and not a dead token.");
  const c = await crm(baseline.orgA.id, "CRM Engagement Guest Co", { sajol: true });
  const admin = c.ws.ownerApi;
  const proj = await makeProject(admin, "Riverside", { leadId: c.sajol!.acct.id });
  await mkMilestone(admin, proj.id, "Design sign-off", { clientVisible: true });
  const { token } = await inviteClient(admin, [proj.id]);
  // the token works as a guest credential (control) and logs an event the team can read
  const guest = await request.newContext({ baseURL: `${API_URL}/` });
  expect((await guest.get(`public/portal/${token}/projects/${proj.id}`)).status(), "control: the token is live").toBe(200);
  expect((await engagementOf(admin, proj.id)).length, "control: the team route returns events").toBeGreaterThan(0);

  const none = await guest.get(`portal/engagement/${proj.id}`);
  expect(none.status(), "no Authorization header").toBe(401);
  const withToken = await request.newContext({ baseURL: `${API_URL}/`, extraHTTPHeaders: { Authorization: `Bearer ${token}` } });
  const asBearer = await withToken.get(`portal/engagement/${proj.id}`);
  expect(asBearer.status(), "portal token as bearer").toBe(401);
  const withOrg = await request.newContext({ baseURL: `${API_URL}/`, extraHTTPHeaders: { Authorization: `Bearer ${token}`, "x-org-id": c.ws.orgId } });
  expect((await withOrg.get(`portal/engagement/${proj.id}`)).status(), "portal token as bearer with the org header").toBe(401);
  await guest.dispose();
  await withToken.dispose();
  await withOrg.dispose();
});
