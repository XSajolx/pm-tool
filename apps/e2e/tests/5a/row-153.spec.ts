import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ADMIN_OWNER, inboxOf, json, makeTask, mkRule, mkStatus, project, ruleOf, runsReach, signedIn, statusIdOf, taskActivity, taskById, tasksOfList, utcDay, workspace, fullTask, type Ws } from "./helpers.js";

type Link = { link?: string };

/** A throwaway workspace: owner 'Sakif' (the project lead), admin 'Sajol', member 'Rafi', guest 'Nadia', and project 'Riverside' with Rafi on it. */
async function riverside(orgAId: string, name: string) {
  const ws = await workspace(orgAId, name, "Sakif");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }], { leadId: ws.owner.id });
  return { ws, sajol, rafi, nadia, p };
}
const DRIFT_PERSONS = "a throwaway workspace: owner 'Sakif' is the project lead, admin 'Sajol' builds the rule, member 'Rafi' acts on the task, guest 'Nadia' is the person assigned.";

test("TC-153-01 Create a status-trigger rule and fire it with placeholders", async ({ browser, baseline, caseDrift }) => {
  caseDrift(`${DRIFT_PERSONS} The rule is built in the dialog; the trigger select keeps its default 'A task moves to a status'. The page prints 'Rule saved' as the new rule card (POST answers 201).`);
  const { ws, sajol, rafi, p } = await riverside(baseline.orgA.id, "Auto Placeholders Co");
  const sts = (n: string) => statusIdOf(ws.ownerApi, p.spaceId, n);
  const task = await makeTask(ws.ownerApi, p.listId, "Homepage hero");

  // 1-3: the rule, built on the page by the admin
  const { page, ctx } = await signedIn(browser, sajol.acct);
  await page.goto("/settings?section=automations");
  await page.getByRole("button", { name: "New rule" }).click();
  const dialog = page.getByTestId("rule-dialog");
  await dialog.getByPlaceholder("Review handoff").fill("Review handoff");
  await dialog.getByRole("combobox").first().selectOption({ label: "Sajol" });
  await dialog.getByPlaceholder("status name (any if blank)").fill("in review");
  await dialog.getByPlaceholder(/^Message/).fill("{{title}} moved to {{status}} by {{actor}} ({{project}})");
  const saved = page.waitForResponse((r) => r.url().endsWith("/api/automations") && r.request().method() === "POST");
  await dialog.getByRole("button", { name: "Create rule" }).click();
  expect((await saved).status()).toBe(201);
  const card = page.getByTestId(/^rule-/).filter({ hasText: "Review handoff" });
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("owner Sajol");
  await expect(card).toContainText("0 runs");
  const rule = (await json<{ id: string; name: string }[]>(await sajol.api.get("automations"), "rules"))[0]!;
  expect(rule.name).toBe("Review handoff");
  const stored = await ruleOf(sajol.api, rule.id);
  expect(stored.trigger).toEqual({ type: "task_status_changed", toName: "in review" });
  expect(stored.actions).toEqual([{ type: "notify", to: "project_lead", message: "{{title}} moved to {{status}} by {{actor}} ({{project}})" }]);
  expect(stored.owner.name).toBe("Sajol");

  // 4: Rafi moves the task to In Review
  const move = await rafi.api.patch(`tasks/${task.id}`, { data: { statusId: await sts("In Review") } });
  expect(move.ok()).toBe(true);
  const after = await runsReach(sajol.api, rule.id, 1);
  expect(after.runs).toBe(1);
  expect(after.runLog[0]).toMatchObject({ entityId: task.id, entityLabel: "Homepage hero", status: "ok", summary: ["notified 1 (project_lead)"] });

  // 5: Sakif's inbox and the rule card
  await expect.poll(async () => (await inboxOf(ws.ownerApi)).filter((n) => n.verb === "automation").length).toBe(1);
  const note = (await inboxOf(ws.ownerApi)).find((n) => n.verb === "automation")!;
  expect(note.title).toBe("Homepage hero moved to In Review by Rafi (Riverside)");
  expect(note.body).toBe('Automation "Review handoff" · Homepage hero');
  expect((note.data as Link | null)?.link).toBe(`/t/${task.id}`);
  expect(note.entityId).toBe(task.id);
  // nobody else was told
  for (const [who, api] of [["Sajol", sajol.api], ["Rafi", rafi.api]] as const) expect((await inboxOf(api)).filter((n) => n.verb === "automation"), `${who} has no automation notice`).toHaveLength(0);
  await page.goto("/settings?section=automations");
  const card2 = page.getByTestId(/^rule-/).filter({ hasText: "Review handoff" });
  await expect(card2).toContainText("1 run");
  await expect(card2).not.toContainText("1 runs");
  await card2.getByRole("button", { name: "Review handoff" }).click();
  const log = card2.locator("li").filter({ hasText: "Homepage hero" });
  await expect(log).toHaveCount(1);
  await expect(log).toContainText("ok");
  await expect(log).toContainText("notified 1 (project_lead)");
  await ctx.close();
});

