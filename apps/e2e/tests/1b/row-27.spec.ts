import type { Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { activityOf, dragTo, json, makeTask, midnightUtc, pinClock, project, signedIn, statusesOf, taskById, tasksOfList, workspace } from "./helpers.js";

/** A day of the calendar month the browser will show (the run's own month), as YYYY-MM-DD. */
const monthDay = (day: number) => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
};
const dueLabel = (day: string) => new Date(midnightUtc(day)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const column = (page: Page, name: string) => page.locator("div.w-72").filter({ has: page.locator("span.font-semibold", { hasText: new RegExp(`^${name}$`) }) });
const dayCell = (page: Page, day: number) => page.locator("div.min-h-\\[96px\\]").filter({ has: page.getByText(String(day), { exact: true }) });
const ACTIVE_TAB = /(^|\s)bg-muted(\s|$)/;

test("TC-27-01 Switch layouts and keep filters", async ({ browser, baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Layouts Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const statuses = await statusesOf(ws.ownerApi, p.spaceId);
  const due = monthDay(12);
  const high: string[] = [];
  const other: string[] = [];
  const priorities = ["high", "high", "high", "high", "normal", "normal", "low", "low", "urgent", "urgent", null, null] as const; // 12 tasks, 4 of them High
  for (const [i, pr] of priorities.entries()) {
    const title = `Task ${i} ${uid()}`;
    await makeTask(ws.ownerApi, p.listId, title, { priority: pr, statusId: statuses[i % statuses.length]!.id, dueDate: midnightUtc(due) });
    (pr === "high" ? high : other).push(title);
  }

  const { page, ctx } = await signedIn(browser, rafi.acct, { pin: true });
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("response", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/") && r.status() >= 400) problems.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
  });
  await page.goto(`/l/${p.listId}`);
  await expect(page.getByText(high[0]!, { exact: true })).toBeVisible();
  await page.getByText("Priority:").locator("..").getByRole("combobox").selectOption({ label: "High" });

  for (const layout of ["Board", "Calendar", "Table", "List"]) {
    await page.getByRole("button", { name: layout, exact: true }).click();
    await expect(page.getByRole("button", { name: layout, exact: true }), `${layout} tab is highlighted`).toHaveClass(ACTIVE_TAB);
    for (const other_ of ["List", "Board", "Table", "Calendar"].filter((l) => l !== layout)) await expect(page.getByRole("button", { name: other_, exact: true })).not.toHaveClass(ACTIVE_TAB);
    await expect(page.getByText("4 of 12 shown"), `${layout}: shown count`).toBeVisible();
    for (const t of high) await expect(page.getByText(t, { exact: true }).first(), `${layout}: ${t}`).toBeVisible();
    for (const t of other) await expect(page.getByText(t, { exact: true }), `${layout}: ${t} is filtered out`).toHaveCount(0);
    await expect(page.getByText("Priority:").locator("..").getByRole("combobox")).toHaveValue("high"); // the filter survives the switch
  }
  expect(problems, "no failed requests or page errors while switching").toEqual([]);
  await ctx.close();
});

test("TC-27-03 Board drag changes status optimistically", async ({ browser, baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Board Drag Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const statuses = await statusesOf(ws.ownerApi, p.spaceId);
  const todo = statuses.find((s) => s.name === "To Do")!;
  const inProgress = statuses.find((s) => s.name === "In Progress")!;
  const title = `PM-143 drag ${uid()}`;
  const task = await makeTask(ws.ownerApi, p.listId, title, { statusId: todo.id });
  await makeTask(ws.ownerApi, p.listId, `Other todo A ${uid()}`, { statusId: todo.id });
  await makeTask(ws.ownerApi, p.listId, `Other todo B ${uid()}`, { statusId: todo.id });
  await makeTask(ws.ownerApi, p.listId, `Already moving ${uid()}`, { statusId: inProgress.id });

  const { page, ctx } = await signedIn(browser, rafi.acct);
  // Hold the PATCH so the optimistic move is observable before the server answers.
  await page.route(`**/api/tasks/${task.id}`, async (route) => {
    if (route.request().method() === "PATCH") await new Promise((r) => setTimeout(r, 1200));
    await route.continue();
  });
  await page.goto(`/l/${p.listId}`);
  await page.getByRole("button", { name: "Board", exact: true }).click();
  const todoCol = column(page, "To Do");
  const progCol = column(page, "In Progress");
  const count = (col: ReturnType<typeof column>) => col.locator("div.mb-2 > span.text-xs");
  await expect(count(todoCol)).toHaveText("3");
  await expect(count(progCol)).toHaveText("1");

  const card = todoCol.locator("div.cursor-grab").filter({ hasText: title });
  const patchBodies: unknown[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === `/api/tasks/${task.id}` && r.method() === "PATCH") patchBodies.push(r.postDataJSON());
  });
  const answered = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/tasks/${task.id}` && r.request().method() === "PATCH");
  await dragTo(page, card, progCol.locator("div.min-h-24"), async () => {
    await expect(progCol.locator("div.min-h-24"), "target column shows the indigo drop ring").toHaveClass(/ring-indigo-200/);
  });
  // Optimistic: the card is already in "In Progress" and the counts moved while the PATCH is still held.
  await expect(progCol.getByText(title, { exact: true })).toBeVisible();
  await expect(count(progCol)).toHaveText("2");
  await expect(count(todoCol)).toHaveText("2");
  const res = await answered;
  expect(res.status()).toBe(200);
  expect(patchBodies).toEqual([{ statusId: inProgress.id }]);
  await expect(progCol.getByText(title, { exact: true })).toBeVisible(); // still there after the server answered
  expect((await taskById(ws.ownerApi, task.id)).statusId).toBe(inProgress.id);

  await progCol.getByText(title, { exact: true }).click();
  await page.getByTestId("task-panel").getByRole("button", { name: "activity" }).click();
  await expect(page.getByTestId("task-panel").getByText("moved To Do → In Progress")).toBeVisible();
  await ctx.close();
  const act = JSON.stringify(await activityOf(ws.ownerApi, task.id));
  expect(act).toContain(inProgress.id);
});

test("TC-27-05 Calendar reschedule and unschedule by drag", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("The case names 2026-09-22 / 25 Sep / 23 Sep. The calendar opens on the browser's current month, so the same flow runs on days 12, 15 and 14 of the run's own month (a mid-month day appears exactly once in the six-week grid); the expected bodies are the same shape (<YYYY-MM>-15T00:00:00.000Z, <YYYY-MM>-14T00:00:00.000Z, null).");
  const ws = await workspace(baseline.orgA.id, "Calendar Drag Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const dated = `PM-143 dated ${uid()}`;
  const undated = `PM-150 undated ${uid()}`;
  const t143 = await makeTask(ws.ownerApi, p.listId, dated, { dueDate: midnightUtc(monthDay(12)) });
  const t150 = await makeTask(ws.ownerApi, p.listId, undated);

  const { page, ctx } = await signedIn(browser, rafi.acct, { pin: true });
  const bodies: { id: string; body: any }[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (r.method() === "PATCH" && u.pathname.startsWith("/api/tasks/")) bodies.push({ id: u.pathname.split("/").pop()!, body: r.postDataJSON() });
  });
  await page.goto(`/l/${p.listId}`);
  await page.getByRole("button", { name: "Calendar", exact: true }).click();
  const tray = page.locator("div.w-56");
  await expect(dayCell(page, 12).getByText(dated)).toBeVisible();
  await expect(tray.getByText(undated)).toBeVisible();

  await dragTo(page, dayCell(page, 12).locator("div.cursor-grab").filter({ hasText: dated }), dayCell(page, 15));
  await expect(dayCell(page, 15).getByText(dated)).toBeVisible();
  await dragTo(page, tray.locator("div.cursor-grab").filter({ hasText: undated }), dayCell(page, 14));
  await expect(dayCell(page, 14).getByText(undated)).toBeVisible();
  await dragTo(page, dayCell(page, 15).locator("div.cursor-grab").filter({ hasText: dated }), tray);
  await expect(tray.getByText(dated)).toBeVisible();

  expect(bodies).toEqual([
    { id: t143.id, body: { dueDate: midnightUtc(monthDay(15)) } },
    { id: t150.id, body: { dueDate: midnightUtc(monthDay(14)) } },
    { id: t143.id, body: { dueDate: null } },
  ]);
  // The List view's Due cells agree (with the server, after a fresh read).
  await page.reload();
  await page.getByRole("button", { name: "List", exact: true }).click();
  const rowOf = (t: string) => page.getByRole("button").filter({ hasText: t }).first();
  await expect(rowOf(undated).getByText(dueLabel(monthDay(14)), { exact: true })).toBeVisible();
  await expect(rowOf(dated).getByText("—", { exact: true }).first()).toBeVisible();
  await ctx.close();
  const rows = await tasksOfList(ws.ownerApi, p.listId);
  expect(rows.find((t) => t.id === t143.id)!.dueDate).toBeNull();
  expect(rows.find((t) => t.id === t150.id)!.dueDate).toBe(midnightUtc(monthDay(14)));
});

test("TC-27-09 Guest can view but not drag", async ({ browser, baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Guest Board Co");
  const nadia = await ws.add("guest", "Nadia");
  const p = await project(ws, "Riverside", [{ acct: nadia.acct, role: "viewer" }]);
  const statuses = await statusesOf(ws.ownerApi, p.spaceId);
  const todo = statuses.find((s) => s.name === "To Do")!;
  const title = `Guest card ${uid()}`;
  const task = await makeTask(ws.ownerApi, p.listId, title, { statusId: todo.id });
  // "Ops": a workspace space with no project, holding a task the guest must not see.
  const ops = await json<{ id: string; firstListId: string }>(await ws.ownerApi.post("spaces", { data: { name: "Ops" } }), "create Ops space");
  const opsTitle = `Ops secret ${uid()}`;
  await makeTask(ws.ownerApi, ops.firstListId, opsTitle);

  const { page, ctx } = await signedIn(browser, nadia.acct);
  await page.goto(`/l/${p.listId}`);
  await page.getByRole("button", { name: "Board", exact: true }).click();
  const todoCol = column(page, "To Do");
  const progCol = column(page, "In Progress");
  await expect(todoCol.getByText(title, { exact: true })).toBeVisible(); // the board renders
  const answered = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/tasks/${task.id}` && r.request().method() === "PATCH");
  await dragTo(page, todoCol.locator("div.cursor-grab").filter({ hasText: title }), progCol.locator("div.min-h-24"));
  const res = await answered;
  expect(res.status()).toBe(403);
  await expect(todoCol.getByText(title, { exact: true }), "the card snaps back").toBeVisible();
  await expect(progCol.getByText(title, { exact: true })).toHaveCount(0);
  expect((await taskById(ws.ownerApi, task.id)).statusId).toBe(todo.id);

  // The Ops list: API 404, page shows no tasks.
  const list = await nadia.api.get(`tasks?listId=${ops.firstListId}`);
  expect(list.status()).toBe(404);
  expect(((await list.json()) as { message: string }).message).toBe("List not found");
  await page.goto(`/l/${ops.firstListId}`);
  await expect(page.getByText("Loading tasks…")).toHaveCount(0);
  await expect(page.getByText(opsTitle)).toHaveCount(0);
  await expect(page.locator("div[role=button]"), "no task rows at all").toHaveCount(0);
  await ctx.close();
});

