import { test, expect } from "../../src/fixtures.js";
import { WEB_URL } from "../../src/stack-env.js";
import { openSettingsSection, uiSignIn, withSql } from "./auth-helpers.js";
import { json, makeSpace, makeTask, path, workspace } from "./b-helpers.js";

const NOTICE = "You can view these settings. Only owners and admins can change them.";
type Tag = { id: string; name: string; color: string; taskCount?: number };

test("TC-113-01 Create a tag from Settings", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Tags Co");
  const sajol = await ws.add("admin", "Sajol");
  const space = await makeSpace(ws.ownerApi, "Work");
  const task = await makeTask(ws.ownerApi, space.firstListId, "Tag me");
  // Two existing tags so the alphabetical position and the palette colour (index = number of tags) are meaningful.
  for (const n of ["alpha", "zeta"]) expect((await ws.ownerApi.post("tags", { data: { name: n } })).status()).toBeLessThan(300);

  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, sajol.acct.email, sajol.acct.password);
  await openSettingsSection(page, "Tags");
  await expect(page.getByText("0 tasks")).toHaveCount(2); // the two existing tags have loaded (the palette colour is picked from their count)
  const input = page.getByPlaceholder("New tag (e.g. client-review)…");
  await input.fill("client-review");
  const created = page.waitForResponse(path("tags", "POST"));
  await page.getByRole("button", { name: "Add tag" }).click();
  const res = await created;
  expect(res.status()).toBe(201);
  const tag = (await res.json()) as Tag;
  expect(tag.name).toBe("client-review");
  expect(tag.color).toBe("#22c55e"); // TAG_PALETTE[2]: the third colour, two tags existed
  await expect(input).toHaveValue("");

  const row = page.locator("div.border-b").filter({ has: page.locator("input[type=color]") }).filter({ hasText: "0 tasks" });
  await expect(row).toHaveCount(3);
  await expect(page.locator("div.overflow-hidden input:not([type=color]):not([placeholder])")).toHaveCount(3);
  const names = await page.locator("div.overflow-hidden input:not([type=color]):not([placeholder])").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  expect(names).toEqual(["alpha", "client-review", "zeta"]); // alphabetical
  const mine = page.locator("div.border-b").filter({ has: page.locator("input[type=color]") }).nth(1); // alphabetical: alpha, client-review, zeta
  await expect(mine).toContainText("0 tasks");
  expect(await mine.locator("input:not([type=color])").inputValue()).toBe("client-review");

  // Offered in the task panel's picker.
  await page.goto(`/t/${task.id}`);
  await expect(page.getByText("Tags", { exact: true }).first()).toBeVisible();
  // The task panel's tag picker is the select whose first option is "+ Tag".
  const tagPicker = page.locator("select").filter({ has: page.locator("option", { hasText: "+ Tag" }) });
  await expect(tagPicker).toHaveCount(1);
  await expect(tagPicker.locator("option", { hasText: "client-review" })).toHaveCount(1);
  const picker = (await (await ws.ownerApi.get("tags")).json()) as Tag[];
  expect(picker.map((t) => t.name)).toContain("client-review");
  await ctx.close();
});

