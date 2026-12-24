import { test, expect } from "../../src/fixtures.js";
import { WEB_URL } from "../../src/stack-env.js";
import { uiSignIn } from "./auth-helpers.js";
import { json, makeProject, makeTask, path, workspace } from "./b-helpers.js";

type Team = { id: string; name: string; role: "lead" | "contributor" | "viewer" }[];

test("TC-85-01 Lead changes a teammate to Viewer", async ({ browser, baseline, caseDrift }) => {
  caseDrift("case says the chip shows a grey 'Viewer' badge after the change. A lead sees a role <select> on every non-lead chip (ProjectTeam: badges are only for people who cannot manage), so Rafi's view shows the select set to 'Viewer'; the grey badge is what Nadia sees. Both are asserted.");
  const ws = await workspace(baseline.orgA.id, "Roles Lead Co");
  const admin = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const project = await makeProject(admin.api, "Riverside", { leadId: rafi.acct.id });
  await json(await admin.api.post(`projects/${project.id}/members`, { data: { userIds: [nadia.acct.id] } }));
  await json(await admin.api.patch(`projects/${project.id}/members/${nadia.acct.id}/role`, { data: { role: "contributor" } }));
  const channelsBefore = await json<{ id: string; projectId: string | null }[]>(await nadia.api.get("chat/channels"));
  const channelBefore = channelsBefore.find((c) => c.projectId === project.id);
  expect(channelBefore, "Nadia is in the project channel").toBeTruthy();

  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, rafi.acct.email, rafi.acct.password);
  await page.goto(`/projects/${project.id}`);
  const team = page.locator("section", { has: page.getByRole("heading", { name: "Team" }) });
  const chip = team.locator("span").filter({ hasText: "Nadia" }).first();
  await expect(chip.getByTitle("Role on this project")).toHaveValue("contributor");
  const patch = page.waitForResponse(path(`projects/${project.id}/members/${nadia.acct.id}/role`, "PATCH"));
  await chip.getByTitle("Role on this project").selectOption({ label: "Viewer" });
  const res = await patch;
  expect(res.status()).toBe(200);
  const body = (await res.json()) as Team;
  expect(Array.isArray(body)).toBe(true);
  expect(body.find((m) => m.id === nadia.acct.id)?.role).toBe("viewer");
  await expect(chip.getByTitle("Role on this project")).toHaveValue("viewer");

  // Feed 'Team & details': project_updated with a memberRole change, by Rafi.
  const act = await json<{ entries: { action: string; actorId?: string; actor?: { id: string } | null; changes: { field: string; from: unknown; to: unknown }[] }[] }>(await rafi.api.get(`projects/${project.id}/activity`), "activity");
  const hit = act.entries.find((e) => e.action === "project_updated" && e.changes.some((c) => c.field === "memberRole" && c.to === "viewer"));
  expect(hit, "project_updated memberRole entry").toBeTruthy();
  expect(hit!.changes.find((c) => c.field === "memberRole")).toMatchObject({ from: nadia.acct.id, to: "viewer" });
  await page.reload(); // the open page's feed query is not invalidated by the role change; a reload shows the entry
  await page.getByRole("button", { name: /^Team & details/ }).click();
  await expect(page.getByText(/made Nadia a viewer/)).toBeVisible();
  await ctx.close();

  // Channel membership unchanged.
  const after = await json<{ id: string; projectId: string | null }[]>(await nadia.api.get("chat/channels"));
  expect(after.find((c) => c.projectId === project.id)?.id).toBe(channelBefore!.id);

  // Nadia's own view: a grey 'Viewer' badge, no select.
  const nctx = await browser.newContext({ baseURL: WEB_URL });
  const npage = await nctx.newPage();
  await uiSignIn(npage, nadia.acct.email, nadia.acct.password);
  await npage.goto(`/projects/${project.id}`);
  const nteam = npage.locator("section", { has: npage.getByRole("heading", { name: "Team" }) });
  const badge = nteam.getByText("Viewer", { exact: true }).first();
  await expect(badge).toBeVisible();
  await expect(badge).toHaveClass(/slate/);
  await expect(nteam.locator("select")).toHaveCount(0);
  await nctx.close();
});

