import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ADMIN, atRiskOf, banner, inboxOf, json, linkedTask, midnight, milestonesOf, mkMilestone, msg, openDashboards, project, riskDaysOf, setTaskCategory, shortDate, signedIn, utcDay, workspace, type Ws } from "./helpers.js";
import { openSettingsSection } from "../1a/auth-helpers.js";

const SWEEP_NOTE = "POST /notifications/reminders/sweep (and the 'notifications.reminders' job behind GET /api/jobs/run) runs the sweep for every organization at once (tasks due soon / overdue, milestone due dates and the at-risk alerts of every workspace; RemindersService.sweep() takes no organization), and the harness API runs with BACKGROUND_JOBS=off so there is no per-org or timed trigger. Running it here would also write alert and ledger rows into other tests' workspaces and move 1b row 72's sweep checks.";

/** A project with one milestone `name` due in `inDays` days, `total` linked tasks of which `done` are finished. Needs the workspace owner's context. */
async function riskyMilestone(ws: Ws, projectName: string, name: string, inDays: number, total: number, done: number, opts: { api?: APIRequestContext; leadId?: string; color?: string } = {}) {
  const p = await project(ws, projectName, [], { ...(opts.leadId ? { leadId: opts.leadId } : {}), ...(opts.color ? { color: opts.color } : {}) });
  const m = await mkMilestone(opts.api ?? ws.ownerApi, p.id, name, { targetDate: midnight(utcDay(inDays)) });
  for (let i = 0; i < total; i++) {
    const t = await linkedTask(ws.ownerApi, p.listId, `${name} task ${i + 1}`, m.id);
    if (i < done) await setTaskCategory(ws.ownerApi, p.spaceId, t.id, "done");
  }
  return { p, m };
}
const listRow = (page: Page, name: string) => page.getByRole("listitem").filter({ hasText: name }).filter({ has: page.getByRole("checkbox") });

