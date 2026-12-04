import { test, expect } from "../../src/fixtures.js";
import { fresh } from "../1a/auth-helpers.js";
import { ctxFor, makeProject, makeTask } from "../1a/b-helpers.js";
import { MESSAGE_403_ROLE, docOf, expectNotFound, getDoc, json, makeDoc, mkProject, para, path } from "./helpers.js";

const NOT_HERE = "That record isn't in this workspace";

test("TC-61-01 Attach an existing doc to a project from the Docs tab", async ({ as, api }) => {
  test.slow();
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  const project = await mkProject(sajol, "Riverside"); // throwaway stand-in for the read-only baseline project
  const title = `SOW v1 ${tag}`;
  const doc = await makeDoc(sajol, title, docOf(para("Statement of work, first version")), { icon: "📝", body: "Statement of work, first version" });
  expect((await getDoc(sajol, doc.id)).links).toEqual([]); // not linked to Riverside

  const page = await as("sajol");
  await page.goto(`/projects/${project.id}`);
  const docs = page.getByRole("heading", { name: "Docs", exact: true }).locator("..");
  await expect(docs.getByRole("link")).not.toHaveCount(0); // a new project already lists its starter-kit docs, so the list is not empty
  await expect(docs.getByRole("link", { name: new RegExp(title) })).toHaveCount(0); // control: absent before
  await docs.getByRole("button", { name: "+ Attach existing doc" }).click();
  const picker = docs.getByRole("combobox").filter({ hasText: "Choose a doc…" });
  await picker.selectOption({ label: `📝 ${title}` });
  const attach = page.waitForResponse(path(`documents/${doc.id}/links`, "POST"));
  await docs.getByRole("button", { name: "Attach", exact: true }).click();
  const res = await attach;
  expect(res.status()).toBe(201);
  expect(await res.json()).toMatchObject({ id: doc.id });

  // the Docs tab lists it with excerpt and relative time; the picker is closed
  const row = docs.getByRole("link", { name: new RegExp(title) });
  await expect(row).toBeVisible();
  await expect(row).toContainText("Statement of work, first version");
  await expect(row).toContainText(/just now|\d+m ago|\d+h ago/);
  await expect(docs.getByRole("button", { name: "Attach", exact: true })).toHaveCount(0);
  await expect(picker).toHaveCount(0);
  await expect(docs.getByRole("button", { name: "+ Attach existing doc" })).toBeVisible();

  // open the doc, Options > "Attached to"
  await row.click();
  await expect(page).toHaveURL(new RegExp(`/docs/${doc.id}$`));
  await page.getByRole("button", { name: "Options", exact: true }).click();
  const attached = page.getByText("Attached to", { exact: true }).locator("..");
  await expect(attached).toContainText("📁");
  await expect(attached.getByRole("link", { name: "Riverside" })).toHaveAttribute("href", `/projects/${project.id}`);

  // exactly one link row for (doc, project, Riverside): the doc payload lists a doc's links
  const links = (await getDoc(sajol, doc.id)).links;
  expect(links.map((l) => [l.entityType, l.entityId])).toEqual([["project", project.id]]);
});

test("TC-61-07 Cannot attach a doc to a record from another organisation", async ({ api, baseline }) => {
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  const bAdmin = await ctxFor(await fresh(baseline.orgB.id, "admin"), baseline.orgB.id);
  const bProject = await makeProject(bAdmin, `Org B secret project ${tag}`);
  const bTask = await makeTask(bAdmin, bProject.listId, `Org B secret task ${tag}`);
  const bCompany = await json<{ id: string }>(await bAdmin.post("crm/companies", { data: { name: `Org B secret client ${tag}` } }), "org B company");
  const docA = await makeDoc(sajol, `Link target ${tag}`, docOf(para("a")), { body: "a" });
  const aProject = await mkProject(sajol, `Org A project ${tag}`);

  // control: the same call with an own-org record works (so the 400s below are about the record)
  const ok = await sajol.post(`documents/${docA.id}/links`, { data: { entityType: "project", entityId: aProject.id } });
  expect(ok.status()).toBe(201);
  const linksBefore = (await getDoc(sajol, docA.id)).links;
  expect(linksBefore).toHaveLength(1);

  for (const [entityType, entityId, name] of [["task", bTask.id, `Org B secret task ${tag}`], ["company", bCompany.id, `Org B secret client ${tag}`]] as const) {
    const res = await sajol.post(`documents/${docA.id}/links`, { data: { entityType, entityId } });
    expect(res.status(), entityType).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ message: NOT_HERE });
    expect(text, "the response never names the Org B record").not.toContain(name);
    expect(text).not.toContain("Org B secret");
  }
  // no rows written
  expect((await getDoc(sajol, docA.id)).links).toEqual(linksBefore);
});

