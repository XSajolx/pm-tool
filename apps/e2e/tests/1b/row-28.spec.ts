import type { Locator, Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { ctxFor, json, localDay, makeTask, midnightUtc, project, signedIn, statusesOf, taskById, withSql, workspace } from "./helpers.js";

const completePath = (id: string) => (r: { url(): string; request(): { method(): string } }) => new URL(r.url()).pathname === `/api/tasks/${id}/complete` && r.request().method() === "POST";
const section = (page: Page, label: string) => page.locator("section").filter({ has: page.getByRole("heading", { level: 2, name: new RegExp(`^${label}`) }) });
const rowOf = (page: Page | Locator, title: string) => page.locator("li").filter({ hasText: title });

test("TC-28-01 Buckets and header count", async ({ browser, baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "My Work Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const statuses = await statusesOf(ws.ownerApi, p.spaceId);
  const done = statuses.find((s) => s.name === "Done")!;
  const stage = await json<{ id: string }>(await ws.ownerApi.post(`projects/${p.id}/stages`, { data: { name: "Build" } }), "create stage");
  const t = (name: string) => `${name} ${uid()}`;
  const [A, B, C, D, E, F] = [t("A overdue"), t("B today"), t("C week"), t("D later"), t("E undated"), t("F finished")];
  const mk = (title: string, extra: Record<string, unknown> = {}) => makeTask(ws.ownerApi, p.listId, title, { assigneeIds: [rafi.acct.id], ...extra });
  await mk(A, { dueDate: midnightUtc(localDay(-1)) });
  await mk(B, { dueDate: midnightUtc(localDay(0)) });
  await mk(C, { dueDate: midnightUtc(localDay(3)), stageId: stage.id });
  await mk(D, { dueDate: midnightUtc(localDay(20)) });
  await mk(E);
  await mk(F, { dueDate: midnightUtc(localDay(-2)), statusId: done.id });

  const { page, ctx } = await signedIn(browser, rafi.acct, { pin: true });
  await page.goto("/my-work");
  await expect(page.getByText("5 open tasks assigned to you across all projects")).toBeVisible();
  const expected = [
    ["Overdue", "Past their due date", A],
    ["Today", "Due today", B],
    ["This week", "Due in the next 7 days", C],
    ["Later", "Due after this week", D],
    ["No due date", "Assigned, not scheduled", E],
  ] as const;
  await expect(page.locator("section h2")).toHaveCount(5);
  for (const [label, hint, title] of expected) {
    const s = section(page, label);
    await expect(s.getByRole("heading", { level: 2 })).toContainText(`1 · ${hint}`);
    await expect(s.locator("li")).toHaveCount(1);
    await expect(s.locator("li")).toContainText(title);
  }
  await expect(page.getByText(F)).toHaveCount(0); // the finished task is absent
  for (const title of [A, B, D, E]) await expect(rowOf(page, title)).toContainText("Riverside › Tasks");
  await expect(rowOf(page, C)).toContainText("Riverside › Tasks · Build"); // the stage, when set
  await expect(rowOf(page, A)).not.toContainText("Riverside › Tasks ·"); // no stage text on an unstaged row
  await ctx.close();
});

test("TC-28-02 Complete from the checkbox", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("case says 200; POST answers 201 (NestJS default, no @HttpCode)");
  const ws = await workspace(baseline.orgA.id, "Complete Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const statuses = await statusesOf(ws.ownerApi, p.spaceId);
  const done = statuses.find((s) => s.name === "Done")!;
  const inReview = statuses.find((s) => s.name === "In Review")!;
  const B = `B today ${uid()}`;
  // The case's five open tasks: A overdue, B today, C this week, D later, E undated.
  const tb = await makeTask(ws.ownerApi, p.listId, B, { assigneeIds: [rafi.acct.id], dueDate: midnightUtc(localDay(0)), statusId: inReview.id });
  for (const [name, due] of [["A overdue", localDay(-1)], ["C week", localDay(3)], ["D later", localDay(20)], ["E undated", null]] as const) {
    await makeTask(ws.ownerApi, p.listId, `${name} ${uid()}`, { assigneeIds: [rafi.acct.id], ...(due ? { dueDate: midnightUtc(due) } : {}) });
  }
  const channelId = (await json<{ stats: { channelId: string } }>(await ws.ownerApi.get(`projects/${p.id}`), "project")).stats.channelId;

  const { page, ctx } = await signedIn(browser, rafi.acct, { pin: true });
  await page.goto("/my-work");
  await expect(page.getByText("5 open tasks assigned to you across all projects")).toBeVisible();
  const done_ = page.waitForResponse(completePath(tb.id));
  await rowOf(page, B).getByRole("checkbox").click();
  const res = await done_;
  expect([200, 201]).toContain(res.status());
  expect(((await res.json()) as { statusId: string }).statusId).toBe(done.id); // the first done status of the space
  await expect(page.getByText(B)).toHaveCount(0);
  await expect(page.getByText("4 open tasks assigned to you across all projects")).toBeVisible();
  await ctx.close();

  const activity = (await json<any[]>(await ws.ownerApi.get(`tasks/${tb.id}/activity`), "activity")).find((e) => e.action === "completed");
  expect(activity, "a 'completed' activity row").toBeTruthy();
  expect(activity.changes.find((c: any) => c.field === "statusId")).toMatchObject({ from: inReview.id, to: done.id }); // "marked this complete (In Review → Done)"
  const msgs = await json<{ kind: string; body: string }[]>(await ws.ownerApi.get(`chat/channels/${channelId}/messages`), "channel messages");
  expect(msgs.some((m) => m.kind === "system" && m.body.startsWith("completed") && m.body.includes(B))).toBe(true);
});

test("TC-28-06 Viewer role cannot complete even if assigned", async ({ browser, baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Viewer Work Co");
  const rafi = await ws.add("member", "Rafi");
  const harbour = await project(ws, "Harbour", [{ acct: rafi.acct, role: "viewer" }]);
  const mine = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const h3 = `H-3 ${uid()}`;
  const ok = `Own task ${uid()}`;
  const original = localDay(3);
  const t3 = await makeTask(ws.ownerApi, harbour.listId, h3, { assigneeIds: [rafi.acct.id], dueDate: midnightUtc(original) });
  const tOk = await makeTask(ws.ownerApi, mine.listId, ok, { assigneeIds: [rafi.acct.id], dueDate: midnightUtc(localDay(4)) });

  const { page, ctx } = await signedIn(browser, rafi.acct, { pin: true });
  await page.goto("/my-work");
  await expect(rowOf(page, h3)).toBeVisible();
  const label = (day: string) => new Date(midnightUtc(day)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

  // Tick H-3.
  const complete = page.waitForResponse(completePath(t3.id));
  await rowOf(page, h3).getByRole("checkbox").click();
  const c = await complete;
  expect(c.status()).toBe(403);
  expect(((await c.json()) as { message: string }).message).toBe("You're a viewer on this project - read-only");
  await expect(rowOf(page, h3).getByRole("checkbox"), "the row stays open").not.toBeChecked();
  expect((await taskById(ws.ownerApi, t3.id)).completedAt).toBeNull();

  // Change H-3's due date.
  const patch = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/tasks/${t3.id}` && r.request().method() === "PATCH");
  await rowOf(page, h3).locator("input[type=date]").fill(localDay(10));
  const p3 = await patch;
  expect(p3.status()).toBe(403);
  expect(((await p3.json()) as { message: string }).message).toBe("You're a viewer on this project - read-only");
  await expect(rowOf(page, h3).getByText(label(original), { exact: true }), "the date rolls back").toBeVisible();
  expect((await taskById(ws.ownerApi, t3.id)).dueDate).toBe(midnightUtc(original));

  // Positive control: the same actions on a project where he contributes succeed.
  const control = page.waitForResponse(completePath(tOk.id));
  await rowOf(page, ok).getByRole("checkbox").click();
  expect([200, 201]).toContain((await control).status());
  await ctx.close();
});

test("TC-28-07 Guest sees only own assignments and cannot complete", async ({ browser, baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Guest Work Co");
  const nadia = await ws.add("guest", "Nadia");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: nadia.acct, role: "viewer" }, { acct: rafi.acct }]);
  const n1 = `N-1 ${uid()}`;
  const notHers = `Rafi's ${uid()}`;
  const unassigned = `Nobody's ${uid()}`;
  const tn1 = await makeTask(ws.ownerApi, p.listId, n1, { assigneeIds: [nadia.acct.id], dueDate: midnightUtc(localDay(1)) });
  await makeTask(ws.ownerApi, p.listId, notHers, { assigneeIds: [rafi.acct.id] });
  await makeTask(ws.ownerApi, p.listId, unassigned);

  const { page, ctx } = await signedIn(browser, nadia.acct, { pin: true });
  await page.goto("/my-work");
  await expect(page.getByText("1 open task assigned to you across all projects")).toBeVisible();
  await expect(page.locator("section li")).toHaveCount(1);
  await expect(rowOf(page, n1)).toBeVisible();
  await expect(page.getByText(notHers)).toHaveCount(0);
  await expect(page.getByText(unassigned)).toHaveCount(0);

  const complete = page.waitForResponse(completePath(tn1.id));
  await rowOf(page, n1).getByRole("checkbox").click();
  const res = await complete;
  expect(res.status()).toBe(403);
  expect(((await res.json()) as { message: string }).message).toBe("Requires role: owner or admin or member");
  await expect(rowOf(page, n1).getByRole("checkbox"), "the checkbox reverts").not.toBeChecked();
  await ctx.close();
  expect((await taskById(ws.ownerApi, tn1.id)).completedAt).toBeNull();

  const mine = await json<{ id: string }[]>(await nadia.api.get("tasks/mine"), "tasks/mine");
  expect(mine.map((t) => t.id)).toEqual([tn1.id]);
});

test("TC-28-08 Tenant isolation on /tasks/mine", async ({ baseline, uid }) => {
  const a = await workspace(baseline.orgA.id, "Tenant A Work");
  const b = await workspace(baseline.orgA.id, "Tenant B Work", "Olga");
  const u = await a.add("member", "Una"); // a member of org A ...
  // ... who also has a separate membership in org B (arrangement: no API adds an existing user to another workspace without an invite round trip).
  await withSql((sql) => sql`insert into memberships (organization_id, user_id, role) values (${b.orgId}, ${u.acct.id}, 'member')`);
  const ua = await ctxFor(u.acct, a.orgId);
  const ub = await ctxFor(u.acct, b.orgId);
  const pa = await project(a, `Alpha ${uid()}`, [{ acct: u.acct }]);
  const pb = await project(b, `Beta ${uid()}`, []);
  const ta = `Alpha task ${uid()}`;
  const tb = `Beta task ${uid()}`;
  await makeTask(a.ownerApi, pa.listId, ta, { assigneeIds: [u.acct.id] });
  await makeTask(b.ownerApi, pb.listId, tb, { assigneeIds: [u.acct.id] });

  const inA = await json<{ title: string; organizationId: string; list: { spaceName: string } | null }[]>(await ua.get("tasks/mine"), "mine in A");
  const inB = await json<{ title: string; organizationId: string; list: { spaceName: string } | null }[]>(await ub.get("tasks/mine"), "mine in B");
  expect(inA.map((t) => t.title)).toEqual([ta]);
  expect(inB.map((t) => t.title)).toEqual([tb]);
  expect(inA.every((t) => t.organizationId === a.orgId)).toBe(true);
  expect(inB.every((t) => t.organizationId === b.orgId)).toBe(true);
  expect(JSON.stringify(inA)).not.toContain("Beta");
  expect(JSON.stringify(inB)).not.toContain("Alpha");
});