test("TC-153-02 Multi-action rule: assign, move, create follow-up task", async ({ baseline, caseDrift }) => {
  caseDrift(`${DRIFT_PERSONS} The status 'Verify' is added to Riverside's space first. 'due today+2 (UTC)' is the server's own date plus two days, so it is compared with the UTC date read just before and just after the request.`);
  const { ws, sajol, rafi, nadia, p } = await riverside(baseline.orgA.id, "Auto Multi Co");
  const verify = await mkStatus(ws.ownerApi, p.spaceId, "Verify", "active");
  const done = await statusIdOf(ws.ownerApi, p.spaceId, "Done");
  const task = await makeTask(ws.ownerApi, p.listId, "Checkout flow");
  const rule = await mkRule(sajol.api, { name: "QA gate", trigger: { type: "task_completed" }, actions: [{ type: "assign", userId: nadia.acct.id }, { type: "move", statusName: "Verify" }, { type: "create_task", title: "QA: {{title}}", dueInDays: 2, assigneeId: nadia.acct.id }] });

  const before = utcDay(2);
  const res = await rafi.api.patch(`tasks/${task.id}`, { data: { statusId: done } });
  expect(res.ok()).toBe(true);
  const r = await runsReach(sajol.api, rule.id, 1);
  const after = utcDay(2);
  expect(r.runLog[0]!.status).toBe("ok");
  expect(r.runLog[0]!.summary).toEqual(["assigned Nadia", "moved to Verify", 'created task "QA: Checkout flow"']);

  // the task: Nadia assigned, status Verify
  const t = await fullTask(ws.ownerApi, task.id);
  expect(t.assignees.map((a) => a.user.name)).toEqual(["Nadia"]);
  expect(t.statusId).toBe(verify.id);
  // the list: the follow-up
  const list = await tasksOfList(ws.ownerApi, p.listId);
  expect(list.map((x) => x.title).sort()).toEqual(["Checkout flow", "QA: Checkout flow"]);
  const qa = await fullTask(ws.ownerApi, list.find((x) => x.title === "QA: Checkout flow")!.id);
  expect(qa.listId).toBe(p.listId);
  expect([before, after]).toContain(qa.dueDate!.slice(0, 10));
  expect(qa.assignees.map((a) => a.user.name)).toEqual(["Nadia"]);
  expect(qa.description).toBe('Created by automation "QA gate" from Checkout flow.');
  // control: one run only (the rule's own moves did not fire it again)
  expect((await ruleOf(sajol.api, rule.id)).runs).toBe(1);
});

