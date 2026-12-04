import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { callout, createDoc, crm, docOf, getDoc, docVisible, guestProject, json, makeTask, mkMilestone, openAnon, para, publicCall, riverside, workspace } from "./helpers.js";

type Engagement = { id: string; kind: string; label: string | null; entityId: string | null }[];
const engagementOf = async (admin: APIRequestContext, projectId: string) => json<Engagement>(await admin.get(`portal/engagement/${projectId}`), "engagement");
/** Every key, at any depth. */
const keysOf = (v: unknown, out = new Set<string>()): Set<string> => {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) (out.add(k), keysOf(x, out));
  return out;
};
const words = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/);

test("TC-118-01 Guest opens a single-project link and sees the full read-only view", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'Active portal_access for kim@dotbox.com' → an access made by POST /portal/access (no mail sent) for a generated client address, name 'Mr. Kim'; 'Riverside' is the project of a throwaway workspace. 'Inspect the network panel' → the page's own /api/public/portal calls are recorded and their status and request headers asserted.");
  const c = await crm(baseline.orgA.id, "CRM Portal View Co", { sajol: true });
  const r = await riverside(c.ws.ownerApi);
  const home = await publicCall("get", `public/portal/${r.token}`);
  expect(home.status).toBe(200);
  const orgName = home.body.organization.name as string;
  expect(orgName).toBe("CRM Portal View Co");

  const seen: { url: string; status: number; auth: string | undefined }[] = [];
  const { page, ctx } = await openAnon(browser, `/portal/${r.token}`, (pg) => pg.getByRole("heading", { level: 1, name: "Riverside", exact: true }), {
    before: (pg) =>
      pg.on("response", async (res) => {
        const u = new URL(res.url());
        if (u.pathname.startsWith("/api/public/portal/")) seen.push({ url: u.pathname, status: res.status(), auth: (await res.request().allHeaders())["authorization"] });
      }),
  });
  await expect.poll(() => seen.length).toBeGreaterThanOrEqual(2);
  expect(seen.map((s) => s.url.replace(r.token, "<token>"))).toEqual(expect.arrayContaining(["/api/public/portal/<token>", `/api/public/portal/<token>/projects/${r.project.id}`]));
  for (const s of seen) {
    expect(s.status, s.url).toBe(200);
    expect(s.auth, `no Authorization header on ${s.url}`).toBeUndefined();
  }
  // header
  await expect(page.getByText(`${orgName} · Client portal`, { exact: true })).toBeVisible();
  // where we are
  await expect(page.getByText("1/3 stages done · now: Design", { exact: true })).toBeVisible();
  const section = (title: string) => page.locator("section").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  // milestones: 2 rows
  const ms = section("Milestones").getByRole("listitem");
  await expect(ms).toHaveCount(2);
  await expect(ms.nth(0)).toContainText("Design sign-off");
  await expect(ms.nth(1)).toContainText("Launch");
  // work in progress: 3 open tasks, 1 completed
  const open = section("Work in progress").getByRole("listitem");
  await expect(open).toHaveCount(3);
  for (const t of ["Homepage wireframes", "Brand audit", "Content outline"]) await expect(open.filter({ hasText: t })).toHaveCount(1);
  await expect(section("Work in progress").getByText("1 item completed: Kickoff notes", { exact: true })).toBeVisible();
  // documents
  const docs = section("Documents").getByRole("listitem");
  await expect(docs).toHaveCount(1);
  await expect(docs.first().getByRole("button", { name: /Scope/ })).toBeVisible();
  // no chooser
  await expect(page.getByText("Your projects:", { exact: true })).toHaveCount(0);
  await ctx.close();
});

