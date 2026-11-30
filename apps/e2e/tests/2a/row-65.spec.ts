import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { WEB_URL } from "../../src/stack-env.js";
import {
  anonymous,
  auditOf,
  callout,
  docOf,
  exposeDoc,
  getDoc,
  gotoPublic,
  json,
  linksOf,
  makeDoc,
  makeProject,
  nodesOf,
  openDoc,
  openPortalDoc,
  para,
  path,
  pdfText,
  publicGet,
  textOf,
  MESSAGE_403_ROLE,
  type Doc,
  type PmNode,
} from "./helpers.js";

const SECRET = "SECRET-MARGIN";
const SHARE = (page: Page) => page.getByRole("button", { name: /^(Share|🔗 Shared)$/ });
const INVALID = "This link is not valid";

/** Paragraph A, internal callout, paragraph B, shared. Returns everything a case needs. */
async function internalDoc(api: APIRequestContext, tag: string) {
  const A = `Paragraph A ${tag}`;
  const B = `Paragraph B ${tag}`;
  const doc = await makeDoc(api, `Client doc ${tag}`, docOf(para(A), callout("internal", SECRET), para(B)), { body: `${A}\n${SECRET}\n${B}` });
  const { shareToken } = await json<{ shareToken: string }>(await api.post(`documents/${doc.id}/share`), "enable share");
  return { A, B, doc, shareToken };
}

test("TC-65-02 Share-link JSON and page exclude internal blocks", async ({ api, browser }) => {
  test.slow();
  const sajol = await api("sajol");
  const { A, B, doc, shareToken } = await internalDoc(sajol, Date.now().toString(36));
  // control: the team's own copy still holds the internal callout
  const team = await getDoc(sajol, doc.id);
  expect(JSON.stringify(team.content)).toContain(SECRET);
  expect(nodesOf(team.content, "callout").map((c) => c.attrs?.variant)).toEqual(["internal"]);

  // 1-2: the public JSON, no auth
  const pub = await publicGet(`public/docs/${shareToken}`);
  expect(pub.status).toBe(200);
  expect((pub.body.content as PmNode).content!.map((n) => textOf(n))).toEqual([A, B]);
  expect(pub.body.body).toBe(`${A}\n${B}`);
  expect(JSON.stringify(pub.body)).not.toContain(SECRET);
  expect(JSON.stringify(pub.body).toLowerCase()).not.toContain("internal");
  expect(nodesOf(pub.body.content, "callout")).toEqual([]);

  // 3: the page in a private window
  const anon = await anonymous(browser);
  await gotoPublic(anon.page, `/d/${shareToken}`, (p) => p.getByRole("heading", { name: doc.title }));
  await expect(anon.page.locator(".doc-prose p")).toHaveText([A, B]);
  await expect(anon.page.locator("body")).not.toContainText(SECRET);
  await expect(anon.page.locator(".doc-prose [data-variant=internal], .doc-prose .callout-internal")).toHaveCount(0);
  await anon.ctx.close();
});

test("TC-65-03 Both PDFs strip internal blocks", async ({ as, api }) => {
  test.slow();
  const sajol = await api("sajol");
  const { A, B, doc, shareToken } = await internalDoc(sajol, Date.now().toString(36));

  // 1: Sajol clicks "PDF" (the page asks GET /documents/:id/pdf and opens the blob in a new tab)
  const page = await as("sajol");
  await openDoc(page, doc.id, doc.title);
  const popup = page.waitForEvent("popup");
  const sent = page.waitForResponse(path(`documents/${doc.id}/pdf`, "GET"));
  await page.getByRole("button", { name: "PDF", exact: true }).click();
  expect((await sent).status()).toBe(200);
  await (await popup).close();
  const inApp = await sajol.get(`documents/${doc.id}/pdf`); // the same export, read directly (the tab holds a blob)
  expect(inApp.status()).toBe(200);
  // 2: the public PDF, no auth
  const pub = await publicGet(`public/docs/${shareToken}/pdf`);
  expect(pub.status).toBe(200);
  // 3: the text of both
  for (const [which, bytes] of [["in-app", await inApp.body()], ["public", pub.bytes]] as const) {
    const text = pdfText(bytes);
    expect(text, `${which} PDF has A`).toContain(A);
    expect(text, `${which} PDF has B`).toContain(B);
    expect(text, `${which} PDF has no internal note`).not.toContain(SECRET);
  }
});

