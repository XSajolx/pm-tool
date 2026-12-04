import { test, expect } from "../../src/fixtures.js";
import { apiCall, card, crm, dealOf, dotbox, json, openDeal, refusal, shortDate, signIn, withSql, workspace } from "./helpers.js";

type Note = { id: string; body: string; kind: string; author: { id: string; name: string }; pinned: boolean };
const notesOf = async (api: import("@playwright/test").APIRequestContext, dealId: string) => json<Note[]>(await api.get(`crm/notes/deal/${dealId}`), "notes");
const addNote = async (api: import("@playwright/test").APIRequestContext, dealId: string, body: string, kind = "note") => json<Note>(await api.post(`crm/notes/deal/${dealId}`, { data: { body, kind } }), "add note");

test("TC-54-01 Log a call on a deal and clear its stale flag", async ({ browser, baseline, uid, caseDrift, finding }) => {
  caseDrift("'lastActivityAt 20 days ago' is set with a DB write (arrangement: the product only ever sets it to now); 'Dotbox website' → 'Dotbox website <uid>'. 'today' is the run's own date on both sides (no clock pin needed: the page and the assertions use the same real date).");
  finding("After 'Log call' the board card keeps its 💤 20d idle flag: the stale flag only goes away on a reload. NotesPanel refreshes only the [\"crm-notes\"] queries, so the deal board ([\"deal-board\", staleDays]) and the open drawer ([\"deal\", id], the 'Last touched' row) are not refetched, although the server did set lastActivityAt to now (a reload and GET /crm/deals/<id> show it).");
  const tag = uid();
  const { ws, rafi } = await crm(baseline.orgA.id, "CRM Call Log Co", { rafi: true });
  const { deal } = await dotbox(ws.ownerApi, tag);
  await withSql((sql) => sql`update deals set last_activity_at = now() - interval '20 days' where id = ${deal.id}`); // ARRANGEMENT: the product has no way to back-date lastActivityAt
  const title = `Dotbox website ${tag}`;

  const { page, ctx } = await signIn(browser, rafi!.acct, false);
  await page.goto("/crm/deals");
  await expect(card(page, title)).toContainText("💤 20d idle");
  await card(page, title).click();
  const drawer = page.locator("aside").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  await expect(drawer.getByText("Last touched")).toContainText(`Last touched ${shortDate(new Date(Date.now() - 20 * 86_400_000))}`);
  await drawer.getByRole("button", { name: "📞 Call" }).click();
  const box = drawer.locator("form").filter({ has: page.getByRole("button", { name: /^Log (note|call|meeting|email)$/ }) }).locator("textarea");
  await expect(box).toHaveAttribute("placeholder", /Summary of the call/);
  await box.fill("Spoke with Mr. Kim, revised quote by Friday");
  const [res] = await Promise.all([page.waitForResponse(apiCall(`crm/notes/deal/${deal.id}`, "POST")), drawer.getByRole("button", { name: "Log call" }).click()]);
  expect(res.status()).toBe(201);
  expect(await res.json()).toMatchObject({ kind: "call", author: { id: rafi!.acct.id, name: "Rafi" } });

  const entry = drawer.getByRole("listitem").filter({ hasText: "Spoke with Mr. Kim, revised quote by Friday" });
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText("📞");
  await expect(entry).toContainText("Rafi");
  await expect(entry).toContainText(`${shortDate(new Date())} · just now`);
  await expect(entry.locator("img, [class*=avatar]").or(entry.getByText("R", { exact: true })).first()).toBeVisible(); // the avatar (initial or image)
  await expect(box).toHaveValue(""); // the textarea clears
  await expect(drawer.getByPlaceholder("Add a note…")).toBeVisible(); // and the kind is back to Note
  await expect(drawer.getByRole("button", { name: "Log note" })).toBeVisible();

  // the server did stamp the activity
  const after = await dealOf(ws.ownerApi, deal.id);
  expect(Date.now() - new Date(after.lastActivityAt).getTime()).toBeLessThan(60_000);
  // the page: card without 💤, drawer with 'Last touched <today>'
  await expect.soft(drawer.getByText("Last touched")).toContainText(`Last touched ${shortDate(new Date())}`);
  await drawer.getByRole("button", { name: "✕" }).first().click(); // the drawer's own close button (the notes' ✕ come later in the DOM)
  await expect.soft(card(page, title), "the card no longer shows the stale flag").not.toContainText("💤");
  // control: after a reload the page agrees with the server
  await page.reload();
  await expect(card(page, title)).toBeVisible();
  await expect(card(page, title)).not.toContainText("💤");
  await ctx.close();
});

