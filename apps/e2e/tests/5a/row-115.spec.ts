import { test, expect } from "../../src/fixtures.js";
import { openSettingsSection } from "../1a/auth-helpers.js";
import { MESSAGE_403_ADMIN_OWNER, addMembership, auditOf, ctxFor, json, makeTask, project, signedIn, switchOrg, workspace } from "./helpers.js";

test("TC-115-01 Audit log lists recent workspace changes", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sakif', member 'Rafi'), so the three changes made 'today' are the ones asserted: branding colour #6366f1 (the workspace default) -> #0f766e, a holiday added, Rafi's role member -> admin. The holiday date is fixed in the data (2026-12-25), not derived from the clock. The pills are CSS-uppercased: the DOM text is 'Settings' and 'People & roles'.");
  const tag = uid();
  const ws = await workspace(baseline.orgA.id, "Audit List Co", "Sakif");
  const rafi = await ws.add("member", "Rafi");
  const holiday = `Winter closure ${tag}`;
  // "today": branding, holiday, role - in that order (the log is newest first)
  const brand = await json<{ brandColor: string }>(await ws.ownerApi.patch("branding", { data: { brandColor: "#0f766e" } }), "branding");
  expect(brand.brandColor).toBe("#0f766e");
  await json(await ws.ownerApi.post("time/calendar/holidays", { data: { date: "2026-12-25", name: holiday } }), "holiday");
  await json(await ws.ownerApi.patch(`members/${rafi.acct.id}/role`, { data: { role: "admin" } }), "role");

  // GET /api/audit?limit=50
  const res = await ws.ownerApi.get("audit?limit=50");
  expect(res.status()).toBe(200);
  const { entries } = (await res.json()) as Awaited<ReturnType<typeof auditOf>>;
  const times = entries.map((e) => Date.parse(e.createdAt));
  expect(times, "newest first").toEqual([...times].sort((x, y) => y - x));
  const role = entries.find((e) => e.action === "role_changed")!;
  const hol = entries.find((e) => e.action === "holiday_added")!;
  const brandRow = entries.find((e) => e.action === "branding_updated")!;
  expect([role, hol, brandRow].every(Boolean)).toBe(true);
  expect(entries.indexOf(role)).toBeLessThan(entries.indexOf(hol));
  expect(entries.indexOf(hol)).toBeLessThan(entries.indexOf(brandRow));
  expect(role).toMatchObject({ entityType: "member", entityId: rafi.acct.id, label: "Rafi", actor: { id: ws.owner.id, name: "Sakif" } });
  expect(role.changes).toEqual([{ field: "role", from: "member", to: "admin" }]);
  expect(brandRow.changes).toEqual([{ field: "brandColor", from: "#6366f1", to: "#0f766e" }]);
  expect(hol.changes).toEqual([{ field: "holiday", from: null, to: `2026-12-25 ${holiday}` }]);

  // the page
  const { page, ctx } = await signedIn(browser, ws.owner);
  await openSettingsSection(page, "Audit log");
  const log = page.getByTestId("audit-log");
  const rows = log.getByRole("row");
  const roleRow = rows.filter({ hasText: "role changed" });
  const holRow = rows.filter({ hasText: "holiday added" });
  const brandUi = rows.filter({ hasText: "branding updated" });
  await expect(roleRow).toHaveCount(1);
  await expect(holRow).toHaveCount(1);
  await expect(brandUi).toHaveCount(1);
  await expect(log.getByRole("columnheader")).toHaveText(["When", "Who", "What", "Details"]);
  await expect(roleRow.getByText("People & roles", { exact: true })).toBeVisible();
  await expect(roleRow).toContainText("role changed · Rafi");
  await expect(roleRow).toContainText("role: member → admin");
  await expect(roleRow.getByTitle("Sakif")).toBeVisible(); // the avatar
  await expect(roleRow.getByRole("cell").nth(1)).toContainText("Sakif");
  await expect(brandUi.getByText("Settings", { exact: true })).toBeVisible();
  await expect(brandUi).toContainText("brandColor: #6366f1 → #0f766e");
  await expect(brandUi.getByTitle("Sakif")).toBeVisible();
  await expect(holRow).toContainText(`holiday: — → 2026-12-25 ${holiday}`);
  // the When cell carries the exact time of the entry
  await expect(roleRow.getByRole("cell").first()).toHaveAttribute("title", role.createdAt);
  // order on the page: role, holiday, branding
  const texts = await rows.allInnerTexts();
  const at = (needle: string) => texts.findIndex((t) => t.includes(needle));
  expect(at("role changed")).toBeGreaterThan(0);
  expect(at("role changed")).toBeLessThan(at("holiday added"));
  expect(at("holiday added")).toBeLessThan(at("branding updated"));
  await ctx.close();
});

