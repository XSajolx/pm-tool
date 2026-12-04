import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ADMIN, json, logTime, msg, project, workspace } from "./helpers.js";
import { addHoliday, csvRows, decideLeave, personRow, requestLeave, setCapacity, signedInClock, utilOf } from "./helpers-11b.js";

const FROM = "2026-09-14";
const TO = "2026-09-20";
const MON = new Date("2026-09-14T00:00:00.000Z");
const at = (i: number, h = 9) => new Date(MON.getTime() + i * 86_400_000 + h * 3_600_000);

/** Owner 'Sakif' (capacity 0 so the team tiles equal Rafi's numbers) and member 'Rafi' (40h, Mon-Fri) with 17h billable + 3h non-billable in 14-18 Sep. */
async function arrange(orgAId: string, name: string) {
  const ws = await workspace(orgAId, name, "Sakif");
  const rafi = await ws.add("member", "Rafi");
  await setCapacity(ws.ownerApi, ws.owner.id, 0);
  await setCapacity(ws.ownerApi, rafi.acct.id, 40);
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  await logTime(rafi.api, p.id, at(0), 8 * 3600, { billable: true });
  await logTime(rafi.api, p.id, at(1), 9 * 3600, { billable: true });
  await logTime(rafi.api, p.id, at(2), 3 * 3600, { billable: false });
  return { ws, rafi, p };
}

async function openUtilization(browser: Parameters<typeof signedInClock>[0], acct: Parameters<typeof signedInClock>[1]) {
  const { page, ctx } = await signedInClock(browser, acct);
  await page.goto("/finance/reports?tab=utilization");
  await expect(page.getByTestId("utilization")).toBeVisible();
  const [fromInput, toInput] = [page.locator('input[type="date"]').first(), page.locator('input[type="date"]').nth(1)];
  await fromInput.fill(FROM);
  await toInput.fill(TO);
  await expect(fromInput).toHaveValue(FROM);
  return { page, ctx };
}

test("TC-142-01 Available hours for a full week with no time off", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sakif' (capacity set to 0 so the team tiles carry only Rafi's numbers) and member 'Rafi' (40h, Mon-Fri) with 17h billable and 3h non-billable logged 14-18 Sep 2026. 'Capacity hint 40h' is read as the Available-hours tile hint '40h capacity after holidays & leave'. 17/40*100 = 42.5, which the product rounds half up to 43 (Math.round).");
  const { ws, rafi } = await arrange(baseline.orgA.id, "Util Full Week Co");
  const { page, ctx } = await openUtilization(browser, ws.owner);
  const row = personRow(page, "Rafi");
  await expect(row).toHaveCount(1);
  await expect(row.getByRole("cell").nth(1)).toHaveText("40h"); // Available
  await expect(row.getByRole("cell").nth(2)).toHaveText("20h"); // Logged
  await expect(row.getByRole("cell").nth(3)).toHaveText("17h"); // Billable
  await expect(row).not.toContainText(/off/);
  await expect(row.getByRole("cell").nth(5)).toContainText("43%"); // billable utilization = round(17 / 40 * 100)
  await expect(page.getByTestId("utilization").getByText("40h capacity after holidays & leave", { exact: true })).toBeVisible();
  await expect(page.getByTestId("utilization").getByText("17h billable ÷ 40h available", { exact: true })).toBeVisible();
  // the report the page reads
  const u = await utilOf(ws.ownerApi, FROM, TO);
  const me = u.people.find((p) => p.userId === rafi.acct.id)!;
  expect(me).toMatchObject({ capacity: 40, holidayHours: 0, leaveHours: 0, available: 40, loggedHours: 20, billableHours: 17, billableUtilizationPct: Math.round((17 / 40) * 100) });
  await ctx.close();
});

