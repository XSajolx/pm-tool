import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { asInOrg, docOf, json, makeDoc, mkProject, para } from "./helpers.js";

type DocRow = { id: string; title: string; excerpt: string };
type SearchResult = { q: string; total: number; groups: { type: string; label: string; items: { id: string; title: string; subtitle: string; nav: { kind: string; id: string } }[] }[] };
const docsFor = async (api: APIRequestContext, q: string) => json<DocRow[]>(await api.get(`documents?q=${encodeURIComponent(q)}`), `documents?q=${q}`);
const searchFor = async (api: APIRequestContext, q: string) => json<SearchResult>(await api.get(`search?q=${encodeURIComponent(q)}`), `search?q=${q}`);
const docHits = (r: SearchResult) => r.groups.find((g) => g.type === "document")?.items ?? [];

test("TC-18-01 Docs page search matches body text with a debounced query", async ({ as, api, caseDrift }) => {
  caseDrift("the shared Org A docs (starter kits, other specs) would also match the bare phrase \"payment terms\", so the doc body and the typed query carry a unique suffix (\"payment terms <id>\"); the Docs page builds the URL with URLSearchParams, so spaces go out as \"+\" (q=payment+terms+<id>), the same query as the case's %20 form once decoded");
  const rafi = await api("rafi");
  const tag = Date.now().toString(36);
  const phrase = `payment terms ${tag}`;
  const sow = await makeDoc(rafi, `Statement of work ${tag}`, docOf(para(`Net 30 ${phrase} apply to every invoice`)), { body: `Net 30 ${phrase} apply to every invoice` });
  for (let i = 1; i <= 5; i++) await makeDoc(rafi, `Other doc ${i} ${tag}`, docOf(para(`unrelated body ${i} ${tag}`)), { body: `unrelated body ${i} ${tag}` });

  const page = await as("rafi");
  const asked: string[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (r.method() === "GET" && u.pathname === "/api/documents" && u.searchParams.has("q")) asked.push(u.searchParams.get("q")!);
  });
  await page.goto("/docs");
  const grid = (text: string) => page.getByRole("link").filter({ hasText: text });
  await expect(grid(`unrelated body 3 ${tag}`)).toBeVisible(); // control: before searching, the other docs' cards are listed
  await expect(grid(`Net 30 ${phrase}`)).toBeVisible();
  expect(asked).toEqual([]);

  const finalRequest = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/documents" && new URL(r.url()).searchParams.get("q") === phrase);
  await page.getByPlaceholder("Search docs…").pressSequentially(phrase); // quickly: no delay between keystrokes
  const res = await finalRequest;
  expect(res.status()).toBe(200);
  expect((await res.json()).map((d: DocRow) => d.id)).toEqual([sow.id]);

  await expect(page.getByText(`1 result for “${phrase}”`)).toBeVisible();
  await expect(grid(`Net 30 ${phrase}`)).toBeVisible();
  for (let i = 1; i <= 5; i++) await expect(grid(`unrelated body ${i} ${tag}`)).toHaveCount(0);
  // exactly one request with q, and it is the full text: nothing fired for the intermediate keystrokes (the debounce held)
  expect(asked).toEqual([phrase]);
});

