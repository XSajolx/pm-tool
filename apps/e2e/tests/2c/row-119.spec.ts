import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { openDoc } from "../1c/helpers.js";
import { apiCall, createDoc, crm, docOf, getDoc, docVisible, guestProject, inviteClient, json, makeProject, makeTask, milestonesOf, mkMilestone, openAnon, para, publicCall, refusal, riverside, setTaskCategory, signIn, workspace } from "./helpers.js";

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const taskOf = async (api: APIRequestContext, id: string) => json<{ id: string; title: string; clientVisible: boolean; statusId: string | null; dueDate: string | null }>(await api.get(`tasks/${id}`), "task");
const MILESTONE = "Design sign-off";

/** A workspace with Sajol (admin), Rafi (member on the project), Nadia (guest on the project) and an empty Riverside with an active guest link. */
async function bare(baseline: { orgA: { id: string } }, name: string, who: { rafi?: boolean; nadia?: boolean } = {}) {
  const c = await crm(baseline.orgA.id, name, { sajol: true, ...who });
  const proj = await makeProject(c.ws.ownerApi, "Riverside", { leadId: c.sajol!.acct.id });
  for (const m of [c.rafi, c.nadia].filter(Boolean)) await json(await c.ws.ownerApi.post(`projects/${proj.id}/members`, { data: { userIds: [m!.acct.id] } }), "add project member");
  const { token } = await inviteClient(c.ws.ownerApi, [proj.id]);
  return { ...c, proj, token };
}

test("TC-119-01 Tick client-visible on a task and see it on the portal", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'T-42' is the task's own reference in a throwaway workspace; 'Open Preview as client' = the '👁 Preview as client' link on the project page. The task gets a due date so the 'status pill and due date' clauses have something to show. The portal page is opened before the tick (without the task, the negative control) and reloaded after it.");
  const f = await bare(baseline, "CRM Client Task Co");
  const due = "2027-03-05T00:00:00.000Z";
  const task = await makeTask(f.ws.ownerApi, f.proj.listId, "Homepage wireframes", { dueDate: due });
  await setTaskCategory(f.ws.ownerApi, f.proj.spaceId, task.id, "active"); // a task made through the API has no status; the pill needs one
  expect((await taskOf(f.ws.ownerApi, task.id)).clientVisible).toBe(false);

  // the guest, before: no task in the portal
  const guest = await openAnon(browser, `/portal/${f.token}`, (pg) => pg.getByRole("heading", { level: 1, name: "Riverside", exact: true }));
  await expect(guest.page.getByText("Homepage wireframes")).toHaveCount(0);

  const { page, ctx } = await signIn(browser, f.sajol!.acct);
  // 1-2: the task panel
  await page.goto(`/t/${task.id}`);
  const box = page.getByRole("checkbox", { name: "Visible on client portal" });
  await expect(box).toBeVisible();
  await expect(box).not.toBeChecked();
  const [res] = await Promise.all([page.waitForResponse(apiCall(`tasks/${task.id}`, "PATCH")), box.click()]);
  expect(res.status()).toBe(200);
  expect(res.request().postDataJSON()).toEqual({ clientVisible: true });
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "Visible on client portal" }), "stays checked after a refetch").toBeChecked();
  // 3: Preview as client
  await page.goto(`/projects/${f.proj.id}`);
  await page.getByRole("link", { name: /Preview as client/ }).click();
  await expect(page).toHaveURL(new RegExp(`/portal/preview/${f.proj.id}$`));
  const work = (p: typeof page) => p.locator("section").filter({ has: p.getByRole("heading", { name: "Work in progress", exact: true }) });
  const status = ((await guestProject(f.token, f.proj.id)).body.tasks as { status: string }[])[0]!.status;
  expect(status, "the pill has a status name").toBeTruthy();
  const row = work(page).getByRole("listitem").filter({ hasText: "Homepage wireframes" });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(status);
  await expect(row).toContainText(fmtDate(due));
  // 4: the guest reloads
  await guest.page.reload();
  const grow = work(guest.page).getByRole("listitem").filter({ hasText: "Homepage wireframes" });
  await expect(grow).toHaveCount(1);
  await expect(grow).toContainText(status);
  await expect(grow).toContainText(fmtDate(due));
  await ctx.close();
  await guest.ctx.close();
});

