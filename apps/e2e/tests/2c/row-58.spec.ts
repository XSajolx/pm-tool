import { test, expect } from "../../src/fixtures.js";
import { HEX48, NOT_VALID, apiCall, countTitled, crm, dotbox, joinAsAdmin, mkCompany, mkContact, mkDeal, mkProposal, notificationsOf, anonymous, openAnon, proposalOf, publicCall, sendProposal, shortDate, signIn, workspace } from "./helpers.js";

/** Company Dotbox with Mr. Kim (primary) and Ms. Lee, a deal in `stage`, and a draft proposal made by `api`. */
async function twoContacts(api: import("@playwright/test").APIRequestContext, tag: string, stage = "Proposal", dealApi = api) {
  const set = await dotbox(dealApi, tag, { stage });
  const lee = await mkContact(api, "Ms.", { lastName: "Lee", title: "COO", email: `lee-${tag}@dotbox.kr`, companyId: set.company.id });
  const proposal = await mkProposal(api, set.deal.id);
  return { ...set, lee, proposal };
}

test("TC-58-01 Send to two contacts creates two distinct links", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("POST /send answers 201 where the case says nothing (NestJS default). 'Draft PRO-0001 for Dotbox' → PRO-0001 of a throwaway workspace; names carry a <uid> suffix. Mr. Kim is pre-ticked in the send dialog (the proposal's contact), so 'tick Mr. Kim and Ms. Lee' = Kim already ticked, Lee ticked by click.");
  const tag = uid();
  const { ws, sajol } = await crm(baseline.orgA.id, "CRM Two Links Co", { sajol: true });
  const { proposal: p, kim, lee } = await twoContacts(ws.ownerApi, tag);
  expect(p.number).toBe("PRO-0001");

  const { page, ctx } = await signIn(browser, sajol!.acct);
  await page.goto(`/crm/proposals/${p.id}`);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const dialog = page.locator("div").filter({ has: page.getByRole("heading", { name: "Send v1" }) }).last();
  const kimBox = dialog.getByRole("checkbox", { name: /Mr\. Kim/ });
  const leeBox = dialog.getByRole("checkbox", { name: /Ms\. Lee/ });
  await kimBox.setChecked(true);
  await leeBox.setChecked(true);
  await expect(kimBox).toBeChecked();
  await expect(leeBox).toBeChecked();
  const [res] = await Promise.all([page.waitForResponse(apiCall(`crm/proposals/${p.id}/send`, "POST")), dialog.getByRole("button", { name: "Send to 2" }).click()]);
  expect(res.status()).toBe(201);

  // 3: the aside
  const aside = page.locator("aside").filter({ has: page.getByRole("heading", { name: "Versions & recipients" }) });
  const rowOf = (name: string) => aside.getByText(name, { exact: true }).locator("xpath=../..");
  const today = shortDate(new Date());
  const links: string[] = [];
  for (const name of ["Mr. Kim", "Ms. Lee"]) {
    const row = rowOf(name);
    await expect(row).toBeVisible();
    await expect(row.getByText("sent", { exact: true })).toBeVisible();
    await expect(row).toContainText(`sent ${today}`);
    await expect(row.getByText(/^viewed/)).toHaveCount(0);
    links.push(await row.getByRole("textbox").inputValue());
  }
  await expect(aside.getByText("v1", { exact: true })).toHaveCount(1);
  // 4: the links differ, each ends in a 48-hex token
  expect(links[0]).not.toBe(links[1]);
  const tokens = links.map((l) => l.split("/p/")[1]!);
  for (const t of tokens) expect(t).toMatch(HEX48);
  expect(tokens[0]).not.toBe(tokens[1]);

  // 5: API
  const got = await proposalOf(sajol!.api, p.id);
  expect(got.versions).toHaveLength(1);
  const rcs = got.versions[0]!.recipients as unknown as { name: string; token: string; viewedAt: string | null; viewCount: number; contactId: string }[];
  expect(rcs).toHaveLength(2);
  expect(rcs.map((r) => r.name).sort()).toEqual(["Mr. Kim", "Ms. Lee"]);
  expect(new Set(rcs.map((r) => r.token)).size).toBe(2);
  for (const r of rcs) {
    expect(r.token).toMatch(HEX48);
    expect(r.viewedAt).toBeNull();
    expect(r.viewCount).toBe(0);
  }
  expect(rcs.find((r) => r.name === "Mr. Kim")!.token, "the aside's link is Kim's API token").toBe(tokens[0]);
  expect(rcs.find((r) => r.contactId === lee.id)!.token).toBe(tokens[1]);
  expect(rcs.find((r) => r.contactId === kim.id)!.name).toBe("Mr. Kim");

  // the Proposals list
  await page.goto("/crm/proposals");
  const listRow = page.getByRole("row").filter({ hasText: p.number });
  await expect(listRow).toContainText("2 sent · 0 viewed · 0 signed");
  await ctx.close();
});