test("TC-65-04 Portal doc view strips internal blocks", async ({ api, browser, caseDrift }) => {
  caseDrift("Mr. Kim is the portal contact that exposeDoc invites by e-mail address (no account, no mail sent); the portal link is opened in a browser context with no storage state, as a client without an Orbit login would");
  test.slow();
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  const A = `Visible block ${tag}`;
  const INFO = `Info block ${tag}`;
  const doc = await makeDoc(sajol, `Portal strip ${tag}`, docOf(para(A), callout("info", INFO), callout("internal", SECRET)), { body: `${A}\n${INFO}\n${SECRET}` });
  const outside = await exposeDoc(sajol, doc, tag);
  expect(JSON.stringify((await getDoc(sajol, doc.id)).content)).toContain(SECRET); // control: the team's copy has it

  // 2: the portal API
  const kimJson = await publicGet(`public/portal/${outside.portalToken}/projects/${outside.projectId}/docs/${doc.id}`);
  expect(kimJson.status).toBe(200);
  expect(JSON.stringify(kimJson.body)).not.toContain(SECRET);
  expect(JSON.stringify(kimJson.body).toLowerCase()).not.toContain("internal");
  expect((kimJson.body.content as PmNode).content!.map((n) => textOf(n))).toEqual([A, INFO]); // the other blocks are intact
  // 1: the portal page
  const anon = await anonymous(browser);
  const portal = await openPortalDoc(anon.page, outside.portalToken, doc.title);
  await expect(portal).toContainText(A);
  await expect(portal).toContainText(INFO);
  await expect(anon.page.locator("body")).not.toContainText(SECRET);
  await anon.ctx.close();
});

test("TC-65-07 Create a share link", async ({ as, api }) => {
  test.slow();
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const tag = Date.now().toString(36);
  const doc = await makeDoc(rafi, `Share me ${tag}`, docOf(para("Hello client")), { body: "Hello client" });
  expect((await getDoc(rafi, doc.id)).shareToken).toBeNull();

  const page = await as("rafi");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: WEB_URL });
  await openDoc(page, doc.id, doc.title);
  // 1: Share
  await expect(SHARE(page)).toHaveText("Share");
  await SHARE(page).click();
  await expect(page.getByText("Share with a client", { exact: true })).toBeVisible();
  await expect(page.getByText("Anyone with the link can read this doc. 🔒 Internal notes are never shown.")).toBeVisible();
  // 2: Create share link
  const created = page.waitForResponse(path(`documents/${doc.id}/share`, "POST"));
  await page.getByRole("button", { name: "Create share link" }).click();
  const res = await created;
  expect([200, 201]).toContain(res.status());
  const token = ((await res.json()) as Doc).shareToken!;
  expect(token).toMatch(/^[0-9a-f]{40}$/);
  const url = `${WEB_URL}/d/${token}`;
  await expect(page.locator("input[readonly]")).toHaveValue(url);
  await expect(SHARE(page)).toHaveText("🔗 Shared");
  await expect(SHARE(page)).toHaveCSS("color", "rgb(4, 120, 87)"); // green (emerald-700)
  // 3: Copy, then paste into a text field
  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(page.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy", exact: true })).toBeVisible(); // back to "Copy" after about 1.5 s
  await page.evaluate(() => {
    const input = document.createElement("input");
    input.id = "paste-target";
    input.setAttribute("aria-label", "paste target");
    document.body.appendChild(input);
  });
  const target = page.getByLabel("paste target");
  await target.focus();
  await page.keyboard.press("ControlOrMeta+V");
  await expect(target).toHaveValue(url);
  // 4: Open preview in a new tab
  const popupEvent = page.waitForEvent("popup");
  await page.getByRole("link", { name: "Open preview ↗" }).click();
  const popup = await popupEvent;
  await expect(popup).toHaveURL(url);
  await expect(popup.getByRole("heading", { name: doc.title })).toBeVisible();
  await popup.close();
  // 5: activity: share_enabled by Rafi
  const rows = await auditOf(sajol, doc.id, "share_enabled");
  expect(rows).toHaveLength(1);
  expect(JSON.stringify(rows[0])).toContain("Rafi");
  // idempotent: a second POST returns the same token
  const again = await json<Doc>(await rafi.post(`documents/${doc.id}/share`), "share again");
  expect(again.shareToken).toBe(token);
  test.info().annotations.push({ type: "t13-note", description: `share_enabled rows after the second POST: ${(await auditOf(sajol, doc.id, "share_enabled")).length} (the controller records one per call, also for the idempotent repeat)` });
  // the anonymous visitor reads it (control that the link is live)
  expect((await publicGet(`public/docs/${token}`)).status).toBe(200);
});