test("TC-153-03 No rule chains: automated changes never fire other rules", async ({ baseline, caseDrift, finding }) => {
  caseDrift(`${DRIFT_PERSONS} Rules are created AFTER the two tasks so that task creation does not fire rule C. The chain checks are rule B and rule D on A's automated move to Done (A's 'completed' row is one both WOULD match if chains were allowed). The case's 'activity_log.rule_id' is read as the rule shown on the task's activity rows.`);
  caseDrift("CASE CONFLICT (for a human): step 2 'Complete a task' is a person's move into the Done status (POST /complete and the status menu both set the first done-category status), and the same Expected says 'a manual move to Done by a person still fires B'. So B runs once in step 2, which contradicts the literal 'B never runs' / 'runs exist only for A and D'. Read here as the case's subject (no rule chains): B never runs for A's automated move (task 1), and every B run is on a task a person moved to Done; after step 2 the runs are [A,B,C,D] = [1,1,0,1].");
  finding("A manual move into a done-category status does not fire a 'A task moves to a status' rule: ActivityService/TasksService record that change as action 'completed' (tasks.service.ts verb), and AutomationsService.triggerOf maps 'completed' only to task_completed, so rule B (task_status_changed 'Done') never runs for a person's move to Done. The case expects 'a manual move to Done by a person still fires B'. The status trigger itself works (rule A fires on a manual move to In Review).");
  const { ws, sajol, rafi, p } = await riverside(baseline.orgA.id, "Auto Chain Co");
  const inReview = await statusIdOf(ws.ownerApi, p.spaceId, "In Review");
  const done = await statusIdOf(ws.ownerApi, p.spaceId, "Done");
  const t1 = await makeTask(ws.ownerApi, p.listId, "Chain start");
  const t2 = await makeTask(ws.ownerApi, p.listId, "Complete me");
  const a = await mkRule(sajol.api, { name: "Rule A", trigger: { type: "task_status_changed", toName: "In Review" }, actions: [{ type: "move", statusName: "Done" }] });
  const b = await mkRule(sajol.api, { name: "Rule B", trigger: { type: "task_status_changed", toName: "Done" }, actions: [{ type: "notify", to: "admins", message: "B fired" }] });
  const c = await mkRule(sajol.api, { name: "Rule C", trigger: { type: "task_created" }, actions: [{ type: "notify", to: "admins", message: "C fired" }] });
  const d = await mkRule(sajol.api, { name: "Rule D", trigger: { type: "task_completed" }, actions: [{ type: "create_task", title: "Follow-up" }] });
  const adminNotices = async () => (await inboxOf(ws.ownerApi)).filter((n) => n.verb === "automation").map((n) => n.title);

  // 1: move to In Review -> A moves it to Done
  expect((await rafi.api.patch(`tasks/${t1.id}`, { data: { statusId: inReview } })).ok()).toBe(true);
  const aRun = await runsReach(sajol.api, a.id, 1);
  expect(aRun.runLog[0]).toMatchObject({ entityId: t1.id, status: "ok", summary: ["moved to Done"] });
  expect((await taskById(ws.ownerApi, t1.id)).statusId).toBe(done);
  // the activity rows A wrote carry the rule; Rafi's own row does not
  await expect.poll(async () => (await taskActivity(ws.ownerApi, t1.id)).some((r) => r.rule?.id === a.id)).toBe(true);
  const act1 = await taskActivity(ws.ownerApi, t1.id);
  expect(act1.filter((r) => r.rule).map((r) => r.rule!.id), "A's rows carry rule A").toEqual([a.id]);
  expect(act1.filter((r) => !r.rule).every((r) => r.actor?.name === "Rafi" || r.actor?.name === "Sakif")).toBe(true);
  // the chain has nothing to run: D, B and C all stay at zero (D is the one that would have matched A's 'completed' row)
  await new Promise((res) => setTimeout(res, 1500)); // a chained rule would have started within a moment of A's own row; the poll above only proves A finished
  for (const [name, id] of [["B", b.id], ["C", c.id], ["D", d.id]] as const) expect((await ruleOf(sajol.api, id)).runLog, `rule ${name} has not run`).toHaveLength(0);
  expect(await adminNotices()).toEqual([]);
  expect((await tasksOfList(ws.ownerApi, p.listId)).map((t) => t.title).sort()).toEqual(["Chain start", "Complete me"]);

  // 2: complete a task -> D creates a task (positive control for D)
  expect((await rafi.api.patch(`tasks/${t2.id}`, { data: { statusId: done } })).ok()).toBe(true);
  const dRun = await runsReach(sajol.api, d.id, 1);
  expect(dRun.runLog[0]).toMatchObject({ entityId: t2.id, status: "ok", summary: ['created task "Follow-up"'] });
  const follow = (await tasksOfList(ws.ownerApi, p.listId)).find((t) => t.title === "Follow-up")!;
  expect(follow, "D created 'Follow-up'").toBeTruthy();
  const followAct = await taskActivity(ws.ownerApi, follow.id);
  expect(followAct.find((r) => r.action === "created")!.rule?.id, "the created row of D's task carries rule D").toBe(d.id);
  await new Promise((res) => setTimeout(res, 1500));
  // C did not run for D's created task
  expect((await ruleOf(sajol.api, c.id)).runLog, "C did not run for D's task").toHaveLength(0);
  expect(await adminNotices()).not.toContain("C fired");
  // runs: A once (step 1), D once (step 2), C never; B only for step 2's own person-made move to Done, never for A's automated move (CASE CONFLICT above)
  expect([(await ruleOf(sajol.api, a.id)).runs, (await ruleOf(sajol.api, b.id)).runs, (await ruleOf(sajol.api, c.id)).runs, (await ruleOf(sajol.api, d.id)).runs]).toEqual([1, 1, 0, 1]);
  expect((await ruleOf(sajol.api, b.id)).runLog.map((r) => r.entityId), "B ran only for the task a person completed, not for A's move").toEqual([t2.id]);
  // positive control for C: a task a person creates does fire it
  await json(await rafi.api.post("tasks", { data: { listId: p.listId, title: "Made by a person" } }), "person task");
  await runsReach(sajol.api, c.id, 1);
  await expect.poll(adminNotices).toContain("C fired");

  // a manual move to Done by a person still fires B (the case's positive control)
  const t3 = await makeTask(ws.ownerApi, p.listId, "Manual to done");
  // B only listens to rule-free moves; the case says Done by a person fires it
  expect((await rafi.api.patch(`tasks/${t3.id}`, { data: { statusId: done } })).ok()).toBe(true);
  await runsReach(sajol.api, d.id, 2); // D fires for the completion (settles the request's side effects)
  await new Promise((res) => setTimeout(res, 1000));
  expect.soft((await ruleOf(sajol.api, b.id)).runLog.filter((r) => r.entityId === t3.id).length, "B fires on a person's move to Done").toBe(1);
  expect((await ruleOf(sajol.api, b.id)).runLog.map((r) => r.entityId), "B never ran for A's automated move").not.toContain(t1.id);
  expect.soft(await adminNotices(), "'B fired' reaches the admins").toContain("B fired");
});

