import type { Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ADMIN, MESSAGE_403_ROLE, msg, workspace } from "./helpers.js";
import { WEEK5OCT_ISO, boardOf, cellOf, plan, projectWithStages, setCapacity, setStageHours, signedInClock } from "./helpers-11b.js";

const weekHeaders = (page: Page) => page.getByRole("columnheader").filter({ hasNotText: /^(Person|Capacity)$/ });
const rafiRow = (page: Page) => page.getByRole("row").filter({ hasText: "Rafi" });
/** Rafi's cell for the week of 5 Oct (the third week from the pinned Monday 21 Sep). */
const oct5Cell = (page: Page) => rafiRow(page).getByRole("button").nth(2);

test("TC-147-01 Default horizon and 12/16/26-week switch", async ({ browser, baseline, api, caseDrift }) => {
  caseDrift("the clock is pinned to Mon 21 Sep 2026 12:00 UTC (page.clock). In en-US the header prints 'Sep 21' where the case writes '21 Sep'. A throwaway workspace with admin 'Sajol'.");
  const ws = await workspace(baseline.orgA.id, "Horizon Co", "Sakif");
  const sajol = await ws.add("admin", "Sajol");
  await ws.add("member", "Rafi");
  const { page, ctx } = await signedInClock(browser, sajol.acct);
  await page.goto("/resourcing");
  await expect(page.getByTestId("resourcing")).toBeVisible();
  await expect(rafiRow(page)).toHaveCount(1);
  await expect(weekHeaders(page)).toHaveCount(12);
  await expect(weekHeaders(page).first()).toHaveText("Sep 21");
  await expect(page.getByText("Planned hours per stage vs hours available, 12 weeks", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "16w", exact: true }).click();
  await expect(weekHeaders(page)).toHaveCount(16);
  await expect(page.getByText("Planned hours per stage vs hours available, 16 weeks", { exact: true })).toBeVisible();
  await expect(weekHeaders(page).first()).toHaveText("Sep 21");
  await page.getByRole("button", { name: "26w", exact: true }).click();
  await expect(weekHeaders(page)).toHaveCount(26);
  await expect(page.getByText("Planned hours per stage vs hours available, 26 weeks", { exact: true })).toBeVisible();
  // step 4: asking for 52 weeks is clamped to 26 (the board, no explicit start date)
  const res = await sajol.api.get("resourcing?weeks=52");
  expect(res.ok()).toBe(true);
  expect(((await res.json()) as { weeks: string[] }).weeks).toHaveLength(26);
  // control: 16 stays 16 (the clamp does not touch smaller values)
  expect(((await (await sajol.api.get("resourcing?weeks=16")).json()) as { weeks: string[] }).weeks).toHaveLength(16);
  void api;
  await ctx.close();
});