test("TC-65-08 Turn off sharing invalidates the link", async ({ as, api, browser }) => {
  test.slow();
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  const doc = await makeDoc(sajol, `Turn off ${tag}`, docOf(para("Shared text")), { body: "Shared text" });
  const { shareToken: T } = await json<{ shareToken: string }>(await sajol.post(`documents/${doc.id}/share`), "share");
  // control: while shared, both endpoints answer
  expect((await publicGet(`public/docs/${T}`)).status).toBe(200);
  expect((await publicGet(`public/docs/${T}/pdf`)).status).toBe(200);

  // 1: Share > Turn off sharing
  const page = await as("sajol");
  await openDoc(page, doc.id, doc.title);
  await SHARE(page).click();
  const off = page.waitForResponse(path(`documents/${doc.id}/share`, "DELETE"));
  await page.getByRole("button", { name: "Turn off sharing" }).click();
  expect((await off).status()).toBe(200);
  await expect(SHARE(page)).toHaveText("Share");
  // 2: both public endpoints
  for (const p of [`public/docs/${T}`, `public/docs/${T}/pdf`]) {
    const res = await publicGet(p);
    expect(res.status, p).toBe(404);
    expect(res.body, p).toMatchObject({ message: INVALID });
  }
  // 3: the page
  const anon = await anonymous(browser);
  await gotoPublic(anon.page, `/d/${T}`, (p) => p.getByRole("heading", { name: "This link isn't valid" }));
  await expect(anon.page.locator("body")).not.toContainText(doc.title);
  await anon.ctx.close();
  // 4: activity
  expect(await auditOf(sajol, doc.id, "share_disabled")).toHaveLength(1);
  // re-enabling generates a new, different token
  const again = await json<{ shareToken: string }>(await sajol.post(`documents/${doc.id}/share`), "re-enable");
  expect(again.shareToken).toMatch(/^[0-9a-f]{40}$/);
  expect(again.shareToken).not.toBe(T);
  expect((await publicGet(`public/docs/${T}`)).status, "the old token stays dead").toBe(404);
  expect((await publicGet(`public/docs/${again.shareToken}`)).status).toBe(200);
});

test("TC-65-09 Guest cannot create or revoke share links", async ({ as, api, baseline }) => {
  test.slow();
  const sajol = await api("sajol");
  const nadia = await api("nadia");
  const rafi = await api("rafi");
  const tag = Date.now().toString(36);
  const project = await makeProject(sajol, "Riverside");
  await json(await sajol.post(`projects/${project.id}/members`, { data: { userIds: [baseline.people.nadia.id] } }), "add Nadia");
  await json(await sajol.patch(`projects/${project.id}/members/${baseline.people.nadia.id}/role`, { data: { role: "viewer" } }), "viewer");
  const doc = await makeDoc(sajol, `Guest share ${tag}`, docOf(para("Shared text")), { body: "Shared text", projectId: project.id });
  const { shareToken } = await json<{ shareToken: string }>(await sajol.post(`documents/${doc.id}/share`), "share");
  expect((await getDoc(nadia, doc.id)).shareToken, "Nadia can read the doc").toBe(shareToken);
  // control: a member's DELETE would work; checked on a second doc so D keeps its token
  const control = await makeDoc(rafi, `Member control ${tag}`, docOf(para("x")));
  await json(await rafi.post(`documents/${control.id}/share`), "member shares");
  expect((await rafi.delete(`documents/${control.id}/share`)).status()).toBe(200);

  // 1-2: the API
  const post = await nadia.post(`documents/${doc.id}/share`);
  expect(post.status()).toBe(403);
  expect(await post.json()).toMatchObject({ message: MESSAGE_403_ROLE });
  const del = await nadia.delete(`documents/${doc.id}/share`);
  expect(del.status()).toBe(403);
  expect(await del.json()).toMatchObject({ message: MESSAGE_403_ROLE });
  expect((await getDoc(sajol, doc.id)).shareToken).toBe(shareToken);
  expect((await publicGet(`public/docs/${shareToken}`)).status).toBe(200);

  // 3: the header button as Nadia
  const page = await as("nadia");
  await openDoc(page, doc.id, doc.title);
  await expect(SHARE(page), "the Share button is shown to the guest").toHaveText("🔗 Shared");
  await SHARE(page).click();
  const refused = page.waitForResponse(path(`documents/${doc.id}/share`, "DELETE"));
  await page.getByRole("button", { name: "Turn off sharing" }).click();
  expect((await refused).status()).toBe(403);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByText(/requires role|not allowed|couldn.?t|could not|failed/i)).toHaveCount(0);
  await expect(SHARE(page)).toHaveText("🔗 Shared"); // the failure is silent and the button still claims the link is on
  test.info().annotations.push({ type: "t13-note", description: "UX defect logged as the case asks: the Share button is visible and clickable for a guest, the revoke is refused (403) with no message, and the popover keeps offering 'Turn off sharing' (ShareButton in DocsPage.tsx never reads the role and its mutations have no onError). Hide or disable it for guests." });
  expect((await getDoc(sajol, doc.id)).shareToken).toBe(shareToken);
});

