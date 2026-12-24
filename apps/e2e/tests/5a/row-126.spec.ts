import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ADMIN_OWNER, auditOf, fullTask, json, makeSpace, tasksOfList, signedIn, statusesOf, workspace, type Ws } from "./helpers.js";

/* ---------- the ClickUp export fixture, built at test time in the importer's own column names ---------- */
const HEAD = ["Task ID", "Task Name", "Task Content", "Status", "Date Created", "Due Date", "Start Date", "Parent ID", "Assignees", "Tags", "Priority", "List Name", "Folder Name", "Space Name", "Time Estimated"];
type Row = Partial<Record<(typeof HEAD)[number], string>>;
const q = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const csvOf = (rows: Row[]) => Buffer.from([HEAD.map(q).join(","), ...rows.map((r) => HEAD.map((h) => q(r[h] ?? "")).join(","))].join("\r\n") + "\r\n", "utf8");

const LISTS = [
  { space: "Design", folder: "Q4", list: "Website" },
  { space: "Design", folder: "", list: "Mobile" },
  { space: "Ops", folder: "", list: "Hiring" },
  { space: "Ops", folder: "Admin", list: "Office" },
];
const STATUSES = ["to do", "in progress", "in review", "done", "blocked", "backlog"];
const PEOPLE = ["Rafi", "Mina", "Priya Rao", "Lee Chen", "Sam Ortiz"];

/** 300 rows: 260 tasks and 40 subtasks (rows 260..299, each under row i-260 in the same list), 2 spaces, 4 lists, 6 statuses, 5 assignees, 12 tags. */
function bigExport(tag: string): { rows: Row[]; ids: string[] } {
  const ids = Array.from({ length: 300 }, (_, i) => `cu${tag}x${i}`);
  const rows = ids.map((id, i): Row => {
    const l = LISTS[i % 4]!;
    return {
      "Task ID": id, "Task Name": `Task ${i} ${tag}`, "Task Content": `Body ${i}`, Status: STATUSES[i % 6]!, "Date Created": String(1_757_000_000_000 + i * 60_000),
      "Parent ID": i >= 260 ? ids[i - 260]! : "", Assignees: PEOPLE[i % 5]!, Tags: `tag${tag}n${i % 12}`, "List Name": l.list, "Folder Name": l.folder, "Space Name": l.space,
    };
  });
  return { rows, ids };
}
const count = <T,>(xs: T[], key: (x: T) => string) => { const m = new Map<string, number>(); for (const x of xs) m.set(key(x), (m.get(key(x)) ?? 0) + 1); return m; };

type Preview = { importId: string; filename: string; totalRows: number; subtasks: number; alreadyImported: number; lists: { key: string; space: string; folder: string; list: string; count: number; already: number; sample: string[]; statuses: { name: string; count: number }[]; suggestedListId: string | null; suggestedSpaceId: string | null }[]; assignees: { label: string; count: number; userId: string | null }[]; tags: { name: string; count: number }[]; spaces: { id: string; name: string }[]; existingLists: { id: string; name: string; spaceId: string }[]; members: { id: string; name: string }[] };
type RunResult = { created: number; skipped: number; subtasks: number; assigned: number; tagged: number; unmappedLists: string[]; errors: string[] };
const upload = (api: APIRequestContext, name: string, buf: Buffer) => api.post("import/clickup/preview", { multipart: { file: { name, mimeType: "text/csv", buffer: buf } } });
const previewOf = async (api: APIRequestContext, name: string, buf: Buffer) => json<Preview>(await upload(api, name, buf), "preview");
/** Every list of the export goes to a new list (in a new space of the same name). */
const newSpaces = (p: Preview) => Object.fromEntries(p.lists.map((l) => [l.key, { createIn: { newSpaceName: l.space || "Imported from ClickUp", listName: l.list } }]));
const run = (api: APIRequestContext, body: unknown) => api.post("import/clickup/run", { data: body });
const allTasks = async (api: APIRequestContext) => {
  const spaces = await json<{ lists: { id: string }[]; folders: { lists: { id: string }[] }[] }[]>(await api.get("spaces"), "spaces");
  const ids = spaces.flatMap((s) => [...s.lists, ...s.folders.flatMap((f) => f.lists)].map((l) => l.id));
  const parents = (await Promise.all(ids.map((id) => tasksOfList(api, id)))).flat();
  // the list returns top-level tasks, each with its subtasks inline
  return [...parents, ...parents.flatMap((t) => t.subtasks as { id: string; title: string; statusId: string | null }[])] as { id: string; title: string; statusId: string | null }[];
};
const withMembers = async (orgAId: string, name: string) => {
  const ws = await workspace(orgAId, name, "Sakif");
  const rafi = await ws.add("member", "Rafi");
  const mina = await ws.add("admin", "Mina");
  return { ws, rafi, mina };
};

