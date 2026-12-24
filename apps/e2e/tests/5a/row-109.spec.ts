import { test, expect } from "../../src/fixtures.js";
import { apiCall, json, mkStageTemplate, project, refusal, signedIn, stageTemplatesOf, workspace, MESSAGE_403_ADMIN, otherOrg } from "./helpers.js";
import { openSettingsSection } from "../1a/auth-helpers.js";

test("TC-109-02 Create a template with comma-separated stages", async ({ browser, baseline, caseDrift }) => {
  caseDrift("An existing template 'Existing sequence' (Alpha, Beta) is arranged first so the workspace's first stage-template read does not seed the 'Standard delivery' template, whose chips (1. Discovery ... 5. Launch) would be indistinguishable from the new card's chips. The case's steps and expectations are unchanged.");
  const ws = await workspace(baseline.orgA.id, "Stage Tpl Create Co");
  const sajol = await ws.add("admin", "Sajol");
  await mkStageTemplate(ws.ownerApi, "Existing sequence", ["Alpha", "Beta"]);

  const { page, ctx } = await signedIn(browser, sajol.acct);
  await page.goto("/");
  await openSettingsSection(page, "Stage templates");
  const name = page.getByPlaceholder("Name (e.g. Website build)");
  const stages = page.getByPlaceholder("Stages, comma-separated: Discovery, Design, Build, QA, Launch");
  await name.fill("Website build");
  await stages.fill("Discovery, Design , Build,, QA, Launch");
  const [res] = await Promise.all([page.waitForResponse(apiCall("stage-templates", "POST")), page.getByRole("button", { name: "Add template", exact: true }).click()]);
  expect(res.status()).toBe(201);
  expect(res.request().postDataJSON()).toEqual({ name: "Website build", stages: ["Discovery", "Design", "Build", "QA", "Launch"] });

  for (const [i, st] of ["Discovery", "Design", "Build", "QA", "Launch"].entries()) await expect(page.getByText(`${i + 1}. ${st}`, { exact: true })).toHaveCount(1);
  await expect(page.getByText("6. ", { exact: false })).toHaveCount(0);
  await expect(name).toHaveValue("");
  await expect(stages).toHaveValue("");
  const stored = (await stageTemplatesOf(ws.ownerApi)).find((t) => t.name === "Website build")!;
  expect(stored.stages).toEqual(["Discovery", "Design", "Build", "QA", "Launch"]);
  await ctx.close();
});

test("TC-109-04 Make default moves the badge", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Stage Tpl Default Co");
  const sajol = await ws.add("admin", "Sajol");
  const A = await mkStageTemplate(ws.ownerApi, "Template A", ["Plan", "Do"], true);
  const B = await mkStageTemplate(ws.ownerApi, "Template B", ["Kickoff", "Build", "Launch"]);

  const { page, ctx } = await signedIn(browser, sajol.acct);
  await page.goto("/");
  await openSettingsSection(page, "Stage templates");
  const badge = page.getByText("Default for new projects", { exact: true });
  await expect(badge).toHaveCount(1);
  expect(await page.getByRole("textbox").first().inputValue(), "A is first and default").toBe("Template A");
  await expect(page.getByRole("button", { name: "Make default", exact: true })).toHaveCount(1); // only B has it

  const [res] = await Promise.all([page.waitForResponse(apiCall(`stage-templates/${B.id}`, "PATCH")), page.getByRole("button", { name: "Make default", exact: true }).click()]);
  expect(res.status()).toBe(200);
  expect(res.request().postDataJSON()).toEqual({ isDefault: true });

  await page.reload();
  await openSettingsSection(page, "Stage templates");
  await expect(badge).toHaveCount(1);
  const first = page.getByRole("textbox").first();
  await expect(first).toHaveValue("Template B"); // B is listed first and carries the badge
  await expect(first.locator("xpath=following-sibling::span")).toHaveText("Default for new projects");
  await expect(page.getByRole("button", { name: "Make default", exact: true })).toHaveCount(1); // now A's

  const rows = await stageTemplatesOf(ws.ownerApi);
  expect(rows.map((t) => t.id)).toEqual([B.id, A.id]);
  expect(rows.map((t) => t.isDefault)).toEqual([true, false]);
  expect(rows.filter((t) => t.isDefault), "exactly one default").toHaveLength(1);
  await ctx.close();
});