test("TC-61-08 Linked-docs query for another org's record returns nothing", async ({ api, baseline }) => {
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  const bAdmin = await ctxFor(await fresh(baseline.orgB.id, "admin"), baseline.orgB.id);
  const bProject = await mkProject(bAdmin, `Org B project ${tag}`);
  const docB = await makeDoc(bAdmin, `Org B linked doc ${tag}`, docOf(para("b")), { projectId: bProject.id, body: "b" });
  expect((await bAdmin.post(`documents/${docB.id}/links`, { data: { entityType: "project", entityId: bProject.id } })).status()).toBe(201);
  const bLinks = (await getDoc(bAdmin, docB.id)).links;
  expect(bLinks).toHaveLength(1);

  // control: the same query inside Org B finds the linked doc, and Sajol's own-org equivalent works
  const own = await json<{ id: string }[]>(await bAdmin.get(`documents?entityType=project&entityId=${bProject.id}`), "org B own query");
  expect(own.map((d) => d.id)).toContain(docB.id); // plus the project's own starter-kit docs
  const aProject = await mkProject(sajol, `Org A project ${tag}`);
  const docA = await makeDoc(sajol, `Org A linked doc ${tag}`, docOf(para("a")), { body: "a" });
  await json(await sajol.post(`documents/${docA.id}/links`, { data: { entityType: "project", entityId: aProject.id } }), "own link");
  expect((await json<{ id: string }[]>(await sajol.get(`documents?entityType=project&entityId=${aProject.id}`), "own query")).map((d) => d.id)).toContain(docA.id);

  // 1: Sajol asks for Org B's project
  const res = await sajol.get(`documents?entityType=project&entityId=${bProject.id}`);
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual([]);
  // 2: attach / detach on an Org B doc
  await expectNotFound(await sajol.post(`documents/${docB.id}/links`, { data: { entityType: "project", entityId: aProject.id } }));
  await expectNotFound(await sajol.delete(`documents/${docB.id}/links/${bLinks[0]!.id}`));
  // Org B's link survived the DELETE attempt
  expect((await getDoc(bAdmin, docB.id)).links.map((l) => l.id)).toEqual([bLinks[0]!.id]);
});

test("TC-61-09 Guest cannot attach or detach docs", async ({ as, api, baseline, finding }) => {
  finding("A guest is shown \"+ Attach existing doc\" and \"New doc\" on a project's Docs tab (DocsTab.tsx does not check the role); \"Attach\" is refused by the API (403) but nothing tells the guest (the attach mutation has no onError), and the picker stays open. The case asks for the buttons hidden or an error toast");
  test.slow();
  const sajol = await api("sajol");
  const nadiaApi = await api("nadia");
  const tag = Date.now().toString(36);
  const project = await mkProject(sajol, "Riverside", [{ id: baseline.people.nadia.id, role: "viewer" }]); // throwaway stand-in for the read-only baseline project
  const d = await makeDoc(sajol, `Attached doc ${tag}`, docOf(para("d")), { body: "d" });
  const e = await makeDoc(sajol, `Pickable doc ${tag}`, docOf(para("e")), { body: "e" });
  const withLink = await json<{ links: { id: string }[] }>(await sajol.post(`documents/${d.id}/links`, { data: { entityType: "project", entityId: project.id } }), "attach D");
  const linkId = withLink.links[0]!.id;
  // control: a member can attach E (the same POST), then detach it again
  const rafi = await api("rafi");
  const attachedByMember = await json<{ links: { id: string }[] }>(await rafi.post(`documents/${e.id}/links`, { data: { entityType: "project", entityId: project.id } }), "member attach");
  expect((await rafi.delete(`documents/${e.id}/links/${attachedByMember.links[0]!.id}`)).status()).toBe(200);
  const before = { d: (await getDoc(sajol, d.id)).links, e: (await getDoc(sajol, e.id)).links };
  expect(before.d).toHaveLength(1);
  expect(before.e).toHaveLength(0);

  // 1-2: Nadia on the project's Docs tab
  const page = await as("nadia");
  await page.goto(`/projects/${project.id}`);
  const docs = page.getByRole("heading", { name: "Docs", exact: true }).locator("..");
  await expect(docs.getByRole("link", { name: new RegExp(d.title) })).toBeVisible(); // control: the guest can read the Docs tab
  const attachButton = docs.getByRole("button", { name: "+ Attach existing doc" });
  const shown = await attachButton.isVisible();
  let surfaced = false;
  // a refusal shown to the user: an alert, or text naming it; compared with what the page already says before the attempt
  const refusal = page.getByRole("alert").or(page.getByText(/requires role|forbidden|couldn.?t|could not|failed|not allowed|don.?t have permission/i));
  const refusalsBefore = await refusal.count();
  if (shown) {
    await attachButton.click();
    await docs.getByRole("combobox").filter({ hasText: "Choose a doc…" }).selectOption({ label: e.title });
    const refused = page.waitForResponse(path(`documents/${e.id}/links`, "POST"));
    await docs.getByRole("button", { name: "Attach", exact: true }).click();
    const res = await refused;
    expect(res.status()).toBe(403);
    expect(await res.json()).toMatchObject({ message: MESSAGE_403_ROLE });
    surfaced = await expect.poll(() => refusal.count(), { timeout: 3000 }).toBeGreaterThan(refusalsBefore).then(() => true, () => false);
  }
  expect.soft(!shown || surfaced, "the attach buttons are hidden for a guest, or the refusal is shown").toBe(true);

  // 3-4: directly
  const del = await nadiaApi.delete(`documents/${d.id}/links/${linkId}`);
  expect(del.status()).toBe(403);
  expect(await del.json()).toMatchObject({ message: MESSAGE_403_ROLE });
  const post = await nadiaApi.post(`documents/${e.id}/links`, { data: { entityType: "project", entityId: project.id } });
  expect(post.status()).toBe(403);
  expect(await post.json()).toMatchObject({ message: MESSAGE_403_ROLE });

  // no link changed
  expect((await getDoc(sajol, d.id)).links).toEqual(before.d);
  expect((await getDoc(sajol, e.id)).links).toEqual(before.e);
});
