import { test, expect } from "../../src/fixtures.js";
import { apiCall, auditOf, card, column, countTitled, crm, dealOf, dotbox, gotoReady, mkProposal, notificationsOf, openAnon, openDeal, proposalOf, publicCall, sendProposal, shortDate, signIn, stagesOf, workspace } from "./helpers.js";

const PROPOSAL_STAGE = "Proposal";

/** Sajol (admin, creator) and Rafi (member, deal owner) in a throwaway workspace; "Dotbox website" in Proposal; PRO-0001 v1 sent to Mr. Kim. */
async function signable(baseline: { orgA: { id: string } }, tag: string, name: string) {
  const c = await crm(baseline.orgA.id, name, { sajol: true, rafi: true });
  const { company, kim, deal } = await dotbox(c.rafi!.api, tag, { stage: PROPOSAL_STAGE });
  expect(deal.ownerId).toBe(c.rafi!.acct.id);
  const p = await mkProposal(c.sajol!.api, deal.id);
  const sent = await sendProposal(c.sajol!.api, p.id, [{ contactId: kim.id }]);
  const rc = sent.versions[0]!.recipients[0]!;
  return { ...c, company, kim, deal, p, sent, token: rc.token, rcId: rc.id };
}
const ACCEPTED = "Mr. Kim accepted proposal PRO-0001 v1 🎉";
const SIGNED_NOTE = "Mr. Kim signed proposal PRO-0001 v1";
const notesOf = async (api: import("@playwright/test").APIRequestContext, dealId: string) => (await (await api.get(`crm/notes/deal/${dealId}`)).json()) as { body: string; kind: string }[];

