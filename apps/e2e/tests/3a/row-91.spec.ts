import type { Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { openSettingsSection } from "../1a/auth-helpers.js";
import { apiCall, codesOf, isoDay, json, logTime, msg, project, signedInFixed, workspace, cell, type Code } from "./helpers.js";

const DEFAULTS: [string, string][] = [["Admin", "#64748b"], ["Internal", "#0ea5e9"], ["Training", "#8b5cf6"], ["Sales", "#f59e0b"], ["PTO", "#10b981"]];

test("TC-91-01 Default codes are seeded once per workspace", async ({ baseline, caseDrift }) => {
  caseDrift("'Brand-new org' is a freshly created throwaway workspace (first visit of GET /time/codes). The case's step 3 'check projects table' reads each code through GET /projects/<id> as the owner (the row it returns carries kind, status, hourlyRate, currency and spaceId), so no SQL is needed. 'The documented colours' are the defaults in time-codes.service.ts (DEFAULT_TIME_CODES).");
  const ws = await workspace(baseline.orgA.id, "Seed Codes Co");
  // precondition: no project of kind internal yet (GET /projects hides them, so the first call of /time/codes is the first visit)
  expect(await json<unknown[]>(await ws.ownerApi.get("projects"), "projects")).toEqual([]);

  // 1: five codes, documented colours, archived:false
  const first = await json<Code[]>(await ws.ownerApi.get("time/codes"), "codes 1");
  expect(first.map((c) => [c.name, c.color, c.archived]).sort()).toEqual(DEFAULTS.map(([n, c]) => [n, c, false]).sort());
  // 2: the same five (same ids: nothing seeded a second time)
  const second = await json<Code[]>(await ws.ownerApi.get("time/codes"), "codes 2");
  expect(second).toHaveLength(5);
  expect(second.map((c) => c.id).sort()).toEqual(first.map((c) => c.id).sort());
  // 3: each row is an internal, active, free project without a space
  for (const c of first) {
    const row = await json<Record<string, unknown>>(await ws.ownerApi.get(`projects/${c.id}`), `project ${c.name}`);
    expect(row, c.name).toMatchObject({ kind: "internal", status: "active", hourlyRate: 0, currency: "USD", spaceId: null, organizationId: ws.orgId });
  }
  expect(await json<unknown[]>(await ws.ownerApi.get("projects"), "projects")).toEqual([]); // still not browsable projects

  // T13 probe, beyond the case's steps and not a verdict: 4 concurrent first visits in a workspace of their own (wrapped so it cannot fail the test)
  try {
    const race = await workspace(baseline.orgA.id, "Seed Race Co");
    const calls = await Promise.all([0, 1, 2, 3].map(() => race.ownerApi.get("time/codes")));
    const lengths = await Promise.all(calls.map(async (r) => (r.ok() ? ((await r.json()) as Code[]).length : -r.status())));
    const rows = (await json<Code[]>(await race.ownerApi.get("time/codes"), "race codes")).length;
    test.info().annotations.push({ type: "t13-note", description: `4 concurrent first GET /time/codes returned lengths ${lengths.join(",")}; a later GET returns ${rows} codes (more than 5 would mean the seeding raced)` });
  } catch (e) {
    test.info().annotations.push({ type: "t13-note", description: `concurrency probe could not run: ${(e as Error).message}` });
  }
});

/** Where a code name is offered: the timer bar, the manual form, the grid's add-row picker and the phone chips (each page waits for the Admin control to load first). */
async function offeredIn(page: Page, name: string) {
  const out: Record<string, boolean> = {};
  await page.goto("/time");
  const timer = page.locator("select").filter({ has: page.locator("option", { hasText: "Track time on…" }) });
  const manual = page.locator("form select").first();
  await expect(timer.locator("option", { hasText: "Admin" })).toHaveCount(1);
  await expect(manual.locator("option", { hasText: "Admin" })).toHaveCount(1);
  out.timer = (await timer.locator("option", { hasText: name }).count()) > 0;
  out.manual = (await manual.locator("option", { hasText: name }).count()) > 0;
  await page.goto("/timesheets");
  const grid = page.locator("select").filter({ has: page.locator("option", { hasText: "+ Add row for project…" }) });
  await expect(grid.locator("option", { hasText: "Internal · Admin" })).toHaveCount(1);
  out.grid = (await grid.locator("option", { hasText: `Internal · ${name}` }).count()) > 0;
  await page.goto("/log");
  await expect(page.getByRole("button", { name: /^Admin\b/ })).toBeVisible();
  out.chips = (await page.getByRole("button", { name: new RegExp(`^${name}\\b`) }).count()) > 0;
  return out;
}

test("TC-91-02 Create, rename, recolour, retire and restore a code", async ({ browser, baseline, caseDrift }) => {
  caseDrift("Sajol (admin) is a throwaway workspace admin; the case's POST answers 201 as written and the PATCHes 200. 'Phone chips' are read from /log in the desktop browser (same page, one column).");
  const ws = await workspace(baseline.orgA.id, "Code Admin Co");
  const sajol = await ws.add("admin", "Sajol");
  const { page, ctx } = await signedInFixed(browser, sajol.acct);
  await openSettingsSection(page, "Time codes");
  await expect(page.getByRole("heading", { name: "Time codes", exact: true })).toBeVisible();
  const rows = page.getByRole("listitem").filter({ has: page.locator('input[type="color"]') }); // the code rows (the reminder slots below are list items too)
  await expect(rows).toHaveCount(5);

  // 1: Recruiting
  await page.getByPlaceholder("New code, e.g. Recruiting").fill("Recruiting");
  const [created] = await Promise.all([page.waitForResponse(apiCall("time/codes", "POST")), page.getByRole("button", { name: "Add code" }).click()]);
  expect(created.status()).toBe(201);
  const code = (await created.json()) as Code;
  expect(code).toMatchObject({ name: "Recruiting", archived: false });
  const row = rows.last();
  await expect(rows).toHaveCount(6);
  await expect(row.locator('input:not([type="color"])')).toHaveValue("Recruiting");

  // 2: rename and blur
  await row.locator('input:not([type="color"])').fill("Hiring");
  const [renamed] = await Promise.all([page.waitForResponse(apiCall(`time/codes/${code.id}`, "PATCH")), row.locator('input:not([type="color"])').blur()]);
  expect(renamed.status()).toBe(200);
  expect(renamed.request().postDataJSON()).toEqual({ name: "Hiring" });
  expect((await codesOf(ws.ownerApi))["Hiring"]?.id).toBe(code.id);

  // 3: colour
  const [recoloured] = await Promise.all([page.waitForResponse(apiCall(`time/codes/${code.id}`, "PATCH")), row.locator('input[type="color"]').fill("#ff0000")]);
  expect(recoloured.status()).toBe(200);
  expect(recoloured.request().postDataJSON()).toEqual({ color: "#ff0000" });
  expect((await codesOf(ws.ownerApi))["Hiring"]).toMatchObject({ color: "#ff0000", archived: false });
  // control: every picker offers the live code
  expect(await offeredIn(page, "Hiring")).toEqual({ timer: true, manual: true, grid: true, chips: true });

  // 4: retire
  await openSettingsSection(page, "Time codes");
  const row2 = page.getByRole("listitem").filter({ has: page.locator('input[type="color"]') }).last();
  await expect(row2.locator('input:not([type="color"])')).toHaveValue("Hiring");
  const [retired] = await Promise.all([page.waitForResponse(apiCall(`time/codes/${code.id}`, "PATCH")), row2.getByRole("button", { name: "Retire" }).click()]);
  expect(retired.status()).toBe(200);
  expect(retired.request().postDataJSON()).toEqual({ archived: true });
  await expect(row2).toHaveCSS("opacity", "0.5");
  await expect(row2.getByText("retired")).toBeVisible();
  expect((await codesOf(ws.ownerApi))["Hiring"]).toBeUndefined();
  expect((await codesOf(ws.ownerApi, true))["Hiring"]?.archived).toBe(true);
  expect(await offeredIn(page, "Hiring")).toEqual({ timer: false, manual: false, grid: false, chips: false });

  // 5: restore
  await openSettingsSection(page, "Time codes");
  const row3 = page.getByRole("listitem").filter({ has: page.locator('input[type="color"]') }).last();
  await expect(row3.getByText("retired")).toBeVisible();
  const [restored] = await Promise.all([page.waitForResponse(apiCall(`time/codes/${code.id}`, "PATCH")), row3.getByRole("button", { name: "Restore" }).click()]);
  expect(restored.status()).toBe(200);
  expect(restored.request().postDataJSON()).toEqual({ archived: false });
  await expect(row3.getByText("retired")).toHaveCount(0);
  await expect(row3).toHaveCSS("opacity", "1");
  expect((await codesOf(ws.ownerApi))["Hiring"]).toMatchObject({ archived: false, color: "#ff0000" });
  expect(await offeredIn(page, "Hiring")).toEqual({ timer: true, manual: true, grid: true, chips: true });
  await ctx.close();
});

test("TC-91-03 Hours on a code are always non-billable", async ({ browser, baseline, caseDrift }) => {
  caseDrift("the timer and the manual entry are dated the run's own today because POST /time/start stamps the server clock and the /time list only shows the last days; every value the case names (billable false, 'non-billable' badge, billableSeconds 0, billableAmount null, unchanged reports) is read as written. The report is GET /finance/reports/utilization (team billable hours).");
  const ws = await workspace(baseline.orgA.id, "Code Billing Co");
  const rafi = await ws.add("member", "Rafi");
  const riverside = await project(ws, "Riverside", [{ acct: rafi.acct }], { hourlyRate: 100 });
  const training = (await codesOf(ws.ownerApi)).Training!;
  const today = isoDay(new Date());
  const report = async () => (await json<{ team: { billable: number; logged: number } }>(await ws.ownerApi.get(`finance/reports/utilization?from=${today}&to=${today}`), "utilization")).team;
  await logTime(rafi.api, riverside.id, new Date(`${today}T08:00:00.000Z`), 3600, { billable: true }); // positive control: a client project's billable hour does count
  const before = await report();
  expect(before.billable).toBe(1);

  // 1: timer with billable:true, then stop
  const started = await rafi.api.post("time/start", { data: { projectId: training.id, billable: true } });
  expect(started.status()).toBe(201);
  expect((await started.json()).billable).toBe(false);
  expect((await rafi.api.post("time/stop")).ok()).toBe(true);
  // 2: manual entry with billable:true
  const manual = await rafi.api.post("time/entries", { data: { projectId: training.id, billable: true, startedAt: `${today}T09:00:00.000Z`, durationSeconds: 3600 } });
  expect(manual.status()).toBe(201);
  expect((await manual.json()).billable).toBe(false);
  // 3: grid cell
  await cell(rafi.api, training.id, today, 2);
  const stored = (await json<{ projectId: string; billable: boolean; source: string }[]>(await ws.ownerApi.get(`time/entries?userId=${rafi.acct.id}`), "entries")).filter((e) => e.projectId === training.id);
  expect(stored.map((e) => e.source).sort()).toEqual(["manual", "timer", "timesheet"]);
  expect(stored.every((e) => e.billable === false)).toBe(true);
  // 4: summary
  const summary = await json<{ billableSeconds: number; billableAmount: number | null; loggedSeconds: number }>(await rafi.api.get(`time/summary/${training.id}`), "summary");
  expect(summary.billableSeconds).toBe(0);
  expect(summary.billableAmount).toBeNull();
  expect(summary.loggedSeconds).toBeGreaterThanOrEqual(7200);
  // reports: the billable total did not move
  const after = await report();
  expect(after.billable).toBe(before.billable);
  expect(after.logged).toBeGreaterThan(before.logged); // control: the Training hours are in the logged total
  const rSummary = await json<{ billableSeconds: number; billableAmount: number | null }>(await rafi.api.get(`time/summary/${riverside.id}`), "riverside summary");
  expect(rSummary).toMatchObject({ billableSeconds: 3600, billableAmount: 100 });

  // /time list: a "non-billable" badge on every Training row, none on the client project's row
  const { page, ctx } = await signedInFixed(browser, rafi.acct, { pin: false });
  await page.goto("/time");
  const training3 = page.getByRole("listitem").filter({ hasText: "Training" });
  await expect(training3).toHaveCount(3);
  for (let i = 0; i < 3; i++) await expect(training3.nth(i)).toContainText("non-billable");
  await expect(page.getByRole("listitem").filter({ hasText: "Riverside" })).not.toContainText("non-billable");
  await ctx.close();
});

test("TC-91-04 Members cannot manage codes", async ({ browser, baseline, caseDrift }) => {
  caseDrift("Rafi (member), Nadia (guest), the owner and 'Admin' code are a throwaway workspace's. The case's step 4 note (guests can read internal codes) is recorded as a T13 note; the 200 is the case's assumed-acceptable result.");
  const ws = await workspace(baseline.orgA.id, "Code Rbac Co");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const codes = await codesOf(ws.ownerApi);
  // positive control: the owner can do both
  const probe = await ws.ownerApi.post("time/codes", { data: { name: `Probe ${Date.now()}` } });
  expect(probe.status()).toBe(201);
  expect((await ws.ownerApi.patch(`time/codes/${(await probe.json()).id}`, { data: { archived: true } })).status()).toBe(200);
  const before = await codesOf(ws.ownerApi, true);

  // 1: the settings page for Rafi
  const { page, ctx } = await signedInFixed(browser, rafi.acct);
  await openSettingsSection(page, "Time codes");
  await expect(page.getByRole("heading", { name: "Time codes", exact: true })).toBeVisible();
  await expect(page.getByText("You can view these settings. Only owners and admins can change them.")).toBeVisible();
  const items = page.getByRole("listitem").filter({ has: page.locator('input[type="color"]') });
  await expect(items).toHaveCount(Object.keys(before).length); // the five defaults and the owner's retired probe
  for (let i = 0; i < Object.keys(before).length; i++) {
    await expect(items.nth(i).locator('input[type="color"]')).toBeDisabled();
    await expect(items.nth(i).locator('input:not([type="color"])')).toBeDisabled();
  }
  await expect(page.getByPlaceholder("New code, e.g. Recruiting")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add code" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Retire", exact: true })).toHaveCount(0);
  await ctx.close();

  // 2-3: the API refuses
  const post = await rafi.api.post("time/codes", { data: { name: "X" } });
  expect(post.status()).toBe(403);
  expect(await msg(post)).toBe("Requires role: owner or admin");
  const patch = await rafi.api.patch(`time/codes/${codes.Admin!.id}`, { data: { archived: true } });
  expect(patch.status()).toBe(403);
  expect(await msg(patch)).toBe("Requires role: owner or admin");
  expect(await codesOf(ws.ownerApi, true)).toEqual(before); // no code was added or retired
  // 4: Nadia can read the list
  const guest = await nadia.api.get("time/codes");
  expect(guest.status()).toBe(200);
  expect((await guest.json()) as Code[]).toHaveLength(5);
  test.info().annotations.push({ type: "t13-note", description: "GET /time/codes answers a guest (Nadia) with the full list of internal codes; the case asks to flag whether guests should see them" });
});

