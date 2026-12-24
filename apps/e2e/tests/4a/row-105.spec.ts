import type { Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ROLE, json, msg, progressEventsOf, project, signedIn, stageActivityOf, stageById, stagesOf, workspace } from "./helpers.js";
import { openChannel } from "../2b/helpers.js";

/** A throwaway workspace: owner 'Sakif', 'Sajol' (member, lead of the project) and 'Rafi' (member, contributor) on project Riverside, which starts with the default stages Discovery, Design, Build, QA, Launch at 0%. */
async function riverside(orgAId: string, name: string) {
  const ws = await workspace(orgAId, name, "Sakif");
  const sajol = await ws.add("member", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: sajol.acct, role: "lead" }, { acct: rafi.acct }], { leadId: sajol.acct.id });
  return { ws, sajol, rafi, p };
}
const stageOf = async (api: Parameters<typeof stagesOf>[0], projectId: string, name: string) => {
  const s = (await stagesOf(api, projectId)).find((x) => x.name === name);
  expect(s, `default stage ${name}`).toBeTruthy();
  return s!;
};
/** The card of one stage (the innermost block that holds both its name button and its progress row). */
const card = (page: Page, name: string) => page.locator("div").filter({ has: page.getByRole("button", { name, exact: true }) }).filter({ has: page.getByTestId("stage-progress") }).last();
const editBtn = (c: ReturnType<typeof card>) => c.getByRole("button", { name: /^\d+% ✎$/ });
const stamp = (d: Date) => d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" });

test("TC-105-01 Lead sets progress with a note; stamp, history, activity and chat update", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: 'Sajol' is a workspace member made lead of project 'Riverside' (default stages, Design at 0% and never set); the owner is 'Sakif'. The percent is typed into the number box (the case allows 'slide or type'). The stamp 'Mon DD, h:mm AM/PM' is checked against the minute before and after the Save, in UTC / en-US. The chat is opened through the Chat page's channel list ('riverside'), and the chat line is the system line 'Sajol set “Design” to 40% — Wireframes approved' linking to /projects/<id>. The activity row reads 'set progressPct: 0 → 40' (the feed prints the raw field name).");
  const { ws, sajol, p } = await riverside(baseline.orgA.id, "Stage Progress Co");
  const design = await stageOf(ws.ownerApi, p.id, "Design");
  expect(design).toMatchObject({ progressPct: 0, progressSetAt: null, progressSetBy: null });

  const { page, ctx } = await signedIn(browser, sajol.acct);
  await page.goto(`/projects/${p.id}`);
  const c = card(page, "Design");
  await expect(c.getByText("Not set yet")).toBeVisible();
  await editBtn(c).click();
  await c.getByRole("spinbutton").fill("40");
  await expect(c.getByRole("slider", { name: "Percent complete" })).toHaveValue("40");
  await c.getByPlaceholder("Note (optional)").fill("Wireframes approved");
  const t0 = new Date();
  const [res] = await Promise.all([page.waitForResponse((r) => new URL(r.url()).pathname === `/api/stages/${design.id}/progress` && r.request().method() === "PATCH"), c.getByRole("button", { name: "Save", exact: true }).click()]);
  const t1 = new Date();
  expect(res.status()).toBe(200);
  expect(res.request().postDataJSON()).toEqual({ pct: 40, note: "Wireframes approved" });
  // bar 40%, caption with the stamp and the note
  await expect(editBtn(c)).toHaveText("40% ✎");
  await expect(c.locator("[style*='width: 40%']")).toHaveCount(1);
  const caption = c.getByText(/^Set by Sajol · /);
  await expect(caption).toBeVisible();
  const text = (await caption.innerText()).replace(/\s+/g, " ");
  expect([`Set by Sajol · ${stamp(t0)}`, `Set by Sajol · ${stamp(t1)}`].some((x) => text.includes(x)), `caption ${text}`).toBe(true);
  expect(text).toMatch(/Set by Sajol · [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M/);
  await expect(c.getByText("“Wireframes approved”")).toBeVisible();
  // History
  await c.getByRole("button", { name: "History", exact: true }).click();
  const hist = c.getByRole("listitem");
  await expect(hist).toHaveCount(1);
  await expect(hist).toContainText("0% → 40% by Sajol"); // the list shows 'No changes yet.' until the history has loaded
  const hText = (await hist.innerText()).replace(/\s+/g, " ");
  expect([`0% → 40% by Sajol · ${stamp(t0)}`, `0% → 40% by Sajol · ${stamp(t1)}`].some((x) => hText.includes(x)), `history ${hText}`).toBe(true);
  expect(hText).toContain("“Wireframes approved”");
  // the stored state
  const after = await stageById(ws.ownerApi, p.id, design.id);
  expect(after).toMatchObject({ progressPct: 40, progressNote: "Wireframes approved", progressSetBy: { id: sajol.acct.id, name: "Sajol" } });
  const events = await progressEventsOf(ws.ownerApi, design.id);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ fromPct: 0, toPct: 40, note: "Wireframes approved", actor: { id: sajol.acct.id } });

  // Activity → Stages
  const feed = page.getByTestId("project-activity");
  await feed.getByRole("button", { name: /^Stages\d*$/ }).click();
  const entry = feed.getByRole("listitem").filter({ hasText: "progressPct" });
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText("Sajol");
  await expect(entry).toContainText("progressPct: 0 → 40");
  await expect(entry).toContainText("Design");
  const rows = (await stageActivityOf(ws.ownerApi, design.id)) as { action: string; changes: { field: string; from: unknown; to: unknown }[] }[];
  const set = rows.filter((r) => r.action === "progress_set");
  expect(set).toHaveLength(1);
  expect(set[0]!.changes).toEqual([{ field: "progressPct", from: 0, to: 40 }, { field: "note", from: null, to: "Wireframes approved" }]);

  // the project chat
  await page.goto("/chat");
  await openChannel(page, "riverside", "# riverside");
  const link = page.getByRole("link", { name: "Sajol set “Design” to 40% — Wireframes approved", exact: true });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", `/projects/${p.id}`);
  await ctx.close();
});