test("TC-126-01 Preview a ClickUp export and see lists, statuses, people and tags", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("case says 200; POST answers 201 (NestJS default, no @HttpCode)");
  caseDrift("the 300-row export is built at test time (260 tasks + 40 subtasks, 2 spaces, 4 lists, 6 statuses, 5 assignees, 12 tags) in a throwaway workspace; admin 'Mina' stands for 'Sajol', and members 'Rafi' and 'Mina' are the two people whose names match the export's assignees.");
  const tag = uid();
  const { ws, rafi, mina } = await withMembers(baseline.orgA.id, `Import Preview ${tag}`);
  const existing = await makeSpace(ws.ownerApi, `Existing ${tag}`);
  const { rows } = bigExport(tag);
  const file = `export-${tag}.csv`;
  const buf = csvOf(rows);

  const { page, ctx } = await signedIn(browser, mina.acct);
  await page.goto("/settings?section=import");
  const posted = page.waitForResponse((r) => r.url().endsWith("/api/import/clickup/preview") && r.request().method() === "POST");
  await page.getByTestId("clickup-file").setInputFiles({ name: file, mimeType: "text/csv", buffer: buf });
  const res = await posted;
  expect([200, 201]).toContain(res.status());
  const p = (await res.json()) as Preview;
  expect(p).toMatchObject({ filename: file, totalRows: 300, subtasks: 40, alreadyImported: 0 });
  expect(p.importId.length).toBeGreaterThanOrEqual(8);
  expect(p.lists).toHaveLength(4);
  expect(p.assignees).toHaveLength(5);
  expect(p.tags).toHaveLength(12);
  expect(p.spaces).toEqual([{ id: existing.id, name: `Existing ${tag}` }]);
  expect(p.existingLists).toEqual([{ id: existing.firstListId, name: "Tasks", spaceId: existing.id }]);
  expect(p.members.map((m) => m.name).sort()).toEqual(["Mina", "Rafi", "Sakif"]);
  // exact content, derived from the rows I built
  for (const l of LISTS) {
    const mine = rows.filter((r) => r["List Name"] === l.list);
    const got = p.lists.find((x) => x.list === l.list)!;
    expect(got, l.list).toMatchObject({ space: l.space, folder: l.folder, count: mine.length, already: 0, key: `${l.space} / ${l.folder || "—"} / ${l.list}` });
    expect(got.sample, `${l.list} sample`).toEqual(mine.slice(0, 3).map((r) => r["Task Name"]));
    expect(Object.fromEntries(got.statuses.map((s) => [s.name, s.count]))).toEqual(Object.fromEntries(count(mine, (r) => r.Status!)));
  }
  expect(Object.fromEntries(p.assignees.map((a) => [a.label, a.count]))).toEqual(Object.fromEntries(count(rows, (r) => r.Assignees!)));
  expect(Object.fromEntries(p.tags.map((t) => [t.name, t.count]))).toEqual(Object.fromEntries(count(rows, (r) => r.Tags!)));
  // people are pre-matched where the name matches a member, and only there
  expect(Object.fromEntries(p.assignees.map((a) => [a.label, a.userId]))).toEqual({ Rafi: rafi.acct.id, Mina: mina.acct.id, "Priya Rao": null, "Lee Chen": null, "Sam Ortiz": null });

  // the page: summary and cards
  await expect(page.getByText(`${file} · 300 rows · 40 subtasks`, { exact: true })).toBeVisible();
  const cards = page.getByTestId("clickup-list-row");
  await expect(cards).toHaveCount(4);
  for (const l of LISTS) {
    const mine = rows.filter((r) => r["List Name"] === l.list);
    const card = cards.filter({ hasText: l.list }).first();
    await expect(card).toContainText([l.space, l.folder].filter(Boolean).join(" › "));
    await expect(card).toContainText(`${mine.length} tasks`);
    await expect(card).toContainText(`e.g. ${mine.slice(0, 3).map((r) => r["Task Name"]).join(", ")}`);
    for (const [st, n] of count(mine, (r) => r.Status!)) await expect(card.getByText(`${st} (${n})`, { exact: true })).toBeVisible();
  }
  // the People section pre-selects the matched members
  await expect(page.getByRole("heading", { name: "People" })).toBeVisible();
  const rafiRow = page.getByRole("listitem").filter({ hasText: /^Rafi \(\d+\)/ });
  await expect(rafiRow.getByRole("combobox")).toHaveValue(rafi.acct.id);
  const priyaRow = page.getByRole("listitem").filter({ hasText: /^Priya Rao \(\d+\)/ });
  await expect(priyaRow.getByRole("combobox")).toHaveValue("");
  // nothing was written by the preview
  expect(await allTasks(ws.ownerApi)).toHaveLength(0);
  await ctx.close();
});

