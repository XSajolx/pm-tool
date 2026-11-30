import { test, expect } from "../../src/fixtures.js";
import type { Page } from "@playwright/test";
import { json, project, signedIn, statusesOf, workspace } from "./helpers.js";

/** A control of the project record card (the wrapping <label>'s accessible name also carries the selected option, so find it by its caption). */
const detail = (page: Page, caption: string) => page.locator("label").filter({ has: page.locator("span", { hasText: new RegExp(`^${caption}$`) }) }).locator("select, input");
/** The header's status control (a select for a manager, a span for everyone else). */
const statusSelect = (page: Page) => page.locator("div.ml-auto.flex > select");

type ActivityBody = { entries: { entityType: string; entityId: string; action: string; changes: { field: string; from: unknown; to: unknown }[] }[] };

test("TC-25-01 Create a project with client and lead", async ({ browser, baseline, finding }) => {
  const ws = await workspace(baseline.orgA.id, "New Project Co");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const company = await json<{ id: string }>(await ws.ownerApi.post("crm/companies", { data: { name: "Dotbox" } }), "create company");

  const { page, ctx } = await signedIn(browser, sajol.acct);
  await page.goto("/projects");
  await page.getByRole("button", { name: "New project", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Riverside");
  await page.getByLabel("Client (CRM company)").selectOption({ label: "Dotbox" });
  await page.getByLabel("Project lead").selectOption({ label: "Rafi" });
  const created = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/projects" && r.request().method() === "POST");
  await page.getByRole("button", { name: "Create project" }).click();
  const res = await created;
  expect(res.status()).toBe(201);
  const proj = (await res.json()) as { id: string; spaceId: string };

  // "project page opens": the dialog closes; does the app navigate to the new project?
  await expect(page.getByRole("heading", { name: "New project" })).toHaveCount(0);
  const landed = new URL(page.url()).pathname;
  if (landed !== `/projects/${proj.id}`) {
    finding(`After Create the dialog closes but the app stays on ${landed} instead of opening /projects/${proj.id}: NewProjectDialog's create.onSuccess (ProjectsPage.tsx) only invalidates queries and calls onClose(), it never navigates. Every other clause below was checked from the project page opened by clicking the new card.`);
  }
  expect.soft(landed, "the new project's page is open after Create").toBe(`/projects/${proj.id}`);
  if (landed !== `/projects/${proj.id}`) await page.locator(`a[href="/projects/${proj.id}"]`).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${proj.id}$`));

  const header = page.getByRole("heading", { name: "Riverside" }).locator("..");
  const forLink = header.getByRole("link", { name: "for Dotbox" });
  await expect(forLink).toHaveAttribute("href", `/crm/companies/${company.id}`);
  await expect(header.getByTitle("Project lead")).toContainText("Rafi");

  // Space: statuses and the "Tasks" list; default stages; project channel; activity.
  const statuses = await statusesOf(ws.ownerApi, proj.spaceId);
  expect(statuses.map((s) => s.name)).toEqual(["To Do", "In Progress", "In Review", "Done"]);
  const full = await json<{ space: { lists: { name: string }[] } }>(await ws.ownerApi.get(`projects/${proj.id}`), "project");
  expect(full.space.lists.map((l) => l.name)).toEqual(["Tasks"]);
  const stages = await json<{ name: string }[]>(await ws.ownerApi.get(`projects/${proj.id}/stages`), "stages");
  expect(stages.map((s) => s.name)).toEqual(["Discovery", "Design", "Build", "QA", "Launch"]);
  await expect(page.getByTestId("project-activity")).toBeVisible();
  await expect(page.getByText("Discovery", { exact: true }).first()).toBeVisible(); // default stages on the page

  const list = await json<{ projectId: string | null; members: { id: string }[] }[]>(await sajol.api.get("chat/channels"), "channels");
  const ch = list.find((c) => c.projectId === proj.id);
  expect(ch, "a project channel exists").toBeTruthy();
  expect(ch!.members.map((m) => m.id).sort()).toEqual([sajol.acct.id, rafi.acct.id].sort());
  const activity = await json<ActivityBody>(await ws.ownerApi.get(`projects/${proj.id}/activity`), "activity");
  expect(activity.entries.some((e) => e.action === "project_created" && e.entityId === proj.id)).toBe(true);
  await ctx.close();
});

test("TC-25-03 Lead changes status and dates from the project page", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Lead Edits Co");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [], { leadId: rafi.acct.id });

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto(`/projects/${p.id}`);
  const patches: number[] = [];
  page.on("response", (r) => {
    if (new URL(r.url()).pathname === `/api/projects/${p.id}` && r.request().method() === "PATCH") patches.push(r.status());
  });
  const status = statusSelect(page);
  await expect(status).toHaveValue("active");
  await status.selectOption({ label: "On hold" });
  await expect(status).toHaveValue("on_hold");
  await expect(status).toHaveClass(/bg-amber-50/);
  await expect(status).toHaveClass(/text-amber-700/);
  await detail(page, "Start date").fill("2026-09-22");
  await detail(page, "Target date").fill("2026-12-15");
  await expect.poll(() => patches.length).toBe(3);
  expect(patches).toEqual([200, 200, 200]);

  await page.reload();
  await expect(detail(page, "Start date")).toHaveValue("2026-09-22");
  await expect(detail(page, "Target date")).toHaveValue("2026-12-15");
  await expect(statusSelect(page)).toHaveValue("on_hold");
  await ctx.close();

  const activity = await json<ActivityBody>(await ws.ownerApi.get(`projects/${p.id}/activity`), "activity");
  const updates = activity.entries.filter((e) => e.action === "project_updated" && e.entityId === p.id);
  const fields = updates.flatMap((e) => e.changes.map((c) => c.field));
  for (const f of ["status", "startDate", "endDate"]) expect(fields, `project_updated has a ${f} diff`).toContain(f);
  expect(updates.flatMap((e) => e.changes).find((c) => c.field === "status")).toMatchObject({ from: "active", to: "on_hold" });
});

test("TC-25-04 Contributor sees read-only record", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Read Only Co");
  const rafi = await ws.add("member", "Rafi");
  const harbour = await project(ws, "Harbour", [{ acct: rafi.acct }]);
  const mine = await project(ws, "Lead's own", [], { leadId: rafi.acct.id });

  // Positive control: on a project he leads, the same controls are live.
  const lead = await signedIn(browser, rafi.acct);
  await lead.page.goto(`/projects/${mine.id}`);
  await expect(statusSelect(lead.page)).toBeVisible();
  await expect(detail(lead.page, "Start date")).toBeEnabled();
  await lead.ctx.close();

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto(`/projects/${harbour.id}`);
  await expect(page.getByRole("heading", { name: "Harbour" })).toBeVisible();
  await expect(statusSelect(page), "status renders as a static pill, not a select").toHaveCount(0);
  await expect(page.locator("span.rounded-full", { hasText: /^Active$/ })).toBeVisible();
  for (const label of ["Client", "Project lead", "Start date", "Target date"]) await expect(detail(page, label), label).toBeDisabled();
  await ctx.close();

  const res = await rafi.api.patch(`projects/${harbour.id}`, { data: { status: "completed" } });
  expect(res.status()).toBe(403);
  expect(((await res.json()) as { message: string }).message).toBe("Only the project lead can do that");
  expect((await json<{ status: string }>(await ws.ownerApi.get(`projects/${harbour.id}`), "project")).status).toBe("active");
});

test("TC-25-05 Non-member cannot list or open the project", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Hidden Project Co");
  const rafi = await ws.add("member", "Rafi");
  const mine = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const delta = await project(ws, "Delta", []);

  const list = await json<{ id: string }[]>(await rafi.api.get("projects"), "projects");
  expect(list.map((p) => p.id)).toContain(mine.id); // positive control: his own project is listed
  expect(list.map((p) => p.id)).not.toContain(delta.id);

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto(`/projects/${delta.id}`);
  await expect(page.getByText("That project could not be found")).toBeVisible();
  await ctx.close();
  const res = await rafi.api.get(`projects/${delta.id}`);
  expect(res.status()).toBe(404);
  expect(((await res.json()) as { message: string }).message).toBe("Project not found");
});

test("TC-25-06 Only owner/admin can create, archive or trash", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Admin Only Co");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const p = await project(ws, "Riverside", [{ acct: nadia.acct, role: "viewer" }], { leadId: rafi.acct.id });

  for (const [who, api] of [["Rafi", rafi.api], ["Nadia", nadia.api]] as const) {
    for (const [label, res] of [
      ["POST /projects", await api.post("projects", { data: { name: `${who} project` } })],
      ["DELETE /projects/:id", await api.delete(`projects/${p.id}`)],
      ["POST /projects/:id/trash", await api.post(`projects/${p.id}/trash`)],
    ] as const) {
      expect(res.status(), `${who}: ${label}`).toBe(403);
    }
  }
  // Nothing happened: the project is active, untrashed, and no extra project exists.
  const after = await json<{ id: string; name: string; status: string; archivedAt: string | null }[]>(await ws.ownerApi.get("projects"), "projects");
  expect(after.map((x) => x.name)).toEqual(["Riverside"]);
  expect(after[0]).toMatchObject({ status: "active", archivedAt: null });

  // Rafi (a lead) has the status select but no Trash button; the admin has both.
  const lead = await signedIn(browser, rafi.acct);
  await lead.page.goto(`/projects/${p.id}`);
  await expect(statusSelect(lead.page)).toBeVisible();
  await expect(lead.page.getByRole("button", { name: "Move to trash" })).toHaveCount(0);
  await lead.ctx.close();
  const admin = await signedIn(browser, ws.owner);
  await admin.page.goto(`/projects/${p.id}`);
  await expect(admin.page.getByTestId("project-trash")).toBeVisible();
  await admin.ctx.close();
});

test("TC-25-08 Cross-org project is invisible", async ({ baseline }) => {
  const a = await workspace(baseline.orgA.id, "Tenant A Projects");
  const b = await workspace(baseline.orgA.id, "Tenant B Projects", "Olga");
  const pa = await project(a, "Riverside", []);

  for (const [label, res] of [
    ["GET /projects/:id", await b.ownerApi.get(`projects/${pa.id}`)],
    ["PATCH /projects/:id", await b.ownerApi.patch(`projects/${pa.id}`, { data: { name: "hijacked" } })],
    ["GET /projects/:id/members", await b.ownerApi.get(`projects/${pa.id}/members`)],
  ] as const) {
    expect(res.status(), label).toBe(404);
    expect(((await res.json()) as { message: string }).message, `${label} message`).toBe("Project not found");
  }
  const create = await b.ownerApi.post("projects", { data: { name: "planted", spaceId: pa.spaceId } });
  expect(create.status()).toBe(400);
  expect(((await create.json()) as { message: string }).message).toBe("Space not found in this organization");

  const after = await json<{ name: string }[]>(await a.ownerApi.get("projects"), "org A projects");
  expect(after.map((x) => x.name)).toEqual(["Riverside"]);
  expect(await json<{ name: string }[]>(await b.ownerApi.get("projects"), "org B projects")).toEqual([]);
});