test("TC-105-02 Lowering without a note is blocked in UI and API", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: Design is put at 60% by the owner first; 'Sajol' (member, lead) works the form. The 'amber border/background' is checked as the border-amber-300 and bg-amber-50 classes of the note box (no role or text exposes a colour). The refused API call is made by Sajol; the counters 'no event or activity row' are the stage's progress history and stage activity lists, compared before and after. Control: with a note the same lowering works.");
  const { ws, sajol, p } = await riverside(baseline.orgA.id, "Stage Lower Co");
  const stage = await stageOf(ws.ownerApi, p.id, "Design");
  await json(await ws.ownerApi.patch(`stages/${stage.id}/progress`, { data: { pct: 60 } }), "Design to 60%");
  const eventsBefore = await progressEventsOf(ws.ownerApi, stage.id);
  const activityBefore = (await stageActivityOf(ws.ownerApi, stage.id)) as unknown[];
  expect(eventsBefore).toHaveLength(1);

  const { page, ctx } = await signedIn(browser, sajol.acct);
  await page.goto(`/projects/${p.id}`);
  const c = card(page, "Design");
  await editBtn(c).click();
  await expect(editBtn(c)).toHaveCount(0); // the form replaces the button
  await c.getByRole("spinbutton").fill("40");
  const note = c.getByPlaceholder("Why is it going down? (required)");
  await expect(note).toBeVisible();
  await expect(note).toHaveValue("");
  await expect(note).toHaveClass(/border-amber-300/);
  await expect(note).toHaveClass(/bg-amber-50/);
  const save = c.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();
  // control: a note enables Save (it is not pressed); emptying it disables it again
  await note.fill("Scope grew");
  await expect(save).toBeEnabled();
  await note.fill("");
  await expect(save).toBeDisabled();

  // 3: the API directly
  const direct = await sajol.api.patch(`stages/${stage.id}/progress`, { data: { pct: 40 } });
  expect(direct.status()).toBe(400);
  expect(await msg(direct)).toBe("Add a short note when progress goes down");
  const unchanged = await stageById(ws.ownerApi, p.id, stage.id);
  expect(unchanged.progressPct).toBe(60);
  expect(await progressEventsOf(ws.ownerApi, stage.id)).toEqual(eventsBefore);
  expect((await stageActivityOf(ws.ownerApi, stage.id)) as unknown[]).toEqual(activityBefore);
  // positive control: with a note the same call lands
  const ok = await sajol.api.patch(`stages/${stage.id}/progress`, { data: { pct: 40, note: "Scope grew" } });
  expect(ok.status()).toBe(200);
  expect((await stageById(ws.ownerApi, p.id, stage.id)).progressPct).toBe(40);
  expect(await progressEventsOf(ws.ownerApi, stage.id)).toHaveLength(2);
  await ctx.close();
});

