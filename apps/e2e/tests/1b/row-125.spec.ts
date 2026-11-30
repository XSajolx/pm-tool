import type { Page } from "@playwright/test";
import { test, expect as baseExpect } from "../../src/fixtures.js";

// These specs run beside the whole suite on 4 workers; the app can be slow to settle, so web-first assertions get 30 s (the first visit to a route can trigger a Vite dependency re-optimisation and page reload).
const expect = baseExpect.configure({ timeout: 30_000 });
test.describe.configure({ timeout: 90_000 });
import { signedInAt } from "./c-helpers.js";
import { json, makeTask, path, pngBuffer, project, taskById, upload, withSql, workspace } from "./helpers.js";

const trashRow = (page: Page, title: string) => page.locator("ul li").filter({ hasText: title });
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: "UTC" });

test("TC-125-01 Deleted task appears in Trash with context and can be restored intact", async ({ browser, baseline, caseDrift }) => {
  caseDrift("the case has Rafi (member) delete T-42, but deleting a task is admin/owner-only by design (DELETE /tasks/:id is @Roles(owner, admin); the panel shows Delete only to owner/admin). Rafi's lack of the Delete button / the API 403 is asserted, the delete is then done by the admin Sajol, and the Trash row reads 'deleted ... by Sajol'. Restore is done by Rafi, who may restore.");
  const ws = await workspace(baseline.orgA.id, "Trash Co");
  const rafi = await ws.add("member", "Rafi");
  const sajol = await ws.add("admin", "Sajol");
  const tania = await ws.add("member", "Tania");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: tania.acct }]);
  const t = await makeTask(rafi.api, p.listId, "Ship the beta");
  await json(await rafi.api.patch(`tasks/${t.id}`, { data: { clientVisible: true } }), "client visible");
  await json(await rafi.api.post(`tasks/${t.id}/assignees`, { data: { userId: rafi.acct.id } }), "assignee 1");
  await json(await rafi.api.post(`tasks/${t.id}/assignees`, { data: { userId: tania.acct.id } }), "assignee 2");
  for (const n of [1, 2, 3]) await json(await rafi.api.post(`tasks/${t.id}/comments`, { data: { body: `comment ${n}` } }), "comment");
  const tag = await json<{ id: string }>(await rafi.api.post("tags", { data: { name: "design" } }), "tag");
  await json(await rafi.api.post(`tasks/${t.id}/tags`, { data: { tagId: tag.id } }), "tag task");
  const f = await upload(rafi.api, t.id, "spec.png", "image/png", pngBuffer(2000));
  expect(f.ok(), `upload ${f.status()}`).toBe(true);
  const before = await json<any>(await rafi.api.get(`tasks/${t.id}`), "task before");
  const ref = (before.reference as string | null) ?? "";
  expect((await json<any>(await rafi.api.get(`tasks/${t.id}`), "pre")).clientVisible).toBe(true);
  expect((await rafi.api.delete(`tasks/${t.id}`)).status()).toBe(403); // a member cannot delete

  // admin deletes in the panel (the confirm dialog is accepted)
  const s = await signedInAt(browser, sajol.acct);
  s.page.on("dialog", (d) => void d.accept());
  await s.page.goto(`/l/${p.listId}?task=${t.id}`);
  const del = s.page.waitForResponse(path(`tasks/${t.id}`, "DELETE"));
  await s.page.getByRole("button", { name: "Delete", exact: true }).click();
  expect((await del).ok()).toBe(true);
  await s.ctx.close();

  const { page, ctx } = await signedInAt(browser, rafi.acct);
  await page.goto(`/l/${p.listId}?task=${t.id}`);
  await expect(page.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0); // not for members (control: the task is gone, the panel may be empty)
  await page.goto(`/l/${p.listId}`); // list without the (deleted) task panel
  await page.getByRole("link", { name: "Trash", exact: true }).click();
  const row = trashRow(page, ref ? `${ref} Ship the beta` : "Ship the beta");
  await expect(row).toBeVisible();
  const item = (await json<any[]>(await rafi.api.get("trash"), "trash")).find((i) => i.id === t.id);
  await expect(row).toContainText(`Task · Tasks · deleted ${when(item.deletedAt)} by Sajol`);
  await expect(row).toContainText("30 days left");
  const restore = page.waitForResponse(path(`trash/task/${t.id}/restore`, "POST"));
  await row.getByRole("button", { name: "Restore" }).click();
  const res = await restore;
  expect(res.ok()).toBe(true);
  expect(await res.json()).toMatchObject({ restored: true });
  await expect(row).toHaveCount(0);

  const after = await json<any>(await rafi.api.get(`tasks/${t.id}`), "task after");
  expect(after.assignees.map((a: any) => a.user.id).sort()).toEqual([rafi.acct.id, tania.acct.id].sort());
  expect(after.tags.map((x: any) => x.name)).toEqual(["design"]);
  expect(after.clientVisible).toBe(true);
  expect(after.comments.map((c: any) => c.body).sort()).toEqual(["comment 1", "comment 2", "comment 3"]);
  const files = await json<any[]>(await rafi.api.get(`files?taskId=${t.id}`), "files");
  expect(files.length).toBe(1);
  const act = await json<any>(await rafi.api.get(`tasks/${t.id}/activity`), "activity");
  const actions = (Array.isArray(act) ? act : act.entries ?? []).map((a: any) => a.action);
  const ia = actions.lastIndexOf("archived"); // newest-first or oldest-first: either way both appear
  expect(actions).toEqual(expect.arrayContaining(["archived", "restored"]));
  expect(ia).toBeGreaterThanOrEqual(0);
  // the task is back in its list
  await page.goto(`/l/${p.listId}`);
  await expect(page.getByText("Ship the beta").first()).toBeVisible();
  await ctx.close();
});

