import { test, expect } from "../../src/fixtures.js";
import { csvRows, csvTable, exportCsv, json, listRow, makeTask, mkTag, project, signedIn, tasksOfList, utcDay, workspace } from "./helpers.js";

const HEADER = "Reference,Title,Status,Priority,Assignees,Tags,Start date,Due date,Estimate (h),Logged (h),Done,Description";
const HEADER_CELLS = HEADER.split(",");

test("TC-127-01 Export reflects the filtered, searched and sorted set", async ({ browser, baseline, uid, caseDrift, finding }) => {
  caseDrift("a throwaway workspace; 'Sajol' is the owner 'Sajol'. The task list page of this build has Priority, Assignee and Tag filters and a Sort control, but NO status filter and NO search box, so the case's 'status In progress + search home' cannot be set. The test uses the Priority filter (High) for the filter, and the Sort control (Due date) for the sort; seven tasks, so the filter changes the count (7 → 5) and the sort changes the order. The exported rows are compared with what the page shows.");
  finding("The exported file is NOT in the on-screen order: ExportCsvButton is fed `filtered` (the filter result in the list's own position order) and the Sort control is applied later, inside ListView/TableView, so with Sort = Due date the page shows the tasks sorted while the CSV keeps creation order. The case expects 'exactly N rows in the on-screen order'. Separately, the list page has no search box and no status filter, which the case's preconditions assume.");
  const tag = uid();
  const ws = await workspace(baseline.orgA.id, `CSV List Co ${tag}`, "Sajol");
  const p = await project(ws, `Riverside ${tag}`);
  const spec: [string, string, string | null][] = [
    [`Home hero ${tag}`, "high", "2027-03-12"],
    [`Pricing page ${tag}`, "normal", "2027-03-05"],
    [`Home footer ${tag}`, "high", "2027-03-01"],
    [`Contact form ${tag}`, "high", "2027-03-20"],
    [`Home banner ${tag}`, "high", "2027-03-08"],
    [`Blog ${tag}`, "low", "2027-02-01"],
    [`About ${tag}`, "high", null],
  ];
  for (const [title, priority, due] of spec) await makeTask(ws.ownerApi, p.listId, title, { priority, ...(due ? { dueDate: `${due}T00:00:00.000Z` } : {}) });
  // the data really is in creation order on the server (the export's own order)
  expect((await tasksOfList(ws.ownerApi, p.listId)).map((t) => t.title)).toEqual(spec.map((s) => s[0]));
  const expectedScreen = [`Home footer ${tag}`, `Home banner ${tag}`, `Home hero ${tag}`, `Contact form ${tag}`, `About ${tag}`]; // High, by due date, undated last

  const { page, ctx } = await signedIn(browser, ws.owner);
  await page.goto(`/l/${p.listId}`);
  await expect(listRow(page, `Blog ${tag}`)).toBeVisible();
  // before any filter: the button counts all seven
  await expect(page.getByTestId("export-csv")).toHaveText("⇩ Export CSV (7)");
  await page.getByLabel("Priority:").selectOption({ label: "High" });
  await page.getByLabel("Sort:").selectOption({ label: "Due date" });
  await expect(page.getByText("5 of 7 shown", { exact: true })).toBeVisible();
  // the page shows the High tasks sorted by due date
  const rows = page.getByRole("button").filter({ has: page.getByRole("checkbox", { name: "Select task" }) });
  await expect(rows).toHaveCount(5);
  const screen = (await rows.allInnerTexts()).map((t) => spec.map((s) => s[0]).find((title) => t.includes(title))!);
  expect(screen, "on-screen order").toEqual(expectedScreen);

  // 1: the label; 2-3: the file
  await expect(page.getByTestId("export-csv")).toHaveText("⇩ Export CSV (5)");
  const out = await exportCsv(page);
  expect(out.label).toBe("⇩ Export CSV (5)");
  expect(out.name).toBe(`tasks-${utcDay(0)}.csv`);
  expect(out.apiCalls, "no API request is made by the export").toEqual([]);
  const table = csvTable(out.text);
  expect(table.headers.join(",")).toBe(HEADER);
  expect(table.rows).toHaveLength(5);
  expect(table.rows.map((r) => r.Priority)).toEqual(["high", "high", "high", "high", "high"]);
  expect(new Set(table.rows.map((r) => r.Title)), "the same five tasks").toEqual(new Set(expectedScreen));
  expect(Object.fromEntries(table.rows.map((r) => [r.Title, r["Due date"]]))).toEqual({ [`Home footer ${tag}`]: "2027-03-01", [`Home banner ${tag}`]: "2027-03-08", [`Home hero ${tag}`]: "2027-03-12", [`Contact form ${tag}`]: "2027-03-20", [`About ${tag}`]: "" });
  // the order of the rows is the on-screen order
  expect.soft(table.rows.map((r) => r.Title), "file order equals the on-screen order").toEqual(screen);
  await ctx.close();
});