test("TC-105-10 Contributors, viewers and guests cannot set progress", async ({ browser, baseline, finding, caseDrift }) => {
  finding("PATCH /stages/:id/progress is open to every workspace member regardless of project role: a project contributor (Rafi) and a project viewer who is a workspace member both get 200 and change the stage's percent (stages.controller.ts setProgress() has @Roles('owner','admin','member') and no assertCanManage; StagesService.setProgress only checks the organization). Only workspace guests are refused (by @Roles). The case calls a 200 for the contributor an access-control defect.");
  caseDrift("a throwaway workspace: owner 'Sakif', 'Sajol' (member, project lead), 'Rafi' (member, contributor), 'Vera' (member, project viewer - the case's 'viewer' as a plain member), 'Nadia' (guest, project viewer, as in the baseline) and 'Kim' (guest, not on the project: 'a guest user'). Each person gets their own stage (Design, Build, QA, Discovery) so one successful PATCH cannot hide another. The UI is inspected for Rafi, Vera and Nadia before any PATCH; Kim cannot see the project at all (404 on its stages), which is checked instead of a page.");
  const { ws, sajol, rafi, p } = await riverside(baseline.orgA.id, "Stage RBAC Co");
  const vera = await ws.add("member", "Vera");
  const nadia = await ws.add("guest", "Nadia");
  const kim = await ws.add("guest", "Kim");
  await json(await ws.ownerApi.post(`projects/${p.id}/members`, { data: { userIds: [vera.acct.id, nadia.acct.id] } }), "add viewers");
  for (const v of [vera, nadia]) await json(await ws.ownerApi.patch(`projects/${p.id}/members/${v.acct.id}/role`, { data: { role: "viewer" } }), "viewer role");
  const st = { rafi: await stageOf(ws.ownerApi, p.id, "Design"), vera: await stageOf(ws.ownerApi, p.id, "Build"), nadia: await stageOf(ws.ownerApi, p.id, "QA"), kim: await stageOf(ws.ownerApi, p.id, "Discovery"), lead: await stageOf(ws.ownerApi, p.id, "Launch") };

  // 1: the UI. Positive control first: the lead's page has the pencil on every stage
  const lead = await signedIn(browser, sajol.acct);
  await lead.page.goto(`/projects/${p.id}`);
  await expect(editBtn(card(lead.page, "Design"))).toBeVisible();
  for (const [who, acct, name] of [["Rafi", rafi.acct, "Design"], ["Vera", vera.acct, "Build"], ["Nadia", nadia.acct, "QA"]] as const) {
    const s = await signedIn(browser, acct);
    await s.page.goto(`/projects/${p.id}`);
    const c = card(s.page, name);
    await expect(c.getByTestId("stage-progress"), `${who}'s progress row`).toBeVisible();
    await expect(c.getByRole("button", { name: /✎/ })).toHaveCount(0);
    await expect(c.getByText("0%", { exact: true })).toBeVisible();
    await c.getByRole("button", { name: "History", exact: true }).click(); // history stays readable
    await expect(c.getByText("No changes yet.")).toBeVisible();
    await s.ctx.close();
  }
  const kimView = await kim.api.get(`projects/${p.id}/stages`);
  expect(kimView.status()).toBe(404);

  // 2: PATCH {pct: 90} as each
  const asRafi = await rafi.api.patch(`stages/${st.rafi.id}/progress`, { data: { pct: 90 } });
  const asVera = await vera.api.patch(`stages/${st.vera.id}/progress`, { data: { pct: 90 } });
  const asNadia = await nadia.api.patch(`stages/${st.nadia.id}/progress`, { data: { pct: 90 } });
  const asKim = await kim.api.patch(`stages/${st.kim.id}/progress`, { data: { pct: 90 } });
  expect.soft(asRafi.status(), "contributor PATCH progress").toBe(403);
  expect.soft(asVera.status(), "viewer (workspace member) PATCH progress").toBe(403);
  expect(asNadia.status()).toBe(403);
  expect(await msg(asNadia)).toBe(MESSAGE_403_ROLE);
  expect(asKim.status()).toBe(403);
  expect(await msg(asKim)).toBe(MESSAGE_403_ROLE);
  // read back as the owner: the guests changed nothing, and (expected) neither did the others
  const now = await stagesOf(ws.ownerApi, p.id);
  const pct = (id: string) => now.find((s) => s.id === id)!.progressPct;
  expect(pct(st.nadia.id)).toBe(0);
  expect(pct(st.kim.id)).toBe(0);
  expect.soft(pct(st.rafi.id), "Design after the contributor's PATCH").toBe(0);
  expect.soft(pct(st.vera.id), "Build after the viewer's PATCH").toBe(0);
  expect(await progressEventsOf(ws.ownerApi, st.nadia.id)).toEqual([]);
  expect(await progressEventsOf(ws.ownerApi, st.kim.id)).toEqual([]);
  // positive control: the lead's PATCH works and shows in the history
  const ok = await sajol.api.patch(`stages/${st.lead.id}/progress`, { data: { pct: 90 } });
  expect(ok.status()).toBe(200);
  expect(pct(st.lead.id)).toBe(0);
  expect((await stageById(ws.ownerApi, p.id, st.lead.id)).progressPct).toBe(90);
  await lead.ctx.close();
});