test("TC-119-02 Tick client-visible on a milestone from the project page", async ({ browser, baseline, caseDrift }) => {
  caseDrift("The milestone is given two linked, client-visible tasks so the portal row's 'n items still open' has n = 2 to show; 'Sajol is project lead' = he is the lead and also an admin. The milestone's activity is read from GET /milestones/<id>/activity.");
  const f = await bare(baseline, "CRM Client Milestone Co");
  const ms = await mkMilestone(f.ws.ownerApi, f.proj.id, MILESTONE, { targetDate: "2027-03-01T00:00:00.000Z" });
  expect(ms.clientVisible).toBe(false);
  for (const t of ["Wireframes", "Review"]) {
    const made = await makeTask(f.ws.ownerApi, f.proj.listId, t, { milestoneId: ms.id });
    await json(await f.ws.ownerApi.patch(`tasks/${made.id}`, { data: { clientVisible: true } }), "flag task");
  }
  expect((await guestProject(f.token, f.proj.id)).body.milestones, "control: not in the portal yet").toHaveLength(0);

  const { page, ctx } = await signIn(browser, f.sajol!.acct);
  await page.goto(`/projects/${f.proj.id}`);
  const row = page.getByRole("listitem").filter({ has: page.getByRole("button", { name: MILESTONE, exact: true }) });
  const box = row.getByRole("checkbox", { name: "Client-visible" });
  await expect(box).not.toBeChecked();
  const [res] = await Promise.all([page.waitForResponse(apiCall(`milestones/${ms.id}`, "PATCH")), box.click()]);
  expect(res.status()).toBe(200);
  expect(res.request().postDataJSON()).toEqual({ clientVisible: true });
  await expect(box).toBeChecked();
  expect((await milestonesOf(f.ws.ownerApi, f.proj.id)).find((m) => m.id === ms.id)!.clientVisible).toBe(true);
  // Preview as client
  await page.getByRole("link", { name: /Preview as client/ }).click();
  const section = page.locator("section").filter({ has: page.getByRole("heading", { name: "Milestones", exact: true }) });
  const prow = section.getByRole("listitem").filter({ hasText: MILESTONE });
  await expect(prow).toHaveCount(1);
  await expect(prow).toContainText(`Target ${fmtDate("2027-03-01T00:00:00.000Z")}`);
  await expect(prow).toContainText("2 items still open");
  // the guest's own portal agrees
  const g = (await guestProject(f.token, f.proj.id)).body;
  expect(g.milestones.map((m: { name: string }) => m.name)).toEqual([MILESTONE]);
  // activity of the milestone
  const act = await json<{ action: string; changes?: { field: string; to: unknown }[] }[] | { entries: { action: string; changes?: { field: string; to: unknown }[] }[] }>(await f.ws.ownerApi.get(`milestones/${ms.id}/activity`), "milestone activity");
  const entries = Array.isArray(act) ? act : act.entries;
  const change = entries.find((e) => (e.changes ?? []).some((c) => c.field === "clientVisible"));
  expect(change, `an activity entry records the clientVisible change: ${JSON.stringify(entries)}`).toBeTruthy();
  expect(change!.changes!.find((c) => c.field === "clientVisible")!.to).toBe(true);
  await ctx.close();
});

