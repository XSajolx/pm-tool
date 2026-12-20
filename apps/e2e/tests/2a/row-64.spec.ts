import { test, expect } from "../../src/fixtures.js";
import { workspace, signedIn, project as projectIn } from "../1b/helpers.js";
import {
  MESSAGE_403_ROLE,
  docOf,
  editorOf,
  expectNotFound,
  fresh,
  ctxFor,
  getDoc,
  json,
  makeDoc,
  makeProject,
  makeTask,
  openDoc,
  openOptions,
  para,
  path,
  withSql,
} from "./helpers.js";

const SELECTION = "Send revised SOW to Dotbox by Friday";

test("TC-64-01 Selection becomes a task linked back to the doc", async ({ browser, baseline, caseDrift, finding }) => {
  caseDrift("a throwaway workspace with an admin renamed Sajol stands in for the baseline (the project, its list and tasks are written): project 'Riverside' with its first list renamed 'Backlog' (SQL, arrangement only), and the starter kit's own 'Kickoff notes' doc given the selected sentence. Task references are per organisation ('PM-n'), not per project, so 'Attached to' shows '✓ PM-n <title>' where the case writes 'RIV-nn'");
  finding("Clicking \"✓ Task\" in the selection toolbar crashes the page: the app's error boundary shows \"Something went wrong!\" with \"Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node.\" (three page errors), and the quick-add dialog never appears. Reproduced with a triple click, with the keyboard selection and with a mouse drag, so it is not specific to how the text was selected. Responsible: apps/web/src/components/doc/DocEditor.tsx (the QuickAdd rendered as a sibling of the BubbleMenu at about line 313: onMakeTask sets taskFrom, the selection then changes and the BubbleMenu's tippy element is detached while React inserts the dialog). Nothing after step 2 of the case can be reached through the UI.");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Doc task workspace", "Sakif");
  const { acct, api: sajol } = await ws.add("admin", "Sajol");
  const project = await projectIn(ws, "Riverside");
  await withSql((sql) => sql`update lists set name = 'Backlog' where id = ${project.listId}`); // ARRANGEMENT: the default list of a new project is "Tasks"
  const kit = await json<{ id: string; title: string }[]>(await sajol.get(`documents?projectId=${project.id}`), "project docs");
  const doc = kit.find((d) => d.title === "Kickoff notes")!;
  expect(doc, "the kit's Kickoff notes").toBeTruthy();
  await json(await sajol.patch(`documents/${doc.id}`, { data: { content: docOf(para(SELECTION)), body: SELECTION } }), "write the sentence");
  expect((await getDoc(sajol, doc.id)).links).toEqual([]);

  const { page, ctx } = await signedIn(browser, acct);
  await openDoc(page, doc.id, "Kickoff notes");
  // 1: select the sentence (triple click selects the paragraph)
  await editorOf(page).getByText(SELECTION).click({ clickCount: 3 });
  // 2: "✓ Task" in the floating toolbar
  await page.getByRole("button", { name: "✓ Task", exact: true }).click();
  // 3: the banner and the pre-filled title; the list stays Riverside > Backlog
  const dialog = page.locator("form").filter({ has: page.getByPlaceholder("Send client update tomorrow !high @siam #client-review") });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("📄")).toBeVisible();
  await expect(dialog.getByText(`From Kickoff notes: ${SELECTION}`)).toBeVisible();
  await expect(dialog.getByPlaceholder("Send client update tomorrow !high @siam #client-review")).toHaveValue(SELECTION);
  await expect(dialog.getByRole("combobox").first().locator("option:checked")).toHaveText("Riverside › Backlog");
  // 4: Enter creates the task and links it to the doc
  const created = page.waitForResponse(path("tasks", "POST"));
  const linked = page.waitForResponse(path(`documents/${doc.id}/links`, "POST"));
  await page.keyboard.press("Enter");
  const taskRes = await created;
  expect([200, 201]).toContain(taskRes.status());
  const task = (await taskRes.json()) as { id: string; title: string; listId: string; description: string | null };
  expect([200, 201]).toContain((await linked).status());
  expect(task).toMatchObject({ title: SELECTION, listId: project.listId });
  const stored = await json<{ title: string; description: string | null; listId: string }>(await sajol.get(`tasks/${task.id}`), "task");
  expect(stored.description).toBe(`From doc “Kickoff notes”:\n> ${SELECTION}`);
  expect(stored.listId).toBe(project.listId);
  // document_links row: the doc payload lists a doc's links (doc, task, taskId)
  const links = (await getDoc(sajol, doc.id)).links;
  expect(links.map((l) => [l.entityType, l.entityId])).toEqual([["task", task.id]]);

  // 5: Options > Attached to
  const panel = await openOptions(page);
  const attached = panel.getByText("Attached to", { exact: true }).locator("..");
  const row = attached.locator("li").filter({ hasText: SELECTION });
  await expect(row).toBeVisible();
  await expect(row).toContainText(new RegExp(`✓\\s*[A-Z]+-\\d+ ${SELECTION}`));
  // 6: open the task: its Docs field lists the doc
  await row.getByRole("link", { name: SELECTION }).click();
  await expect(page).toHaveURL(new RegExp(`/l/${project.listId}`));
  const docsField = page.getByText("Docs", { exact: true }).locator("..");
  await expect(docsField.getByRole("link", { name: /Kickoff notes/ })).toBeVisible();
  await ctx.close();
});

