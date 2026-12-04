import type { Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import type { APIRequestContext } from "@playwright/test";
import { json, logTime, msg, workspace } from "./helpers.js";
import { WEEK5OCT_ISO, boardOf, cellOf, plan, projectWithStages, setCapacity, signedInClock } from "./helpers-11b.js";

const OCT5 = new Date(WEEK5OCT_ISO);
const day = (i: number, h = 9) => new Date(OCT5.getTime() + i * 86_400_000 + h * 3_600_000);
const pvl = (page: Page) => page.getByTestId("plan-vs-logged");
const bodyRows = (page: Page) => pvl(page).getByRole("row").filter({ hasNot: page.getByRole("columnheader") });
type Pvl = { rows: { name: string; stage: string; planned: number; logged: number; weeks: { weekStart: string; planned: number; logged: number }[] }[] };
const pvlOf = async (api: APIRequestContext, projectId: string) => api.get(`resourcing/plan-vs-logged/${projectId}?from=2026-09-21T12:00:00.000Z&weeks=12`);

async function openProject(browser: Parameters<typeof signedInClock>[0], acct: Parameters<typeof signedInClock>[1], name: string) {
  const { page, ctx } = await signedInClock(browser, acct);
  await page.goto("/resourcing");
  await expect(page.getByTestId("resourcing")).toBeVisible();
  await page.getByTestId("resourcing").getByRole("combobox").selectOption({ label: name });
  await expect(pvl(page)).toBeVisible();
  return { page, ctx };
}

test("TC-149-01 Planned vs logged rows per person and stage", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sakif', admin 'Sajol', members 'Rafi' and 'Nadia' (the baseline Nadia is a guest and a guest cannot log time, so she is a plain member here). The clock is pinned to Mon 21 Sep 2026, so 5 Oct is the third week column; a new project already carries the default stages Discovery and Build. Rafi logged 20h as two 10h entries (Tue, Wed). Colours are the product's text-amber-700 / text-red-700 classes.");
  const ws = await workspace(baseline.orgA.id, "Plan Logged Co", "Sakif");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("member", "Nadia");
  const river = await projectWithStages(ws, "Riverside", ["Discovery", "Build"], [{ acct: rafi.acct }, { acct: nadia.acct }]);
  await plan(ws.ownerApi, rafi.acct.id, river.id, river.stages.Build!, 16);
  await logTime(rafi.api, river.id, day(1), 10 * 3600, { stageId: river.stages.Build });
  await logTime(rafi.api, river.id, day(2), 10 * 3600, { stageId: river.stages.Build });
  await logTime(nadia.api, river.id, day(1), 4 * 3600, { stageId: river.stages.Discovery });

  const { page, ctx } = await openProject(browser, sajol.acct, "Riverside");
  await expect(bodyRows(page)).toHaveCount(2);
  const [first, second] = [bodyRows(page).nth(0), bodyRows(page).nth(1)];
  await expect(first.getByRole("cell").first()).toHaveText("Nadia · Discovery");
  await expect(second.getByRole("cell").first()).toHaveText("Rafi · Build");
  await expect(first.getByRole("cell").nth(1)).toHaveText("0h"); // planned
  await expect(first.getByRole("cell").nth(2)).toHaveText("4h"); // logged
  await expect(first.getByRole("cell").nth(2)).toHaveClass(/text-amber-700/);
  await expect(second.getByRole("cell").nth(1)).toHaveText("16h");
  await expect(second.getByRole("cell").nth(2)).toHaveText("20h");
  await expect(second.getByRole("cell").nth(2)).toHaveClass(/text-red-700/);
  // the week cells: 5 Oct reads planned / logged, every other week '·'
  await expect(pvl(page).getByRole("columnheader").nth(5)).toHaveText("Oct 5");
  await expect(second.getByRole("cell").nth(5)).toHaveText("16h / 20h");
  await expect(first.getByRole("cell").nth(5)).toHaveText("– / 4h");
  for (let i = 0; i < 12; i++) {
    if (i === 2) continue;
    await expect(second.getByRole("cell").nth(3 + i)).toHaveText("·");
    await expect(first.getByRole("cell").nth(3 + i)).toHaveText("·");
  }
  const got = await json<Pvl>(await pvlOf(sajol.api, river.id), "plan vs logged");
  expect(got.rows.map((r) => `${r.name}|${r.stage}|${r.planned}|${r.logged}`)).toEqual(["Nadia|Discovery|0|4", "Rafi|Build|16|20"]);
  await ctx.close();
});

