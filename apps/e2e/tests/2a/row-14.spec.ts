import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import {
  expectEmbedsHiddenFromPublic,
  contentPatch,
  docOf,
  editorOf,
  emptyPara,
  expectNotFound,
  focusEnd,
  getDoc,
  json,
  NOT_AVAILABLE_TASK,
  makeDoc,
  nodesOf,
  openDoc,
  para,
  path,
  pollDoc,
  projectWithTask,
  sharedEmbedDoc,
  slashMenu,
  withSql,
  fresh,
  ctxFor,
  taskEmbedDoc,
  type PmNode,
} from "./helpers.js";

const card = (page: import("@playwright/test").Page) => editorOf(page).locator('[data-type="taskEmbed"]');
const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
type TaskRead = { id: string; title: string; reference: string | null; status: { id: string; name: string; color: string | null } | null; dueDate: string | null; assignees: { user: { name: string } }[] };

/** Tomorrow at noon local time: a calendar day that cannot slip by time zone. */
const tomorrowNoon = () => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(12, 0, 0, 0);
  return d.toISOString();
};
async function addMember(admin: APIRequestContext, projectId: string, userId: string) {
  await json(await admin.post(`projects/${projectId}/members`, { data: { userIds: [userId] } }), "add project member");
}

test("TC-14-01 Embed a task via /task and see a live card", async ({ as, api, baseline, caseDrift }) => {
  caseDrift("project, task and doc are throwaway stand-ins for the baseline 'Riverside' / RIV-42 / 'Sprint review' (baseline projects are read-only): the project is named Riverside, the reference key is written to the row because the API never assigns one, the title carries a unique tag");
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  const { project, statuses, task } = await projectWithTask(sajol, "Riverside", `Hero banner ${tag}`, { dueDate: tomorrowNoon(), assigneeIds: [baseline.people.rafi.id] });
  const inProgress = statuses.find((s) => /^in progress$/i.test(s.name))!;
  expect(inProgress, "the space has an In progress status").toBeTruthy();
  await json(await sajol.patch(`tasks/${task.id}`, { data: { statusId: inProgress.id } }), "set status");
  // ARRANGEMENT: the API never assigns a task reference (no endpoint sets one), so the "RIV-42"-style key the case starts from is written straight to the row
  const reference = `RIV-${Math.floor(Math.random() * 90_000) + 10_000}`;
  await withSql((sql) => sql`update tasks set reference = ${reference} where id = ${task.id}`);
  const read = await json<TaskRead>(await sajol.get(`tasks/${task.id}`), "read task");
  expect(read.reference).toBe(reference);
  const doc = await makeDoc(sajol, `Sprint review ${tag}`, docOf(para("Sprint notes"), emptyPara()), { projectId: project.id });
  const page = await as("sajol");
  await openDoc(page, doc.id);

  // 1: empty line, "/task", Enter on "Task"
  await focusEnd(page);
  await page.keyboard.type("/task");
  const options = slashMenu(page).getByRole("option");
  await expect(options.filter({ hasText: "Live task card" })).toHaveCount(1);
  // "/task" matches Checklist first (its keywords include "task"); the case presses Enter on the "Task" entry, so move down to it
  const rank = await options.evaluateAll((els) => els.findIndex((e) => e.textContent?.includes("Live task card")));
  for (let i = 0; i < rank; i++) await page.keyboard.press("ArrowDown");
  await expect(slashMenu(page).getByRole("option", { selected: true })).toContainText("Live task card");
  test.info().annotations.push({ type: "observation", description: `typing "/task" lists the Task entry at position ${rank + 1}; the first entry is Checklist (keyword match)` });
  await page.keyboard.press("Enter");
  await expect(card(page)).toHaveCount(1);
  // 2-3: search, pick the result
  const search = page.getByPlaceholder("Search tasks…");
  await expect(search).toBeVisible();
  const autoFocused = await search.evaluate((el) => document.activeElement === el);
  test.info().annotations.push({ type: "observation", description: `search box focused right after inserting the card: ${autoFocused}` });
  await search.click();
  await page.keyboard.type("hero");
  const hit = card(page).getByRole("button", { name: new RegExp(`Hero banner ${tag}`) });
  await expect(hit).toBeVisible();
  // the card was first saved empty (taskId null) while the search was typed; wait for the save that carries the chosen id
  const picked = page.waitForResponse((r) => contentPatch(doc.id)(r) && JSON.stringify(r.request().postDataJSON().content).includes(task.id));
  await hit.click();
  const res = await picked; // 4: autosave
  expect(res.status()).toBe(200);

  // the card
  const row = card(page).locator(".doc-task-row");
  const dot = row.locator(".doc-task-dot");
  await expect(row.getByRole("link", { name: new RegExp(`Hero banner ${tag}`) })).toHaveAttribute("href", `/t/${task.id}`);
  await expect(row.locator(".doc-task-ref")).toHaveText(read.reference!);
  const select = row.getByRole("combobox");
  await expect(select).toHaveValue(inProgress.id);
  await expect(select.locator("option:checked")).toHaveText("In progress", { ignoreCase: true });
  await expect(row.locator(".doc-task-people")).toHaveText("Rafi");
  await expect(row.locator(".doc-task-due")).toHaveText(shortDate(read.dueDate!));
  await expect(dot).toBeVisible();
  const color = read.status!.color;
  expect(color, "the status has a colour").toBeTruthy();
  const rgb = await dot.evaluate((el, c) => {
    const probe = document.createElement("span");
    probe.style.color = c;
    document.body.appendChild(probe);
    const want = getComputedStyle(probe).color;
    probe.remove();
    return { want, got: getComputedStyle(el).backgroundColor };
  }, color!);
  expect(rgb.got).toBe(rgb.want);
  const before = await row.innerText();

  // saved content carries only the id
  const saved = await pollDoc(sajol, doc.id, (d) => nodesOf(d.content, "taskEmbed").length === 1 && nodesOf(d.content, "taskEmbed")[0]!.attrs?.taskId === task.id, "embed saved with the task id");
  expect(nodesOf(saved.content, "taskEmbed")[0]!.attrs).toEqual({ taskId: task.id });
  expect(JSON.stringify(saved.content)).not.toContain(`Hero banner ${tag}`);

  // reload: the card re-fetches and renders identically
  await page.reload();
  await expect(editorOf(page)).toBeVisible();
  const again = card(page).locator(".doc-task-row");
  await expect(again.getByRole("combobox")).toHaveValue(inProgress.id);
  await expect(again.locator(".doc-task-ref")).toHaveText(read.reference!);
  expect(await again.innerText()).toBe(before);
});