test("TC-126-02 Import into an existing list with status mapping", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("case says 200; POST answers 201 (NestJS default, no @HttpCode)");
  caseDrift("a throwaway workspace; space 'Design' gets a list 'Website' and its default 'In Review' status is deleted first (it has no tasks), because 'create' reuses a status of the same name and the case's 'in review → create' needs the space not to have one. The result line is 'N created · … · 0 skipped' as the page prints it.");
  const tag = uid();
  const ws = await workspace(baseline.orgA.id, `Import Map ${tag}`, "Sakif");
  const design = await makeSpace(ws.ownerApi, "Design");
  const website = await json<{ id: string; name: string }>(await ws.ownerApi.post(`spaces/${design.id}/lists`, { data: { name: "Website" } }), "Website list");
  const sts = await statusesOf(ws.ownerApi, design.id);
  const todo = sts.find((s) => s.name === "To Do")!;
  const inReview = sts.find((s) => s.name === "In Review")!;
  expect((await ws.ownerApi.delete(`statuses/${inReview.id}`)).ok()).toBe(true);
  expect((await statusesOf(ws.ownerApi, design.id)).map((s) => s.name)).toEqual(["To Do", "In Progress", "Done"]);

  const rows: Row[] = [
    { "Task ID": `a${tag}`, "Task Name": `Landing page ${tag}`, Status: "to do", "List Name": "Website", "Space Name": "Design" },
    { "Task ID": `b${tag}`, "Task Name": `Review copy ${tag}`, Status: "in review", "List Name": "Website", "Space Name": "Design" },
    { "Task ID": `c${tag}`, "Task Name": `Publish ${tag}`, Status: "done", "List Name": "Website", "Space Name": "Design" },
  ];
  const { page, ctx } = await signedIn(browser, ws.owner);
  await page.goto("/settings?section=import");
  const posted = page.waitForResponse((r) => r.url().endsWith("/api/import/clickup/preview") && r.request().method() === "POST");
  await page.getByTestId("clickup-file").setInputFiles({ name: `website-${tag}.csv`, mimeType: "text/csv", buffer: csvOf(rows) });
  const preview = (await (await posted).json()) as Preview;
  expect(preview.lists[0]).toMatchObject({ suggestedListId: website.id, suggestedSpaceId: design.id });
  const card = page.getByTestId("clickup-list-row");
  await expect(card).toHaveCount(1);
  // 1: the destination is the existing list (the default, matched by name)
  await expect(card.getByRole("combobox").first()).toHaveValue("existing");
  await expect(card.getByRole("combobox").nth(1)).toHaveValue(website.id);
  // 2: statuses: "to do" -> Design's To Do; "in review" stays on create
  await card.locator("label").filter({ hasText: "to do (1)" }).getByRole("combobox").selectOption({ label: "To Do" });
  await expect(card.locator("label").filter({ hasText: "in review (1)" }).getByRole("combobox")).toHaveValue("create");
  await expect(page.getByRole("button", { name: "Import 3 tasks" })).toBeEnabled();
  const ran = page.waitForResponse((r) => r.url().endsWith("/api/import/clickup/run") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Import 3 tasks" }).click();
  const runRes = await ran;
  expect([200, 201]).toContain(runRes.status());
  const out = (await runRes.json()) as RunResult;
  expect(out).toMatchObject({ created: 3, skipped: 0, errors: [], unmappedLists: [] });
  await expect(page.getByTestId("clickup-result")).toContainText("3 created · 0 as subtasks · 0 assignments · 0 tags · 0 skipped");
  await ctx.close();

  // 3-4: the tasks in Website, the statuses of Design
  const tasks = await tasksOfList(ws.ownerApi, website.id);
  expect(tasks.map((t) => t.title).sort()).toEqual(rows.map((r) => r["Task Name"]!).sort());
  const after = await statusesOf(ws.ownerApi, design.id);
  const created = after.find((s) => s.name === "in review");
  expect(created, "a status 'in review' was created in Design").toBeTruthy();
  expect(created!.category).toBe("active");
  expect(after.map((s) => s.name)).toEqual(["To Do", "In Progress", "Done", "in review"]);
  const statusOf = (title: string) => after.find((s) => s.id === tasks.find((t) => t.title === title)!.statusId)!.name;
  expect(statusOf(`Landing page ${tag}`)).toBe("To Do");
  expect(tasks.find((t) => t.title === `Landing page ${tag}`)!.statusId).toBe(todo.id);
  expect(statusOf(`Review copy ${tag}`)).toBe("in review");
  expect(statusOf(`Publish ${tag}`)).toBe("Done");
  // the audit row
  const entry = (await auditOf(ws.ownerApi, "limit=50")).entries.find((e) => e.action === "clickup_import")!;
  expect(entry).toBeTruthy();
  expect(entry.actor).toMatchObject({ name: "Sakif" });
  expect(entry.changes).toEqual([{ field: "file", from: null, to: `website-${tag}.csv` }, { field: "created", from: null, to: 3 }, { field: "skipped", from: null, to: 0 }]);
});

