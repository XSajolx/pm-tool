import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_MEMBER, MESSAGE_403_ROLE, apiCall, awaitLiveRow, json, makeTask, messagesOf, mkChannel, openChannel, project, refusal, signedIn, withSql, workspace, type Msg } from "./helpers.js";
import { statusesOf } from "../1b/helpers.js";
import { apiLog } from "../1a/auth-helpers.js";
import type { APIRequestContext } from "@playwright/test";

type SysMsg = Msg & { kind: "user" | "system"; meta: { type: string; link?: string; entityId?: string } | null; createdAt: string };
const systemLines = async (api: APIRequestContext, channelId: string) => (await json<SysMsg[]>(await api.get(`chat/channels/${channelId}/messages`), "channel messages")).filter((m) => m.kind === "system");

/** A throwaway workspace with owner 'Sajol', member 'Rafi', project 'Riverside' (Rafi on the team) and its project channel. */
async function riverside(orgAId: string, name: string) {
  const ws = await workspace(orgAId, name, "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const channelId = (await json<{ stats: { channelId: string } }>(await ws.ownerApi.get(`projects/${p.id}`), "project")).stats.channelId;
  const done = (await statusesOf(ws.ownerApi, p.spaceId)).find((s) => s.category === "done")!;
  return { ws, rafi, p, channelId, done };
}
const complete = (api: APIRequestContext, taskId: string, doneId: string) => api.patch(`tasks/${taskId}`, { data: { statusId: doneId } });

test("TC-50-01 Task completion posts a linked system line live", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sajol', member 'Rafi' on project 'Riverside' (channel `riverside`, feed on by default). Task 'Fix login' gets the reference 'RIV-12' from a DB write (the product never assigns references; precondition arrangement). Rafi completes it through PATCH /tasks/:id; the DB row is read through the channel messages API (kind and meta are in its payload).");
  test.slow();
  const tag = uid();
  const { ws, rafi, p, channelId, done } = await riverside(baseline.orgA.id, "Activity Live Co");
  const t = await makeTask(ws.ownerApi, p.listId, "Fix login");
  await withSql((sql) => sql`update tasks set reference = 'RIV-12' where id = ${t.id}`); // ARRANGEMENT: the precondition names task RIV-12
  const probe = await mkChannel(ws.ownerApi, `probe-${tag}`, { memberIds: [rafi.acct.id] });

  const { page, ctx } = await signedIn(browser, ws.owner);
  await openChannel(page, "riverside", "# riverside");
  await awaitLiveRow(page, rafi.api, ws.ownerApi, { id: probe.id, name: `probe-${tag}` });
  expect(await systemLines(ws.ownerApi, channelId)).toEqual([]);

  // 1, 2: Rafi completes the task; the line appears for Sajol without a reload
  const res = await complete(rafi.api, t.id, done.id);
  expect(res.status()).toBe(200);
  const started = Date.now();
  const link = page.getByRole("link", { name: "Rafi completed RIV-12 Fix login" });
  await expect(link).toBeVisible({ timeout: 3_000 });
  test.info().annotations.push({ type: "note", description: `the line appeared ${Date.now() - started} ms after the PATCH returned (case: within ~1 s)` });
  const line = link.locator("xpath=../..");
  await expect(line).toContainText(/^✅\s*Rafi completed RIV-12 Fix login\s*\d{1,2}:\d{2}/);
  await expect(line.locator("img")).toHaveCount(0); // no avatar
  // the stored row
  const rows = await systemLines(ws.ownerApi, channelId);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ kind: "system", body: "completed RIV-12 Fix login", meta: { type: "task_completed", link: `/t/${t.id}`, entityId: t.id }, author: { name: "Rafi" } });
  // 3: clicking the line opens the task
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/t/${t.id}$`));
  await ctx.close();
});

test("TC-50-02 Stage, milestone and doc events render with the right icon and text", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sajol', member 'Rafi', project 'Riverside'). (1) Lowering a stage's progress needs a note (the API answers 400 'Add a short note when progress goes down'), which the case does not give: the test sends the note 'slipped', so the first line carries ' — slipped' after the expected text. (2) A doc can only be approved after a review request: the test requests one from Sajol before approving (the case just says 'approve it'). The preparation lines for stage 'Build' (started, 80%) precede the six lines asserted; only the lines after them are compared.");
  test.slow();
  const { ws, p, channelId } = await riverside(baseline.orgA.id, "Activity Events Co");
  await json(await ws.ownerApi.post(`projects/${p.id}/stages`, { data: { name: "Build" } }), "create stage");
  const build = (await json<{ id: string; name: string }[]>(await ws.ownerApi.get(`projects/${p.id}/stages`), "stages")).find((x) => x.name === "Build")!;
  const beta = await json<{ id: string }>(await ws.ownerApi.post(`projects/${p.id}/milestones`, { data: { name: "Beta" } }), "create milestone");
  await json(await ws.ownerApi.patch(`stages/${build.id}`, { data: { status: "active" } }), "start Build");
  await json(await ws.ownerApi.patch(`stages/${build.id}/progress`, { data: { pct: 80 } }), "Build 80%");
  const prepared = (await systemLines(ws.ownerApi, channelId)).length;

  // 1: progress down to 60% (a note is required), complete with a note, reopen with a note
  const noNote = await ws.ownerApi.patch(`stages/${build.id}/progress`, { data: { pct: 60 } });
  expect(noNote.status()).toBe(400);
  expect(await refusal(noNote)).toBe("Add a short note when progress goes down");
  expect((await systemLines(ws.ownerApi, channelId)).length).toBe(prepared); // nothing posted for the refused change
  await json(await ws.ownerApi.patch(`stages/${build.id}/progress`, { data: { pct: 60, note: "slipped" } }), "Build 60%");
  await json(await ws.ownerApi.patch(`stages/${build.id}`, { data: { status: "completed", note: "QA passed" } }), "complete Build");
  await json(await ws.ownerApi.patch(`stages/${build.id}`, { data: { status: "active", note: "regression" } }), "reopen Build");
  // 2: milestone reached
  await json(await ws.ownerApi.patch(`milestones/${beta.id}`, { data: { reachedAt: new Date().toISOString() } }), "reach Beta");
  // 3: a doc under the project, then approved (review requested from Sajol first)
  const doc = await json<{ id: string }>(await ws.ownerApi.post("documents", { data: { title: "Brief v2", projectId: p.id } }), "create doc");
  await json(await ws.ownerApi.post(`documents/${doc.id}/review`, { data: { approverId: ws.owner.id } }), "request review");
  await json(await ws.ownerApi.post(`documents/${doc.id}/review/decision`, { data: { approve: true } }), "approve doc");

  const lines = (await systemLines(ws.ownerApi, channelId)).slice(prepared);
  const want = [
    { body: "set “Build” to 60% (was 80%) — slipped", type: "stage_changed", link: `/projects/${p.id}`, icon: "🚩" },
    { body: "completed the “Build” stage — QA passed", type: "stage_changed", link: `/projects/${p.id}`, icon: "🚩" },
    { body: "reopened the “Build” stage — regression", type: "stage_changed", link: `/projects/${p.id}`, icon: "🚩" },
    { body: "reached the “Beta” milestone 🎯", type: "milestone_reached", link: `/projects/${p.id}`, icon: "🎯" },
    { body: "shared the doc “Brief v2”", type: "doc_shared", link: `/docs/${doc.id}`, icon: "📄" },
    { body: "approved the doc “Brief v2”", type: "doc_shared", link: `/docs/${doc.id}`, icon: "📄" },
  ];
  expect(lines.map((l) => [l.body, l.meta?.type, l.meta?.link])).toEqual(want.map((w) => [w.body, w.type, w.link]));

  // the rendered lines: icon, author first name, text, link target
  const { page, ctx } = await signedIn(browser, ws.owner);
  await openChannel(page, "riverside", "# riverside");
  for (const w of want) {
    const link = page.getByRole("link", { name: `Sajol ${w.body}`, exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", w.link);
    await expect(link.locator("xpath=../..")).toContainText(w.icon);
  }
  await ctx.close();
});

test("TC-50-03 Toggle the feed off and on", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sajol', member 'Rafi' on project 'Riverside'); the PATCH answers {channelId, activityFeed} (the case's {activityFeed:false} plus the channel id). The tasks are completed by Sajol through PATCH /tasks/:id. Activity lines carry the task reference ('completed PM-n Second task', required by TC-24-01/TC-24-03); the case names no line text, so titles are matched with or without it.");
  test.slow();
  const tag = uid();
  const { ws, rafi, p, channelId, done } = await riverside(baseline.orgA.id, "Activity Toggle Co");
  const t1 = await makeTask(ws.ownerApi, p.listId, "First task");
  const t2 = await makeTask(ws.ownerApi, p.listId, "Second task");
  const probe = await mkChannel(ws.ownerApi, `probe-${tag}`, { memberIds: [rafi.acct.id] });

  const r = await signedIn(browser, rafi.acct);
  const s = await signedIn(browser, ws.owner);
  await openChannel(r.page, "riverside", "# riverside");
  await openChannel(s.page, "riverside", "# riverside");
  await awaitLiveRow(s.page, rafi.api, ws.ownerApi, { id: probe.id, name: `probe-${tag}` });
  const toggle = (page: typeof r.page) => page.getByRole("checkbox", { name: /Project activity feed/ });

  // 1: Rafi unticks the feed
  await r.page.getByRole("button", { name: /^👥/ }).click();
  await expect(toggle(r.page)).toBeChecked();
  const [off] = await Promise.all([r.page.waitForResponse(apiCall(`chat/channels/${channelId}/activity-feed`, "PATCH")), toggle(r.page).click()]);
  expect(off.status()).toBe(200);
  expect(await off.json()).toMatchObject({ activityFeed: false });
  await expect(toggle(r.page)).not.toBeChecked();
  // 2: Sajol (no reload) reads the label, then completes a task: no line
  await s.page.getByRole("button", { name: /^👥/ }).click();
  await expect(s.page.getByText("⚡ Project activity feed off")).toBeVisible();
  expect((await complete(ws.ownerApi, t1.id, done.id)).status()).toBe(200);
  await expect.poll(async () => (await json<{ id: string; completedAt: string | null }>(await ws.ownerApi.get(`tasks/${t1.id}`), "task")).completedAt).not.toBeNull();
  expect(await systemLines(ws.ownerApi, channelId)).toEqual([]);
  await expect(s.page.getByText(/completed (?:[A-Z]+-\d+ )?First task/)).toHaveCount(0);

  // 3: Rafi ticks it on again; the next completion posts a line, the first is not back-filled
  const [on] = await Promise.all([r.page.waitForResponse(apiCall(`chat/channels/${channelId}/activity-feed`, "PATCH")), toggle(r.page).click()]);
  expect(await on.json()).toMatchObject({ activityFeed: true });
  await expect(toggle(r.page)).toBeChecked();
  await expect(s.page.getByText("⚡ Project activity feed on")).toBeVisible();
  expect((await complete(ws.ownerApi, t2.id, done.id)).status()).toBe(200);
  await expect(s.page.getByRole("link", { name: /^Sajol completed (?:[A-Z]+-\d+ )?Second task$/ })).toBeVisible();
  const lines = await systemLines(ws.ownerApi, channelId);
  expect(lines.map((l) => l.body)).toEqual([expect.stringMatching(/^completed (?:[A-Z]+-\d+ )?Second task$/)]);
  await expect(s.page.getByText(/completed (?:[A-Z]+-\d+ )?First task/)).toHaveCount(0);
  await r.ctx.close();
  await s.ctx.close();
});

test("TC-50-04 Guest cannot toggle; non-project channel rejects", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sajol', member 'Rafi', guest 'Nadia' (viewer on project 'Riverside'), non-project channel `design-<uid>` with Rafi. The control is Rafi turning the feed off and on again on the project channel.");
  const tag = uid();
  const { ws, rafi, p, channelId } = await riverside(baseline.orgA.id, "Activity RBAC Co");
  const nadia = await ws.add("guest", "Nadia");
  await json(await ws.ownerApi.post(`projects/${p.id}/members`, { data: { userIds: [nadia.acct.id] } }), "add Nadia");
  await json(await ws.ownerApi.patch(`projects/${p.id}/members/${nadia.acct.id}/role`, { data: { role: "viewer" } }), "Nadia viewer");
  const design = await mkChannel(ws.ownerApi, `design-${tag}`, { memberIds: [rafi.acct.id] });
  const feedOf = async (id: string) => (await json<{ id: string; activityFeed: boolean }[]>(await ws.ownerApi.get("chat/channels"), "channels")).find((c) => c.id === id)!.activityFeed;
  expect(await feedOf(channelId)).toBe(true);

  const s1 = await nadia.api.patch(`chat/channels/${channelId}/activity-feed`, { data: { enabled: false } });
  expect(s1.status()).toBe(403);
  expect(await refusal(s1)).toBe(MESSAGE_403_ROLE);
  expect(await feedOf(channelId)).toBe(true);
  const s2 = await rafi.api.patch(`chat/channels/${design.id}/activity-feed`, { data: { enabled: false } });
  expect(s2.status()).toBe(400);
  expect(await refusal(s2)).toBe("Only project channels have an activity feed");
  expect(await feedOf(design.id)).toBe(true);
  // control: a member can flip the project channel's feed
  expect((await rafi.api.patch(`chat/channels/${channelId}/activity-feed`, { data: { enabled: false } })).status()).toBe(200);
  expect(await feedOf(channelId)).toBe(false);

  // 3: the toggle is not rendered in the non-project channel (and is in the project channel: control)
  const { page, ctx } = await signedIn(browser, rafi.acct);
  await openChannel(page, `# design-${tag}`);
  await page.getByRole("button", { name: /^👥/ }).click();
  await expect(page.getByText(/^Rafi$/).first()).toBeVisible(); // the members panel is open
  await expect(page.getByRole("checkbox", { name: /Project activity feed/ })).toHaveCount(0);
  await openChannel(page, "riverside", "# riverside");
  await page.getByRole("button", { name: /^👥/ }).click();
  await expect(page.getByRole("checkbox", { name: /Project activity feed/ })).toBeVisible();
  await ctx.close();
});