test("TC-59-01 Accept & sign end-to-end", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("POST /public/proposals/<token>/accept answers 201 where the case says 200 (NestJS default, no @HttpCode). The signature is typed (the page has a Full name and a Title field and a typed-name preview, no drawing canvas), exactly as the case's steps say. 'Dotbox website' → 'Dotbox website <uid>' in a throwaway workspace with Sajol (admin, creator) and Rafi (member, deal owner). Activity 'won' is read from the audit log (GET /audit), which is where the deal's activity is exposed.");
  const tag = uid();
  const f = await signable(baseline, tag, "CRM Sign Co");
  const title = `Dotbox website ${tag}`;
  const before = await dealOf(f.sajol!.api, f.deal.id);
  expect(before.closedAt).toBeNull();
  expect(before.probability).not.toBe(100);
  expect(countTitled(await notificationsOf(f.sajol!.api), ACCEPTED)).toBe(0);

  // 1-4: the client's page
  const anon = await openAnon(browser, `/p/${f.token}`, (pg) => pg.getByRole("heading", { name: "Accept & sign", exact: true }));
  const pg = anon.page;
  await pg.getByPlaceholder("Full name").fill("Mr. Kim");
  await pg.getByPlaceholder("Title / role (optional)").fill("CEO");
  await pg.getByRole("checkbox", { name: /I have read this proposal/ }).check();
  const [res] = await Promise.all([pg.waitForResponse(apiCall(`public/proposals/${f.token}/accept`, "POST")), pg.getByRole("button", { name: "Accept & sign" }).click()]);
  expect(res.status()).toBe(201);
  const acceptedAt = ((await res.json()) as { recipient: { acceptedAt: string } }).recipient.acceptedAt;
  expect(acceptedAt).toBeTruthy();
  await expect(pg.getByText(/^✅ Accepted and signed by/)).toHaveText(`✅ Accepted and signed by Mr. Kim, CEO on ${new Date(acceptedAt).toLocaleString("en-US")}.`);
  await expect(pg.getByRole("button", { name: "Accept & sign" })).toHaveCount(0);
  await expect(pg.getByRole("heading", { name: "Accept & sign" })).toHaveCount(0);
  await anon.ctx.close();

  // 5: Sajol's views
  const s = await signIn(browser, f.sajol!.acct);
  await s.page.goto(`/crm/proposals/${f.p.id}`);
  await expect(s.page.getByText("Accepted", { exact: true }).first()).toBeVisible(); // pill
  await expect(s.page.getByText(`Accepted on ${shortDate(new Date())} — the content is frozen. Start a new proposal for changes.`)).toBeVisible();
  const aside = s.page.locator("aside").filter({ has: s.page.getByRole("heading", { name: "Versions & recipients" }) });
  const row = aside.getByText("Mr. Kim", { exact: true }).locator("xpath=../..");
  await expect(row.getByText("accepted", { exact: true })).toBeVisible();
  await expect(row).toContainText(`signed by Mr. Kim ${shortDate(new Date())}`);

  await s.page.goto("/crm/deals");
  const won = column(s.page, "Won");
  await expect(won.getByText(title, { exact: true })).toBeVisible();
  await expect(card(s.page, title)).toContainText("100%");
  const drawer = await openDeal(s.page, f.deal.id, title);
  await expect(drawer.getByText("Closed", { exact: true })).toBeVisible();
  await expect(drawer.getByText("Closed", { exact: true }).locator("xpath=..")).toContainText(shortDate(new Date()));
  const note = drawer.getByRole("listitem").filter({ hasText: SIGNED_NOTE });
  await expect(note).toHaveCount(1);
  await expect(note.getByText("📝", { exact: true })).toBeVisible();

  const after = await dealOf(f.sajol!.api, f.deal.id);
  const stages = await stagesOf(f.sajol!.api);
  expect(stages.find((x) => x.id === after.stageId)).toMatchObject({ name: "Won", kind: "won" });
  expect(after.probability).toBe(100);
  expect(after.closedAt).toBeTruthy();
  expect((await auditOf(f.sajol!.api, "deal", f.deal.id)).filter((e) => e.action === "won")).toHaveLength(1);
  const got = await proposalOf(f.sajol!.api, f.p.id);
  expect(got.status).toBe("accepted");

  // the inboxes
  expect(countTitled(await notificationsOf(f.sajol!.api), ACCEPTED), "Sajol (creator)").toBe(1);
  expect(countTitled(await notificationsOf(f.rafi!.api), ACCEPTED), "Rafi (deal owner)").toBe(1);
  await s.page.goto("/inbox");
  await expect(s.page.getByText(ACCEPTED, { exact: true })).toHaveCount(1);
  await s.ctx.close();
  const r = await signIn(browser, f.rafi!.acct);
  await r.page.goto("/inbox");
  await expect(r.page.getByText(ACCEPTED, { exact: true })).toHaveCount(1);
  await r.ctx.close();
});

test("TC-59-02 UI gating of the sign button", async ({ browser, baseline, uid }) => {
  const tag = uid();
  const f = await signable(baseline, tag, "CRM Sign Gate Co");
  const anon = await openAnon(browser, `/p/${f.token}`, (pg) => pg.getByRole("heading", { name: "Accept & sign", exact: true }));
  const pg = anon.page;
  const btn = pg.getByRole("button", { name: "Accept & sign" });
  const name = pg.getByPlaceholder("Full name");
  const box = pg.getByRole("checkbox", { name: /I have read this proposal/ });
  // 1: empty
  await expect(btn).toBeDisabled();
  // 2: "K" + ticked → still disabled; the preview shows "K" in italic serif
  await name.fill("K");
  await box.check();
  await expect(btn).toBeDisabled();
  const preview = pg.getByText("K", { exact: true });
  await expect(preview).toBeVisible();
  await expect(preview).toHaveCSS("font-style", "italic");
  expect(await preview.evaluate((el) => getComputedStyle(el).fontFamily.toLowerCase())).toContain("serif");
  // 3: "Kim" + unticked → disabled
  await name.fill("Kim");
  await box.uncheck();
  await expect(btn).toBeDisabled();
  // 4: "Kim" + ticked → enabled
  await box.check();
  await expect(btn).toBeEnabled();
  // control: the gate is the only thing that stood in the way - the same token is still unsigned
  const got = await proposalOf(f.sajol!.api, f.p.id);
  expect((got.versions[0]!.recipients[0] as unknown as { acceptedAt: string | null }).acceptedAt).toBeNull();
  await anon.ctx.close();
});

