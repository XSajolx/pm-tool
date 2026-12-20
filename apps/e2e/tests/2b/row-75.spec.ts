import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { apiCall, ctxFor, json, makeProject, project, projectChannelOf, signedIn, withSql, workspace, type Notice } from "./helpers.js";

type Approval = { kind: string; status: "pending" | "approved" | "rejected"; decidedAt?: string; decidedById?: string; note?: string | null };
type Card = Notice & { data: { approval: Approval; projectId?: string } | null; readAt: string | null };
const rowsOf = async (api: APIRequestContext, tab = "all") => json<Card[]>(await api.get(`notifications?tab=${tab}`), `inbox ${tab}`);
const tabButton = (page: Page, label: string) => page.getByRole("button", { name: new RegExp(`^${label}\\b`) });
const rowOnPage = (page: Page, title: string | RegExp) => page.getByRole("listitem").filter({ hasText: title });
const MESSAGE_DECIDE_NONE = "No approval on this notification";

/** A milestone sign-off request: owner 'Sajol' leads the project, member 'Rafi' asks. Returns the approver's card. */
async function signoff(orgAId: string, name: string, ownerName = "Sajol") {
  const ws = await workspace(orgAId, name, ownerName);
  const rafi = await ws.add("member", "Rafi");
  const proj = await makeProject(ws.ownerApi, "Riverside", { leadId: ws.owner.id });
  await json(await ws.ownerApi.post(`projects/${proj.id}/members`, { data: { userIds: [rafi.acct.id] } }), "add Rafi");
  const m = await json<{ id: string }>(await ws.ownerApi.post(`projects/${proj.id}/milestones`, { data: { name: "Beta launch" } }), "milestone");
  await json(await rafi.api.post(`milestones/${m.id}/signoff`, { data: {} }), "request sign-off");
  const card = (await rowsOf(ws.ownerApi, "approvals")).find((n) => n.entityId === m.id)!;
  return { ws, rafi, proj, m, card };
}
const milestoneOf = async (api: APIRequestContext, projectId: string, id: string) => (await json<{ id: string; reachedAt: string | null; signoffStatus: string | null }[]>(await api.get(`projects/${projectId}/milestones`), "milestones")).find((x) => x.id === id)!;

test("TC-75-01 Approve a milestone sign-off from the inbox card", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sajol' is the project lead and approver, member 'Rafi' requested the sign-off for milestone 'Beta launch'. POST /notifications/:id/decide answers 201 (NestJS default, no @HttpCode) where the case says 200; the body is the case's. 'project activity shows the sign-off' is read from the milestone's own activity feed.");
  test.slow();
  const { ws, rafi, proj, m, card } = await signoff(baseline.orgA.id, "Approve Co");
  expect(card.title).toBe("Sign-off requested: Beta launch");
  const chan = await projectChannelOf(ws.ownerApi, proj.id);

  const { page, ctx } = await signedIn(browser, ws.owner);
  await page.goto("/inbox");
  // 1: the row and its pill in Approvals
  await tabButton(page, "Approvals").click();
  const row = rowOnPage(page, "Sign-off requested: Beta launch");
  await expect(row).toBeVisible();
  await expect(row.getByText("Milestone sign-off · awaiting you")).toBeVisible();
  // 2: Approve
  const [res] = await Promise.all([page.waitForResponse(apiCall(`notifications/${card.id}/decide`, "POST")), row.getByRole("button", { name: "✓ Approve" }).click()]);
  expect([200, 201]).toContain(res.status());
  expect(res.request().postDataJSON()).toEqual({ approve: true });
  const body = (await res.json()) as Card;
  expect(body.data!.approval).toMatchObject({ kind: "milestone", status: "approved", decidedById: ws.owner.id });
  expect(Number.isNaN(Date.parse(body.data!.approval.decidedAt!))).toBe(false);
  const decidedDay = await page.evaluate((iso) => new Date(iso).toLocaleDateString(), body.data!.approval.decidedAt!);
  await expect(row.getByText("✓ Approved")).toBeVisible();
  await expect(row).toContainText(`Milestone sign-off · ${decidedDay}`);
  await expect(row.getByRole("button", { name: "✓ Approve" })).toHaveCount(0);
  // 3: the milestone, its activity and the chat announcement
  const done = await milestoneOf(ws.ownerApi, proj.id, m.id);
  expect(done.reachedAt).not.toBeNull();
  expect(done.signoffStatus).toBe("approved");
  const acts = await json<{ action: string }[]>(await ws.ownerApi.get(`milestones/${m.id}/activity`), "milestone activity");
  expect(acts.map((e) => e.action)).toEqual(expect.arrayContaining(["signoff_requested", "reached"]));
  const lines = (await json<{ kind: string; body: string }[]>(await ws.ownerApi.get(`chat/channels/${chan}/messages`), "channel")).filter((x) => x.kind === "system");
  expect(lines.map((l) => l.body)).toEqual(["reached the “Beta launch” milestone 🎯"]);
  // 4: Rafi's inbox
  const mine = (await rowsOf(rafi.api)).filter((n) => n.entityId === m.id).map((n) => [n.verb, n.title, n.body]);
  expect(mine).toEqual([["milestone_approved", "Signed off: Beta launch", "Milestone reached"]]);
  const r = await signedIn(browser, rafi.acct);
  await r.page.goto("/inbox");
  await tabButton(r.page, "Approvals").click();
  await expect(rowOnPage(r.page, "Signed off: Beta launch")).toBeVisible();
  await r.ctx.close();
  await ctx.close();
});

