import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ADMIN, apiCall, card, crm, ctxFor, dealOf, json, localDay, mkDeal, openDeal, refusal, shortDate, signIn, withSql, workspace } from "./helpers.js";

// The follow-up reminder sweep (DealsService.sweepFollowUps) is global: it selects every due deal of every organisation. Its only triggers are
// POST /crm/deals/sweep (owner/admin; runs the same global query), GET /api/jobs/run (all 13 sweeps) and a 5-minute timer that BACKGROUND_JOBS=off disables.
// None is scoped to one org or one deal, and the suite shares one database across 4 workers, so none is called.
const SWEEP_BLOCK = (clauses: string) =>
  `no-safe-trigger: ${clauses} need the follow-up sweep (DealsService.sweepFollowUps), which has no org- or deal-scoped trigger: POST /crm/deals/sweep, GET /api/jobs/run and the 5-minute timer all run it for every organisation on the shared database under 4 parallel workers, and the timer is off (BACKGROUND_JOBS=off)`;

test("TC-55-01 Set a next action and receive exactly one reminder when due", async ({ browser, baseline, uid, caseDrift, blocked }) => {
  caseDrift("Next action date 'today' → yesterday: the page stores the date at 09:00 local, so 'today' is only 'due' (≤ now, red) after 09:00 and the server clock cannot be moved; yesterday is due at any hour. 'Dotbox website' → 'Dotbox website <uid>'.");
  const tag = uid();
  const { ws, rafi } = await crm(baseline.orgA.id, "CRM Next Action Co", { rafi: true });
  const company = await json<{ id: string }>(await ws.ownerApi.post("crm/companies", { data: { name: `Dotbox ${tag}` } }), "company");
  const deal = await mkDeal(rafi!.api, `Dotbox website ${tag}`, { companyId: company.id });
  expect(deal.ownerId).toBe(rafi!.acct.id);
  const title = `Dotbox website ${tag}`;
  const day = localDay(-1);

  const { page, ctx } = await signIn(browser, rafi!.acct);
  const drawer = await openDeal(page, deal.id, title);
  const date = drawer.getByTitle("You'll get an inbox reminder on this day");
  const note = drawer.getByPlaceholder("e.g. Send revised proposal", { exact: true });
  await date.fill(day);
  const [r1] = await Promise.all([page.waitForResponse(apiCall(`crm/deals/${deal.id}`, "PATCH")), date.blur()]);
  expect(r1.status()).toBe(200);
  await note.fill("Call Mr. Kim");
  const [r2] = await Promise.all([page.waitForResponse(apiCall(`crm/deals/${deal.id}`, "PATCH")), note.blur()]);
  expect(r2.status()).toBe(200);

  const d = await dealOf(ws.ownerApi, deal.id);
  expect(d.nextActionAt).toBe(new Date(`${day}T09:00:00`).toISOString()); // 09:00 local as ISO
  expect(d.nextActionRemindedAt).toBeNull();
  expect(d.nextActionNote).toBe("Call Mr. Kim");

  await drawer.getByRole("button", { name: "✕" }).first().click();
  const badge = card(page, title).getByText("⏰", { exact: false });
  await expect(badge).toHaveText(`⏰ ${shortDate(new Date(`${day}T09:00:00`))} · Call Mr. Kim`);
  await expect(badge, "red: the follow-up is due").toHaveCSS("color", "rgb(185, 28, 28)");
  await ctx.close();

  // 5, 6: the sweep and the inbox row
  blocked(SWEEP_BLOCK("step 5 (as Sakif: POST /crm/deals/sweep → {ok: true}) and step 6 (Rafi's inbox holds exactly one 'Follow up: Dotbox website' row with body 'Call Mr. Kim · Dotbox', and nextActionRemindedAt is set)"));
});

