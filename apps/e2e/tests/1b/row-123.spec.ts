import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect as baseExpect } from "../../src/fixtures.js";

// These specs run beside the whole suite on 4 workers; the app can be slow to settle, so web-first assertions get 30 s (the first visit to a route can trigger a Vite dependency re-optimisation and page reload).
const expect = baseExpect.configure({ timeout: 30_000 });
test.describe.configure({ timeout: 90_000 });
import { signedInAt } from "./c-helpers.js";
import { json, makeTask, project, workspace } from "./helpers.js";

type Hit = { id: string; title: string; subtitle?: string; nav: { kind: string; id?: string } };
type Group = { type: string; label: string; items: Hit[] };
type Result = { q: string; groups: Group[]; total?: number };

async function search(api: APIRequestContext, q: string): Promise<Result> {
  const res = await api.get("search", { params: { q } });
  return json<Result>(res, `search ${q}`);
}
const types = (r: Result) => r.groups.map((g) => g.type);
/** Task hits are labelled with the task reference ("PM-2 Harbour pier", TC-24-01); the cases name bare titles, so the reference is dropped before comparing. */
const titles = (r: Result, type: string) => r.groups.find((g) => g.type === type)?.items.map((i) => (type === "task" ? i.title.replace(/^[A-Z]+-\d+ /, "") : i.title)) ?? [];
/** Poll the API until the predicate holds (the search reads live tables; this only absorbs write-then-read latency). */
const until = async (api: APIRequestContext, q: string, ok: (r: Result) => boolean) => {
  await expect.poll(async () => ok(await search(api, q)), { timeout: 15_000 }).toBe(true);
  return search(api, q);
};
const palette = async (page: Page) => {
  const box = page.getByTestId("global-search");
  await expect(page.locator("aside")).toBeVisible(); // the app shell (and its Ctrl+K listener) is up
  await expect(async () => {
    if (!(await box.isVisible())) await page.keyboard.press("Control+K");
    await expect(box).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 15_000 });
  const input = box.getByLabel("Search");
  await expect(input).toBeFocused();
  return { box, input };
};

