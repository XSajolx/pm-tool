import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import {
  anonymous,
  auditOf,
  contentPatch,
  docOf,
  docPatchOf,
  editorOf,
  expectNotFound,
  fresh,
  ctxFor,
  getDoc,
  gotoPublic,
  inboxOf,
  json,
  makeDoc,
  mkProject,
  noticesFor,
  openDoc,
  openOptions,
  para,
  path,
  pdfLines,
  pdfText,
  projectChannelMessages,
  publicGet,
  watchPushes,
  withSql,
  tokenFor,
  type Doc,
} from "./helpers.js";

const MESSAGE_ONLY_APPROVER = "Only the named approver can sign this off";

/** A throwaway project "Riverside" (Sajol admin, Rafi and Karim members) with a doc Rafi authored under it, optionally already in review or approved. */
async function reviewDoc(
  baseline: { people: Record<"rafi" | "karim", { id: string }> },
  sajol: APIRequestContext,
  rafi: APIRequestContext,
  tag: string,
  stage: "draft" | "in_review" | "approved",
  approverId: string,
  titleBase = "Statement of work",
) {
  const project = await mkProject(sajol, "Riverside", [{ id: baseline.people.rafi.id }, { id: baseline.people.karim.id }]);
  const title = `${titleBase} ${tag}`;
  const doc = await makeDoc(rafi, title, docOf(para("Payment terms: Net 30"), para("Wibble")), { projectId: project.id, body: "Payment terms: Net 30\nWibble" });
  if (stage !== "draft") {
    await json(await rafi.post(`documents/${doc.id}/review`, { data: { approverId, note: "Check payment terms" } }), "request sign-off");
  }
  if (stage === "approved") await json(await sajol.post(`documents/${doc.id}/review/decision`, { data: { approve: true } }), "approve");
  return { project, title, doc };
}
/** The doc's card in the Docs grid (the only link that also carries the excerpt). */
const gridCard = (page: Page, title: string) => page.getByRole("link", { name: new RegExp(title) }).filter({ hasText: "Payment terms: Net 30" });
const inboxRow = (page: Page, title: string) => page.locator("li").filter({ hasText: title });

test("TC-63-01 Request sign-off creates an inbox approval item and flips the badge", async ({ as, api, baseline, caseDrift }) => {
  caseDrift("the doc lives in a throwaway project named Riverside and its title carries a unique tag; POST /review answers 201 (NestJS default); the inbox card's second action is labelled '✕ Reject' (not 'Send back')");
  test.slow();
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const tag = Date.now().toString(36);
  const { project, title, doc } = await reviewDoc(baseline, sajol, rafi, tag, "draft", baseline.people.sajol.id);
  expect((await getDoc(rafi, doc.id)).reviewStatus).toBe("draft");
  expect(noticesFor(await inboxOf(sajol), doc.id)).toHaveLength(0); // before: nothing for Sajol

  // 1-3: Rafi: Options > Review & sign-off, choose Sajol, type the note, Request sign-off
  const page = await as("rafi");
  await openDoc(page, doc.id, title);
  const panel = await openOptions(page);
  await panel.getByRole("combobox").filter({ hasText: "Choose an approver…" }).selectOption({ label: "Sajol" });
  await panel.getByPlaceholder("What should they look at? (optional)").fill("Check payment terms");
  const sent = page.waitForResponse(path(`documents/${doc.id}/review`, "POST"));
  await panel.getByRole("button", { name: "Request sign-off", exact: true }).click();
  const res = await sent;
  expect([200, 201]).toContain(res.status());
  expect(res.request().postDataJSON()).toEqual({ approverId: baseline.people.sajol.id, note: "Check payment terms" });
  await expect(panel.getByText("In review", { exact: true })).toBeVisible();
  await expect(panel.getByText(/^waiting on Sajol · asked (just now|\d+s ago|\d+m ago)$/)).toBeVisible();
  await expect(panel.getByText("“Check payment terms”")).toBeVisible();

  // 4: Sajol's inbox: API row and the UI row with its actions
  const row = noticesFor(await inboxOf(sajol), doc.id, "doc_review_requested");
  expect(row).toHaveLength(1);
  expect(row[0]).toMatchObject({ title: `Review requested: ${title}`, body: "Check payment terms", triggeredBy: { name: "Rafi" } });
  expect((row[0] as unknown as { data: { approval: { status: string } } }).data.approval.status).toBe("pending");
  const sajolPage = await as("sajol");
  await sajolPage.goto("/inbox");
  const card = inboxRow(sajolPage, `Review requested: ${title}`);
  await expect(card).toBeVisible();
  await expect(card).toContainText("Check payment terms");
  await expect(card.getByRole("button", { name: "✓ Approve" })).toBeVisible();
  await expect(card.getByRole("button", { name: "✕ Reject" })).toBeVisible();

  // 5: the activity feed of the doc
  const requested = await auditOf(sajol, doc.id, "review_requested");
  expect(requested).toHaveLength(1);
  expect(JSON.stringify(requested[0])).toContain("Rafi");

  // Docs grid card shows the pill
  await page.goto("/docs");
  await expect(gridCard(page, title).getByText("In review", { exact: true })).toBeVisible();
  expect(project.id).toBeTruthy();
});

