import { test, expect } from "../../src/fixtures.js";
import { WEB_URL } from "../../src/stack-env.js";
import { workspace } from "../1b/helpers.js";
import { signedIn } from "../1b/helpers.js";
import { MESSAGE_403_ROLE, anonymous, auditOf, docOf, expectEmbedsHiddenFromPublic, expectNotFound, getDoc, gotoPublic, json, makeDoc, makeProject, nodesOf, openDoc, para, path, publicGet, sharedEmbedDoc, textOf, callout, type Doc } from "./helpers.js";

const pdfText = (b: Buffer) => b.toString("latin1");
const SHARE = (page: import("@playwright/test").Page) => page.getByRole("button", { name: /^(Share|🔗 Shared)$/ });

test("TC-22-01 Create a share link, copy it and open the public page", async ({ baseline, browser, caseDrift }) => {
  caseDrift("a throwaway workspace named '4S Digital' with a throwaway admin renamed Sajol, project 'Riverside' and the starter kit's 'Statement of work' doc stand in for the baseline org/project (the baseline is read-only); the brand colour is set through PATCH /branding");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "4S Digital", "Sakif");
  const admin = await ws.add("admin", "Sajol");
  expect((await admin.api.patch("branding", { data: { brandColor: "#0ea5e9" } })).ok()).toBe(true);
  const project = await makeProject(admin.api, "Riverside");
  const docs = await json<{ id: string; title: string }[]>(await admin.api.get(`documents?projectId=${project.id}`), "project docs");
  const sow = docs.find((d) => d.title === "Statement of work")!;
  expect(sow, "the kit's Statement of work doc").toBeTruthy();
  expect((await getDoc(admin.api, sow.id)).shareToken).toBeNull(); // not shared yet

  const { page, ctx } = await signedIn(browser, admin.acct);
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: WEB_URL });
  await openDoc(page, sow.id, "Statement of work");
  await expect(SHARE(page)).toHaveText("Share");

  // 1: Share > Create share link
  await SHARE(page).click();
  const created = page.waitForResponse(path(`documents/${sow.id}/share`, "POST"));
  await page.getByRole("button", { name: "Create share link" }).click();
  const res = await created;
  expect([200, 201]).toContain(res.status());
  const shared = (await res.json()) as Doc;
  expect(shared.shareToken).toMatch(/^[0-9a-f]{40}$/);
  await expect(SHARE(page)).toHaveText("🔗 Shared");

  // 2: Copy: label flips to "Copied" and comes back; the clipboard holds the link
  const url = `${WEB_URL}/d/${shared.shareToken}`;
  await expect(page.locator(`input[readonly]`)).toHaveValue(url);
  const copy = page.getByRole("button", { name: "Copy", exact: true });
  await copy.click();
  await expect(page.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
  await expect(copy).toBeVisible(); // ... and back to "Copy" once the 1.5 s notice is over
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);

  // 3: the copied URL in a private window
  const anon = await anonymous(browser);
  const public_ = await publicGet(`public/docs/${shared.shareToken}`);
  expect(public_.status).toBe(200);
  await gotoPublic(anon.page, url, (p) => p.getByRole("heading", { name: /Statement of work/ }));
  const p = anon.page;
  await expect(p.getByText(/4S Digital · Riverside/i).first()).toHaveText(/^4S Digital · Riverside$/i);
  const updated = await p.evaluate((iso) => new Date(iso).toLocaleDateString(), public_.body.updatedAt as string);
  await expect(p.getByText(`Last updated ${updated}`)).toBeVisible();
  expect(Date.now() - Date.parse(public_.body.updatedAt)).toBeLessThan(10 * 60_000); // the date is today's
  await expect(p.getByText("Deliverables")).toBeVisible(); // the content
  const pdf = p.getByRole("link", { name: "Download PDF" });
  await expect(pdf).toBeVisible();
  expect(await pdf.getAttribute("href")).toMatch(new RegExp(`/api/public/docs/${shared.shareToken}/pdf$`));
  await expect(p.getByText("Shared from 4S PM Tool")).toBeVisible();

  // activity
  expect(await auditOf(admin.api, sow.id, "share_enabled")).toHaveLength(1);
  await anon.ctx.close();
  await ctx.close();
});

