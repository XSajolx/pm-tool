import { test, expect } from "../../src/fixtures.js";
import { inboxOf, withSql, workspace } from "./helpers.js";
import { WEEK5OCT_ISO, addHoliday, boardOf, cellOf, overAllocCards, plan, projectWithStages, setCapacity, setStageHours, signedInClock } from "./helpers-11b.js";
import type { Locator, Page } from "@playwright/test";

const rafiRow = (page: Page) => page.getByRole("row").filter({ hasText: "Rafi" });
const oct5Cell = (page: Page) => rafiRow(page).getByRole("button").nth(2);
const TITLE = "Rafi is over-allocated the week of 2026-10-05: 45h planned, 32h available";

/** Owner 'Sakif', admins 'Sajol' and 'Mina', member 'Rafi' (40h, available 32h in the week of 5 Oct: holiday Wed 7 Oct); Riverside (Build) and Seoul Launch (Discovery). */
async function arrange(orgAId: string, name: string) {
  const ws = await workspace(orgAId, name, "Sakif");
  const sajol = await ws.add("admin", "Sajol");
  const mina = await ws.add("admin", "Mina");
  const rafi = await ws.add("member", "Rafi");
  await setCapacity(ws.ownerApi, rafi.acct.id, 40);
  await addHoliday(ws.ownerApi, "2026-10-07", "Founders day");
  const river = await projectWithStages(ws, "Riverside", ["Build"]);
  const seoul = await projectWithStages(ws, "Seoul Launch", ["Discovery"]);
  const admins = [{ who: "Sakif", api: ws.ownerApi }, { who: "Sajol", api: sajol.api }, { who: "Mina", api: mina.api }];
  return { ws, sajol, mina, rafi, river, seoul, admins };
}