test("TC-125-04 Delete forever needs an inline confirmation and can be cancelled", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Purge Co");
  const p = await project(ws, "Riverside");
  const t = await makeTask(ws.ownerApi, p.listId, "Purge me");
  const ref = (await taskById(ws.ownerApi, t.id)).reference;
  const label = ref ? `${ref} Purge me` : "Purge me";
  await json(await ws.ownerApi.delete(`tasks/${t.id}`), "trash task");
  const { page, ctx } = await signedInAt(browser, ws.owner);
  const deletes: string[] = [];
  page.on("request", (r) => r.method() === "DELETE" && new URL(r.url()).pathname.startsWith("/api/trash/") && deletes.push(r.url()));
  await page.goto("/trash");
  const row = trashRow(page, label);
  await expect(row).toBeVisible();
  const grey = row.getByRole("button", { name: "Delete forever" });
  await grey.click();
  await expect(row.getByRole("button", { name: "Delete forever" })).toHaveClass(/bg-red-600/);
  await expect(row.getByRole("button", { name: "Cancel" })).toBeVisible();
  expect(deletes).toEqual([]);
  await row.getByRole("button", { name: "Cancel" }).click();
  await expect(row.getByRole("button", { name: "Delete forever" })).toHaveClass(/text-slate-400/);
  await expect(row.getByRole("button", { name: "Cancel" })).toHaveCount(0);
  expect(deletes).toEqual([]);
  await row.getByRole("button", { name: "Delete forever" }).click();
  const purge = page.waitForResponse(path(`trash/task/${t.id}`, "DELETE"));
  await row.getByRole("button", { name: "Delete forever" }).click();
  const res = await purge;
  expect(res.ok()).toBe(true);
  expect(await res.json()).toMatchObject({ purged: true });
  await expect(row).toHaveCount(0);
  expect((await ws.ownerApi.get(`tasks/${t.id}`)).status()).toBe(404); // gone for good
  // the audit row: the task (and so /tasks/:id/activity) no longer exists and no API lists the audit trail of a purged entity, so it is read from activity_log
  const rows = await withSql((sql) => sql<{ actor_id: string }[]>`select actor_id from activity_log where entity_id = ${t.id} and action = 'purged'`);
  expect(rows.map((r) => r.actor_id)).toEqual([ws.owner.id]);
  await ctx.close();
});