test("TC-22-02 Internal callouts stripped and snippets expanded on the public page and PDF", async ({ baseline, browser, caseDrift }) => {
  caseDrift("a throwaway workspace and admin (renamed Sajol) own the doc and the 'Payment terms' snippet, so the baseline workspace's snippet library stays untouched");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Strip workspace", "Sakif");
  const admin = await ws.add("admin", "Sajol");
  const tag = Date.now().toString(36);
  const TERMS = `Payment is due within 30 days ${tag}`;
  const snippet = await json<{ id: string }>(await admin.api.post("snippets", { data: { name: "Payment terms", content: docOf(para(TERMS)) } }), "snippet");
  const content = docOf(para(`Normal paragraph ${tag}`), callout("internal", "margin 42%"), { type: "snippetBlock", attrs: { snippetId: snippet.id } });
  const doc = await makeDoc(admin.api, `Strip ${tag}`, content);
  const { shareToken } = await json<{ shareToken: string }>(await admin.api.post(`documents/${doc.id}/share`), "share");
  // control: the team's copy still has both
  const team = await getDoc(admin.api, doc.id);
  expect(JSON.stringify(team.content)).toContain("margin 42%");
  expect(nodesOf(team.content, "snippetBlock")).toHaveLength(1);

  // 1: the public JSON
  const pub = await publicGet(`public/docs/${shareToken}`);
  expect(pub.status).toBe(200);
  expect(JSON.stringify(pub.body.content).toLowerCase()).not.toContain("margin");
  expect(String(pub.body.body).toLowerCase()).not.toContain("margin");
  expect(nodesOf(pub.body.content, "snippetBlock")).toHaveLength(0);
  expect(textOf(pub.body.content)).toContain(TERMS);
  expect(pub.body.body).toContain(TERMS);
  expect(pub.body.content.content.map((n: { type: string }) => n.type)).toEqual(["paragraph", "paragraph"]); // the snippet became a normal block

  // 2: the page
  const anon = await anonymous(browser);
  await gotoPublic(anon.page, `/d/${shareToken}`, (p) => p.getByRole("heading", { name: `Strip ${tag}` }));
  await expect(anon.page.getByText(TERMS)).toBeVisible();
  await expect(anon.page.getByText(`Normal paragraph ${tag}`)).toBeVisible();
  await expect(anon.page.locator("body")).not.toContainText(/margin/i);
  await anon.ctx.close();

  // 3: both PDFs
  const publicPdf = await publicGet(`public/docs/${shareToken}/pdf`);
  expect(publicPdf.status).toBe(200);
  const inApp = await admin.api.get(`documents/${doc.id}/pdf`);
  expect(inApp.status()).toBe(200);
  for (const [which, bytes] of [["public", publicPdf.bytes], ["in-app", await inApp.body()]] as const) {
    expect(pdfText(bytes), `${which} PDF is readable`).toContain(TERMS);
    expect(pdfText(bytes), `${which} PDF has the normal paragraph`).toContain(`Normal paragraph ${tag}`);
    expect(pdfText(bytes).toLowerCase(), `${which} PDF has no internal note`).not.toContain("margin");
  }
});

test("TC-22-03 Turn off sharing invalidates the link", async ({ as, api, browser }) => {
  test.slow();
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  const doc = await makeDoc(sajol, `Unshare ${tag}`, docOf(para("Shared text")));
  const { shareToken } = await json<{ shareToken: string }>(await sajol.post(`documents/${doc.id}/share`), "share");
  const url = `/d/${shareToken}`;
  const anon = await anonymous(browser);
  await gotoPublic(anon.page, url, (p) => p.getByRole("heading", { name: `Unshare ${tag}` })); // control: the link works before
  expect((await publicGet(`public/docs/${shareToken}/pdf`)).status).toBe(200);

  // 1: in the app: Share > Turn off sharing
  const page = await as("sajol");
  await openDoc(page, doc.id, `Unshare ${tag}`);
  await expect(SHARE(page)).toHaveText("🔗 Shared");
  await SHARE(page).click();
  const off = page.waitForResponse(path(`documents/${doc.id}/share`, "DELETE"));
  await page.getByRole("button", { name: "Turn off sharing" }).click();
  const res = await off;
  expect(res.status()).toBe(200);
  expect(((await res.json()) as Doc).shareToken).toBeNull();
  await expect(SHARE(page)).toHaveText("Share");

  // 2: the private window and the API
  await gotoPublic(anon.page, url, (p) => p.getByRole("heading", { name: "This link isn't valid" }));
  await expect(anon.page.getByText("Sharing may have been switched off. Ask the sender for a fresh link.")).toBeVisible();
  await expect(anon.page.locator("body")).not.toContainText(`Unshare ${tag}`);
  for (const p of [`public/docs/${shareToken}`, `public/docs/${shareToken}/pdf`]) {
    const gone = await publicGet(p);
    expect(gone.status, p).toBe(404);
    expect(gone.body, p).toMatchObject({ message: "This link is not valid" });
  }
  expect(await auditOf(sajol, doc.id, "share_disabled")).toHaveLength(1);
  expect((await getDoc(sajol, doc.id)).shareToken).toBeNull();
  await anon.ctx.close();
});