test("TC-126-04 Subtasks, tags, priority, dates and estimates are preserved", async ({ baseline, uid, caseDrift }) => {
  caseDrift("the case's expected dates read 2026-09-21 / 2026-09-28, but the CSV values it gives (1758412800000 and 1759017600000 ms) are 2025-09-21 and 2025-09-28 UTC; the test asserts the dates those numbers denote. A throwaway workspace; the import goes through the API (the page's mapping UI is covered by 126-01/-02).");
  const tag = uid();
  const ws = await workspace(baseline.orgA.id, `Import Fields ${tag}`, "Sakif");
  const created = 1_757_000_000_000;
  const rows: Row[] = [
    { "Task ID": `A${tag}`, "Task Name": `Parent ${tag}`, "Task Content": `Parent body ${tag}`, Status: "to do", "Date Created": String(created - 86_400_000), "List Name": "Plan", "Space Name": "Fields" },
    { "Task ID": `B${tag}`, "Task Name": `Child ${tag}`, "Task Content": `Child body ${tag}`, Status: "to do", "Parent ID": `A${tag}`, Tags: `[design${tag}, urgent${tag}]`, Priority: "2", "Start Date": "1758412800000", "Due Date": "1759017600000", "Time Estimated": "5400000", "Date Created": String(created), "List Name": "Plan", "Space Name": "Fields" },
  ];
  const p = await previewOf(ws.ownerApi, `fields-${tag}.csv`, csvOf(rows));
  expect(p).toMatchObject({ totalRows: 2, subtasks: 1 });
  expect(p.tags.map((t) => t.name).sort()).toEqual([`design${tag}`, `urgent${tag}`]);
  const out = await json<RunResult>(await run(ws.ownerApi, { importId: p.importId, mapping: newSpaces(p) }), "run");
  expect(out).toMatchObject({ created: 2, subtasks: 1, tagged: 2, skipped: 0, errors: [] });

  const [space] = await json<{ id: string; name: string; lists: { id: string; name: string }[] }[]>(await ws.ownerApi.get("spaces"), "spaces").then((s) => s.filter((x) => x.name === "Fields"));
  const list = space!.lists.find((l) => l.name === "Plan")!;
  const tasks = await tasksOfList(ws.ownerApi, list.id);
  expect(tasks.map((t) => t.title), "the list shows the parent only; the child is its subtask").toEqual([`Parent ${tag}`]);
  const a = tasks[0]!;
  const b = await fullTask(ws.ownerApi, (a.subtasks as { id: string }[])[0]!.id);
  expect(a, "parent").toBeTruthy();
  expect(b.parentTaskId).toBe(a.id);
  expect(b.tags.map((t) => t.name).sort()).toEqual([`design${tag}`, `urgent${tag}`]);
  expect(b.priority).toBe("high");
  expect(b.startDate?.slice(0, 10)).toBe("2025-09-21");
  expect(b.dueDate?.slice(0, 10)).toBe("2025-09-28");
  expect(b.startDate).toBe("2025-09-21T00:00:00.000Z");
  expect(b.dueDate).toBe("2025-09-28T00:00:00.000Z");
  expect(b.timeEstimateMinutes).toBe(90);
  expect(b.description).toBe(`Child body ${tag}`);
  expect(new Date((b as unknown as { createdAt: string }).createdAt).getTime()).toBe(created);
  // the parent lists the subtask; the tags exist at workspace level
  expect((await fullTask(ws.ownerApi, a.id)).subtasks.map((s) => s.title)).toEqual([`Child ${tag}`]);
  const wsTags = await json<{ name: string }[]>(await ws.ownerApi.get("tags"), "tags");
  expect(wsTags.map((t) => t.name)).toEqual(expect.arrayContaining([`design${tag}`, `urgent${tag}`]));
  // the parent kept its own defaults
  expect((await fullTask(ws.ownerApi, a.id)).tags).toEqual([]);
  expect((await fullTask(ws.ownerApi, a.id)).priority).toBeNull();
});

