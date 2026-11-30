import { test, expect } from "../../src/fixtures.js";
import { WEB_URL } from "../../src/stack-env.js";
import { openSettingsSection, uiSignIn } from "./auth-helpers.js";
import { json, makeSpace, makeTask, path, workspace } from "./b-helpers.js";

type Status = { id: string; name: string; category: string; position: number; color: string };
const statusesOf = async (api: Awaited<ReturnType<typeof workspace>>["ownerApi"], spaceId: string) => json<Status[]>(await api.get(`spaces/${spaceId}/statuses`), "statuses");
const NOTICE = "You can view these settings. Only owners and admins can change them.";

test("TC-107-01 Create a status in the selected space", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Status Co");
  const sajol = await ws.add("admin", "Sajol");
  const dotbox = await makeSpace(ws.ownerApi, "Dotbox");
  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, sajol.acct.email, sajol.acct.password);
  await openSettingsSection(page, "Task statuses");
  await page.locator("select.ml-auto").selectOption({ label: "Dotbox" }); // the space picker in the Settings header (the sidebar has its own selects)
  await expect(page.locator("input[placeholder='New status name…']")).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete", exact: true })).toHaveCount(4); // the four defaults loaded

  const input = page.getByPlaceholder("New status name…");
  await input.fill("Blocked");
  const created = page.waitForResponse(path(`spaces/${dotbox.id}/statuses`, "POST"));
  await page.getByRole("button", { name: "Add status" }).click();
  const res = await created;
  expect(res.status()).toBe(201);
  const body = (await res.json()) as Status;
  expect(body).toMatchObject({ name: "Blocked", category: "active", position: 5 });
  // Next palette colour: the 5th entry of the page's STATUS_COLORS ring (4 existing statuses -> index 4).
  expect(body.color).toBe("#8b5cf6");

  await expect(page.getByRole("button", { name: "Delete", exact: true })).toHaveCount(5);
  await expect(input).toHaveValue("");
  const last = (await statusesOf(ws.ownerApi, dotbox.id)).at(-1)!;
  expect(last).toMatchObject({ name: "Blocked", position: 5 });
  // The new row is the last one on the page.
  await expect(page.locator("input:not([type=color]):not([placeholder])").last()).toHaveValue("Blocked");

  // The space's Board view shows the new column.
  await page.goto(`/l/${dotbox.firstListId}`);
  await page.getByRole("button", { name: "Board", exact: true }).click();
  await expect(page.getByText("Blocked", { exact: true })).toBeVisible();
  for (const n of ["To Do", "In Progress", "In Review", "Done"]) await expect(page.getByText(n, { exact: true }).first()).toBeVisible();
  await ctx.close();
});

async function inReviewSetup(orgAId: string, name: string) {
  const ws = await workspace(orgAId, name);
  const sajol = await ws.add("admin", "Sajol");
  const space = await makeSpace(ws.ownerApi, "Dotbox");
  const sts = await statusesOf(ws.ownerApi, space.id);
  const inReview = sts.find((s) => s.name === "In Review")!;
  const inProgress = sts.find((s) => s.name === "In Progress")!;
  const tasks = [];
  for (const t of ["T1", "T2", "T3"]) tasks.push(await makeTask(ws.ownerApi, space.firstListId, `Review ${t}`, { statusId: inReview.id }));
  return { ws, sajol, space, inReview, inProgress, tasks };
}

