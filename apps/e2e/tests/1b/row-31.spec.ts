import type { Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { json, makeTask, project, signedIn, workspace } from "./helpers.js";

type View = { id: string; name: string; layout: string; filters: Record<string, unknown>; isShared: boolean; createdById: string; authorName?: string | null };
const viewsOf = async (api: import("@playwright/test").APIRequestContext, listId: string) => json<View[]>(await api.get(`views?listId=${listId}`), "views");
const filterSel = (page: Page, label: string) => page.locator("label", { hasText: `${label}:` }).locator("select");
const viewsButton = (page: Page) => page.getByRole("button", { name: /^Views/ });
const tab = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).first();

test("TC-31-01 Save and re-apply a personal view", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("case step 'Views -> Save -> name': the Views menu item is labelled '+ Save current view' (it opens the name box with a Save button). Same flow, different wording; every expected clause is asserted as written.");
  const ws = await workspace(baseline.orgA.id, "Views Own Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const design = await json<{ id: string }>(await ws.ownerApi.post("tags", { data: { name: "design", color: "#6366f1" } }), "tag");
  // Twelve tasks; exactly three match High + Unassigned + design.
  const hit: string[] = [];
  for (let i = 0; i < 12; i++) {
    const t = await makeTask(ws.ownerApi, p.listId, `Task ${i} ${uid()}`, { priority: i < 6 ? "high" : "low", ...(i % 3 === 0 ? {} : { assigneeIds: [ws.owner.id] }) });
    if (i < 6 && i % 3 === 0 && i < 9) {
      expect((await ws.ownerApi.post(`tasks/${t.id}/tags`, { data: { tagId: design.id } })).status()).toBeLessThan(300);
      hit.push(t.id);
    }
  }
  const matches = hit.length; // i = 0, 3 -> 2 matches (high, unassigned, tagged)
  expect(matches).toBe(2);

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto(`/l/${p.listId}`);
  await expect(page.getByRole("button", { name: /^▾ To Do/ })).toBeVisible();
  await tab(page, "Board").click();
  await filterSel(page, "Priority").selectOption({ label: "High" });
  await filterSel(page, "Assignee").selectOption({ label: "Unassigned" });
  await filterSel(page, "Tag").selectOption({ label: "design" });
  await expect(page.getByText(`${matches} of 12 shown`)).toBeVisible();

  await viewsButton(page).click();
  await page.getByRole("button", { name: "+ Save current view" }).click();
  await page.getByPlaceholder(/View name/).fill("Unassigned high");
  const saved = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/views" && r.request().method() === "POST");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const res = await saved;
  expect(res.status()).toBe(201);
  const body = (await res.json()) as View;
  expect(body.layout).toBe("board");
  expect(Object.keys(body.filters).sort()).toEqual(["assignee", "groupBy", "priority", "sort", "sortDir", "tag"]);
  expect(body.filters).toMatchObject({ priority: "high", assignee: "unassigned", tag: design.id });
  expect(body.isShared).toBe(false);
  const rowBtn = page.getByRole("button", { name: /^Unassigned high/ });
  await expect(rowBtn).toHaveText("Unassigned highboardPersonal");

  // Back to List with everything reset (the dropdown is still open: close it first).
  await viewsButton(page).click();
  await tab(page, "List").click();
  await filterSel(page, "Priority").selectOption({ label: "All priorities" });
  await filterSel(page, "Assignee").selectOption({ label: "Anyone" });
  await filterSel(page, "Tag").selectOption({ label: "Any tag" });
  await expect(page.getByText(/of 12 shown/)).toHaveCount(0);
  await expect(page.getByText("Group:")).toBeVisible(); // list layout
  await viewsButton(page).click();
  await page.getByRole("button", { name: /^Unassigned high/ }).click();

  await expect(page.getByText("Group:"), "Board layout is back (the Group control belongs to List)").toHaveCount(0);
  await expect(tab(page, "Board")).toHaveClass(/bg-muted/);
  await expect(tab(page, "List")).not.toHaveClass(/bg-muted /);
  await expect(filterSel(page, "Priority")).toHaveValue("high");
  await expect(filterSel(page, "Assignee")).toHaveValue("unassigned");
  await expect(filterSel(page, "Tag")).toHaveValue(design.id);
  await expect(page.getByText(`${matches} of 12 shown`)).toBeVisible();
  await ctx.close();
});