test("TC-54-05 RBAC: author-or-admin rule for edit/delete", async ({ browser, baseline, uid, caseDrift }) => {
  caseDrift("'N2-like note by Rafi' is a third note N3 written by Rafi; 'Dotbox website' → 'Dotbox website <uid>'.");
  const tag = uid();
  const { sajol, rafi } = await crm(baseline.orgA.id, "CRM Notes RBAC Co", { sajol: true, rafi: true });
  const { deal } = await dotbox(sajol!.api, tag);
  const n1 = await addNote(sajol!.api, deal.id, `N1 by Sajol ${tag}`);
  const n2 = await addNote(rafi!.api, deal.id, `N2 by Rafi ${tag}`);
  const n3 = await addNote(rafi!.api, deal.id, `N3 by Rafi ${tag}`);

  // 1: Rafi's view of N1 has 📌 but no ✕ (control: his own N2 has both)
  const { page, ctx } = await signIn(browser, rafi!.acct);
  const drawer = await openDeal(page, deal.id, `Dotbox website ${tag}`);
  const item = (body: string) => drawer.getByRole("listitem").filter({ hasText: body });
  await expect(item(`N1 by Sajol ${tag}`)).toHaveCount(1);
  await item(`N1 by Sajol ${tag}`).hover();
  await expect(item(`N1 by Sajol ${tag}`).getByTitle("Pin", { exact: true })).toBeVisible();
  await expect(item(`N1 by Sajol ${tag}`).getByTitle("Delete", { exact: true })).toHaveCount(0);
  await item(`N2 by Rafi ${tag}`).hover();
  await expect(item(`N2 by Rafi ${tag}`).getByTitle("Delete", { exact: true })).toBeVisible();
  await ctx.close();

  // 2, 3: Rafi on Sajol's note
  const del = await rafi!.api.delete(`crm/notes/${n1.id}`);
  expect(del.status()).toBe(403);
  expect(await refusal(del)).toBe("Only the author can change this note");
  const patch = await rafi!.api.patch(`crm/notes/${n1.id}`, { data: { body: "x" } });
  expect(patch.status()).toBe(403);
  expect(await refusal(patch)).toBe("Only the author can change this note");
  expect((await notesOf(sajol!.api, deal.id)).find((n) => n.id === n1.id)?.body, "N1 unchanged").toBe(`N1 by Sajol ${tag}`);
  // 4: his own note
  const own = await rafi!.api.delete(`crm/notes/${n2.id}`);
  expect(own.status()).toBe(200);
  expect(await own.json()).toMatchObject({ id: n2.id, deleted: true });
  // 5: the admin override
  const admin = await sajol!.api.delete(`crm/notes/${n3.id}`);
  expect(admin.status()).toBe(200);
  expect((await notesOf(sajol!.api, deal.id)).map((n) => n.id)).toEqual([n1.id]);
});

test("TC-54-07 Tenant isolation: notes never cross organisations", async ({ baseline, uid, caseDrift, finding }) => {
  finding("POST /crm/notes/deal/<A's deal> from an org B user answers 201 and stores a note under org B for a deal that is not B's (NotesService.create never checks the entity belongs to the org): an orphan row, invisible to A. The case itself expects 404 and calls this an integrity defect.");
  caseDrift("two throwaway workspaces stand in for Org A and Org B; 'Zed' is the owner of B, named Zed. Org A's note author is its owner.");
  const tag = uid();
  const A = await workspace(baseline.orgA.id, "CRM Notes Tenant A", "Sakif");
  const B = await workspace(baseline.orgA.id, "CRM Notes Tenant B", "Zed");
  const { deal: d1 } = await dotbox(A.ownerApi, tag);
  const noteA = await addNote(A.ownerApi, d1.id, `A secret ${tag}`);
  await addNote(A.ownerApi, d1.id, `A second ${tag}`, "call");

  // 1: Zed reads nothing (control: A reads its two notes)
  expect((await notesOf(A.ownerApi, d1.id)).map((n) => n.body).sort()).toEqual([`A second ${tag}`, `A secret ${tag}`]);
  expect(await notesOf(B.ownerApi, d1.id)).toEqual([]);
  // 4: and cannot delete one
  const del = await B.ownerApi.delete(`crm/notes/${noteA.id}`);
  expect(del.status()).toBe(404);
  expect(await refusal(del)).toBe("Note not found");
  // 2: Zed writes under A's deal
  const leak = await B.ownerApi.post(`crm/notes/deal/${d1.id}`, { data: { body: "leak" } });
  expect.soft(leak.status(), "POST /crm/notes/deal/<A's deal> as Zed").toBe(404);
  // 3: A's notes are unchanged, whatever step 2 did
  const after = await notesOf(A.ownerApi, d1.id);
  expect(after.map((n) => n.body).sort()).toEqual([`A second ${tag}`, `A secret ${tag}`]);
  expect(after.map((n) => n.body)).not.toContain("leak");
});
