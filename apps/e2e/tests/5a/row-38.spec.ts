import { test, expect } from "../../src/fixtures.js";
import { activityOf, apiCall, dotboxSet, fullTask, guestProject, inviteClient, json, listRow, makeTask, mkCompany, openAnon, otherOrg, project, refusal, signedIn, tasksOfList, workspace } from "./helpers.js";

type Entry = { action: string; changes: { field: string; from: unknown; to: unknown }[] };

test("TC-38-01 Link company, contact and deal from the panel", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "CRM Link Co");
  const sajol = await ws.add("admin", "Sajol");
  const p = await project(ws, "Riverside");
  const { company, kim, deal } = await dotboxSet(ws.ownerApi);
  const task = await makeTask(ws.ownerApi, p.listId, "PM-143 link me");

  const { page, ctx } = await signedIn(browser, sajol.acct);
  await page.goto(`/t/${task.id}`);
  const panel = page.getByTestId("task-panel");
  await panel.getByRole("button", { name: "+ Link to client, contact or deal" }).click();
  const patched = async (act: Promise<unknown>) => {
    const [res] = await Promise.all([page.waitForResponse(apiCall(`tasks/${task.id}`, "PATCH")), act]);
    expect(res.status()).toBe(200);
    return res.request().postDataJSON();
  };
  const b1 = await patched(panel.getByLabel("Company").selectOption({ label: "Dotbox" }));
  expect(b1).toMatchObject({ companyId: company.id });
  const b2 = await patched(panel.getByLabel("Contact").selectOption({ label: "Mr. Kim" }));
  expect(b2).toEqual({ contactId: kim.id });
  const b3 = await patched(panel.getByLabel("Deal").selectOption({ label: "Website redesign" }));
  expect(b3).toEqual({ dealId: deal.id });
  await panel.getByRole("button", { name: "Done", exact: true }).click();

  const co = panel.getByRole("link", { name: "🏢 Dotbox" });
  await expect(co).toHaveAttribute("href", `/crm/companies/${company.id}`);
  await expect(panel.getByText("👤 Mr. Kim")).toBeVisible();
  const dealChip = panel.getByText("💼 Website redesign");
  await expect(dealChip).toBeVisible();
  await expect(dealChip).toHaveAttribute("title", "Deal · Proposal");
  await expect(listRow(page, "PM-143 link me").getByText("🏢 Dotbox")).toBeVisible();

  const t = await fullTask(ws.ownerApi, task.id);
  expect([t.companyId, t.contactId, t.dealId]).toEqual([company.id, kim.id, deal.id]);
  const act = (await activityOf(ws.ownerApi, task.id)) as Entry[];
  for (const [field, to] of [["companyId", company.id], ["contactId", kim.id], ["dealId", deal.id]] as const) {
    const rows = act.filter((e) => e.changes.some((c) => c.field === field && c.to === to));
    expect(rows, `activity row for ${field}`).toHaveLength(1);
    expect(rows[0]!.changes.find((c) => c.field === field)!.from).toBeNull();
  }
  await ctx.close();
});

test("TC-38-02 Picking a deal fills company and contact", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "CRM Deal Fill Co");
  const p = await project(ws, "Riverside");
  const { company, kim, deal } = await dotboxSet(ws.ownerApi);
  const task = await makeTask(ws.ownerApi, p.listId, "Deal link target");
  const before = await fullTask(ws.ownerApi, task.id);
  expect([before.companyId, before.contactId, before.dealId]).toEqual([null, null, null]);

  const res = await ws.ownerApi.patch(`tasks/${task.id}`, { data: { dealId: deal.id } });
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(body.dealId).toBe(deal.id);
  expect(body.companyId).toBe(company.id);
  expect(body.contactId).toBe(kim.id);

  const { page, ctx } = await signedIn(browser, ws.owner);
  await page.goto(`/crm/companies/${company.id}`);
  await page.getByRole("button", { name: /^tasks/i }).click();
  await expect(page.getByRole("link", { name: "Deal link target" })).toBeVisible();
  await ctx.close();
});