test("TC-75-02 Reject with a note via Enter key; requester receives the note", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sajol' (approver) and member 'Rafi' who submits the current week (the /timesheets page shows the current week, so W is this week). POST /notifications/:id/decide answers 201 where the case says 200. Escape is exercised first on the same card.");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Reject Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  // Today's calendar day where the test runs (the workspace's zone is the host's, Asia/Dhaka), and the week of now:
  // weeks follow the workspace's timezone, so both are the same week at any hour, Monday mornings included.
  const now = new Date();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  await json(await rafi.api.put("time/timesheet", { data: { projectId: p.id, date: day, hours: 4 } }), "log 4 h today"); // precondition: the week has hours to send
  const week = now.toISOString();
  const sub = await json<{ id: string }>(await rafi.api.post("time/timesheet/submit", { data: { week, approverId: ws.owner.id } }), "submit week");
  const card = (await rowsOf(ws.ownerApi, "approvals")).find((n) => n.entityId === sub.id)!;
  expect(card.data!.approval).toMatchObject({ kind: "timesheet", status: "pending" });

  const { page, ctx } = await signedIn(browser, ws.owner);
  await page.goto("/inbox");
  await tabButton(page, "Approvals").click();
  const row = rowOnPage(page, /Timesheet:/);
  await expect(row.getByText("Timesheet · awaiting you")).toBeVisible();
  // Escape closes the note input without a request
  const decideCalls: string[] = [];
  page.on("request", (rq) => rq.url().includes("/decide") && decideCalls.push(rq.url()));
  await row.getByRole("button", { name: "✕ Reject" }).click();
  const note = row.getByPlaceholder("Why? (optional)");
  await note.fill("never mind");
  await note.press("Escape");
  await expect(note).toHaveCount(0);
  await expect(row.getByRole("button", { name: "✓ Approve" })).toBeVisible();
  expect(decideCalls).toEqual([]);
  expect((await rowsOf(ws.ownerApi, "approvals")).find((n) => n.id === card.id)!.data!.approval.status).toBe("pending");

  // 1, 2: Reject, type the note, press Enter
  await row.getByRole("button", { name: "✕ Reject" }).click();
  await row.getByPlaceholder("Why? (optional)").fill("Friday hours missing");
  const [res] = await Promise.all([page.waitForResponse(apiCall(`notifications/${card.id}/decide`, "POST")), row.getByPlaceholder("Why? (optional)").press("Enter")]);
  expect([200, 201]).toContain(res.status());
  expect(res.request().postDataJSON()).toEqual({ approve: false, note: "Friday hours missing" });
  const decidedDay = await page.evaluate((iso) => new Date(iso).toLocaleDateString(), ((await res.json()) as Card).data!.approval.decidedAt!);
  await expect(row.getByText("✕ Rejected")).toBeVisible();
  await expect(row).toContainText(`Timesheet · ${decidedDay} · “Friday hours missing”`);

  // 3: Rafi's inbox and timesheet
  const mine = (await rowsOf(rafi.api)).filter((n) => n.entityId === sub.id);
  expect(mine.map((n) => [n.verb, n.body])).toEqual([["timesheet_rejected", "Friday hours missing"]]);
  const r = await signedIn(browser, rafi.acct);
  await r.page.goto("/inbox");
  const mineRow = rowOnPage(r.page, /Timesheet rejected:/);
  await expect(mineRow).toContainText("Sajol sent back your timesheet");
  await expect(mineRow).toContainText("Friday hours missing");
  await r.page.goto("/timesheets");
  await expect(r.page.getByText("Sent back: Friday hours missing")).toBeVisible();
  const sheet = await json<{ submission: { status: string; note: string | null } }>(await rafi.api.get(`time/timesheet?week=${encodeURIComponent(week)}`), "timesheet");
  expect(sheet.submission).toMatchObject({ status: "rejected", note: "Friday hours missing" });
  await expect(r.page.getByRole("button", { name: "Resubmit week" })).toBeEnabled(); // editable and re-submittable again
  expect(sheet.submission.status).not.toBe("approved"); // approved weeks are the locked ones
  await r.ctx.close();
  await ctx.close();
});