test("TC-50-05 Non-member and cross-org toggle attempts", async ({ baseline, caseDrift }) => {
  caseDrift("Org A project 'Harbor' → a throwaway workspace project 'Harbor' without Rafi; the Org B project channel harbor-b → a project channel of a second throwaway workspace. Rafi is a member of the first workspace.");
  const a = await riverside(baseline.orgA.id, "Activity Scope A Co");
  const harbor = await project(a.ws, "Harbor");
  const harborCh = (await json<{ stats: { channelId: string } }>(await a.ws.ownerApi.get(`projects/${harbor.id}`), "harbor")).stats.channelId;
  const b = await riverside(baseline.orgA.id, "Activity Scope B Co");
  const feedOf = async (api: APIRequestContext, id: string) => (await json<{ id: string; activityFeed: boolean }[]>(await api.get("chat/channels"), "channels")).find((c) => c.id === id)!.activityFeed;

  const s1 = await a.rafi.api.patch(`chat/channels/${harborCh}/activity-feed`, { data: { enabled: false } });
  expect(s1.status()).toBe(403);
  expect(await refusal(s1)).toBe(MESSAGE_403_MEMBER);
  const s2 = await a.rafi.api.patch(`chat/channels/${b.channelId}/activity-feed`, { data: { enabled: false } });
  expect(s2.status()).toBe(403);
  expect(await refusal(s2)).toBe(MESSAGE_403_MEMBER);
  // neither channel changed (read as their owners); control: Rafi can toggle the project he is on
  expect(await feedOf(a.ws.ownerApi, harborCh)).toBe(true);
  expect(await feedOf(b.ws.ownerApi, b.channelId)).toBe(true);
  expect((await a.rafi.api.patch(`chat/channels/${a.channelId}/activity-feed`, { data: { enabled: false } })).status()).toBe(200);
  expect(await feedOf(a.ws.ownerApi, a.channelId)).toBe(false);
});