test("TC-38-04 Add a follow-up from the company page", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'Mina (admin)' → a fresh admin named Mina in a throwaway workspace (the baseline Mina is shared); an older follow-up due 2026-12-31 is arranged so that 'row appears at the top' is not true by default (open tasks sort by due date).");
  const ws = await workspace(baseline.orgA.id, "CRM Follow-up Co");
  const mina = await ws.add("admin", "Mina");
  const p = await project(ws, "Riverside");
  const { company } = await dotboxSet(ws.ownerApi);
  await makeTask(ws.ownerApi, p.listId, "Existing follow-up", { companyId: company.id, dueDate: "2026-12-31T00:00:00.000Z" });

  const { page, ctx } = await signedIn(browser, mina.acct);
  await page.goto(`/crm/companies/${company.id}`);
  await page.getByRole("button", { name: /^tasks/i }).click();
  await expect(page.getByRole("link", { name: "Existing follow-up" })).toBeVisible();
  await page.getByPlaceholder("Add a follow-up, e.g. Send revised proposal").fill("Send revised proposal");
  await page.getByLabel("Due date").fill("2026-09-30");
  await page.getByLabel("List").selectOption({ label: "Riverside › Tasks" });
  const [res] = await Promise.all([page.waitForResponse(apiCall("tasks", "POST")), page.getByRole("button", { name: "Add", exact: true }).click()]);
  expect(res.status()).toBe(201);
  expect(res.request().postDataJSON()).toMatchObject({ companyId: company.id, listId: p.listId, title: "Send revised proposal", dueDate: "2026-09-30T00:00:00.000Z" });
  const created = await res.json();

  const rows = page.getByRole("listitem");
  await expect(rows.first()).toContainText("Send revised proposal");
  await page.reload();
  await page.getByRole("button", { name: /^tasks/i }).click();
  await expect(rows.first()).toContainText("Send revised proposal");
  await expect(rows.first()).toContainText("Sep 30");
  await expect(rows.first()).toContainText("Riverside › Tasks");
  await expect(rows.first().getByRole("checkbox", { name: "Complete" })).not.toBeChecked(); // open
  await expect(rows.nth(1)).toContainText("Existing follow-up");
  expect(await page.evaluate(() => localStorage.getItem("pm:crmFollowUpList"))).toBe(p.listId);

  const inList = (await tasksOfList(ws.ownerApi, p.listId)).find((t) => t.id === created.id);
  expect(inList, "the task exists in the Riverside list").toBeTruthy();
  await page.goto(`/l/${p.listId}`);
  await expect(listRow(page, "Send revised proposal").getByText("🏢 Dotbox")).toBeVisible();
  await ctx.close();
});

test("TC-38-07 Tenant isolation on follow-up lists", async ({ baseline }) => {
  const a = await workspace(baseline.orgA.id, "CRM Tenant A Co");
  const pA = await project(a, "Riverside A");
  const { company } = await dotboxSet(a.ownerApi);
  const aTask = await makeTask(a.ownerApi, pA.listId, "A follow-up", { companyId: company.id });
  const { ws: b, admin } = await otherOrg(baseline.orgA.id, "CRM Tenant B Co");
  const pB = await project(b, "Harbour B");
  const bCompany = await mkCompany(b.ownerApi, "B Company");
  await makeTask(b.ownerApi, pB.listId, "B follow-up", { companyId: bCompany.id });

  // controls: the endpoint returns follow-ups for the org that owns the company
  expect((await json<{ id: string }[]>(await a.ownerApi.get(`tasks/crm?companyId=${company.id}`), "A crm")).map((t) => t.id)).toEqual([aTask.id]);
  expect(await json<unknown[]>(await admin.api.get(`tasks/crm?companyId=${bCompany.id}`), "B crm")).toHaveLength(1);

  const get = await admin.api.get(`tasks/crm?companyId=${company.id}`);
  expect(get.status()).toBe(200);
  expect(await get.json()).toEqual([]);
  const post = await admin.api.post("tasks", { data: { listId: pB.listId, title: "x", companyId: company.id } });
  expect(post.status()).toBe(400);
  expect(await refusal(post)).toBe("Unknown company");
  expect((await tasksOfList(b.ownerApi, pB.listId)).map((t) => t.title), "no task was created in org B").toEqual(["B follow-up"]);
  expect((await tasksOfList(a.ownerApi, pA.listId)).map((t) => t.id)).toEqual([aTask.id]);
});

