import { test, expect } from "../../src/fixtures.js";
import { DAY_MS, MESSAGE_403_ADMIN_OWNER, addMembership, auditOf, csvTable, ctxFor, getBytes, json, makeTask, mkCompany, mkContact, mkMilestone, mkStages, mkTag, project, signedIn, tasksOfList, unzip, withSql, workspace, type Ws } from "./helpers.js";

const FILES = ["README.txt", "export.json", "projects.csv", "tasks.csv", "comments.csv", "documents.csv", "milestones.csv", "stages.csv", "time_entries.csv", "companies.csv", "contacts.csv", "deals.csv", "members.csv"];
const HEADERS: Record<string, string[]> = {
  "projects.csv": ["name", "status", "kind", "client", "lead", "startDate", "endDate", "budgetHours", "budgetAmount", "currency", "createdAt"],
  "tasks.csv": ["reference", "title", "project", "list", "status", "priority", "assignees", "tags", "startDate", "dueDate", "completedAt", "estimateMinutes", "createdAt", "description"],
  "comments.csv": ["task", "author", "body", "createdAt"],
  "documents.csv": ["title", "project", "reviewStatus", "updatedAt", "body"],
  "milestones.csv": ["project", "name", "targetDate", "reachedAt", "clientVisible"],
  "stages.csv": ["project", "name", "status", "progressPct", "startedAt", "completedAt"],
  "time_entries.csv": ["person", "project", "task", "startedAt", "endedAt", "hours", "billable", "note", "source"],
  "companies.csv": ["name", "website", "industry", "createdAt"],
  "contacts.csv": ["firstName", "lastName", "email", "phone", "title", "company"],
  "deals.csv": ["title", "value", "currency", "probability", "expectedCloseDate", "closedAt", "lostReason"],
  "members.csv": ["name", "email", "role", "weeklyCapacityHours"],
};
const slugOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const text = (zip: Map<string, Buffer>, name: string) => {
  const b = zip.get(name);
  expect(b, `${name} is in the archive`).toBeTruthy();
  return b!.toString("utf8");
};

/** One project with a task (assignee, tag, comment), a doc, a time entry, a milestone, a stage, a client company with a contact and a deal. Names carry `tag`, so they cannot match by chance. */
async function projectWith(ws: Ws, tag: string, name: string, member?: { id: string; name: string }) {
  const company = await mkCompany(ws.ownerApi, `${name} Client ${tag}`, { website: `https://${slugOf(name)}-${tag}.example.com`, industry: "Retail" });
  const contact = await mkContact(ws.ownerApi, `Jo${name}`, { lastName: `Contact${tag}`, email: `jo-${slugOf(name)}-${tag}@client.example.com`, companyId: company.id });
  const p = await project(ws, `${name} ${tag}`, [], { companyId: company.id });
  const taskTitle = `${name} task ${tag}`;
  const task = await makeTask(ws.ownerApi, p.listId, taskTitle, { priority: "high", ...(member ? { assigneeIds: [member.id] } : {}) });
  const t = await mkTag(ws.ownerApi, `${slugOf(name)}-tag-${tag}`);
  await json(await ws.ownerApi.post(`tasks/${task.id}/tags`, { data: { tagId: t.id } }), "tag the task");
  const commentBody = `${name} comment ${tag}`;
  await json(await ws.ownerApi.post(`tasks/${task.id}/comments`, { data: { body: commentBody } }), "comment");
  const docTitle = `${name} doc ${tag}`;
  const doc = await json<{ id: string }>(await ws.ownerApi.post("documents", { data: { title: docTitle, body: `${name} doc body ${tag}`, projectId: p.id } }), "doc");
  const note = `${name} time ${tag}`;
  await json(await ws.ownerApi.post("time/entries", { data: { projectId: p.id, taskId: task.id, startedAt: "2026-06-02T09:00:00.000Z", durationSeconds: 5400, description: note } }), "time entry");
  const ms = await mkMilestone(ws.ownerApi, p.id, `${name} milestone ${tag}`, { targetDate: "2026-12-01T00:00:00.000Z" });
  const stage = (await mkStages(ws.ownerApi, p.id, [`${name} stage ${tag}`]))[0]!;
  const dealTitle = `${name} deal ${tag}`;
  const deal = await json<{ id: string }>(await ws.ownerApi.post("crm/deals", { data: { title: dealTitle, companyId: company.id, value: 1200 } }), "deal");
  // ARRANGEMENT: link the deal to the project (the only API that sets deals.project_id is "convert to a project", which creates a second project)
  await withSql((sql) => sql`update deals set project_id = ${p.id} where id = ${deal.id}`);
  return { p, company, contact, task, taskTitle, tagName: `${slugOf(name)}-tag-${tag}`, commentBody, docTitle, doc, note, ms, stage, dealTitle, projectName: `${name} ${tag}`, companyName: `${name} Client ${tag}`, contactEmail: `jo-${slugOf(name)}-${tag}@client.example.com`, milestoneName: `${name} milestone ${tag}`, stageName: `${name} stage ${tag}` };
}