test("TC-50-08 Chat failure never blocks the action", async ({ baseline, uid, caseDrift }) => {
  caseDrift("the failure is induced on a throwaway project's channel by a DB trigger that rejects inserts into `messages` for that one channel id (arrangement; dropped afterwards). The case's other suggestion, revoking INSERT for the DB role, would break every parallel test, and deleting the channel row only reaches the silent `no channel` return (see the T13 note).");
  const tag = uid();
  const { ws, rafi, p, channelId, done } = await riverside(baseline.orgA.id, "Activity Failure Co");
  const t = await makeTask(ws.ownerApi, p.listId, "Fix header");
  const marker = `e2e-induced-${tag}`;
  const fn = `e2e_block_msg_${tag}`;
  await withSql(async (sql) => {
    await sql.unsafe(`create function ${fn}() returns trigger language plpgsql as $$ begin if new.channel_id = '${channelId}' then raise exception '${marker}'; end if; return new; end $$`); // ARRANGEMENT: the induced chat failure
    await sql.unsafe(`create trigger ${fn} before insert on messages for each row execute function ${fn}()`);
  });
  try {
    const before = apiLog().length;
    const res = await complete(rafi.api, t.id, done.id);
    expect(res.status()).toBe(200);
    const body = (await res.json()) as { id: string; completedAt: string | null };
    expect(body.completedAt).not.toBeNull();
    const stored = await json<{ completedAt: string | null; status: { category: string } }>(await rafi.api.get(`tasks/${t.id}`), "task");
    expect(stored.completedAt).not.toBeNull();
    expect(stored.status.category).toBe("done");
    // 2: the API log has the warning written after the request
    await expect.poll(() => apiLog().slice(before)).toMatch(new RegExp(`activity line not posted: .*${marker}`));
    // nothing was posted
    expect(await systemLines(ws.ownerApi, channelId)).toEqual([]);
  } finally {
    await withSql(async (sql) => {
      await sql.unsafe(`drop trigger if exists ${fn} on messages`);
      await sql.unsafe(`drop function if exists ${fn}()`);
    });
  }
  // control: with the trigger gone the same kind of completion does post its line
  const t2 = await makeTask(ws.ownerApi, p.listId, "Fix footer");
  expect((await complete(rafi.api, t2.id, done.id)).status()).toBe(200);
  expect((await systemLines(ws.ownerApi, channelId)).map((l) => l.body)).toEqual([expect.stringMatching(/^completed (?:[A-Z]+-\d+ )?Fix footer$/)]); // the line carries the task reference (TC-24-01/TC-24-03)

  // T13 (probe beyond the case): the case's own suggestion of deleting the channel row, on a second throwaway project
  const other = await project(ws, "Harbor");
  const otherCh = (await json<{ stats: { channelId: string } }>(await ws.ownerApi.get(`projects/${other.id}`), "harbor")).stats.channelId;
  await withSql((sql) => sql`delete from channels where id = ${otherCh}`); // ARRANGEMENT (T13 probe)
  const t3 = await makeTask(ws.ownerApi, other.listId, "Probe task");
  const before3 = apiLog().length;
  expect((await complete(ws.ownerApi, t3.id, done.id)).status()).toBe(200);
  const warned = /activity line not posted/.test(apiLog().slice(before3));
  test.info().annotations.push({ type: "note", description: `T13: with the channel row deleted (the case's own simulation) the completion answers 200 and the log ${warned ? "contains" : "does NOT contain"} 'activity line not posted'; postProjectEvent returns silently when no channel exists (chat-events.service.ts:61), so that simulation cannot show the warn line.` });
});