test("TC-14-02 Change task status from the embedded card", async ({ as, api, baseline, caseDrift }) => {
  caseDrift("TC-14-01's state is arranged through the API (throwaway project/task/doc). The activity wording differs from the case: a move into a Done status is recorded as action 'completed' and the task panel words it \"<name> marked this complete (In progress → Done)\", not \"changed status In progress → Done\"; the status change and the actor are as the case expects");
  test.slow();
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  const { project, statuses, task } = await projectWithTask(sajol, "Riverside", `Card status ${tag}`, { dueDate: tomorrowNoon(), assigneeIds: [baseline.people.rafi.id] });
  const inProgress = statuses.find((s) => /^in progress$/i.test(s.name))!;
  const done = statuses.find((s) => /^done$/i.test(s.name))!;
  expect(done.category).toBe("done");
  await json(await sajol.patch(`tasks/${task.id}`, { data: { statusId: inProgress.id } }), "set status");
  const doc = await makeDoc(sajol, `Sprint review ${tag}`, taskEmbedDoc(task.id), { projectId: project.id });
  const docBefore = await getDoc(sajol, doc.id);
  const page = await as("sajol");
  await openDoc(page, doc.id);
  const row = card(page).locator(".doc-task-row");
  await expect(row.getByRole("combobox")).toHaveValue(inProgress.id);
  await expect(row.locator(".doc-task-title")).not.toHaveClass(/done/); // control: not struck through before

  // 1: choose Done
  const patched = page.waitForResponse(path(`tasks/${task.id}`, "PATCH"));
  await row.getByRole("combobox").selectOption({ label: done.name });
  const res = await patched;
  expect(res.status()).toBe(200);
  expect(res.request().postDataJSON()).toEqual({ statusId: done.id });
  await expect(row.locator(".doc-task-title")).toHaveClass(/done/);
  await expect(row.getByRole("combobox")).toHaveValue(done.id);

  // 2: the task page in another tab
  const tab = await page.context().newPage();
  await tab.goto(`/t/${task.id}`);
  await expect(tab.getByText(`Card status ${tag}`).first()).toBeVisible();
  await expect(tab.getByRole("combobox").filter({ has: tab.getByRole("option", { name: done.name, selected: true }) }).first()).toBeVisible(); // the task panel's status picker shows Done

  // 3: activity
  const feed = await json<{ action: string; actor: { name: string } | null; changes: { field: string; from: string; to: string }[] }[]>(await sajol.get(`tasks/${task.id}/activity`), "task activity");
  const entry = feed.find((e) => e.changes.some((c) => c.field === "statusId" && c.to === done.id));
  expect(entry, "an activity row for the move to Done").toBeTruthy();
  expect(entry!.actor!.name).toBe("Sajol");
  expect(entry!.changes.find((c) => c.field === "statusId")).toMatchObject({ from: inProgress.id, to: done.id });
  await tab.getByRole("button", { name: "activity", exact: true }).click();
  await expect(tab.getByText(new RegExp(`Sajol\\s+marked this complete \\(${inProgress.name} → ${done.name}\\)`, "i"))).toBeVisible();

  // the doc itself was not edited
  const docAfter = await getDoc(sajol, doc.id);
  expect(docAfter.updatedAt).toBe(docBefore.updatedAt);
  expect(docAfter.content).toEqual(docBefore.content);
});

