import { test, expect } from "../../src/fixtures.js";
import { addDays, isoDay, logTime, mondayOf, pinnedToday, approveWeek, signedInAt, type Entry } from "./c-helpers.js";
import { ctxFor, json, makeTask, path, project, workspace } from "./helpers.js";

const msg = async (r: { json(): Promise<any> }) => ((await r.json()) as { message: string }).message;
const entries = async (api: Awaited<ReturnType<typeof ctxFor>>, q = "") => json<Entry[]>(await api.get(`time/entries${q}`), "entries");

test("TC-87-01 Manual entry with project, stage, task and description", async ({ browser, baseline, caseDrift }) => {
  caseDrift("the case fixes the date 2026-09-21 and says the row lands under \"Today\"; the entry is dated the run's own today (pinned browser clock) so the \"Today\" group and the header Total are checkable on any run date. Every other value is as written.");
  const ws = await workspace(baseline.orgA.id, "Log Time Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  // A new project already carries a default stage set; use its "Build" (creating one only if the default set lacks it).
  const stages = await json<{ id: string; name: string }[]>(await ws.ownerApi.get(`projects/${p.id}/stages`), "stages");
  const stage = stages.find((x) => x.name === "Build") ?? (await json<{ id: string; name: string }>(await ws.ownerApi.post(`projects/${p.id}/stages`, { data: { name: "Build" } }), "stage"));
  expect(stages.filter((x) => x.name === "Build").length).toBeLessThanOrEqual(1);
  const t = await makeTask(ws.ownerApi, p.listId, "Homepage QA");
  const ref = (await json<{ reference: string | null }>(await ws.ownerApi.get(`tasks/${t.id}`), "task")).reference;
  const day = pinnedToday();

  const { page, ctx } = await signedInAt(browser, rafi.acct, { pin: true });
  await page.getByRole("link", { name: "Time Tracking" }).click();
  await expect(page.getByRole("heading", { name: "Time Tracking" })).toBeVisible();
  await expect(page.getByText(/^Total/)).toContainText("0m");
  await page.locator("form select").first().selectOption({ label: "Riverside" });
  await page.getByTitle("Stage (optional)").selectOption({ label: "Build" });
  await page.getByTitle("Task (optional)").selectOption({ label: `${ref ? ref + " " : ""}Homepage QA` });
  await page.getByPlaceholder("What did you work on?").fill("Fixed hero image");
  await page.locator('input[type="date"]').fill(day);
  await page.getByTitle("Hours").fill("2");
  await expect(page.getByLabel("Billable")).toBeChecked();
  const created = page.waitForResponse(path("time/entries", "POST"));
  await page.getByRole("button", { name: "Log time", exact: true }).click();
  const res = await created;
  expect(res.status()).toBe(201);
  const body = (await res.json()) as Entry;
  expect(body).toMatchObject({ source: "manual", startedAt: `${day}T09:00:00.000Z`, durationSeconds: 7200, billable: true });
  expect(body.stage).toMatchObject({ id: stage.id, name: "Build" });
  expect(body.task).toMatchObject({ id: t.id, title: "Homepage QA" });
  expect(body.task?.reference).toBe(ref);

  const today = page.locator("section").filter({ has: page.getByRole("heading", { name: "Today" }) });
  const row = today.locator("li").filter({ hasText: "Riverside" });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Fixed hero image");
  await expect(row.getByTitle("Stage")).toHaveText("Build");
  if (ref) await expect(row).toContainText(ref);
  await expect(row).toContainText("2h");
  await expect(page.getByText(/^Total/)).toContainText("2h"); // header Total grew by 2h
  await expect(page.getByPlaceholder("What did you work on?")).toHaveValue("");
  await expect(page.getByTitle("Task (optional)")).toHaveValue("");
  await ctx.close();
});

test("TC-87-05 Guest and client roles cannot log time", async ({ baseline, uid, caseDrift }) => {
  caseDrift("Orbit has no client membership role (a client is a guest), so the case's \"client-role user\" is a second guest account; both guests are refused with the same role guard.");
  const ws = await workspace(baseline.orgA.id, "Time Guests Co");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const client = await ws.add("guest", "Client");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: nadia.acct, role: "viewer" }, { acct: client.acct, role: "viewer" }]);
  const mine = await logTime(rafi.api, p.id, new Date(), 3600); // positive control: the member can; also gives the client something to PATCH
  const expected = "Requires role: owner or admin or member";

  const create = await nadia.api.post("time/entries", { data: { projectId: p.id, startedAt: new Date().toISOString(), durationSeconds: 3600 } });
  expect(create.status()).toBe(403);
  expect(await msg(create)).toBe(expected);
  const start = await nadia.api.post("time/start", { data: { projectId: p.id } });
  expect(start.status()).toBe(403);
  expect(await msg(start)).toBe(expected);
  const patch = await client.api.patch(`time/entries/${mine.id}`, { data: { description: "x" } });
  expect(patch.status()).toBe(403);
  expect(await msg(patch)).toBe(expected);

  // No rows written: the admin sees only Rafi's entry, and no timer is running for either guest.
  const all = await entries(ws.ownerApi);
  expect(all.map((e) => e.userId)).toEqual([rafi.acct.id]);
  expect(all[0]!.description).toBeNull(); // the client's PATCH changed nothing
  expect((await nadia.api.get("time/running")).status()).toBe(200);
  expect((await json<Entry[]>(await ws.ownerApi.get(`time/entries?userId=${nadia.acct.id}`), "nadia entries"))).toEqual([]);
});

