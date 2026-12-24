import { request, type Page } from "@playwright/test";
import { test, expect as baseExpect } from "../../src/fixtures.js";

// These specs run beside the whole suite on 4 workers; the app can be slow to settle, so web-first assertions get 30 s (the first visit to a route can trigger a Vite dependency re-optimisation and page reload).
const expect = baseExpect.configure({ timeout: 30_000 });
test.describe.configure({ timeout: 90_000 });
import { logTime, signedInAt } from "./c-helpers.js";
import { ctxFor, json, makeTask, path, project, statusesOf, workspace } from "./helpers.js";
import { fresh, newWorkspace, rename } from "../1a/auth-helpers.js";

const day = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString();

test("TC-99-01 Project dashboard renders all headline sections for an admin", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Dash Co");
  const lead = await ws.add("member", "Lead Lena");
  const company = await json<{ id: string }>(await ws.ownerApi.post("crm/companies", { data: { name: "Dotbox" } }), "company");
  const p = await project(ws, "Riverside", [{ acct: lead.acct }], { companyId: company.id, leadId: lead.acct.id });
  const t1 = await makeTask(ws.ownerApi, p.listId, "Dash task one");
  await makeTask(ws.ownerApi, p.listId, "Dash task two");
  await logTime(ws.ownerApi, p.id, new Date(Date.now() - 6 * 3_600_000), 5400, { taskId: t1.id });
  await json(await ws.ownerApi.post(`projects/${p.id}/milestones`, { data: { name: "Kickoff", targetDate: day(10) } }), "milestone 1");
  await json(await ws.ownerApi.post(`projects/${p.id}/milestones`, { data: { name: "Handover", targetDate: day(30) } }), "milestone 2");

  const { page, ctx } = await signedInAt(browser, ws.owner);
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.getByRole("link", { name: "Projects", exact: true }).first().click();
  const detail = page.waitForResponse(path(`projects/${p.id}`, "GET"));
  await page.locator(`main a[href="/projects/${p.id}"], a[href="/projects/${p.id}"]`).first().click();
  const res = await detail;
  expect(res.status()).toBe(200);
  expect(Object.keys((await res.json()).stats)).toEqual(expect.arrayContaining(["tasksTotal", "tasksDone", "tasksOpen", "tasksOverdue", "weekSeconds", "loggedSeconds", "billableSeconds", "nextMilestone"]));
  await expect(page).toHaveURL(new RegExp(`/projects/${p.id}$`));

  // header
  await expect(page.getByRole("link", { name: "Projects", exact: true }).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Riverside", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: /follow/i }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Mute/ }).first()).toBeVisible();
  await expect(page.getByText("for Dotbox").first()).toBeVisible();
  await expect(page.locator('span[title="Project lead"]')).toContainText("Lead Lena");
  await expect(page.locator("select").filter({ has: page.locator('option[value="on_hold"]') }).first()).toHaveValue("active"); // status select
  await expect(page.getByRole("button", { name: "▶ Start timer" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Move to trash" })).toBeVisible();
  // six stat tiles with values
  for (const label of ["Tasks", "Hours this week", "Next milestone", "Time logged", "Billable", "Timeline"]) {
    const tile = page.locator("p", { hasText: new RegExp(`^${label}$`, "i") }).first().locator("..");
    await expect(tile, label).toBeVisible();
    expect((await tile.locator("p").nth(1).innerText()).trim().length, `${label} value`).toBeGreaterThan(0);
  }
  await expect(page.getByText("0 / 2")).toBeVisible();
  await expect(page.getByText("Kickoff").first()).toBeVisible();
  // quick-link row
  await expect(page.getByRole("link", { name: /Project chat/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Docs/ }).first()).toBeVisible();
  // sections
  for (const h of ["Team", "Stages", "Milestones", "Lists", "Time by person", "Recent time", "Docs", "Activity", "Client access", "Email-in"]) {
    await expect(page.getByText(new RegExp(`^${h}$`, "i")).first(), h).toBeVisible();
  }
  for (const l of ["Client", "Project lead", "Start date", "Target date"]) await expect(page.getByText(l, { exact: true }).first()).toBeVisible();
  expect(errors, errors.join("\n")).toEqual([]);
  await ctx.close();
});

test("TC-99-02 Tasks tile reconciles to non-archived tasks by status category", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Tile Co");
  const p = await project(ws, "Riverside");
  const sts = await statusesOf(ws.ownerApi, p.spaceId);
  const done = sts.find((s) => s.category === "done")!;
  const ids: string[] = [];
  for (let i = 1; i <= 5; i++) ids.push((await makeTask(ws.ownerApi, p.listId, `Tile task ${i}`)).id);
  for (const id of ids.slice(0, 2)) await json(await ws.ownerApi.patch(`tasks/${id}`, { data: { statusId: done.id } }), "done");
  await json(await ws.ownerApi.patch(`tasks/${ids[2]}`, { data: { dueDate: day(-2) } }), "overdue");
  // an archived task must not count (positive control that the count is live: 5 above, 5 after)
  const gone = await makeTask(ws.ownerApi, p.listId, "Tile archived");
  await json(await ws.ownerApi.delete(`tasks/${gone.id}`), "archive task");

  const { page, ctx } = await signedInAt(browser, ws.owner);
  const detail = page.waitForResponse(path(`projects/${p.id}`, "GET"));
  await page.goto(`/projects/${p.id}`);
  const stats = (await (await detail).json()).stats;
  expect(stats).toMatchObject({ tasksTotal: 5, tasksDone: 2, tasksOpen: 3, tasksOverdue: 1 });
  const tile = page.locator("p", { hasText: /^Tasks$/i }).first().locator("..");
  await expect(tile.locator("p").nth(1)).toHaveText("2 / 5");
  await expect(tile.locator("p").nth(1)).toHaveClass(/text-red-600/);
  await expect(tile).toContainText("3 open · 1 overdue");
  await expect(tile.locator("div.bg-red-500")).toHaveAttribute("style", /width:\s*40%/);
  await expect(page.getByText("1 overdue task", { exact: true })).toHaveClass(/bg-red-50/);
  await ctx.close();
});

test("TC-99-08 Member not on the project gets 404, not the dashboard", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "NoAccess Co");
  const rafi = await ws.add("member", "Rafi");
  const other = await ws.add("member", "Other");
  const dotbox = await project(ws, "Dotbox Rebrand", [{ acct: other.acct }]);
  const mine = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  // positive control: a project Rafi is on resolves
  expect((await rafi.api.get(`projects/${mine.id}`)).status()).toBe(200);
  expect((await other.api.get(`projects/${dotbox.id}`)).status()).toBe(200);

  const { page, ctx } = await signedInAt(browser, rafi.acct);
  await page.goto(`/projects/${dotbox.id}`);
  await expect(page.getByText("That project could not be found")).toBeVisible();
  for (const url of [`projects/${dotbox.id}`, `projects/${dotbox.id}/activity`]) {
    const r = await rafi.api.get(url);
    expect(r.status(), url).toBe(404);
    expect((await r.json()).message).toBe("Project not found");
  }
  const list = await json<{ name: string }[]>(await rafi.api.get("projects"), "projects");
  expect(list.map((x) => x.name)).toEqual(["Riverside"]);
  await page.goto("/projects");
  await expect(page.getByText("Riverside").first()).toBeVisible();
  await expect(page.getByText("Dotbox Rebrand")).toHaveCount(0);
  await page.goto("/overview");
  await expect(page.locator("tbody").getByRole("link", { name: /Riverside/ })).toBeVisible();
  await expect(page.getByText("Dotbox Rebrand")).toHaveCount(0);
  await ctx.close();
});

