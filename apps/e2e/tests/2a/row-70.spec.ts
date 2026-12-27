import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import {
  MESSAGE_403_ROLE,
  ctxFor,
  docOf,
  expectNotFound,
  fresh,
  getDoc,
  inboxOf,
  json,
  makeDoc,
  mkProject,
  noticesFor,
  openDoc,
  openOptions,
  para,
  path,
  type Doc,
} from "./helpers.js";

type Superseding = Doc & { supersededById: string | null; supersededAt: string | null; effectiveFrom: string | null; supersededBy: { id: string; title: string; icon: string | null } | null; supersedes: { id: string; title: string; icon: string | null; effectiveFrom: string | null }[] };
const read = async (api: APIRequestContext, id: string) => json<Superseding>(await api.get(`documents/${id}`), "doc");
const versioning = (scope: Page | Locator) => scope.getByText("Versioning", { exact: true }).locator("..");
const dateText = (page: Page, iso: string) => page.evaluate((v) => new Date(v).toLocaleDateString(), iso);

/** Throwaway project "Riverside" (Rafi a member) with docs "SOW v1" and "SOW v2" (tagged), authored by Sajol. */
async function sowPair(
  baseline: { people: Record<"rafi" | "nadia", { id: string }> },
  sajol: APIRequestContext,
  tag: string,
  members: { id: string; role?: "lead" | "contributor" | "viewer" }[],
) {
  const project = await mkProject(sajol, "Riverside", members);
  const v1 = await makeDoc(sajol, `SOW v1 ${tag}`, docOf(para("Statement of work, first version")), { projectId: project.id, icon: "📝", body: "Statement of work, first version" });
  const v2 = await makeDoc(sajol, `SOW v2 ${tag}`, docOf(para("Statement of work, second version")), { projectId: project.id, icon: "📝", body: "Statement of work, second version" });
  void baseline;
  return { project, v1, v2 };
}

test("TC-70-01 Mark a doc superseded by a newer one", async ({ as, api, baseline, caseDrift }) => {
  caseDrift("docs 'SOW v1' / 'SOW v2' carry a unique tag in their titles and live in a throwaway project named Riverside (Rafi is a member and follows v1); POST /supersede answers 201 (NestJS default); '<today>' is the date the form sent (its default, today's UTC date) formatted by the browser's own toLocaleDateString, so the verdict does not depend on the run date; v2's 'Supersedes' line names the doc without the icon (DocsPage.tsx renders d.title only)");
  test.slow();
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const tag = Date.now().toString(36);
  const { v1, v2 } = await sowPair(baseline, sajol, tag, [{ id: baseline.people.rafi.id }]);
  await json(await rafi.post("notifications/follows", { data: { entityType: "document", entityId: v1.id } }), "Rafi follows v1");
  expect(noticesFor(await inboxOf(rafi), v1.id, "doc_superseded")).toHaveLength(0);

  // 1: SOW v1 > Options > Versioning
  const page = await as("sajol");
  await openDoc(page, v1.id, v1.title);
  const panel = await openOptions(page);
  const section = versioning(panel);
  // 2: choose "📝 SOW v2 (Riverside)", keep the date, "Mark as superseded"
  await section.getByRole("combobox").selectOption({ label: `📝 ${v2.title} (Riverside)` });
  const sent = page.waitForResponse(path(`documents/${v1.id}/supersede`, "POST"));
  await section.getByRole("button", { name: "Mark as superseded" }).click();
  const res = await sent;
  expect([200, 201]).toContain(res.status());
  const body = res.request().postDataJSON() as { byDocumentId: string; effectiveFrom: string };
  expect(body.byDocumentId).toBe(v2.id);
  const today = await dateText(page, body.effectiveFrom);
  // 3: the doc page
  await expect(section.getByText(`Superseded by ${v2.title} from ${today}.`)).toBeVisible();
  await expect(section.getByRole("button", { name: "Undo — this is current again" })).toBeVisible();
  const banner = page.getByText(`⚠️ Superseded from ${today} by`).locator("..");
  await expect(banner).toBeVisible();
  const link = banner.getByRole("link", { name: `📝 ${v2.title}` });
  await expect(link).toHaveAttribute("href", `/docs/${v2.id}`);
  // the Docs grid
  await page.goto("/docs");
  await expect(page.getByRole("link", { name: new RegExp(v1.title) }).filter({ hasText: "first version" }).getByText("Superseded", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: new RegExp(v2.title) }).filter({ hasText: "second version" }).getByText("Superseded", { exact: true }), "control: v2 has no pill").toHaveCount(0);
  // 4: SOW v2
  await openDoc(page, v2.id, v2.title);
  const supersedes = page.getByText("Supersedes", { exact: false }).filter({ hasText: v1.title });
  await expect(supersedes).toBeVisible();
  await expect(supersedes.getByRole("link", { name: v1.title })).toHaveAttribute("href", `/docs/${v1.id}`);
  await expect(supersedes).toContainText(`(from ${today})`);
  // stored
  const stored = await read(sajol, v1.id);
  expect(stored.supersededById).toBe(v2.id);
  expect(stored.supersededBy).toMatchObject({ id: v2.id, title: v2.title });
  expect(stored.effectiveFrom).toBe(body.effectiveFrom);
  expect((await read(sajol, v2.id)).supersedes.map((d) => d.id)).toEqual([v1.id]);

  // 5: Rafi's inbox
  const mine = noticesFor(await inboxOf(rafi), v1.id, "doc_superseded");
  expect(mine).toHaveLength(1);
  expect(mine[0]).toMatchObject({ title: v2.title, body: `Replaces this doc from ${new Date(body.effectiveFrom).toLocaleDateString()}` });
  const rafiPage = await as("rafi");
  await rafiPage.goto("/inbox");
  const row = rafiPage.locator("li").filter({ hasText: v2.title }).filter({ hasText: "Replaces this doc from" });
  await expect(row).toBeVisible();
  await expect(row).toContainText(`Replaces this doc from ${new Date(body.effectiveFrom).toLocaleDateString()}`);
});