test("TC-87-06 Member cannot read or edit another member's entries; admin can", async ({ baseline, finding }) => {
  finding("A plain member reads every colleague's time by simply omitting userId: GET /api/time/entries (no query) returns all of the workspace's entries, with each person's name, project, task and description. The case's step 1 (?userId=<Mina> -> 403) does hold, but TimeService.list/resolveUser (time.service.ts) only checks an explicit userId and applies no per-user filter when none is given, although its own comment says \"Members see their own\". The web Time Tracking page calls exactly that unfiltered route.");
  const ws = await workspace(baseline.orgA.id, "Time Rbac Co");
  const rafi = await ws.add("member", "Rafi");
  const mina = await ws.add("member", "Mina");
  const sajol = await ws.add("admin", "Sajol");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: mina.acct }, { acct: sajol.acct }]);
  const base = new Date();
  const e1 = await logTime(mina.api, p.id, base, 3600, { description: "Mina one" });
  const e2 = await logTime(mina.api, p.id, new Date(base.getTime() - 3600_000), 1800, { description: "Mina two" });
  await logTime(rafi.api, p.id, base, 900); // Rafi's own list (control)

  // Steps 1-3 as Rafi.
  const read = await rafi.api.get(`time/entries?userId=${mina.acct.id}`);
  expect(read.status()).toBe(403);
  expect(await msg(read)).toBe("Only admins can view other people's time");
  const edit = await rafi.api.patch(`time/entries/${e1.id}`, { data: { description: "x" } });
  expect(edit.status()).toBe(403);
  expect(await msg(edit)).toBe("You can only change your own time entries");
  const del = await rafi.api.delete(`time/entries/${e1.id}`);
  expect(del.status()).toBe(403);
  expect(await msg(del)).toBe("You can only change your own time entries");
  const still = await entries(mina.api, `?userId=${mina.acct.id}`);
  expect(still.find((e) => e.id === e1.id)?.description).toBe("Mina one");
  expect((await entries(rafi.api, `?userId=${rafi.acct.id}`)).map((e) => e.userId)).toEqual([rafi.acct.id]); // control: asking for himself works
  // The same member's unfiltered list must hold only his own entries.
  expect.soft((await entries(rafi.api)).map((e) => e.userId), "unfiltered list for a member").toEqual([rafi.acct.id]);

  // Step 4 as the admin.
  const adminRead = await entries(sajol.api, `?userId=${mina.acct.id}`);
  expect(adminRead.map((e) => e.id).sort()).toEqual([e1.id, e2.id].sort());
  const adminEdit = await sajol.api.patch(`time/entries/${e1.id}`, { data: { description: "edited by admin" } });
  expect(adminEdit.status()).toBe(200);
  expect((await entries(mina.api, `?userId=${mina.acct.id}`)).find((e) => e.id === e1.id)?.description).toBe("edited by admin");
  const adminDel = await sajol.api.delete(`time/entries/${e2.id}`);
  expect(adminDel.status()).toBe(200);
  expect((await entries(mina.api, `?userId=${mina.acct.id}`)).map((e) => e.id)).toEqual([e1.id]);
});

