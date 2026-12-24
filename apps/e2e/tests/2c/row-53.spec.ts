import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ADMIN, apiCall, requestPath, auditOf, card, column, crm, dealOf, dotbox, dragTo, json, localDay, mkDeal, refusal, signIn, stageNamed, stagesOf, withSql, workspace, mkCompany, type DealRow } from "./helpers.js";
import { openSettingsSection } from "../1a/auth-helpers.js";

test("TC-53-01 Default stages are seeded on first visit", async ({ browser, baseline, caseDrift, finding }) => {
  finding("The first visit to /crm/deals seeds the default stages twice: the board shows two Lead, two Qualified ... columns (12 columns) and GET /crm/deals/stages then returns twelve rows with positions 1-12 instead of six with positions 1-6. DealsService.board() runs stages() and list() (which itself calls stages()) in Promise.all, so two requests each find no rows and each insert the six defaults (deals.service.ts stages(): read, then insert, no lock or unique key).");
  caseDrift("'Fresh organisation with no deal_stages rows' → a brand-new throwaway workspace (seeding is per org, so Org A may already have been seeded by an earlier test); the empty deal_stages table is confirmed with a count before the first visit. The board shows each column's name, WON/LOST tag and colour dot but not its probability, so the probabilities (and the colours, again) are read from GET /crm/deals/stages; the dot colours are asserted on the page too.");
  const { ws } = await crm(baseline.orgA.id, "CRM Stages Co");
  const count = async () => (await withSql((sql) => sql<{ n: number }[]>`select count(*)::int as n from deal_stages where organization_id = ${ws.orgId}`))[0]!.n; // verifies the precondition 'no deal_stages rows'; the stages API would seed them
  expect(await count()).toBe(0);

  const { page, ctx } = await signIn(browser, ws.owner);
  await page.goto("/crm/deals");
  const names = ["Lead", "Qualified", "Proposal", "Negotiation", "Won", "Lost"];
  const rgb = ["rgb(148, 163, 184)", "rgb(14, 165, 233)", "rgb(99, 102, 241)", "rgb(245, 158, 11)", "rgb(16, 185, 129)", "rgb(248, 113, 113)"]; // #94a3b8 #0ea5e9 #6366f1 #f59e0b #10b981 #f87171
  const headers = page.getByText(/^(Lead|Qualified|Proposal|Negotiation|Won|Lost)$/);
  await expect(headers.first()).toBeVisible();
  await expect.poll(async () => (await headers.allTextContents()).length, { message: "the columns have rendered" }).toBeGreaterThanOrEqual(6);
  expect.soft(await headers.allTextContents(), "board columns, left to right").toEqual(names);
  for (let i = 0; i < names.length; i++) await expect.soft(page.getByText(names[i]!, { exact: true }).first().locator("xpath=../span[1]")).toHaveCSS("background-color", rgb[i]!); // the colour dot of each stage's (first) column
  const tags = page.getByText(/^(won|lost)$/);
  expect.soft(await tags.allTextContents(), "WON and LOST tags (upper-cased by CSS)").toEqual(["won", "lost"]);

  const stages = await stagesOf(ws.ownerApi);
  expect.soft(stages.map((s) => [s.name, s.kind, s.probability, s.color, s.position])).toEqual([
    ["Lead", "open", 10, "#94a3b8", 1],
    ["Qualified", "open", 25, "#0ea5e9", 2],
    ["Proposal", "open", 50, "#6366f1", 3],
    ["Negotiation", "open", 75, "#f59e0b", 4],
    ["Won", "won", 100, "#10b981", 5],
    ["Lost", "lost", 0, "#f87171", 6],
  ]);
  test.info().annotations.push({ type: "note", description: `T13: deal_stages rows after the first visit: ${await count()}; board columns: ${(await headers.allTextContents()).length}` });
  await ctx.close();
});