test("TC-113-03 Merge a tag into another", async ({ browser, baseline, caseDrift }) => {
  caseDrift("case says 200; POST answers 201 (NestJS default, no @HttpCode). Asserted as 2xx with body { merged: \"bugs\", into: \"Bug\" }.");
  const ws = await workspace(baseline.orgA.id, "Merge Co");
  const sajol = await ws.add("admin", "Sajol");
  const space = await makeSpace(ws.ownerApi, "Work");
  const tasks = [];
  for (const n of ["T1", "T2", "T3", "T4"]) tasks.push(await makeTask(ws.ownerApi, space.firstListId, n));
  const bugs = await json<Tag>(await ws.ownerApi.post("tags", { data: { name: "bugs" } }));
  const bug = await json<Tag>(await ws.ownerApi.post("tags", { data: { name: "Bug" } }));
  for (const t of [tasks[0]!, tasks[1]!, tasks[2]!]) expect((await ws.ownerApi.post(`tasks/${t.id}/tags`, { data: { tagId: bugs.id } })).status()).toBeLessThan(300);
  for (const t of [tasks[2]!, tasks[3]!]) expect((await ws.ownerApi.post(`tasks/${t.id}/tags`, { data: { tagId: bug.id } })).status()).toBeLessThan(300);
  const usage = async () => json<Tag[]>(await ws.ownerApi.get("tags?usage=true"));
  expect((await usage()).map((t) => [t.name, t.taskCount])).toEqual([["Bug", 2], ["bugs", 3]]);

  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, sajol.acct.email, sajol.acct.password);
  await openSettingsSection(page, "Tags");
  const bugsRow = page.locator("div.border-b").filter({ has: page.locator("input[type=color]") }).filter({ hasText: "3 tasks" });
  await bugsRow.getByRole("button", { name: "Merge…" }).click();
  const dialog = page.locator("div.fixed", { has: page.getByRole("heading", { name: "Merge “bugs” into…" }) });
  await dialog.locator("select").selectOption({ label: "Bug" });
  const merge = page.waitForResponse(path(`tags/${bugs.id}/merge`, "POST"));
  await dialog.getByRole("button", { name: "Merge tags" }).click();
  const res = await merge;
  expect([200, 201]).toContain(res.status());
  expect(res.request().postDataJSON()).toEqual({ into: bug.id });
  expect(await res.json()).toEqual({ merged: "bugs", into: "Bug" });

  await expect(page.locator("div.overflow-hidden").getByText("4 tasks")).toBeVisible(); // Bug: T1,T2,T3,T4 - T3 not duplicated
  await expect(dialog).toHaveCount(0);
  const after = await usage();
  expect(after.map((t) => [t.name, t.taskCount])).toEqual([["Bug", 4]]);
  expect((await json<Tag[]>(await ws.ownerApi.get("tags"))).map((t) => t.name)).toEqual(["Bug"]); // gone from the pickers too
  const names = await page.locator("div.overflow-hidden input:not([type=color]):not([placeholder])").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  expect(names).toEqual(["Bug"]);
  for (const t of tasks) {
    const full = await json<{ tags?: { name: string }[] }>(await ws.ownerApi.get(`tasks/${t.id}`));
    expect((full.tags ?? []).map((x) => x.name), t.id).toEqual(["Bug"]);
  }
  // "no task_tags rows reference 'bugs'": the retired tag is hidden from every API listing (tags and tags?usage=true skip archived tags),
  // so the link table is the only place that can show leftover rows. Verifies the clause named by the case.
  const [left] = await withSql((sql) => sql<{ n: number }[]>`select count(*)::int as n from task_tags where tag_id = ${bugs.id}`);
  expect(left!.n).toBe(0);
  await ctx.close();
});

