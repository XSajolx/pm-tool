import { test, expect } from "../../src/fixtures.js";
import { WEB_URL } from "../../src/stack-env.js";
import { uiSignIn } from "./auth-helpers.js";
import { ctxFor, json, makeProject, makeSpace, makeTask, workspace } from "./b-helpers.js";

/** Throwaway workspace: Sajol (admin) owns two projects; Rafi (member) is on "Riverside" only. "Dotbox Rebrand" is the hidden one. */
async function world(orgAId: string, name: string) {
  const ws = await workspace(orgAId, name);
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const riverside = await makeProject(sajol.api, "Riverside");
  const hidden = await makeProject(sajol.api, "Dotbox Rebrand", { clientName: "Secret Client Ltd", budgetAmount: 98765 });
  await json(await sajol.api.post(`projects/${riverside.id}/members`, { data: { userIds: [rafi.acct.id] } }), "add Rafi to Riverside");
  return { ws, sajol, rafi, riverside, hidden };
}

test("TC-84-02 Member sees only projects they are on", async ({ browser, baseline }) => {
  const w = await world(baseline.orgA.id, "Access Co");
  const agency = await makeSpace(w.ws.ownerApi, "Agency ops"); // project-less space: shared workspace list
  const rafi = w.rafi.api;

  const spaces = await json<{ id: string; name: string }[]>(await rafi.get("spaces"), "spaces");
  expect(spaces.map((s) => s.name).sort()).toEqual(["Agency ops", "Riverside"]);
  const projects = await json<{ id: string; name: string }[]>(await rafi.get("projects"), "projects");
  expect(projects.map((p) => p.name)).toEqual(["Riverside"]);
  // Positive control: an admin sees both, so the filter (not an empty workspace) explains the result.
  expect((await json<{ name: string }[]>(await w.sajol.api.get("projects"))).map((p) => p.name).sort()).toEqual(["Dotbox Rebrand", "Riverside"]);
  const hid = await rafi.get(`projects/${w.hidden.id}`);
  expect(hid.status()).toBe(404);
  expect((await hid.json()).message).toBe("Project not found");
  expect((await rafi.get(`projects/${w.riverside.id}`)).status()).toBe(200);
  void agency;

  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, w.rafi.acct.email, w.rafi.acct.password);
  const sidebar = page.locator("aside").first();
  await expect(sidebar.getByRole("link", { name: "Riverside" })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: "Agency ops" })).toBeVisible();
  await expect(sidebar.getByText("Dotbox Rebrand")).toHaveCount(0);
  await ctx.close();
});

test("TC-84-03 Direct URL to a hidden project shows not-found", async ({ browser, baseline, finding }) => {
  const w = await world(baseline.orgA.id, "Direct URL Co");
  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  const seen: { url: string; status: number; body: Promise<string> }[] = [];
  page.on("response", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/")) seen.push({ url: r.url(), status: r.status(), body: r.text().catch(() => "") });
  });
  await uiSignIn(page, w.rafi.acct.email, w.rafi.acct.password);

  // Positive control: the project Rafi IS on renders.
  await page.goto(`/projects/${w.riverside.id}`);
  await expect(page.getByRole("heading", { name: "Riverside" }).first()).toBeVisible();

  seen.length = 0;
  await page.goto(`/projects/${w.hidden.id}`);
  await expect(page.getByText("That project could not be found")).toBeVisible();
  await expect(page.getByText("Dotbox Rebrand")).toHaveCount(0);
  await expect(page.getByText("Secret Client Ltd")).toHaveCount(0);
  await page.waitForLoadState("networkidle");

  const projectCalls = seen.filter((s) => s.url.includes(w.hidden.id));
  expect(projectCalls.length, "the page asked the API for the project").toBeGreaterThan(0);
  expect(projectCalls.some((s) => new URL(s.url).pathname === `/api/projects/${w.hidden.id}` && s.status === 404)).toBe(true);
  const succeeded = projectCalls.filter((c) => c.status < 400).map((c) => `${new URL(c.url).pathname} -> ${c.status}`);
  if (succeeded.length) finding(`Opening a hidden project's URL makes the page call sub-resources that SUCCEED for a member who is not on the project: ${succeeded.join(", ")}. The case expects 404 for the project and no successful sub-resource call, and no budget in any response. GET /api/time/summary/:projectId has no ProjectAccessService check and returns the hidden project's budgetAmount (98765 in this test) to the non-member; GET /api/time/entries?projectId=<id> also answers 200.`);
  expect.soft(succeeded, "sub-resource calls for the hidden project that succeeded").toEqual([]);
  for (const c of seen) {
    const body = await c.body;
    expect(body, c.url).not.toContain("Dotbox Rebrand");
    expect(body, c.url).not.toContain("Secret Client Ltd");
    expect.soft(body, `${c.url} leaks the hidden project's budget`).not.toContain("98765");
  }
  await ctx.close();
});