test("TC-117-01 Download the whole workspace ZIP", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sakif', member 'Rafi' as an assignee) holds the records, so the archive can be compared with exactly what was created. The file name carries the run's own UTC date, not 2026-09-21 (the server stamps the export day).");
  const tag = uid();
  const wsName = `Export Co ${tag}`;
  const ws = await workspace(baseline.orgA.id, wsName, "Sakif");
  const rafi = await ws.add("member", "Rafi");
  const mine = await projectWith(ws, tag, "Riverside", { id: rafi.acct.id, name: "Rafi" });

  const { page, ctx } = await signedIn(browser, ws.owner);
  // slow the response down so the transient label can be read
  await page.route("**/api/export/workspace", async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await page.goto("/settings?section=export");
  const button = page.getByRole("button", { name: "Download workspace (.zip)" });
  await expect(button).toBeVisible();
  const downloadP = page.waitForEvent("download");
  await button.click();
  await expect(page.getByRole("button", { name: "Preparing…" })).toBeDisabled();
  const dl = await downloadP;
  const name = dl.suggestedFilename();
  expect(name).toMatch(new RegExp(`^${slugOf(wsName)}-export-\\d{4}-\\d{2}-\\d{2}\\.zip$`));
  const day = Date.parse(name.match(/(\d{4}-\d{2}-\d{2})\.zip$/)![1]! + "T00:00:00Z");
  expect(Math.abs(day - Date.now()), "dated the run's own day").toBeLessThan(2 * DAY_MS);
  await expect(page.getByText(`Downloaded ${name}. Each export is recorded in the audit log.`, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Download workspace (.zip)" })).toBeEnabled();
  const path = await dl.path();
  expect(path).toBeTruthy();
  const { readFileSync } = await import("node:fs");
  const zip = unzip(readFileSync(path!));
  await ctx.close();

  // the response headers (the same call the page makes)
  const res = await getBytes(ws.ownerApi, "export/workspace");
  expect(res.status).toBe(200);
  expect(res.headers["content-type"]).toBe("application/zip");
  expect(res.headers["content-disposition"]).toMatch(/^attachment; filename="[^"]+"$/);
  expect(Number(res.headers["content-length"])).toBe(res.bytes.length);
  expect(res.bytes.length).toBeGreaterThan(0);

  // the entries
  expect([...zip.keys()]).toEqual(FILES);
  expect(text(zip, "README.txt")).toMatch(new RegExp(`^PM Tool export\\nWorkspace: ${wsName}\\nScope: whole workspace\\nExported: \\d{4}-`));
  const data = JSON.parse(text(zip, "export.json"));
  expect(data.scope).toEqual({ kind: "workspace" });
  expect(data.workspace).toMatchObject({ id: ws.orgId, name: wsName });
  expect(data.tasks.map((t: { title: string }) => t.title)).toEqual([mine.taskTitle]);
  expect(data.tasks[0]).toMatchObject({ assignees: ["Rafi"], tags: [mine.tagName], priority: "high" });
  expect(data.comments.map((c: { body: string }) => c.body)).toEqual([mine.commentBody]);
  // a new project starts with four starter docs of its own
  expect(data.documents.map((d: { title: string }) => d.title).sort()).toEqual(["Kickoff notes", "Project brief", "QA checklist", "Statement of work", mine.docTitle].sort());
  expect(data.timeEntries.map((e: { description: string }) => e.description)).toEqual([mine.note]);
  expect(data.companies.map((c: { name: string }) => c.name)).toEqual([mine.companyName]);
  expect(data.deals.map((d: { title: string }) => d.title)).toEqual([mine.dealTitle]);
  // every CSV: exact header, and the planted record
  for (const [file, headers] of Object.entries(HEADERS)) expect(csvTable(text(zip, file)).headers, file).toEqual(headers);
  const row = (file: string) => csvTable(text(zip, file)).rows;
  expect(row("projects.csv").map((r) => r.name)).toContain(mine.projectName);
  expect(row("projects.csv").find((r) => r.name === mine.projectName)).toMatchObject({ client: mine.companyName, status: "active" });
  expect(row("tasks.csv")).toHaveLength(1);
  expect(row("tasks.csv")[0]).toMatchObject({ title: mine.taskTitle, project: mine.projectName, assignees: "Rafi", tags: mine.tagName, priority: "high" });
  expect(row("comments.csv")).toMatchObject([{ body: mine.commentBody, author: "Sakif" }]);
  expect(row("documents.csv")).toHaveLength(5);
  expect(row("documents.csv").find((r) => r.title === mine.docTitle)).toMatchObject({ project: mine.projectName });
  expect(row("time_entries.csv")).toMatchObject([{ person: "Sakif", project: mine.projectName, hours: "1.5", note: mine.note }]);
  expect(row("milestones.csv")).toMatchObject([{ name: mine.milestoneName, project: mine.projectName }]);
  expect(row("stages.csv").map((r) => r.name)).toContain(mine.stageName);
  expect(row("companies.csv")).toMatchObject([{ name: mine.companyName, industry: "Retail" }]);
  expect(row("contacts.csv")).toMatchObject([{ email: mine.contactEmail, company: mine.companyName }]);
  expect(row("deals.csv")).toMatchObject([{ title: mine.dealTitle, value: "1200" }]);
  expect(row("members.csv").map((r) => r.name).sort()).toEqual(["Rafi", "Sakif"]);

  // the export is recorded
  const rows = (await auditOf(ws.ownerApi, "entityType=workspace")).entries.filter((e) => e.action === "export_created");
  expect(rows.length, "one audit row per export (the page and the header call)").toBe(2);
  expect(rows[0]!.actor).toMatchObject({ name: "Sakif" });
});

test("TC-117-02 Export a single (archived) project", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("a throwaway workspace; 'Riverside' is created and then archived through DELETE /projects/:id, next to a second project 'Harbour' (its own task, comment, doc, time, company, contact, deal) that must stay out of the file. The deal is tied to the project by a DB update (arrangement): no API sets deals.project_id other than 'convert to project', which makes a second project.");
  const tag = uid();
  const ws = await workspace(baseline.orgA.id, `Export One ${tag}`, "Sakif");
  const riverside = await projectWith(ws, tag, "Riverside");
  const harbour = await projectWith(ws, tag, "Harbour");
  expect((await ws.ownerApi.delete(`projects/${riverside.p.id}`)).ok()).toBe(true);
  const archived = await json<{ status: string }>(await ws.ownerApi.get(`projects/${riverside.p.id}`), "project");
  expect(archived.status).toBe("archived");

  const { page, ctx } = await signedIn(browser, ws.owner);
  await page.goto("/settings?section=export");
  await page.getByLabel("Project", { exact: true }).selectOption({ label: `${riverside.projectName} (archived)` });
  const downloadP = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download project (.zip)" }).click();
  const dl = await downloadP;
  const name = dl.suggestedFilename();
  expect(name).toMatch(new RegExp(`^${slugOf(riverside.projectName)}-export-\\d{4}-\\d{2}-\\d{2}\\.zip$`));
  await expect(page.getByText(`Downloaded ${name}. Each export is recorded in the audit log.`, { exact: true })).toBeVisible();
  const { readFileSync } = await import("node:fs");
  const zip = unzip(readFileSync((await dl.path())!));
  await ctx.close();

  const res = await getBytes(ws.ownerApi, `export/projects/${riverside.p.id}`);
  expect(res.status).toBe(200);
  expect(res.headers["content-type"]).toBe("application/zip");
  expect([...zip.keys()]).toEqual(FILES);
  const row = (file: string) => csvTable(text(zip, file)).rows;
  expect(row("projects.csv").map((r) => r.name)).toEqual([riverside.projectName]);
  expect(row("projects.csv")[0]!.status).toBe("archived");
  expect(row("tasks.csv").map((r) => r.title)).toEqual([riverside.taskTitle]);
  expect(row("comments.csv").map((r) => r.body)).toEqual([riverside.commentBody]);
  expect(row("documents.csv").map((r) => r.title)).toContain(riverside.docTitle);
  expect(row("documents.csv").map((r) => r.project), "every doc is Riverside's (the starter docs included)").toEqual(row("documents.csv").map(() => riverside.projectName));
  expect(row("documents.csv")).toHaveLength(5);
  expect(row("milestones.csv").map((r) => r.name)).toEqual([riverside.milestoneName]);
  expect(row("stages.csv").map((r) => r.name)).toContain(riverside.stageName);
  expect(row("stages.csv").map((r) => r.project), "every stage is Riverside's").toEqual(row("stages.csv").map(() => riverside.projectName));
  expect(row("time_entries.csv").map((r) => r.note)).toEqual([riverside.note]);
  expect(row("companies.csv").map((r) => r.name)).toEqual([riverside.companyName]);
  expect(row("contacts.csv").map((r) => r.email)).toEqual([riverside.contactEmail]);
  expect(row("deals.csv").map((r) => r.title)).toEqual([riverside.dealTitle]);
  expect(text(zip, "README.txt")).toContain(`Scope: project "${riverside.projectName}"`);
  const data = JSON.parse(text(zip, "export.json"));
  expect(data.scope).toEqual({ kind: "project", projectId: riverside.p.id, name: riverside.projectName });
  // nothing of Harbour anywhere in the archive; the positive control is Riverside's own data above
  for (const [file, buf] of zip) {
    for (const needle of [harbour.projectName, harbour.taskTitle, harbour.commentBody, harbour.docTitle, harbour.note, harbour.companyName, harbour.contactEmail, harbour.dealTitle, harbour.milestoneName, harbour.stageName]) {
      expect(buf.toString("utf8").includes(needle), `${file} must not hold "${needle}"`).toBe(false);
    }
  }
  const audit = (await auditOf(ws.ownerApi, `entityType=project`)).entries.filter((e) => e.action === "export_created" && e.entityId === riverside.p.id);
  expect(audit.length).toBe(2);
});

test("TC-117-04 Member, guest and client cannot export", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sakif', member 'Rafi', guest 'Nadia' and a second guest 'Mr. Kim' for the client token (Orbit has no client membership role; 'Mr. Kim' is a guest like the Org A persona). The refusals are followed by a read-back of the audit log (no export row from them) and an owner export as the positive control.");
  const tag = uid();
  const ws = await workspace(baseline.orgA.id, `Export RBAC ${tag}`, "Sakif");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const kim = await ws.add("guest", "Mr. Kim");
  const mine = await projectWith(ws, tag, "Riverside");
  const exportRows = async () => (await auditOf(ws.ownerApi, "limit=100")).entries.filter((e) => e.action === "export_created").length;
  expect(await exportRows()).toBe(0);

  for (const [who, acct, api] of [["Rafi", rafi.acct, rafi.api], ["Nadia", nadia.acct, nadia.api], ["Mr. Kim", kim.acct, kim.api]] as const) {
    const { page, ctx } = await signedIn(browser, acct);
    await page.goto("/settings?section=export");
    await expect(page.getByText("Only owners and admins can export data.", { exact: true }), who).toBeVisible();
    await expect(page.getByRole("button", { name: "Download workspace (.zip)" }), who).toHaveCount(0);
    await ctx.close();
    for (const p of ["export/workspace", `export/projects/${mine.p.id}`]) {
      const res = await getBytes(api, p);
      expect(res.status, `${who} GET ${p}`).toBe(403);
      expect(res.headers["content-type"], `${who} ${p}: no ZIP`).not.toContain("zip");
      expect(JSON.parse(res.bytes.toString("utf8")).message, `${who} ${p}`).toBe(MESSAGE_403_ADMIN_OWNER);
    }
  }
  // read-back: the refusals recorded nothing
  expect(await exportRows()).toBe(0);
  // positive control: the owner gets the ZIP, and that one export is recorded
  for (const p of ["export/workspace", `export/projects/${mine.p.id}`]) {
    const res = await getBytes(ws.ownerApi, p);
    expect(res.status, `owner GET ${p}`).toBe(200);
    expect(unzip(res.bytes).has("export.json")).toBe(true);
  }
  expect(await exportRows()).toBe(2);
});