test("TC-118-04 Portal payload contains no hours, rates, costs, estimates, assignees, comments or chat", async ({ baseline, uid, caseDrift }) => {
  caseDrift("'grep case-insensitively for … rate …' cannot be applied to the raw text literally: the response's own key 'generatedAt' contains the letters 'rate'. The check is therefore done three ways: (1) the literal grep is run for every term and its only permitted hits are the substring 'rate' inside the key 'generatedAt'; (2) every key at any depth, split into words (camelCase aware), is tested against the forbidden words; (3) every VALUE planted in the fixture (assignee id/name/email, the comment text, the chat message text, the estimate in minutes, the logged seconds, the bill and cost rate numbers, the lead's and the assignee's e-mail) is searched for. The positive control asserts the same payload does contain the allowed fields and the lead's display name.");
  const tag = uid();
  const c = await crm(baseline.orgA.id, "CRM Portal Payload Co", { sajol: true, rafi: true });
  const admin = c.ws.ownerApi;
  const r = await riverside(admin, { leadId: c.sajol!.acct.id });
  const [t1, t2] = r.tasks;
  // internal data on the project and on the two client-visible tasks
  const COMMENT = `SENTINEL-COMMENT-${tag}`;
  const CHAT = `SENTINEL-CHAT-${tag}`;
  expect((await admin.patch(`tasks/${t1!.id}`, { data: { assigneeIds: [c.rafi!.acct.id], timeEstimateMinutes: 4243 } })).status()).toBe(200);
  expect((await admin.patch(`tasks/${t2!.id}`, { data: { assigneeIds: [c.rafi!.acct.id], timeEstimateMinutes: 4243 } })).status()).toBe(200);
  await json(await admin.post(`tasks/${t1!.id}/comments`, { data: { body: COMMENT } }), "comment");
  await json(await admin.post("time/entries", { data: { projectId: r.project.id, taskId: t1!.id, startedAt: new Date(Date.now() - 3 * 3600_000).toISOString(), durationSeconds: 31337 } }), "time entry");
  await json(await admin.post("finance/rates", { data: { userId: c.rafi!.acct.id, effectiveFrom: "2026-01-01", billRate: 987.65, costRate: 543.21 } }), "rate card");
  const detail = await json<{ stats: { channelId: string } }>(await admin.get(`projects/${r.project.id}`), "project");
  await json(await admin.post(`chat/channels/${detail.stats.channelId}/messages`, { data: { body: CHAT } }), "chat message");
  // control: the planted values are stored, read back through the internal APIs
  const internal = await json<{ timeEstimateMinutes: number; assignees: { user: { id: string } }[] }>(await admin.get(`tasks/${t1!.id}`), "task");
  expect(internal.timeEstimateMinutes, "estimate stored").toBe(4243);
  expect(internal.assignees.map((a) => a.user.id), "assignee stored").toContain(c.rafi!.acct.id);
  const entries = await json<{ durationSeconds: number }[]>(await admin.get(`time/entries?projectId=${r.project.id}`), "time entries");
  expect(entries.map((e) => e.durationSeconds), "logged time stored").toContain(31337);
  const cards = await json<{ userId: string; history: { billRate: number; costRate: number }[] }[]>(await admin.get("finance/rates"), "rate cards");
  expect(cards.find((x) => x.userId === c.rafi!.acct.id)!.history.some((x) => x.billRate === 987.65 && x.costRate === 543.21), "rate card stored").toBe(true);
  expect(JSON.stringify(await json(await admin.get(`tasks/${t1!.id}`), "task with comments")), "comment stored").toContain(COMMENT);
  expect(JSON.stringify(await json(await admin.get(`chat/channels/${detail.stats.channelId}/messages`), "channel messages")), "chat message stored").toContain(CHAT);
  // control: the team's own view of the task does hold the internal data
  expect(JSON.stringify(await json(await admin.get(`tasks/${t1!.id}`), "task")), "control: the task has its estimate and assignee").toContain(c.rafi!.acct.id);

  // 1: curl
  const res = await guestProject(r.token, r.project.id);
  expect(res.status).toBe(200);
  const body = res.body;
  const text = res.text;

  // positive control: the allowed fields are there
  expect(body.project).toMatchObject({ id: r.project.id, name: "Riverside", lead: "Sajol" });
  expect(body.tasks).toHaveLength(4);
  expect(body.milestones).toHaveLength(2);
  expect(body.docs).toHaveLength(1);
  expect(text).toContain("Homepage wireframes");

  // 2a: the literal grep, case-insensitive
  const terms = ["assignee", "estimate", "logged", "hours", "rate", "cost", "budget", "comment", "message", "channel", "email"];
  const scrubbed = text.replace(/"generatedAt":"[^"]*"/, '"G":""'); // the key whose name contains 'rate'
  const literalHits = terms.filter((t) => text.toLowerCase().includes(t));
  expect(literalHits, "the only literal hit is 'rate' in the key generatedAt").toEqual(["rate"]);
  for (const t of terms) expect(scrubbed.toLowerCase(), `grep ${t}`).not.toContain(t);
  test.info().annotations.push({ type: "note", description: "T13: the case's literal grep for 'rate' matches the response key 'generatedAt' (generat-ed → 'rate'); that hit is the key's spelling, not a rate" });
  // 2b: no key at any depth is one of the forbidden words
  const forbiddenWords = new Set(["assignee", "assignees", "estimate", "estimates", "logged", "hours", "rate", "rates", "cost", "costs", "budget", "comment", "comments", "message", "messages", "channel", "email"]);
  const badKeys = [...keysOf(body)].filter((k) => words(k).some((w) => forbiddenWords.has(w)));
  expect(badKeys).toEqual([]);
  // 2c: planted values
  // numbers are matched as whole JSON values (a digit string can sit inside a uuid or hex token); strings by substring
  for (const n of ["4243", "31337", "987.65", "543.21"]) expect(text, `number ${n} as a JSON value`).not.toMatch(new RegExp(`[:,\\[]${n.replace(".", "\\.")}[,}\\]]`));
  for (const v of [COMMENT, CHAT, c.rafi!.acct.id, c.rafi!.acct.email, c.sajol!.acct.email, c.rafi!.acct.email.split("@")[0]!]) expect(text, `value ${v}`).not.toContain(v);

  // 3: keys of each task
  for (const t of body.tasks) expect(Object.keys(t).sort()).toEqual(["completedAt", "dueDate", "id", "reference", "statusCategory", "statusColor", "status", "title"].sort());
  for (const m of body.milestones) expect(Object.keys(m).sort()).toEqual(["clientApprovalNote", "clientApprovedAt", "clientApprovedBy", "clientDecision", "description", "id", "name", "openTasks", "reachedAt", "signoffBy", "signoffNote", "signoffStatus", "targetDate"]);
  for (const d of body.docs) expect(Object.keys(d).sort()).toEqual(["clientApprovedAt", "clientApprovedBy", "clientDecision", "icon", "id", "reviewStatus", "shareToken", "title", "updatedAt"]);
  test.info().annotations.push({ type: "note", description: "T13: a milestone also carries id and openTasks (a count of its open linked tasks), which the case's list ('name/description/dates/signoff/client decision fields') does not name; neither identifies a person or an amount" });
});