test("TC-53-02 Create a deal lands in the first open stage with defaults", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("Expected close '2026-10-31' → today + 30 days (a fixed past date is not essential to the case). Owner initials 'RA' → 'R': the card prints the first letter of each word of the owner's name and the owner is named 'Rafi' (one word), so two letters cannot occur. Company 'Dotbox' → 'Dotbox <uid>'. Activity deal:created is read from the audit log (GET /audit?entityType=deal). 'position = previous max + 1': another deal is made first, so the previous max is 1.");
  const tag = uid();
  const { ws, rafi } = await crm(baseline.orgA.id, "CRM Deal Create Co", { rafi: true });
  const company = await mkCompany(ws.ownerApi, `Dotbox ${tag}`);
  await json<{ id: string }>(await ws.ownerApi.post("crm/contacts", { data: { firstName: "Mr.", lastName: "Kim", companyId: company.id } }), "contact");
  const lead = await stageNamed(ws.ownerApi, "Lead");
  await mkDeal(ws.ownerApi, `Earlier deal ${tag}`);
  const prevMax = Math.max(...(await json<DealRow[]>(await ws.ownerApi.get("crm/deals"), "deals")).filter((d) => d.stageId === lead.id).map((d) => d.position));
  expect(prevMax).toBe(1);

  const { page, ctx } = await signIn(browser, rafi!.acct);
  await page.getByRole("link", { name: "Deals", exact: true }).click();
  await page.getByRole("button", { name: "New deal" }).click();
  const dialog = page.locator("form").filter({ has: page.getByRole("heading", { name: "New deal" }) });
  const title = `Dotbox website ${tag}`;
  await dialog.getByLabel("Title").fill(title);
  await dialog.getByLabel("Company").selectOption({ label: `Dotbox ${tag}` });
  await dialog.getByLabel("Contact").selectOption({ label: "Mr. Kim" });
  await dialog.getByLabel("Value").fill("5000");
  await dialog.getByLabel("Expected close").fill(localDay(30));
  const [res] = await Promise.all([page.waitForResponse(apiCall("crm/deals", "POST")), dialog.getByRole("button", { name: "Create" }).click()]);
  expect(res.status()).toBe(201);
  const made = await res.json();
  await expect(dialog).toBeHidden();

  const c = card(page, title);
  await expect(column(page, "Lead").getByText(title, { exact: true })).toBeVisible();
  await expect(c).toContainText(`Dotbox ${tag}`);
  await expect(c).toContainText("$5,000.00");
  await expect(c).toContainText("10%");
  await expect(c.getByTitle("Rafi")).toHaveText("R");

  const d = await dealOf(ws.ownerApi, made.id);
  expect(d).toMatchObject({ stageId: lead.id, probability: 10, currency: "USD", ownerId: rafi!.acct.id, position: prevMax + 1, closedAt: null, value: 5000 });
  expect(d.expectedCloseDate).not.toBeNull();
  expect(Math.abs(new Date(d.expectedCloseDate!).getTime() - new Date(`${localDay(30)}`).getTime())).toBeLessThan(86_400_000);
  const feed = await auditOf(ws.ownerApi, "deal", made.id);
  expect(feed.map((e) => e.action)).toContain("created");
  await ctx.close();
});

test("TC-53-03 Drag a card to another stage updates stage, probability and activity", async ({ browser, baseline, uid, caseDrift, finding }) => {
  finding("The move is not optimistic: while PATCH /crm/deals/<id>/move is held, the card stays in Lead and only jumps to Negotiation once the server has answered and the board is refetched. DealsPage.onDragEnd writes the optimistic board with qc.setQueryData([\"deal-board\"], ...) but the board query is keyed [\"deal-board\", staleDays], so the write lands on a cache entry nothing renders.");
  caseDrift("a deal already in Negotiation (value 1,000) is added so 'max+1' and the column totals mean something: the dragged deal's position is 2, Negotiation shows count 2, $6,000.00 and $4,500.00 weighted. The move response is held by a route until the card is seen in Negotiation, which is what proves the move is optimistic. Activity 'stage_changed' is read from the audit log (GET /audit?entityType=deal).");
  const tag = uid();
  const { ws, rafi } = await crm(baseline.orgA.id, "CRM Drag Co", { rafi: true });
  const { deal } = await dotbox(ws.ownerApi, tag);
  const negotiation = await stageNamed(ws.ownerApi, "Negotiation");
  const lead = await stageNamed(ws.ownerApi, "Lead");
  const other = await mkDeal(ws.ownerApi, `Already negotiating ${tag}`, { stageId: negotiation.id, value: 1000 });
  expect(other.position).toBe(1);
  expect(deal.stageId).toBe(lead.id);
  expect(deal.probability).toBe(10);

  const { page, ctx } = await signIn(browser, rafi!.acct);
  await page.goto("/crm/deals");
  const title = `Dotbox website ${tag}`;
  await expect(column(page, "Lead").getByText(title, { exact: true })).toBeVisible();
  // hold the PATCH so the optimistic state can be looked at
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route(`**/api/crm/deals/${deal.id}/move`, async (route) => {
    await held;
    await route.continue();
  });
  const moveReq = page.waitForRequest(requestPath(`crm/deals/${deal.id}/move`, "PATCH"));
  await dragTo(page, card(page, title), column(page, "Negotiation"));
  const req = await moveReq;
  expect(req.postDataJSON()).toEqual({ stageId: negotiation.id, position: 2 });
  await expect.soft(column(page, "Negotiation").getByText(title, { exact: true }), "optimistic: the card is in Negotiation before the server has answered").toBeVisible();
  const answered = page.waitForResponse(apiCall(`crm/deals/${deal.id}/move`, "PATCH"));
  release();
  expect((await answered).status()).toBe(200);
  await expect(column(page, "Negotiation").getByText(title, { exact: true }), "control: once the server has answered the card is in Negotiation").toBeVisible();
  await expect(column(page, "Lead").getByText(title, { exact: true })).toHaveCount(0);

  // column headers recompute
  const neg = column(page, "Negotiation");
  await expect(neg.getByText("2", { exact: true })).toBeVisible();
  await expect(neg).toContainText("$6,000.00 · $4,500.00 weighted"); // 1,000 + 5,000; 750 + 3,750
  await expect(column(page, "Lead")).toContainText("$0.00 · $0.00 weighted");
  // drawer
  await card(page, title).click();
  const drawer = page.locator("aside").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  await expect(drawer.getByRole("combobox").first()).toHaveValue(negotiation.id);
  await expect(drawer.getByRole("combobox").first().locator("option:checked")).toHaveText("Negotiation");
  await expect(drawer.getByText("Probability").locator("xpath=..").getByRole("spinbutton")).toHaveValue("75");
  // activity
  const feed = (await auditOf(ws.ownerApi, "deal", deal.id)).filter((e) => e.action === "stage_changed");
  expect(feed).toHaveLength(1);
  expect(feed[0]!.changes).toEqual([{ field: "stage", from: "Lead", to: "Negotiation" }]);
  expect(feed[0]!.actor?.id).toBe(rafi!.acct.id);
  await ctx.close();
});