test("TC-99-09 Contributor sees read-only controls; lead can manage but not admin-only actions", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Roles Co");
  const rafi = await ws.add("member", "Rafi");
  const sajol = await ws.add("member", "Sajol");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: sajol.acct }], { leadId: sajol.acct.id });
  const stages = await json<{ id: string }[]>(await ws.ownerApi.get(`projects/${p.id}/stages`), "stages");
  expect(stages.length).toBeGreaterThan(0);
  await json(await ws.ownerApi.patch(`stages/${stages[0]!.id}`, { data: { feeAmount: 1000, budgetAmount: 500 } }), "stage fee + budget");
  // positive control: the owner (admin) sees the fee/budget the others must not
  const adminBurn = await json<{ stages: { budgetAmount: number | null }[] }>(await ws.ownerApi.get(`projects/${p.id}/stages/burn`), "owner burn");
  expect(adminBurn.stages[0]!.budgetAmount).toBe(500);

  // positive control for the absence checks below: the owner's dashboard shows the stage fee line, the Rates panel and the ✎ progress button
  const o = await signedInAt(browser, ws.owner);
  await o.page.goto(`/projects/${p.id}`);
  await expect(o.page.getByText(/^Fee /).first()).toBeVisible();
  await expect(o.page.getByRole("heading", { name: /Bill rates on this project/i })).toBeVisible();
  await expect(o.page.getByRole("button", { name: /✎/ }).first()).toBeVisible();
  await o.ctx.close();

  // Rafi: contributor
  const r = await signedInAt(browser, rafi.acct);
  await r.page.goto(`/projects/${p.id}`);
  await expect(r.page.getByRole("heading", { name: "Riverside", level: 1 })).toBeVisible();
  await expect(r.page.getByText("Active", { exact: true }).first()).toBeVisible();
  await expect(r.page.locator("select").filter({ has: r.page.locator('option[value="on_hold"]') })).toHaveCount(0); // status is a badge
  await expect(r.page.getByRole("button", { name: "Move to trash" })).toHaveCount(0);
  for (const chip of [/Bill unbilled work/, /Progress invoice/, /Preview as client/]) await expect(r.page.getByText(chip)).toHaveCount(0);
  await expect(r.page.getByText("Project lead", { exact: true }).locator("..").locator("select")).toBeDisabled();
  await expect(r.page.locator('input[type="date"]').first()).toBeDisabled();
  await expect(r.page.getByRole("heading", { name: /Bill rates on this project/i })).toHaveCount(0);
  await expect(r.page.getByText(/^Fee /)).toHaveCount(0);
  await expect(r.page.getByRole("button", { name: /✎/ })).toHaveCount(0);
  await expect(r.page.getByPlaceholder("Add a stage (e.g. QA)…")).toHaveCount(0);
  await expect(r.page.getByRole("button", { name: "Add milestone" })).toHaveCount(0);
  await r.ctx.close();

  // Sajol: lead, workspace member
  const s = await signedInAt(browser, sajol.acct);
  await s.page.goto(`/projects/${p.id}`);
  await expect(s.page.getByRole("heading", { name: "Riverside", level: 1 })).toBeVisible();
  await expect(s.page.locator("select").filter({ has: s.page.locator('option[value="on_hold"]') })).toBeEnabled();
  for (const chip of [/Bill unbilled work/, /Progress invoice/, /Preview as client/]) await expect(s.page.getByText(chip).first()).toBeVisible();
  await expect(s.page.getByText("Project lead", { exact: true }).locator("..").locator("select")).toBeEnabled();
  await expect(s.page.locator('input[type="date"]').first()).toBeEnabled();
  await expect(s.page.getByPlaceholder("Add a stage (e.g. QA)…")).toBeVisible();
  await expect(s.page.getByRole("button", { name: "Add milestone" })).toBeVisible();
  await expect(s.page.getByRole("button", { name: "Move to trash" })).toHaveCount(0);
  await expect(s.page.getByRole("heading", { name: /Bill rates on this project/i })).toHaveCount(0);
  const burn = await json<{ stages: { budgetAmount: number | null; usedCost: number }[] }>(await sajol.api.get(`projects/${p.id}/stages/burn`), "lead burn");
  expect(burn.stages.length).toBeGreaterThan(0);
  for (const st of burn.stages) { expect(st.budgetAmount).toBeNull(); expect(st.usedCost).toBe(0); }
  await s.ctx.close();
});

