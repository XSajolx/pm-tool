import type { Page } from "@playwright/test";
import { test, expect as baseExpect } from "../../src/fixtures.js";

// These specs run beside the whole suite on 4 workers; the app can be slow to settle, so web-first assertions get 30 s (the first visit to a route can trigger a Vite dependency re-optimisation and page reload).
const expect = baseExpect.configure({ timeout: 30_000 });
test.describe.configure({ timeout: 90_000 });
import { addMembership, logTime, signedInAt } from "./c-helpers.js";
import { json, makeTask, path, project, withSql, workspace } from "./helpers.js";

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const dur = (t: string) => {
  const h = /(\d+)h/.exec(t)?.[1];
  const m = /(\d+)m/.exec(t)?.[1];
  return (h ? Number(h) * 3600 : 0) + (m ? Number(m) * 60 : 0);
};
const fmt = (seconds: number) => {
  const mins = Math.round(seconds / 60);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return !h ? `${m}m` : m ? `${h}h ${m}m` : `${h}h`;
};
const rowsOf = (page: Page) => page.locator("tbody tr");
const header = (page: Page) => page.locator("span.text-xs", { hasText: /projects? ·/ }).first();
const status = (page: Page, v: string) => page.getByLabel("Status", { exact: true }).selectOption(v);
const gotoOverview = async (page: Page) => {
  const r = page.waitForResponse(path("projects", "GET"));
  await page.getByRole("link", { name: "Overview", exact: true }).click();
  await r;
};

test("TC-100-01 Overview loads with defaults and header totals reconcile", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Over Co");
  const proj: { id: string; listId: string }[] = [];
  for (let i = 1; i <= 8; i++) proj.push(await project(ws, `Active ${String(i).padStart(2, "0")}`));
  const hold = await project(ws, "On hold P");
  const comp = await project(ws, "Completed P");
  const arch = await project(ws, "Archived P");
  await json(await ws.ownerApi.patch(`projects/${hold.id}`, { data: { status: "on_hold" } }), "hold");
  await json(await ws.ownerApi.patch(`projects/${comp.id}`, { data: { status: "completed" } }), "completed");
  await json(await ws.ownerApi.patch(`projects/${arch.id}`, { data: { status: "archived" } }), "archived");
  // known task / time data
  let open = 0;
  let overdue = 0;
  for (const [i, p] of proj.entries()) {
    for (let k = 0; k <= i % 3; k++) { await makeTask(ws.ownerApi, p.listId, `T${i}-${k}`, k === 1 ? { dueDate: daysAgo(3) } : {}); open++; if (k === 1) overdue++; }
  }
  await makeTask(ws.ownerApi, hold.listId, "held task"); // not in the Active view
  await logTime(ws.ownerApi, proj[0]!.id, new Date(Date.now() - 120_000), 5400); // 1h 30m this week
  await logTime(ws.ownerApi, proj[3]!.id, new Date(Date.now() - 240_000), 2700); // 45m

  const { page, ctx } = await signedInAt(browser, ws.owner);
  await gotoOverview(page);
  await expect(page.getByLabel("Status", { exact: true })).toHaveValue("active");
  await expect(page.getByRole("button", { name: "Project ↑" })).toBeVisible();
  await expect(rowsOf(page)).toHaveCount(8);
  await expect(page.getByRole("button", { name: "Reset" })).toHaveCount(0);
  // sum the columns (Open = 5th, Overdue = 6th, This week = 7th cell)
  let sOpen = 0, sOver = 0, sWeek = 0;
  for (const tr of await rowsOf(page).all()) {
    const c = await tr.locator("td").allInnerTexts();
    sOpen += Number(c[4]);
    sOver += c[5]!.trim() === "–" ? 0 : Number(c[5]);
    sWeek += c[6]!.trim() === "–" ? 0 : dur(c[6]!);
  }
  expect({ sOpen, sOver, sWeek }).toEqual({ sOpen: open, sOver: overdue, sWeek: 8100 });
  await expect(header(page)).toHaveText(`8 projects · ${sOpen} open · ${sOver} overdue · ${fmt(sWeek)} this week`);
  await ctx.close();
});

test("TC-100-06 Archived and trashed projects excluded unless the status filter asks for archived", async ({ browser, baseline, finding, caseDrift }) => {
  finding("With Status = All statuses the Overview lists the trashed project Y (status active, archivedAt set) next to X: the page asks GET /projects?archived=true, which returns every row incl. archivedAt-set ones, and the page filters only on status. The case says Y must NOT appear in All (it also leaks into the CSV export).");
  caseDrift("the case says X is 'status archived (archivedAt null)'; the API stamps archivedAt when status becomes archived, so archivedAt is cleared on X by an arrangement UPDATE to reach the stated precondition.");
  const ws = await workspace(baseline.orgA.id, "Over Arch Co");
  await project(ws, "Plain active");
  const x = await project(ws, "Project X archived");
  const y = await project(ws, "Project Y trashed");
  await json(await ws.ownerApi.patch(`projects/${x.id}`, { data: { status: "archived" } }), "archive X");
  // ARRANGEMENT: precondition "status archived, archivedAt null" cannot be produced through the API (PATCH stamps archivedAt)
  await withSql((sql) => sql`update projects set archived_at = null where id = ${x.id}`);
  await json(await ws.ownerApi.post(`projects/${y.id}/trash`), "trash Y");

  const { page, ctx } = await signedInAt(browser, ws.owner);
  await gotoOverview(page);
  const names = async () => (await page.locator("tbody tr td:first-child a").allInnerTexts()).map((t) => t.trim());
  await expect(rowsOf(page).first()).toBeVisible();
  // 1 Active
  expect(await names()).toEqual(["Plain active"]);
  expect(await names()).not.toContain("Project X archived");
  expect(await names()).not.toContain("Project Y trashed");
  // 2 Archived
  let r = page.waitForResponse((x2) => path("projects", "GET")(x2) && x2.url().includes("archived=true"));
  await status(page, "archived");
  await r;
  await expect(page.locator("tbody").getByText("Project X archived")).toBeVisible();
  expect.soft(await names(), "step 2").not.toContain("Project Y trashed");
  // 3 All statuses
  await status(page, "all");
  await expect(page.locator("tbody").getByText("Project X archived")).toBeVisible();
  await expect(page.locator("tbody").getByText("Plain active")).toBeVisible();
  // 4 compare with Trash: Y is there (the control), X is not
  const trash = await json<{ id: string }[]>(await ws.ownerApi.get("trash"), "trash");
  expect(trash.map((t) => t.id)).toContain(y.id);
  expect(trash.map((t) => t.id)).not.toContain(x.id);
  expect.soft(await names(), "step 3: trashed project must not leak into All").not.toContain("Project Y trashed");
  await ctx.close();
});

