import { test, expect } from "../../src/fixtures.js";
import { json, mkRule, project, runsReach, signedIn, taskActivity, workspace } from "./helpers.js";

type Trail = { id: string; rule: { id: string; name: string } | null; status: string; summary: string[]; error: string | null; createdAt: string }[];

test("TC-155-01 Automations panel and badges after a rule runs", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sakif', admin 'Sajol' (the rule's owner), member 'Rafi' creates the task, and member 'Arfin' (not in the seed) is the person assigned. The activity sentence for the status move reads 'moved To Do → In Review' (not 'changed status … In Review'), and a task made through the API has no status until the rule's move, so the move's 'from' is shown as 'none'. The tooltip text is read from the badge's title attribute.");
  const ws = await workspace(baseline.orgA.id, "Auto Trail Co", "Sakif");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const arfin = await ws.add("member", "Arfin");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const rule = await mkRule(sajol.api, { name: "Review handoff", ownerId: sajol.acct.id, trigger: { type: "task_created" }, actions: [{ type: "assign", userId: arfin.acct.id }, { type: "move", statusName: "In Review" }] });
  const made = await json<{ id: string }>(await rafi.api.post("tasks", { data: { listId: p.listId, title: "Homepage hero" } }), "task by Rafi");
  const r = await runsReach(sajol.api, rule.id, 1);
  expect(r.runLog[0]).toMatchObject({ status: "ok", summary: ["assigned Arfin", "moved to In Review"] });

  // the trail API behind the panel
  await expect.poll(async () => (await taskActivity(ws.ownerApi, made.id)).filter((x) => x.rule).length).toBe(2);
  const trail = await json<Trail>(await ws.ownerApi.get(`automations/trail?entityType=task&entityId=${made.id}`), "trail");
  expect(trail).toHaveLength(1);
  expect(trail[0]).toMatchObject({ rule: { id: rule.id, name: "Review handoff" }, status: "ok", summary: ["assigned Arfin", "moved to In Review"], error: null });

  // 1-2: Rafi created it; the Activity tab
  const { page, ctx } = await signedIn(browser, ws.owner);
  await page.goto(`/l/${p.listId}?task=${made.id}`);
  await page.getByRole("button", { name: "Activity" }).click();
  const panel = page.getByTestId("automation-trail");
  await expect(panel).toBeVisible();
  await expect(panel.getByText("Automations", { exact: true })).toBeVisible();
  const row = panel.getByRole("listitem");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("⚙ Review handoff");
  await expect(row).toContainText("assigned Arfin · moved to In Review");
  await expect(row).toContainText(/just now|\d+m ago/);
  // the activity rows
  const assigned = page.getByRole("listitem").filter({ hasText: "Sajol assigned Arfin" });
  await expect(assigned).toHaveCount(1);
  await expect(assigned.getByText("⚙ Review handoff")).toBeVisible();
  const moved = page.getByRole("listitem").filter({ hasText: /Sajol moved .* → In Review/ });
  await expect(moved).toHaveCount(1);
  await expect(moved.getByText("⚙ Review handoff")).toBeVisible();
  // 3: the tooltip
  await expect(assigned.getByText("⚙ Review handoff")).toHaveAttribute("title", "Done by an automation rule (row 155)");
  await assigned.getByText("⚙ Review handoff").hover();
  // the created row (Rafi) has no badge
  const created = page.getByRole("listitem").filter({ hasText: "Rafi created this task" });
  await expect(created).toHaveCount(1);
  await expect(created.getByText(/⚙/)).toHaveCount(0);
  // exactly two badges on the activity rows
  await expect(page.getByText("⚙ Review handoff", { exact: true }).and(page.locator("[title]"))).toHaveCount(2);
  await ctx.close();
});

test("TC-155-06 Cross-organization isolation", async ({ baseline, caseDrift }) => {
  caseDrift("org A and org B are two throwaway workspaces: A has owner 'Sakif' (the org A admin token) and a project; B has owner 'Omar' with a project, a rule on task creation and a task B1 that the rule ran on.");
  const a = await workspace(baseline.orgA.id, "Auto Trail A", "Sakif");
  const pa = await project(a, "A project");
  const b = await workspace(baseline.orgA.id, "Auto Trail B", "Omar");
  const pb = await project(b, "B project");
  const rule = await mkRule(b.ownerApi, { name: "B secret rule", trigger: { type: "task_created" }, actions: [{ type: "notify", to: "admins", message: "B secret summary" }] });
  const b1 = await json<{ id: string }>(await b.ownerApi.post("tasks", { data: { listId: pb.listId, title: "B1" } }), "B1");
  await runsReach(b.ownerApi, rule.id, 1);
  // control: B's own admin sees the run on B1
  const own = await json<Trail>(await b.ownerApi.get(`automations/trail?entityType=task&entityId=${b1.id}`), "B trail");
  expect(own).toHaveLength(1);
  expect(own[0]!.rule!.name).toBe("B secret rule");
  // control: org A has its own trail for its own record
  const ruleA = await mkRule(a.ownerApi, { name: "A rule", trigger: { type: "task_created" }, actions: [{ type: "notify", to: "admins", message: "A summary" }] });
  const a1 = await json<{ id: string }>(await a.ownerApi.post("tasks", { data: { listId: pa.listId, title: "A1" } }), "A1");
  await runsReach(a.ownerApi, ruleA.id, 1);
  expect(await json<Trail>(await a.ownerApi.get(`automations/trail?entityType=task&entityId=${a1.id}`), "A trail")).toHaveLength(1);

  // 1: org A asks for B1
  const res = await a.ownerApi.get(`automations/trail?entityType=task&entityId=${b1.id}`);
  expect(res.status()).toBe(200);
  const text = await res.text();
  expect(JSON.parse(text)).toEqual([]);
  expect(text.includes("B secret")).toBe(false);
  // read-back: B's trail is unchanged
  expect(await json<Trail>(await b.ownerApi.get(`automations/trail?entityType=task&entityId=${b1.id}`), "B trail after")).toHaveLength(1);
});