test("TC-65-12 Share page renders text safely (XSS)", async ({ api, browser }) => {
  test.slow();
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  const PAYLOAD = "<script>alert(1)</script><img src=x onerror=alert(2)>";
  const FLAG_PAYLOAD = `<img src=x onerror="window.__xss=2"><script>window.__xss=1</script>`;
  const content: PmNode = docOf(
    para(PAYLOAD),
    para(FLAG_PAYLOAD),
    { type: "paragraph", content: [{ type: "text", text: "Click me", marks: [{ type: "link", attrs: { href: "javascript:alert(3)" } }] }] },
    { type: "paragraph", content: [{ type: "text", text: "Flag link", marks: [{ type: "link", attrs: { href: "javascript:window.__xss=3" } }] }] },
    para(`Plain control ${tag}`),
  );
  const doc = await makeDoc(sajol, `XSS ${tag}`, content, { body: `${PAYLOAD}\n${FLAG_PAYLOAD}\nClick me\nFlag link\nPlain control ${tag}` });
  const { shareToken } = await json<{ shareToken: string }>(await sajol.post(`documents/${doc.id}/share`), "share");
  expect(linksOf((await getDoc(sajol, doc.id)).content).map((l) => l.href), "control: the saved doc really holds the javascript: links").toEqual(["javascript:alert(3)", "javascript:window.__xss=3"]);

  // 1: a fresh browser, any dialog is a failure
  const anon = await anonymous(browser);
  const dialogs: string[] = [];
  anon.page.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  await anon.page.addInitScript(() => {
    (window as unknown as { __xss?: number }).__xss = undefined;
  });
  await gotoPublic(anon.page, `/d/${shareToken}`, (p) => p.getByRole("heading", { name: `XSS ${tag}` }));
  // control: the dialog listener works (a deliberate alert is seen)
  await anon.page.evaluate(() => setTimeout(() => alert("control"), 0));
  await expect.poll(() => dialogs).toEqual(["control"]);
  dialogs.length = 0;

  const prose = anon.page.locator(".doc-prose");
  // 3: the DOM: characters shown literally, nothing executable created
  await expect(prose.getByText(PAYLOAD, { exact: true })).toBeVisible();
  await expect(prose.getByText(FLAG_PAYLOAD, { exact: true })).toBeVisible();
  await expect(prose.locator("script")).toHaveCount(0);
  await expect(prose.locator("img")).toHaveCount(0);
  await expect(prose.locator("[onerror]")).toHaveCount(0);
  await expect(prose.getByText(`Plain control ${tag}`)).toBeVisible();
  // 2: click the links
  for (const name of ["Click me", "Flag link"]) {
    const link = prose.getByText(name, { exact: true });
    await expect(link).toBeVisible();
    const el = anon.page.locator("a", { hasText: name });
    const attrs = (await el.count()) ? await el.first().evaluate((a) => ({ href: a.getAttribute("href"), rel: a.getAttribute("rel"), target: a.getAttribute("target") })) : null;
    expect(attrs?.href ?? "", `"${name}" has no javascript: href`).not.toMatch(/^\s*javascript:/i);
    test.info().annotations.push({ type: "t13-note", description: `link "${name}" rendered as ${attrs ? JSON.stringify(attrs) : "plain text (no anchor element)"}` });
    await link.click({ noWaitAfter: true });
  }
  expect(await anon.page.evaluate(() => (window as unknown as { __xss?: number }).__xss), "no payload ran").toBeUndefined();
  expect(dialogs, "no alert/confirm/prompt").toEqual([]);
  expect(await anon.page.evaluate(() => location.protocol), "the click did not navigate to a javascript: URL").toBe("http:");
  await anon.ctx.close();
});