test("TC-126-05 Re-running the same file skips already imported tasks", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("a throwaway workspace; the first import of the 300-row file goes through the API, the second upload goes through the page (summary, disabled button), and the second run through the API because the page's button is disabled. Task counts are read over every list of the workspace.");
  const tag = uid();
  const { ws, mina } = await withMembers(baseline.orgA.id, `Import Twice ${tag}`);
  const { rows } = bigExport(tag);
  const buf = csvOf(rows);
  const p1 = await previewOf(ws.ownerApi, `big-${tag}.csv`, buf);
  expect(p1.alreadyImported).toBe(0);
  const first = await json<RunResult>(await run(ws.ownerApi, { importId: p1.importId, mapping: newSpaces(p1) }), "first run");
  expect(first).toMatchObject({ created: 300, skipped: 0, subtasks: 40, errors: [] });
  const before = await allTasks(ws.ownerApi);
  expect(before).toHaveLength(300);
  const lists = (await json<{ lists: { id: string }[] }[]>(await ws.ownerApi.get("spaces"), "spaces")).flatMap((s) => s.lists);

  // 1-2: the same file on the page
  const { page, ctx } = await signedIn(browser, mina.acct);
  await page.goto("/settings?section=import");
  const posted = page.waitForResponse((r) => r.url().endsWith("/api/import/clickup/preview") && r.request().method() === "POST");
  await page.getByTestId("clickup-file").setInputFiles({ name: `big-${tag}.csv`, mimeType: "text/csv", buffer: buf });
  const p2 = (await (await posted).json()) as Preview;
  expect(p2.alreadyImported).toBe(300);
  await expect(page.getByText(`big-${tag}.csv · 300 rows · 40 subtasks · 300 already imported (will be skipped)`, { exact: true })).toBeVisible();
  const button = page.getByTestId("clickup-run");
  await expect(button).toHaveText("Import 0 tasks");
  await expect(button).toBeDisabled();
  await ctx.close();

  // 3: via the API a run skips all 300
  const mapping = Object.fromEntries(p2.lists.map((l) => [l.key, { listId: l.suggestedListId ?? lists[0]!.id }]));
  expect(Object.values(mapping).every((m) => Boolean(m.listId))).toBe(true);
  const second = await json<RunResult>(await run(ws.ownerApi, { importId: p2.importId, mapping }), "second run");
  expect(second).toMatchObject({ created: 0, skipped: 300, errors: [] });
  const after = await allTasks(ws.ownerApi);
  expect(after).toHaveLength(300);
  expect(after.map((t) => t.id).sort()).toEqual(before.map((t) => t.id).sort());
  // the audit rows: 300 created, then 0 created / 300 skipped
  const imports = (await auditOf(ws.ownerApi, "limit=50")).entries.filter((e) => e.action === "clickup_import");
  expect(imports).toHaveLength(2);
  expect(imports[0]!.changes.map((c) => c.to)).toEqual([`big-${tag}.csv`, 0, 300]);
});