test("TC-70-03 Undo restores the doc as current", async ({ as, api, baseline, caseDrift }) => {
  caseDrift("tagged 'SOW v1' / 'SOW v2' in a throwaway project named Riverside; DELETE /supersede is checked through the doc payload (supersededById, supersededAt, effectiveFrom are all in it)");
  test.slow();
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  const { v1, v2 } = await sowPair(baseline, sajol, tag, []);
  await json(await sajol.post(`documents/${v1.id}/supersede`, { data: { byDocumentId: v2.id, effectiveFrom: new Date().toISOString() } }), "supersede");
  const was = await read(sajol, v1.id);
  expect(was.supersededById).toBe(v2.id);
  expect(was.supersededAt).not.toBeNull();
  expect(was.effectiveFrom).not.toBeNull();

  // 1: Undo
  const page = await as("sajol");
  await openDoc(page, v1.id, v1.title);
  await expect(page.getByText("⚠️ Superseded from")).toBeVisible(); // control: the banner is there first
  const panel = await openOptions(page);
  const undo = page.waitForResponse(path(`documents/${v1.id}/supersede`, "DELETE"));
  await versioning(panel).getByRole("button", { name: "Undo — this is current again" }).click();
  expect((await undo).status()).toBe(200);
  const now = await read(sajol, v1.id);
  expect({ by: now.supersededById, at: now.supersededAt, from: now.effectiveFrom, banner: now.supersededBy }).toEqual({ by: null, at: null, from: null, banner: null });
  await expect(page.getByText("⚠️ Superseded from")).toHaveCount(0);
  await expect(versioning(panel).getByRole("combobox")).toBeVisible(); // the picker again
  await expect(versioning(panel).getByRole("button", { name: "Mark as superseded" })).toBeVisible();
  // 2: reload v1 and v2, then the grid
  await page.reload();
  await expect(page.getByPlaceholder("Untitled")).toHaveValue(v1.title);
  await expect(page.getByText("⚠️ Superseded from")).toHaveCount(0);
  await openDoc(page, v2.id, v2.title);
  await expect(page.getByText("Supersedes", { exact: false }).filter({ hasText: v1.title })).toHaveCount(0);
  expect((await read(sajol, v2.id)).supersedes).toEqual([]);
  await page.goto("/docs");
  await expect(page.getByRole("link", { name: new RegExp(v1.title) }).filter({ hasText: "first version" })).toBeVisible();
  const card2 = page.getByRole("link", { name: new RegExp(v2.title) }).filter({ hasText: "second version" });
  await expect(card2).toBeVisible();
  await expect(page.getByRole("link", { name: new RegExp(v1.title) }).filter({ hasText: "first version" }).getByText("Superseded", { exact: true })).toHaveCount(0);
  await expect(card2.getByText("Superseded", { exact: true })).toHaveCount(0);
});