test("TC-153-04 Actions run as the rule owner", async ({ browser, baseline, caseDrift }) => {
  caseDrift(`${DRIFT_PERSONS} The 'activity_log.rule_id' of the DB row is read as the rule shown on the activity rows by the API (GET /tasks/:id/activity), and the badge in the task panel.`);
  const { ws, sajol, rafi, nadia, p } = await riverside(baseline.orgA.id, "Auto Owner Co");
  const rule = await mkRule(sajol.api, { name: "Auto assign", ownerId: sajol.acct.id, trigger: { type: "task_created" }, actions: [{ type: "assign", userId: nadia.acct.id }] });
  const made = await json<{ id: string }>(await rafi.api.post("tasks", { data: { listId: p.listId, title: "Made by Rafi" } }), "task by Rafi");
  const r = await runsReach(sajol.api, rule.id, 1);
  expect(r.runLog[0]).toMatchObject({ status: "ok", summary: ["assigned Nadia"] });
  await expect.poll(async () => (await taskActivity(ws.ownerApi, made.id)).some((x) => x.action === "assigned")).toBe(true);
  const acts = await taskActivity(ws.ownerApi, made.id);
  const assigned = acts.find((x) => x.action === "assigned")!;
  expect(assigned.actor).toMatchObject({ id: sajol.acct.id, name: "Sajol" });
  expect(assigned.rule).toMatchObject({ id: rule.id, name: "Auto assign" });
  const created = acts.find((x) => x.action === "created")!;
  expect(created.actor).toMatchObject({ id: rafi.acct.id, name: "Rafi" });
  expect(created.rule ?? null).toBeNull();
  expect(acts.filter((x) => x.rule)).toHaveLength(1);
  // the panel: the badge sits on the assigned row only
  const { page, ctx } = await signedIn(browser, ws.owner);
  await page.goto(`/l/${p.listId}?task=${made.id}`);
  await page.getByRole("button", { name: "Activity" }).click();
  // the "Automations" panel above also lists "assigned Nadia"; the activity row is the one with the actor's name
  const assignedRow = page.getByRole("listitem").filter({ hasText: "Sajol assigned Nadia" });
  await expect(assignedRow).toHaveCount(1);
  await expect(assignedRow.getByText("⚙ Auto assign")).toBeVisible();
  const createdRow = page.getByRole("listitem").filter({ hasText: "created this task" });
  await expect(createdRow).toContainText("Rafi");
  await expect(createdRow.getByText(/⚙/)).toHaveCount(0);
  await ctx.close();
});