test("TC-27-10 Non-member cannot load another project's list", async ({ browser, baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Other Project List Co");
  const rafi = await ws.add("member", "Rafi");
  const mine = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const harbour = await project(ws, "Harbour", []);
  const myTitle = `Mine ${uid()}`;
  const secret = `Harbour secret ${uid()}`;
  await makeTask(ws.ownerApi, mine.listId, myTitle);
  await makeTask(ws.ownerApi, harbour.listId, secret);

  expect(await tasksOfList(rafi.api, mine.listId), "positive control: his own list loads").toHaveLength(1);
  const res = await rafi.api.get(`tasks?listId=${harbour.listId}`);
  expect(res.status()).toBe(404);
  expect(((await res.json()) as { message: string }).message).toBe("List not found");

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto(`/l/${mine.listId}`);
  await expect(page.getByText(myTitle, { exact: true })).toBeVisible();
  await page.goto(`/l/${harbour.listId}`);
  await expect(page.getByText("Loading tasks…")).toHaveCount(0);
  await expect(page.getByText(secret)).toHaveCount(0);
  await expect(page.getByText("Harbour")).toHaveCount(0); // not even the project's name
  await ctx.close();
});

test("TC-27-11 Cross-tenant list is unreachable", async ({ baseline, uid, caseDrift }) => {
  caseDrift("Route path moved: the case's GET /statuses?spaceId=<space> is GET /api/spaces/:id/statuses in this API (no /statuses route exists). Expected behaviour is unchanged and checked there.");
  const a = await workspace(baseline.orgA.id, "Tenant A Lists");
  const b = await workspace(baseline.orgA.id, "Tenant B Lists", "Olga");
  const pa = await project(a, "Riverside", []);
  const title = `Org A secret ${uid()}`;
  await makeTask(a.ownerApi, pa.listId, title);
  const bMember = await b.add("member", "Bea");
  // Positive control: org A sees its own title.
  expect((await tasksOfList(a.ownerApi, pa.listId)).map((t) => t.title)).toContain(title);

  for (const [who, api] of [["owner", b.ownerApi], ["member", bMember.api]] as const) {
    const tasks = await api.get(`tasks?listId=${pa.listId}`);
    expect([200, 404], `${who}: GET /tasks?listId= answered ${tasks.status()}`).toContain(tasks.status());
    expect(await tasks.text(), `${who}: tasks body`).not.toContain(title);
    if (tasks.status() === 200) expect(await tasks.json()).toEqual([]);
    // The case's GET /statuses?spaceId= is GET /spaces/:id/statuses in this API.
    const statuses = await api.get(`spaces/${pa.spaceId}/statuses`);
    expect([200, 404], `${who}: statuses answered ${statuses.status()}`).toContain(statuses.status());
    if (statuses.status() === 200) expect(await statuses.json()).toEqual([]);
  }
});