test("TC-123-01 Search returns grouped results and navigates on Enter", async ({ browser, baseline, caseDrift }) => {
  caseDrift("the case's contact \"River Song\" cannot match the query \"riverside\" (search matches name / e-mail / phone / title as substrings); the contact is given the e-mail river.song@riverside.example so it matches by e-mail, everything else is as written.");
  const ws = await workspace(baseline.orgA.id, "Search Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const task = await makeTask(rafi.api, p.listId, "Riverside homepage");
  await json(await rafi.api.post(`tasks/${task.id}/comments`, { data: { body: "the riverside layout is approved" } }), "comment");
  await json(await rafi.api.post("documents", { data: { title: "Riverside scope", body: "scope of riverside", projectId: p.id } }), "doc");
  await json(await rafi.api.post("crm/contacts", { data: { firstName: "River", lastName: "Song", email: "river.song@riverside.example" } }), "contact");
  await json(await rafi.api.post("crm/companies", { data: { name: "Riverside Ltd" } }), "company");
  const detail = await json<{ stats: { channelId: string } }>(await rafi.api.get(`projects/${p.id}`), "project");
  await json(await rafi.api.post(`chat/channels/${detail.stats.channelId}/messages`, { data: { body: "riverside kickoff is on" } }), "message");
  const expected = await until(rafi.api, "riverside", (r) => ["task", "project", "document", "contact", "company", "message", "comment"].every((t) => types(r).includes(t)));
  expect(types(expected)).toEqual(["task", "project", "document", "contact", "company", "message", "comment"]);

  const { page, ctx } = await signedInAt(browser, rafi.acct);
  const { box, input } = await palette(page);
  const reqs: number[] = [];
  page.on("request", (r) => { const u = new URL(r.url()); if (u.pathname === "/api/search" && u.searchParams.get("q") === "riverside") reqs.push(Date.now()); });
  await input.pressSequentially("riverside");
  const typedAt = Date.now();
  await expect(box.getByText("Comments", { exact: false }).first()).toBeVisible();
  expect(reqs.length).toBe(1); // one debounced request
  expect(reqs[0]! - typedAt).toBeGreaterThanOrEqual(-60); // fired about 220 ms after the last key, not per keystroke
  for (const label of ["Tasks", "Projects", "Docs", "Contacts", "Companies", "Chat", "Comments"]) {
    const g = box.locator("p.uppercase", { hasText: new RegExp(`^${label}\\s*\\d+$`, "i") });
    await expect(g, label).toBeVisible();
    expect(Number((await g.innerText()).replace(/\D+/g, ""))).toBeGreaterThanOrEqual(1);
  }
  // Enter goes to the third flattened hit
  const flat = expected.groups.flatMap((g) => g.items);
  const third = flat[2]!;
  await input.press("ArrowDown");
  await input.press("ArrowDown");
  await input.press("Enter");
  await expect(box).toBeHidden();
  const want: Record<string, RegExp> = {
    task: new RegExp(`/(t/${third.nav.id}|l/[^?]+\\?task=${third.nav.id})`),
    project: new RegExp(`/projects/${third.nav.id}$`),
    document: new RegExp(`/docs/${third.nav.id}$`),
    company: new RegExp(`/crm/companies/${third.nav.id}$`),
    contacts: /\/crm\/contacts$/,
    channel: new RegExp(`/chat/${third.nav.id}$`),
  };
  await expect(page).toHaveURL(want[third.nav.kind]!);
  await ctx.close();
});

test("TC-123-04 Member sees no tasks, comments or projects from projects they are not on", async ({ browser, baseline, caseDrift }) => {
  caseDrift("task hits are labelled \"PM-n <title>\" (the task reference TC-24-01 requires); the case names bare titles, so the reference prefix is dropped before titles are compared.");
  const ws = await workspace(baseline.orgA.id, "Search Vis Co");
  const rafi = await ws.add("member", "Rafi");
  const sajol = await ws.add("admin", "Sajol");
  const mine = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  await makeTask(rafi.api, mine.listId, "Riverside pier plan"); // Rafi's own project has "pier" too (control)
  const h = await project(ws, "Harbour");
  const t = await makeTask(ws.ownerApi, h.listId, "Harbour pier");
  await json(await ws.ownerApi.post(`tasks/${t.id}/comments`, { data: { body: "pier is late" } }), "comment");

  // Sajol (admin) sees all three (positive control, first)
  const adminPier = await until(sajol.api, "pier", (r) => types(r).includes("task") && types(r).includes("comment"));
  expect(titles(adminPier, "task")).toContain("Harbour pier");
  expect(titles(adminPier, "comment").join("|")).toContain("pier is late");
  const adminHarbour = await search(sajol.api, "harbour");
  expect(titles(adminHarbour, "project")).toContain("Harbour");
  expect(titles(adminHarbour, "task")).toContain("Harbour pier");

  const r1 = await search(rafi.api, "pier");
  expect(titles(r1, "task")).toEqual(["Riverside pier plan"]); // own project's task is found, Harbour's is not
  expect(types(r1)).not.toContain("comment");
  expect(JSON.stringify(r1)).not.toContain("Harbour");
  const r2 = await search(rafi.api, "harbour");
  expect(types(r2)).not.toContain("task");
  expect(types(r2)).not.toContain("project");
  expect(types(r2)).not.toContain("comment");

  // and through the palette
  const { page, ctx } = await signedInAt(browser, rafi.acct);
  const { box, input } = await palette(page);
  await input.pressSequentially("harbour");
  await expect(box.getByText("Nothing matches “harbour”.")).toBeVisible();
  await ctx.close();
});

test("TC-123-05 Chat hits require channel membership", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Search Chat Co");
  const rafi = await ws.add("member", "Rafi");
  const fin = await json<{ id: string }>(await ws.ownerApi.post("chat/channels", { data: { name: "finance" } }), "finance");
  const gen = await json<{ id: string }>(await ws.ownerApi.post("chat/channels", { data: { name: "general", memberIds: [rafi.acct.id] } }), "general");
  await json(await ws.ownerApi.post(`chat/channels/${fin.id}/messages`, { data: { body: "Q3 margin is thin" } }), "finance msg");
  await json(await rafi.api.post(`chat/channels/${gen.id}/messages`, { data: { body: "Q3 kickoff tomorrow" } }), "general msg");
  // control: the owner (member of both) sees both
  await until(ws.ownerApi, "Q3", (r) => titles(r, "message").length >= 1);
  const both = await search(ws.ownerApi, "Q3");
  expect(titles(both, "message").join("|")).toContain("Q3 margin");
  expect(titles(both, "message").join("|")).toContain("Q3 kickoff");
  const r = await search(rafi.api, "Q3");
  const chat = r.groups.find((g) => g.type === "message")!;
  expect(chat.items.length).toBe(1);
  expect(chat.items[0]!.title).toContain("Q3 kickoff");
  expect(chat.items[0]!.subtitle).toContain("Rafi");
  expect(chat.items[0]!.subtitle).toContain("general");
  expect(JSON.stringify(r)).not.toContain("margin");
});

