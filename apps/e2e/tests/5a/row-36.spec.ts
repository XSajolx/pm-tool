import { test, expect } from "../../src/fixtures.js";
import { activityOf, DAY_MS, dayIso, ensureStage, fullTask, json, makeTask, mkMilestone, mkTag, mkCompany, otherOrg, project, refusal, signedIn, statusIdOf, tasksOfList, utcDay, workspace, apiCall } from "./helpers.js";

test("TC-36-01 Set a weekly rule and see the indicator", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Recur Rule Co");
  const sajol = await ws.add("admin", "Sajol");
  const p = await project(ws, "Riverside");
  const t = await makeTask(ws.ownerApi, p.listId, "PM-160 weekly report", { dueDate: "2026-09-25T00:00:00.000Z" });
  const { page, ctx } = await signedIn(browser, sajol.acct);
  await page.goto(`/t/${t.id}`);
  const panel = page.getByTestId("task-panel");
  await expect(panel).toBeVisible();

  const [req] = await Promise.all([
    page.waitForResponse(apiCall(`tasks/${t.id}`, "PATCH")),
    panel.getByRole("combobox").filter({ has: page.getByRole("option", { name: "Does not repeat" }) }).selectOption({ label: "Weekly" }),
  ]);
  expect(req.status()).toBe(200);
  expect(req.request().postDataJSON()).toEqual({ recurrence: "weekly", recurrenceInterval: 1 }); // every 1 week(s) left as is
  await expect(panel.getByText("↻ next on completion")).toBeVisible();
  await expect(panel.getByRole("spinbutton")).toHaveValue("1");
  // the List row shows ↻ with title "Repeats weekly"
  await expect(page.getByTitle("Repeats weekly")).toHaveText("↻");
  const stored = await fullTask(ws.ownerApi, t.id);
  expect([stored.recurrence, stored.recurrenceInterval]).toEqual(["weekly", 1]);
  await ctx.close();
});

test("TC-36-02 Completing spawns the next instance with copied fields", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'today 2026-09-25', due 2026-09-25, start 2026-09-23 → the server advances from the due date and, if that is past, until it is in the future of its REAL clock, so the dates are taken relative to the run's UTC day: due = today+3, start = due-2 days (the case's 2-day lead), expected next due = due+7 days at 00:00:00.000Z, next start = next due-2 days. Same arithmetic as the case (+7 days weekly).");
  const ws = await workspace(baseline.orgA.id, "Recur Spawn Co");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const design = await ensureStage(ws.ownerApi, p.id, "Design");
  const m1 = await mkMilestone(ws.ownerApi, p.id, "M1");
  const company = await mkCompany(ws.ownerApi, "Dotbox");
  const tag = await mkTag(ws.ownerApi, "client-review");
  const toDo = await statusIdOf(ws.ownerApi, p.spaceId, "To Do");
  const due = utcDay(3);
  const start = utcDay(1);
  const nextDue = new Date(Date.parse(`${due}T00:00:00.000Z`) + 7 * DAY_MS).toISOString();
  const nextStart = new Date(Date.parse(nextDue) - 2 * DAY_MS).toISOString();
  const orig = await makeTask(ws.ownerApi, p.listId, "PM-160 weekly report", {
    description: "Weekly client report",
    recurrence: "weekly",
    recurrenceInterval: 1,
    dueDate: `${due}T00:00:00.000Z`,
    startDate: `${start}T00:00:00.000Z`,
    priority: "high",
    timeEstimateMinutes: 120,
    stageId: design.id,
    milestoneId: m1.id,
    companyId: company.id,
    assigneeIds: [rafi.acct.id, sajol.acct.id],
    statusId: toDo,
  });
  await json(await ws.ownerApi.post(`tasks/${orig.id}/tags`, { data: { tagId: tag.id } }), "tag");

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto("/my-work");
  const row = page.getByRole("listitem").filter({ hasText: "PM-160 weekly report" });
  await expect(row).toHaveCount(1);
  const [res] = await Promise.all([page.waitForResponse(apiCall(`tasks/${orig.id}/complete`, "POST")), row.getByRole("checkbox", { name: "Mark done" }).click()]);
  expect(res.status()).toBeLessThan(300);

  const done = await fullTask(ws.ownerApi, orig.id);
  expect(done.statusId, "PM-160 is Done").toBe(await statusIdOf(ws.ownerApi, p.spaceId, "Done"));
  expect(done.completedAt).not.toBeNull();
  const all = await tasksOfList(ws.ownerApi, p.listId);
  const spawned = all.filter((t) => t.id !== orig.id);
  expect(spawned, "exactly one new instance").toHaveLength(1);
  const n = await fullTask(ws.ownerApi, spawned[0]!.id);
  expect(n.title).toBe("PM-160 weekly report");
  expect(n.description).toBe("Weekly client report");
  expect(n.priority).toBe("high");
  expect(n.timeEstimateMinutes).toBe(120);
  expect(n.stageId).toBe(design.id);
  expect(n.milestoneId).toBe(m1.id);
  expect(n.companyId).toBe(company.id);
  expect(n.tags.map((x) => x.name)).toEqual(["client-review"]);
  expect(n.assignees.map((a) => a.user.id).sort()).toEqual([rafi.acct.id, sajol.acct.id].sort());
  expect(n.statusId, "status To Do").toBe(toDo);
  expect(n.completedAt).toBeNull();
  expect(n.dueDate).toBe(nextDue);
  expect(n.startDate).toBe(nextStart);
  expect(n.recurredFromId).toBe(orig.id);
  for (const who of [rafi, sajol]) {
    const sub = await json<{ subscribed: boolean }>(await who.api.get(`tasks/${n.id}/subscription`), "subscription");
    expect(sub.subscribed, "assignee subscribed to the new task").toBe(true);
  }
  const act = (await activityOf(ws.ownerApi, n.id)) as { action: string; changes: { field: string; to: unknown }[] }[];
  expect(act.filter((e) => e.action === "recurred")).toHaveLength(1);
  expect(act.find((e) => e.action === "recurred")!.changes).toEqual([{ field: "recurredFromId", from: null, to: orig.id }]);

  // visible in My Work (Rafi's page), in the list and in the Calendar
  await page.reload();
  const link = page.getByRole("link", { name: "PM-160 weekly report" }); // the done one is hidden, the new one is shown
  await expect(link).toHaveCount(1);
  await expect(link).toHaveAttribute("href", `/t/${n.id}`);
  expect((await tasksOfList(ws.ownerApi, p.listId)).map((t) => t.id)).toContain(n.id);
  await page.goto(`/l/${p.listId}?view=calendar`);
  const nextMonth = new Date(nextDue).getUTCMonth() !== new Date(`${utcDay(0)}T12:00:00Z`).getUTCMonth();
  if (nextMonth) await page.getByRole("button", { name: "›", exact: true }).click();
  // a chip for the NEW instance: the completed one (struck through) may share the grid, so look for a chip that is not struck through
  const chips = page.getByTitle("PM-160 weekly report");
  await expect(chips.first()).toBeVisible();
  await expect.poll(async () => (await chips.evaluateAll((els) => els.map((e) => getComputedStyle(e).textDecorationLine))).filter((d) => d === "none").length).toBe(1);
  await ctx.close();
});