test("TC-117-05 Cross-organisation project export is refused", async ({ baseline, uid, caseDrift }) => {
  caseDrift("org A and org B are two throwaway workspaces (owners 'Sakif' and 'Omar'); P_B is a project in B with a task, doc and company carrying B-only names. Step 2 greps every file of A's archive for B's ids and names, with A's own records as the positive control.");
  const tag = uid();
  const a = await workspace(baseline.orgA.id, `Export Tenant A ${tag}`, "Sakif");
  const b = await workspace(baseline.orgA.id, `Export Tenant B ${tag}`, "Omar");
  const mineA = await projectWith(a, tag, "Riverside");
  const theirs = await projectWith(b, tag, "Secretb");
  const exportRows = async (api: Ws["ownerApi"]) => (await auditOf(api, "limit=100")).entries.filter((e) => e.action === "export_created").length;

  // 1: A's owner asks for B's project
  const res = await getBytes(a.ownerApi, `export/projects/${theirs.p.id}`);
  expect(res.status).toBe(404);
  expect(res.headers["content-type"]).not.toContain("zip");
  expect(JSON.parse(res.bytes.toString("utf8")).message).toBe("Project not found");
  expect(await exportRows(a.ownerApi), "the refusal is not recorded").toBe(0);
  expect(await exportRows(b.ownerApi)).toBe(0);
  // control: A's owner can export A's own project
  const own = await getBytes(a.ownerApi, `export/projects/${mineA.p.id}`);
  expect(own.status).toBe(200);
  expect(unzip(own.bytes).has("export.json")).toBe(true);

  // 2: A's workspace export holds nothing of B
  const ws = await getBytes(a.ownerApi, "export/workspace");
  expect(ws.status).toBe(200);
  const zip = unzip(ws.bytes);
  const foreign = [b.orgId, theirs.p.id, theirs.task.id, theirs.company.id, theirs.contact.id, theirs.doc.id, theirs.projectName, theirs.taskTitle, theirs.commentBody, theirs.docTitle, theirs.note, theirs.companyName, theirs.contactEmail, theirs.dealTitle, theirs.milestoneName, theirs.tagName, b.owner.id, b.owner.email];
  for (const [file, buf] of zip) for (const needle of foreign) expect(buf.toString("utf8").includes(needle), `${file} must not hold "${needle}"`).toBe(false);
  // positive control: the same grep finds A's own data
  const all = [...zip.values()].map((x) => x.toString("utf8")).join("\n");
  for (const own of [mineA.projectName, mineA.taskTitle, mineA.companyName, a.orgId, mineA.p.id]) expect(all.includes(own), `A's own "${own}" is in the archive`).toBe(true);
  // read-back: B's data is still there
  const bTasks = await tasksOfList(b.ownerApi, theirs.p.listId);
  expect(bTasks.length).toBe(1);
});

