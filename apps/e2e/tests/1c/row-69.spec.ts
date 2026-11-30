import { test, expect } from "../../src/fixtures.js";
import { bearer, fresh, tokenFor, withSql } from "../1a/auth-helpers.js";
import { docOf, expectNotFound, json, makeDoc, openDoc, para, path, signedInFresh } from "./helpers.js";

type Listed = { id: string; title: string; lastOpenedAt?: string };

test("TC-69-01 Star and unstar a doc from the header", async ({ browser, baseline, caseDrift }) => {
  caseDrift("persona: the case names Rafi, but Rafi's stars and visits are shared with every other spec, so \"no stars yet\" and \"the section disappears\" could not hold; a throwaway Org A member named Rafi stands in. The \"sidebar\" with the Starred section is the page tree on the Docs index (a doc page has none), so it is read there");
  const { api, page, context } = await signedInFresh(browser, baseline.orgA.id, "member", "Rafi");
  try {
    const title = `Team handbook ${Date.now().toString(36)}`;
    const doc = await makeDoc(api, title, docOf(para("how we work")), { body: "how we work" });
    expect(await json<Listed[]>(await api.get("documents/starred"), "starred")).toEqual([]); // no stars yet

    // 1-2: ☆ -> ★
    await openDoc(page, doc.id, title);
    const star = page.getByRole("button", { name: /^[☆★]$/ });
    await expect(star).toHaveText("☆");
    await expect(star).toHaveAttribute("title", "Star this doc");
    const on = page.waitForResponse(path(`documents/${doc.id}/star`, "POST"));
    await star.click();
    const res = await on;
    expect([200, 201]).toContain(res.status());
    expect(await res.json()).toEqual({ documentId: doc.id, starred: true });
    await expect(star).toHaveText("★");
    await expect(star).toHaveAttribute("title", "Unstar");
    await expect(star).toHaveCSS("color", "rgb(245, 158, 11)"); // amber
    // the sidebar (Docs index): "★ Starred" > "📄 Team handbook"
    await page.getByRole("link", { name: "Docs", exact: true }).first().click();
    const tree = page.getByRole("complementary");
    const starred = tree.getByText("★ Starred", { exact: true }).locator("..");
    await expect(starred).toBeVisible();
    await expect(starred.getByRole("link")).toHaveCount(1);
    await expect(starred.getByRole("link", { name: `📄 ${title}` })).toBeVisible();

    // 3: reload persists
    await page.goto(`/docs/${doc.id}`);
    await expect(page.getByRole("button", { name: /^[☆★]$/ })).toHaveText("★");
    await page.reload();
    await expect(page.getByRole("button", { name: /^[☆★]$/ })).toHaveText("★");
    await expect(page.getByRole("button", { name: /^[☆★]$/ })).toHaveAttribute("title", "Unstar");
    expect((await json<Listed[]>(await api.get("documents/starred"), "starred")).map((d) => d.id)).toEqual([doc.id]);

    // 4: ★ -> ☆, the section disappears
    const off = page.waitForResponse(path(`documents/${doc.id}/star`, "POST"));
    await page.getByRole("button", { name: "★" }).click();
    const res2 = await off;
    expect(await res2.json()).toEqual({ documentId: doc.id, starred: false });
    await expect(page.getByRole("button", { name: /^[☆★]$/ })).toHaveText("☆");
    await page.getByRole("link", { name: "Docs", exact: true }).first().click();
    await expect(page.getByRole("complementary").getByText("Recent", { exact: true })).toBeVisible(); // the sidebar is there (the doc is in Recent)
    await expect(page.getByRole("complementary").getByText("★ Starred", { exact: true })).toHaveCount(0);
    expect(await json<Listed[]>(await api.get("documents/starred"), "starred")).toEqual([]);
  } finally {
    await context.close();
  }
});