test("TC-14-06 Public share page never shows embedded task data", async ({ as, api, browser, baseline }) => {
  test.slow();
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  const f = await sharedEmbedDoc(sajol, tag, baseline.people.rafi.id);
  const { page: team } = { page: await as("sajol") };
  await openDoc(team, f.doc.id);
  // control: signed in, the same doc renders the task (so the anonymous page below really is being denied data that exists)
  await expect(card(team).getByRole("link", { name: new RegExp(f.task.title) })).toBeVisible();

  // 1-3: the anonymous view (private window, no session)
  await expectEmbedsHiddenFromPublic(browser, f, "Rafi");
});

test("TC-14-07 Member outside the task's project sees no task data", async ({ as, api, baseline, caseDrift }) => {
  caseDrift("'Company all-hands' / project 'Dotbox website' are throwaway stand-ins (a no-project doc and a new project Rafi is not on); the control adds Rafi to the project afterwards");
  test.slow();
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  const { project, task } = await projectWithTask(sajol, `Dotbox website ${tag}`, `Dotbox secret task ${tag}`);
  const doc = await makeDoc(sajol, `Company all-hands ${tag}`, taskEmbedDoc(task.id));
  expect(doc.projectId).toBeNull();
  const rafi = await api("rafi");
  expect(await rafi.get(`documents/${doc.id}`).then((r) => r.status())).toBe(200); // the doc itself is open to him

  // control: Sajol (project owner) sees the card with the title
  const admin = await as("sajol");
  await openDoc(admin, doc.id);
  await expect(card(admin).getByRole("link", { name: new RegExp(task.title) })).toBeVisible();

  // 1-2: Rafi opens the doc; the task read answers 404
  const page = await as("rafi");
  const taskCall = page.waitForResponse(path(`tasks/${task.id}`, "GET"));
  await openDoc(page, doc.id);
  expect((await taskCall).status()).toBe(404);
  expect((await rafi.get(`tasks/${task.id}`)).status()).toBe(404);
  await expect(card(page).getByText(NOT_AVAILABLE_TASK)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("body")).not.toContainText(task.title);
  await expect(page.locator("body")).not.toContainText(`Dotbox secret task`);

  // positive control: once he is on the project the same card shows the task
  await addMember(sajol, project.id, baseline.people.rafi.id);
  expect((await rafi.get(`tasks/${task.id}`)).status()).toBe(200);
  await page.reload();
  await expect(card(page).getByRole("link", { name: new RegExp(task.title) })).toBeVisible();
});

test("TC-14-09 Embedding a task id from another organisation", async ({ as, api, baseline }) => {
  test.slow();
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  // Org B: an admin of its own makes a project and a task
  const bAdmin = await ctxFor(await fresh(baseline.orgB.id, "admin"), baseline.orgB.id);
  const b = await projectWithTask(bAdmin, `Org B project ${tag}`, `Org B secret task ${tag}`);
  expect((await bAdmin.get(`tasks/${b.task.id}`)).status()).toBe(200); // control: it exists, in Org B
  const own = await makeDoc(sajol, `Org A doc ${tag}`, docOf(para("start")));

  // 1: PATCH an Org A doc with the Org B task id in a taskEmbed
  const content = taskEmbedDoc(b.task.id);
  const patched = await sajol.patch(`documents/${own.id}`, { data: { content, body: "Before\nAfter" } });
  expect(patched.status()).toBe(200); // accepted: content is opaque JSON
  expect(nodesOf((await getDoc(sajol, own.id)).content, "taskEmbed")[0]!.attrs).toEqual({ taskId: b.task.id });
  // the read is refused for Org A
  expect((await sajol.get(`tasks/${b.task.id}`)).status()).toBe(404);

  // 2: open the doc in Org A
  const page = await as("sajol");
  const call = page.waitForResponse(path(`tasks/${b.task.id}`, "GET"));
  await openDoc(page, own.id);
  expect((await call).status()).toBe(404);
  await expect(card(page).getByText(NOT_AVAILABLE_TASK)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("body")).not.toContainText(b.task.title);
  await expect(page.locator("body")).not.toContainText("Org B secret");
});