test("TC-115-06 Member cannot read the audit log", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sakif', admin 'Sajol', member 'Rafi', guest 'Nadia' and a second guest 'Mr. Kim' for the client (Orbit has no client membership role; 'Mr. Kim' is a guest like the Org A persona). An audit row is written first (a branding change) so a 200 for the owner and admin means a real list.");
  const ws = await workspace(baseline.orgA.id, "Audit RBAC Co", "Sakif");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const kim = await ws.add("guest", "Mr. Kim");
  await json(await ws.ownerApi.patch("branding", { data: { brandColor: "#0f766e" } }), "make an audit row");

  // control: owner and admin read it
  for (const [who, api] of [["Sakif", ws.ownerApi], ["Sajol", sajol.api]] as const) {
    const res = await api.get("audit");
    expect(res.status(), `${who} GET /audit`).toBe(200);
    expect(((await res.json()) as { entries: unknown[] }).entries.length, `${who} sees the row`).toBeGreaterThan(0);
  }
  // 2: the three tokens
  for (const [who, api] of [["Rafi", rafi.api], ["Nadia", nadia.api], ["Mr. Kim", kim.api]] as const) {
    const res = await api.get("audit");
    expect(res.status(), `${who} GET /audit`).toBe(403);
    const body = (await res.json()) as { message: string; entries?: unknown };
    expect(body.message, who).toBe(MESSAGE_403_ADMIN_OWNER);
    expect(body.entries, `${who}: no entries in the refusal`).toBeUndefined();
  }
  // 1: the page
  for (const [who, acct] of [["Rafi", rafi.acct], ["Nadia", nadia.acct], ["Mr. Kim", kim.acct]] as const) {
    const { page, ctx } = await signedIn(browser, acct);
    await page.goto("/settings?section=audit");
    await expect(page.getByText("Only owners and admins can read the audit log.", { exact: true }), who).toBeVisible();
    await expect(page.getByTestId("audit-log"), who).toHaveCount(0);
    await expect(page.getByText("branding updated"), who).toHaveCount(0);
    await ctx.close();
  }
  // control in the UI: the admin sees the log
  const { page, ctx } = await signedIn(browser, sajol.acct);
  await page.goto("/settings?section=audit");
  await expect(page.getByTestId("audit-log").getByRole("row").filter({ hasText: "branding updated" })).toHaveCount(1);
  await ctx.close();
});

test("TC-115-07 Audit rows are isolated per organisation", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("two throwaway workspaces: A (owner 'Sakif') and B (owner 'Omar', the only person who acts in B; 'Sakif' is added to B as admin by a DB insert - arrangement - and creates B's task; the case's 'Sakif owns org A and B' is admin in B here). Both orgs' rows are present: A has a branding change by Sakif, B has the task created by Sakif and a branding change by Omar. The org switch is the sidebar's workspace menu. The case searches for the org B task's exact title, but the audit search reads only the action, entity type, change values, entity id and actor name - a search for the title finds nothing even in org B, where the row exists - so that search would pass vacuously; the search term is the task's entity id (which the search does read) and org B's own log is the positive control.");
  const tag = uid();
  const nameA = `Audit Tenant A ${tag}`;
  const nameB = `Audit Tenant B ${tag}`;
  const a = await workspace(baseline.orgA.id, nameA, "Sakif");
  const b = await workspace(baseline.orgA.id, nameB, "Omar");
  await addMembership(b.orgId, a.owner.id, "admin");
  const sakifInB = await ctxFor(a.owner, b.orgId);
  const pb = await project(b, "Acme");
  const title = `Secret org B task ${tag}`;
  await makeTask(sakifInB, pb.listId, title);
  await json(await b.ownerApi.patch("branding", { data: { brandColor: "#0f766e" } }), "B row by Omar");
  await json(await a.ownerApi.patch("branding", { data: { brandColor: "#b91c1c" } }), "A row by Sakif");

  // the rows exist where they belong (controls)
  const bAll = (await auditOf(sakifInB, "limit=200")).entries;
  const taskRows = bAll.filter((e) => e.entityType === "task" && e.label?.endsWith(title));
  expect(taskRows.length, "org B's own log lists the task").toBeGreaterThan(0);
  const searchKey = taskRows[0]!.entityId; // the audit search looks in action, type, changes, entity id and actor name
  expect((await auditOf(sakifInB, `q=${searchKey}`)).entries.length, "control: the search finds it in org B").toBeGreaterThan(0);

  // 1: search in org A (the UI)
  const { page, ctx } = await signedIn(browser, a.owner);
  await switchOrg(page, nameA);
  await openSettingsSection(page, "Audit log");
  const log = page.getByTestId("audit-log");
  await expect(log.getByRole("row").filter({ hasText: "branding updated" })).toHaveCount(1); // A's own row is there
  await log.getByLabel("Search").fill(searchKey);
  await expect(log.getByText("Nothing matches.")).toBeVisible();
  await expect(log.getByRole("row").filter({ hasText: "task" })).toHaveCount(0);
  // control: the same search in org B finds the row
  await log.getByLabel("Search").fill("");
  await switchOrg(page, nameB);
  await openSettingsSection(page, "Audit log");
  await page.getByTestId("audit-log").getByLabel("Search").fill(searchKey);
  await expect(page.getByTestId("audit-log").getByRole("row").filter({ hasText: title }).first()).toBeVisible();
  await ctx.close();

  // 2: GET /audit?actorId=<B-only user> with org A's header
  const omarInA = await a.ownerApi.get(`audit?actorId=${b.owner.id}`);
  expect(omarInA.status()).toBe(200);
  expect(await omarInA.json()).toEqual({ entries: [], nextCursor: null });
  const omarInB = await auditOf(b.ownerApi, `actorId=${b.owner.id}`); // control: the filter finds him in his own org
  expect(omarInB.entries.length).toBeGreaterThan(0);
  expect(omarInB.entries.every((e) => e.actor?.id === b.owner.id)).toBe(true);
  // and org A's own log holds none of org B's rows
  const aAll = (await auditOf(a.ownerApi, "limit=200")).entries;
  expect(aAll.length).toBeGreaterThan(0);
  expect(aAll.some((e) => bAll.some((x) => x.id === e.id))).toBe(false);
  expect(JSON.stringify(aAll)).not.toContain(searchKey);
});