async function openCell(page: Page) {
  await oct5Cell(page).click();
  const dialog = page.getByTestId("allocation-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}
const saveAndClose = async (dialog: Locator) => {
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
};
const counts = async (admins: { who: string; api: Parameters<typeof overAllocCards>[0] }[], rafiId: string) => Object.fromEntries(await Promise.all(admins.map(async (a) => [a.who, (await overAllocCards(a.api, rafiId)).length])));

test("TC-148-01 Overbooking warns in the dialog and alerts admins once", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sakif', admins 'Sajol' and 'Mina', member 'Rafi'); the clock is pinned to Mon 21 Sep 2026 so 5 Oct is the third column. The footer reads 'Planned' and '45h / 32h — over what they have' in two spans. Cell and footer 'red' = the red classes of the product.");
  const { ws, sajol, rafi, river, seoul, admins } = await arrange(baseline.orgA.id, "Over Alloc Co");
  expect(cellOf(await boardOf(ws.ownerApi), rafi.acct.id)).toMatchObject({ available: 32, allocated: 0, over: false });
  expect(await counts(admins, rafi.acct.id)).toEqual({ Sakif: 0, Sajol: 0, Mina: 0 });
  expect((await overAllocCards(rafi.api, rafi.acct.id)).length).toBe(0);

  const { page, ctx } = await signedInClock(browser, sajol.acct);
  await page.goto("/resourcing");
  await expect(page.getByRole("columnheader", { name: "Oct 5" })).toBeVisible();
  const dialog = await openCell(page);
  await setStageHours(dialog, "Riverside", "Build", 30);
  await setStageHours(dialog, "Seoul Launch", "Discovery", 15);
  const footer = dialog.getByText("Planned", { exact: true }).locator("..");
  await expect(footer).toContainText("45h / 32h — over what they have");
  await expect(footer).toHaveClass(/bg-red-50/);
  await expect(dialog.getByText("Saving this sends the project managers one over-allocation alert for this week (row 148).")).toBeVisible();
  await saveAndClose(dialog);
  await expect(oct5Cell(page)).toHaveClass(/bg-red-50/);
  await expect(oct5Cell(page)).toHaveAttribute("data-over", "true");
  await expect(page.getByTestId("over-count")).toHaveText("1 over-allocated week");
  // inboxes: exactly one alert each for Sakif, Sajol, Mina; none for Rafi
  expect(await counts(admins, rafi.acct.id)).toEqual({ Sakif: 1, Sajol: 1, Mina: 1 });
  for (const a of admins) expect((await overAllocCards(a.api, rafi.acct.id))[0]!.title).toBe(TITLE);
  expect((await overAllocCards(rafi.api, rafi.acct.id)).length).toBe(0);
  const all = await Promise.all([...admins.map((a) => a.api), rafi.api].map(async (api) => (await inboxOf(api)).filter((n) => n.title.includes("over-allocated"))));
  expect(all.map((l) => l.length)).toEqual([1, 1, 1, 0]);
  const c = cellOf(await boardOf(ws.ownerApi), rafi.acct.id);
  expect(c).toMatchObject({ allocated: 45, available: 32, over: true });
  expect(c.byStage[river.id]).toEqual({ [river.stages.Build!]: 30 });
  expect(c.byStage[seoul.id]).toEqual({ [seoul.stages.Discovery!]: 15 });
  await ctx.close();
});

test("TC-148-02 Editing the same week again never repeats the alert", async ({ browser, baseline, caseDrift }) => {
  caseDrift("TC-148-01's state is arranged through the API in a throwaway workspace (Build 30 + Discovery 15 = 45h, one alert per admin) before the UI steps. The reminders ledger is read from the table (see the DB read comment).");
  const { ws, sajol, mina, rafi, river, seoul, admins } = await arrange(baseline.orgA.id, "Over Alloc Repeat Co");
  await plan(ws.ownerApi, rafi.acct.id, river.id, river.stages.Build!, 30);
  await plan(ws.ownerApi, rafi.acct.id, seoul.id, seoul.stages.Discovery!, 15);
  expect(await counts(admins, rafi.acct.id)).toEqual({ Sakif: 1, Sajol: 1, Mina: 1 });

  const { page, ctx } = await signedInClock(browser, sajol.acct);
  await page.goto("/resourcing");
  await expect(page.getByRole("columnheader", { name: "Oct 5" })).toBeVisible();
  const edit = async (build: number, total: number, red: boolean) => {
    const dialog = await openCell(page);
    await setStageHours(dialog, "Riverside", "Build", build);
    await saveAndClose(dialog);
    await expect.poll(async () => cellOf(await boardOf(ws.ownerApi), rafi.acct.id).allocated).toBe(total);
    expect(cellOf(await boardOf(ws.ownerApi), rafi.acct.id).byStage[river.id]).toEqual({ [river.stages.Build!]: build });
    if (red) await expect(oct5Cell(page)).toHaveClass(/bg-red-50/);
    else await expect(oct5Cell(page)).not.toHaveClass(/bg-red-50/);
    expect(await counts(admins, rafi.acct.id)).toEqual({ Sakif: 1, Sajol: 1, Mina: 1 });
  };
  await edit(35, 50, true);
  await edit(10, 25, false); // under what they have: no alert and the red is gone
  await expect(oct5Cell(page)).toContainText("25h / 32h");
  await edit(40, 55, true);
  // the ledger: one reminders row per admin for (Rafi, 2026-10-05, over_alloc)
  // DB READ: the case names the reminders table and its unique key (reminders_once_uq); no API lists reminder rows.
  const rows = await withSql((sql) => sql<{ receiver_id: string; due_at: Date }[]>`select receiver_id, due_at from reminders where organization_id = ${ws.orgId} and entity_id = ${rafi.acct.id} and kind = 'over_alloc'`);
  expect(rows.map((r) => r.receiver_id).sort()).toEqual([ws.owner.id, sajol.acct.id, mina.acct.id].sort());
  for (const r of rows) expect(r.due_at.toISOString()).toBe(WEEK5OCT_ISO);
  await ctx.close();
});

test("TC-148-07 Alerts never cross organizations", async ({ baseline, caseDrift }) => {
  caseDrift("two throwaway workspaces: Org A (owner 'Sakif', admin 'Sajol', member 'Rafi') and Org B (owner 'Omar', admin 'Bea'; neither belongs to Org A). The over-allocation is made through the allocation API (the dialog's own call). Reminder rows are read from the table (the case names the reminders table; no API lists them).");
  const A = await workspace(baseline.orgA.id, "Alert Tenant A Co", "Sakif");
  const sajol = await A.add("admin", "Sajol");
  const rafi = await A.add("member", "Rafi");
  await setCapacity(A.ownerApi, rafi.acct.id, 40);
  const pa = await projectWithStages(A, "Riverside", ["Build"]);
  const B = await workspace(baseline.orgA.id, "Alert Tenant B Co", "Omar");
  const bea = await B.add("admin", "Bea");
  await projectWithStages(B, "Beta Work", ["Build"]);
  const inbox = async (api: Parameters<typeof overAllocCards>[0]) => (await inboxOf(api)).length;
  const bBefore = [await inbox(B.ownerApi), await inbox(bea.api)];

  await plan(sajol.api, rafi.acct.id, pa.id, pa.stages.Build!, 50); // 50h > 40h available
  // Org A's owner and admin got the alert (positive control)
  expect((await overAllocCards(A.ownerApi, rafi.acct.id)).length).toBe(1);
  expect((await overAllocCards(sajol.api, rafi.acct.id)).length).toBe(1);
  // Org B's admins hold nothing new
  expect([await inbox(B.ownerApi), await inbox(bea.api)]).toEqual(bBefore);
  expect((await overAllocCards(B.ownerApi, rafi.acct.id)).length).toBe(0);
  expect((await overAllocCards(bea.api, rafi.acct.id)).length).toBe(0);
  // ledger: only Org A's owner/admin rows, all with organizationId = Org A; none in Org B
  const rows = await withSql((sql) => sql<{ organization_id: string; receiver_id: string }[]>`select organization_id, receiver_id from reminders where entity_id = ${rafi.acct.id} and kind = 'over_alloc'`);
  expect(rows.map((r) => r.organization_id)).toEqual([A.orgId, A.orgId]);
  expect(rows.map((r) => r.receiver_id).sort()).toEqual([A.owner.id, sajol.acct.id].sort());
  const bRows = await withSql((sql) => sql<{ n: number }[]>`select count(*)::int as n from reminders where organization_id = ${B.orgId} and kind = 'over_alloc'`);
  expect(bRows[0]!.n).toBe(0);
});
