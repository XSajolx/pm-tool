import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ADMIN_OWNER, ctxFor, getBytes, json, makeTask, mkCompany, project, signedIn, workspace } from "./helpers.js";

type Linked = { id: string; entityType: string; entityId: string; provider: string; url: string; name: string; mimeType: string | null; lastCheckedAt: string | null; lastModifiedAt: string | null; addedBy: { id: string; name: string } | null };
const linksOf = async (api: APIRequestContext, entityType: string, entityId: string) => json<Linked[]>(await api.get(`linked-files?entityType=${entityType}&entityId=${entityId}`), "linked files");
const MESSAGE_403_ROLE = "Requires role: owner or admin or member";

test("TC-124-01 Link a Google Drive file on a task with Drive connected", async ({ browser, baseline, uid, caseDrift, blocked }) => {
  caseDrift("a throwaway workspace: member 'Rafi' is a contributor on 'Riverside'; the task stands in for T-42; the button that saves the link is labelled 'Link', not 'Save'.");
  const tag = uid();
  const ws = await workspace(baseline.orgA.id, `Drive Link Co ${tag}`, "Sakif");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, `Riverside ${tag}`, [{ acct: rafi.acct }]);
  const task = await makeTask(ws.ownerApi, p.listId, `Brief the client ${tag}`);
  const fileId = `1A${tag}XyZ0123456789abcdefghijklmn`;
  const url = `https://drive.google.com/file/d/${fileId}/view`;

  // Drive is NOT connected on this stack (no GOOGLE_CLIENT_ID), so the link is stored as given; everything local is checked first
  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto(`/l/${p.listId}?task=${task.id}`);
  const panel = page.getByTestId("linked-files-task");
  await expect(panel.getByText("No linked files.")).toBeVisible();
  await panel.getByRole("button", { name: "+ Link a file" }).click();
  await panel.getByPlaceholder("Paste a Drive or Dropbox link…").fill(url);
  const posted = page.waitForResponse((r) => r.url().endsWith("/api/linked-files") && r.request().method() === "POST");
  await panel.getByRole("button", { name: "Link", exact: true }).click();
  const res = await posted;
  expect(res.status()).toBe(201);
  const body = (await res.json()) as Linked[];
  expect(body).toHaveLength(1);
  expect(body[0]).toMatchObject({ entityType: "task", entityId: task.id, provider: "google_drive", url, addedBy: { id: rafi.acct.id, name: "Rafi" } });
  // the externalId is parsed from the URL locally
  expect(((await linksOf(rafi.api, "task", task.id))[0] as unknown as { id: string }).id).toBe(body[0]!.id);
  const row = panel.getByRole("listitem");
  await expect(row).toHaveCount(1);
  await expect(row.getByTitle("Google Drive")).toBeVisible();
  const anchor = row.getByRole("link");
  await expect(anchor).toHaveAttribute("href", url);
  await expect(anchor).toHaveAttribute("target", "_blank");
  await expect(anchor).toHaveAttribute("rel", "noreferrer");
  await ctx.close();
  // the externalId is in the stored row (the list shape does not include it): a second read through the API with the file id in the URL is the check that the parse is local
  const second = await json<Linked[]>(await rafi.api.post("linked-files", { data: { entityType: "task", entityId: task.id, url: `https://docs.google.com/document/d/${fileId}/edit`, name: "Same id by another URL" } }), "second link");
  expect(second).toHaveLength(2);
  expect(second.every((f) => f.provider === "google_drive")).toBe(true);
  // role gate and tenancy are covered by rows 124-08 and 124-10; a non-member cannot add
  const guest = await ws.add("guest", "Nadia");
  const refusal = await guest.api.post("linked-files", { data: { entityType: "task", entityId: task.id, url } });
  expect(refusal.status()).toBe(403);
  expect((await linksOf(rafi.api, "task", task.id)).length, "the refusal changed nothing").toBe(2);

  blocked(`third-party-oauth: Google Drive is not connected on this stack (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not set, so no Drive row can hold a usable token), and the clauses 'name "Brief.pdf"', 'mimeType "application/pdf"', 'lastCheckedAt set' and 'modified date' all come from a live GET to googleapis.com/drive/v3/files/<id> with the account's token, which this suite must not call. Checked locally before this point: POST /api/linked-files answers 201 with the list, provider "google_drive" and the Drive URL kept, the row shows the Drive icon and a link with target=_blank rel=noreferrer opening the Drive URL, a second Drive URL form (docs.google.com) is recognised, a guest is refused 403 with nothing stored. Observed without a connection: mimeType ${JSON.stringify(body[0]!.mimeType)}, lastCheckedAt ${JSON.stringify(body[0]!.lastCheckedAt)}, name "${body[0]!.name}" (the host name, since no name was typed).`);
});