test("TC-85-02 Viewer cannot write tasks, comments or time", async ({ baseline, caseDrift, finding }) => {
  caseDrift("Nadia is a workspace guest in the seed, and a guest is stopped by the role guard ('Requires role: owner or admin or member') before the project-viewer check can run, so the case's message \"You're a viewer on this project - read-only\" is only reachable by a team member who is a viewer on the project. I test both: Nadia (guest + viewer) must get 403 on all four writes, and a member who is a project viewer must get 403 with the case's exact message.");
  const ws = await workspace(baseline.orgA.id, "Viewer Co");
  const admin = await ws.add("admin", "Sajol");
  const nadia = await ws.add("guest", "Nadia");
  const viewer = await ws.add("member", "Vera");
  const contributor = await ws.add("member", "Rafi");
  const project = await makeProject(admin.api, "Riverside");
  for (const [m, role] of [[nadia, "viewer"], [viewer, "viewer"], [contributor, "contributor"]] as const) {
    await json(await admin.api.post(`projects/${project.id}/members`, { data: { userIds: [m.acct.id] } }));
    await json(await admin.api.patch(`projects/${project.id}/members/${m.acct.id}/role`, { data: { role } }));
  }
  const task = await makeTask(admin.api, project.listId, "Existing task");
  const now = new Date().toISOString();

  // Positive control: the contributor can do all four.
  expect((await contributor.api.post("tasks", { data: { listId: project.listId, title: "control task" } })).status()).toBeLessThan(300);
  expect((await contributor.api.patch(`tasks/${task.id}`, { data: { title: "Existing task" } })).status()).toBeLessThan(300);
  expect((await contributor.api.post(`tasks/${task.id}/comments`, { data: { body: "control" } })).status()).toBeLessThan(300);
  expect((await contributor.api.post("time/entries", { data: { projectId: project.id, taskId: task.id, startedAt: now, durationSeconds: 60 } })).status()).toBeLessThan(300);

  const writes = (api: typeof nadia.api, tag: string) => ({
    "POST task": () => api.post("tasks", { data: { listId: project.listId, title: `viewer-${tag}` } }),
    "PATCH task": () => api.patch(`tasks/${task.id}`, { data: { title: `viewer-${tag}` } }),
    "POST comment": () => api.post(`tasks/${task.id}/comments`, { data: { body: `viewer-${tag}` } }),
    "POST time entry": () => api.post("time/entries", { data: { projectId: project.id, taskId: task.id, startedAt: now, durationSeconds: 120, description: `viewer-${tag}` } }),
  });
  // Guest viewer (the case's persona).
  for (const [label, call] of Object.entries(writes(nadia.api, "guest"))) {
    const r = await call();
    expect(r.status(), `Nadia ${label}`).toBe(403);
  }
  // Member viewer: the project-viewer message.
  const failures: string[] = [];
  for (const [label, call] of Object.entries(writes(viewer.api, "member"))) {
    const r = await call();
    if (r.status() !== 403) failures.push(`${label} -> ${r.status()}`);
    else expect.soft((await r.json()).message, `member viewer ${label}`).toBe("You're a viewer on this project - read-only");
  }
  if (failures.length) finding(`A team member who is a project VIEWER can still write: ${failures.join(", ")}. TimeController.createManual/start only check the workspace role (WRITERS) and that the project is in the org, never ProjectAccessService.assertCanContributeList/Task, so the viewer's time entry is recorded (and for a hidden project too). The task POST/PATCH and comment routes do answer 403 "You're a viewer on this project - read-only".`);
  expect.soft(failures, "member-viewer writes that were not 403").toEqual([]);

  // Reads stay 200 for both.
  for (const who of [nadia, viewer]) {
    expect((await who.api.get(`tasks?listId=${project.listId}`)).status()).toBe(200);
    expect((await who.api.get(`tasks/${task.id}`)).status()).toBe(200);
  }
});