test("TC-38-08 Guest access to CRM links and follow-ups", async ({ browser, baseline, finding }) => {
  finding("GET /tasks/crm answers a guest. TasksController.forCrm (tasks.controller.ts, @Get(\"crm\")) has no @Roles, and TasksService.forCrm only filters by organisation, so a guest (Nadia, viewer on Riverside) gets the follow-up rows of a company she has no access to, including the company, contact and deal on each task (the Client chips of the task panel show the same data to her). The case expects 403 (\"guests never see pipeline data\"). PATCH {dealId:null} is refused with 403 as expected.");
  const ws = await workspace(baseline.orgA.id, "CRM Guest Co");
  const nadia = await ws.add("guest", "Nadia");
  const p = await project(ws, "Riverside", [{ acct: nadia.acct, role: "viewer" }]);
  const { company, kim, deal } = await dotboxSet(ws.ownerApi);
  const pm = await makeTask(ws.ownerApi, p.listId, "PM-143 guest view", { companyId: company.id, contactId: kim.id, dealId: deal.id });

  const { page, ctx } = await signedIn(browser, nadia.acct);
  await page.goto(`/t/${pm.id}`);
  const panel = page.getByTestId("task-panel");
  await expect(panel.getByText("PM-143 guest view").first()).toBeVisible();
  const seen = await panel.getByText("Client").first().locator("xpath=../..").innerText();
  test.info().annotations.push({ type: "note", description: `T13: Client field as Nadia sees it: ${JSON.stringify(seen.replace(/\s+/g, " ").trim())}` });
  await ctx.close();

  const patch = await nadia.api.patch(`tasks/${pm.id}`, { data: { dealId: null } });
  expect(patch.status()).toBe(403);
  expect((await fullTask(ws.ownerApi, pm.id)).dealId, "the deal link is still there").toBe(deal.id);
  const get = await nadia.api.get(`tasks/crm?companyId=${company.id}`);
  expect.soft(get.status(), "guest GET /tasks/crm expected 403").toBe(403);
  // control: the owner reads the same endpoint (so a 403 above would be about the role, not the URL)
  expect(((await json<{ id: string }[]>(await ws.ownerApi.get(`tasks/crm?companyId=${company.id}`), "owner crm")).map((t) => t.id))).toEqual([pm.id]);
});

test("TC-38-10 Portal never shows CRM data", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("Only 'title, status, due date' → the portal task row also carries id, reference, statusCategory, statusColor and completedAt (display fields of the same task, none of them CRM data). The assertion is on the case's security point: no CRM keys, none of the linked records' values and none of their ids anywhere in the project payload or on the page; the task row's keys are checked against that fixed list. The client's own name 'Mr. Kim' is the portal invite's name, so the CRM contact carries a distinct sentinel name.");
  const s = uid();
  const ws = await workspace(baseline.orgA.id, "CRM Portal Co");
  const p = await project(ws, "Riverside");
  const names = { company: `Dotbox Sentinel ${s}`, last: `Kim-${s}`, deal: `Website redesign ${s}` };
  const { company, kim, deal } = await dotboxSet(ws.ownerApi, names);
  const title = `PM-143 portal task ${s}`;
  const task = await makeTask(ws.ownerApi, p.listId, title, { companyId: company.id, contactId: kim.id, dealId: deal.id, dueDate: "2027-03-01T00:00:00.000Z" });
  await json(await ws.ownerApi.patch(`tasks/${task.id}`, { data: { clientVisible: true } }), "flag client-visible");
  const { token } = await inviteClient(ws.ownerApi, [p.id]);

  // positive control: the records exist internally and the task carries them
  const internal = await fullTask(ws.ownerApi, task.id);
  expect(internal.company?.name).toBe(names.company);
  expect(internal.contact?.lastName).toBe(names.last);
  expect(internal.deal?.title).toBe(names.deal);
  const fullContact = `Mr. ${names.last}`;
  const sentinels = [names.company, names.last, fullContact, names.deal, company.id, kim.id, deal.id, "companyId", "contactId", "dealId", "Proposal"];

  const api = await guestProject(token, p.id);
  expect(api.status).toBe(200);
  const row = (api.body.tasks as Record<string, unknown>[]).find((t) => t.id === task.id)!;
  expect(row, "control: the client-visible task is in the portal payload").toBeTruthy();
  expect(row.title).toBe(title);
  expect(Object.keys(row).sort()).toEqual(["completedAt", "dueDate", "id", "reference", "status", "statusCategory", "statusColor", "title"]);
  for (const v of sentinels) expect(api.text, `payload must not contain ${v}`).not.toContain(v);

  const { page, ctx } = await openAnon(browser, `/portal/${token}`, (pg) => pg.getByText(title));
  await expect(page.getByText(title)).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Riverside" })).toBeVisible();
  const text = await page.locator("body").innerText();
  for (const v of sentinels.filter((x) => !["companyId", "contactId", "dealId"].includes(x))) expect(text, `page must not contain ${v}`).not.toContain(v);
  await ctx.close();
});