test("TC-125-05 Members can restore but cannot purge", async ({ browser, baseline, caseDrift }) => {
  const ws = await workspace(baseline.orgA.id, "Trash Rbac Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const doc = await json<{ id: string }>(await ws.ownerApi.post("documents", { data: { title: "Trashed doc", body: "x", projectId: p.id } }), "doc");
  await json(await ws.ownerApi.delete(`documents/${doc.id}`), "trash doc");
  // control: an admin can purge-capable path exists (Delete forever is visible to the owner)
  const o = await signedInAt(browser, ws.owner);
  await o.page.goto("/trash");
  await expect(trashRow(o.page, "Trashed doc").getByRole("button", { name: "Delete forever" })).toBeVisible();
  await o.ctx.close();

  const { page, ctx } = await signedInAt(browser, rafi.acct);
  await page.goto("/trash");
  const row = trashRow(page, "Trashed doc");
  await expect(row.getByRole("button", { name: "Restore" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Delete forever" })).toHaveCount(0);
  const del = await rafi.api.delete(`trash/document/${doc.id}`);
  expect(del.status()).toBe(403);
  const list = await json<{ id: string }[]>(await rafi.api.get("trash"), "trash");
  expect(list.map((i) => i.id)).toContain(doc.id); // still there
  const rest = await rafi.api.post(`trash/document/${doc.id}/restore`);
  caseDrift("case says restore answers 200; POST answers 201 (NestJS default, no @HttpCode)");
  expect([200, 201]).toContain(rest.status()); // control for the 403: the same user may restore
  expect(await rest.json()).toMatchObject({ restored: true });
  await ctx.close();
});

test("TC-125-06 Guest and client roles cannot use the Trash", async ({ browser, baseline, finding, caseDrift }) => {
  finding("The sidebar shows the Trash item to guests: Sidebar.tsx renders <NavLink to=\"/trash\"> unconditionally (only the Settings section is role-gated), while the case expects it hidden for guest/client roles. The API itself is correct (403).");
  caseDrift("Orbit has no 'client' membership role (clients use token portal links); the client-role member of the case is a second guest (Kim).");
  const ws = await workspace(baseline.orgA.id, "Trash Guest Co");
  const nadia = await ws.add("guest", "Nadia");
  const kim = await ws.add("guest", "Kim");
  const p = await project(ws, "Riverside", [{ acct: nadia.acct, role: "viewer" }, { acct: kim.acct, role: "viewer" }]);
  const t = await makeTask(ws.ownerApi, p.listId, "Trashed for guests");
  await json(await ws.ownerApi.delete(`tasks/${t.id}`), "trash");
  expect((await ws.ownerApi.get("trash")).status()).toBe(200); // control: the owner reads it
  for (const g of [nadia, kim]) {
    expect((await g.api.get("trash")).status()).toBe(403);
    expect((await g.api.post(`trash/task/${t.id}/restore`)).status()).toBe(403);
  }
  const { page, ctx } = await signedInAt(browser, nadia.acct);
  await page.goto("/trash");
  await expect(page.getByTestId("trash-page")).toBeVisible();
  await expect(page.getByText("The trash is empty.")).toBeVisible(); // empty state, nothing listed
  await expect(page.getByText("Trashed for guests")).toHaveCount(0);
  await expect.soft(page.locator("aside").getByRole("link", { name: "Trash", exact: true }), "sidebar Trash item hidden for guests").toHaveCount(0, { timeout: 3000 });
  await ctx.close();
  // still trashed (the 403 restore changed nothing)
  expect((await json<{ id: string }[]>(await ws.ownerApi.get("trash"), "trash")).map((i) => i.id)).toContain(t.id);
});

test("TC-125-07 Cross-organisation restore or purge is impossible", async ({ baseline }) => {
  const a = await workspace(baseline.orgA.id, "Trash Tenant A");
  const b = await workspace(baseline.orgA.id, "Trash Tenant B");
  const pa = await project(a, "A proj");
  const pb = await project(b, "B proj");
  const ta = await makeTask(a.ownerApi, pa.listId, "A trashed");
  const tb = await makeTask(b.ownerApi, pb.listId, "B trashed");
  await json(await a.ownerApi.delete(`tasks/${ta.id}`), "trash A");
  await json(await b.ownerApi.delete(`tasks/${tb.id}`), "trash B");
  const r1 = await a.ownerApi.post(`trash/task/${tb.id}/restore`);
  expect(r1.status()).toBe(404);
  expect((await r1.json()).message).toBe("Nothing to restore");
  const r2 = await a.ownerApi.delete(`trash/task/${tb.id}`);
  expect(r2.status()).toBe(404);
  expect((await r2.json()).message).toBe("Only trashed items can be deleted for good");
  // T_B unchanged: still in B's trash (control: B's owner sees it), not restored
  const bList = await json<{ id: string }[]>(await b.ownerApi.get("trash"), "B trash");
  expect(bList.map((i) => i.id)).toContain(tb.id);
  expect((await b.ownerApi.get(`tasks/${tb.id}`)).status()).toBe(200);
  // 3: Org A lists only its own
  const aList = await json<{ id: string }[]>(await a.ownerApi.get("trash"), "A trash");
  expect(aList.map((i) => i.id)).toEqual([ta.id]);
});

test("TC-125-09 Items older than 30 days are purged by the job; internal projects are spared", async ({ blocked }) => {
  blocked(
    "no-safe-trigger: step 1 needs the registered trash.purge job to run. BACKGROUND_JOBS is off in the harness, the only external trigger is GET /api/jobs/run, and that runs every registered sweep (13) across ALL organisations on the shared DB, including the baseline Org A. The sweeps send due-date reminders, digests and follow-ups to baseline personas, write overdue activity rows, generate invoices and dunning for due rows, so a global trigger would change data that parallel tests and later phases (CRM follow-ups, finance schedules/dunning) read. There is no per-job route and no product change is allowed, so the purge clause (hard-delete at 30 days, internal spared, log line) cannot be checked in isolation.",
  );
});