test("TC-59-03 API validation of the signature payload", async ({ baseline, uid, caseDrift }) => {
  caseDrift("POST answers 400 for each rejected payload as the case says; the final valid POST (a positive control, not a case step) answers 201 (NestJS default).");
  const tag = uid();
  const f = await signable(baseline, tag, "CRM Sign Validate Co");
  const url = `public/proposals/${f.token}/accept`;
  const msg = (r: { body: any }) => (Array.isArray(r.body.message) ? r.body.message.join("; ") : r.body.message);
  const r1 = await publicCall("post", url, { signerName: "Mr. Kim", agreed: false });
  expect(r1.status).toBe(400);
  expect(msg(r1)).toBe("Please confirm you agree to the terms");
  const r2 = await publicCall("post", url, { signerName: "K", agreed: true });
  expect(r2.status).toBe(400);
  expect(msg(r2)).toBe("Type your full name to sign");
  const r3 = await publicCall("post", url, { agreed: true });
  expect(r3.status).toBe(400);
  expect(msg(r3)).toBe("Type your full name to sign");
  const r4 = await publicCall("post", url, {});
  expect(r4.status).toBe(400);
  expect(msg(r4), "agreed is coerced to false").toBe("Please confirm you agree to the terms");

  // 5: nothing changed
  const got = await proposalOf(f.sajol!.api, f.p.id);
  expect(["sent", "viewed"]).toContain(got.status);
  expect((got.versions[0]!.recipients[0] as unknown as { acceptedAt: string | null }).acceptedAt).toBeNull();
  expect((await dealOf(f.sajol!.api, f.deal.id)).closedAt).toBeNull();
  expect(countTitled(await notificationsOf(f.rafi!.api), ACCEPTED)).toBe(0);
  expect((await notesOf(f.sajol!.api, f.deal.id)).filter((n) => n.body === SIGNED_NOTE)).toHaveLength(0);
  // control: the very same token signs with a valid payload, so the 400s were about the payload
  const ok = await publicCall("post", url, { signerName: "Mr. Kim", agreed: true });
  expect(ok.status).toBe(201);
  expect(ok.body.recipient.signerName).toBe("Mr. Kim");
});