test("TC-69-02 Recent shows the six most recent of eight returned, newest first", async ({ browser, api, baseline, caseDrift }) => {
  caseDrift("persona: the case names Sajol, but Sajol's visits are shared with every other spec (\"no visits\" could not hold); a throwaway Org A admin stands in. The \"~2 s apart\" gaps are not slept: each visit is awaited until the server lists it first, so every lastOpenedAt is distinct and ordered");
  test.slow();
  const sajol = await api("sajol");
  const { api: me, page, context } = await signedInFresh(browser, baseline.orgA.id, "admin", "Sajol");
  try {
    const tag = Date.now().toString(36);
    const docs = [];
    for (let i = 1; i <= 9; i++) docs.push(await makeDoc(sajol, `Recent doc ${i} ${tag}`, docOf(para(`body ${i}`)), { body: `body ${i}` }));
    expect(await json<Listed[]>(await me.get("documents/recent"), "recent")).toEqual([]); // no visits yet

    // 1: open D1..D9 in order
    for (const d of docs) {
      await openDoc(page, d.id, d.title);
      await expect.poll(async () => (await json<Listed[]>(await me.get("documents/recent"), "recent"))[0]?.id, { message: `visit of ${d.title} recorded` }).toBe(d.id);
    }

    // 3: the API returns eight items D9..D2, each with lastOpenedAt, D1 absent
    const recent = await json<Listed[]>(await me.get("documents/recent"), "recent");
    expect(recent.map((d) => d.title)).toEqual([9, 8, 7, 6, 5, 4, 3, 2].map((i) => `Recent doc ${i} ${tag}`));
    for (const r of recent) expect(Number.isNaN(Date.parse(r.lastOpenedAt!)), `lastOpenedAt of ${r.title}`).toBe(false);
    const times = recent.map((r) => Date.parse(r.lastOpenedAt!));
    expect(times).toEqual([...times].sort((a, b) => b - a)); // newest first
    expect(recent.map((r) => r.id)).not.toContain(docs[0]!.id);

    // 2: reload Docs: the Recent section lists the six newest
    await page.goto("/docs");
    const section = page.getByRole("complementary").getByText("Recent", { exact: true }).locator("..");
    const links = section.getByRole("link");
    await expect(links).toHaveCount(6);
    for (const [i, n] of [9, 8, 7, 6, 5, 4].entries()) await expect(links.nth(i)).toContainText(`Recent doc ${n} ${tag}`);
    await expect(section.getByText(`Recent doc 1 ${tag}`)).toHaveCount(0);
    await expect(section.getByText(`Recent doc 3 ${tag}`)).toHaveCount(0); // D3 and D2 are returned by the API but the sidebar shows six
  } finally {
    await context.close();
  }
});

test("TC-69-07 Cross-organisation star and org-scoped lists", async ({ api, baseline, finding }) => {
  finding("The case steps hold (step 1 answers 404 when the doc was never starred; lists are org-scoped), but the star toggle is not org-scoped once a star row exists: with B1 already starred in Org B, POST /documents/B1/star sent with x-org-id = Org A answers 201 {starred:false} and deletes the Org B star row (DocumentsService.toggleStar, documents.service.ts l.287: the existing-star lookup and delete use only documentId + userId; the org check this.get(orgId, ...) runs only on the insert branch). Low severity (the same user's own star) but it breaks \"stars are scoped by organization_id\"");
  const sajol = await api("sajol");
  const omar = await api("omar");
  const tag = Date.now().toString(36);
  const a1 = await makeDoc(sajol, `Org A star doc ${tag}`, docOf(para("a")), { body: "a" });
  const b1 = await makeDoc(omar, `Org B star doc ${tag}`, docOf(para("b")), { body: "b" });
  // a user who belongs to both orgs ("Sajol ... also a member of Org B"): arrangement through SQL, the memberships API cannot add a member to another org
  const acct = await fresh(baseline.orgA.id, "admin");
  await withSql((sql) => sql`insert into memberships (organization_id, user_id, role) values (${baseline.orgB.id}, ${acct.id}, 'member')`);
  const token = await tokenFor(acct);
  const inA = await bearer(token, baseline.orgA.id);
  const inB = await bearer(token, baseline.orgB.id);
  const ids = async (c: typeof inA, what: "recent" | "starred") => (await json<Listed[]>(await c.get(`documents/${what}`), what)).map((d) => d.id);

  // 1: star an Org B doc while acting in Org A
  await expectNotFound(await inA.post(`documents/${b1.id}/star`));
  expect(await ids(inB, "starred")).toEqual([]); // no star row appeared for B1 (read as the same user in Org B)

  // 2: open and star docs in each org, then read the lists in Org A
  expect((await inA.get(`documents/${a1.id}`)).status()).toBe(200);
  expect((await inB.get(`documents/${b1.id}`)).status()).toBe(200);
  expect((await json<{ starred: boolean }>(await inA.post(`documents/${a1.id}/star`), "star A1")).starred).toBe(true);
  expect((await json<{ starred: boolean }>(await inB.post(`documents/${b1.id}/star`), "star B1")).starred).toBe(true);
  await expect.poll(() => ids(inA, "recent"), { message: "A1 visit recorded" }).toEqual([a1.id]);
  await expect.poll(() => ids(inB, "recent"), { message: "B1 visit recorded" }).toEqual([b1.id]);
  expect(await ids(inA, "starred")).toEqual([a1.id]);
  // 3: and in Org B
  expect(await ids(inB, "starred")).toEqual([b1.id]);

  // the star toggle also stays inside the caller's org: with B1 starred, toggling it from Org A must not touch it
  const again = await inA.post(`documents/${b1.id}/star`);
  expect.soft(again.status(), "toggling an Org B doc from Org A").toBe(404);
  expect.soft(await ids(inB, "starred"), "B1 is still starred in Org B").toEqual([b1.id]);
  await inA.dispose();
  await inB.dispose();
});