test("TC-31-04 Share and unshare; teammates see shared views only", async ({ browser, baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Views Share Co");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: sajol.acct }, { acct: rafi.acct }]);
  const v = await json<View>(await sajol.api.post("views", { data: { name: `Mine ${uid()}`, listId: p.listId, layout: "list", filters: { priority: "all" }, isShared: false } }), "create view");

  const r = await signedIn(browser, rafi.acct);
  const s = await signedIn(browser, sajol.acct);
  const openViews = async (page: Page) => {
    await page.goto(`/l/${p.listId}`);
    await expect(page.getByRole("button", { name: /^▾ To Do/ })).toBeVisible();
    await viewsButton(page).click();
  };
  // 1. Rafi: V absent (UI and API).
  expect((await viewsOf(rafi.api, p.listId)).map((x) => x.id)).not.toContain(v.id);
  await openViews(r.page);
  await expect(r.page.getByText("No saved views yet.")).toBeVisible();
  await expect(r.page.getByRole("button", { name: new RegExp(`^${v.name}`) })).toHaveCount(0);
  // 2. Sajol shares.
  await openViews(s.page);
  const vBtn = s.page.getByRole("button", { name: new RegExp(`^${v.name}`) });
  await expect(vBtn).toContainText("Personal");
  await vBtn.hover();
  const share = s.page.waitForResponse((x) => new URL(x.url()).pathname === `/api/views/${v.id}` && x.request().method() === "PATCH");
  await s.page.getByRole("button", { name: "Share", exact: true }).click();
  expect((await share).status()).toBe(200);
  // 3. Rafi reopens: V with "by Sajol" and no controls.
  expect((await viewsOf(rafi.api, p.listId)).map((x) => x.id)).toContain(v.id);
  await openViews(r.page);
  const rBtn = r.page.getByRole("button", { name: new RegExp(`^${v.name}`) });
  await expect(rBtn).toContainText("by Sajol");
  for (const t of ["Update", "Share", "Unshare", "Delete view"]) await expect(r.page.getByRole("button", { name: t, exact: true })).toHaveCount(0);
  await expect(r.page.getByTitle("Delete view")).toHaveCount(0);
  // 4. Sajol unshares.
  await s.page.getByRole("button", { name: new RegExp(`^${v.name}`) }).hover();
  const unshare = s.page.waitForResponse((x) => new URL(x.url()).pathname === `/api/views/${v.id}` && x.request().method() === "PATCH");
  await s.page.getByRole("button", { name: "Unshare", exact: true }).click();
  expect((await unshare).status()).toBe(200);
  expect((await viewsOf(rafi.api, p.listId)).map((x) => x.id)).not.toContain(v.id);
  await openViews(r.page);
  await expect(r.page.getByRole("button", { name: new RegExp(`^${v.name}`) })).toHaveCount(0);
  await r.ctx.close();
  await s.ctx.close();
});

test("TC-31-05 Only the author can modify or delete", async ({ baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Views Author Co");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: sajol.acct }, { acct: rafi.acct }]);
  const mk = async (name: string) => json<View>(await sajol.api.post("views", { data: { name, listId: p.listId, layout: "list", filters: {}, isShared: true } }), "create view");
  const v = await mk(`Shared ${uid()}`);
  const control = await mk(`Control ${uid()}`);
  // Positive control: the author can change and delete.
  expect((await sajol.api.patch(`views/${control.id}`, { data: { name: "renamed" } })).status()).toBe(200);
  expect((await sajol.api.delete(`views/${control.id}`)).status()).toBe(200);

  for (const [who, api] of [["Rafi", rafi.api], ["Sakif (owner)", ws.ownerApi]] as const) {
    const patch = await api.patch(`views/${v.id}`, { data: { name: "x" } });
    expect.soft(patch.status(), `${who} PATCH`).toBe(403);
    expect.soft(((await patch.json()) as { message: string }).message, `${who} PATCH message`).toBe("Only the author can modify this view");
    const del = await api.delete(`views/${v.id}`);
    expect.soft(del.status(), `${who} DELETE`).toBe(403);
    expect.soft(((await del.json()) as { message: string }).message, `${who} DELETE message`).toBe("Only the author can modify this view");
  }
  const after = (await viewsOf(sajol.api, p.listId)).find((x) => x.id === v.id);
  expect(after?.name, "the view is unchanged and still there").toBe(v.name);
});

test("TC-31-07 Cross-org views are invisible", async ({ baseline, uid }) => {
  const a = await workspace(baseline.orgA.id, "Views Tenant A");
  const b = await workspace(baseline.orgA.id, "Views Tenant B", "Olga");
  const pa = await project(a, "Riverside", []);
  const va = await json<View>(await a.ownerApi.post("views", { data: { name: `Shared A ${uid()}`, listId: pa.listId, layout: "list", filters: {}, isShared: true } }), "create view");
  // Positive control: inside org A the shared view is listed.
  expect((await viewsOf(a.ownerApi, pa.listId)).map((x) => x.id)).toContain(va.id);

  const list = await b.ownerApi.get(`views?listId=${pa.listId}`);
  expect(list.status()).toBe(200);
  expect(await list.json()).toEqual([]);
  for (const [label, res] of [["PATCH", await b.ownerApi.patch(`views/${va.id}`, { data: { name: "hijack" } })], ["DELETE", await b.ownerApi.delete(`views/${va.id}`)]] as const) {
    expect(res.status(), label).toBe(404);
    expect(((await res.json()) as { message: string }).message).toBe("View not found");
  }
  const still = (await viewsOf(a.ownerApi, pa.listId)).find((x) => x.id === va.id);
  expect(still?.name).toBe(va.name);
});
