import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ADMIN, auditOf, docOf, json, makeProject, nodesOf, para, withSql, getDoc, type Doc } from "./helpers.js";
import { ctxFor, project as mkProjectIn, signedIn, workspace } from "../1b/helpers.js";
import { fresh } from "../1a/auth-helpers.js";
import { openSettingsSection } from "../1a/auth-helpers.js";

type Template = { id: string; title: string; icon: string | null; content: unknown; position: number; inKit: boolean };
type DocRow = Doc & { createdAt?: string };
const projectDocs = async (api: Awaited<ReturnType<typeof ctxFor>>, projectId: string) => json<DocRow[]>(await api.get(`documents?projectId=${projectId}`), "project docs");

test("TC-20-02 New project receives the kit quietly and in order", async ({ baseline, caseDrift }) => {
  caseDrift("'Kit as seeded' needs the default kit, which is the lazily created default of a fresh workspace; the project is created in a throwaway workspace by a throwaway admin renamed Sajol (Org A's own kit is shared state other cases edit)");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Kit workspace", "Sakif");
  const { acct, api: sajol } = await ws.add("admin", "Sajol");
  const sajolUser = acct;

  const templates = await json<Template[]>(await sajol.get("doc-templates"), "templates");
  expect(templates.map((t) => t.title)).toEqual(["Project brief", "Kickoff notes", "Statement of work", "QA checklist"]);
  expect(templates.every((t) => t.inKit)).toBe(true);

  // 1: create the project
  const project = await makeProject(sajol, "Riverside");

  // 2: its Docs tab (documents filed under it) and the project channel
  const listed = await projectDocs(sajol, project.id);
  expect(listed).toHaveLength(4);
  const docs = await Promise.all(listed.map(async (d) => json<DocRow>(await sajol.get(`documents/${d.id}`), "doc"))); // the list rows do not carry projectId / createdBy
  expect(docs.map((d) => d.title).sort()).toEqual(templates.map((t) => t.title).sort());
  for (const d of docs) {
    const t = templates.find((x) => x.title === d.title)!;
    expect(d.projectId, d.title).toBe(project.id);
    expect(d.icon, d.title).toBe(t.icon);
    expect(d.content, d.title).toEqual(t.content);
    expect(d.createdBy, d.title).toMatchObject({ id: sajolUser.id, name: "Sajol" });
  }
  // in template order: the docs were created one after another. READ: the title says "in order" and the API's createdAt is cut to milliseconds (the four inserts can share one), so the order is read from documents.created_at itself
  const order = await withSql((sql) => sql<{ title: string }[]>`select title from documents where project_id = ${project.id} order by created_at asc, id asc`);
  expect(order.map((r) => r.title)).toEqual(templates.map((t) => t.title));

  const detail = await json<{ stats: { channelId: string } }>(await sajol.get(`projects/${project.id}`), "project");
  const messages = await json<{ body: string }[]>(await sajol.get(`chat/channels/${detail.stats.channelId}/messages`), "messages");

  // positive control: a doc added by hand to the same project is announced, logged and followed
  const manual = await json<Doc>(await sajol.post("documents", { data: { title: "Hand-made doc", projectId: project.id } }), "manual doc");
  const messagesAfter = await json<{ body: string }[]>(await sajol.get(`chat/channels/${detail.stats.channelId}/messages`), "messages");
  expect(messagesAfter.some((m) => m.body.includes("shared the doc “Hand-made doc”")), "control: a hand-made doc is announced").toBe(true);
  expect((await auditOf(sajol, manual.id, "created")).length, "control: a hand-made doc has a 'created' row").toBe(1);
  const follows = await json<{ entityType: string; entityId: string }[]>(await sajol.get("notifications/follows"), "follows");
  expect(follows.some((f) => f.entityType === "document" && f.entityId === manual.id), "control: the author follows a hand-made doc").toBe(true);

  // the kit docs: no announcement, no 'created' row, no auto-follow
  expect(messages.filter((m) => m.body.includes("shared the doc"))).toEqual([]);
  expect(messagesAfter.filter((m) => m.body.includes("shared the doc")).map((m) => m.body)).toEqual(["shared the doc “Hand-made doc”"]);
  for (const d of docs) {
    expect(await auditOf(sajol, d.id), `activity rows for ${d.title}`).toEqual([]);
    expect(follows.some((f) => f.entityType === "document" && f.entityId === d.id), `follow of ${d.title}`).toBe(false);
  }
});