test("TC-118-05 Records not flagged client-visible never appear in the portal", async ({ baseline, caseDrift }) => {
  caseDrift("'Riverside has task Internal refactor, milestone Budget review, doc Rate card (clientVisible=false)' are created in the same throwaway Riverside next to its visible items, which serve as the positive control.");
  const c = await crm(baseline.orgA.id, "CRM Portal Hidden Co", { sajol: true });
  const admin = c.ws.ownerApi;
  const r = await riverside(admin);
  await makeTask(admin, r.project.listId, "Internal refactor", { clientVisible: false });
  await mkMilestone(admin, r.project.id, "Budget review", { clientVisible: false });
  const rate = await createDoc(admin, { title: "Rate card", content: docOf(para("rates")), body: "rates", projectId: r.project.id, clientVisible: false });
  // control: they exist for the team
  expect((await json<{ title: string }[]>(await admin.get(`tasks?listId=${r.project.listId}`), "tasks")).map((t) => t.title)).toContain("Internal refactor");
  expect((await json<{ name: string }[]>(await admin.get(`projects/${r.project.id}/milestones`), "milestones")).map((m) => m.name)).toContain("Budget review");
  expect((await docVisible(admin, rate.id) ?? false)).toBe(false);

  const res = await guestProject(r.token, r.project.id);
  expect(res.status).toBe(200);
  for (const s of ["Internal refactor", "Budget review", "Rate card"]) expect(res.text, s).not.toContain(s);
  // control: the visible records are in the same payload
  for (const s of ["Homepage wireframes", "Design sign-off", "Scope"]) expect(res.text, s).toContain(s);
  expect(res.body.tasks).toHaveLength(4);
  expect(res.body.milestones).toHaveLength(2);
  // 3: the hidden doc by id
  const direct = await publicCall("get", `public/portal/${r.token}/projects/${r.project.id}/docs/${rate.id}`);
  expect(direct.status).toBe(404);
  expect(direct.body.message).toBe("Document not found");
  const ok = await publicCall("get", `public/portal/${r.token}/projects/${r.project.id}/docs/${r.doc.id}`);
  expect(ok.status, "control: the visible doc is served").toBe(200);
  expect(ok.body.title).toBe("Scope");
});