test("TC-18-02 Global search lists docs with icon, title, project and snippet; Enter navigates", async ({ as, api }) => {
  const sajol = await api("sajol");
  const tag = Date.now().toString(36);
  const project = await mkProject(sajol, "Riverside"); // throwaway stand-in for the read-only baseline project
  const query = `sign-off recorded ${tag}`;
  const doc = await makeDoc(sajol, "QA checklist", docOf(para(`Client ${query}`)), { icon: "🧪", projectId: project.id, body: `Client ${query}` });

  const page = await as("sajol");
  await page.goto("/projects");
  await expect(page.getByTestId("global-search")).toHaveCount(0); // control: the palette is closed
  await expect(page.getByTitle("Search everything (Ctrl+K)")).toBeVisible(); // the app shell (which owns the Ctrl/⌘+K listener) has mounted
  await page.keyboard.press("ControlOrMeta+K");
  const box = page.getByTestId("global-search").getByLabel("Search");
  await expect(box).toBeVisible();
  const searched = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/search" && new URL(r.url()).searchParams.get("q") === query);
  await box.pressSequentially(query);
  const res = await searched;
  expect(res.status()).toBe(200);
  const body = (await res.json()) as SearchResult;
  const group = body.groups.find((g) => g.type === "document")!;
  expect(group.label).toBe("Docs");
  expect(group.items.map((h) => h.id)).toEqual([doc.id]);
  const hit = group.items[0]!;
  expect(hit.title).toBe("🧪 QA checklist");
  expect(hit.subtitle.startsWith("Riverside · ")).toBe(true);
  expect(hit.subtitle).toContain("sign-off recorded");
  expect(hit.nav).toEqual({ kind: "document", id: doc.id });

  const row = page.getByRole("button", { name: /QA checklist/ });
  await expect(row).toContainText("🧪 QA checklist");
  await expect(row).toContainText("Riverside · ");
  await expect(row).toContainText("sign-off recorded");
  // the Docs hit is the highlighted one (only one hit: no ArrowDown needed, and one more must not leave it)
  await expect(row).toHaveClass(/bg-indigo-50/);
  await page.keyboard.press("ArrowDown");
  await expect(row).toHaveClass(/bg-indigo-50/);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/docs/${doc.id}$`));
  await expect(page.getByPlaceholder("Untitled")).toHaveValue("QA checklist");
});

test("TC-18-03 Restricted and out-of-project docs never appear in search", async ({ api, caseDrift }) => {
  caseDrift("the search word \"runway\" carries a unique suffix (\"runway-<id>\", used as the query and in both bodies) so other specs' docs cannot match; \"Dotbox website\" is a throwaway project Rafi is not on");
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const sakif = await api("sakif");
  const tag = Date.now().toString(36);
  const word = `runway-${tag}`;
  const dotbox = await mkProject(sajol, `Dotbox website ${tag}`); // Rafi is not a member
  const board = await makeDoc(sajol, `Board pack ${tag}`, docOf(para(`Cash ${word} is 14 months`)), { body: `Cash ${word} is 14 months` });
  await json(await sajol.patch(`documents/${board.id}/access`, { data: { access: "restricted", roles: ["owner"] } }), "restrict");
  const retainer = await makeDoc(sajol, `Dotbox retainer ${tag}`, docOf(para(`Retainer ${word}`)), { projectId: dotbox.id, body: `Retainer ${word}` });
  const open = await makeDoc(sajol, `Open memo ${tag}`, docOf(para(`Everyone may read ${word}`)), { body: `Everyone may read ${word}` }); // control: visible to Rafi

  // 1-2: Rafi: only the open memo, in both endpoints, and no leak of the hidden docs' text or titles
  const rafiDocs = await docsFor(rafi, word);
  expect(rafiDocs.map((d) => d.id)).toEqual([open.id]);
  const rafiSearch = await searchFor(rafi, word);
  expect(docHits(rafiSearch).map((h) => h.id)).toEqual([open.id]);
  for (const blob of [JSON.stringify(rafiDocs), JSON.stringify(rafiSearch)]) {
    expect(blob).not.toContain("Board pack");
    expect(blob).not.toContain("Dotbox retainer");
    expect(blob).not.toContain("14 months");
    expect(blob).not.toContain(`Retainer ${word}`);
  }
  // Rafi really is outside both: direct reads are refused
  expect((await rafi.get(`documents/${board.id}`)).status()).toBe(403);
  expect((await rafi.get(`documents/${retainer.id}`)).status()).toBe(403);

  // 3: Sakif (owner) gets all three in both
  expect((await docsFor(sakif, word)).map((d) => d.id).sort()).toEqual([board.id, retainer.id, open.id].sort());
  expect(docHits(await searchFor(sakif, word)).map((h) => h.id).sort()).toEqual([board.id, retainer.id, open.id].sort());
});

test("TC-18-04 Cross-organisation text is unreachable", async ({ api, baseline }) => {
  const sakif = await api("sakif");
  const omar = await api("omar");
  const tag = Date.now().toString(36);
  const token = `zebra-9-${tag}`;
  const orgB = await makeDoc(omar, `Org B memo ${tag}`, docOf(para(`The ${token} migration`)), { body: `The ${token} migration` });
  const own = await makeDoc(sakif, `Org A memo ${tag}`, docOf(para(`The ${token} plan`)), { body: `The ${token} plan` }); // control: an Org A doc with the same token is found

  // control: Org B's own member finds the Org B doc through both endpoints
  expect((await docsFor(omar, token)).map((d) => d.id)).toEqual([orgB.id]);
  expect(docHits(await searchFor(omar, token)).map((h) => h.id)).toEqual([orgB.id]);

  // 1: Sakif (Org A): only his own doc, never the Org B one
  const docs = await docsFor(sakif, token);
  expect(docs.map((d) => d.id)).toEqual([own.id]);
  const found = await searchFor(sakif, token);
  expect(docHits(found).map((h) => h.id)).toEqual([own.id]);
  expect(JSON.stringify([docs, found])).not.toContain("migration");
  expect(JSON.stringify([docs, found])).not.toContain("Org B memo");

  // 2: Sakif's token with Org B's id in x-org-id
  const sakifEmail = baseline.people.sakif;
  const asB = await asInOrg(sakifEmail.email, sakifEmail.password, baseline.orgB.id);
  for (const p of [`documents?q=${token}`, `search?q=${token}`, `documents/${orgB.id}`]) {
    const res = await asB.get(p);
    expect(res.status(), p).toBe(403);
    expect(await res.json()).toMatchObject({ message: "Not a member of this organization" });
  }
  await asB.dispose();
});