test("TC-142-02 Company holiday reduces available hours", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace (Rafi 40h Mon-Fri, owner 'Sakif' at 0h); the holiday is added through the calendar API (Settings has no other effect). The label prints a typographic minus ('−8h off'); the case writes '-8h off'. The CSV is the one the Export CSV button downloads.");
  const { ws, rafi } = await arrange(baseline.orgA.id, "Util Holiday Co");
  // control: before the holiday the same range gives 40h and no label
  expect((await utilOf(ws.ownerApi, FROM, TO)).people.find((p) => p.userId === rafi.acct.id)).toMatchObject({ available: 40, holidayHours: 0 });
  await addHoliday(ws.ownerApi, "2026-09-16", "Founders day");
  const { page, ctx } = await openUtilization(browser, ws.owner);
  const row = personRow(page, "Rafi");
  await expect(row.getByRole("cell").nth(1)).toHaveText("32h");
  await expect(row.getByRole("cell").first()).toContainText("−8h off");
  const csv = await Promise.all([page.waitForEvent("download"), page.getByTestId("export-csv").click()]).then(async ([d]) => (await import("node:fs/promises")).readFile((await d.path())!, "utf8"));
  const rows = csvRows(csv);
  const head = rows[0]!;
  const line = rows.find((r) => r[0] === "Rafi")!;
  expect(line, "Rafi's CSV line").toBeTruthy();
  expect(line[head.indexOf("Holidays h")]).toBe("8");
  expect(line[head.indexOf("Leave h")]).toBe("0");
  expect(line[head.indexOf("Available h")]).toBe("32");
  await ctx.close();
});

test("TC-142-03 Approved leave reduces available; pending/rejected does not", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace (Rafi 40h Mon-Fri, owner 'Sakif' at 0h). Leave is requested by Rafi and decided by the owner through the leave API; step 3 'reject the pending request' is the owner's decision call, then the page is reloaded. The label prints a typographic minus ('−16h off').");
  const { ws, rafi } = await arrange(baseline.orgA.id, "Util Leave Co");
  const approved = await requestLeave(rafi.api, "2026-09-14", "2026-09-15", 8);
  await decideLeave(ws.ownerApi, approved.id, true);
  const pending = await requestLeave(rafi.api, "2026-09-17", "2026-09-17", 8);
  expect(pending.status).toBe("pending");
  const check = async (page: Awaited<ReturnType<typeof openUtilization>>["page"]) => {
    const row = personRow(page, "Rafi");
    await expect(row.getByRole("cell").nth(1)).toHaveText("24h");
    await expect(row.getByRole("cell").first()).toContainText("−16h off");
  };
  const { page, ctx } = await openUtilization(browser, ws.owner);
  await check(page);
  expect((await utilOf(ws.ownerApi, FROM, TO)).people.find((p) => p.userId === rafi.acct.id)).toMatchObject({ available: 24, leaveHours: 16, holidayHours: 0 });
  // step 3: reject the pending request and reload
  await decideLeave(ws.ownerApi, pending.id, false);
  await page.reload();
  await page.locator('input[type="date"]').first().fill(FROM);
  await page.locator('input[type="date"]').nth(1).fill(TO);
  await check(page);
  expect((await utilOf(ws.ownerApi, FROM, TO)).people.find((p) => p.userId === rafi.acct.id)).toMatchObject({ available: 24, leaveHours: 16 });
  // control: the pending day (17 Sep) is a working day, so approving it WOULD have lowered the figure
  const control = await requestLeave(rafi.api, "2026-09-17", "2026-09-17", 8);
  await decideLeave(ws.ownerApi, control.id, true);
  expect((await utilOf(ws.ownerApi, FROM, TO)).people.find((p) => p.userId === rafi.acct.id)).toMatchObject({ available: 16, leaveHours: 24 });
  await ctx.close();
});

test("TC-142-09 Member cannot view utilization (UI and API)", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace with a plain member 'Rafi' (the baseline Rafi is also a member; a throwaway keeps the baseline read-only and gives the control an owner); control: the owner reads the same report, and the read-back shows it unchanged.");
  const { ws, rafi } = await arrange(baseline.orgA.id, "Util RBAC Co");
  const before = await utilOf(ws.ownerApi, FROM, TO);
  const { page, ctx } = await signedInClock(browser, rafi.acct);
  await page.goto("/finance/reports?tab=utilization");
  await expect(page.getByText("Reports are for owners and admins.", { exact: true })).toBeVisible();
  await expect(page.getByTestId("utilization")).toHaveCount(0);
  await expect(page.getByTestId("reports-page")).toHaveCount(0);
  await expect(page.getByText("Team billable utilization")).toHaveCount(0);
  const denied = await rafi.api.get(`finance/reports/utilization?from=${FROM}&to=${TO}`);
  expect(denied.status()).toBe(403);
  expect(await msg(denied)).toBe(MESSAGE_403_ADMIN);
  expect(await denied.text()).not.toContain("Rafi");
  const csv403 = await rafi.api.get(`finance/reports/utilization.csv?from=${FROM}&to=${TO}`);
  expect(csv403.status()).toBe(403);
  expect(await csv403.text()).not.toContain("Capacity h");
  // control + read-back: the owner still sees the same report (200, same figures)
  const after = await utilOf(ws.ownerApi, FROM, TO);
  expect(after).toEqual(before);
  expect(after.people.find((p) => p.userId === rafi.acct.id)?.available).toBe(40);
  await ctx.close();
});

