import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { json, makeTask, project, signedIn, taskById, workspace, type TaskRow } from "./helpers.js";

type Tag = { id: string; name: string; color: string; spaceId?: string | null };
const INDIGO = "rgb(99, 102, 241)"; // #6366f1
const openTask = async (page: Page, listId: string, title: string) => {
  await page.goto(`/l/${listId}`);
  await page.getByRole("button").filter({ hasText: title }).first().click();
  const panel = page.getByTestId("task-panel");
  await expect(panel).toBeVisible();
  return panel;
};
const tagPicker = (panel: ReturnType<Page["getByTestId"]>) => panel.locator("select", { has: panel.page().locator("option", { hasText: "+ Tag" }) });
const tagsOf = async (api: APIRequestContext) => json<Tag[]>(await api.get("tags"), "tags");

test("TC-30-01 Add an existing tag from the picker", async ({ browser, baseline, uid, finding, caseDrift }) => {
  caseDrift("case says POST /tasks/:id/tags returns 200; it answers 201 (NestJS default, no @HttpCode). Asserted as 2xx, every other clause kept.");
  finding("The task panel's Activity tab does not show the tag just added: TagsField (TaskExtras.tsx, `add` mutation onSuccess=refresh) invalidates only ['task', id] and ['tasks'], never ['activity', id] (the feed query in TaskCollaboration.tsx, staleTime 5 s), so in the same session (panel open or re-opened) the new 'added the tag design' row is missing until a page reload. The API records it (activity action tagged, to: design) and the pill, list row, board card and picker clauses all pass. Same root cause as the TC-24-03 finding.");
  const ws = await workspace(baseline.orgA.id, "Tag Pick Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const design = await json<Tag>(await ws.ownerApi.post("tags", { data: { name: "design", color: "#6366f1" } }), "create tag");
  const title = `PM-143 tagged ${uid()}`;
  const task = await makeTask(ws.ownerApi, p.listId, title);

  const { page, ctx } = await signedIn(browser, rafi.acct);
  const panel = await openTask(page, p.listId, title);
  await expect(tagPicker(panel).locator("option", { hasText: "design" })).toHaveCount(1);
  const add = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/tasks/${task.id}/tags` && r.request().method() === "POST");
  await tagPicker(panel).selectOption({ label: "design" });
  const res = await add;
  expect([200, 201]).toContain(res.status()); // case says 200; POST answers 201 (NestJS default, no @HttpCode)
  const body = (await res.json()) as TaskRow;
  expect(body.tags!.map((t) => t.name)).toContain("design");

  // Pill in the panel, tinted indigo; no longer offered in the picker.
  const pill = panel.locator("span", { hasText: /^design×$/ }).first();
  await expect(pill).toBeVisible();
  await expect(pill).toHaveCSS("color", INDIGO);
  await expect(tagPicker(panel).locator("option", { hasText: "design" })).toHaveCount(0);
  // List row and board card.
  await page.keyboard.press("Escape");
  const row = page.getByRole("button").filter({ hasText: title }).first();
  await expect(row.getByText("design", { exact: true })).toHaveCSS("color", INDIGO);
  await page.getByRole("button", { name: "Board" }).click();
  const card = page.locator("p", { hasText: title }).locator("xpath=ancestor::div[contains(@class,'rounded-lg')][1]");
  await expect(card.getByText("design", { exact: true })).toHaveCSS("color", INDIGO);
  // Activity (re-opened so the feed is fetched fresh).
  // The Activity tab of the panel re-opened in the same session (no reload): the user looks right after tagging.
  await page.getByRole("button", { name: "List" }).click();
  await page.getByRole("button").filter({ hasText: title }).first().click();
  await page.getByTestId("task-panel").getByRole("button", { name: "activity" }).click();
  await expect.soft(page.getByTestId("task-panel").getByText("added the tag design"), "Activity tab right after tagging").toBeVisible();
  const feed = (await json<any[]>(await ws.ownerApi.get(`tasks/${task.id}/activity`), "activity")) as any[];
  const entry = feed.find((e) => e.action === "tagged");
  expect(entry, "activity has a 'tagged' entry").toBeTruthy();
  expect(entry.changes[0]).toMatchObject({ field: "tag", to: "design" });
  await page.goto(`/l/${p.listId}`);
  await page.getByRole("button").filter({ hasText: title }).first().click();
  await page.getByTestId("task-panel").getByRole("button", { name: "activity" }).click();
  await expect(page.getByTestId("task-panel").getByText("added the tag design")).toBeVisible();
  await ctx.close();
  expect(design.id).toBeTruthy();
});

test("TC-30-02 Create a tag inline and attach it", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("'the Tag filter and quick-add now list client-review': the Tag filter lists it, but quick-add has no tag list (it only parses #tag from the typed text). Checked instead that '#client-review' typed in quick-add resolves to the existing tag by name and creates no duplicate. The POST /tasks/:id/tags status is asserted as 2xx (201 by NestJS default).");
  const ws = await workspace(baseline.orgA.id, "Tag Inline Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const title = `PM-143 inline ${uid()}`;
  const task = await makeTask(ws.ownerApi, p.listId, title);
  expect((await tagsOf(ws.ownerApi)).map((t) => t.name)).not.toContain("client-review");

  const { page, ctx } = await signedIn(browser, rafi.acct);
  const panel = await openTask(page, p.listId, title);
  const created = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/tags" && r.request().method() === "POST");
  const attached = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/tasks/${task.id}/tags` && r.request().method() === "POST");
  await panel.getByPlaceholder("new tag…").fill("client-review");
  await panel.getByPlaceholder("new tag…").press("Enter");
  const c = await created;
  expect(c.status()).toBe(201);
  const tag = (await c.json()) as Tag;
  expect(tag.name).toBe("client-review");
  expect(tag.spaceId ?? null).toBeNull();
  expect(tag.color, "a palette colour").toMatch(/^#[0-9a-f]{6}$/i);
  expect(["#6366f1", "#0ea5e9", "#22c55e", "#f59e0b", "#ef4444", "#a855f7", "#64748b"]).toContain(tag.color);
  expect([200, 201]).toContain((await attached).status());
  await expect(panel.locator("span", { hasText: /^client-review×$/ })).toBeVisible();
  expect((await taskById(ws.ownerApi, task.id)).tags!.map((t) => t.id)).toEqual([tag.id]);

  // The Tag filter lists it.
  await page.keyboard.press("Escape");
  const filter = page.locator("label", { hasText: "Tag:" }).locator("select");
  await expect(filter.locator("option", { hasText: "client-review" })).toHaveCount(1);
  // Quick-add: it has no tag list of its own; "#client-review" resolves to this tag (matched by name) instead of creating a second one.
  await page.keyboard.press("n");
  const qa = page.getByPlaceholder(/Send client update tomorrow/);
  await expect(qa).toBeVisible();
  await qa.fill(`Follow up ${uid()} #client-review`);
  await expect(page.getByText("# client-review", { exact: true })).toBeVisible();
  await qa.press("Enter");
  await expect(page.getByText(/^Added “Follow up/)).toBeVisible();
  const all = await tagsOf(ws.ownerApi);
  expect(all.filter((t) => t.name.toLowerCase() === "client-review")).toHaveLength(1);
  await ctx.close();
});

test("TC-30-06 Member cannot rename, merge or retire; admin can", async ({ baseline, uid, caseDrift }) => {
  caseDrift("(1) POST /tags/:id/merge answers 201, not 200 (NestJS default, no @HttpCode); asserted as 2xx. (2) The case expects {merged:'bugs', into:'bug'} but runs the rename (bug -> Bug) first, so the target is already called 'Bug': asserted {merged:'bugs', into:'Bug'}.");
  const ws = await workspace(baseline.orgA.id, "Tag Admin Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const bug = await json<Tag>(await ws.ownerApi.post("tags", { data: { name: "bug" } }), "tag bug");
  const bugs = await json<Tag>(await ws.ownerApi.post("tags", { data: { name: "bugs" } }), "tag bugs");
  const onlyBugs = await makeTask(ws.ownerApi, p.listId, `only bugs ${uid()}`);
  const both = await makeTask(ws.ownerApi, p.listId, `both ${uid()}`);
  for (const [t, tag] of [[onlyBugs, bugs], [both, bug], [both, bugs]] as const) {
    expect((await ws.ownerApi.post(`tasks/${t.id}/tags`, { data: { tagId: tag.id } })).status()).toBeLessThan(300);
  }

  const attempts = async (api: typeof rafi.api) => ({
    rename: await api.patch(`tags/${bug.id}`, { data: { name: "Bug" } }),
    merge: await api.post(`tags/${bugs.id}/merge`, { data: { into: bug.id } }),
    retire: await api.delete(`tags/${bugs.id}`),
  });
  const r = await attempts(rafi.api);
  for (const [k, res] of Object.entries(r)) expect(res.status(), `member ${k}`).toBe(403);
  // Nothing happened.
  const unchanged = await tagsOf(ws.ownerApi);
  expect(unchanged.map((t) => t.name).sort()).toEqual(["bug", "bugs"]);
  expect((await taskById(ws.ownerApi, onlyBugs.id)).tags!.map((t) => t.name)).toEqual(["bugs"]);

  const a = await attempts(ws.ownerApi);
  expect(a.rename.status()).toBe(200);
  expect(((await a.rename.json()) as Tag).name).toBe("Bug");
  expect([200, 201]).toContain(a.merge.status()); // case says 200; POST answers 201 (NestJS default, no @HttpCode)
  // (the case writes into:"bug", but the rename in step 1 has already made the target "Bug")
  expect(await a.merge.json()).toEqual({ merged: "bugs", into: "Bug" });
  const tagged = async (id: string) => (await taskById(ws.ownerApi, id)).tags!.map((t) => t.name);
  expect(await tagged(onlyBugs.id)).toEqual(["Bug"]);
  expect(await tagged(both.id)).toEqual(["Bug"]); // exactly once
  expect(a.retire.status()).toBe(200);
  expect(await a.retire.json()).toMatchObject({ retired: true });
  expect((await tagsOf(ws.ownerApi)).map((t) => t.name), "bugs is gone from the pickers").toEqual(["Bug"]);
});

test("TC-30-07 Guest can view but not tag", async ({ browser, baseline, uid }) => {
  const ws = await workspace(baseline.orgA.id, "Tag Guest Co");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: nadia.acct, role: "viewer" }]);
  const title = `PM-143 guest ${uid()}`;
  const task = await makeTask(ws.ownerApi, p.listId, title);
  const design = await json<Tag>(await ws.ownerApi.post("tags", { data: { name: "design", color: "#6366f1" } }), "tag");
  expect((await ws.ownerApi.post(`tasks/${task.id}/tags`, { data: { tagId: design.id } })).status()).toBeLessThan(300);

  const { page, ctx } = await signedIn(browser, nadia.acct);
  const panel = await openTask(page, p.listId, title);
  await expect(panel.locator("span", { hasText: /^design×$/ })).toBeVisible(); // the pill renders
  await ctx.close();
  // Positive control: a member can tag.
  expect((await rafi.api.post("tags", { data: { name: "ok" } })).status()).toBeLessThan(300);
  expect((await nadia.api.post("tags", { data: { name: "nope" } })).status()).toBe(403);
  const other = await json<Tag>(await ws.ownerApi.post("tags", { data: { name: "extra" } }), "tag");
  expect((await nadia.api.post(`tasks/${task.id}/tags`, { data: { tagId: other.id } })).status()).toBe(403);
  expect((await taskById(ws.ownerApi, task.id)).tags!.map((t) => t.name)).toEqual(["design"]);
  expect((await tagsOf(ws.ownerApi)).map((t) => t.name)).not.toContain("nope");
});

