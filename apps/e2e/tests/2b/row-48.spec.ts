import type { Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { WEB_URL } from "../../src/stack-env.js";
import { composer, json, makeTask, mkChannel, openChannel, project, say, signedIn, withSql, workspace } from "./helpers.js";
import { statusesOf } from "../1b/helpers.js";

const card = (page: Page, title: "Open task" | "Open doc" | "Open company" | "Open project") => page.getByTitle(title);
const isGet = (path: string) => (r: { url(): string; request(): { method(): string } }) => new URL(r.url()).pathname === `/api/${path}` && r.request().method() === "GET";

test("TC-48-01 Task link unfurls with reference, status, assignees, due and priority", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sajol Ahmed' (assignee), member 'Rafi' on project 'Riverside', channel `design`. The task is made through the API (status In Progress, due 2026-09-25, priority high) and its reference 'RIV-12' is set by a DB write because the product never assigns references (precondition arrangement; see TC-47-01).");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Unfurl Co", "Sajol Ahmed");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const statuses = await statusesOf(ws.ownerApi, p.spaceId);
  const inProgress = statuses.find((s) => /in progress/i.test(s.name))!;
  expect(inProgress, "the space has an In progress status").toBeTruthy();
  const t = await makeTask(ws.ownerApi, p.listId, "Fix login", { assigneeIds: [ws.owner.id], dueDate: "2026-09-25T00:00:00.000Z", priority: "high", statusId: inProgress.id });
  await withSql((sql) => sql`update tasks set reference = 'RIV-12' where id = ${t.id}`); // ARRANGEMENT: the precondition names task RIV-12; no API sets a reference
  const design = await mkChannel(ws.ownerApi, "design", { memberIds: [rafi.acct.id] });

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await openChannel(page, "# design");
  // 1: paste the link with text and send
  const url = `${WEB_URL}/t/${t.id}`;
  await composer(page, "# design").fill(`pick this up? ${url}`);
  await composer(page, "# design").press("Enter");
  await expect(page.getByText("pick this up?")).toBeVisible();

  // 2: the anchor shows the path (same origin), the card shows the details
  const anchor = page.getByRole("link", { name: `/t/${t.id}`, exact: true });
  await expect(anchor).toBeVisible();
  await expect(anchor).toHaveAttribute("href", url);
  await expect(anchor).not.toHaveAttribute("target", "_blank");
  const c = card(page, "Open task");
  await expect(c).toBeVisible();
  await expect(c).toContainText("✓");
  await expect(c).toContainText("RIV-12");
  await expect(c).toContainText("Fix login");
  await expect(c.getByText(inProgress.name, { exact: true })).toBeVisible();
  await expect(c).toContainText("Sajol");
  await expect(c).toContainText("· due Sep 25");
  await expect(c).toContainText("· high");
  const shown = (await c.innerText()).replace(/\s+/g, " ").trim();
  test.info().annotations.push({ type: "note", description: `card text: "${shown}"; status pill: "${inProgress.name}"` });

  // 3: clicking the card opens the task
  await c.click();
  await expect(page).toHaveURL(new RegExp(`/t/${t.id}$`));
  await ctx.close();
});

test("TC-48-03 Viewer without access sees no card", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sajol', member 'Rafi' on project 'Riverside', guest 'Nadia' who is in channel `design` but not on the project (Nadia is Org A's guest persona; a throwaway guest is used because the case needs her outside the project and a baseline project must stay unchanged).");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Unfurl Guest Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const t = await makeTask(ws.ownerApi, p.listId, "Riverside secret task");
  const design = await mkChannel(ws.ownerApi, "design", { memberIds: [rafi.acct.id, nadia.acct.id] });
  const link = `${WEB_URL}/t/${t.id}`;
  const msg = await say(rafi.api, design.id, `look at ${link}`);

  // Direct reads first: the member sees it, the guest does not
  expect((await rafi.api.get(`tasks/${t.id}`)).status()).toBe(200);
  expect((await nadia.api.get(`tasks/${t.id}`)).status()).toBe(404);

  // 1: Rafi sees the full card (control)
  const r = await signedIn(browser, rafi.acct);
  await openChannel(r.page, "# design");
  await expect(card(r.page, "Open task")).toContainText("Riverside secret task");
  await r.ctx.close();

  // 2: Nadia sees the underlined link only; the lookup answers 404
  const n = await signedIn(browser, nadia.acct);
  await n.page.goto("/chat");
  const lookup = n.page.waitForResponse(isGet(`tasks/${t.id}`));
  await openChannel(n.page, "# design");
  expect((await lookup).status()).toBe(404);
  const anchor = n.page.getByRole("link", { name: `/t/${t.id}`, exact: true });
  await expect(anchor).toBeVisible();
  await expect(anchor).toHaveClass(/underline/);
  await expect(card(n.page, "Open task")).toHaveCount(0);
  await expect(n.page.getByText("Riverside secret task")).toHaveCount(0);
  await n.ctx.close();
  void msg;
});