test("TC-55-02 Inbox reminder deep-links to the deal drawer", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("the precondition 'Rafi has a follow-up notification for deal X' is arranged with a DB insert into notifications (same columns and values as DealsService.sweepFollowUps passes to notifyDirect: verb follow_up, entity deal, title 'Follow up: <title>', body '<note> · <company>', data {dealId}) because the only way to make the product write it is the global sweep (see TC-55-01). The deal is given a due next action through the API so the drawer's red 'follow-up due' has a reason to show. 'Dotbox website' → 'Dotbox website <uid>'.");
  const tag = uid();
  const { ws, rafi } = await crm(baseline.orgA.id, "CRM Inbox Link Co", { rafi: true });
  const company = await json<{ id: string }>(await ws.ownerApi.post("crm/companies", { data: { name: `Dotbox ${tag}` } }), "company");
  const title = `Dotbox website ${tag}`;
  const deal = await mkDeal(rafi!.api, title, { companyId: company.id });
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  expect((await rafi!.api.patch(`crm/deals/${deal.id}`, { data: { nextActionAt: yesterday, nextActionNote: "Call Mr. Kim" } })).status()).toBe(200);
  await withSql((sql) => sql`insert into notifications (organization_id, receiver_id, entity_type, entity_id, verb, category, title, body, data)
    values (${ws.orgId}, ${rafi!.acct.id}, 'deal', ${deal.id}, 'follow_up', 'primary', ${`Follow up: ${title}`}, ${`Call Mr. Kim · Dotbox ${tag}`}, ${sql.json({ dealId: deal.id })})`); // ARRANGEMENT

  const { page, ctx } = await signIn(browser, rafi!.acct);
  await page.goto("/inbox");
  const row = page.getByText(`Follow up: ${title}`, { exact: true });
  await expect(row).toBeVisible();
  await row.click();
  await expect(page).toHaveURL(new RegExp(`/crm/deals\\?deal=${deal.id}$`));
  const drawer = page.locator("aside").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  await expect(drawer).toBeVisible();
  const due = drawer.getByText("· follow-up due");
  await expect(due).toBeVisible();
  await expect(due).toHaveCSS("color", "rgb(220, 38, 38)"); // red
  await expect(due.locator("xpath=..")).toContainText("Last touched");
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(/\/crm\/deals$/); // the ?deal= search is cleared
  expect(new URL(page.url()).search).toBe("");
  await ctx.close();
});

test("TC-55-07 Idempotency: repeated sweeps and overlapping runs send one reminder", async ({ blocked }) => {
  blocked(SWEEP_BLOCK("every clause (step 1 fires POST /crm/deals/sweep three times in parallel and lets the 5-minute timer run; step 2 counts Rafi's notifications for the deal)"));
});

test("TC-55-09 RBAC: only owner/admin may run the sweep", async ({ baseline, uid, caseDrift, blocked }) => {
  caseDrift("'Rafi's own deal' is a deal he creates; 'Dotbox' names carry a uid() suffix.");
  const tag = uid();
  const { sajol, rafi } = await crm(baseline.orgA.id, "CRM Sweep RBAC Co", { sajol: true, rafi: true });
  const deal = await mkDeal(rafi!.api, `Rafi deal ${tag}`);
  // 1: refused by the role guard, before any sweep code runs
  const refused = await rafi!.api.post("crm/deals/sweep");
  expect(refused.status()).toBe(403);
  expect(await refusal(refused)).toBe(MESSAGE_403_ADMIN);
  // 3: members may set follow-ups (control for the refusal: the same session is otherwise allowed to write)
  const when = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const patch = await rafi!.api.patch(`crm/deals/${deal.id}`, { data: { nextActionAt: when, nextActionNote: "x" } });
  expect(patch.status()).toBe(200);
  const stored = await dealOf(sajol!.api, deal.id);
  expect(stored).toMatchObject({ nextActionAt: when, nextActionNote: "x", nextActionRemindedAt: null });
  // 2: Sajol's POST /crm/deals/sweep → 200 {ok: true} runs the global sweep
  blocked(SWEEP_BLOCK("step 2 (as Sajol: POST /crm/deals/sweep → 200 {ok: true}; a successful call IS the global sweep)"));
});

test("TC-55-10 Tenant isolation: reminders land only in the owning org's inbox", async ({ baseline, uid, caseDrift, blocked }) => {
  caseDrift("two throwaway workspaces stand in for Org A and Org B; Sakif owns A and is an admin of B (an invitation adds the membership). Only step 4 can be checked without the sweep.");
  const tag = uid();
  const A = await workspace(baseline.orgA.id, "CRM Reminder Tenant A", "Sakif");
  const B = await workspace(baseline.orgA.id, "CRM Reminder Tenant B", "Bob");
  const x = await mkDeal(A.ownerApi, `Deal X ${tag}`);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  expect((await A.ownerApi.patch(`crm/deals/${x.id}`, { data: { nextActionAt: yesterday, nextActionNote: "Call" } })).status()).toBe(200);
  const inv = await B.ownerApi.post("members/invite", { data: { email: A.owner.email, role: "admin" } });
  expect(inv.status()).toBeLessThan(300);
  const sakifInB = await ctxFor(A.owner, B.orgId);

  // 4: from org B, deal X is not there (control: org A reads it)
  expect((await dealOf(A.ownerApi, x.id)).id).toBe(x.id);
  const get = await sakifInB.get(`crm/deals/${x.id}`);
  expect(get.status()).toBe(404);
  expect(await refusal(get)).toBe("Deal not found");
  // 1-3: run the sweep, then compare the two inboxes
  blocked(SWEEP_BLOCK("steps 1-3 (run the sweep; Sakif's org B inbox has no follow-up for X, org A's inbox has 'Follow up: X')"));
});