test("TC-63-02 Approver approves from the doc page", async ({ as, api, baseline, caseDrift }) => {
  caseDrift("throwaway project named Riverside, tagged doc title; the case's '#riverside' channel is the throwaway project's own channel (opened by id); POST /review/decision answers 201");
  test.slow();
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const tag = Date.now().toString(36);
  const { project, title, doc } = await reviewDoc(baseline, sajol, rafi, tag, "in_review", baseline.people.sajol.id);
  await json(await sajol.post(`documents/${doc.id}/share`), "enable share"); // "(if enabled)"

  // 1-2: Sajol approves without a note
  const page = await as("sajol");
  await openDoc(page, doc.id, title);
  const panel = await openOptions(page);
  await expect(panel.getByText("In review", { exact: true })).toBeVisible();
  const decided = page.waitForResponse(path(`documents/${doc.id}/review/decision`, "POST"));
  await panel.getByRole("button", { name: "✓ Approve" }).click();
  const res = await decided;
  expect([200, 201]).toContain(res.status());
  expect(res.request().postDataJSON()).toEqual({ approve: true });
  await expect(panel.getByText("Approved", { exact: true })).toBeVisible();
  await expect(panel.getByText(/^by Sajol · (just now|\d+s ago|\d+m ago)$/)).toBeVisible();

  // 3: Rafi's inbox
  const mine = noticesFor(await inboxOf(rafi), doc.id, "doc_approved");
  expect(mine).toHaveLength(1);
  expect(mine[0]).toMatchObject({ title: `Approved: ${title}`, body: "Signed off" });
  const rafiPage = await as("rafi");
  await rafiPage.goto("/inbox");
  const rafiRow = inboxRow(rafiPage, `Approved: ${title}`);
  await expect(rafiRow).toBeVisible();
  await expect(rafiRow).toContainText("Signed off");

  // 4: the project channel line, linking to the doc
  const lines = await projectChannelMessages(sajol, project.id);
  const mention = lines.filter((m) => m.body === `approved the doc “${title}”`);
  expect(mention).toHaveLength(1);
  const detail = await json<{ stats: { channelId: string } }>(await sajol.get(`projects/${project.id}`), "project");
  await page.goto(`/chat/${detail.stats.channelId}`);
  const line = page.getByText(`approved the doc “${title}”`);
  await expect(line).toBeVisible();
  await expect(page.getByRole("link", { name: new RegExp(`approved the doc “${title}”`) }).or(line.locator("xpath=ancestor-or-self::a"))).toHaveAttribute("href", new RegExp(`/docs/${doc.id}$`));

  // activity: approved; the inbox approval card is marked approved
  expect(await auditOf(sajol, doc.id, "approved")).toHaveLength(1);
  const approver = noticesFor(await inboxOf(sajol), doc.id, "doc_review_requested");
  expect(approver).toHaveLength(1);
  expect((approver[0] as unknown as { data: { approval: { status: string } } }).data.approval.status).toBe("approved");
  await page.goto("/inbox");
  await expect(inboxRow(page, `Review requested: ${title}`).getByText("✓ Approved")).toBeVisible();

  // 5: PDF subtitle and the share page
  const popup = page.waitForEvent("popup");
  const pdfRes = page.waitForResponse(path(`documents/${doc.id}/pdf`, "GET"));
  await openDoc(page, doc.id, title);
  await page.getByRole("button", { name: "PDF", exact: true }).click();
  expect((await pdfRes).status()).toBe(200);
  await (await popup).close();
  const pdf = await sajol.get(`documents/${doc.id}/pdf`);
  expect(pdf.status()).toBe(200);
  expect(pdfLines(await pdf.body()).some((l) => /·\s+Approved\s+·/.test(l)), "the PDF subtitle names Approved").toBe(true);
  const shared = (await getDoc(sajol, doc.id)).shareToken!;
  const anon = await anonymous(page.context().browser()!);
  await gotoPublic(anon.page, `/d/${shared}`, (p) => p.getByRole("heading", { name: title }));
  await expect(anon.page.getByText(/ · Approved$/)).toBeVisible();
  await anon.ctx.close();
});