test("TC-30-08 Tags are tenant-scoped", async ({ baseline, uid }) => {
  const a = await workspace(baseline.orgA.id, "Tag Tenant A");
  const b = await workspace(baseline.orgA.id, "Tag Tenant B", "Olga");
  const pb = await project(b, "Harbour", []);
  const ta = await json<Tag>(await a.ownerApi.post("tags", { data: { name: `a-only-${uid()}` } }), "tag A");
  const tb = await json<Tag>(await b.ownerApi.post("tags", { data: { name: `b-only-${uid()}` } }), "tag B");
  const task = await makeTask(b.ownerApi, pb.listId, `own ${uid()}`);

  const list = await tagsOf(b.ownerApi);
  expect(list.map((t) => t.id)).toContain(tb.id); // positive control
  expect(list.map((t) => t.id)).not.toContain(ta.id);
  const patch = await b.ownerApi.patch(`tags/${ta.id}`, { data: { name: "hijacked" } });
  expect(patch.status()).toBe(404);
  expect(((await patch.json()) as { message: string }).message).toBe("Tag not found");
  const attach = await b.ownerApi.post(`tasks/${task.id}/tags`, { data: { tagId: ta.id } });
  expect(attach.status()).toBe(400);
  expect(((await attach.json()) as { message: string }).message).toBe("Tag not found in this workspace");
  expect((await tagsOf(a.ownerApi)).find((t) => t.id === ta.id)!.name, "org A's tag is untouched").toBe(ta.name);
  expect((await taskById(b.ownerApi, task.id)).tags).toHaveLength(0);
});