test("TC-119-03 Toggle client-visible on a document from the doc toolbar", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'Hover the button' = the button's title attribute, which is what a hover shows; it is read at both states. 'Rafi (member on Riverside)' is a member of a throwaway workspace and a contributor on its Riverside.");
  const f = await bare(baseline, "CRM Client Doc Co", { rafi: true });
  const doc = await createDoc(f.rafi!.api, { title: "Scope", content: docOf(para("Scope text")), body: "Scope text", projectId: f.proj.id });
  expect((await docVisible(f.rafi!.api, doc.id))).toBeFalsy();
  const { page, ctx } = await signIn(browser, f.rafi!.acct);
  await openDoc(page, doc.id, "Scope");
  const off = page.getByRole("button", { name: "Client-visible: off", exact: true });
  await expect(off).toBeVisible();
  const patch = (id: string) => apiCall(`documents/${id}`, "PATCH");
  const [r1] = await Promise.all([page.waitForResponse((r) => patch(doc.id)(r) && r.request().postDataJSON()?.clientVisible === true), off.click()]);
  expect(r1.status()).toBe(200);
  const on = page.getByRole("button", { name: "👁 Client-visible", exact: true });
  await expect(on).toBeVisible();
  await on.hover();
  await expect(on).toHaveAttribute("title", "Shown on the client portal - click to hide");
  await expect(on, "indigo").toHaveClass(/text-indigo-700/);
  expect((await docVisible(f.rafi!.api, doc.id))).toBe(true);
  const [r2] = await Promise.all([page.waitForResponse((r) => patch(doc.id)(r) && r.request().postDataJSON()?.clientVisible === false), on.click()]);
  expect(r2.status()).toBe(200);
  const off2 = page.getByRole("button", { name: "Client-visible: off", exact: true });
  await expect(off2).toBeVisible();
  await expect(off2).toHaveAttribute("title", "Hidden from clients - click to show on the client portal");
  expect((await docVisible(f.rafi!.api, doc.id))).toBe(false);
  await ctx.close();
});

test("TC-119-04 Default is off for newly created tasks, milestones and docs", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("'Quick Add' is the sidebar's 'New task' dialog with the Riverside list picked in its list selector; 'a doc via Docs › New' = the Docs page with the Riverside project picked in its project filter, then 'New doc' (the doc is created under that project, so Preview as client would list it if it were flagged); 'a milestone via the project page' = the Milestones form on Riverside. Every created record id is read from the response of the request the page sent.");
  const tag = uid();
  const f = await bare(baseline, "CRM Client Default Co");
  const { page, ctx } = await signIn(browser, f.sajol!.acct);
  // Quick Add
  await page.goto("/");
  await page.getByRole("button", { name: /New task/ }).first().click();
  const qa = page.getByPlaceholder("Send client update tomorrow !high @siam #client-review");
  await expect(qa).toBeVisible();
  await qa.fill(`QuickAdd task ${tag}`);
  await page.getByRole("combobox").filter({ has: page.locator(`option[value="${f.proj.listId}"]`) }).selectOption(f.proj.listId);
  const [qres] = await Promise.all([page.waitForResponse(apiCall("tasks", "POST")), page.getByRole("button", { name: /Add task/ }).click()]);
  expect(qres.status()).toBeLessThan(300);
  const quick = (await qres.json()) as { id: string };
  // milestone
  await page.goto(`/projects/${f.proj.id}`);
  await page.getByPlaceholder("Milestone name (e.g. Design sign-off)").fill(`Milestone ${tag}`);
  const [mres] = await Promise.all([page.waitForResponse(apiCall(`projects/${f.proj.id}/milestones`, "POST")), page.getByRole("button", { name: "Add milestone" }).click()]);
  expect(mres.status()).toBeLessThan(300);
  const mid = ((await mres.json()) as { id: string }).id;
  // doc
  await page.goto("/docs");
  await page.locator("select").filter({ has: page.getByRole("option", { name: "All projects" }) }).selectOption(f.proj.id);
  const [dres] = await Promise.all([page.waitForResponse(apiCall("documents", "POST")), page.getByRole("button", { name: "New doc", exact: true }).click()]);
  expect(dres.status()).toBeLessThan(300);
  const did = ((await dres.json()) as { id: string }).id;
  // API task without the flag
  const api = await makeTask(f.ws.ownerApi, f.proj.listId, `API task ${tag}`);
  // 2: read back
  expect((await taskOf(f.ws.ownerApi, quick.id)).clientVisible).toBe(false);
  expect((await milestonesOf(f.ws.ownerApi, f.proj.id)).find((m) => m.id === mid)!.clientVisible).toBe(false);
  const d = await getDoc(f.ws.ownerApi, did);
  expect(d.projectId, "the doc is under Riverside").toBe(f.proj.id);
  expect(await docVisible(f.ws.ownerApi, did)).toBe(false);
  expect((await taskOf(f.ws.ownerApi, api.id)).clientVisible).toBe(false);
  // none in Preview as client; positive control: flag the API task, it appears
  await page.goto(`/portal/preview/${f.proj.id}`);
  await expect(page.getByRole("heading", { level: 1, name: "Riverside", exact: true })).toBeVisible();
  await expect(page.getByText("No milestones have been shared yet.")).toBeVisible();
  await expect(page.getByText("Nothing shared here yet.")).toBeVisible();
  await expect(page.getByText("No documents have been shared yet.")).toBeVisible();
  const body = await page.locator("body").innerText();
  for (const s of [`QuickAdd task ${tag}`, `Milestone ${tag}`, `API task ${tag}`, "Untitled document"]) expect(body).not.toContain(s);
  await json(await f.ws.ownerApi.patch(`tasks/${api.id}`, { data: { clientVisible: true } }), "control: flag the API task");
  await page.reload();
  await expect(page.getByText(`API task ${tag}`)).toBeVisible();
  await ctx.close();
});