test("TC-58-02 First open marks viewed, updates status and notifies once", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("'Mr. Kim's link' → the link of recipient Mr. Kim in a throwaway workspace (names carry a <uid>); 'private window' = a fresh browser context with no storage. App e-mail is not part of this case. Reading the inboxes: counted through GET /notifications for Sajol and Rafi before and after, then each inbox page is opened.");
  const tag = uid();
  const { ws, sajol, rafi } = await crm(baseline.orgA.id, "CRM First View Co", { sajol: true, rafi: true });
  const { deal, kim } = await dotbox(rafi!.api, tag, { stage: "Proposal" });
  expect(deal.ownerId).toBe(rafi!.acct.id);
  const p = await mkProposal(sajol!.api, deal.id);
  const sent = await sendProposal(sajol!.api, p.id, [{ contactId: kim.id }]);
  expect(sent.number).toBe("PRO-0001");
  const rc = sent.versions[0]!.recipients[0]!;
  const NOTE = "Mr. Kim viewed proposal PRO-0001 v1";
  expect(countTitled(await notificationsOf(sajol!.api), NOTE), "before: Sajol").toBe(0);
  expect(countTitled(await notificationsOf(rafi!.api), NOTE), "before: Rafi").toBe(0);

  // 1: the client's page
  // The public page sometimes stays on "Loading…". Reload only then (after a bounded 15 s wait, never once it has rendered); a reload made after the API
  // already counted a view is an extra view, so it is counted and the expected viewCount / "(N×)" follow it.
  test.slow();
  const viewCountOf = async () => ((await proposalOf(sajol!.api, p.id)).versions[0]!.recipients[0] as unknown as { viewCount: number }).viewCount;
  const anon = await anonymous(browser);
  await anon.page.goto(`/p/${rc.token}`);
  let reloads = 0;
  let extraViews = 0;
  for (;;) {
    try {
      await expect(anon.page.getByText("Proposal PRO-0001 · version 1", { exact: true })).toBeVisible({ timeout: 15_000 });
      break;
    } catch (e) {
      const stuck = await anon.page.getByText("Loading…", { exact: true }).isVisible();
      if (!stuck || reloads === 3) throw e;
      if ((await viewCountOf()) >= 1) extraViews++;
      reloads++;
      test.info().annotations.push({ type: "note", description: `T13: the public proposal page stayed on "Loading…" for 15 s; reload ${reloads} (${extraViews} made after the API had already counted the view)` });
      await anon.page.reload();
    }
  }
  const N = 1 + extraViews;
  await expect(anon.page.getByText("Viewing as Mr. Kim", { exact: true })).toBeVisible();

  // 2: Sajol's proposal page
  const { page, ctx } = await signIn(browser, sajol!.acct);
  await page.goto(`/crm/proposals/${p.id}`);
  const aside = page.locator("aside").filter({ has: page.getByRole("heading", { name: "Versions & recipients" }) });
  const row = aside.getByText("Mr. Kim", { exact: true }).locator("xpath=../..");
  await expect(row.getByText("viewed", { exact: true })).toBeVisible();
  const today = shortDate(new Date());
  await expect(row).toContainText(`viewed ${today} (${N}×)`);
  await expect(page.getByText("Viewed", { exact: true }).first()).toBeVisible(); // the status pill
  await expect(page.getByText("Sent", { exact: true })).toHaveCount(0);

  // 3: both inboxes, once each
  const s = await notificationsOf(sajol!.api);
  const r = await notificationsOf(rafi!.api);
  expect(countTitled(s, NOTE), "Sajol (creator)").toBe(1);
  expect(countTitled(r, NOTE), "Rafi (deal owner)").toBe(1);
  await page.goto("/inbox");
  await expect(page.getByText(NOTE, { exact: true })).toHaveCount(1);
  await ctx.close();
  const rafiSess = await signIn(browser, rafi!.acct);
  await rafiSess.page.goto("/inbox");
  await expect(rafiSess.page.getByText(NOTE, { exact: true })).toHaveCount(1);
  await rafiSess.ctx.close();

  // 4: API
  const got = await proposalOf(sajol!.api, p.id);
  expect(got.status).toBe("viewed");
  const r1 = got.versions[0]!.recipients[0] as unknown as { viewedAt: string; lastViewedAt: string; viewCount: number };
  expect(r1.viewedAt).toBeTruthy();
  expect(r1.lastViewedAt).toBeTruthy();
  expect(r1.viewCount, "1 + the reloads made after a counted view").toBe(N);
  if (N === 1) expect(r1.viewedAt, "a single view: first = last").toBe(r1.lastViewedAt);
  else expect(new Date(r1.lastViewedAt).getTime(), "after extra views lastViewedAt moved on").toBeGreaterThan(new Date(r1.viewedAt).getTime());
  // still exactly one notification after the whole sequence (the reload of the page counted no second announcement)
  expect(countTitled(await notificationsOf(sajol!.api), NOTE)).toBe(1);
  await anon.ctx.close();
});