test("TC-59-08 Data: idempotent acceptance", async ({ baseline, uid, caseDrift, finding }) => {
  finding("Two parallel first POST /public/proposals/<token>/accept requests both pass the acceptedAt check in ProposalsService.accept (read-then-write, no transaction or conditional update), so a double-click writes the 'Mr. Kim signed proposal PRO-0001 v1' deal note twice, sends two '🎉' notifications to each of the creator and the deal owner and records two 'won' activity entries. The case itself flags this ('flag if reproduced'). The later sequential accept adds nothing (the early return works).");
  caseDrift("'a minute later' → the third accept is sent right after the first two have answered, not after a 60 s sleep (no fixed sleeps); the early return on acceptedAt does not depend on elapsed time. POST answers 201 for each accepted call (NestJS default). 'one deal note' = notes on the deal with the signed text; 'one 🎉 notification per receiver' counted through GET /notifications for Sajol (creator) and Rafi (deal owner).");
  const tag = uid();
  const f = await signable(baseline, tag, "CRM Sign Twice Co");
  const url = `public/proposals/${f.token}/accept`;
  const payload = { signerName: "Mr. Kim", signerTitle: "CEO", agreed: true };
  // 1: two requests fired together (a double-click)
  const [a, b] = await Promise.all([publicCall("post", url, payload), publicCall("post", url, payload)]);
  expect([a.status, b.status]).toEqual([201, 201]);
  const counts = async () => ({
    notes: (await notesOf(f.sajol!.api, f.deal.id)).filter((n) => n.body === SIGNED_NOTE).length,
    sajol: countTitled(await notificationsOf(f.sajol!.api), ACCEPTED),
    rafi: countTitled(await notificationsOf(f.rafi!.api), ACCEPTED),
    won: (await auditOf(f.sajol!.api, "deal", f.deal.id)).filter((e) => e.action === "won").length,
  });
  const afterPair = await counts();
  // 2: a later third
  const c = await publicCall("post", url, payload);
  expect(c.status).toBe(201);
  expect(await counts(), "the later sequential accept changes nothing").toEqual(afterPair);
  // 3: one acceptedAt value everywhere
  const stamps = [a, b, c].map((r) => r.body.recipient.acceptedAt as string);
  for (const st of stamps) expect(st).toBeTruthy();
  expect(new Set(stamps).size, `acceptedAt values across the three answers: ${stamps.join(" | ")}`).toBe(1);
  const got = await proposalOf(f.sajol!.api, f.p.id);
  expect((got.versions[0]!.recipients[0] as unknown as { acceptedAt: string }).acceptedAt).toBe(stamps[0]);
  expect(got.status).toBe("accepted");
  // side effects exactly once
  expect.soft((await notesOf(f.sajol!.api, f.deal.id)).filter((n) => n.body === SIGNED_NOTE), "deal notes").toHaveLength(1);
  expect.soft(countTitled(await notificationsOf(f.sajol!.api), ACCEPTED), "Sajol's 🎉").toBe(1);
  expect.soft(countTitled(await notificationsOf(f.rafi!.api), ACCEPTED), "Rafi's 🎉").toBe(1);
  const wonEntries = (await auditOf(f.sajol!.api, "deal", f.deal.id)).filter((e) => e.action === "won");
  expect.soft(wonEntries, "the stage move to Won").toHaveLength(1);
  // positive control: the deal really moved (so 'exactly once' is about something that happened)
  const stages = await stagesOf(f.sajol!.api);
  const moved = await dealOf(f.sajol!.api, f.deal.id);
  expect(stages.find((x) => x.id === moved.stageId)?.kind).toBe("won");
});

test("TC-59-13 Tenant isolation: acceptance side effects stay in the proposal's org", async ({ baseline, uid, caseDrift }) => {
  caseDrift("'org B has its own Won stage and a deal DB with the same title' → a second throwaway workspace whose deal has the same title as DA (it sits in B's Proposal stage; B's stages are seeded so its Won stage exists). 'notification tables' are read through GET /notifications of each workspace's people (no API lists another org's inbox, so org B's owner is read as the positive-control receiver of nothing); POST accept answers 201 (NestJS default).");
  const tag = uid();
  const f = await signable(baseline, tag, "CRM Sign Tenant A");
  const b = await workspace(baseline.orgA.id, "CRM Sign Tenant B", "Omar");
  const dB = await dotbox(b.ownerApi, tag, { stage: PROPOSAL_STAGE });
  expect(dB.deal.title).toBe(f.deal.title);
  const stagesB = await stagesOf(b.ownerApi);
  expect(stagesB.some((x) => x.kind === "won"), "B has its own Won stage").toBe(true);
  const bBefore = await dealOf(b.ownerApi, dB.deal.id);

  const ok = await publicCall("post", `public/proposals/${f.token}/accept`, { signerName: "Mr. Kim", signerTitle: "CEO", agreed: true });
  expect(ok.status).toBe(201);
  // DA moved to org A's Won stage
  const stagesA = await stagesOf(f.sajol!.api);
  const da = await dealOf(f.sajol!.api, f.deal.id);
  expect(stagesA.find((x) => x.id === da.stageId)).toMatchObject({ name: "Won", kind: "won" });
  expect(stagesA.some((x) => x.id === da.stageId && !stagesB.some((y) => y.id === x.id))).toBe(true);
  // DB untouched
  const dbAfter = await dealOf(b.ownerApi, dB.deal.id);
  expect(dbAfter.stageId).toBe(bBefore.stageId);
  expect(dbAfter.closedAt).toBeNull();
  expect(dbAfter.probability).toBe(bBefore.probability);
  expect(stagesB.find((x) => x.id === dbAfter.stageId)?.kind).toBe("open");
  // notes: under A only
  expect((await notesOf(f.sajol!.api, f.deal.id)).filter((n) => n.body === SIGNED_NOTE)).toHaveLength(1);
  expect((await notesOf(b.ownerApi, dB.deal.id)).filter((n) => n.body === SIGNED_NOTE)).toHaveLength(0);
  // notifications: A's creator and owner, nobody in B
  expect(countTitled(await notificationsOf(f.sajol!.api), ACCEPTED)).toBe(1);
  expect(countTitled(await notificationsOf(f.rafi!.api), ACCEPTED)).toBe(1);
  expect((await notificationsOf(b.ownerApi)).filter((n) => n.verb === "proposal_accepted")).toHaveLength(0);
  expect(await (await b.ownerApi.get(`crm/proposals/${f.p.id}`)).status(), "B cannot see PA").toBe(404);
});