test("TC-85-03 Contributor can work but not manage", async ({ browser, baseline, caseDrift, finding }) => {
  caseDrift("case says the working calls answer 200; POST answers 201 (NestJS default, no @HttpCode). Asserted as 2xx. Mina is a workspace member here (the seed's Mina is an admin), so a fresh member plays her.");
  const ws = await workspace(baseline.orgA.id, "Contributor Co");
  const admin = await ws.add("admin", "Sajol");
  const mina = await ws.add("member", "Mina");
  const nadia = await ws.add("guest", "Nadia");
  const other = await ws.add("member", "Other");
  const project = await makeProject(admin.api, "Riverside");
  await json(await admin.api.post(`projects/${project.id}/members`, { data: { userIds: [mina.acct.id, nadia.acct.id] } }));
  await json(await admin.api.patch(`projects/${project.id}/members/${nadia.acct.id}/role`, { data: { role: "viewer" } }));
  const stages = await json<{ id: string }[]>(await admin.api.get(`projects/${project.id}/stages`), "stages");
  const stage = stages[0]!;
  const ms = await json<{ id: string }>(await admin.api.post(`projects/${project.id}/milestones`, { data: { name: "M1" } }), "milestone");

  // 1: the working calls.
  const task = await mina.api.post("tasks", { data: { listId: project.listId, title: "Mina's task" } });
  expect(task.status()).toBeLessThan(300);
  const taskId = ((await task.json()) as { id: string }).id;
  expect((await mina.api.post(`tasks/${taskId}/comments`, { data: { body: "hello" } })).status()).toBeLessThan(300);
  expect((await mina.api.post("time/entries", { data: { projectId: project.id, taskId, startedAt: new Date().toISOString(), durationSeconds: 900 } })).status()).toBeLessThan(300);

  // 2: management calls.
  const manage = {
    "POST members": () => mina.api.post(`projects/${project.id}/members`, { data: { userIds: [other.acct.id] } }),
    "PATCH member role": () => mina.api.patch(`projects/${project.id}/members/${nadia.acct.id}/role`, { data: { role: "contributor" } }),
    "DELETE member": () => mina.api.delete(`projects/${project.id}/members/${nadia.acct.id}`),
    "PATCH project details": () => mina.api.patch(`projects/${project.id}`, { data: { description: "changed by a contributor" } }),
    "PATCH stage": () => mina.api.patch(`stages/${stage.id}`, { data: { name: "Renamed by contributor" } }),
    "POST stage": () => mina.api.post(`projects/${project.id}/stages`, { data: { name: "Added by contributor" } }),
    "PATCH milestone": () => mina.api.patch(`milestones/${ms.id}`, { data: { name: "Renamed by contributor" } }),
    "POST milestone": () => mina.api.post(`projects/${project.id}/milestones`, { data: { name: "Added by contributor" } }),
  };
  const notBlocked: string[] = [];
  for (const [label, call] of Object.entries(manage)) {
    const r = await call();
    if (r.status() !== 403) {
      notBlocked.push(`${label} -> ${r.status()}`);
      continue;
    }
    expect.soft((await r.json()).message, label).toBe("Only the project lead can do that");
  }
  if (notBlocked.length) finding(`A project CONTRIBUTOR (workspace member, not lead) is not stopped from managing: ${notBlocked.join(", ")}. Members/roles/project-details answer 403 "Only the project lead can do that", but stage and milestone routes (PATCH /api/stages/:id, POST /api/projects/:id/stages, PATCH /api/milestones/:id) only check the workspace role, not ProjectAccessService.assertCanManage (only POST milestones has it). The case expects every one of them to be 403.`);
  expect.soft(notBlocked, "management calls a contributor got through").toEqual([]);
  // Whatever got through, the team and details that ARE guarded did not change.
  const team = await json<Team>(await admin.api.get(`projects/${project.id}/members`));
  expect(team.find((m) => m.id === nadia.acct.id)?.role).toBe("viewer");
  expect(team.map((m) => m.id)).not.toContain(other.acct.id);

  // Team card: badges only for Mina.
  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, mina.acct.email, mina.acct.password);
  await page.goto(`/projects/${project.id}`);
  const card = page.locator("section", { has: page.getByRole("heading", { name: "Team" }) });
  await expect(card.getByText("Nadia")).toBeVisible();
  await expect(card.getByText("Viewer", { exact: true })).toBeVisible();
  await expect(card.locator("select")).toHaveCount(0);
  await expect(card.getByTitle("Remove from team")).toHaveCount(0);
  await ctx.close();
});