test("TC-64-08 Guest cannot create a task from a doc", async ({ as, api, baseline, finding }) => {
  finding("The guest gets the full editing toolbar on a selection, including \"✓ Task\" (and bold, comment, snippet): the editor is editable for a guest (the case assumed a read-only renderer, \"assumed\" in its expected text). The two API calls the toolbar would lead to are refused with 403 and no rows are written, so nothing is created; the UI just offers an action that cannot succeed. DocEditor.tsx SelectionToolbar never reads the role.");
  const sajol = await api("sajol");
  const nadia = await api("nadia");
  const tag = Date.now().toString(36);
  const project = await makeProject(sajol, "Riverside");
  await json(await sajol.post(`projects/${project.id}/members`, { data: { userIds: [baseline.people.nadia.id] } }), "add Nadia");
  await json(await sajol.patch(`projects/${project.id}/members/${baseline.people.nadia.id}/role`, { data: { role: "viewer" } }), "viewer");
  const title = `Guest task ${tag}`;
  const doc = await makeDoc(sajol, title, docOf(para(SELECTION)), { projectId: project.id, body: SELECTION });
  const anyTask = await makeTask(sajol, project.listId, `Existing task ${tag}`);
  expect((await getDoc(nadia, doc.id)).title, "Nadia can read the doc").toBe(title);
  const tasksBefore = await json<{ id: string }[]>(await sajol.get(`tasks?listId=${project.listId}`), "tasks before");

  // 1: Nadia opens the doc and selects text
  const page = await as("nadia");
  await openDoc(page, doc.id, title);
  await page.getByText(SELECTION).click({ clickCount: 3 });
  await expect(page.getByRole("button", { name: "B", exact: true }), "the selection toolbar is up (so its absence of ✓ Task would mean something)").toBeVisible();
  await expect.soft(page.getByRole("button", { name: "✓ Task", exact: true }), "a guest is not offered \"✓ Task\" (the case assumes a read-only renderer)").toHaveCount(0);

  // 2-3: the API refuses both calls
  const create = await nadia.post("tasks", { data: { listId: project.listId, title: "x", description: `From doc “${title}”:\n> ${SELECTION}` } });
  expect(create.status()).toBe(403);
  expect(await create.json()).toMatchObject({ message: MESSAGE_403_ROLE });
  const link = await nadia.post(`documents/${doc.id}/links`, { data: { entityType: "task", entityId: anyTask.id } });
  expect(link.status()).toBe(403);
  expect(await link.json()).toMatchObject({ message: MESSAGE_403_ROLE });
  // no rows written
  const tasksAfter = await json<{ id: string }[]>(await sajol.get(`tasks?listId=${project.listId}`), "tasks after");
  expect(tasksAfter.map((t) => t.id).sort()).toEqual(tasksBefore.map((t) => t.id).sort());
  expect((await getDoc(sajol, doc.id)).links).toEqual([]);

  // control: an admin's same two calls go through
  const ok = await sajol.post("tasks", { data: { listId: project.listId, title: "x", description: `From doc “${title}”:\n> ${SELECTION}` } });
  expect([200, 201]).toContain(ok.status());
  const okLink = await sajol.post(`documents/${doc.id}/links`, { data: { entityType: "task", entityId: ((await ok.json()) as { id: string }).id } });
  expect([200, 201]).toContain(okLink.status());
  expect((await getDoc(sajol, doc.id)).links).toHaveLength(1);
});

test("TC-64-10 Task from a doc never links across organisations", async ({ api, baseline }) => {
  const sajol = await api("sajol");
  const bAdmin = await ctxFor(await fresh(baseline.orgB.id, "admin"), baseline.orgB.id);
  const tag = Date.now().toString(36);
  const projectA = await makeProject(sajol, "Org A project");
  const taskA = await makeTask(sajol, projectA.listId, `Org A task ${tag}`); // 1: a normal task in Org A
  const docB = await makeDoc(bAdmin, `Org B doc ${tag}`, docOf(para("Org B text")));
  const docA = await makeDoc(sajol, `Org A doc ${tag}`, docOf(para("Org A text")));
  expect((await getDoc(bAdmin, docB.id)).links).toEqual([]);

  // control: the same link on Org A's own doc is accepted
  const ok = await sajol.post(`documents/${docA.id}/links`, { data: { entityType: "task", entityId: taskA.id } });
  expect([200, 201]).toContain(ok.status());
  expect((await getDoc(sajol, docA.id)).links.map((l) => l.entityId)).toEqual([taskA.id]);

  // 2: Org B's doc id with Org A's task
  await expectNotFound(await sajol.post(`documents/${docB.id}/links`, { data: { entityType: "task", entityId: taskA.id } }));
  // 3: Org B's own view of the doc
  expect((await getDoc(bAdmin, docB.id)).links).toEqual([]);
});