test("TC-123-06 Guest role receives no Contacts or Companies", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Search Guest Co");
  const nadia = await ws.add("guest", "Nadia");
  const rafi = await ws.add("member", "Rafi");
  await project(ws, "Riverside", [{ acct: nadia.acct, role: "viewer" }, { acct: rafi.acct }]);
  await json(await ws.ownerApi.post("crm/contacts", { data: { firstName: "River", lastName: "Song" } }), "contact");
  await json(await ws.ownerApi.post("crm/companies", { data: { name: "Riverside Ltd" } }), "company");
  // control: a member gets both groups
  const member = await until(rafi.api, "river", (r) => types(r).includes("contact") && types(r).includes("company"));
  expect(types(member)).toContain("project");
  const r = await search(nadia.api, "river");
  expect(types(r)).not.toContain("contact");
  expect(types(r)).not.toContain("company");
  expect(types(r)).toContain("project"); // other permitted groups still return
  const { page, ctx } = await signedInAt(browser, nadia.acct);
  const { box, input } = await palette(page);
  await input.pressSequentially("river");
  await expect(box.locator("p.uppercase", { hasText: /^Projects/i })).toBeVisible();
  await expect(box.locator("p.uppercase", { hasText: /^Contacts/i })).toHaveCount(0);
  await expect(box.locator("p.uppercase", { hasText: /^Companies/i })).toHaveCount(0);
  await ctx.close();
});

test("TC-123-07 Search never returns another organisation's records", async ({ browser, baseline }) => {
  const a = await workspace(baseline.orgA.id, "Search Tenant A");
  const b = await workspace(baseline.orgA.id, "Search Tenant B");
  const pb = await project(b, "Zebra Project");
  await makeTask(b.ownerApi, pb.listId, "ZebraUniqueToken");
  await json(await b.ownerApi.post("documents", { data: { title: "ZebraUniqueToken", body: "x", projectId: pb.id } }), "doc");
  // control: Org B's owner finds both
  const own = await until(b.ownerApi, "ZebraUniqueToken", (r) => types(r).includes("task") && types(r).includes("document"));
  expect(types(own)).toEqual(expect.arrayContaining(["task", "document"]));
  const r = await search(a.ownerApi, "ZebraUniqueToken");
  expect(r.groups).toEqual([]);
  const { page, ctx } = await signedInAt(browser, a.owner);
  const { box, input } = await palette(page);
  await input.pressSequentially("ZebraUniqueToken");
  await expect(box.getByText("Nothing matches “ZebraUniqueToken”.")).toBeVisible();
  await ctx.close();
});