test("TC-36-11 Viewer/guest cannot set recurrence; non-member 404", async ({ baseline, caseDrift }) => {
  caseDrift("step 3 message \"Task not found\" → \"List not found\": for a non-member the access check (ProjectAccessService.assertCanContributeTask → assertCanContributeList) resolves the task's list and answers 404 \"List not found\". Status 404 and non-disclosure are as the case says; only the entity named in the message differs.");
  const ws = await workspace(baseline.orgA.id, "Recur Roles Co");
  const nadia = await ws.add("guest", "Nadia");
  const rafi = await ws.add("member", "Rafi");
  const riverside = await project(ws, "Riverside", [{ acct: rafi.acct, role: "contributor" }, { acct: nadia.acct, role: "viewer" }]);
  const harbour = await project(ws, "Harbour", [{ acct: rafi.acct, role: "viewer" }]);
  const delta = await project(ws, "Delta", []);
  const R1 = await makeTask(ws.ownerApi, riverside.listId, "R-1");
  const H1 = await makeTask(ws.ownerApi, harbour.listId, "H-1");
  const D1 = await makeTask(ws.ownerApi, delta.listId, "D-1");
  const rec = async (id: string) => (await fullTask(ws.ownerApi, id)).recurrence;

  const n = await nadia.api.patch(`tasks/${R1.id}`, { data: { recurrence: "daily" } });
  expect(n.status()).toBe(403);
  expect(await rec(R1.id), "Nadia changed nothing").toBeNull();
  const h = await rafi.api.patch(`tasks/${H1.id}`, { data: { recurrence: "daily" } });
  expect(h.status()).toBe(403);
  expect(await refusal(h)).toBe("You're a viewer on this project - read-only");
  expect(await rec(H1.id), "H-1 unchanged").toBeNull();
  const d = await rafi.api.patch(`tasks/${D1.id}`, { data: { recurrence: "daily" } });
  expect(d.status()).toBe(404);
  expect(await refusal(d)).toBe("List not found");
  expect(await rec(D1.id), "D-1 unchanged").toBeNull();
  // control: Rafi, a contributor on Riverside, can set it on R-1
  const ok = await rafi.api.patch(`tasks/${R1.id}`, { data: { recurrence: "daily" } });
  expect(ok.status()).toBe(200);
  expect(await rec(R1.id)).toBe("daily");
});

test("TC-36-12 Cross-tenant recurrence", async ({ baseline }) => {
  const a = await workspace(baseline.orgA.id, "Recur Tenant A Co");
  const pA = await project(a, "Riverside A");
  const todo = await statusIdOf(a.ownerApi, pA.spaceId, "To Do");
  const A1 = await makeTask(a.ownerApi, pA.listId, "A task", { statusId: todo, dueDate: dayIso(3) });
  const { ws: b, admin } = await otherOrg(baseline.orgA.id, "Recur Tenant B Co");
  const pB = await project(b, "Harbour B");
  const own = await makeTask(b.ownerApi, pB.listId, "own", { dueDate: dayIso(3) });

  const r1 = await admin.api.patch(`tasks/${A1.id}`, { data: { recurrence: "weekly" } });
  expect(r1.status()).toBe(404);
  const r2 = await admin.api.post(`tasks/${A1.id}/complete`);
  expect(r2.status()).toBe(404);
  const t = await fullTask(a.ownerApi, A1.id);
  expect([t.recurrence, t.statusId, t.completedAt]).toEqual([null, todo, null]);
  expect((await tasksOfList(a.ownerApi, pA.listId)).map((x) => x.id), "no spawn in org A").toEqual([A1.id]);
  // control: the same PATCH works on org B's own task
  const ok = await admin.api.patch(`tasks/${own.id}`, { data: { recurrence: "weekly" } });
  expect(ok.status()).toBe(200);
  expect((await fullTask(b.ownerApi, own.id)).recurrence).toBe("weekly");
});