test("TC-87-07 Project id from another organization is rejected", async ({ baseline }) => {
  const a = await workspace(baseline.orgA.id, "Time Tenant A");
  const b = await workspace(baseline.orgA.id, "Time Tenant B");
  const rafi = await a.add("member", "Rafi");
  const pa = await project(a, "Riverside", [{ acct: rafi.acct }]);
  const acme = await project(b, "Acme Site");
  const bEntry = await logTime(b.ownerApi, acme.id, new Date(), 3600, { description: "Org B secret" });
  // Positive control: the same call against her own project works.
  expect((await rafi.api.post("time/entries", { data: { projectId: pa.id, startedAt: new Date().toISOString(), durationSeconds: 3600 } })).status()).toBe(201);

  const create = await rafi.api.post("time/entries", { data: { projectId: acme.id, startedAt: new Date().toISOString(), durationSeconds: 3600 } });
  expect(create.status()).toBe(400);
  expect(await msg(create)).toBe("Project not found in this organization");
  const list = await rafi.api.get(`time/entries?projectId=${acme.id}`);
  expect(list.status()).toBe(200);
  expect(await list.json()).toEqual([]);
  const patch = await rafi.api.patch(`time/entries/${bEntry.id}`, { data: { description: "x" } });
  expect(patch.status()).toBe(404);
  expect(await msg(patch)).toBe("Time entry not found");
  expect(JSON.stringify([await create.text(), await patch.text()])).not.toMatch(/Acme|Org B secret/);
  expect((await entries(b.ownerApi)).find((e) => e.id === bEntry.id)?.description).toBe("Org B secret"); // nothing changed
});

test("TC-87-09 Entry in an approved (locked) week is refused", async ({ browser, baseline, caseDrift }) => {
  caseDrift("the case fixes the week of Mon 14 Sep 2026 (the 9/14/2026 in the message); the locked week is the run date's own week and the message's date is that week's Monday, formatted by the server locale, so the check does not depend on when the suite runs.");
  const ws = await workspace(baseline.orgA.id, "Locked Week Co");
  const rafi = await ws.add("member", "Rafi");
  const sajol = await ws.add("admin", "Sajol");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: sajol.acct }]);
  const monday = mondayOf(new Date(`${pinnedToday()}T12:00:00Z`));
  const wed = addDays(monday, 2);
  const wedAt = new Date(`${isoDay(wed)}T09:00:00.000Z`);
  const existing = await logTime(rafi.api, p.id, wedAt, 3600);
  await approveWeek(rafi.api, sajol.api, monday);
  const locked = `The week of ${monday.toLocaleDateString("en-US")} is approved and locked - ask a project manager to unlock it before changing hours`;

  // Positive control: the previous week is still open.
  expect((await rafi.api.post("time/entries", { data: { projectId: p.id, startedAt: addDays(wedAt, -7).toISOString(), durationSeconds: 1800 } })).status()).toBe(201);
  const before = await entries(rafi.api);

  const { page, ctx } = await signedInAt(browser, rafi.acct, { pin: true });
  await page.goto("/time");
  await page.locator("form select").first().selectOption({ label: "Riverside" });
  await page.locator('input[type="date"]').fill(isoDay(wed));
  await page.getByTitle("Hours").fill("1");
  const create = page.waitForResponse(path("time/entries", "POST"));
  await page.getByRole("button", { name: "Log time", exact: true }).click();
  const res = await create;
  expect(res.status()).toBe(403);
  expect(await msg(res)).toBe(locked);
  const err = page.locator("form .text-red-600");
  await expect(err).toHaveText(locked); // the form shows the message in red

  const patch = await rafi.api.patch(`time/entries/${existing.id}`, { data: { description: "x" } });
  expect(patch.status()).toBe(403);
  expect(await msg(patch)).toBe(locked);
  const del = await rafi.api.delete(`time/entries/${existing.id}`);
  expect(del.status()).toBe(403);
  expect(await msg(del)).toBe(locked);
  expect(await entries(rafi.api)).toEqual(before); // no rows change
  await ctx.close();
});