test("TC-63-03 Approver sends the doc back with a note", async ({ as, api, baseline, caseDrift }) => {
  caseDrift("throwaway project named Riverside, tagged doc title; POST /review/decision answers 201");
  test.slow();
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const tag = Date.now().toString(36);
  const { project, title, doc } = await reviewDoc(baseline, sajol, rafi, tag, "in_review", baseline.people.sajol.id);
  // positive control for "no channel line": approving another doc of the project does announce itself
  const other = await reviewDoc(baseline, sajol, rafi, `${tag}c`, "approved", baseline.people.sajol.id, "Control doc");
  expect((await projectChannelMessages(sajol, other.project.id)).map((m) => m.body)).toContain(`approved the doc “${other.title}”`);

  // 1-2: Sajol types the note and clicks Send back
  const page = await as("sajol");
  await openDoc(page, doc.id, title);
  const panel = await openOptions(page);
  await panel.getByPlaceholder("Note (optional)…").fill("Section 3 pricing is wrong");
  const decided = page.waitForResponse(path(`documents/${doc.id}/review/decision`, "POST"));
  await panel.getByRole("button", { name: "Send back", exact: true }).click();
  const res = await decided;
  expect([200, 201]).toContain(res.status());
  expect(res.request().postDataJSON()).toEqual({ approve: false, note: "Section 3 pricing is wrong" });
  await expect(panel.getByText("Draft", { exact: true })).toBeVisible();
  await expect(panel.getByText("“Section 3 pricing is wrong”")).toBeVisible();

  // 3: Rafi's doc and inbox
  const rafiPage = await as("rafi");
  await openDoc(rafiPage, doc.id, title);
  const rafiPanel = await openOptions(rafiPage);
  await expect(rafiPanel.getByText("Draft", { exact: true })).toBeVisible();
  await expect(rafiPanel.getByText("“Section 3 pricing is wrong”")).toBeVisible();
  await expect(rafiPanel.getByRole("button", { name: "Request sign-off", exact: true })).toBeVisible();
  const mine = noticesFor(await inboxOf(rafi), doc.id, "doc_rejected");
  expect(mine).toHaveLength(1);
  expect(mine[0]).toMatchObject({ title: `Sent back: ${title}`, body: "Section 3 pricing is wrong" });
  await rafiPage.goto("/inbox");
  const row = inboxRow(rafiPage, `Sent back: ${title}`);
  await expect(row).toBeVisible();
  await expect(row).toContainText("Section 3 pricing is wrong");
  expect(await auditOf(sajol, doc.id, "rejected")).toHaveLength(1);
  expect((await projectChannelMessages(sajol, project.id)).filter((m) => m.body.includes(title)).map((m) => m.body), "no line for the send-back (only the doc's own 'shared the doc' line from its creation)").toEqual([`shared the doc “${title}”`]);
  expect((await getDoc(sajol, doc.id)).reviewStatus).toBe("draft");
});

