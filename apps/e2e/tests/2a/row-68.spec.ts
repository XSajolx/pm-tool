import { test, expect } from "../../src/fixtures.js";
import { workspace, signedIn } from "../1b/helpers.js";
import {
  MESSAGE_403_ADMIN,
  MESSAGE_403_ROLE,
  auditOf,
  ctxFor,
  inboxOf,
  json,
  makeProject,
  mkProject,
  openDocEditable,
  path,
  projectChannelMessages,
  withSql,
  type Doc,
} from "./helpers.js";

type Template = { id: string; title: string; icon: string | null; position: number; inKit: boolean };
const KIT = [
  ["🎯", "Project brief"],
  ["🚀", "Kickoff notes"],
  ["📝", "Statement of work"],
  ["🧪", "QA checklist"],
] as const;
const projectDocs = async (api: Awaited<ReturnType<typeof ctxFor>>, projectId: string) => json<Doc[]>(await api.get(`documents?projectId=${projectId}`), "project docs");

test("TC-68-01 New project receives the default kit quietly", async ({ browser, baseline, caseDrift, finding }) => {
  caseDrift("'a workspace with the default kit' is a throwaway workspace (the kit is created lazily with its four defaults); its admin is renamed Sajol. Docs-tab order is the order the Docs tab shows. 'No notifications' is checked on the inbox of the creator and of the owner, with a control (a review request) that proves the inbox path works");
  finding("The project's Docs tab lists the kit newest-first, i.e. in the reverse of the kit's order: QA checklist, Statement of work, Kickoff notes, Project brief (the case, and the Settings text \"created under every new project (in this order)\", expect Project brief first). The four docs, their icons and their filing under the project are right. documents.service.ts list() orders by updatedAt desc and the kit's inserts are made in template order, so the last-made doc comes first. Every other clause of the case (headings, no chat lines, no notifications, no activity rows) holds.");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Kit Co", "Sakif");
  const { acct, api: sajol } = await ws.add("admin", "Sajol");
  const templates = await json<Template[]>(await sajol.get("doc-templates"), "templates");
  expect(templates.map((t) => t.title)).toEqual(KIT.map(([, t]) => t));
  expect(templates.every((t) => t.inKit)).toBe(true);

  // 1: Projects > New project "Harbour"; save
  const { page, ctx } = await signedIn(browser, acct);
  await page.goto("/projects");
  await page.getByRole("button", { name: "New project", exact: true }).click();
  await page.getByPlaceholder("Website redesign").fill("Harbour");
  const created = page.waitForResponse(path("projects", "POST"));
  await page.getByRole("button", { name: "Create project", exact: true }).click();
  const made = await created;
  expect([200, 201]).toContain(made.status());
  const project = (await made.json()) as { id: string };
  // 2: Harbour > Docs tab
  await page.getByRole("link", { name: /Harbour/ }).first().click(); // the card opens the project's space; its "Project: Harbour" link is the project page
  await page.getByRole("link", { name: "Project: Harbour" }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}`));
  const docs = page.getByRole("heading", { name: "Docs", exact: true }).locator("..");
  const links = docs.getByRole("link");
  await expect(links).toHaveCount(4);
  const shown = await links.evaluateAll((els) => els.map((e) => ({ icon: e.querySelector("span")?.textContent ?? "", title: e.querySelector("span.truncate")?.textContent ?? "" })));
  expect(shown.map((r) => [r.icon, r.title]).sort()).toEqual(KIT.map(([i, t]) => [i, t]).sort()); // the four docs with their icons
  expect.soft(shown.map((r) => r.title), "the Docs tab lists the kit in the kit's order").toEqual(KIT.map(([, t]) => t));
  // each filed under Harbour
  const listed = await projectDocs(sajol, project.id);
  expect(listed).toHaveLength(4);
  for (const d of listed) expect((await json<Doc>(await sajol.get(`documents/${d.id}`), "doc")).projectId, d.title).toBe(project.id);
  // 3: open "Project brief": its headings
  await links.filter({ hasText: "Project brief" }).click();
  const prose = page.locator(".doc-prose[contenteditable]");
  await expect(prose).toBeVisible();
  await expect(prose.getByRole("heading")).toHaveText(["Goal", "Audience", "Scope", "Success looks like", "Constraints"]);

  // 4: Chat #harbour, Inbox, activity: nothing from the kit
  const detail = await json<{ stats: { channelId: string } }>(await sajol.get(`projects/${project.id}`), "project");
  const before = await projectChannelMessages(sajol, project.id);
  expect(before.filter((m) => m.body.includes("shared the doc"))).toEqual([]);
  await page.goto(`/chat/${detail.stats.channelId}`);
  await expect(page.getByText(/harbour/i).first()).toBeVisible(); // the channel is open
  await expect(page.getByText(/shared the doc/)).toHaveCount(0);
  for (const [, title] of KIT) await expect(page.getByText(title, { exact: false })).toHaveCount(0);
  const mine = (await inboxOf(sajol)).length;
  const owners = (await inboxOf(ws.ownerApi)).length;
  expect([mine, owners], "no notifications for anyone").toEqual([0, 0]);
  await page.goto("/inbox");
  await expect(page.getByRole("button", { name: /^All/ })).toBeVisible();
  for (const [, title] of KIT) await expect(page.getByText(title, { exact: false })).toHaveCount(0);
  for (const d of listed) expect(await auditOf(sajol, d.id), `activity rows of ${d.title}`).toEqual([]);

  // positive controls: a hand-made doc is announced and logged, and a review request does reach an inbox
  const manual = await json<Doc>(await sajol.post("documents", { data: { title: "Hand-made doc", projectId: project.id } }), "manual doc");
  expect((await projectChannelMessages(sajol, project.id)).map((m) => m.body)).toContain("shared the doc “Hand-made doc”");
  expect((await auditOf(sajol, manual.id, "created")).length, "control: a hand-made doc has a 'created' row").toBe(1);
  await json(await sajol.post(`documents/${manual.id}/review`, { data: { approverId: ws.owner.id } }), "review request");
  expect((await inboxOf(ws.ownerApi)).length, "control: the owner's inbox receives a notification").toBe(1);
  await ctx.close();
});

test("TC-68-06 Apply starter kit on demand skips existing titles", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace with a member renamed Rafi stands in for Org A; 'Legacy' starts with only 'Project brief' and 'Kickoff notes' because the other two kit docs are archived after project creation (a new project always gets the full kit). POST /doc-templates/apply answers 201 (NestJS default)");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Legacy Co", "Sakif");
  const rafi = await ws.add("member", "Rafi");
  const project = await mkProject(ws.ownerApi, "Legacy", [{ id: rafi.acct.id }]);
  for (const d of await projectDocs(ws.ownerApi, project.id)) {
    if (["Statement of work", "QA checklist"].includes(d.title)) expect((await ws.ownerApi.delete(`documents/${d.id}`)).ok()).toBe(true);
  }
  const start = (await projectDocs(rafi.api, project.id)).map((d) => d.title).sort();
  expect(start).toEqual(["Kickoff notes", "Project brief"]);

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto(`/projects/${project.id}`);
  const docs = page.getByRole("heading", { name: "Docs", exact: true }).locator("..");
  await expect(docs.getByRole("link")).toHaveCount(2);
  const dialogs: string[] = [];
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.accept();
  });
  // 1: click "📚 Apply starter kit"
  const first = page.waitForResponse(path("doc-templates/apply/" + project.id, "POST"));
  await docs.getByRole("button", { name: "📚 Apply starter kit" }).click();
  const r1 = await first;
  expect([200, 201]).toContain(r1.status());
  const ids = (await r1.json()) as string[];
  expect(ids).toHaveLength(2);
  // 2: the list
  await expect(docs.getByRole("link")).toHaveCount(4);
  const after = await projectDocs(rafi.api, project.id);
  expect(after.map((d) => d.title).sort()).toEqual(["Kickoff notes", "Project brief", "QA checklist", "Statement of work"]);
  expect(after.filter((d) => ids.includes(d.id)).map((d) => d.title).sort()).toEqual(["QA checklist", "Statement of work"]);
  expect(dialogs, "no alert after the first click").toEqual([]);
  // 3: again
  const second = page.waitForResponse(path("doc-templates/apply/" + project.id, "POST"));
  await docs.getByRole("button", { name: "📚 Apply starter kit" }).click();
  const r2 = await second;
  expect([200, 201]).toContain(r2.status());
  expect(await r2.json()).toEqual([]);
  await expect.poll(() => dialogs).toEqual(["All starter-kit docs already exist on this project."]);
  expect((await projectDocs(rafi.api, project.id)).map((d) => d.title).sort(), "no duplicates").toEqual(["Kickoff notes", "Project brief", "QA checklist", "Statement of work"]);
  await ctx.close();
});

test("TC-68-09 Role gates on templates and apply", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace with a member renamed Rafi, a guest renamed Nadia and an admin renamed Mina; the project's kit doc 'QA checklist' is archived first so that Rafi's apply visibly creates something. Writes answer 403 as the case says; apply answers 201 (NestJS default)");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Gates Co", "Sakif");
  const mina = await ws.add("admin", "Mina");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const P = await mkProject(ws.ownerApi, "P", [{ id: rafi.acct.id }, { id: nadia.acct.id, role: "viewer" }]);
  const qa = (await projectDocs(ws.ownerApi, P.id)).find((d) => d.title === "QA checklist")!;
  expect((await ws.ownerApi.delete(`documents/${qa.id}`)).ok()).toBe(true);
  const templates = await json<Template[]>(await rafi.api.get("doc-templates"), "Rafi reads the kit"); // 1: GET 200
  expect(templates).toHaveLength(4);
  const t = templates[0]!;

  // 1: Rafi's writes
  const checks: [string, Awaited<ReturnType<typeof rafi.api.post>>][] = [
    ["POST", await rafi.api.post("doc-templates", { data: { title: "x" } })],
    ["PATCH", await rafi.api.patch(`doc-templates/${t.id}`, { data: { title: "renamed" } })],
    ["DELETE", await rafi.api.delete(`doc-templates/${t.id}`)],
    ["PUT order", await rafi.api.put("doc-templates/order", { data: { ids: templates.map((x) => x.id).reverse() } })],
  ];
  for (const [what, res] of checks) {
    expect(res.status(), what).toBe(403);
    expect(await res.json(), what).toMatchObject({ message: MESSAGE_403_ADMIN });
  }
  const unchanged = await json<Template[]>(await mina.api.get("doc-templates"), "kit after refusals");
  expect(unchanged.map((x) => [x.id, x.title, x.position, x.inKit])).toEqual(templates.map((x) => [x.id, x.title, x.position, x.inKit]));
  // 3 (before 2, so the missing doc is still missing): Nadia's apply
  const nApply = await nadia.api.post(`doc-templates/apply/${P.id}`, { data: {} });
  expect(nApply.status()).toBe(403);
  expect(await nApply.json()).toMatchObject({ message: MESSAGE_403_ROLE });
  expect((await projectDocs(ws.ownerApi, P.id)).map((d) => d.title)).not.toContain("QA checklist");
  // 2: Rafi's apply works
  const rApply = await rafi.api.post(`doc-templates/apply/${P.id}`, { data: {} });
  expect([200, 201]).toContain(rApply.status());
  expect(((await rApply.json()) as string[])).toHaveLength(1);
  expect((await projectDocs(ws.ownerApi, P.id)).map((d) => d.title)).toContain("QA checklist");

  // 4: the settings page: Rafi sees a read-only kit; Mina (control) has the controls
  const r = await signedIn(browser, rafi.acct);
  await r.page.goto("/settings?section=dockit");
  const heading = r.page.getByRole("heading", { name: "Doc starter kit", exact: true });
  await expect(heading).toBeVisible();
  const area = heading.locator("..");
  await expect(area.getByRole("button", { name: "Delete" })).toHaveCount(0);
  await expect(area.getByPlaceholder("New template, e.g. Risk register")).toHaveCount(0);
  await expect(area.getByRole("button", { name: "Add template" })).toHaveCount(0);
  const boxes = area.getByRole("checkbox", { name: "in kit" });
  await expect(boxes).toHaveCount(4);
  for (const b of await boxes.all()) await expect(b).toBeDisabled();
  for (const b of await area.getByRole("button", { name: /^[▲▼]$/ }).all()) await expect(b).toBeDisabled();
  for (const b of await area.getByTitle("Icon").all()) await expect(b).toBeDisabled();
  await r.ctx.close();
  const m = await signedIn(browser, mina.acct);
  await m.page.goto("/settings?section=dockit");
  const mArea = m.page.getByRole("heading", { name: "Doc starter kit", exact: true }).locator("..");
  await expect(mArea.getByRole("button", { name: "Delete" })).toHaveCount(4);
  await expect(mArea.getByPlaceholder("New template, e.g. Risk register")).toBeVisible();
  await expect(mArea.getByRole("checkbox", { name: "in kit" }).first()).toBeEnabled();
  await m.ctx.close();
});

test("TC-68-10 Kit cannot be applied to another organisation's project", async ({ api, baseline, browser, finding, caseDrift }) => {
  finding("POST /doc-templates/apply/<Org B project> as an Org A admin answers 201 and inserts the kit's four documents with organization_id = Org A and project_id = the Org B project (a cross-tenant write; Org B's own list does not show them because it is filtered by organisation). Same defect as TC-20-08. Responsible: apps/api/src/modules/documents/doc-templates.service.ts applyKit() (never checks that projectId belongs to orgId) and doc-templates.controller.ts apply() (role check only).");
  const sajol = await api("sajol");
  caseDrift("Org B is a throwaway organisation (its owner is the Org B admin): the shared baseline Org B collects doc templates other cases add (TC-20-08's 'B-only'), which would change the size of P_B's own starter kit. The cross-org apply is made by Sajol from the baseline Org A, as the case states.");
  const orgB = await workspace(baseline.orgA.id, "Kit Tenant B");
  const bAcct = orgB.owner;
  const bAdmin = orgB.ownerApi;
  const tag = Date.now().toString(36);
  const PB = await makeProject(bAdmin, `Org B project ${tag}`);
  // READ: the case names stored state (documents rows whose project_id is P_B). No API lists documents across organisations, and the rows an Org A actor wrongly writes carry organization_id = Org A, so Org B's own document list never shows them
  const rowsOf = () => withSql((sql) => sql<{ organization_id: string; title: string }[]>`select organization_id, title from documents where project_id = ${PB.id} order by title`);
  const before = await rowsOf();
  expect(before.every((r) => r.organization_id === orgB.orgId)).toBe(true);
  expect(before, "Org B's own kit docs are there").toHaveLength(4);
  // control: the same call on an own-org project is accepted
  const own = await mkProject(sajol, `Org A project ${tag}`);
  const ownDoc = (await projectDocs(sajol, own.id)).find((d) => d.title === "QA checklist")!;
  expect((await sajol.delete(`documents/${ownDoc.id}`)).ok()).toBe(true);
  const ok = await sajol.post(`doc-templates/apply/${own.id}`, { data: {} });
  expect([200, 201]).toContain(ok.status());
  expect((await ok.json()) as string[]).toHaveLength(1);

  // 1: Sajol applies the kit to the Org B project
  const res = await sajol.post(`doc-templates/apply/${PB.id}`, { data: {} });
  const status = res.status();
  // 2: Org B's view, and the rows
  const after = await rowsOf();
  const foreign = after.filter((r) => r.organization_id !== orgB.orgId);
  test.info().annotations.push({ type: "t13-note", description: `POST apply/<Org B project> answered ${status}; documents with project_id = P_B: ${before.length} before, ${after.length} after; written under Org A: ${foreign.length} (${foreign.map((r) => r.title).join(", ")})` });
  const { page, ctx } = await signedIn(browser, bAcct);
  await page.goto(`/projects/${PB.id}`);
  const docs = page.getByRole("heading", { name: "Docs", exact: true }).locator("..");
  await expect(docs.getByRole("link")).toHaveCount(4); // Org B's own view of its project is unchanged
  await ctx.close();
  expect.soft(status, "the foreign project is refused as not found").toBe(404);
  expect.soft(foreign, "no document is written for another organisation's project").toEqual([]);
});
