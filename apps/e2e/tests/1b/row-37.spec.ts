import type { Browser, Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { WEB_URL } from "../../src/stack-env.js";
import { uiSignIn } from "../1a/auth-helpers.js";
import { json, makeTask, project, tasksOfList, workspace, type Account } from "./helpers.js";

/**
 * Quick-add parses "today" from the page's `new Date()`, so the page clock is pinned. The case's own "today" is Mon 2026-09-21; E2E_CLOCK_DATE (YYYY-MM-DD) overrides it
 * for the stability runs in the report. Only the no-argument `new Date()` is pinned (Date.now stays real, so token expiry is untouched), at 12:00 local on that day.
 * Every expected date is computed from the pinned day by the reference rules below, never from the wall clock.
 */
const CASE_TODAY = "2026-09-21";
const pinnedDay = () => process.env.E2E_CLOCK_DATE ?? CASE_TODAY;
const localNoon = (ymd: string) => new Date(`${ymd}T12:00:00`);

async function pinnedSignIn(browser: Browser, acct: Account, ymd: string): Promise<{ page: Page; close: () => Promise<void> }> {
  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  const fixed = localNoon(ymd).getTime();
  await page.addInitScript((f: number) => {
    const Real = Date;
    const offset = f - Real.now();
    class PinnedDate extends Real {
      constructor(...args: any[]) {
        if (args.length === 0) super(Real.now() + offset);
        else super(...(args as [any]));
      }
    }
    (window as any).Date = PinnedDate;
  }, fixed);
  await uiSignIn(page, acct.email, acct.password);
  return { page, close: () => ctx.close() };
}

/** The chip text the product shows for a date: "Tue, Sep 22". */
const chip = (d: Date) => d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const addDays = (d: Date, n: number) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};
/** Days until the next `dow` (0=Sun) strictly after `d` (1..7). */
const upcoming = (d: Date, dow: number) => ((dow - d.getDay() + 6) % 7) + 1;
/** Same day next month, clamped to that month's last day ("in 1 month" must land in the next month). */
const plusMonth = (d: Date) => {
  const last = new Date(d.getFullYear(), d.getMonth() + 2, 0).getDate();
  return new Date(d.getFullYear(), d.getMonth() + 1, Math.min(d.getDate(), last));
};
/** The next occurrence of month/day on or after `d` (past dates roll to next year). */
const occurrence = (d: Date, month: number, day: number) => {
  const t = new Date(d.getFullYear(), month, day);
  return t < new Date(d.getFullYear(), d.getMonth(), d.getDate()) ? new Date(d.getFullYear() + 1, month, day) : t;
};

/** [phrase, expected date] for the case's 19 phrases, derived from `today`. */
function matrix(today: Date): [string, Date][] {
  const fri = addDays(today, upcoming(today, 5));
  return [
    ["today", today],
    ["tomorrow", addDays(today, 1)],
    ["day after tomorrow", addDays(today, 2)],
    ["fri", fri],
    ["next fri", addDays(fri, 7)],
    ["this wed", addDays(today, upcoming(today, 3))],
    ["next week", addDays(today, upcoming(today, 1))],
    ["next month", new Date(today.getFullYear(), today.getMonth() + 1, 1)],
    ["in 3 days", addDays(today, 3)],
    ["in 2 weeks", addDays(today, 14)],
    ["in 1 month", plusMonth(today)],
    ["sep 30", occurrence(today, 8, 30)],
    ["30 sep", occurrence(today, 8, 30)],
    ["sept 30th", occurrence(today, 8, 30)],
    ["30/9", occurrence(today, 8, 30)],
    ["9/30", occurrence(today, 8, 30)],
    ["30/9/26", new Date(2026, 8, 30)],
    ["2026-10-05", new Date(2026, 9, 5)],
    ["jan 5", occurrence(today, 0, 5)],
  ];
}

const dateChip = (page: Page) => page.locator("span.rounded-full", { hasText: "📅" });

/** Open quick-add on the list with the data it needs loaded, so Enter can never race the statuses/members/tags queries. */
async function openQuickAdd(page: Page, listId: string) {
  await page.goto(`/l/${listId}`);
  await expect(page.getByRole("button", { name: /^▾ To Do/ })).toBeVisible(); // the list's statuses have loaded
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("n");
  const input = page.getByPlaceholder(/Send client update tomorrow/);
  await expect(input).toBeVisible();
  await expect(input).toBeFocused();
  return input;
}

/** Runs the 19-phrase matrix on a page pinned to `ymd`; returns [phrase, expected, actual] triples. */
async function readMatrix(browser: Browser, acct: Account, listId: string, ymd: string) {
  const { page, close } = await pinnedSignIn(browser, acct, ymd);
  const input = await openQuickAdd(page, listId);
  // The product's own idea of "today", to be sure the pin took effect.
  expect(await page.evaluate(() => new Date().toDateString())).toBe(localNoon(ymd).toDateString());
  const out: [string, string, string][] = [];
  for (const [phrase, expected] of matrix(localNoon(ymd))) {
    await input.fill(phrase);
    await expect(dateChip(page), `a date chip for "${phrase}"`).toBeVisible();
    out.push([phrase, chip(expected), ((await dateChip(page).innerText()) ?? "").replace("📅", "").trim()]);
  }
  await close();
  return out;
}