test("TC-107-04 Delete an in-use status with reassignment", async ({ browser, baseline }) => {
  const s = await inReviewSetup(baseline.orgA.id, "Delete Status Co");
  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, s.sajol.acct.email, s.sajol.acct.password);
  await openSettingsSection(page, "Task statuses");
  await expect(page.getByRole("button", { name: "Delete", exact: true })).toHaveCount(4);
  await page.getByRole("button", { name: "Delete", exact: true }).nth(2).click(); // To Do, In Progress, In Review, Done
  const dialog = page.locator("div.fixed", { has: page.getByRole("heading", { name: "Delete “In Review”?" }) });
  await expect(dialog).toBeVisible();
  await dialog.locator("select").selectOption({ label: "In Progress" });
  const del = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/statuses/${s.inReview.id}` && r.request().method() === "DELETE");
  await dialog.getByRole("button", { name: "Delete status" }).click();
  const res = await del;
  expect(res.status()).toBe(200);
  expect(new URL(res.url()).searchParams.get("reassignTo")).toBe(s.inProgress.id);
  expect(await res.json()).toMatchObject({ deleted: true, movedTasks: 3 });
  await expect(dialog).toHaveCount(0);

  const tasks = await json<{ id: string; statusId: string }[]>(await s.ws.ownerApi.get(`tasks?listId=${s.space.firstListId}`));
  for (const t of s.tasks) expect(tasks.find((x) => x.id === t.id)?.statusId, t.id).toBe(s.inProgress.id);
  expect((await statusesOf(s.ws.ownerApi, s.space.id)).map((x) => x.name)).toEqual(["To Do", "In Progress", "Done"]);
  await expect(page.getByRole("button", { name: "Delete", exact: true })).toHaveCount(3); // statuses refetched
  await ctx.close();
});

test("TC-107-05 Delete an in-use status without picking a target", async ({ browser, baseline }) => {
  const s = await inReviewSetup(baseline.orgA.id, "No Target Co");
  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, s.sajol.acct.email, s.sajol.acct.password);
  await openSettingsSection(page, "Task statuses");
  await page.getByRole("button", { name: "Delete", exact: true }).nth(2).click();
  const dialog = page.locator("div.fixed", { has: page.getByRole("heading", { name: "Delete “In Review”?" }) });
  const del = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/statuses/${s.inReview.id}` && r.request().method() === "DELETE");
  await dialog.getByRole("button", { name: "Delete status" }).click();
  const res = await del;
  expect(res.status()).toBe(400);
  expect(((await res.json()) as { message: string }).message).toBe("Tasks use this status — pick another status to move them to");
  const banner = page.locator("div.border-red-200", { hasText: "Tasks use this status — pick another status to move them to" });
  await expect(banner).toBeVisible();
  await expect(banner.getByRole("button", { name: "✕" })).toBeVisible();
  // Unchanged.
  expect((await statusesOf(s.ws.ownerApi, s.space.id)).map((x) => x.name)).toEqual(["To Do", "In Progress", "In Review", "Done"]);
  const tasks = await json<{ id: string; statusId: string }[]>(await s.ws.ownerApi.get(`tasks?listId=${s.space.firstListId}`));
  for (const t of s.tasks) expect(tasks.find((x) => x.id === t.id)?.statusId).toBe(s.inReview.id);
  // Control: the same delete WITH a target succeeds (the 400 above is about the missing target, not a broken route).
  expect((await s.sajol.api.delete(`statuses/${s.inReview.id}?reassignTo=${s.inProgress.id}`)).status()).toBe(200);
  await ctx.close();
});