test("TC-48-04 Cross-organisation entity ids never unfurl", async ({ browser, baseline, caseDrift }) => {
  caseDrift("Org B → a second throwaway workspace (its owner makes the task, doc, company and project); Rafi and Sajol are a member and the owner of the first throwaway workspace, which has the channel `design`. A control message with an own-workspace task link shows that cards do render.");
  test.slow();
  const a = await workspace(baseline.orgA.id, "Unfurl A Co", "Sajol");
  const rafi = await a.add("member", "Rafi");
  const pa = await project(a, "Riverside", [{ acct: rafi.acct }]);
  const own = await makeTask(a.ownerApi, pa.listId, "Own task");
  const b = await workspace(baseline.orgA.id, "Unfurl B Co", "Boris");
  const pb = await project(b, "Harbor B");
  const tb = await makeTask(b.ownerApi, pb.listId, "Org B task");
  const db = await json<{ id: string }>(await b.ownerApi.post("documents", { data: { title: "Org B doc" } }), "org B doc");
  const cb = await json<{ id: string }>(await b.ownerApi.post("crm/companies", { data: { name: "Org B company" } }), "org B company");
  const design = await mkChannel(a.ownerApi, "design", { memberIds: [rafi.acct.id] });
  const gets = [`tasks/${tb.id}`, `documents/${db.id}`, `crm/companies/${cb.id}`, `projects/${pb.id}`];
  // the targets exist for their own org (so a 404 for A means "not visible", not "never existed")
  for (const g of gets) expect((await b.ownerApi.get(g)).status(), `org B reads ${g}`).toBe(200);
  for (const who of [rafi.api, a.ownerApi]) for (const g of gets) expect((await who.get(g)).status(), `org A reads ${g.split("/")[0]}`).toBe(404);

  // 1: post the four links as Rafi, one control message with an own-workspace link
  const bodies = {
    foreign: `foreign ${WEB_URL}/t/${tb.id} ${WEB_URL}/docs/${db.id} ${WEB_URL}/crm/companies/${cb.id} ${WEB_URL}/projects/${pb.id}`,
    control: `control ${WEB_URL}/t/${own.id}`,
  };
  await say(rafi.api, design.id, bodies.foreign);
  await say(rafi.api, design.id, bodies.control);

  // 2: inspect as Rafi and as Sajol
  for (const who of [rafi.acct, a.owner]) {
    const s = await signedIn(browser, who);
    await s.page.goto("/chat");
    const seen: Record<string, number> = {};
    s.page.on("response", (r) => {
      const m = new URL(r.url()).pathname.match(/^\/api\/((?:tasks|documents|crm\/companies|projects)\/[0-9a-f-]{36})$/);
      if (m && r.request().method() === "GET") seen[m[1]!] = r.status();
    });
    await openChannel(s.page, "# design");
    await expect(card(s.page, "Open task")).toHaveCount(1); // the control card only
    await expect(card(s.page, "Open task")).toContainText("Own task");
    for (const t of ["Open doc", "Open company", "Open project"] as const) await expect(card(s.page, t)).toHaveCount(0);
    await expect(s.page.getByRole("link", { name: `/t/${tb.id}`, exact: true })).toBeVisible(); // still a plain link
    await expect.poll(() => gets.map((g) => seen[g])).toEqual([404, 404, 404, 404]);
    await s.ctx.close();
  }
});