test("TC-109-05 New project receives the default template's stages", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Stage Tpl Project Co");
  await mkStageTemplate(ws.ownerApi, "Template A", ["Plan", "Do"]);
  await mkStageTemplate(ws.ownerApi, "Template B", ["Kickoff", "Build", "Launch"], true);
  const p = await project(ws, "Riverside");

  const stages = await json<{ id: string; name: string; position: number; progress: { total: number; done: number } }[]>(await ws.ownerApi.get(`projects/${p.id}/stages`), "stages");
  expect(stages.map((s) => s.name)).toEqual(["Kickoff", "Build", "Launch"]);
  expect(stages.map((s) => s.position)).toEqual([1, 2, 3]);
  for (const s of stages) expect(s.progress).toEqual({ total: 0, done: 0 });

  const { page, ctx } = await signedIn(browser, ws.owner);
  await page.goto(`/projects/${p.id}`);
  for (const n of ["Kickoff", "Build", "Launch"]) await expect(page.getByRole("button", { name: n, exact: true })).toHaveCount(1);
  await expect(page.getByText("Tasks 0/0")).toHaveCount(3);
  await ctx.close();

  const feed = await json<{ entries: { action: string; entityType: string; entity: { label: string | null }; actor: { id: string } | null }[] }>(await ws.ownerApi.get(`projects/${p.id}/activity`), "project activity");
  const created = feed.entries.filter((e) => e.entityType === "stage" && e.action === "created");
  expect(created.map((e) => e.entity.label).sort()).toEqual(["Build", "Kickoff", "Launch"]);
  for (const e of created) expect(e.actor?.id, "created by the project's creator").toBe(ws.owner.id);
});

test("TC-109-09 Member cannot edit templates", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Stage Tpl Member Co");
  const rafi = await ws.add("member", "Rafi");
  const T = await mkStageTemplate(ws.ownerApi, "Template T", ["Kickoff", "Build"], true);
  const before = await stageTemplatesOf(ws.ownerApi);

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto("/");
  await openSettingsSection(page, "Stage templates");
  await expect(page.getByRole("heading", { name: "Stage templates" })).toBeVisible();
  await expect(page.getByText("Default for new projects", { exact: true })).toHaveCount(1); // control: the page loaded the template
  const boxes = page.getByRole("textbox");
  expect(await boxes.count(), "control: the template's inputs exist").toBeGreaterThanOrEqual(2);
  for (const i of Array.from({ length: await boxes.count() }, (_, k) => k)) await expect(boxes.nth(i)).toBeDisabled();
  await expect(page.getByRole("button", { name: "Make default" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Delete" })).toHaveCount(0);
  await expect(page.getByText("New template")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add template" })).toHaveCount(0);
  await ctx.close();

  const post = await rafi.api.post("stage-templates", { data: { name: "Rafi's", stages: ["One"] } });
  const patch = await rafi.api.patch(`stage-templates/${T.id}`, { data: { name: "Hijacked" } });
  const del = await rafi.api.delete(`stage-templates/${T.id}`);
  for (const r of [post, patch, del]) {
    expect(r.status()).toBe(403);
    expect(await refusal(r)).toBe(MESSAGE_403_ADMIN);
  }
  const get = await rafi.api.get("stage-templates");
  expect(get.status()).toBe(200);
  expect(await stageTemplatesOf(ws.ownerApi), "nothing changed").toEqual(before);
  // control: the same three calls work for the owner
  expect((await ws.ownerApi.post("stage-templates", { data: { name: "Owner's", stages: ["One"] } })).status()).toBe(201);
  expect((await ws.ownerApi.patch(`stage-templates/${T.id}`, { data: { name: "Renamed" } })).status()).toBe(200);
  expect(await (await ws.ownerApi.delete(`stage-templates/${T.id}`)).json()).toMatchObject({ deleted: true });
});

test("TC-109-10 Templates are isolated per organisation", async ({ baseline }) => {
  const a = await workspace(baseline.orgA.id, "Stage Tpl Tenant A Co");
  const adminA = await a.add("admin", "Admin A");
  const { ws: b } = await otherOrg(baseline.orgA.id, "Stage Tpl Tenant B Co");
  const TA = await mkStageTemplate(a.ownerApi, "Org A template", ["Alpha"], true);
  const TB = await mkStageTemplate(b.ownerApi, "Org B template", ["Zulu"], true);
  const pA = await project(a, "Riverside A");
  const stagesBefore = await json<{ id: string; name: string }[]>(await adminA.api.get(`projects/${pA.id}/stages`), "stages before");

  const list = await stageTemplatesOf(adminA.api);
  expect(list.map((t) => t.id)).toEqual([TA.id]);
  expect(list.map((t) => t.id)).not.toContain(TB.id);

  const patch = await adminA.api.patch(`stage-templates/${TB.id}`, { data: { name: "Hijacked" } });
  expect(patch.status()).toBe(404);
  expect(await refusal(patch)).toBe("Stage template not found");
  const apply = await adminA.api.post(`projects/${pA.id}/stages/apply-template`, { data: { templateId: TB.id } });
  expect(apply.status()).toBe(404);
  expect(await refusal(apply)).toBe("Stage template not found");

  expect((await stageTemplatesOf(b.ownerApi)).map((t) => [t.id, t.name])).toEqual([[TB.id, "Org B template"]]);
  expect(await json<{ id: string }[]>(await adminA.api.get(`projects/${pA.id}/stages`), "stages after"), "no stages were added").toEqual(stagesBefore);
  // control: applying org A's own template works
  const ok = await adminA.api.post(`projects/${pA.id}/stages/apply-template`, { data: { templateId: TA.id } });
  expect(ok.status()).toBeLessThan(300);
  expect((await json<{ name: string }[]>(await adminA.api.get(`projects/${pA.id}/stages`), "stages applied")).map((s) => s.name)).toContain("Alpha");
});