test("TC-118-06 Internal callout blocks are stripped from a portal document", async ({ browser, baseline, caseDrift }) => {
  caseDrift("'As guest open the portal, click the doc Scope' is done in a browser context with no storage state; 'Sajol' reads GET /portal/preview/<project>/docs/<doc> through his own token. The stripping itself is the one proven in phase 2a (TC-65-04), built with the same callout/docOf/para helpers.");
  const c = await crm(baseline.orgA.id, "CRM Portal Strip Co", { sajol: true });
  const SECRET = "Margin is 40%";
  const content = docOf(para("Plain scope paragraph"), callout("internal", SECRET));
  const r = await riverside(c.ws.ownerApi, { docContent: content });
  await c.ws.ownerApi.patch(`documents/${r.doc.id}`, { data: { body: `Plain scope paragraph\n${SECRET}` } });
  expect(JSON.stringify((await getDoc(c.ws.ownerApi, r.doc.id)).content), "control: the team's copy holds the internal callout").toContain(SECRET);

  // 1: the guest opens the doc
  const { page, ctx } = await openAnon(browser, `/portal/${r.token}`, (pg) => pg.getByRole("button", { name: /Scope/ }));
  await page.getByRole("button", { name: /Scope/ }).click();
  const inline = page.locator(".doc-prose");
  await expect(inline).toContainText("Plain scope paragraph");
  await expect(page.locator("body")).not.toContainText(SECRET);
  await expect(page.getByRole("listitem").filter({ has: page.getByRole("button", { name: /Scope/ }) }).locator(".doc-prose"), "shown inline under its row").toBeVisible();
  await ctx.close();
  // 2: the guest response
  const g = await publicCall("get", `public/portal/${r.token}/projects/${r.project.id}/docs/${r.doc.id}`);
  expect(g.status).toBe(200);
  expect(JSON.stringify(g.body.content)).toContain("Plain scope paragraph");
  expect(JSON.stringify(g.body.content)).not.toContain(SECRET);
  expect(g.body.body).toContain("Plain scope paragraph");
  expect(g.body.body).not.toContain(SECRET);
  // 3: Sajol's preview
  const sajol = c.sajol!.api;
  await json(await c.ws.ownerApi.post(`projects/${r.project.id}/members`, { data: { userIds: [c.sajol!.acct.id] } }), "add Sajol to the project");
  const pv = await json<any>(await sajol.get(`portal/preview/${r.project.id}/docs/${r.doc.id}`), "preview doc");
  expect(JSON.stringify(pv.content)).toContain("Plain scope paragraph");
  expect(JSON.stringify(pv.content)).not.toContain(SECRET);
  expect(pv.body).toContain("Plain scope paragraph");
  expect(pv.body).not.toContain(SECRET);
});