test("TC-91-05 Codes are isolated per organization", async ({ baseline }) => {
  const a = await workspace(baseline.orgA.id, "Code Tenant A");
  const b = await workspace(baseline.orgA.id, "Code Tenant B");
  const sajol = await a.add("admin", "Sajol");
  const rafi = await a.add("member", "Rafi");
  const ops = await json<Code>(await b.ownerApi.post("time/codes", { data: { name: "Ops" } }), "org B code");
  const own = (await codesOf(a.ownerApi)).Admin!;

  // 1: only A's codes
  const listA = await json<Code[]>(await sajol.api.get("time/codes"), "A codes");
  expect(listA).toHaveLength(5);
  expect(listA.map((c) => c.name).sort()).toEqual(["Admin", "Internal", "PTO", "Sales", "Training"]);
  expect(listA.map((c) => c.id)).not.toContain(ops.id);
  // positive control: the same PATCH on her own code works
  expect((await sajol.api.patch(`time/codes/${own.id}`, { data: { color: "#123456" } })).status()).toBe(200);
  // 2: PATCH the foreign code
  const patch = await sajol.api.patch(`time/codes/${ops.id}`, { data: { name: "pwned" } });
  expect(patch.status()).toBe(404);
  expect(await msg(patch)).toBe("Time code not found");
  // 3: start a timer on it
  const ctl = await rafi.api.post("time/start", { data: { projectId: own.id } }); // control
  expect(ctl.status()).toBe(201);
  expect((await rafi.api.post("time/stop")).ok()).toBe(true);
  const start = await rafi.api.post("time/start", { data: { projectId: ops.id } });
  expect(start.status()).toBe(400);
  expect(await msg(start)).toBe("Project not found in this organization");
  expect((await rafi.api.get("time/running")).status()).toBe(200);
  expect(await (await rafi.api.get("time/running")).text()).toBe(""); // no running timer (null body)
  // org B's code is unchanged
  expect((await codesOf(b.ownerApi)).Ops).toMatchObject({ id: ops.id, name: "Ops", archived: false });
  // T13 (not a verdict): POST /time/codes does not seed the defaults, so a workspace whose first code is created by hand never gets the five
  test.info().annotations.push({ type: "t13-note", description: `org B created "Ops" before ever listing codes; its list is then ${JSON.stringify(Object.keys(await codesOf(b.ownerApi)))} (the five defaults are seeded only by a list call on a workspace with no internal project)` });
});