test("TC-20-06 Member can apply but cannot manage templates", async ({ baseline, browser }) => {
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Kit rbac workspace", "Sakif");
  const admin = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const project = await mkProjectIn(ws, "Rafi project", [{ acct: rafi.acct }]);
  const kit = await json<Template[]>(await admin.api.get("doc-templates"), "templates");
  expect(kit).toHaveLength(4);
  // control: the admin's identical calls are accepted
  const ok = await admin.api.post("doc-templates", { data: { title: "Admin made", inKit: false } });
  expect(ok.status()).toBe(201);
  const adminTemplate = (await ok.json()) as Template;
  expect((await admin.api.patch(`doc-templates/${adminTemplate.id}`, { data: { title: "Admin renamed" } })).status()).toBe(200);
  expect((await admin.api.put("doc-templates/order", { data: { ids: [] } })).status()).toBe(200);
  const target = kit[0]!;
  const before = await json<Template[]>(await admin.api.get("doc-templates"), "templates");

  // 1: Rafi's four calls
  for (const [what, res] of [
    ["POST", await rafi.api.post("doc-templates", { data: { title: "x" } })],
    ["PATCH", await rafi.api.patch(`doc-templates/${target.id}`, { data: { title: "y" } })],
    ["PUT order", await rafi.api.put("doc-templates/order", { data: { ids: [] } })],
    ["DELETE", await rafi.api.delete(`doc-templates/${target.id}`)],
  ] as const) {
    expect(res.status(), what).toBe(403);
    expect(await res.json(), what).toMatchObject({ message: MESSAGE_403_ADMIN });
  }
  expect(await json<Template[]>(await admin.api.get("doc-templates"), "templates"), "nothing changed").toEqual(before);

  // 2: apply to his own project: the kit is already there, so a template added afterwards is what gets created
  const extra = await json<Template>(await admin.api.post("doc-templates", { data: { title: "Extra doc" } }), "extra template");
  const applied = await rafi.api.post(`doc-templates/apply/${project.id}`, { data: {} });
  expect([200, 201]).toContain(applied.status());
  const created = (await applied.json()) as string[];
  expect(created).toHaveLength(1);
  expect(await json<DocRow>(await rafi.api.get(`documents/${created[0]}`), "created doc")).toMatchObject({ title: extra.title, projectId: project.id });

  // 3: Settings > Doc starter kit as Rafi: controls disabled, no add form, no Delete buttons; the owner sees them all
  const view = async (who: { acct: typeof rafi.acct }) => {
    const { page, ctx } = await signedIn(browser, who.acct);
    await openSettingsSection(page, "Doc starter kit");
    await expect(page.getByRole("heading", { name: "Doc starter kit" })).toBeVisible();
    return { page, ctx };
  };
  const owner = await view({ acct: ws.owner });
  await expect(owner.page.getByRole("button", { name: "Add template" })).toBeVisible();
  await expect(owner.page.getByRole("button", { name: "Delete", exact: true }).first()).toBeVisible();
  await expect(owner.page.getByTitle("Icon").first()).toBeEnabled();
  await expect(owner.page.getByRole("checkbox", { name: /in kit/ }).first()).toBeEnabled();
  await owner.ctx.close();

  const member = await view(rafi);
  const icons = member.page.getByTitle("Icon");
  await expect(icons).toHaveCount(kit.length + 2); // 4 defaults + "Admin renamed" + "Extra doc" (the member can read every template)
  for (const el of await icons.all()) await expect(el).toBeDisabled();
  const boxes = member.page.getByRole("checkbox", { name: /in kit/ });
  await expect(boxes).toHaveCount(kit.length + 2);
  for (const el of await boxes.all()) await expect(el).toBeDisabled();
  const names = member.page.locator("li").filter({ has: icons.first() }).first().getByRole("textbox").nth(1);
  void names;
  await expect(member.page.getByRole("button", { name: "Add template" })).toHaveCount(0);
  await expect(member.page.getByPlaceholder(/New template/)).toHaveCount(0);
  await expect(member.page.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
  await member.ctx.close();
});

test("TC-20-08 Templates and apply target are isolated per organisation", async ({ api, baseline, finding }) => {
  finding("POST /doc-templates/apply/<project of another organisation> answers 201 and creates the four kit documents under the caller's organisation with project_id pointing at the other organisation's project (DocTemplatesService.applyKit never checks the project's organisation; the controller only checks the role)");
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  const bAdmin = await ctxFor(await fresh(baseline.orgB.id, "admin"), baseline.orgB.id);
  const bTemplate = await json<Template>(await bAdmin.post("doc-templates", { data: { title: "B-only" } }), "Org B template");
  const bProject = await makeProject(bAdmin, `Org B project ${tag}`);
  const bDocsBefore = await projectDocs(bAdmin, bProject.id);
  expect(bDocsBefore.length).toBeGreaterThan(0); // control: Org B's own project has its kit
  const aProject = await makeProject(sajol, `Org A project ${tag}`);
  // control: the same apply call on an own-org project is accepted
  const own = await sajol.post(`doc-templates/apply/${aProject.id}`, { data: {} });
  expect([200, 201]).toContain(own.status());

  // 1: Sajol's template list
  const mine = await json<Template[]>(await sajol.get("doc-templates"), "templates");
  expect(mine.map((t) => t.title)).not.toContain("B-only");
  expect(mine.map((t) => t.id)).not.toContain(bTemplate.id);
  expect(mine.length).toBeGreaterThan(0); // control: the list is not simply empty
  expect((await json<Template[]>(await bAdmin.get("doc-templates"), "org B templates")).map((t) => t.title)).toContain("B-only");

  // 2: apply to the Org B project (the kit's docs already exist in Org B's own project only, so every template would be created)
  const rowsFor = () =>
    // READ: the case's step 3 names stored state (documents.organization_id for a project_id); no API lists rows of one org that point at another org's project
    withSql((sql) => sql<{ organization_id: string; title: string }[]>`select organization_id, title from documents where project_id = ${bProject.id} and organization_id = ${baseline.orgA.id}`);
  expect(await rowsFor()).toEqual([]); // before
  const res = await sajol.post(`doc-templates/apply/${bProject.id}`, { data: {} });
  const answer = { status: res.status(), body: await res.text() };

  // 3: no Org A documents pointing at the Org B project
  const leaked = await rowsFor();
  expect.soft(answer.status, "apply to a project outside the workspace answers 404").toBe(404);
  expect.soft(leaked, "no Org A documents point at the Org B project").toEqual([]);
  // Org B's own view of its project is untouched
  expect((await projectDocs(bAdmin, bProject.id)).map((d) => d.id).sort()).toEqual(bDocsBefore.map((d) => d.id).sort());
});