test("TC-126-09 Members cannot import", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("a throwaway workspace; the admin's own preview (a valid importId) is the positive control and the id Rafi tries to run, so the 403 can only be the role.");
  const tag = uid();
  const { ws, rafi } = await withMembers(baseline.orgA.id, `Import RBAC ${tag}`);
  const rows: Row[] = [{ "Task ID": `m${tag}`, "Task Name": `Member import ${tag}`, Status: "to do", "List Name": "L", "Space Name": "S" }];
  const buf = csvOf(rows);
  const adminPreview = await previewOf(ws.ownerApi, `rbac-${tag}.csv`, buf);

  // 1: the page
  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto("/settings?section=import");
  await expect(page.getByText("Only owners and admins can import data.", { exact: true })).toBeVisible();
  await expect(page.getByTestId("clickup-file")).toHaveCount(0);
  await ctx.close();
  // 2-3: the API
  const pre = await upload(rafi.api, `rbac-${tag}.csv`, buf);
  expect(pre.status()).toBe(403);
  expect(((await pre.json()) as { message: string }).message).toBe(MESSAGE_403_ADMIN_OWNER);
  const body = { importId: adminPreview.importId, mapping: newSpaces(adminPreview) };
  const ran = await run(rafi.api, body);
  expect(ran.status()).toBe(403);
  expect(((await ran.json()) as { message: string }).message).toBe(MESSAGE_403_ADMIN_OWNER);
  // read-back: nothing was created and the admin's session is intact
  expect(await allTasks(ws.ownerApi)).toHaveLength(0);
  const control = await json<RunResult>(await run(ws.ownerApi, body), "admin run");
  expect(control).toMatchObject({ created: 1, skipped: 0 });
  expect((await allTasks(ws.ownerApi)).map((t) => t.title)).toEqual([`Member import ${tag}`]);
});