test("TC-147-02 Plan a week across two projects and stages", async ({ browser, baseline, caseDrift }) => {
  caseDrift("the clock is pinned to Mon 21 Sep 2026 so the week of 5 Oct is the third column; a throwaway workspace (owner 'Sakif', member 'Rafi' at 40h); a new project carries the workspace's default stages (Discovery, Design, Build, QA, Launch), which hold the case's Discovery / Build. In en-US dates print 'Oct 5'. The cell shows '24h / 40h' with '60%' beneath; tone = the emerald (under 80%) classes. Both PUT responses and bodies are collected by a listener registered before Save.");
  const ws = await workspace(baseline.orgA.id, "Plan Week Co", "Sakif");
  const rafi = await ws.add("member", "Rafi");
  await setCapacity(ws.ownerApi, rafi.acct.id, 40);
  const river = await projectWithStages(ws, "Riverside", ["Discovery", "Build"]);
  const seoul = await projectWithStages(ws, "Seoul Launch", ["Discovery"]);
  const { page, ctx } = await signedInClock(browser, ws.owner);
  const puts: { status: number; body: unknown; sent: Record<string, unknown> }[] = [];
  page.on("response", async (r) => {
    if (new URL(r.url()).pathname === "/api/resourcing/allocations" && r.request().method() === "PUT") puts.push({ status: r.status(), body: await r.json().catch(() => null), sent: r.request().postDataJSON() });
  });
  await page.goto("/resourcing");
  await expect(weekHeaders(page).nth(2)).toHaveText("Oct 5");
  await oct5Cell(page).click();
  const dialog = page.getByTestId("allocation-dialog");
  await expect(dialog).toBeVisible();
  // Riverside > Build 16, then Seoul Launch > Discovery 8 (opening Seoul Launch folds Riverside; typed values are kept)
  await setStageHours(dialog, "Riverside", "Build", 16);
  await setStageHours(dialog, "Seoul Launch", "Discovery", 8);
  await expect(dialog.getByText("24h / 40h", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => puts.length).toBe(2);
  expect(puts.map((p) => p.status)).toEqual([200, 200]);
  expect(puts.map((p) => p.body)).toEqual([{ ok: true }, { ok: true }]);
  expect(puts.map((p) => `${p.sent.projectId}|${p.sent.stageId}|${p.sent.hours}`).sort()).toEqual([`${river.id}|${river.stages.Build}|16`, `${seoul.id}|${seoul.stages.Discovery}|8`].sort());
  const cell = oct5Cell(page);
  await expect(cell).toContainText("24h / 40h");
  await expect(cell).toContainText("60%");
  await expect(cell).toHaveClass(/bg-emerald-50/);
  await cell.hover();
  await expect(cell).toHaveAttribute("title", /Riverside: 16h/);
  await expect(cell).toHaveAttribute("title", /Seoul Launch: 8h/);
  const c = cellOf(await boardOf(ws.ownerApi), rafi.acct.id);
  expect(c).toMatchObject({ allocated: 24, available: 40, over: false });
  expect(c.byStage[river.id]).toEqual({ [river.stages.Build!]: 16 });
  expect(c.byStage[seoul.id]).toEqual({ [seoul.stages.Discovery!]: 8 });
  expect(c.byStage[river.id]![river.stages.Discovery!]).toBeUndefined();
  await ctx.close();
});

test("TC-147-06 Member sees read-only grid; writes are 403", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace with a plain member 'Rafi' (40h); control: the owner's PUT works and the board shows exactly that one write. Clicking a disabled cell is forced (a normal click would wait for an enabled button).");
  const ws = await workspace(baseline.orgA.id, "Plan RBAC Co", "Sakif");
  const rafi = await ws.add("member", "Rafi");
  await setCapacity(ws.ownerApi, rafi.acct.id, 40);
  const river = await projectWithStages(ws, "Riverside", ["Build"]);
  const { page, ctx } = await signedInClock(browser, rafi.acct);
  await page.goto("/resourcing");
  await expect(rafiRow(page)).toHaveCount(1);
  const cells = rafiRow(page).getByRole("button");
  await expect(cells).toHaveCount(12);
  for (let i = 0; i < 12; i++) await expect(cells.nth(i)).toBeDisabled();
  await cells.nth(2).click({ force: true });
  await expect(page.getByTestId("allocation-dialog")).toHaveCount(0);
  await expect(rafiRow(page).getByText("40h", { exact: true })).toBeVisible();
  await expect(rafiRow(page).getByRole("spinbutton")).toHaveCount(0);
  const put = await rafi.api.put("resourcing/allocations", { data: { userId: rafi.acct.id, projectId: river.id, stageId: river.stages.Build, weekStart: WEEK5OCT_ISO, hours: 10 } });
  expect(put.status()).toBe(403);
  expect(await msg(put)).toBe(MESSAGE_403_ADMIN);
  const patch = await rafi.api.patch(`resourcing/capacity/${rafi.acct.id}`, { data: { hours: 10 } });
  expect(patch.status()).toBe(403);
  expect(await msg(patch)).toBe(MESSAGE_403_ADMIN);
  // read-back: nothing changed
  const b = await boardOf(ws.ownerApi);
  expect(b.members.find((m) => m.userId === rafi.acct.id)!.capacity).toBe(40);
  expect(cellOf(b, rafi.acct.id).allocated).toBe(0);
  // control: the admin's write goes through
  await plan(ws.ownerApi, rafi.acct.id, river.id, river.stages.Build!, 10);
  expect(cellOf(await boardOf(ws.ownerApi), rafi.acct.id).allocated).toBe(10);
  void MESSAGE_403_ROLE;
  await ctx.close();
});

test("TC-147-07 Cross-organization ids are rejected and never shown", async ({ baseline, caseDrift }) => {
  caseDrift("two throwaway workspaces: Org A (owner 'Sakif', admin 'Sajol', member 'Rafi', project 'Riverside') and Org B (owner 'Omar' = U2, project 'Hidden Plan' = P2).");
  const A = await workspace(baseline.orgA.id, "Plan Tenant A Co", "Sakif");
  const sajol = await A.add("admin", "Sajol");
  const rafi = await A.add("member", "Rafi");
  const riverside = await projectWithStages(A, "Riverside", ["Build"]);
  const B = await workspace(baseline.orgA.id, "Plan Tenant B Co", "Omar");
  const hidden = await projectWithStages(B, "Hidden Plan", ["Secret stage"]);
  const body = (userId: string, projectId: string) => ({ data: { userId, projectId, weekStart: WEEK5OCT_ISO, hours: 8 } });
  const s1 = await sajol.api.put("resourcing/allocations", body(B.owner.id, riverside.id));
  expect(s1.status()).toBe(400);
  expect(await msg(s1)).toBe("That person is not a member of this organization");
  const s2 = await sajol.api.put("resourcing/allocations", body(rafi.acct.id, hidden.id));
  expect(s2.status()).toBe(400);
  expect(await msg(s2)).toBe("Project not found in this organization");
  // step 3: the board holds only Org A (members and projects), with nothing planned
  const board = await boardOf(sajol.api);
  expect(board.members.map((m) => m.userId).sort()).toEqual([A.owner.id, sajol.acct.id, rafi.acct.id].sort());
  expect(board.projects.map((p) => p.name)).toEqual(["Riverside"]);
  expect(JSON.stringify(board)).not.toContain("Hidden Plan");
  expect(JSON.stringify(board)).not.toContain(B.owner.id);
  for (const m of board.members) for (const c of m.cells) expect(c.allocated).toBe(0);
  // Org B was not touched either
  const bBoard = await boardOf(B.ownerApi);
  for (const m of bBoard.members) for (const c of m.cells) expect(c.allocated).toBe(0);
  // control: a same-organization write is accepted
  const ok = await sajol.api.put("resourcing/allocations", body(rafi.acct.id, riverside.id));
  expect(ok.status()).toBe(200);
  expect(cellOf(await boardOf(sajol.api), rafi.acct.id).allocated).toBe(8);
});