test("TC-113-09 Member may create but not manage tags", async ({ browser, baseline, api, caseDrift }) => {
  caseDrift("case says 'guest and client roles get 403' on POST /api/tags. Orbit has no client membership role (enum owner|admin|member|guest; clients use token-link portal access, no account). Both seeded stand-ins are guests: a throwaway guest (Nadia) and the seed's Kim (the client stand-in), each tested for 403.");
  const ws = await workspace(baseline.orgA.id, "Tag RBAC Co");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const tag = await json<Tag>(await sajol.api.post("tags", { data: { name: "existing" } }));
  const other = await json<Tag>(await sajol.api.post("tags", { data: { name: "other" } }));
  // Positive control: the admin can manage.
  expect((await sajol.api.patch(`tags/${tag.id}`, { data: { color: "#ef4444" } })).status()).toBe(200);

  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, rafi.acct.email, rafi.acct.password);
  await openSettingsSection(page, "Tags");
  await expect(page.getByText(NOTICE)).toBeVisible();
  const rows = page.locator("div.max-w-3xl div.overflow-hidden");
  const inputs = rows.locator("input:not([type=color])");
  await expect(inputs).toHaveCount(2);
  for (const i of await inputs.all()) await expect(i).toBeDisabled();
  for (const i of await rows.locator("input[type=color]").all()) await expect(i).toBeDisabled();
  await expect(page.getByRole("button", { name: "Merge…", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Retire", exact: true })).toHaveCount(0);
  await expect(page.getByPlaceholder("New tag (e.g. client-review)…")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add tag" })).toHaveCount(0);

  const created = await rafi.api.post("tags", { data: { name: "design" } });
  expect(created.status()).toBe(201);
  expect(((await created.json()) as Tag).name).toBe("design");
  const denied = [
    await rafi.api.patch(`tags/${tag.id}`, { data: { name: "hacked" } }),
    await rafi.api.post(`tags/${tag.id}/merge`, { data: { into: other.id } }),
    await rafi.api.delete(`tags/${tag.id}`),
  ];
  for (const d of denied) {
    expect(d.status(), d.url()).toBe(403);
    expect((await d.json()).message).toBe("Requires role: owner or admin");
  }
  // Guest ("client") roles are refused creation too.
  const g = await nadia.api.post("tags", { data: { name: "from-guest" } });
  expect(g.status()).toBe(403);
  expect((await g.json()).message).toBe("Requires role: owner or admin or member");
  const k = await (await api("kim")).post("/tags", { data: { name: `from-client-${Date.now()}` } });
  expect(k.status()).toBe(403);
  expect((await k.json()).message).toBe("Requires role: owner or admin or member");
  // Nothing was touched.
  const now = await json<Tag[]>(await sajol.api.get("tags"));
  expect(now.map((t) => t.name).sort()).toEqual(["design", "existing", "other"]);
  await ctx.close();
});

test("TC-113-10 Tags are isolated per organisation", async ({ baseline }) => {
  const a = await workspace(baseline.orgA.id, "Tags Org A");
  const b = await workspace(baseline.orgA.id, "Tags Org B");
  const adminA = await a.add("admin", "Admin A");
  const spA = await makeSpace(a.ownerApi, "A work");
  const spB = await makeSpace(b.ownerApi, "B work");
  const ta = await json<Tag>(await adminA.api.post("tags", { data: { name: "ta" } }));
  const ta2 = await json<Tag>(await adminA.api.post("tags", { data: { name: "ta-two" } }));
  const tb = await json<Tag>(await b.ownerApi.post("tags", { data: { name: "tb" } }));
  const taskA = await makeTask(a.ownerApi, spA.firstListId, "A task");
  expect((await a.ownerApi.post(`tasks/${taskA.id}/tags`, { data: { tagId: ta.id } })).status()).toBeLessThan(300);
  for (const n of ["B1", "B2"]) {
    const t = await makeTask(b.ownerApi, spB.firstListId, n);
    expect((await b.ownerApi.post(`tasks/${t.id}/tags`, { data: { tagId: tb.id } })).status()).toBeLessThan(300);
  }
  const bBefore = await json<Tag[]>(await b.ownerApi.get("tags?usage=true"));
  expect(bBefore.find((t) => t.id === tb.id)?.taskCount).toBe(2); // control: B's tag really has two tasks

  const r1 = await adminA.api.patch(`tags/${tb.id}`, { data: { name: "Hacked" } });
  expect(r1.status()).toBe(404);
  expect((await r1.json()).message).toBe("Tag not found");
  const r2 = await adminA.api.post(`tags/${ta.id}/merge`, { data: { into: tb.id } });
  expect(r2.status()).toBe(404);
  expect((await r2.json()).message).toBe("Tag not found");
  // Step 3: A's usage list shows only A's tags with A's counts.
  const usage = await json<Tag[]>(await adminA.api.get("tags?usage=true"));
  expect(usage.map((t) => [t.name, t.taskCount])).toEqual([["ta", 1], ["ta-two", 0]]);
  expect(usage.map((t) => t.id)).not.toContain(tb.id);
  // Nothing moved: B's tag keeps its name and tasks; A's tag was not merged away.
  expect(await json<Tag[]>(await b.ownerApi.get("tags?usage=true"))).toEqual(bBefore);
  // Control: a same-org merge works (so the 404 above is the tenant check, not a broken route).
  expect((await adminA.api.post(`tags/${ta2.id}/merge`, { data: { into: ta.id } })).status()).toBeLessThan(300);
});