test("TC-22-07 Guest cannot enable or disable sharing; member can", async ({ as, api }) => {
  test.slow();
  const sajol = await api("sajol");
  const nadia = await api("nadia");
  const rafi = await api("rafi");
  const tag = Date.now().toString(36);
  const doc = await makeDoc(sajol, `Share rbac ${tag}`, docOf(para("body")));
  const second = await makeDoc(sajol, `Share rbac UI ${tag}`, docOf(para("body")));
  expect((await getDoc(nadia, doc.id)).id).toBe(doc.id); // both can see it
  expect((await getDoc(rafi, doc.id)).id).toBe(doc.id);

  // 1: Nadia
  for (const [what, res] of [["POST", await nadia.post(`documents/${doc.id}/share`)], ["DELETE", await nadia.delete(`documents/${doc.id}/share`)]] as const) {
    expect(res.status(), what).toBe(403);
    expect(await res.json(), what).toMatchObject({ message: MESSAGE_403_ROLE });
  }
  expect((await getDoc(sajol, doc.id)).shareToken, "Nadia's POST created nothing").toBeNull();
  // 2: Rafi
  const ok = await rafi.post(`documents/${doc.id}/share`);
  expect([200, 201]).toContain(ok.status());
  const token = ((await ok.json()) as Doc).shareToken;
  expect(token).toMatch(/^[0-9a-f]{40}$/);
  expect((await publicGet(`public/docs/${token}`)).status).toBe(200);
  // Nadia's DELETE cannot take it away
  expect((await nadia.delete(`documents/${doc.id}/share`)).status()).toBe(403);
  expect((await getDoc(sajol, doc.id)).shareToken).toBe(token);

  // 3: the header for Nadia (T13 observation: nothing here is a verdict)
  const page = await as("nadia");
  const attempts: number[] = [];
  page.on("response", (r) => { if (path(`documents/${second.id}/share`, "POST")(r)) attempts.push(r.status()); });
  await openDoc(page, second.id);
  const button = page.getByRole("button", { name: "Share", exact: true });
  const shown = await button.isVisible();
  let note = `Share button shown to the guest: ${shown}`;
  if (shown) {
    await button.click();
    await page.getByRole("button", { name: "Create share link" }).click();
    await expect.poll(() => attempts.length).toBe(1);
    note += `; "Create share link" answered ${attempts[0]}; the button after: "${await SHARE(page).innerText()}"; alert shown: ${await page.getByRole("alert").count()}`;
  }
  test.info().annotations.push({ type: "observation", description: note });
  expect((await getDoc(sajol, second.id)).shareToken).toBeNull(); // nothing was shared by the guest's click
});

test("TC-22-09 Share endpoints are organisation-scoped; the token is the only public credential", async ({ api }) => {
  const sajol = await api("sajol");
  const omar = await api("omar");
  const tag = Date.now().toString(36);
  const UNIQUE = `quokka-${tag}-ledger`;
  const docB = await makeDoc(omar, `Org B shared ${tag}`, docOf(para(`Org B text ${UNIQUE}`), callout("internal", `Org B secret ${tag}`)), { body: `Org B text ${UNIQUE}` });
  const other = await makeDoc(omar, `Org B other ${tag}`, docOf(para(`Org B untouched ${tag}`)));
  const { shareToken: TB } = await json<{ shareToken: string }>(await omar.post(`documents/${docB.id}/share`), "share B");
  // control: Org B itself can search for it, and an Org A doc can be shared by Org A
  expect((await json<{ id: string }[]>(await omar.get(`documents?q=${UNIQUE}`), "B search")).map((d) => d.id)).toContain(docB.id);
  const own = await makeDoc(sajol, `Org A shared ${tag}`, docOf(para("a")));
  expect([200, 201]).toContain((await sajol.post(`documents/${own.id}/share`)).status());

  // 1: Org A token on Org B's doc
  await expectNotFound(await sajol.post(`documents/${docB.id}/share`));
  await expectNotFound(await sajol.get(`documents/${docB.id}/pdf`));
  await expectNotFound(await sajol.delete(`documents/${docB.id}/share`));
  expect((await getDoc(omar, docB.id)).shareToken, "Org B's link survived").toBe(TB);
  // 2: unauthenticated GET of the token: 200, stripped
  const pub = await publicGet(`public/docs/${TB}`);
  expect(pub.status).toBe(200);
  expect(pub.body.title).toBe(`Org B shared ${tag}`);
  expect(JSON.stringify(pub.body)).not.toContain("Org B secret");
  expect(pub.body.body).toContain(UNIQUE);
  // 3: the token reads that one doc only
  const found = await json<{ id: string }[]>(await sajol.get(`documents?q=${UNIQUE}`), "A search");
  expect(found).toEqual([]);
  expect((await json<{ id: string }[]>(await sajol.get(`documents?q=Org B`), "A search 2")).map((d) => d.id)).not.toContain(other.id);
  expect((await publicGet(`public/docs/${TB}x`)).status).toBe(404); // control: a wrong token is refused
});

test("TC-22-11 Public page leaks no task data from embeds", async ({ api, browser, baseline }) => {
  test.slow();
  const sajol = await api("sajol");
  const f = await sharedEmbedDoc(sajol, `leak${Date.now().toString(36)}`, baseline.people.rafi.id);
  await expectEmbedsHiddenFromPublic(browser, f, "Rafi");
});