test("TC-107-07 Member cannot mutate statuses or priorities", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Status RBAC Co");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const space = await makeSpace(ws.ownerApi, "Dotbox");
  const sts = await statusesOf(ws.ownerApi, space.id);
  // Positive control: the admin's mutations of the same kinds work.
  expect((await sajol.api.post(`spaces/${space.id}/statuses`, { data: { name: "Control" } })).status()).toBeLessThan(300);
  expect((await sajol.api.patch("branding/priorities", { data: { low: { label: "Someday", color: "slate" } } })).status()).toBe(200);
  const before = await statusesOf(ws.ownerApi, space.id);

  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, rafi.acct.email, rafi.acct.password);
  await openSettingsSection(page, "Task statuses");
  await expect(page.getByText(NOTICE)).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete", exact: true }).first()).toBeDisabled();
  await expect(page.getByPlaceholder("New status name…")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add status" })).toHaveCount(0);
  const settings = page.locator("div.max-w-3xl");
  const rows = settings.locator("div.overflow-hidden");
  const cats = rows.locator("select");
  expect(await cats.count()).toBeGreaterThan(0);
  for (const sel of await cats.all()) await expect(sel).toBeDisabled();
  const names = rows.locator("input:not([type=color])");
  expect(await names.count()).toBeGreaterThan(0);
  for (const i of await names.all()) await expect(i).toBeDisabled();

  await openSettingsSection(page, "Priorities");
  await expect(page.getByText(NOTICE)).toBeVisible();
  for (const p of ["urgent", "high", "normal", "low"]) await expect(page.getByLabel(`${p} label`)).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reset to defaults" })).toHaveCount(0);

  const r = rafi.api;
  const calls = [
    await r.post(`spaces/${space.id}/statuses`, { data: { name: "Nope" } }),
    await r.patch(`statuses/${sts[0]!.id}`, { data: { name: "Hacked" } }),
    await r.put(`spaces/${space.id}/statuses/order`, { data: { ids: sts.map((x) => x.id).reverse() } }),
    await r.delete(`statuses/${sts[0]!.id}`),
    await r.patch("branding/priorities", { data: { urgent: { label: "Hacked", color: "red" } } }),
  ];
  for (const c of calls) {
    expect(c.status(), `${c.url()}`).toBe(403);
    expect((await c.json()).message).toBe("Requires role: owner or admin");
  }
  // Reads still 200, and nothing changed.
  expect((await r.get(`spaces/${space.id}/statuses`)).status()).toBe(200);
  expect((await r.get("branding/priorities")).status()).toBe(200);
  expect((await r.get("branding")).status()).toBe(200);
  expect(await statusesOf(ws.ownerApi, space.id)).toEqual(before);
  expect(((await (await ws.ownerApi.get("branding/priorities")).json()) as { urgent?: unknown }).urgent).toBeUndefined();
  await ctx.close();
});

test("TC-107-08 Status ids from another organisation are rejected", async ({ baseline }) => {
  // "Org A" and "Org B" are two throwaway workspaces.
  const a = await workspace(baseline.orgA.id, "Status Org A");
  const b = await workspace(baseline.orgA.id, "Status Org B");
  const adminA = await a.add("admin", "Admin A");
  const spA = await makeSpace(a.ownerApi, "SP_A");
  const spB = await makeSpace(b.ownerApi, "SP_B");
  const stA = await statusesOf(a.ownerApi, spA.id);
  const stB = await statusesOf(b.ownerApi, spB.id);
  const sB = stB[0]!;
  // Positive control: the same calls on A's own status work.
  const own = await adminA.api.patch(`statuses/${stA[0]!.id}`, { data: { name: "Own rename" } });
  expect(own.status()).toBe(200);

  const patch = await adminA.api.patch(`statuses/${sB.id}`, { data: { name: "Hacked" } });
  expect(patch.status()).toBe(404);
  expect((await patch.json()).message).toBe("Status not found");
  const del = await adminA.api.delete(`statuses/${sB.id}`);
  expect(del.status()).toBe(404);
  expect((await del.json()).message).toBe("Status not found");
  const reversed = [...stA].reverse().map((x) => x.id);
  const order = await adminA.api.put(`spaces/${spA.id}/statuses/order`, { data: { ids: [sB.id, ...reversed] } });
  expect(order.status()).toBeLessThan(300);
  // B's row did not move or change.
  const stBAfter = await statusesOf(b.ownerApi, spB.id);
  expect(stBAfter).toEqual(stB);
  expect(stBAfter.find((x) => x.id === sB.id)?.name).not.toBe("Hacked");
  // Positive control in the same call: A's own statuses took the new (reversed) order, so the call ran and only the foreign id was skipped.
  expect((await statusesOf(a.ownerApi, spA.id)).map((x) => x.id)).toEqual(reversed);
  expect((await json<Status[]>(order)).map((x) => x.id)).toEqual(reversed);
  // Step 4: B's space through A's workspace.
  const peek = await adminA.api.get(`spaces/${spB.id}/statuses`);
  if (peek.status() === 200) expect(await peek.json()).toEqual([]);
  else expect(peek.status()).toBe(404);
});