test("TC-85-10 Role for a user outside the workspace", async ({ baseline, caseDrift }) => {
  caseDrift("Kim is an Org A guest in the seed, not a Dotbox-only user, so a user who belongs only to a second throwaway workspace plays 'Mr. Kim'; Sajol is admin of the first throwaway workspace.");
  const four = await workspace(baseline.orgA.id, "Four S Roles");
  const dot = await workspace(baseline.orgA.id, "Dotbox Roles");
  const sajol = await four.add("admin", "Sajol");
  const kim = await dot.add("member", "Mr. Kim");
  const riverside = await makeProject(sajol.api, "Riverside");
  const before = await json<Team>(await sajol.api.get(`projects/${riverside.id}/members`));
  // Positive control: a real 4S member's role can be changed.
  const rafi = await four.add("member", "Rafi");
  await json(await sajol.api.post(`projects/${riverside.id}/members`, { data: { userIds: [rafi.acct.id] } }));
  expect((await sajol.api.patch(`projects/${riverside.id}/members/${rafi.acct.id}/role`, { data: { role: "viewer" } })).status()).toBe(200);

  const r1 = await sajol.api.patch(`projects/${riverside.id}/members/${kim.acct.id}/role`, { data: { role: "viewer" } });
  expect(r1.status()).toBe(404);
  expect((await r1.json()).message).toBe("That person isn't in this workspace");
  const r2 = await sajol.api.post(`projects/${riverside.id}/members`, { data: { userIds: [kim.acct.id] } });
  expect(r2.status()).toBeLessThan(300);
  const after = await json<Team>(await sajol.api.get(`projects/${riverside.id}/members`));
  expect(after.map((m) => m.id)).not.toContain(kim.acct.id);
  expect(after.map((m) => m.id).sort()).toEqual([...before.map((m) => m.id), rafi.acct.id].sort());
});

test("TC-85-11 Project id from another workspace", async ({ baseline }) => {
  const four = await workspace(baseline.orgA.id, "Four S Foreign");
  const dot = await workspace(baseline.orgA.id, "Dotbox Foreign");
  const sajol = await four.add("admin", "Sajol");
  const x = await dot.add("member", "Dotbox X");
  const p = await makeProject(dot.ownerApi, "Dotbox P");
  await json(await dot.ownerApi.post(`projects/${p.id}/members`, { data: { userIds: [x.acct.id] } }));
  const before = await json<Team>(await dot.ownerApi.get(`projects/${p.id}/members`));
  expect(before.find((m) => m.id === x.acct.id)?.role).toBe("contributor"); // control: the project and its team are reachable from Dotbox

  const get = await sajol.api.get(`projects/${p.id}/members`);
  expect(get.status()).toBe(404);
  expect((await get.json()).message).toBe("Project not found");
  const patch = await sajol.api.patch(`projects/${p.id}/members/${x.acct.id}/role`, { data: { role: "viewer" } });
  expect(patch.status()).toBe(404);
  expect((await patch.json()).message).toBe("Project not found");
  const after = await json<Team>(await dot.ownerApi.get(`projects/${p.id}/members`));
  expect(after).toEqual(before);
});