test("TC-59-15 Mobile: signing on a phone", { tag: "@mobile" }, async ({ page, baseline, uid, caseDrift, finding }) => {
  finding("The agreement checkbox and its label are smaller than the 44 px tap target the case asks to flag: the label row is 40 px high and the checkbox itself is the browser-default ~13 px square (PublicProposalPage.tsx: <label className=\"mt-3 flex items-start gap-2 text-sm\"> around a mt-0.5 default input). Everything else on the phone (stacked fields, preview, banner, decline row) fits the 375 px width.");
  caseDrift("'iPhone SE emulation (375 × 667)' → the mobile project's Pixel 7 context (touch, mobile) resized to 375 × 667 with setViewportSize. 'Button not obscured by the keyboard after blur' cannot show a real on-screen keyboard in emulation: it is checked as 'after blur the button is inside the viewport and is the element at its own centre point'. 'Tap Decline flow on another token' uses a second proposal's token (the first proposal is accepted by step 4, which closes the decline option for every recipient of it). POST accept answers 201 (NestJS default).");
  await page.setViewportSize({ width: 375, height: 667 });
  const tag = uid();
  const f = await signable(baseline, tag, "CRM Sign Mobile Co");
  // a second, separate proposal for the decline flow
  const { deal: deal2, kim: kim2 } = await dotbox(f.rafi!.api, `${tag}b`, { stage: PROPOSAL_STAGE });
  const p2 = await mkProposal(f.sajol!.api, deal2.id);
  const sent2 = await sendProposal(f.sajol!.api, p2.id, [{ contactId: kim2.id }]);
  const token2 = sent2.versions[0]!.recipients[0]!.token;

  // 1: open, scroll to Accept & sign
  await gotoReady(page, `/p/${f.token}`, (p) => p.getByRole("heading", { name: "Accept & sign", exact: true }));
  const heading = page.getByRole("heading", { name: "Accept & sign", exact: true });
  await heading.scrollIntoViewIfNeeded();
  const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(await noOverflow(), "no horizontal scroll").toBe(true);
  // 2: the fields stack in one column
  const name = page.getByPlaceholder("Full name");
  const role = page.getByPlaceholder("Title / role (optional)");
  await name.tap();
  await name.fill("Mr. Kim");
  await role.fill("CEO");
  const nb = (await name.boundingBox())!;
  const rb = (await role.boundingBox())!;
  expect(Math.abs(nb.x - rb.x), "same left edge").toBeLessThan(1);
  expect(rb.y, "title is below the name").toBeGreaterThan(nb.y + nb.height - 1);
  expect(nb.x + nb.width).toBeLessThanOrEqual(375);
  const preview = page.getByText("Mr. Kim", { exact: true }).filter({ hasNot: page.locator("input") }).first();
  await expect(preview, "signature preview").toBeVisible();
  // 3: the label is tappable and the target is at least 44 px
  const label = page.locator("label").filter({ hasText: "I have read this proposal" });
  await label.getByText("I have read this proposal and agree to its scope, timeline and terms.").tap();
  const cb = page.getByRole("checkbox", { name: /I have read this proposal/ });
  await expect(cb, "tapping the label text ticks the box").toBeChecked();
  const lb = (await label.boundingBox())!;
  const cbb = (await cb.boundingBox())!;
  test.info().annotations.push({ type: "note", description: `T13: tap target sizes: label ${Math.round(lb.width)}x${Math.round(lb.height)} px, checkbox ${Math.round(cbb.width)}x${Math.round(cbb.height)} px` });
  expect.soft(lb.height, "label tap target >= 44 px high").toBeGreaterThanOrEqual(44);
  expect.soft(Math.min(cbb.width, cbb.height), "the checkbox itself >= 44 px").toBeGreaterThanOrEqual(44);
  // button not obscured after blur
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const btn = page.getByRole("button", { name: "Accept & sign" });
  await btn.scrollIntoViewIfNeeded();
  const bb = (await btn.boundingBox())!;
  expect(bb.y).toBeGreaterThanOrEqual(0);
  expect(bb.y + bb.height).toBeLessThanOrEqual(667);
  expect(await btn.evaluate((el) => { const r = el.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el; }), "nothing covers the button").toBe(true);
  // 4: tap it
  const [res] = await Promise.all([page.waitForResponse(apiCall(`public/proposals/${f.token}/accept`, "POST")), btn.tap()]);
  expect(res.status()).toBe(201);
  const banner = page.getByText(/^✅ Accepted and signed by/);
  await expect(banner).toBeVisible();
  const bnb = (await banner.boundingBox())!;
  expect(bnb.x).toBeGreaterThanOrEqual(0);
  expect(bnb.x + bnb.width, "the banner fits the width").toBeLessThanOrEqual(375);
  expect(await noOverflow()).toBe(true);
  expect((await proposalOf(f.sajol!.api, f.p.id)).status).toBe("accepted");

  // 5: decline on another token
  await gotoReady(page, `/p/${token2}`, (p) => p.getByRole("heading", { name: "Accept & sign", exact: true }));
  await page.getByRole("button", { name: "Decline", exact: true }).scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: "Decline", exact: true }).tap();
  const reason = page.getByPlaceholder("Reason (optional)");
  const confirm = page.getByRole("button", { name: "Confirm decline" });
  await expect(reason).toBeVisible();
  await expect(confirm).toBeVisible();
  await reason.fill("Too expensive");
  const rbx = (await reason.boundingBox())!;
  const cbx = (await confirm.boundingBox())!;
  expect(rbx.x).toBeGreaterThanOrEqual(0);
  expect(cbx.x + cbx.width, "Confirm decline inside the viewport").toBeLessThanOrEqual(375);
  expect(rbx.x + rbx.width, "reason input inside the viewport").toBeLessThanOrEqual(375);
  const oneRow = Math.abs(rbx.y - cbx.y) < Math.max(rbx.height, cbx.height);
  const wrapsCleanly = cbx.y >= rbx.y + rbx.height - 1 && cbx.x >= 0;
  expect(oneRow || wrapsCleanly, "on one row or wrapped below").toBe(true);
  expect(await noOverflow()).toBe(true);
  const [dres] = await Promise.all([page.waitForResponse(apiCall(`public/proposals/${token2}/decline`, "POST")), confirm.tap()]);
  expect([200, 201]).toContain(dres.status());
  await expect(page.getByText(/^You declined this proposal on/)).toBeVisible();
  expect((await proposalOf(f.sajol!.api, p2.id)).status).toBe("declined");
});