test("TC-53-08 RBAC: member vs admin on deals and stages", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sakif', admin 'Sajol', member 'Rafi'). 'POST /crm/deals/sweep' for Rafi is refused by the role guard before the sweep runs (step 3 only); Sajol's step 5 repeats step 2 as the case says (it does not call the sweep). Standing drift: POSTs answer 201 where a case says 2xx/200. Rafi's stage calls target the 'Qualified' stage; Sajol's use a stage she creates herself (and deletes), so the baseline stages stay intact.");
  const tag = uid();
  const { sajol, rafi } = await crm(baseline.orgA.id, "CRM Deal RBAC Co", { sajol: true, rafi: true });
  const { deal } = await dotbox(sajol!.api, tag);
  const stages = await stagesOf(sajol!.api);
  const qualified = stages.find((s) => s.name === "Qualified")!;

  // 1: Rafi can create, edit and move deals
  const mine = await rafi!.api.post("crm/deals", { data: { title: `Rafi deal ${tag}` } });
  expect(mine.status()).toBe(201);
  const mineId = (await mine.json()).id as string;
  expect((await rafi!.api.patch(`crm/deals/${mineId}`, { data: { value: 10 } })).status()).toBe(200);
  expect((await rafi!.api.patch(`crm/deals/${mineId}/move`, { data: { stageId: qualified.id, position: 1 } })).status()).toBe(200);
  expect((await dealOf(sajol!.api, mineId)).stageId).toBe(qualified.id);
  // 2: Rafi cannot touch the stages
  const refused = [
    await rafi!.api.post("crm/deals/stages", { data: { name: "X" } }),
    await rafi!.api.patch(`crm/deals/stages/${qualified.id}`, { data: { name: "Hacked" } }),
    await rafi!.api.put("crm/deals/stages/order", { data: { ids: [...stages].reverse().map((s) => s.id) } }),
    await rafi!.api.delete(`crm/deals/stages/${qualified.id}`),
  ];
  for (const r of refused) {
    expect(r.status(), `${r.url()}`).toBe(403);
    expect(await refusal(r)).toBe(MESSAGE_403_ADMIN);
  }
  expect((await stagesOf(sajol!.api)).map((s) => [s.id, s.name, s.position])).toEqual(stages.map((s) => [s.id, s.name, s.position])); // nothing moved
  // 3: nor delete, convert or sweep
  const refused3 = [await rafi!.api.delete(`crm/deals/${deal.id}`), await rafi!.api.post(`crm/deals/${deal.id}/convert`), await rafi!.api.post("crm/deals/sweep")];
  for (const r of refused3) {
    expect(r.status(), `${r.url()}`).toBe(403);
    expect(await refusal(r)).toBe(MESSAGE_403_ADMIN);
  }
  expect((await dealOf(sajol!.api, deal.id)).project).toBeNull();
  expect((await json<{ id: string }[]>(await sajol!.api.get("crm/deals"), "deals")).map((d) => d.id), "the refused delete archived nothing").toContain(deal.id);

  // 4: Settings > Deal stages for Rafi (read-only) and, as a control, for Sajol
  const r = await signIn(browser, rafi!.acct);
  await openSettingsSection(r.page, "Deal stages");
  await expect(r.page.getByRole("heading", { name: "Deal stages" })).toBeVisible();
  await expect(r.page.getByText("You can view these settings. Only owners and admins can change them.")).toBeVisible();
  const rStages = r.page.getByRole("heading", { name: "Deal stages" }).locator("xpath=..");
  await expect(rStages.getByRole("combobox")).toHaveCount(6); // the stages are listed (the kind select of each) ...
  for (const box of await rStages.getByRole("combobox").all()) await expect(box).toBeDisabled(); // ... and none can be changed
  await expect(r.page.getByRole("button", { name: "Delete" })).toHaveCount(0);
  await expect(r.page.getByRole("button", { name: "Add stage" })).toHaveCount(0);
  await r.ctx.close();
  const s = await signIn(browser, sajol!.acct);
  await openSettingsSection(s.page, "Deal stages");
  await expect(s.page.getByRole("button", { name: "Delete" })).toHaveCount(6);
  await expect(s.page.getByRole("button", { name: "Add stage" })).toBeVisible();
  for (const box of await s.page.getByRole("heading", { name: "Deal stages" }).locator("xpath=..").getByRole("combobox").all()) await expect(box).toBeEnabled();
  await s.ctx.close();

  // 5: Sajol repeats step 2
  const created = await sajol!.api.post("crm/deals/stages", { data: { name: `X ${tag}` } });
  expect(created.status()).toBe(201);
  const x = (await created.json()) as { id: string };
  expect((await sajol!.api.patch(`crm/deals/stages/${x.id}`, { data: { name: `X2 ${tag}` } })).status()).toBe(200);
  const now = await stagesOf(sajol!.api);
  expect((await sajol!.api.put("crm/deals/stages/order", { data: { ids: now.map((st) => st.id) } })).status()).toBe(200);
  expect((await sajol!.api.delete(`crm/deals/stages/${x.id}`)).status()).toBe(200);
  expect((await stagesOf(sajol!.api)).map((st) => st.id)).toEqual(stages.map((st) => st.id));
});