test("TC-58-07 Security: unknown tokens leak nothing", async ({ baseline, uid, caseDrift }) => {
  caseDrift("'response times comparable' is measured as the median of 8 calls for each of the two unknown tokens (same lookup path), the difference bounded at 250 ms; a valid-token call is not timed because it also writes the view. Payload check: 'no deal value' uses a deal value of 7731 that appears nowhere in the proposal, 'no internal ids beyond number' = none of the proposal, deal, company, contact, recipient or org ids appears in the JSON.");
  const tag = uid();
  const { ws, sajol } = await crm(baseline.orgA.id, "CRM Unknown Token Co", { sajol: true });
  const { deal, kim, company, lee, proposal } = await twoContacts(ws.ownerApi, tag);
  expect((await ws.ownerApi.patch(`crm/deals/${deal.id}`, { data: { value: 7731 } })).status()).toBe(200);
  const sent = await sendProposal(sajol!.api, proposal.id, [{ contactId: kim.id }, { contactId: lee.id }]);
  const [rKim, rLee] = ["Mr. Kim", "Ms. Lee"].map((n) => sent.versions[0]!.recipients.find((r) => r.name === n)!);

  // control: the valid token returns the proposal
  const ok = await publicCall("get", `public/proposals/${rKim!.token}`);
  expect(ok.status).toBe(200);
  expect(ok.body.proposal.number).toBe("PRO-0001");

  const zeros = "0".repeat(48);
  const altered = rKim!.token.slice(0, -1) + (rKim!.token.endsWith("0") ? "1" : "0");
  const bodies: Record<string, unknown> = {};
  for (const [label, path] of [["zeros", `public/proposals/${zeros}`], ["altered", `public/proposals/${altered}`], ["pdf", `public/proposals/${zeros}/pdf`]] as const) {
    const r = await publicCall("get", path);
    expect(r.status, label).toBe(404);
    expect(r.body.message, label).toBe(NOT_VALID);
    expect(Object.keys(r.body).sort(), `${label}: nothing but the error envelope`).toEqual(["error", "message", "statusCode"]);
    bodies[label] = r.body;
    for (const secret of [proposal.number, proposal.id, deal.id, company.id, ws.orgId, `Dotbox ${tag}`, "Kim"]) expect(r.text, `${label} must not mention ${secret}`).not.toContain(secret);
  }
  expect(bodies.zeros).toEqual(bodies.altered);
  expect(bodies.zeros).toEqual(bodies.pdf);

  // timing
  const median = async (path: string) => {
    const t: number[] = [];
    for (let i = 0; i < 8; i++) {
      const a = performance.now();
      await publicCall("get", path);
      t.push(performance.now() - a);
    }
    return t.sort((x, y) => x - y)[4]!;
  };
  const mZ = await median(`public/proposals/${zeros}`);
  const mA = await median(`public/proposals/${altered}`);
  test.info().annotations.push({ type: "note", description: `T13: median response time of an all-zero unknown token ${mZ.toFixed(0)} ms vs a one-character-changed token ${mA.toFixed(0)} ms` });
  expect(Math.abs(mZ - mA)).toBeLessThan(250);

  // 4: the payload of a valid view
  const v = (await publicCall("get", `public/proposals/${rKim!.token}`)).body;
  const text = JSON.stringify(v);
  expect(Object.keys(v).sort()).toEqual(["proposal", "recipient", "token"]);
  expect(Object.keys(v.recipient).sort()).toEqual(["acceptedAt", "declinedAt", "name", "signerName", "signerTitle"]);
  expect(v.recipient.name).toBe("Mr. Kim");
  expect(v.proposal.sections.length, "control: the version content is there").toBeGreaterThan(0);
  expect(v.proposal.number).toBe("PRO-0001");
  expect(v.proposal.total).toBe(5000); // the proposal's own total (the deal's 7731 is the check below)
  for (const forbidden of [rLee!.token, rLee!.id, rKim!.id, proposal.id, deal.id, company.id, kim.id, lee.id, ws.orgId, "7731", lee.fullName]) expect(text, `payload must not contain ${forbidden}`).not.toContain(forbidden);
  expect(text.toLowerCase()).not.toMatch(/hourly|"rate"|rates|cost|margin/);
  expect(Object.keys(v.proposal).sort()).toEqual(["company", "currency", "expired", "from", "latest", "number", "pdfUrl", "sections", "sentAt", "status", "title", "total", "validUntil", "version"]);
});