test("TC-124-05 Non-http schemes are rejected so no javascript: anchor can be rendered", async ({ browser, baseline, uid, finding }) => {
  finding("POST /api/linked-files accepts javascript: and data: URLs and stores them; parseFileUrl keeps any scheme the URL constructor parses (provider 'link') and the task panel renders <a href={url}> for them. The case's observed-in-code warning is confirmed; expected 400 and nothing stored.");
  const tag = uid();
  const ws = await workspace(baseline.orgA.id, `Link Scheme Co ${tag}`, "Sakif");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, `Riverside ${tag}`, [{ acct: rafi.acct }]);
  const task = await makeTask(ws.ownerApi, p.listId, `Scheme task ${tag}`);
  const bad = [
    { url: "javascript:alert(document.cookie)", name: `Click me ${tag}` },
    { url: "data:text/html,<script>alert(1)</script>", name: `Data link ${tag}` },
  ];

  // positive control: a normal https link is accepted and rendered as an anchor
  const okName = `Normal link ${tag}`;
  const okUrl = `https://example.com/spec-${tag}`;
  expect((await rafi.api.post("linked-files", { data: { entityType: "task", entityId: task.id, url: okUrl, name: okName } })).status()).toBe(201);

  // 1 and 2
  for (const b of bad) {
    const res = await rafi.api.post("linked-files", { data: { entityType: "task", entityId: task.id, url: b.url, name: b.name } });
    expect.soft(res.status(), `POST ${b.url.slice(0, 20)}…`).toBe(400);
  }
  // nothing stored
  const stored = await linksOf(rafi.api, "task", task.id);
  expect.soft(stored.map((f) => f.name).sort(), "only the control link is stored").toEqual([okName]);

  // 3: the task panel
  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto(`/l/${p.listId}?task=${task.id}`);
  const panel = page.getByTestId("linked-files-task");
  await expect(panel.getByRole("link", { name: okName })).toHaveAttribute("href", okUrl);
  for (const b of bad) {
    // looked up by text and never clicked
    await expect.soft(panel.getByText(b.name, { exact: true }), `"${b.name}" must not be on the panel`).toHaveCount(0);
  }
  const hrefs = await panel.getByRole("link").evaluateAll((els) => els.map((e) => (e as HTMLAnchorElement).getAttribute("href") ?? ""));
  expect.soft(hrefs.filter((h) => /^(javascript|data):/i.test(h)), "no javascript:/data: anchor is rendered").toEqual([]);
  await ctx.close();
});

test("TC-124-08 Guest role cannot add, refresh or unlink", async ({ browser, baseline, uid, caseDrift, finding }) => {
  finding("The API refuses the guest (403 on add, refresh and unlink) and allows the read, but the task panel shows the guest '+ Link a file', ↻ and ×: no caller passes canEdit to <LinkedFiles> (TaskDetail.tsx:200 and the project, company, contact and doc pages), so it is always true. The case expects them hidden when the viewer cannot edit.");
  caseDrift("a throwaway workspace: guest 'Nadia' is a viewer on 'Riverside'; the task stands in for T-42, and the linked file is a Drive link added by the owner. Refresh is probed with a Drive link: a member's refresh answers 400 'Connect the provider…' (Drive is not connected), which proves the role gate passes, while the guest gets 403 first.");
  const tag = uid();
  const ws = await workspace(baseline.orgA.id, `Link Guest Co ${tag}`, "Sakif");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const p = await project(ws, `Riverside ${tag}`, [{ acct: rafi.acct }, { acct: nadia.acct, role: "viewer" }]);
  const task = await makeTask(ws.ownerApi, p.listId, `Guest link task ${tag}`);
  const url = `https://drive.google.com/file/d/${tag}FileId0123456789/view`;
  const made = await json<Linked[]>(await ws.ownerApi.post("linked-files", { data: { entityType: "task", entityId: task.id, url, name: `Spec ${tag}` } }), "link");
  const link = made[0]!;

  // controls: a member can add, refresh (gate passes) and unlink
  const control = await rafi.api.post("linked-files", { data: { entityType: "task", entityId: task.id, url: `https://example.com/control-${tag}`, name: `Control ${tag}` } });
  expect(control.status()).toBe(201);
  const controlRows = (await control.json()) as Linked[];
  const controlId = controlRows.find((f) => f.name === `Control ${tag}`)!.id;
  expect((await rafi.api.post(`linked-files/${link.id}/refresh`)).status(), "member refresh passes the gate (400: Drive is not connected)").toBe(400);
  expect((await rafi.api.delete(`linked-files/${controlId}`)).status()).toBe(200);

  // 1: the guest can read
  const read = await nadia.api.get(`linked-files?entityType=task&entityId=${task.id}`);
  expect(read.status()).toBe(200);
  expect(((await read.json()) as Linked[]).map((f) => f.id)).toEqual([link.id]);
  // 2-4: the guest cannot write
  const add = await nadia.api.post("linked-files", { data: { entityType: "task", entityId: task.id, url: `https://example.com/guest-${tag}`, name: `Guest ${tag}` } });
  expect(add.status()).toBe(403);
  expect(((await add.json()) as { message: string }).message).toBe(MESSAGE_403_ROLE);
  const refresh = await nadia.api.post(`linked-files/${link.id}/refresh`);
  expect(refresh.status()).toBe(403);
  const del = await nadia.api.delete(`linked-files/${link.id}`);
  expect(del.status()).toBe(403);
  // read-back: the file is untouched
  const after = await linksOf(ws.ownerApi, "task", task.id);
  expect(after).toHaveLength(1);
  expect(after[0]).toMatchObject({ id: link.id, name: `Spec ${tag}`, url, lastCheckedAt: link.lastCheckedAt, lastModifiedAt: link.lastModifiedAt });

  // UI: the guest sees the file but none of the controls; the member (control) sees them
  const g = await signedIn(browser, nadia.acct);
  await g.page.goto(`/l/${p.listId}?task=${task.id}`);
  const gp = g.page.getByTestId("linked-files-task");
  await expect(gp.getByRole("link", { name: `Spec ${tag}` })).toBeVisible();
  await expect.soft(gp.getByRole("button", { name: "+ Link a file" })).toHaveCount(0);
  await expect.soft(gp.getByRole("button", { name: "↻" })).toHaveCount(0);
  await expect.soft(gp.getByRole("button", { name: "×" })).toHaveCount(0);
  await g.ctx.close();
  const m = await signedIn(browser, rafi.acct);
  await m.page.goto(`/l/${p.listId}?task=${task.id}`);
  const mp = m.page.getByTestId("linked-files-task");
  await expect(mp.getByRole("button", { name: "+ Link a file" })).toBeVisible();
  await expect(mp.getByRole("button", { name: "↻" })).toBeVisible();
  await expect(mp.getByRole("button", { name: "×" })).toBeVisible();
  await m.ctx.close();
});