test("TC-149-02 Drift colour thresholds", async ({ browser, baseline, caseDrift }) => {
  caseDrift("seven stages 'Drift 1'..'Drift 7' on one project for Rafi in the week of 5 Oct, planned/logged 10/9, 10/11, 10/11.5, 10/4.9, 10/5, 0/3, 0/0 (one logged entry per day; 'Drift 7' has neither plan nor entry, so it has no row). The page's other stages (the project's default five) have no data and no row either. Colours: green = text-emerald-700, amber = text-amber-700, red = text-red-700.");
  const ws = await workspace(baseline.orgA.id, "Drift Co", "Sakif");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const names = [1, 2, 3, 4, 5, 6, 7].map((n) => `Drift ${n}`);
  const river = await projectWithStages(ws, "Riverside", names, [{ acct: rafi.acct }]);
  const cases: [string, number, number, RegExp][] = [
    ["Drift 1", 10, 9, /text-emerald-700/],
    ["Drift 2", 10, 11, /text-emerald-700/],
    ["Drift 3", 10, 11.5, /text-red-700/],
    ["Drift 4", 10, 4.9, /text-amber-700/],
    ["Drift 5", 10, 5, /text-emerald-700/],
    ["Drift 6", 0, 3, /text-amber-700/],
  ];
  for (const [i, [stage, planned, logged]] of cases.entries()) {
    if (planned > 0) await plan(ws.ownerApi, rafi.acct.id, river.id, river.stages[stage]!, planned);
    await logTime(rafi.api, river.id, day(i), Math.round(logged * 3600), { stageId: river.stages[stage] });
  }
  const { page, ctx } = await openProject(browser, sajol.acct, "Riverside");
  await expect(bodyRows(page)).toHaveCount(6);
  for (const [stage, planned, logged, tone] of cases) {
    const row = bodyRows(page).filter({ has: page.getByRole("cell", { name: `Rafi · ${stage}`, exact: true }) });
    await expect(row, stage).toHaveCount(1);
    await expect(row.getByRole("cell").nth(1)).toHaveText(`${planned}h`);
    await expect(row.getByRole("cell").nth(2)).toHaveText(`${logged}h`);
    await expect(row.getByRole("cell").nth(2), `${stage} ${planned}/${logged}`).toHaveClass(tone);
  }
  await expect(page.getByRole("cell", { name: "Rafi · Drift 7", exact: true })).toHaveCount(0); // 0/0: no row
  const got = await json<Pvl>(await pvlOf(sajol.api, river.id), "plan vs logged");
  expect(got.rows.map((r) => r.stage)).toEqual(cases.map(([s]) => s));
  await ctx.close();
});

test("TC-149-07 Cross-organization project id", async ({ browser, baseline, caseDrift }) => {
  caseDrift("two throwaway workspaces: Org A (owner 'Sakif' as the admin, member 'Rafi' logged 6h on 'Riverside' in the week of 5 Oct) and Org B (owner 'Omar', member 'Zed' logged 30h on P2 'Hidden Plan' the same week). The heatmap is the Resourcing grid's Heatmap mode, whose cell titles carry the logged hours.");
  const A = await workspace(baseline.orgA.id, "Heat Tenant A Co", "Sakif");
  const rafi = await A.add("member", "Rafi");
  await setCapacity(A.ownerApi, rafi.acct.id, 40);
  const pa = await projectWithStages(A, "Riverside", ["Build"], [{ acct: rafi.acct }]);
  await logTime(rafi.api, pa.id, day(1), 6 * 3600, { stageId: pa.stages.Build });
  const B = await workspace(baseline.orgA.id, "Heat Tenant B Co", "Omar");
  const zed = await B.add("member", "Zed");
  const p2 = await projectWithStages(B, "Hidden Plan", ["Build"], [{ acct: zed.acct }]);
  for (const i of [1, 2, 3]) await logTime(zed.api, p2.id, day(i), 10 * 3600, { stageId: p2.stages.Build });

  const res = await pvlOf(A.ownerApi, p2.id);
  expect(res.status()).toBe(400);
  expect(await msg(res)).toBe("Project not found or archived");
  const text = await res.text();
  expect(text).not.toContain("Zed");
  expect(text).not.toContain("Hidden Plan");
  // control: Org B sees its own project, Org A its own
  expect((await json<Pvl>(await pvlOf(B.ownerApi, p2.id), "Org B plan vs logged")).rows.map((r) => `${r.name}|${r.logged}`)).toEqual(["Zed|30"]);
  expect((await json<Pvl>(await pvlOf(A.ownerApi, pa.id), "Org A plan vs logged")).rows.map((r) => `${r.name}|${r.logged}`)).toEqual(["Rafi|6"]);
  // step 2: Org A's board (the heatmap's source) carries only Org A hours
  const board = await boardOf(A.ownerApi);
  expect(JSON.stringify(board)).not.toContain(p2.id);
  expect(JSON.stringify(board)).not.toContain(zed.acct.id);
  expect(cellOf(board, rafi.acct.id).logged).toBe(6);
  const loggedCells = board.members.flatMap((m) => m.cells.filter((c) => c.logged > 0).map((c) => `${m.name}|${c.weekStart}|${c.logged}`));
  expect(loggedCells).toEqual([`Rafi|${WEEK5OCT_ISO}|6`]);

  const { page, ctx } = await signedInClock(browser, A.owner);
  await page.goto("/resourcing");
  await page.getByRole("button", { name: "Heatmap", exact: true }).click();
  const grid = page.getByRole("row").filter({ hasText: "Rafi" }).getByRole("button");
  await expect(grid).toHaveCount(12);
  await expect(grid.nth(2)).toHaveAttribute("title", "0h planned of 40h · 6h logged");
  const titles = await page.getByRole("table").getByRole("button").evaluateAll((els) => els.map((e) => e.getAttribute("title") ?? ""));
  expect(titles.filter((t) => / · 0h logged$/.test(t)).length).toBe(titles.length - 1); // every other cell reads 0h logged
  expect(titles.filter((t) => !/ · 0h logged$/.test(t))).toEqual(["0h planned of 40h · 6h logged"]);
  await ctx.close();
});