test("TC-142-10 Cross-organization isolation and deactivated members", async ({ browser, baseline, caseDrift }) => {
  caseDrift("two throwaway workspaces stand in for 'Org A (Dotbox)' and 'Org B': A has owner 'Sakif', active member 'Rafi' and member 'Old Staff' (logged 7h in September, then deactivated through the members API); B has owner 'Omar' and member 'Zed' (40h on 'Zed Secret'). Baseline personas are never deactivated. Period: September 2026.");
  const A = await workspace(baseline.orgA.id, "Util Tenant A Co", "Sakif");
  const rafi = await A.add("member", "Rafi");
  const old = await A.add("member", "Old Staff");
  await setCapacity(A.ownerApi, A.owner.id, 0);
  const pa = await project(A, "Alpha Work", [{ acct: rafi.acct }, { acct: old.acct }]);
  await logTime(rafi.api, pa.id, new Date("2026-09-08T09:00:00.000Z"), 12 * 3600, { billable: true });
  await logTime(old.api, pa.id, new Date("2026-09-09T09:00:00.000Z"), 7 * 3600, { billable: true });
  await json(await A.ownerApi.post(`members/${old.acct.id}/deactivate`, { data: {} }), "deactivate Old Staff");
  const B = await workspace(baseline.orgA.id, "Util Tenant B Co", "Omar");
  const zed = await B.add("member", "Zed");
  const pb = await project(B, "Zed Secret", [{ acct: zed.acct }]);
  await logTime(zed.api, pb.id, new Date("2026-09-08T09:00:00.000Z"), 40 * 3600, { billable: true });

  const { page, ctx } = await signedInClock(browser, A.owner);
  await page.goto("/finance/reports?tab=utilization");
  await page.locator('input[type="date"]').first().fill("2026-09-01");
  await page.locator('input[type="date"]').nth(1).fill("2026-09-30");
  const table = page.getByTestId("utilization");
  await expect(personRow(page, "Rafi")).toHaveCount(1);
  // rows: only the owner and Rafi (header row excluded)
  await expect(table.getByRole("row")).toHaveCount(1 + 2);
  await expect(personRow(page, "Sakif")).toHaveCount(1);
  for (const gone of ["Old Staff", "Zed", "Omar", "Zed Secret"]) await expect(table.getByText(gone)).toHaveCount(0);
  await expect(personRow(page, "Rafi").getByRole("cell").nth(2)).toHaveText("12h");
  // team totals: Rafi only (Old Staff 7h and Zed 40h are not in them)
  await expect(table.getByText("12h logged", { exact: true })).toBeVisible();
  const u = await utilOf(A.ownerApi, "2026-09-01", "2026-09-30");
  expect(u.people.map((p) => p.name).sort()).toEqual(["Rafi", "Sakif"]);
  expect(u.team).toMatchObject({ logged: 12, billable: 12 });
  // controls: the deactivated member's hours exist (Org A's own project history), and Org B's report holds Zed's 40h
  const mine = await A.ownerApi.get(`time/entries?userId=${old.acct.id}`);
  expect((await json<{ durationSeconds: number }[]>(mine, "Old Staff entries")).reduce((a, e) => a + e.durationSeconds, 0)).toBe(7 * 3600);
  const ub = await utilOf(B.ownerApi, "2026-09-01", "2026-09-30");
  expect(ub.people.find((p) => p.name === "Zed")).toMatchObject({ loggedHours: 40, billableHours: 40 });
  expect(ub.team.logged).toBe(40);
  await ctx.close();
});