test("TC-100-09 Members and guests see only their projects; internal time codes hidden", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Over Rbac Co");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: nadia.acct, role: "viewer" }]);
  await project(ws, "Acme Site", [{ acct: rafi.acct }]);
  await project(ws, "Harbour", []);
  // the internal time codes (Admin, ...) exist in every workspace (control for "internal project exists")
  const codes = await json<{ id: string; name: string }[]>(await ws.ownerApi.get("time/codes"), "codes");
  expect(codes.length).toBeGreaterThan(0);

  const check = async (acct: typeof rafi.acct, expected: string[], who: string) => {
    const { page, ctx } = await signedInAt(browser, acct);
    const r = page.waitForResponse((x) => path("projects", "GET")(x) && x.url().includes("archived=true"));
    await page.goto("/overview");
    await status(page, "all");
    const res = await r;
    const body = (await res.json()) as { name: string; kind: string }[];
    expect(body.map((p) => p.name).sort(), `${who} API`).toEqual([...expected].sort());
    expect(body.every((p) => p.kind !== "internal")).toBe(true);
    const names = (await page.locator("tbody tr td:first-child a").allInnerTexts()).map((t) => t.trim()).sort();
    expect(names, `${who} rows`).toEqual([...expected].sort());
    await expect(header(page)).toContainText(`${expected.length} project${expected.length === 1 ? "" : "s"} ·`);
    await ctx.close();
  };
  await check(rafi.acct, ["Acme Site", "Riverside"], "Rafi");
  await check(nadia.acct, ["Riverside"], "Nadia");
  // admin control: sees all three
  const owner = await json<{ name: string }[]>(await ws.ownerApi.get("projects"), "owner projects");
  expect(owner.map((p) => p.name).sort()).toEqual(["Acme Site", "Harbour", "Riverside"]);
});

test("TC-100-10 Cross-organization data never appears; saved filters cannot leak data", async ({ browser, baseline }) => {
  const a = await workspace(baseline.orgA.id, "Over Tenant A");
  const b = await workspace(baseline.orgA.id, "Over Tenant B");
  const u = await b.add("member", "Ula");
  await project(a, "A Project");
  await project(b, "B Project Led", [{ acct: u.acct }], { leadId: u.acct.id });
  await addMembership(b.orgId, a.owner.id, "admin"); // the same user is in both workspaces

  const { page, ctx } = await signedInAt(browser, a.owner);
  // save the filter by editing localStorage (as the case says), leadId = U (an Org B user)
  await page.evaluate(
    ([uid, lead]) => {
      const f = { status: "active", leadId: lead, stage: "", overdueOnly: false, q: "", sort: "name", dir: "asc" };
      localStorage.setItem(`overview-filters:${uid}`, JSON.stringify([{ id: "x1", name: "Lead U", filters: f }]));
    },
    [a.owner.id, u.acct.id] as const,
  );
  // switch to Org B and back to Org A through the workspace menu
  await page.reload();
  const switchTo = async (name: string) => {
    await page.locator("aside button").first().click();
    await page.locator("aside div.absolute button").filter({ hasText: name }).click();
  };
  await switchTo("Over Tenant B");
  await expect(page.locator("aside button").first()).toContainText("Over Tenant B");
  await switchTo("Over Tenant A");
  await expect(page.locator("aside button").first()).toContainText("Over Tenant A");
  // only requests made as Org A count: a request still in flight from the moment the page was on Org B is not "Org A data"
  const seen: string[] = [];
  page.on("response", async (r) => {
    const p = new URL(r.url()).pathname;
    if (r.request().method() === "GET" && (p === "/api/projects" || p === "/api/members") && r.request().headers()["x-org-id"] === a.orgId) seen.push(await r.text().catch(() => ""));
  });
  await gotoOverview(page);
  await expect(rowsOf(page).first()).toBeVisible(); // control: unfiltered, Org A's project is listed
  await expect(page.locator("tbody").getByText("A Project", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Lead U", exact: true }).click();
  await expect(page.getByText("No projects match these filters.")).toBeVisible();
  await expect(page.locator("main, body").getByText("B Project Led")).toHaveCount(0);
  await expect.poll(() => seen.length).toBeGreaterThan(0); // control: Org A responses were captured (the listener reads bodies asynchronously)
  for (const body of seen) { expect(body).not.toContain("B Project Led"); expect(body).not.toContain("Ula"); }
  const saved = await page.evaluate((uid) => localStorage.getItem(`overview-filters:${uid}`), a.owner.id);
  expect(saved).not.toContain("B Project Led");
  expect(saved).not.toContain("A Project");
  await ctx.close();
});