test("TC-118-07 A token from organisation A cannot open a project of organisation B", async ({ baseline, uid, caseDrift }) => {
  caseDrift("'portal_events row for P_B' is read through GET /portal/engagement/<P_B> as org B's owner (the API that lists the events). 'a valid body' for the decision is {kind: document, id: <B's visible doc>, decision: approved}; B's doc is also read back as undecided.");
  const tag = uid();
  const a = await crm(baseline.orgA.id, "CRM Portal Tenant A", {});
  const b = await workspace(baseline.orgA.id, "CRM Portal Tenant B", "Omar");
  const ra = await riverside(a.ws.ownerApi, { name: `Alpha ${tag}` });
  const rb = await riverside(b.ownerApi, { name: `BetaSecret${tag}` });
  const bName = `BetaSecret${tag}`;
  const base = `public/portal/${ra.token}/projects/${rb.project.id}`;
  // control: the same token opens its own project and B's own token opens B's
  expect((await guestProject(ra.token, ra.project.id)).status).toBe(200);
  expect((await guestProject(rb.token, rb.project.id)).status).toBe(200);
  const eventsBefore = (await engagementOf(b.ownerApi, rb.project.id)).length;
  expect(eventsBefore, "control: B's own open was logged").toBeGreaterThan(0);

  const calls = [
    await publicCall("get", base),
    await publicCall("get", `${base}/docs/${rb.doc.id}`),
    await publicCall("post", `${base}/decisions`, { kind: "document", id: rb.doc.id, decision: "approved" }),
  ];
  for (const x of calls) {
    expect(x.status).toBe(404);
    expect(x.body.message).toBe("Project not found");
    expect(x.text).not.toContain(bName);
  }
  expect((await engagementOf(b.ownerApi, rb.project.id)).length, "no event for P_B").toBe(eventsBefore);
  expect((await getDoc(b.ownerApi, rb.doc.id)).title).toBe("Scope");
  expect(JSON.stringify(await json(await b.ownerApi.get(`documents/${rb.doc.id}`), "doc B"))).not.toContain('"clientDecision":"approved"');
});

test("TC-118-08 A token cannot open another project of the same organisation that it was not granted", async ({ baseline, uid, caseDrift }) => {
  caseDrift("'portal_events' is read through GET /portal/engagement/<project> as the workspace owner. 'Harbour' and 'Riverside' are created in a throwaway workspace.");
  const tag = uid();
  const a = await crm(baseline.orgA.id, "CRM Portal Same Org Co", {});
  const admin = a.ws.ownerApi;
  const riv = await riverside(admin);
  const harbour = await riverside(admin, { name: `Harbour${tag}` });
  // 2 first (the single-project home logs one 'opened' event on Riverside): projects[] only Riverside
  const home = await publicCall("get", `public/portal/${riv.token}`);
  expect(home.status).toBe(200);
  expect(home.body.projects.map((p: { id: string }) => p.id)).toEqual([riv.project.id]);
  expect(home.text).not.toContain(`Harbour${tag}`);
  // 1: Harbour
  const res = await publicCall("get", `public/portal/${riv.token}/projects/${harbour.project.id}`);
  expect(res.status).toBe(404);
  expect(res.body.message).toBe("Project not found");
  expect(res.text).not.toContain(`Harbour${tag}`);
  const d = await publicCall("get", `public/portal/${riv.token}/projects/${harbour.project.id}/docs/${harbour.doc.id}`);
  expect(d.status).toBe(404);
  // 3: events
  expect((await engagementOf(admin, harbour.project.id)).filter((e) => e.kind !== "x"), "no event for Harbour").toHaveLength(0);
  expect((await engagementOf(admin, riv.project.id)).length, "control: Riverside's own open is logged").toBeGreaterThan(0);
  // control: Harbour's own token does open Harbour
  expect((await guestProject(harbour.token, harbour.project.id)).status).toBe(200);
});