test("TC-84-04 Lists and tasks inside a hidden project are 404", async ({ baseline, caseDrift, finding }) => {
  caseDrift("case calls GET /api/lists/<L1>/tasks; the route is GET /api/tasks?listId=<L1> (no /lists/:id/tasks route exists). Same behaviour, so I used the real route.");
  const w = await world(baseline.orgA.id, "Hidden Tasks Co");
  const t1 = await makeTask(w.sajol.api, w.hidden.listId, "Hidden task T1");
  const rafi = w.rafi.api;
  // Positive control: a task Rafi may see is readable and writable by him (so the 404s below come from access, not from the routes).
  const mine = await makeTask(w.sajol.api, w.riverside.listId, "Visible task");
  expect((await rafi.get(`tasks/${mine.id}`)).status()).toBe(200);
  expect((await rafi.post(`tasks/${mine.id}/comments`, { data: { body: "control comment" } })).status()).toBeLessThan(300);

  const reads = [
    await rafi.get(`tasks/${t1.id}`),
    await rafi.patch(`tasks/${t1.id}`, { data: { title: "x" } }),
    await rafi.get(`tasks?listId=${w.hidden.listId}`),
    await rafi.get(`spaces/${w.hidden.spaceId}/overview`),
  ];
  for (const r of reads) {
    expect(r.status(), `${r.url()}`).toBe(404);
    expect((await r.json()).message).toMatch(/^(Task|List|Space) not found$/);
  }
  // Step 2: comment and time entry on T1.
  const comment = await rafi.post(`tasks/${t1.id}/comments`, { data: { body: "should not land" } });
  expect.soft(comment.status(), "comment on a hidden task").toBe(404);
  const entry = await rafi.post("time/entries", { data: { projectId: w.hidden.id, taskId: t1.id, startedAt: new Date().toISOString(), durationSeconds: 600, description: "hidden-project time" } });
  const entryOk = entry.status() < 300;
  if (entryOk) finding("POST /api/time/entries with a hidden project's projectId + taskId answers 2xx and records the time for a member who is not on that project (TimeController.createManual / TimeService.assertProjectAndTask check org membership of the project only, never ProjectAccessService). The case expects 404 and no time entry. Reads, task PATCH and comments are correctly 404.");
  expect.soft(entry.status(), "time entry on a hidden project").toBe(404);

  // No writes occurred (read back as the admin).
  const task = await json<{ title: string }>(await w.sajol.api.get(`tasks/${t1.id}`));
  expect(task.title).toBe("Hidden task T1");
  const act = await json<{ action?: string; body?: string }[]>(await w.sajol.api.get(`tasks/${t1.id}/activity`));
  expect(JSON.stringify(act)).not.toContain("should not land");
  const entries = await json<{ description: string | null }[]>(await w.sajol.api.get(`time/entries?projectId=${w.hidden.id}`));
  expect.soft(entries.filter((e) => e.description === "hidden-project time"), "time entries created in the hidden project").toHaveLength(0);
});