test("TC-75-04 Only the named approver (or owner/admin) can decide; others get 403", async ({ baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sakif' (not the named approver), admin 'Sajol' (named approver), member 'Rafi', member 'Tania' (submits the week), guest 'Nadia' and a second guest 'Kim' for the 'client-role member' (Orbit has no client membership role). The copy cards for Rafi and Sakif ('via automation') are made with a DB insert that clones Sajol's card (arrangement). Step 3 runs after step 2 because Sakif's approval resolves every card of the timesheet.");
  const ws = await workspace(baseline.orgA.id, "Decide Scope Co", "Sakif");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const tania = await ws.add("member", "Tania");
  const nadia = await ws.add("guest", "Nadia");
  const kim = await ws.add("guest", "Kim");
  const sub = await json<{ id: string }>(await tania.api.post("time/timesheet/submit", { data: { week: new Date().toISOString(), approverId: sajol.acct.id } }), "submit");
  const sajolCard = (await rowsOf(sajol.api, "approvals")).find((n) => n.entityId === sub.id)!;
  const clone = async (receiverId: string) => {
    const [row] = await withSql((sql) => sql<{ id: string }[]>`insert into notifications (organization_id, receiver_id, triggered_by_id, entity_type, entity_id, verb, category, title, body, data) select organization_id, ${receiverId}, triggered_by_id, entity_type, entity_id, verb, category, title, body, data from notifications where id = ${sajolCard.id} returning id`); // ARRANGEMENT: "a copy card (e.g. via automation)"
    return row!.id;
  };
  const rafiCard = await clone(rafi.acct.id);
  const sakifCard = await clone(ws.owner.id);
  const pendingOf = async (api: APIRequestContext, id: string) => (await rowsOf(api, "approvals")).find((n) => n.id === id)!.data!.approval.status;
  const decide = (api: APIRequestContext, id: string) => api.post(`notifications/${id}/decide`, { data: { approve: true } });

  // 1: Rafi uses Sajol's card id
  const r1 = await decide(rafi.api, sajolCard.id);
  expect(r1.status()).toBe(404);
  expect(((await r1.json()) as { message: string }).message).toBe(MESSAGE_DECIDE_NONE);
  // 2: Rafi's own pending card for S
  const r2 = await decide(rafi.api, rafiCard);
  expect(r2.status()).toBe(403);
  expect(((await r2.json()) as { message: string }).message).toBe("Only the approver can decide this timesheet");
  expect(await pendingOf(rafi.api, rafiCard)).toBe("pending");
  // 4: guests (and a second guest as the client-role member) have no such own row
  for (const [who, api] of [["Nadia", nadia.api], ["Kim", kim.api]] as const) {
    const r = await decide(api, sajolCard.id);
    expect(r.status(), `${who}`).toBe(404);
    expect(((await r.json()) as { message: string }).message).toBe(MESSAGE_DECIDE_NONE);
  }
  expect(await pendingOf(sajol.api, sajolCard.id)).toBe("pending");
  const sheet = async () => (await json<{ submission: { status: string } }>(await tania.api.get(`time/timesheet?week=${encodeURIComponent(new Date().toISOString())}`), "timesheet")).submission.status;
  expect(await sheet()).toBe("submitted");
  // 3: the owner, not the named approver, with his own card: the admin bypass
  const r3 = await decide(ws.ownerApi, sakifCard);
  expect([200, 201]).toContain(r3.status());
  expect(((await r3.json()) as Card).data!.approval).toMatchObject({ status: "approved", decidedById: ws.owner.id });
  expect(await sheet()).toBe("approved");
});

test("TC-75-05 Approval ids from another organization are unreachable", async ({ baseline, caseDrift }) => {
  caseDrift("two throwaway workspaces stand in for Org A and Org B; Sakif is one account that is owner of both (a second owner membership row is added to the second). The card is a milestone sign-off request addressed to him in the first.");
  test.slow();
  const { ws: a, proj, m, card } = await signoff(baseline.orgA.id, "Cross Org A Co", "Sakif");
  const b = await workspace(baseline.orgA.id, "Cross Org B Co", "Boris");
  await withSql((sql) => sql`insert into memberships (organization_id, user_id, role) values (${b.orgId}, ${a.owner.id}, 'owner')`); // ARRANGEMENT: Sakif owns both
  const sakifB = await ctxFor(a.owner, b.orgId);

  // 1, 2: with Org B active
  const r1 = await sakifB.post(`notifications/${card.id}/decide`, { data: { approve: true } });
  expect(r1.status()).toBe(404);
  expect(((await r1.json()) as { message: string }).message).toBe(MESSAGE_DECIDE_NONE);
  expect((await rowsOf(sakifB, "approvals")).map((n) => n.id)).not.toContain(card.id);
  // no cross-org side effect
  expect((await milestoneOf(a.ownerApi, proj.id, m.id)).reachedAt).toBeNull();
  expect((await rowsOf(a.ownerApi, "approvals")).find((n) => n.id === card.id)!.data!.approval.status).toBe("pending");
  // 3: with Org A active it works
  const r3 = await a.ownerApi.post(`notifications/${card.id}/decide`, { data: { approve: true } });
  expect([200, 201]).toContain(r3.status());
  expect(((await r3.json()) as Card).data!.approval.status).toBe("approved");
  expect((await milestoneOf(a.ownerApi, proj.id, m.id)).reachedAt).not.toBeNull();
});