test("TC-126-10 Mapping cannot target another organisation's list or space", async ({ baseline, uid, caseDrift }) => {
  caseDrift("org A and org B are two throwaway workspaces (owners 'Sakif' and 'Omar', both admins of their own); B has a space S_B with a list L_B.");
  const tag = uid();
  const a = await workspace(baseline.orgA.id, `Import Tenant A ${tag}`, "Sakif");
  const b = await workspace(baseline.orgA.id, `Import Tenant B ${tag}`, "Omar");
  const sb = await makeSpace(b.ownerApi, `B space ${tag}`);
  const lb = await json<{ id: string }>(await b.ownerApi.post(`spaces/${sb.id}/lists`, { data: { name: `B list ${tag}` } }), "B list");
  const rows: Row[] = [{ "Task ID": `t${tag}`, "Task Name": `Foreign target ${tag}`, Status: "to do", "List Name": "Web", "Space Name": "Mine" }];
  const p = await previewOf(a.ownerApi, `tenant-${tag}.csv`, csvOf(rows));
  const key = p.lists[0]!.key;
  const bBefore = await json<{ id: string; lists: { id: string }[] }[]>(await b.ownerApi.get("spaces"), "B spaces");
  const bTasksBefore = (await Promise.all(bBefore.flatMap((s) => s.lists).map((l) => tasksOfList(b.ownerApi, l.id)))).flat().length;
  const aSpacesBefore = (await json<unknown[]>(await a.ownerApi.get("spaces"), "A spaces")).length;

  // 1
  const r1 = await run(a.ownerApi, { importId: p.importId, mapping: { [key]: { listId: lb.id } } });
  expect(r1.status()).toBe(400);
  expect(((await r1.json()) as { message: string }).message).toBe(`Target list not found for "${key}"`);
  // 2: expected 400/404
  const r2 = await run(a.ownerApi, { importId: p.importId, mapping: { [key]: { createIn: { spaceId: sb.id, listName: "X" } } } });
  expect([400, 404], `a foreign space is refused (got ${r2.status()} ${await r2.text()})`).toContain(r2.status());

  // read-back: nothing created in B (lists, tasks) and nothing in A
  const bAfter = await json<{ id: string; lists: { id: string; name: string }[] }[]>(await b.ownerApi.get("spaces"), "B spaces after");
  expect(bAfter.flatMap((s) => s.lists).map((l) => l.id).sort()).toEqual(bBefore.flatMap((s) => s.lists).map((l) => l.id).sort());
  const bTasksAfter = (await Promise.all(bAfter.flatMap((s) => s.lists).map((l) => tasksOfList(b.ownerApi, l.id)))).flat().length;
  expect(bTasksAfter).toBe(bTasksBefore);
  expect(await allTasks(a.ownerApi)).toHaveLength(0);
  expect((await json<unknown[]>(await a.ownerApi.get("spaces"), "A spaces after")).length).toBe(aSpacesBefore);
  // positive control: the same session still imports into A's own new list
  const ok = await json<RunResult>(await run(a.ownerApi, { importId: p.importId, mapping: { [key]: { createIn: { newSpaceName: "Mine", listName: "Web" } } } }), "control run");
  expect(ok).toMatchObject({ created: 1, skipped: 0 });
  expect((await allTasks(a.ownerApi)).map((t) => t.title)).toEqual([`Foreign target ${tag}`]);
});

test("TC-126-11 Import session from another organisation cannot be run", async ({ baseline, uid, caseDrift }) => {
  caseDrift("org A and org B are two throwaway workspaces (owners 'Sakif' and 'Omar'); the owners stand for the two admins.");
  const tag = uid();
  const a = await workspace(baseline.orgA.id, `Import Session A ${tag}`, "Sakif");
  const b = await workspace(baseline.orgA.id, `Import Session B ${tag}`, "Omar");
  const rows: Row[] = [{ "Task ID": `s${tag}`, "Task Name": `Session task ${tag}`, Status: "to do", "List Name": "Web", "Space Name": "Mine" }];
  const p = await previewOf(a.ownerApi, `session-${tag}.csv`, csvOf(rows));
  // 1: B runs A's importId
  const res = await run(b.ownerApi, { importId: p.importId, mapping: {} });
  expect(res.status()).toBe(404);
  expect(((await res.json()) as { message: string }).message).toBe("Preview expired - upload the file again");
  expect(await allTasks(b.ownerApi)).toHaveLength(0);
  // A's session remains usable
  const ok = await json<RunResult>(await run(a.ownerApi, { importId: p.importId, mapping: newSpaces(p) }), "A run");
  expect(ok).toMatchObject({ created: 1, skipped: 0 });
  expect((await allTasks(a.ownerApi)).map((t) => t.title)).toEqual([`Session task ${tag}`]);
  expect(await allTasks(b.ownerApi)).toHaveLength(0);
  void (null as unknown as Ws);
});