test("TC-119-05 Guest-role user cannot change client-visible", async ({ baseline, caseDrift }) => {
  caseDrift("'T-42' = a task of a throwaway Riverside; Nadia is a guest-role member of the workspace and a project member of Riverside. The positive control is the same three PATCH calls made by the workspace owner on a second task/milestone/doc of the same project (200); it runs after the read-back so it cannot disturb it.");
  const f = await bare(baseline, "CRM Client Guest RBAC Co", { nadia: true });
  const admin = f.ws.ownerApi;
  const task = await makeTask(admin, f.proj.listId, "T-42 Homepage wireframes");
  const ms = await mkMilestone(admin, f.proj.id, MILESTONE);
  const doc = await createDoc(admin, { title: "Scope", content: docOf(para("x")), body: "x", projectId: f.proj.id });
  const nadia = f.nadia!.api;
  const calls = [
    await nadia.patch(`tasks/${task.id}`, { data: { clientVisible: true } }),
    await nadia.patch(`milestones/${ms.id}`, { data: { clientVisible: true } }),
    await nadia.patch(`documents/${doc.id}`, { data: { clientVisible: true } }),
  ];
  for (const c of calls) {
    expect(c.status()).toBe(403);
    expect(await refusal(c)).toMatch(/role|forbidden/i);
  }
  expect((await taskOf(admin, task.id)).clientVisible).toBe(false);
  expect((await milestonesOf(admin, f.proj.id)).find((m) => m.id === ms.id)!.clientVisible).toBe(false);
  expect((await docVisible(admin, doc.id))).toBe(false);
  // control: the owner's identical calls work
  expect((await admin.patch(`tasks/${task.id}`, { data: { clientVisible: true } })).status()).toBe(200);
  expect((await admin.patch(`milestones/${ms.id}`, { data: { clientVisible: true } })).status()).toBe(200);
  expect((await admin.patch(`documents/${doc.id}`, { data: { clientVisible: true } })).status()).toBe(200);
});