/** Every \n outside a quoted cell must be preceded by \r. */
function rowsEndWithCrlf(text: string) {
  let quoted = false;
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === "\n") { if (text[i - 1] !== "\r") return -1; n++; }
  }
  return n;
}

test("TC-127-03 Special characters survive Excel and Sheets", async ({ browser, baseline, uid, caseDrift, blocked }) => {
  caseDrift("The byte-level clauses are asserted in full (what those apps need from the file): the UTF-8 BOM (EF BB BF), CRLF row ends, RFC-4180 quoting, one parsed record per task with the right number of cells, and the accents intact as UTF-8. A throwaway workspace; the tags 'Q3; launch' and 'other' are on the same task. The case names no formula escaping; four tasks whose titles start with = + - @ are exported too and what the file does with them is a T13 note.");
  const tag = uid();
  const ws = await workspace(baseline.orgA.id, `CSV Chars Co ${tag}`, "Sakif");
  const p = await project(ws, `Riverside ${tag}`);
  const title = `Café, "quoted" ${tag}`;
  const description = `first line ${tag}\nsecond line ${tag}`;
  const main = await makeTask(ws.ownerApi, p.listId, title, { description });
  for (const name of ["Q3; launch", "other"]) {
    const t = await mkTag(ws.ownerApi, name);
    await json(await ws.ownerApi.post(`tasks/${main.id}/tags`, { data: { tagId: t.id } }), `tag ${name}`);
  }
  const probes = [`=1+1 ${tag}`, `+1 ${tag}`, `-2 ${tag}`, `@cmd ${tag}`];
  for (const t of probes) await makeTask(ws.ownerApi, p.listId, t);

  const { page, ctx } = await signedIn(browser, ws.owner);
  await page.goto(`/l/${p.listId}`);
  await expect(page.getByTestId("export-csv")).toHaveText("⇩ Export CSV (5)");
  const out = await exportCsv(page);
  await ctx.close();

  // bytes
  expect([...out.raw.subarray(0, 3)].map((b) => b.toString(16))).toEqual(["ef", "bb", "bf"]);
  expect(out.raw.subarray(3, 3 + HEADER.length).toString("utf8")).toBe(HEADER);
  expect(out.text.endsWith("\r\n")).toBe(true);
  const crlf = rowsEndWithCrlf(out.text);
  expect(crlf, "every row ends with CRLF (the header and 5 tasks)").toBe(6);
  // the title cell, as written in the file
  expect(out.text).toContain(`"Café, ""quoted"" ${tag}"`);
  expect(out.raw.includes(Buffer.from("Café", "utf8"))).toBe(true);
  expect(out.text).toContain(`"first line ${tag}\nsecond line ${tag}"`);
  // parsed: one record per task, 12 cells each
  const all = csvRows(out.text);
  expect(all).toHaveLength(6);
  expect(all.every((r) => r.length === HEADER_CELLS.length)).toBe(true);
  const table = csvTable(out.text);
  const row = table.rows.find((r) => r.Title === title)!;
  expect(row, "the accented, quoted title survives").toBeTruthy();
  expect(row.Description).toBe(description);
  expect(row.Tags).toBe("Q3; launch; other");
  expect(table.rows.map((r) => r.Title).sort()).toEqual([title, ...probes].sort());

  // T13 (never the verdict): what the file does with cells that a spreadsheet would read as formulas
  try {
    const raw = Object.fromEntries(table.rows.filter((r) => probes.includes(r.Title)).map((r) => [r.Title.split(" ")[0], r.Title.slice(0, 1)]));
    test.info().annotations.push({ type: "T13", description: `titles starting with = + - @ are written as-is (no leading apostrophe or escaping): ${JSON.stringify(raw)}` });
  } catch { /* a note must never fail the case */ }

  blocked("no-spreadsheet-app: the clause 'open in Excel and Google Sheets: both apps show one row per task with correct accents' needs Excel and Google Sheets, which this stack cannot run. Asserted before this point: BOM EF BB BF, CRLF row ends, RFC-4180 quoting of the title and the two-line description, accents as UTF-8, 6 records of 12 cells, tags joined 'Q3; launch; other'.");
});