test("TC-124-10 Cross-organisation ids are rejected", async ({ baseline, uid, caseDrift, finding }) => {
  caseDrift("org A and org B are two throwaway workspaces ('Rafi' is a member of A; 'Omar' owns B, with a task, a linked file and a company).");
  finding("Step 4: POST /api/linked-files with entityType 'company' and org B's company id answers success and stores a row under org A pointing at org B's company id; the controller guards only 'task' and 'project' entities (linked-files.controller.ts guard()). The case expects 404; the case itself rates this P2.");
  const tag = uid();
  const a = await workspace(baseline.orgA.id, `Link Tenant A ${tag}`, "Sakif");
  const rafi = await a.add("member", "Rafi");
  const pa = await project(a, `A project ${tag}`, [{ acct: rafi.acct }]);
  const taskA = await makeTask(a.ownerApi, pa.listId, `A task ${tag}`);
  const b = await workspace(baseline.orgA.id, `Link Tenant B ${tag}`, "Omar");
  const pb = await project(b, `B project ${tag}`);
  const taskB = await makeTask(b.ownerApi, pb.listId, `B task ${tag}`);
  const companyB = await mkCompany(b.ownerApi, `B company ${tag}`);
  const linkB = (await json<Linked[]>(await b.ownerApi.post("linked-files", { data: { entityType: "task", entityId: taskB.id, url: `https://example.com/b-${tag}`, name: `B file ${tag}` } }), "B link"))[0]!;
  const companyLinkB = (await json<Linked[]>(await b.ownerApi.post("linked-files", { data: { entityType: "company", entityId: companyB.id, url: `https://example.com/bc-${tag}`, name: `B company file ${tag}` } }), "B company link"))[0]!;
  void ctxFor; void getBytes; void MESSAGE_403_ADMIN_OWNER;

  // controls: A's member reads A's own task links; B's owner reads B's
  expect((await rafi.api.get(`linked-files?entityType=task&entityId=${taskA.id}`)).status()).toBe(200);
  expect((await linksOf(b.ownerApi, "task", taskB.id)).map((f) => f.id)).toEqual([linkB.id]);

  // 1-3
  const read = await rafi.api.get(`linked-files?entityType=task&entityId=${taskB.id}`);
  expect(read.status()).toBe(404);
  const refresh = await rafi.api.post(`linked-files/${linkB.id}/refresh`);
  expect(refresh.status()).toBe(404);
  expect(((await refresh.json()) as { message: string }).message).toBe("Linked file not found");
  const del = await rafi.api.delete(`linked-files/${linkB.id}`);
  expect(del.status()).toBe(404);
  // read-back: B's file is still there and unchanged
  expect(await linksOf(b.ownerApi, "task", taskB.id)).toMatchObject([{ id: linkB.id, name: `B file ${tag}`, url: `https://example.com/b-${tag}` }]);

  // 4
  const company = await rafi.api.post("linked-files", { data: { entityType: "company", entityId: companyB.id, url: `https://example.com/x-${tag}` } });
  expect.soft(company.status(), "POST a link on another organisation's company").toBe(404);
  // read-back: nothing may have been stored for B's company in A (and B's own rows are unchanged)
  const strayInA = await rafi.api.get(`linked-files?entityType=company&entityId=${companyB.id}`);
  expect.soft(strayInA.status()).toBe(200);
  expect.soft(((await strayInA.json()) as Linked[]).length, "org A holds no row pointing at B's company").toBe(0);
  expect(await linksOf(b.ownerApi, "company", companyB.id)).toMatchObject([{ id: companyLinkB.id, name: `B company file ${tag}` }]);
});