test("TC-37-01 Full one-liner creates a fully populated task", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Quick Add One Co");
  const rafi = await ws.add("member", "Rafi");
  const sajol = await ws.add("member", "Sajol");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  expect((await json<{ name: string }[]>(await ws.ownerApi.get("tags"), "tags")).map((t) => t.name)).not.toContain("client-review");
  const today = localNoon(pinnedDay());
  const tomorrow = addDays(today, 1);
  const iso = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}T00:00:00.000Z`;

  const { page, close } = await pinnedSignIn(browser, rafi.acct, pinnedDay());
  const input = await openQuickAdd(page, p.listId);
  await input.fill("Send client update tomorrow !high @sajol #client-review");
  // Chips (the @ chip only appears once the members have loaded, so Enter below cannot race that query either).
  await expect(page.getByText(`📅 ${chip(tomorrow)}`, { exact: true })).toBeVisible();
  await expect(page.getByText("! High", { exact: true })).toBeVisible();
  await expect(page.getByText("@ Sajol", { exact: true })).toBeVisible();
  await expect(page.getByText("# client-review", { exact: true })).toBeVisible();

  const createdTask = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/tasks" && r.request().method() === "POST");
  const createdTag = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/tags" && r.request().method() === "POST");
  const attached = page.waitForResponse((r) => /^\/api\/tasks\/[^/]+\/tags$/.test(new URL(r.url()).pathname) && r.request().method() === "POST");
  await input.press("Enter");
  const tRes = await createdTask;
  expect(tRes.status()).toBe(201);
  expect(tRes.request().postDataJSON()).toMatchObject({ listId: p.listId, title: "Send client update", dueDate: iso, priority: "high", assigneeIds: [sajol.acct.id] });
  expect((await createdTag).status()).toBe(201);
  expect([200, 201]).toContain((await attached).status());
  const task = (await tRes.json()) as { id: string };

  await expect(page.getByText("Added “Send client update” to Tasks.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Open", exact: true })).toBeVisible();
  await expect(input).toHaveValue("");
  await expect(input).toBeFocused();
  await close();

  const saved = (await tasksOfList(ws.ownerApi, p.listId)).find((t) => t.id === task.id)!;
  expect(saved.title).toBe("Send client update");
  expect(saved.dueDate).toBe(iso);
  expect(saved.priority).toBe("high");
  expect(saved.assignees.map((a) => a.user.id)).toEqual([sajol.acct.id]);
  expect(saved.tags!.map((t) => t.name)).toEqual(["client-review"]);
});

test("TC-37-02 Date phrase matrix", async ({ browser, baseline, finding }) => {
  finding("'day after tomorrow' is read as 'tomorrow': parseQuickAdd (apps/web/src/lib/quickParse.ts) tests /\\s(tomorrow|tmr|tmrw)\\s/ BEFORE /\\s(day after tomorrow)\\s/, so the shorter word matches inside the phrase and the chip shows Tue, Sep 22 (the title keeps the leftover 'day after') where the case expects Wed, Sep 23; the later branch can never match. Every other phrase of the case's table matches.");
  const ws = await workspace(baseline.orgA.id, "Quick Add Dates Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);

  // The case's table (or the E2E_CLOCK_DATE override): every phrase is checked against the date derived from the pinned day.
  const main = await readMatrix(browser, rafi.acct, p.listId, pinnedDay());
  console.log(`[TC-37-02] pinned day ${pinnedDay()} (${localNoon(pinnedDay()).toLocaleDateString("en-US", { weekday: "long" })}):\n` + main.map(([ph, exp, act]) => `  ${ph.padEnd(20)} expected ${exp.padEnd(14)} chip ${act}`).join("\n"));
  for (const [phrase, expected, actual] of main) expect.soft(actual, `"${phrase}" with today = ${pinnedDay()}`).toBe(expected);
  if (pinnedDay() === CASE_TODAY) {
    // The case's own expected column, spelled out for Mon 2026-09-21 (Sep 21; Sep 22; Sep 23; Sep 25; Oct 2; Sep 23; Sep 28; Oct 1; Sep 24; Oct 5; Oct 21; Sep 30 x5; Sep 30; Oct 5; Jan 5 2027 -> Tue).
    const literal = ["Mon, Sep 21", "Tue, Sep 22", "Wed, Sep 23", "Fri, Sep 25", "Fri, Oct 2", "Wed, Sep 23", "Mon, Sep 28", "Thu, Oct 1", "Thu, Sep 24", "Mon, Oct 5", "Wed, Oct 21", "Wed, Sep 30", "Wed, Sep 30", "Wed, Sep 30", "Wed, Sep 30", "Wed, Sep 30", "Wed, Sep 30", "Mon, Oct 5", "Tue, Jan 5"];
    expect.soft(main.map((r) => r[2]), "the case column, literally").toEqual(literal);
  }

  // Probes beyond the case table (a month end, Sat 2026-10-31, and a year end, Thu 2026-12-31): recorded as notes, never asserted.
  // Known at the month end: 'in 1 month' does due.setMonth(due.getMonth() + n) on the day-of-month (quickParse.ts, the `in N months` branch),
  // so Oct 31 lands on Dec 1 (Nov 31 overflows) instead of staying in November.
  for (const ymd of ["2026-10-31", "2026-12-31"]) {
    let rows: [string, string, string][];
    try {
      rows = await readMatrix(browser, rafi.acct, p.listId, ymd);
    } catch (e) {
      test.info().annotations.push({ type: "note", description: `probe beyond the case table, today = ${ymd}: could not read the matrix (${String((e as Error).message).split("\n")[0]})` });
      continue;
    }
    console.log(`[TC-37-02] pinned day ${ymd}:\n` + rows.map(([ph, exp, act]) => `  ${ph.padEnd(20)} expected ${exp.padEnd(14)} chip ${act}`).join("\n"));
    const off = rows.filter(([, expected, actual]) => actual !== expected);
    test.info().annotations.push({
      type: "note",
      description: `probe beyond the case table, today = ${ymd}: ` + (off.length ? off.map(([ph, exp, act]) => `"${ph}" chip ${act}, expected ${exp}`).join("; ") : "every phrase matches"),
    });
  }
});

test("TC-37-09 Guest cannot quick-add", async ({ browser, baseline, finding }) => {
  finding("The quick-add dialog shows no error when the create is refused: after POST /tasks answers 403 for a guest the dialog stays as typed (title still in the box, the 'Add task' button re-enabled) and nothing in it or on the page says the task was not created. QuickAdd.tsx's `create` mutation has no onError and renders no create.isError state, and the app has no global mutation-error handler (main.tsx QueryClient has only query defaults). The 'New task' sidebar button is shown to guests too. The 403 and 'no task created' clauses hold.");
  const ws = await workspace(baseline.orgA.id, "Quick Add Guest Co");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: nadia.acct, role: "viewer" }]);
  await makeTask(ws.ownerApi, p.listId, "seed task"); // so the list renders its groups
  const before = (await tasksOfList(ws.ownerApi, p.listId)).length;

  const { page, close } = await pinnedSignIn(browser, nadia.acct, pinnedDay());
  await page.goto(`/l/${p.listId}`);
  await expect(page.getByRole("button", { name: /^▾ / }).first()).toBeVisible();
  const sidebarButton = page.getByRole("button", { name: /New task/ });
  console.log(`[TC-37-09] 'New task' button visible to the guest: ${await sidebarButton.isVisible()}`);
  // S1: under load Enter once never sent the POST (30 s timeout on waitForResponse), so let the page settle before the shortcut and check the typed text stuck before Enter.
  await page.waitForLoadState("networkidle");
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("n");
  const input = page.getByPlaceholder(/Send client update tomorrow/);
  await expect(input).toBeVisible();
  await input.fill("x");
  await expect(input).toHaveValue("x");
  const res = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/tasks" && r.request().method() === "POST");
  await input.press("Enter");
  expect((await res).status()).toBe(403);
  await page.waitForTimeout(500);
  const dialog = input.locator("xpath=ancestor::div[contains(@class,'w-[600px]')]");
  const shown = await dialog.innerText();
  expect.soft(shown, "the dialog tells the guest the task was not created").toMatch(/not (allowed|permitted|created)|forbidden|requires role|couldn.?t|could not|failed|error|permission|read-only/i);
  await close();
  // No task was created; positive control: the member's quick-add on the same list does create one.
  expect((await tasksOfList(ws.ownerApi, p.listId)).length).toBe(before);
  const ok = await rafi.api.post("tasks", { data: { listId: p.listId, title: "member control" } });
  expect(ok.status()).toBe(201);
  expect((await nadia.api.post("tasks", { data: { listId: p.listId, title: "x" } })).status()).toBe(403);
});

test("TC-37-11 Cross-tenant list id", async ({ baseline, uid }) => {
  const a = await workspace(baseline.orgA.id, "Quick Add Tenant A");
  const b = await workspace(baseline.orgA.id, "Quick Add Tenant B", "Olga");
  const pa = await project(a, "Riverside", []);
  const rafiB = await b.add("member", "Rafi");
  const pb = await project(b, "Harbour", [{ acct: rafiB.acct }]);
  // Positive control: Rafi's own list works.
  expect((await rafiB.api.post("tasks", { data: { listId: pb.listId, title: `own ${uid()}` } })).status()).toBe(201);
  const before = (await tasksOfList(a.ownerApi, pa.listId)).length;
  const res = await rafiB.api.post("tasks", { data: { listId: pa.listId, title: `planted ${uid()}` } });
  expect(res.status()).toBe(404);
  expect(((await res.json()) as { message: string }).message).toBe("List not found");
  expect((await tasksOfList(a.ownerApi, pa.listId)).length, "nothing created in org A").toBe(before);
  expect((await tasksOfList(b.ownerApi, pb.listId)).map((t) => t.title).filter((t) => t.startsWith("planted"))).toHaveLength(0);
});