test("TC-127-07 Member exports only what they can see", async ({ browser, baseline, uid, caseDrift, finding }) => {
  finding("Time Tracking shows and exports other people's time to a member: the page calls GET /time/entries with no userId, and TimeService.list only restricts by user when a userId is given (resolveUser returns undefined for none), so Rafi, who is not on Harbour, receives the owner's Harbour entries (project name, task title, note) in the API response, on the page and in the CSV. The case expects 'his own entries only'. Rafi's task lists and the project overview ARE filtered by project access.");
  caseDrift("a throwaway workspace: owner 'Sakif', member 'Rafi' on 'Riverside' only, and a second project 'Harbour' that Rafi is not on. 'Open a shared list / Workspace view' is Riverside's list page plus the Workspace overview page (/overview); both exports are made by Rafi and the owner (positive control). The Time Tracking page lists the signed-in person's entries of the last 14 days; time is logged one day before the run.");
  const tag = uid();
  const ws = await workspace(baseline.orgA.id, `CSV RBAC Co ${tag}`, "Sakif");
  const rafi = await ws.add("member", "Rafi");
  const riverside = await project(ws, `Riverside ${tag}`, [{ acct: rafi.acct }]);
  const harbour = await project(ws, `Harbour ${tag}`);
  const rTask = await makeTask(ws.ownerApi, riverside.listId, `Riverside task ${tag}`);
  const rTask2 = await makeTask(ws.ownerApi, riverside.listId, `Riverside second ${tag}`);
  const hTask = await makeTask(ws.ownerApi, harbour.listId, `Harbour task ${tag}`);
  const day = `${utcDay(-1)}T09:00:00.000Z`;
  const log = async (api: typeof ws.ownerApi, projectId: string, taskId: string, note: string) => json(await api.post("time/entries", { data: { projectId, taskId, startedAt: day, durationSeconds: 3600, description: note } }), `time ${note}`);
  await log(rafi.api, riverside.id, rTask.id, `Rafi own time ${tag}`);
  await log(ws.ownerApi, riverside.id, rTask.id, `Sakif on Riverside ${tag}`);
  await log(ws.ownerApi, harbour.id, hTask.id, `Sakif on Harbour ${tag}`);

  // the API the pages read from, as Rafi (controls: the owner sees everything)
  expect((await rafi.api.get(`tasks?listId=${harbour.listId}`)).status(), "Harbour list as Rafi").toBe(404);
  expect((await tasksOfList(ws.ownerApi, harbour.listId)).map((t) => t.title)).toEqual([`Harbour task ${tag}`]);
  const projectsRafi = await json<{ name: string }[]>(await rafi.api.get("projects"), "projects as Rafi");
  expect(projectsRafi.map((x) => x.name)).toEqual([`Riverside ${tag}`]);
  const projectsOwner = await json<{ name: string }[]>(await ws.ownerApi.get("projects"), "projects as owner");
  expect(projectsOwner.map((x) => x.name).sort()).toEqual([`Harbour ${tag}`, `Riverside ${tag}`]);
  const from = utcDay(-13);
  const timeRafi = await json<{ description: string }[]>(await rafi.api.get(`time/entries?from=${from}`), "time as Rafi");
  expect(timeRafi.map((e) => e.description), "Rafi's own entry is returned").toContain(`Rafi own time ${tag}`);
  expect.soft(timeRafi.map((e) => e.description), "only his own entries are returned").toEqual([`Rafi own time ${tag}`]);

  const r = await signedIn(browser, rafi.acct);
  // 1a: the Riverside list
  await r.page.goto(`/l/${riverside.listId}`);
  await expect(listRow(r.page, `Riverside task ${tag}`)).toBeVisible();
  await expect(r.page.getByTestId("export-csv")).toHaveText("⇩ Export CSV (2)");
  const list = csvTable((await exportCsv(r.page)).text);
  expect(list.rows.map((x) => x.Title).sort()).toEqual([`Riverside second ${tag}`, `Riverside task ${tag}`]);
  // the Harbour list is not reachable at all
  await r.page.goto(`/l/${harbour.listId}`);
  await expect(r.page.getByText(`Harbour task ${tag}`)).toHaveCount(0);
  // 1b: the Workspace overview
  await r.page.goto("/overview");
  await expect(r.page.getByText(`Riverside ${tag}`).first()).toBeVisible();
  await expect(r.page.getByTestId("export-csv")).toHaveText("⇩ Export CSV (1)");
  const overview = csvTable((await exportCsv(r.page)).text);
  expect(overview.rows.map((x) => x.Project)).toEqual([`Riverside ${tag}`]);
  // 2: Time Tracking
  await r.page.goto("/time");
  await expect(r.page.getByText(`Rafi own time ${tag}`).first()).toBeVisible();
  await expect.soft(r.page.getByTestId("export-csv")).toHaveText("⇩ Export CSV (1)");
  const time = csvTable((await exportCsv(r.page)).text);
  expect(time.rows.map((x) => x.Description), "his own entry is in the file").toContain(`Rafi own time ${tag}`);
  expect.soft(time.rows.map((x) => x.Description), "only his own entries are in the file").toEqual([`Rafi own time ${tag}`]);
  expect(time.rows.find((x) => x.Description === `Rafi own time ${tag}`)).toMatchObject({ Person: "Rafi", Project: `Riverside ${tag}` });
  for (const out of [list.rows, overview.rows]) expect(JSON.stringify(out).includes(`Harbour`), "no Harbour data in the list and overview files").toBe(false);
  expect.soft(JSON.stringify(time.rows).includes(`Harbour`), "no Harbour data in the time file").toBe(false);
  await r.ctx.close();

  // positive control: the owner's files do hold Harbour
  const o = await signedIn(browser, ws.owner);
  await o.page.goto("/overview");
  await expect(o.page.getByTestId("export-csv")).toHaveText("⇩ Export CSV (2)");
  expect(csvTable((await exportCsv(o.page)).text).rows.map((x) => x.Project).sort()).toEqual([`Harbour ${tag}`, `Riverside ${tag}`]);
  await o.page.goto("/time");
  await expect(o.page.getByText(`Sakif on Harbour ${tag}`).first()).toBeVisible();
  const ot = csvTable((await exportCsv(o.page)).text);
  expect(ot.rows.map((x) => x.Description).sort()).toEqual([`Sakif on Harbour ${tag}`, `Sakif on Riverside ${tag}`]);
  await o.ctx.close();
  void rTask2;
});