test("TC-153-10 Member cannot manage rules", async ({ browser, baseline, caseDrift }) => {
  caseDrift(`${DRIFT_PERSONS} POST /automations/sweep-overdue is called only as Rafi (refused by the role guard before any work); the admin's positive control is GET and PATCH, never the sweep, which is global.`);
  const { ws, sajol, rafi } = await riverside(baseline.orgA.id, "Auto RBAC Co");
  const rule = await mkRule(sajol.api, { name: "Kept rule", trigger: { type: "task_created" }, actions: [{ type: "notify", to: "admins", message: "kept" }] });
  const before = await json<{ id: string }[]>(await sajol.api.get("automations"), "rules");
  expect(before).toHaveLength(1);
  // controls: the admin may read and change
  expect((await sajol.api.get("automations")).status()).toBe(200);
  expect((await sajol.api.patch(`automations/${rule.id}`, { data: { enabled: true } })).status()).toBe(200);

  // 1: the page
  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto("/settings?section=automations");
  await expect(page.getByText("Automations are set up by owners and admins.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "New rule" })).toHaveCount(0);
  await ctx.close();
  // 2: every write and the list
  const body = { name: "Hijack", trigger: { type: "task_created" }, actions: [{ type: "notify", to: "admins", message: "x" }] };
  const calls: [string, () => Promise<{ status(): number; json(): Promise<unknown> }>][] = [
    ["GET /automations", () => rafi.api.get("automations")],
    ["POST /automations", () => rafi.api.post("automations", { data: body })],
    ["PATCH /automations/:id", () => rafi.api.patch(`automations/${rule.id}`, { data: { name: "Hijack", enabled: false } })],
    ["DELETE /automations/:id", () => rafi.api.delete(`automations/${rule.id}`)],
    ["POST /automations/:id/test", () => rafi.api.post(`automations/${rule.id}/test`, { data: { entityType: "task", entityId: rule.id } })],
    ["POST /automations/sweep-overdue", () => rafi.api.post("automations/sweep-overdue")],
  ];
  for (const [label, call] of calls) {
    const res = await call();
    expect(res.status(), label).toBe(403);
    expect(((await res.json()) as { message: string }).message, label).toBe(MESSAGE_403_ADMIN_OWNER);
  }
  // 3: the catalogue
  const cat = await rafi.api.get("automations/triggers");
  expect(cat.status()).toBe(200);
  const catalogue = (await cat.json()) as { type: string; label: string }[];
  expect(catalogue.map((t) => t.type)).toEqual(["task_created", "task_status_changed", "task_completed", "expense_approved", "invoice_overdue", "invoice_paid", "stage_completed", "milestone_reached", "deal_stage_changed"]);
  expect(JSON.stringify(catalogue).includes("Kept rule"), "no rule data in the catalogue").toBe(false);
  // read-back: the rule is exactly as it was
  const after = await json<{ id: string }[]>(await sajol.api.get("automations"), "rules after");
  expect(after.map((r) => r.id)).toEqual(before.map((r) => r.id));
  const kept = await ruleOf(sajol.api, rule.id);
  expect(kept).toMatchObject({ name: "Kept rule", enabled: true, runs: 0 });
  expect(kept.runLog).toHaveLength(0);
});

test("TC-153-11 Rules and events never cross organizations", async ({ baseline, caseDrift }) => {
  caseDrift("org A and org B are two throwaway workspaces: A has owner 'Sakif', admin 'Sajol' (builds the rule) and a project; B has owner 'Omar' (the org B admin token) with a project. The org B user for step 3 is 'Omar'.");
  const { ws: a, sajol, p } = await riverside(baseline.orgA.id, "Auto Tenant A");
  const b = await workspace(baseline.orgA.id, "Auto Tenant B", "Omar");
  const pb = await project(b, "B project");
  const rule = await mkRule(sajol.api, { name: "A rule", trigger: { type: "task_created" }, actions: [{ type: "notify", to: "admins", message: "A created" }] });

  // 1: a task in B does not run A's rule; a task in A does (control)
  await makeTask(b.ownerApi, pb.listId, "B task");
  const own = await makeTask(a.ownerApi, p.listId, "A task");
  const r = await runsReach(sajol.api, rule.id, 1);
  expect(r.runLog.map((x) => x.entityLabel)).toEqual(["A task"]);
  expect(r.runLog[0]!.entityId).toBe(own.id);
  await new Promise((res) => setTimeout(res, 1000));
  expect((await ruleOf(sajol.api, rule.id)).runs, "B's task never fired it").toBe(1);
  expect((await inboxOf(b.ownerApi)).filter((n) => n.verb === "automation"), "B's admin heard nothing").toHaveLength(0);
  // 2: B's admin cannot read or change it
  const get = await b.ownerApi.get(`automations/${rule.id}`);
  expect(get.status()).toBe(404);
  expect(((await get.json()) as { message: string }).message).toBe("Rule not found");
  const patch = await b.ownerApi.patch(`automations/${rule.id}`, { data: { name: "Taken over", enabled: false } });
  expect(patch.status()).toBe(404);
  expect(((await patch.json()) as { message: string }).message).toBe("Rule not found");
  expect(await ruleOf(sajol.api, rule.id)).toMatchObject({ name: "A rule", enabled: true });
  expect(await json<unknown[]>(await b.ownerApi.get("automations"), "B rules")).toHaveLength(0);
  // 3: an org A rule with an org B owner
  const bad = await sajol.api.post("automations", { data: { name: "Foreign owner", ownerId: b.owner.id, trigger: { type: "task_created" }, actions: [{ type: "notify", to: "admins", message: "x" }] } });
  expect(bad.status()).toBe(400);
  expect(((await bad.json()) as { message: string }).message).toBe("The owner must be a member of this workspace");
  expect(await json<unknown[]>(await sajol.api.get("automations"), "A rules")).toHaveLength(1);
  void (null as unknown as Ws);
});