test("TC-105-12 Cross-organization stage ids are unreachable", async ({ baseline, uid, caseDrift }) => {
  caseDrift("Org A and Org B are two throwaway workspaces ('Sakif' owns the first, 'Omar' the second); Org B's Design stage was set to 20% with the note 'Org B secret <tag>' by Omar so it holds data that must not leak. Step 2 accepts 404 or an empty list; the product answers with an empty list.");
  const tag = uid();
  const a = await riverside(baseline.orgA.id, "Stage Tenant A");
  const b = await workspace(baseline.orgA.id, "Stage Tenant B", "Omar");
  const pb = await project(b, `Secret-${tag}`);
  const theirs = await stageOf(b.ownerApi, pb.id, "Design");
  const secret = `Org B secret ${tag}`;
  await json(await b.ownerApi.patch(`stages/${theirs.id}/progress`, { data: { pct: 20, note: secret } }), "Org B stage to 20%");
  const theirEvents = await progressEventsOf(b.ownerApi, theirs.id);
  const theirActivity = await stageActivityOf(b.ownerApi, theirs.id);
  expect(theirEvents).toHaveLength(1);
  // positive control: the same two calls on Org A's own stage
  const mine = await stageOf(a.ws.ownerApi, a.p.id, "Design");
  expect((await a.ws.ownerApi.patch(`stages/${mine.id}/progress`, { data: { pct: 10 } })).status()).toBe(200);
  expect(await progressEventsOf(a.ws.ownerApi, mine.id)).toHaveLength(1);

  const patch = await a.ws.ownerApi.patch(`stages/${theirs.id}/progress`, { data: { pct: 10 } });
  expect(patch.status()).toBe(404);
  expect(await msg(patch)).toBe("Stage not found");
  const get = await a.ws.ownerApi.get(`stages/${theirs.id}/progress`);
  const body = await get.text();
  if (get.status() === 404) expect(await msg(get)).toBe("Stage not found");
  else {
    expect(get.status()).toBe(200);
    expect(JSON.parse(body)).toEqual([]);
  }
  // Org B's stage is unchanged and no Org B name or note leaked into any Org A response
  expect(await stageById(b.ownerApi, pb.id, theirs.id)).toMatchObject({ progressPct: 20, progressNote: secret });
  expect(await progressEventsOf(b.ownerApi, theirs.id)).toEqual(theirEvents);
  expect(await stageActivityOf(b.ownerApi, theirs.id)).toEqual(theirActivity);
  for (const text of [await patch.text(), body, JSON.stringify(await stagesOf(a.ws.ownerApi, a.p.id))]) {
    expect(text).not.toContain(secret);
    expect(text).not.toContain(`Secret-${tag}`);
    expect(text).not.toContain("Omar");
  }
});