test("TC-99-10 Cross-organization project id never resolves", async ({ browser, baseline, finding }) => {
  finding("GET /projects/<orgB id>/activity answers 200 {entries:[],statuses:{},users:{}} for another organisation's project instead of 404 \"Project not found\" (the other endpoints /members, /stages, /milestones and GET /projects/:id do 404); no Org B data leaks. ProjectsController.activity: access.assertProject passes for a missing/foreign id when the viewer is an admin/owner, and listForProject just filters by org.");
  const orgB = await newWorkspace(baseline.orgA.id, "Other Org Co"); // a second, separate workspace (its owner is not in the first)
  await rename(orgB.owner.id, "Bea");
  const apiB = await ctxFor(orgB.owner, orgB.orgId);
  const pB = await json<{ id: string }>(await apiB.post("projects", { data: { name: "Secret Zebra Project" } }), "org B project");
  const ws = await workspace(baseline.orgA.id, "Home Co");
  const p = await project(ws, "Home Project");
  // positive control: each owner resolves their own project
  expect((await apiB.get(`projects/${pB.id}`)).status()).toBe(200);
  expect((await ws.ownerApi.get(`projects/${p.id}`)).status()).toBe(200);

  const { page, ctx } = await signedInAt(browser, ws.owner);
  await page.goto(`/projects/${pB.id}`);
  await expect(page.getByText("That project could not be found")).toBeVisible();
  for (const suffix of ["", "/members", "/activity", "/stages", "/milestones"]) {
    const url = `projects/${pB.id}${suffix}`;
    const r = await ws.ownerApi.get(url);
    expect.soft(r.status(), url).toBe(404);
    const body = await r.text();
    expect(body).not.toContain("Secret Zebra");
  }
  await ctx.close();
});