test("TC-53-10 Tenant isolation: stages, companies and deals from another org", async ({ baseline, uid, caseDrift }) => {
  caseDrift("two throwaway workspaces stand in for Org A and Org B; Sakif owns A and every call uses x-org-id = A, so no membership in B is needed. Org A's D1 is made in its second open stage (Qualified) so that 'falls back to A's first open stage' (step 5) is distinguishable from D1's own stage.");
  const tag = uid();
  const A = await workspace(baseline.orgA.id, "CRM Deal Tenant A", "Sakif");
  const B = await workspace(baseline.orgA.id, "CRM Deal Tenant B", "Bob");
  const aStages = await stagesOf(A.ownerApi);
  const bStages = await stagesOf(B.ownerApi);
  const s2 = bStages.find((s) => s.name === "Qualified")!;
  const c2 = await mkCompany(B.ownerApi, `Acme ${tag}`);
  const d2 = await mkDeal(B.ownerApi, `B deal ${tag}`, { companyId: c2.id });
  const d1 = await mkDeal(A.ownerApi, `A deal ${tag}`, { stageId: aStages.find((s) => s.name === "Qualified")!.id });
  expect(new Set([...aStages, ...bStages].map((s) => s.id)).size, "no stage id is shared").toBe(12);

  // 1: move A's deal into B's stage
  const move = await A.ownerApi.patch(`crm/deals/${d1.id}/move`, { data: { stageId: s2.id, position: 1 } });
  expect(move.status()).toBe(404);
  expect(await refusal(move)).toBe("Stage not found");
  expect((await dealOf(A.ownerApi, d1.id)).stageId, "D1 did not move").toBe(d1.stageId);
  // 2: B's company on an A deal
  const bad = await A.ownerApi.post("crm/deals", { data: { title: "x", companyId: c2.id } });
  expect(bad.status()).toBe(400);
  expect(await refusal(bad)).toBe("Company not found in this organization");
  // 3: B's deal
  const get = await A.ownerApi.get(`crm/deals/${d2.id}`);
  expect(get.status()).toBe(404);
  expect(await refusal(get)).toBe("Deal not found");
  expect((await dealOf(B.ownerApi, d2.id)).id, "control: B reads its own deal").toBe(d2.id);
  // 4: board
  const board = await json<{ deals: { id: string }[] }[]>(await A.ownerApi.get("crm/deals/board"), "board");
  const ids = board.flatMap((c) => c.deals.map((d) => d.id));
  expect(ids).toContain(d1.id); // control: A's own deal is on A's board
  expect(ids).not.toContain(d2.id);
  // 5: a foreign stageId is ignored, no leak
  const y = await A.ownerApi.post("crm/deals", { data: { title: "y", stageId: s2.id } });
  expect(y.status()).toBe(201);
  const yRow = (await y.json()) as DealRow;
  expect(yRow.stageId).toBe(aStages.find((s) => s.name === "Lead")!.id);
  expect(yRow.stageId).not.toBe(s2.id);
});