test("TC-106-01 Banner and project pill show a qualifying milestone", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sakif'; project 'Riverside' in #0ea5e9 led by 'Sajol') with the default window of 7 days; 'today + 5d' is five days after the run's own UTC day (target at 00:00 UTC, so the server's days-left, which rounds up, is 5 at any hour). The date in the row is printed in UTC / en-US. The banner is read on Dashboards without opening anything else, then the milestone name is clicked.");
  const ws = await workspace(baseline.orgA.id, "At Risk Co", "Sakif");
  const sajol = await ws.add("admin", "Sajol");
  const { p, m } = await riskyMilestone(ws, "Riverside", "Design sign-off", 5, 3, 1, { leadId: sajol.acct.id, color: "#0ea5e9" });
  expect(await riskDaysOf(ws.ownerApi)).toBe(7);
  const target = midnight(utcDay(5));

  const { page, ctx } = await signedIn(browser, ws.owner);
  await openDashboards(page);
  const b = banner(page);
  await expect(b).toBeVisible();
  await expect(b.getByText("⚠ Milestones at risk")).toBeVisible();
  await expect(b.getByText("1", { exact: true })).toBeVisible(); // the badge
  await expect(b.getByText(/due within 7 days with open tasks · /)).toBeVisible();
  await expect(b.getByRole("link", { name: "change window" })).toBeVisible();
  const row = b.getByRole("listitem");
  await expect(row).toHaveCount(1);
  await expect(row.getByRole("link", { name: "Design sign-off", exact: true })).toBeVisible();
  await expect(row.getByText("Riverside", { exact: true })).toBeVisible();
  await expect(row.getByText(`5d left · ${shortDate(target)} · 2/3 tasks open`, { exact: true })).toBeVisible();
  await expect(row.locator("span").first()).toHaveCSS("background-color", "rgb(14, 165, 233)"); // the project colour dot
  // click the milestone name: the project page, whose Milestones list marks it
  await row.getByRole("link", { name: "Design sign-off", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${p.id}$`));
  const mrow = listRow(page, "Design sign-off");
  await expect(mrow).toHaveCount(1);
  await expect(mrow.getByText("⚠ At risk")).toBeVisible();
  await expect(mrow).toContainText(`Target ${shortDate(target)}`);
  await expect(mrow).toContainText("1/3 tasks done");
  // the API says the same
  const got = await atRiskOf(ws.ownerApi);
  expect(got.days).toBe(7);
  expect(got.items).toHaveLength(1);
  expect(got.items[0]).toMatchObject({ id: m.id, name: "Design sign-off", daysLeft: 5, openTasks: 2, totalTasks: 3, project: { id: p.id, name: "Riverside", color: "#0ea5e9" } });
  expect((await milestonesOf(ws.ownerApi, p.id))[0]!.atRisk).toBe(true);
  await ctx.close();
});

test("TC-106-02 Inbox alert sent once to lead and creator", async ({ baseline, caseDrift, blocked }) => {
  caseDrift("a throwaway workspace: owner 'Sakif', 'Sajol' (admin, project lead) and 'Mina' (admin, creator of the milestone 'Design sign-off', target 5 days after the run's own UTC day, 3 linked tasks, 1 done).");
  const ws = await workspace(baseline.orgA.id, "At Risk Sweep Co", "Sakif");
  const sajol = await ws.add("admin", "Sajol");
  const mina = await ws.add("admin", "Mina");
  const { p, m } = await riskyMilestone(ws, "Riverside", "Design sign-off", 5, 3, 1, { api: mina.api, leadId: sajol.acct.id });
  // everything the sweep's alert is built from, read through the API
  const got = await atRiskOf(ws.ownerApi);
  expect(got.days).toBe(7);
  expect(got.items).toHaveLength(1);
  expect(got.items[0]).toMatchObject({ id: m.id, name: "Design sign-off", daysLeft: 5, openTasks: 2, totalTasks: 3, leadId: sajol.acct.id, createdById: mina.acct.id, project: { id: p.id, name: "Riverside" } });
  // before any sweep neither person holds an at-risk alert (so a later one could only come from the sweep)
  for (const who of [sajol, mina]) expect((await inboxOf(who.api)).filter((n) => n.title.startsWith("Milestone at risk"))).toEqual([]);

  blocked(`no-safe-trigger: step 1 'run the sweep', step 2 (exactly one 'Milestone at risk: Design sign-off' with body 'Riverside - due in 5d with 2 open tasks (window: 7d)' in Sajol's and Mina's inboxes), step 3 (two more sweeps add nothing) and step 4 (the reminders ledger: one row per receiver, kind at_risk, dueAt = target). ${SWEEP_NOTE} Checked before this point: the at-risk list holds the milestone with daysLeft 5, 2 of 3 tasks open, window 7, project lead Sajol and creator Mina (the two receivers and every figure of the body), and neither inbox holds an at-risk alert beforehand.`);
});

test("TC-106-10 Members see only their projects; window is read-only for them", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sakif', member 'Rafi' on 'Riverside' only (contributor); 'Dotbox Rebrand' also has an at-risk milestone and Rafi is not on it. Both milestones are due 5 days after the run's own UTC day with open tasks. The Settings section is 'Time codes & reminders'. Control: the owner sees both milestones and an enabled window box, and the owner's PATCH works (made last).");
  const ws = await workspace(baseline.orgA.id, "At Risk RBAC Co", "Sakif");
  const rafi = await ws.add("member", "Rafi");
  const river = await riskyMilestone(ws, "Riverside", "Riverside sign-off", 5, 2, 0);
  const dot = await riskyMilestone(ws, "Dotbox Rebrand", "Dotbox sign-off", 5, 2, 0);
  await json(await ws.ownerApi.post(`projects/${river.p.id}/members`, { data: { userIds: [rafi.acct.id] } }), "add Rafi");
  // admin control: both exist for the owner
  expect((await atRiskOf(ws.ownerApi)).items.map((i) => i.name).sort()).toEqual(["Dotbox sign-off", "Riverside sign-off"]);

  // 1: Rafi's dashboard and the API
  const r = await signedIn(browser, rafi.acct);
  await openDashboards(r.page);
  const b = banner(r.page);
  await expect(b).toBeVisible();
  await expect(b.getByText("1", { exact: true })).toBeVisible();
  await expect(b.getByRole("listitem")).toHaveCount(1);
  await expect(b.getByRole("link", { name: "Riverside sign-off", exact: true })).toBeVisible();
  await expect(b.getByText("Dotbox")).toHaveCount(0);
  const mine = await atRiskOf(rafi.api);
  expect(mine.items.map((i) => i.name)).toEqual(["Riverside sign-off"]);
  expect(JSON.stringify(mine)).not.toContain("Dotbox");

  // 2: Settings > Time codes & reminders: the window box is disabled and there is no Save
  await openSettingsSection(r.page, "Time codes");
  const heading = r.page.getByRole("heading", { name: "Milestone at-risk window" });
  await expect(heading).toBeVisible();
  const box = r.page.getByLabel("Days before target");
  await expect(box).toBeDisabled();
  await expect(box).toHaveValue("7");
  await expect(r.page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);

  // 3: PATCH as Rafi is refused and the window is unchanged
  const patch = await rafi.api.patch("milestones/risk-settings", { data: { days: 3 } });
  expect(patch.status()).toBe(403);
  expect(await msg(patch)).toBe(MESSAGE_403_ADMIN);
  expect(await riskDaysOf(ws.ownerApi)).toBe(7);
  expect(await riskDaysOf(rafi.api)).toBe(7); // read access stays open
  // control: the owner's own page has an enabled box, and the owner's PATCH works
  const o = await signedIn(browser, ws.owner);
  await openSettingsSection(o.page, "Time codes");
  await expect(o.page.getByLabel("Days before target")).toBeEnabled();
  const ok = await ws.ownerApi.patch("milestones/risk-settings", { data: { days: 10 } });
  expect(ok.status()).toBe(200);
  expect(await ok.json()).toEqual({ days: 10 });
  expect(await riskDaysOf(rafi.api)).toBe(10);
  void dot;
  await r.ctx.close();
  await o.ctx.close();
});

test("TC-106-11 Cross-organization isolation of items, window and ledger", async ({ baseline, caseDrift, blocked }) => {
  caseDrift("Org A and Org B are two throwaway workspaces ('Sakif' owns the first, 'Omar' the second). Org A's window is the default 7, Org B's is set to 30. Both milestones are due 6 days after the run's own UTC day with open tasks, so the Org B one qualifies in Org A's window as well and is absent from Org A's answer only because of the organization.");
  const a = await workspace(baseline.orgA.id, "At Risk Tenant A", "Sakif");
  const b = await workspace(baseline.orgA.id, "At Risk Tenant B", "Omar");
  const mineM = await riskyMilestone(a, "Riverside", "Org A sign-off", 6, 2, 0);
  const theirM = await riskyMilestone(b, "Harbour", "Org B sign-off", 6, 2, 0);
  expect((await b.ownerApi.patch("milestones/risk-settings", { data: { days: 30 } })).status()).toBe(200);
  expect(await riskDaysOf(b.ownerApi)).toBe(30);
  const theirBefore = await atRiskOf(b.ownerApi);
  expect(theirBefore.items.map((i) => i.id)).toEqual([theirM.m.id]);
  expect(theirBefore.days).toBe(30);

  // 1: Org A sees its own item and window only
  const got = await atRiskOf(a.ownerApi);
  expect(got.days).toBe(7);
  expect(got.items.map((i) => i.id)).toEqual([mineM.m.id]);
  expect(await riskDaysOf(a.ownerApi)).toBe(7);
  expect(JSON.stringify(got)).not.toContain("Org B sign-off");
  expect(JSON.stringify(got)).not.toContain("Harbour");
  // 2: change Org A's window to 14
  const set = await a.ownerApi.patch("milestones/risk-settings", { data: { days: 14 } });
  expect(set.status()).toBe(200);
  expect(await set.json()).toEqual({ days: 14 });
  expect(await riskDaysOf(a.ownerApi)).toBe(14); // control: it did change for Org A
  expect((await atRiskOf(a.ownerApi)).days).toBe(14);
  // 3: Org B's admin reads Org B's window and items: untouched
  expect(await riskDaysOf(b.ownerApi)).toBe(30);
  expect(await atRiskOf(b.ownerApi)).toEqual(theirBefore);

  blocked(`no-safe-trigger: the clause 'ledger rows are per organization_id' (the reminders ledger is only written by the sweep). ${SWEEP_NOTE} Checked before this point: Org A's at-risk answer holds only its own milestone with days 7 and none of Org B's names; Org A's window changed to 14 (200 {days:14}) and Org B's stayed 30 with its items unchanged (read as Org B's owner).`);
});