test("TC-119-07 Cross-organisation PATCH of clientVisible is rejected", async ({ baseline, caseDrift }) => {
  caseDrift("'Org A admin Sajol' is the admin of a throwaway workspace A; 'Org B' is a second throwaway workspace with a project, a task and a doc.");
  const a = await bare(baseline, "CRM Client Tenant A");
  const b = await workspace(baseline.orgA.id, "CRM Client Tenant B", "Omar");
  const pb = await makeProject(b.ownerApi, "Beta");
  const tb = await makeTask(b.ownerApi, pb.listId, "B task");
  const db = await createDoc(b.ownerApi, { title: "B doc", content: docOf(para("b")), body: "b", projectId: pb.id });
  const r1 = await a.sajol!.api.patch(`tasks/${tb.id}`, { data: { clientVisible: true } });
  expect(r1.status()).toBe(404);
  const r2 = await a.sajol!.api.patch(`documents/${db.id}`, { data: { clientVisible: true } });
  expect(r2.status()).toBe(404);
  expect((await taskOf(b.ownerApi, tb.id)).clientVisible).toBe(false);
  expect((await docVisible(b.ownerApi, db.id))).toBe(false);
  // control: Sajol's identical call on his own org's records works
  const ta = await makeTask(a.ws.ownerApi, a.proj.listId, "A task");
  expect((await a.sajol!.api.patch(`tasks/${ta.id}`, { data: { clientVisible: true } })).status()).toBe(200);
  // and B's owner can flag B's own
  expect((await b.ownerApi.patch(`tasks/${tb.id}`, { data: { clientVisible: true } })).status()).toBe(200);
});

test("TC-119-08 Unflagging removes the record from the portal immediately, including direct doc URL", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'Immediately' = the portal page is reloaded once and must show the change within 3 s, then reloaded and fetched again to prove it persists. 'Guest has opened it once' = the guest opens the doc 'Scope' in the portal page.");
  const f = await bare(baseline, "CRM Client Unflag Co");
  const r = await riverside(f.ws.ownerApi, { leadId: f.sajol!.acct.id });
  // the guest opens the doc once
  const guest = await openAnon(browser, `/portal/${r.token}`, (pg) => pg.getByRole("button", { name: /Scope/ }));
  await guest.page.getByRole("button", { name: /Scope/ }).click();
  await expect(guest.page.locator(".doc-prose")).toContainText("Scope paragraph");
  const direct = `public/portal/${r.token}/projects/${r.project.id}/docs/${r.doc.id}`;
  expect((await publicCall("get", direct)).status, "control: the doc is served while flagged").toBe(200);

  const { page, ctx } = await signIn(browser, f.sajol!.acct);
  await openDoc(page, r.doc.id, "Scope");
  const on = page.getByRole("button", { name: "👁 Client-visible", exact: true });
  await expect(on).toBeVisible();
  const [res] = await Promise.all([page.waitForResponse((x) => apiCall(`documents/${r.doc.id}`, "PATCH")(x) && x.request().postDataJSON()?.clientVisible === false), on.click()]);
  expect(res.status()).toBe(200);
  await expect(page.getByRole("button", { name: "Client-visible: off", exact: true })).toBeVisible();

  // 2: the guest reloads
  await guest.page.reload();
  const docs = guest.page.locator("section").filter({ has: guest.page.getByRole("heading", { name: "Documents", exact: true }) });
  await expect(docs.getByText("No documents have been shared yet.")).toBeVisible({ timeout: 3000 });
  await expect(guest.page.getByRole("button", { name: /Scope/ })).toHaveCount(0);
  // 3: the direct URL
  const pc = publicCall;
  const gone = await pc("get", direct);
  expect(gone.status).toBe(404);
  expect(gone.body.message).toBe("Document not found");
  // persists: another reload and another fetch
  await guest.page.reload();
  await expect(guest.page.getByRole("heading", { name: "Documents", exact: true })).toBeVisible();
  await expect(docs.getByText("No documents have been shared yet.")).toBeVisible({ timeout: 3000 });
  expect((await pc("get", direct)).status).toBe(404);
  expect((await docVisible(f.ws.ownerApi, r.doc.id))).toBe(false);
  await ctx.close();
  await guest.ctx.close();
});