test("TC-70-07 Role gates for supersede and undo", async ({ api, baseline }) => {
  const sajol = await api("sajol");
  const nadia = await api("nadia");
  const rafi = await api("rafi");
  const tag = Date.now().toString(36);
  const project = await mkProject(sajol, "Riverside", [{ id: baseline.people.rafi.id }, { id: baseline.people.nadia.id, role: "viewer" }]);
  const A = await makeDoc(sajol, `Doc A ${tag}`, docOf(para("a")), { projectId: project.id });
  const B = await makeDoc(sajol, `Doc B ${tag}`, docOf(para("b")), { projectId: project.id });
  expect((await getDoc(nadia, A.id)).title).toBe(A.title);
  expect((await getDoc(rafi, B.id)).title).toBe(B.title);

  // 1: Nadia
  const nPost = await nadia.post(`documents/${A.id}/supersede`, { data: { byDocumentId: B.id } });
  expect(nPost.status()).toBe(403);
  expect(await nPost.json()).toMatchObject({ message: MESSAGE_403_ROLE });
  const nDelete = await nadia.delete(`documents/${A.id}/supersede`);
  expect(nDelete.status()).toBe(403);
  expect(await nDelete.json()).toMatchObject({ message: MESSAGE_403_ROLE });
  expect((await read(sajol, A.id)).supersededById).toBeNull();
  // 2: Rafi supersedes
  const rPost = await rafi.post(`documents/${A.id}/supersede`, { data: { byDocumentId: B.id } });
  expect([200, 201], "case says 200; POST answers 201 (NestJS default)").toContain(rPost.status());
  expect(((await rPost.json()) as Superseding).supersededById).toBe(B.id);
  // Nadia's refused DELETE while it is superseded changes nothing
  expect((await nadia.delete(`documents/${A.id}/supersede`)).status()).toBe(403);
  expect((await read(sajol, A.id)).supersededById).toBe(B.id);
  // 3: Rafi undoes
  const rDelete = await rafi.delete(`documents/${A.id}/supersede`);
  expect(rDelete.status()).toBe(200);
  expect(((await rDelete.json()) as Superseding).supersededById).toBeNull();
  expect((await read(sajol, A.id)).supersededById).toBeNull();
});

test("TC-70-08 Actor must be able to see both docs; foreign ids are 404", async ({ as, api, baseline }) => {
  test.slow();
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const bAdmin = await ctxFor(await fresh(baseline.orgB.id, "admin"), baseline.orgB.id);
  const tag = Date.now().toString(36);
  const R = await makeDoc(sajol, `Restricted R ${tag}`, docOf(para("only Sajol")));
  await json(await sajol.patch(`documents/${R.id}/access`, { data: { access: "restricted", userIds: [baseline.people.sajol.id] } }), "restrict R");
  const A = await makeDoc(rafi, `Visible A ${tag}`, docOf(para("a")));
  const C = await makeDoc(rafi, `Visible newer ${tag}`, docOf(para("c")));
  const B1 = await makeDoc(bAdmin, `Org B doc ${tag}`, docOf(para("b")));
  expect((await rafi.get(`documents/${R.id}`)).status(), "Rafi cannot read R").toBe(403);

  // control: with two docs Rafi can see, the call works (on C, so A stays clean)
  const ok = await rafi.post(`documents/${C.id}/supersede`, { data: { byDocumentId: A.id } });
  expect([200, 201]).toContain(ok.status());
  await json(await rafi.delete(`documents/${C.id}/supersede`), "undo the control");

  const no = "You don't have access to this document";
  const r1 = await rafi.post(`documents/${A.id}/supersede`, { data: { byDocumentId: R.id } });
  expect(r1.status()).toBe(403);
  expect(await r1.json()).toMatchObject({ message: no });
  const r2 = await rafi.post(`documents/${R.id}/supersede`, { data: { byDocumentId: A.id } });
  expect(r2.status()).toBe(403);
  expect(await r2.json()).toMatchObject({ message: no });
  await expectNotFound(await rafi.post(`documents/${A.id}/supersede`, { data: { byDocumentId: B1.id } }));
  await expectNotFound(await rafi.post(`documents/${B1.id}/supersede`, { data: { byDocumentId: A.id } }));
  const a = await read(rafi, A.id);
  expect({ by: a.supersededById, at: a.supersededAt, from: a.effectiveFrom }).toEqual({ by: null, at: null, from: null });
  expect((await read(sajol, R.id)).supersededById).toBeNull();
  expect((await read(bAdmin, B1.id)).supersededById).toBeNull();

  // R's title never appears in Rafi's picker (and a visible doc does)
  const page = await as("rafi");
  await openDoc(page, A.id, A.title);
  const panel = await openOptions(page);
  const picker = versioning(panel).getByRole("combobox");
  const options = await picker.locator("option").allInnerTexts();
  expect(options.some((o) => o.includes(C.title)), "control: a visible doc is offered").toBe(true);
  expect(options.some((o) => o.includes(R.title))).toBe(false);
  expect(options.some((o) => o.includes(B1.title))).toBe(false);
  await expect(page.locator("body")).not.toContainText(R.title);
});