test("TC-63-05 A member who is not the approver cannot decide", async ({ as, api, baseline, caseDrift }) => {
  caseDrift("throwaway project named Riverside that Karim is a member of, tagged doc title; the control approval (the named approver) is made last and answers 201");
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const karim = await api("karim");
  const tag = Date.now().toString(36);
  const { title, doc } = await reviewDoc(baseline, sajol, rafi, tag, "in_review", baseline.people.sajol.id);
  expect((await getDoc(karim, doc.id)).reviewStatus, "Karim can see the doc").toBe("in_review");

  // 1: Karim's panel shows the request form, not the decision buttons
  const page = await as("karim");
  await openDoc(page, doc.id, title);
  const panel = await openOptions(page);
  await expect(panel.getByRole("button", { name: "Re-request sign-off", exact: true })).toBeVisible();
  await expect(panel.getByRole("combobox").filter({ hasText: "Choose an approver…" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "✓ Approve" })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Send back", exact: true })).toHaveCount(0);

  // 2: the API refuses him; the status stays in review
  const refused = await karim.post(`documents/${doc.id}/review/decision`, { data: { approve: true } });
  expect(refused.status()).toBe(403);
  expect(await refused.json()).toMatchObject({ message: MESSAGE_ONLY_APPROVER });
  const after = await getDoc(sajol, doc.id);
  expect(after.reviewStatus).toBe("in_review");
  expect(after.approverId).toBe(baseline.people.sajol.id);

  // control: the named approver's decision goes through
  const ok = await sajol.post(`documents/${doc.id}/review/decision`, { data: { approve: true } });
  expect([200, 201]).toContain(ok.status());
  expect((await getDoc(sajol, doc.id)).reviewStatus).toBe("approved");
});

test("TC-63-08 Editing an approved doc drops it back to Draft", async ({ as, api, baseline, caseDrift }) => {
  caseDrift("throwaway project named Riverside, tagged doc titles; 'change one word' is a double-click on the one-word paragraph 'Wibble' and typing 'Wobble'");
  test.slow();
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const tag = Date.now().toString(36);
  const { title, doc } = await reviewDoc(baseline, sajol, rafi, tag, "approved", baseline.people.sajol.id);
  const second = await reviewDoc(baseline, sajol, rafi, `${tag}b`, "approved", baseline.people.sajol.id, "Other approved doc");
  const versionsBefore = await json<unknown[]>(await rafi.get(`documents/${doc.id}/versions`), "versions before");
  expect((await getDoc(rafi, doc.id)).reviewStatus).toBe("approved");
  expect(pdfLines(await (await rafi.get(`documents/${doc.id}/pdf`)).body()).some((l) => /·\s+Approved\s+·/.test(l)), "control: the approved PDF says Approved").toBe(true);

  // control: before the edit, the grid card carries the pill
  const page = await as("rafi");
  await page.goto("/docs");
  await expect(gridCard(page, title).getByText("Approved", { exact: true })).toBeVisible();

  // 1: Rafi changes one word and waits for the save
  const ed = await openDoc(page, doc.id, title);
  await ed.getByText("Wibble", { exact: true }).dblclick();
  const saved = page.waitForResponse(contentPatch(doc.id));
  await page.keyboard.type("Wobble");
  expect((await saved).status()).toBe(200);
  await expect(page.getByText(/^Edited .+ by Rafi$/)).toBeVisible(); // "Saving…" is over

  // 2: panel and grid card
  const panel = await openOptions(page);
  await expect(panel.getByText("Draft", { exact: true })).toBeVisible();
  await expect(panel.getByText("“Edited after approval — needs sign-off again.”")).toBeVisible();
  const saved2 = await getDoc(rafi, doc.id);
  expect(saved2.reviewStatus).toBe("draft");
  expect(saved2.body).toContain("Wobble");
  await page.goto("/docs");
  const card = gridCard(page, title);
  await expect(card).toBeVisible();
  await expect(card.getByText("Approved", { exact: true })).toHaveCount(0);

  // 3: the PDF no longer says Approved
  const pdf = await rafi.get(`documents/${doc.id}/pdf`);
  expect(pdf.status()).toBe(200);
  const lines = pdfLines(await pdf.body());
  expect(lines.some((l) => l.includes(`Updated `)), "the subtitle is there").toBe(true);
  expect(lines.join("\n")).not.toContain("Approved");

  // a version snapshot exists in History
  const versions = await json<{ reason: string; body?: string }[]>(await rafi.get(`documents/${doc.id}/versions`), "versions after");
  expect(versions.length).toBeGreaterThan(versionsBefore.length);
  const newest = versions[0]!;
  const snapshot = await json<{ body: string }>(await rafi.get(`documents/${doc.id}/versions/${(versions[0] as unknown as { id: string }).id}`), "snapshot");
  expect(newest.reason).toBe("auto");
  expect(snapshot.body, "the snapshot holds the text from before the edit").toContain("Wibble");

  // 4: another approved doc: only the font and the icon change
  await openDoc(page, second.doc.id, second.title);
  const panel2 = await openOptions(page);
  const font = page.waitForResponse(docPatchOf(second.doc.id));
  await panel2.getByRole("button", { name: "Serif", exact: true }).click();
  expect((await font).status()).toBe(200);
  const icon = page.waitForResponse(docPatchOf(second.doc.id));
  await panel2.getByRole("button", { name: "🎯", exact: true }).click();
  expect((await icon).status()).toBe(200);
  const still = await getDoc(rafi, second.doc.id);
  expect(still).toMatchObject({ reviewStatus: "approved", icon: "🎯" });
  expect(still.settings).toEqual({ font: "serif" });
  await expect(panel2.getByText("Approved", { exact: true })).toBeVisible();
});

test("TC-63-12 Approver from another organisation is rejected", async ({ api, baseline, caseDrift, finding }) => {
  caseDrift("U_B is a throwaway Org B member; the doc is a tagged Org A doc authored by Rafi");
  finding("POST /documents/:id/review accepts an approver who is not a member of the workspace: it answers 201, stores the Org B user as the doc's approver_id and writes a 'Review requested: <doc title>' notification (organization_id = Org A) for him, pushed live to his socket. This is the P0 leak of the doc title the case anticipates. documents.service.ts requestReview() (about line 392) never checks approverId against the org's memberships before notifyDirect.");
  test.slow();
  const rafi = await api("rafi");
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  const { title, doc } = await reviewDoc(baseline, sajol, rafi, tag, "draft", baseline.people.sajol.id);
  const uB = await fresh(baseline.orgB.id, "member");
  const uBApi = await ctxFor(uB, baseline.orgB.id);
  const push = await watchPushes(await tokenFor(uB));

  // control: a workspace member as approver is accepted
  const ok = await rafi.post(`documents/${doc.id}/review`, { data: { approverId: baseline.people.sajol.id } });
  expect([200, 201]).toContain(ok.status());
  expect((await getDoc(rafi, doc.id)).approverId).toBe(baseline.people.sajol.id);
  await json(await sajol.post(`documents/${doc.id}/review/decision`, { data: { approve: false, note: "reset for the probe" } }), "back to draft");

  // 1: the Org B user as approver
  const res = await rafi.post(`documents/${doc.id}/review`, { data: { approverId: uB.id, note: "Please check" } });
  const status = res.status();
  const after = await getDoc(rafi, doc.id);
  // 2: notifications for U_B and the doc's approver
  await push.flush();
  const pushed = push.pushes.filter((n) => n.title.includes(title));
  // READ: the case names notifications addressed to U_B; his inbox API is organisation-scoped (U_B is not a member of Org A), so a row written for him in Org A can only be seen in the table
  const rows = await withSql((sql) => sql<{ title: string; organization_id: string }[]>`select title, organization_id from notifications where receiver_id = ${uB.id}`);
  const inOrgB = (await inboxOf(uBApi)).filter((n) => n.title.includes(title));
  push.close();
  test.info().annotations.push({ type: "t13-note", description: `observed: POST /review {approverId: <Org B user>} answered ${status}; doc.approverId = ${after.approverId}; notifications rows for U_B: ${rows.length} (organization_id ${rows.map((r) => r.organization_id).join(",")}); live pushes to U_B's socket: ${pushed.length}; U_B's own inbox in Org B: ${inOrgB.length}` });
  expect.soft([400, 403, 404], "an approver outside the workspace is refused").toContain(status);
  expect.soft(after.approverId, "the doc's approver is not the outside user").not.toBe(uB.id);
  expect.soft(rows, "no notification row for the outside user").toEqual([]);
  expect.soft(pushed, "no live push to the outside user").toEqual([]);
});

test("TC-63-13 Review actions on another org's doc return 404", async ({ api, baseline }) => {
  const sajol = await api("sajol");
  const bAdmin = await ctxFor(await fresh(baseline.orgB.id, "admin"), baseline.orgB.id);
  const bMember = await fresh(baseline.orgB.id, "member");
  const tag = Date.now().toString(36);
  const b1 = await makeDoc(bAdmin, `B1 ${tag}`, docOf(para("Org B text")));
  await json(await bAdmin.post(`documents/${b1.id}/review`, { data: { approverId: bMember.id } }), "B1 in review");
  const before = await getDoc(bAdmin, b1.id);
  expect(before.reviewStatus).toBe("in_review");

  // control: Org A's own doc takes the same calls
  const own = await makeDoc(sajol, `A1 ${tag}`, docOf(para("Org A text")));
  expect([200, 201]).toContain((await sajol.post(`documents/${own.id}/review`, { data: { approverId: baseline.people.rafi.id } })).status());

  await expectNotFound(await sajol.post(`documents/${b1.id}/review/decision`, { data: { approve: true } }));
  await expectNotFound(await sajol.post(`documents/${b1.id}/review`, { data: { approverId: baseline.people.sajol.id } }));
  const after = await getDoc(bAdmin, b1.id);
  expect(after.reviewStatus).toBe("in_review");
  expect(after.approverId).toBe(bMember.id);
  expect(after.updatedAt).toBe(before.updatedAt);
});