test("TC-84-10 Removing someone from the team hides the project immediately", async ({ browser, baseline }) => {
  const w = await world(baseline.orgA.id, "Remove Co");
  // Rafi is on Dotbox Rebrand ("hidden" in the helper's other cases) and has the project page open.
  await json(await w.sajol.api.post(`projects/${w.hidden.id}/members`, { data: { userIds: [w.rafi.acct.id] } }));
  const chBefore = await json<{ projectId: string | null }[]>(await w.rafi.api.get("chat/channels"));
  expect(chBefore.some((c) => c.projectId === w.hidden.id), "Rafi is in the project channel before").toBe(true);

  const rctx = await browser.newContext({ baseURL: WEB_URL });
  const rpage = await rctx.newPage();
  await uiSignIn(rpage, w.rafi.acct.email, w.rafi.acct.password);
  await rpage.goto(`/projects/${w.hidden.id}`);
  await expect(rpage.getByRole("heading", { name: "Dotbox Rebrand" }).first()).toBeVisible();

  const sctx = await browser.newContext({ baseURL: WEB_URL });
  const spage = await sctx.newPage();
  await uiSignIn(spage, w.sajol.acct.email, w.sajol.acct.password);
  await spage.goto(`/projects/${w.hidden.id}`);
  const chip = spage.locator("section", { has: spage.getByRole("heading", { name: "Team" }) }).locator("span").filter({ hasText: "Rafi" }).first();
  await expect(chip).toBeVisible();
  const del = spage.waitForResponse((r) => new URL(r.url()).pathname === `/api/projects/${w.hidden.id}/members/${w.rafi.acct.id}` && r.request().method() === "DELETE");
  await chip.getByTitle("Remove from team").click();
  expect((await del).status()).toBe(200);

  // Rafi's next requests: 404 (a refetch from his open tab, and direct calls).
  const r1 = await w.rafi.api.get(`projects/${w.hidden.id}`);
  expect(r1.status()).toBe(404);
  expect((await w.rafi.api.get(`tasks?listId=${w.hidden.listId}`)).status()).toBe(404);
  await rpage.reload();
  await expect(rpage.getByText("That project could not be found")).toBeVisible();
  const rside = rpage.locator("aside").first();
  await expect(rside.getByRole("link", { name: "Riverside" })).toBeVisible(); // control: the sidebar did load
  await expect(rside.getByText("Dotbox Rebrand")).toHaveCount(0); // the project's space is gone from the sidebar
  const chAfter = await json<{ projectId: string | null }[]>(await w.rafi.api.get("chat/channels"));
  expect(chAfter.some((c) => c.projectId === w.hidden.id), "Rafi is removed from the project channel").toBe(false);
  await rctx.close();
  await sctx.close();
});

test("TC-84-11 Project ids from another workspace are 404 regardless of role", async ({ baseline }) => {
  // "4S" and "Dotbox" are two throwaway workspaces; Sajol is admin of the first only.
  const four = await workspace(baseline.orgA.id, "Four S Tenant");
  const dot = await workspace(baseline.orgA.id, "Dotbox Tenant");
  const sajol = await four.add("admin", "Sajol");
  const p = await makeProject(dot.ownerApi, "Dotbox P");
  const t = await makeTask(dot.ownerApi, p.listId, "Task in P");
  // Positive control: the right owner sees both under the right workspace.
  expect((await dot.ownerApi.get(`projects/${p.id}`)).status()).toBe(200);
  expect((await dot.ownerApi.get(`tasks/${t.id}`)).status()).toBe(200);

  const proj = await sajol.api.get(`projects/${p.id}`);
  expect(proj.status()).toBe(404);
  const task = await sajol.api.get(`tasks/${t.id}`);
  expect(task.status()).toBe(404);
  // Admin status in 4S grants nothing in Dotbox: the same ids stay hidden even when the caller names Dotbox.
  const other = await ctxFor(sajol.acct, dot.orgId);
  const forbidden = await other.get(`projects/${p.id}`);
  expect(forbidden.status()).toBe(403);
  expect((await forbidden.json()).message).toBe("Not a member of this organization");
});