test("TC-58-09 Tenant isolation: tokens and proposal ids across orgs", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("'Sakif also in org B' → the owner of the Org A workspace is made an admin of a second throwaway workspace (the same account in both); 'PA' belongs to the first workspace. Step 1's notification clause is checked through GET /notifications of that account in both workspaces.");
  const tag = uid();
  const a = await crm(baseline.orgA.id, "CRM Tenant Proposal A", {});
  const b = await workspace(baseline.orgA.id, "CRM Tenant Proposal B", "Omar");
  const sakifInB = await joinAsAdmin(b, a.ws.owner);
  const { deal, kim } = await dotbox(a.ws.ownerApi, tag, { stage: "Proposal" });
  const pa = await mkProposal(a.ws.ownerApi, deal.id);
  const sent = await sendProposal(a.ws.ownerApi, pa.id, [{ contactId: kim.id }]);
  const ta = sent.versions[0]!.recipients[0]!.token;
  // org B has a proposal of its own (the positive control for the list)
  const co = await mkCompany(b.ownerApi, `Other ${tag}`);
  const dB = await mkDeal(b.ownerApi, `Other deal ${tag}`, { companyId: co.id });
  const pb = await mkProposal(b.ownerApi, dB.id);
  const NOTE = "Mr. Kim viewed proposal PRO-0001 v1";

  // 1: the public page renders PA's content
  const anon = await openAnon(browser, `/p/${ta}`, (pg) => pg.getByText("Proposal PRO-0001 · version 1", { exact: true }));
  await expect(anon.page.getByRole("heading", { level: 1 })).toHaveText(`Dotbox website ${tag} — Dotbox ${tag}`);
  await anon.ctx.close();
  // 2, 3: from org B
  const get = await sakifInB.get(`crm/proposals/${pa.id}`);
  expect(get.status()).toBe(404);
  const list = await sakifInB.get("crm/proposals");
  expect(list.status()).toBe(200);
  const rows = (await list.json()) as { id: string }[];
  expect(rows.map((r) => r.id), "control: B's own proposal is listed").toContain(pb.id);
  expect(rows.map((r) => r.id)).not.toContain(pa.id);
  // nothing changed in A (read back as A's owner) and the view notified only A
  expect((await proposalOf(a.ws.ownerApi, pa.id)).status).toBe("viewed");
  expect(countTitled(await notificationsOf(a.ws.ownerApi), NOTE), "org A inbox of the owner").toBe(1);
  expect(countTitled(await notificationsOf(sakifInB), NOTE), "the same account's org B inbox").toBe(0);
  expect(countTitled(await notificationsOf(b.ownerApi), NOTE), "org B's own owner").toBe(0);
});