test("TC-123-09 Wildcard and injection characters are treated literally", async ({ baseline, finding, caseDrift }) => {
  finding("The Docs group treats % and _ as wildcards: searching \"0%\" returns a document without a literal \"0%\" and \"a_b\" returns the document \"aXb notes\" (SearchService.searchDocs -> DocumentsService.list builds `%${q}%` from the raw query without escaping % and _). Tasks, Contacts, Companies, Chat and Comments escape correctly; no 500s, tables intact.");
  caseDrift("search needs at least 2 characters (GlobalSearch UI and SearchService both return nothing for 1), so the single-character queries of the case are adapted keeping the intent: \"%\" -> \"0%\" (must match only the literal \"100% done\") and \"\\\" -> \"0\\\" (a backslash after a character); the lone \"%\" and \"\\\" are asserted to answer 200 with no groups. Also: task hits are labelled \"PM-n <title>\" (the task reference TC-24-01 requires); the case names bare titles, so the reference prefix is dropped before titles are compared.");
  const ws = await workspace(baseline.orgA.id, "Search Inj Co");
  const p = await project(ws, "Riverside");
  for (let i = 0; i < 12; i++) await makeTask(ws.ownerApi, p.listId, `Unrelated ${i}`);
  await makeTask(ws.ownerApi, p.listId, "100% done");
  await makeTask(ws.ownerApi, p.listId, "a_b test");
  await makeTask(ws.ownerApi, p.listId, "aXb test");
  await json(await ws.ownerApi.post("documents", { data: { title: "aXb notes", body: "plain", projectId: p.id } }), "doc aXb");
  const before = (await json<unknown[]>(await ws.ownerApi.get(`tasks?listId=${p.listId}`), "tasks")).length;
  const docs = await json<{ title: string }[]>(await ws.ownerApi.get("documents"), "all docs");
  expect(docs.length).toBeGreaterThan(0); // the project's doc kit: unrelated docs exist that a non-literal match would return

  const allHits = (r: Result) => r.groups.flatMap((g) => g.items.map((i) => ({ type: g.type, text: `${i.title} ${i.subtitle ?? ""}` })));
  // 1: "%"
  expect((await search(ws.ownerApi, "%")).groups).toEqual([]);
  expect((await search(ws.ownerApi, "\\")).groups).toEqual([]);
  const pct = await search(ws.ownerApi, "0%");
  expect(titles(pct, "task")).toEqual(["100% done"]);
  // a doc hit may be a real literal match inside its body (the subtitle is a short excerpt), so verify against the body
  const docBodies = new Map<string, string>();
  for (const g of pct.groups.filter((x) => x.type === "document")) for (const h of g.items) docBodies.set(h.title, JSON.stringify(await json<any>(await ws.ownerApi.get(`documents/${h.id}`), "doc")));
  const nonLiteral1 = allHits(pct).filter((h) => !(h.type === "document" && [...docBodies].some(([t, b]) => h.text.startsWith(t) && b.includes("0%")))).filter((h) => !h.text.includes("0%"));
  // 2: "a_b"
  const us = await search(ws.ownerApi, "a_b");
  expect(titles(us, "task")).toContain("a_b test");
  expect(titles(us, "task")).not.toContain("aXb test");
  const nonLiteral2 = allHits(us).filter((h) => !h.text.toLowerCase().includes("a_b"));
  // 3-4: injection strings answer 200 (search() asserts ok) with no non-literal matches
  const inj = await search(ws.ownerApi, "'; drop table tasks; --");
  expect(allHits(inj)).toEqual([]);
  const or = await search(ws.ownerApi, "' OR 1=1");
  expect(allHits(or)).toEqual([]);
  const bs = await search(ws.ownerApi, "0\\");
  const nonLiteral3 = allHits(bs).filter((h) => !h.text.includes("0\\"));
  // tables intact
  expect((await json<unknown[]>(await ws.ownerApi.get(`tasks?listId=${p.listId}`), "tasks after")).length).toBe(before);

  const leaks = [
    ...nonLiteral1.map((h) => `"0%" -> ${h.type}: ${h.text.slice(0, 40)}`),
    ...nonLiteral2.map((h) => `"a_b" -> ${h.type}: ${h.text.slice(0, 40)}`),
    ...nonLiteral3.map((h) => `"0\\" -> ${h.type}: ${h.text.slice(0, 40)}`),
  ];
  expect.soft(leaks, "non-literal matches").toEqual([]);
});