test("TC-117-09 Export contains no secrets or foreign-tenant data", async ({ baseline, uid, caseDrift }) => {
  caseDrift("'Drive connected; Stripe/QBO configured' is arranged by DB inserts into the integrations table (arrangement): a Google Drive and a QuickBooks row whose token columns hold whole-value sentinels, since the real connect needs a consent screen. 'Password hashes' are the members' real Supabase bcrypt hashes (auth.users.encrypted_password, read-only) and 'auth subjects' are users.auth_subject: neither can be planted, both are real values that cannot occur by chance. Org B is a second throwaway workspace with its own distinctive records. The case greps for the words 'token', 'secret', 'ya29', 'sk_': those would match field names, so the verdict uses whole-value sentinels and the real hashes and subjects; the word grep is a T13 note.");
  const tag = uid();
  const a = await workspace(baseline.orgA.id, `Export Secrets A ${tag}`, "Sakif");
  const rafi = await a.add("member", "Rafi");
  const b = await workspace(baseline.orgA.id, `Export Secrets B ${tag}`, "Omar");
  const mineA = await projectWith(a, tag, "Riverside", { id: rafi.acct.id, name: "Rafi" });
  const theirs = await projectWith(b, tag, "Hidden");

  const sentinel = (kind: string) => `E2E-SENTINEL-${kind}-${tag}-${Math.random().toString(36).slice(2, 10)}`;
  const secrets = { driveAccess: `ya29.${sentinel("DRIVE-ACCESS")}`, driveRefresh: sentinel("DRIVE-REFRESH"), qboAccess: sentinel("QBO-ACCESS"), qboRefresh: sentinel("QBO-REFRESH"), stripe: `sk_live_${sentinel("STRIPE")}` };
  // ARRANGEMENT: connection rows for org A (the real connect needs a provider consent screen)
  await withSql((sql) => sql`
    insert into integrations (organization_id, provider, status, account_email, access_token, refresh_token, connected_by_id, connected_at, scopes)
    values (${a.orgId}, 'google_drive', 'connected', ${`drive-${tag}@example.com`}, ${secrets.driveAccess}, ${secrets.driveRefresh}, ${a.owner.id}, now(), ${secrets.stripe}),
           (${a.orgId}, 'quickbooks', 'connected', ${`qbo-${tag}@example.com`}, ${secrets.qboAccess}, ${secrets.qboRefresh}, ${a.owner.id}, now(), null)`);
  // control that the rows exist and are org A's
  const planted = await withSql((sql) => sql<{ n: number }[]>`select count(*)::int as n from integrations where organization_id = ${a.orgId}`);
  expect(planted[0]!.n).toBe(2);
  // the real secrets of A's people
  const people = await withSql((sql) => sql<{ auth_subject: string | null; encrypted_password: string | null }[]>`
    select u.auth_subject, au.encrypted_password from users u join memberships m on m.user_id = u.id left join auth.users au on au.id::text = u.auth_subject where m.organization_id = ${a.orgId}`);
  const subjects = people.map((p) => p.auth_subject).filter((x): x is string => Boolean(x));
  const hashes = people.map((p) => p.encrypted_password).filter((x): x is string => Boolean(x));
  expect(subjects.length, "both people have an auth subject").toBe(2);
  expect(hashes.length, "both people have a password hash").toBe(2);
  expect(hashes.every((h) => h.length >= 30)).toBe(true);

  // T13 probe set-up (wrapped; not part of the verdict): a public share link on the doc and the project's email-in address, so those secrets exist when the export runs
  const probe: string[] = [];
  try {
    const shared = await a.ownerApi.post(`documents/${mineA.doc.id}/share`);
    if (shared.ok()) probe.push(JSON.stringify(await shared.json()));
    const inbound = await a.ownerApi.get(`projects/${mineA.p.id}/inbound-email`);
    if (inbound.ok()) probe.push(JSON.stringify(await inbound.json()));
  } catch { /* a probe must never fail the case */ }

  const res = await getBytes(a.ownerApi, "export/workspace");
  expect(res.status).toBe(200);
  const zip = unzip(res.bytes);
  expect([...zip.keys()]).toEqual(FILES);

  const mustNotAppear: [string, string][] = [
    ...Object.entries(secrets).map(([k, v]) => [`connection secret ${k}`, v] as [string, string]),
    ...subjects.map((s) => ["auth subject", s] as [string, string]),
    ...hashes.map((h) => ["password hash", h] as [string, string]),
    ...[b.orgId, theirs.p.id, theirs.task.id, theirs.projectName, theirs.taskTitle, theirs.commentBody, theirs.docTitle, theirs.note, theirs.companyName, theirs.contactEmail, theirs.dealTitle, b.owner.email].map((v) => ["org B data", v] as [string, string]),
  ];
  for (const [file, buf] of zip) {
    const body = buf.toString("utf8");
    for (const [what, needle] of mustNotAppear) expect(body.includes(needle), `${file} must not hold the ${what}`).toBe(false);
  }
  // positive control: A's own planted records are in the same files (so the grep can see them)
  const all = [...zip.values()].map((x) => x.toString("utf8")).join("\n");
  for (const own of [mineA.projectName, mineA.taskTitle, mineA.commentBody, mineA.docTitle, mineA.note, mineA.companyName, mineA.contactEmail, mineA.dealTitle, a.owner.email, rafi.acct.email]) expect(all.includes(own), `A's own "${own}" is in the archive`).toBe(true);
  // members.csv: only these four columns
  const members = csvTable(zip.get("members.csv")!.toString("utf8"));
  expect(members.headers).toEqual(["name", "email", "role", "weeklyCapacityHours"]);
  expect(members.rows.map((r) => r.email).sort()).toEqual([a.owner.email, rafi.acct.email].sort());
  expect(members.rows.map((r) => r.role).sort()).toEqual(["member", "owner"]);

  // T13 notes (never the verdict): the words the case greps for, and other credential-like columns the JSON carries
  try {
    const hits: Record<string, string[]> = {};
    for (const [file, buf] of zip) for (const w of ["token", "secret", "ya29", "sk_"]) if (new RegExp(w, "i").test(buf.toString("utf8"))) (hits[w] ??= []).push(file);
    test.info().annotations.push({ type: "T13", description: `case's word grep matches: ${JSON.stringify(hits)}` });
    const json = JSON.parse(zip.get("export.json")!.toString("utf8"));
    const keys = new Set<string>();
    for (const group of ["projects", "documents", "contacts", "companies", "members"]) for (const r of json[group] ?? []) for (const k of Object.keys(r)) if (/token|secret|hash/i.test(k)) keys.add(`${group}.${k}=${r[k] === null ? "null" : "set"}`);
    test.info().annotations.push({ type: "T13", description: `credential-like fields in export.json: ${[...keys].join(", ") || "none"}` });
    const tokens = [...new Set(probe.flatMap((p) => p.match(/[A-Za-z0-9]{16,64}/g) ?? []))].filter((t) => !/^[0-9a-f-]{36}$/.test(t));
    const leaked = tokens.filter((t) => zip.get("export.json")!.toString("utf8").includes(t));
    test.info().annotations.push({ type: "T13", description: `public doc share / email-in secrets created before the export: ${tokens.length}; of those found in export.json: ${leaked.length}` });
  } catch { /* a note must never fail the case */ }
  void addMembership; void ctxFor;
});
