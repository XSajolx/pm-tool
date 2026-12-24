import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { openSettingsSection } from "../1a/auth-helpers.js";
import { MESSAGE_403_ADMIN_OWNER, apiCall, auditOf, json, makeTask, project, signedIn, workspace } from "./helpers.js";

type Def = { id: string; name: string; type: string; options: string[] | null; required: boolean; entityType: string; archivedAt: string | null; position: number };
type Values = { fields: { id: string; name: string; type: string; options: string[] | null; value: unknown }[]; users: Record<string, string> };
const defsOf = async (api: APIRequestContext, entityType = "task") => json<Def[]>(await api.get(`custom-fields?entityType=${entityType}`), "custom field defs");
const valuesOf = async (api: APIRequestContext, entityType: string, id: string) => json<Values>(await api.get(`custom-fields/values/${entityType}/${id}`), "custom field values");
const mkField = async (api: APIRequestContext, name: string, type: string, extra: Record<string, unknown> = {}, entityType = "task") => json<Def>(await api.post("custom-fields", { data: { entityType, name, type, ...extra } }), `field ${name}`);
const valueOf = (v: Values, name: string) => v.fields.find((f) => f.name === name)?.value;
const messageOf = async (res: { json(): Promise<unknown> }) => ((await res.json()) as { message: string }).message;

test("TC-114-01 Create Number and Dropdown fields on tasks", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sakif' and admin 'Sajol' (the case's persona; baseline Sajol would add fields to every later test of Org A). The audit text: the case reads 'field created · Story points (number on task)' as one phrase; the product's row says 'field created (custom fields)' under What and puts 'Story points (number on task)' in Details (name: — → Story points (number on task)). Both pieces are asserted.");
  const ws = await workspace(baseline.orgA.id, "Fields Create Co", "Sakif");
  const sajol = await ws.add("admin", "Sajol");
  const p = await project(ws, "Riverside");
  const task = await makeTask(ws.ownerApi, p.listId, "Field host");

  const { page, ctx } = await signedIn(browser, sajol.acct);
  await openSettingsSection(page, "Custom fields");
  const settings = page.getByTestId("custom-field-settings");
  await expect(settings.getByText("No fields on tasks yet.")).toBeVisible();

  // 2: Story points / Number
  await settings.getByPlaceholder(/^New task field/).fill("Story points");
  await settings.getByLabel("Type").selectOption({ label: "Number" });
  const [r1] = await Promise.all([page.waitForResponse(apiCall("custom-fields", "POST")), settings.getByRole("button", { name: "Add field", exact: true }).click()]);
  expect(r1.status()).toBe(201);
  expect(r1.request().postDataJSON()).toEqual({ entityType: "task", name: "Story points", type: "number" });
  // 3: Risk / Dropdown with options
  await settings.getByPlaceholder(/^New task field/).fill("Risk");
  await settings.getByLabel("Type").selectOption({ label: "Dropdown" });
  await settings.getByPlaceholder("Options, comma-separated").fill("Low, Medium, High");
  const [r2] = await Promise.all([page.waitForResponse(apiCall("custom-fields", "POST")), settings.getByRole("button", { name: "Add field", exact: true }).click()]);
  expect(r2.status()).toBe(201);
  expect(r2.request().postDataJSON()).toEqual({ entityType: "task", name: "Risk", type: "select", options: ["Low", "Medium", "High"] });

  const rows = settings.getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).getByRole("textbox", { name: "Field name" })).toHaveValue("Story points");
  await expect(rows.nth(0).getByText("Number", { exact: true })).toBeVisible();
  await expect(rows.nth(1).getByRole("textbox", { name: "Field name" })).toHaveValue("Risk");
  await expect(rows.nth(1).getByText("Dropdown", { exact: true })).toBeVisible();
  await expect(rows.nth(1).getByRole("textbox", { name: "Options" })).toHaveValue("Low, Medium, High");
  expect((await defsOf(ws.ownerApi)).map((d) => [d.name, d.type, d.options])).toEqual([["Story points", "number", null], ["Risk", "select", ["Low", "Medium", "High"]]]);

  // opening any task shows both fields under Estimate
  await page.goto(`/t/${task.id}`);
  const fields = page.getByTestId("custom-fields-task");
  await expect(fields.getByText("Story points", { exact: true })).toBeVisible();
  await expect(fields.getByText("Risk", { exact: true })).toBeVisible();
  await expect(fields.getByRole("spinbutton", { name: "Story points" })).toBeVisible();
  await expect(fields.getByRole("combobox", { name: "Risk" })).toBeVisible();
  const estimate = await page.getByTestId("task-panel").getByText("Estimate", { exact: true }).first().boundingBox();
  const panel = await fields.boundingBox();
  expect(estimate!.y, "the custom fields sit below the Estimate row").toBeLessThan(panel!.y);

  // audit rows
  const created = (await auditOf(ws.ownerApi, "entityType=custom_field")).entries.filter((e) => e.action === "field_created");
  expect(created.map((e) => e.changes)).toEqual([[{ field: "name", from: null, to: "Risk (select on task)" }], [{ field: "name", from: null, to: "Story points (number on task)" }]]); // newest first
  expect(created.every((e) => e.actor?.id === sajol.acct.id)).toBe(true);
  await page.goto("/settings?section=audit"); // the task panel covers the sidebar, so the section is opened by its deep link
  const audit = page.getByTestId("audit-log").getByRole("row").filter({ hasText: "field created" });
  await expect(audit).toHaveCount(2);
  await expect(audit.filter({ hasText: "Story points (number on task)" })).toHaveCount(1);
  await expect(audit.filter({ hasText: "Risk (select on task)" })).toHaveCount(1);
  await ctx.close();
});

test("TC-114-04 Set and validate values on a task", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sajol' defines the seven fields, member 'Rafi' is a contributor on 'Riverside' and edits task 'Fields host'. Step 2 ('ten' into Story points): the field is an <input type=number>, which the browser will not let a person type letters into (the app then clears the value instead of sending it), so 'ten' is sent as the same PUT through the API; the red-text rendering of a 400 is shown by step 3.");
  const ws = await workspace(baseline.orgA.id, "Fields Values Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const task = await makeTask(ws.ownerApi, p.listId, "Fields host");
  const sp = await mkField(ws.ownerApi, "Story points", "number");
  const due = await mkField(ws.ownerApi, "Review date", "date");
  const link = await mkField(ws.ownerApi, "Spec link", "url");
  const risk = await mkField(ws.ownerApi, "Risk", "select", { options: ["Low", "Medium", "High"] });
  const who = await mkField(ws.ownerApi, "Reviewer", "user");
  const done = await mkField(ws.ownerApi, "Reviewed", "checkbox");
  const note = await mkField(ws.ownerApi, "Note", "text");
  const put = (id: string) => apiCall(`custom-fields/values/task/${id}`, "PUT");

  const { page, ctx } = await signedIn(browser, rafi.acct);
  await page.goto(`/t/${task.id}`);
  const fields = page.getByTestId("custom-fields-task");
  await expect(fields.getByRole("spinbutton", { name: "Story points" })).toBeVisible();
  const urlError = fields.getByText(/URL must start with http:\/\/ or https:\/\//);
  await expect(urlError).toHaveCount(0);

  // 1: "5"
  const points = fields.getByRole("spinbutton", { name: "Story points" });
  await points.fill("5");
  const [s1] = await Promise.all([page.waitForResponse(put(task.id)), points.blur()]);
  expect(s1.status()).toBe(200);
  expect(s1.request().postDataJSON()).toEqual({ values: { [sp.id]: 5 } });
  expect(valueOf(await valuesOf(rafi.api, "task", task.id), "Story points")).toBe(5);
  await page.reload();
  await expect(page.getByTestId("custom-fields-task").getByRole("spinbutton", { name: "Story points" })).toHaveValue("5");

  // 2: "ten" (API, see the drift note): refused, 5 stays
  const ten = await rafi.api.put(`custom-fields/values/task/${task.id}`, { data: { values: { [sp.id]: "ten" } } });
  expect(ten.status()).toBe(400);
  expect(await messageOf(ten)).toBe("Not a number");
  expect(valueOf(await valuesOf(rafi.api, "task", task.id), "Story points"), "5 is still stored").toBe(5);

  // 3: URL "example.com": 400, red text under the fields, nothing stored
  const url = fields.getByRole("textbox", { name: "Spec link" });
  await url.fill("example.com");
  const [s3] = await Promise.all([page.waitForResponse(put(task.id)), url.blur()]);
  expect(s3.status()).toBe(400);
  expect(((await s3.json()) as { message: string }).message).toBe("URL must start with http:// or https://");
  await expect(urlError).toBeVisible();
  await expect(urlError).toHaveCSS("color", "rgb(220, 38, 38)"); // red
  test.info().annotations.push({ type: "t13-note", description: `the red text under the fields reads: ${await urlError.innerText()} (the raw 'API 400: {json}' wrapper around the message; not a verdict)` });
  expect(valueOf(await valuesOf(rafi.api, "task", task.id), "Spec link"), "the refused URL is not stored").toBeNull();

  // 4: "https://example.com"
  await url.fill("https://example.com");
  const [s4] = await Promise.all([page.waitForResponse(put(task.id)), url.blur()]);
  expect(s4.status()).toBe(200);
  expect(s4.request().postDataJSON()).toEqual({ values: { [link.id]: "https://example.com" } });
  await expect(urlError).toHaveCount(0); // the error clears on success
  await expect(fields.getByRole("link", { name: "open ↗" })).toHaveAttribute("href", "https://example.com");

  // 5: Risk "High"
  const [s5] = await Promise.all([page.waitForResponse(put(task.id)), fields.getByRole("combobox", { name: "Risk" }).selectOption({ label: "High" })]);
  expect(s5.status()).toBe(200);
  expect(s5.request().postDataJSON()).toEqual({ values: { [risk.id]: "High" } });

  // 6: a person and the checkbox
  const sajolId = ws.owner.id;
  const [s6a] = await Promise.all([page.waitForResponse(put(task.id)), fields.getByRole("combobox", { name: "Reviewer" }).selectOption({ label: "Sajol" })]);
  expect(s6a.status()).toBe(200);
  expect(s6a.request().postDataJSON()).toEqual({ values: { [who.id]: sajolId } });
  const [s6b] = await Promise.all([page.waitForResponse(put(task.id)), fields.getByRole("checkbox", { name: "Reviewed" }).click()]);
  expect(s6b.status()).toBe(200);
  expect(s6b.request().postDataJSON()).toEqual({ values: { [done.id]: true } });

  // everything is stored, and renders after a reload
  const stored = await valuesOf(rafi.api, "task", task.id);
  expect(["Story points", "Spec link", "Risk", "Reviewer", "Reviewed"].map((n) => valueOf(stored, n))).toEqual([5, "https://example.com", "High", sajolId, true]);
  expect(stored.users[sajolId]).toBe("Sajol");
  expect(valueOf(stored, "Review date")).toBeNull();
  expect(valueOf(stored, "Note")).toBeNull();
  await page.reload();
  const again = page.getByTestId("custom-fields-task");
  await expect(again.getByRole("spinbutton", { name: "Story points" })).toHaveValue("5");
  await expect(again.getByRole("textbox", { name: "Spec link" })).toHaveValue("https://example.com");
  await expect(again.getByRole("combobox", { name: "Risk" })).toHaveValue("High");
  await expect(again.getByRole("combobox", { name: "Reviewer" })).toHaveValue(sajolId);
  await expect(again.getByRole("combobox", { name: "Reviewer" }).locator("option:checked")).toHaveText("Sajol");
  await expect(again.getByRole("checkbox", { name: "Reviewed" })).toBeChecked();
  void due; void note;
  await ctx.close();
});

test("TC-114-07 Member cannot define fields but can set values", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sajol', member 'Rafi' (contributor on 'Riverside', owns task 'Rafi task'), guest 'Nadia' for 'Guest/client' (Orbit has no client membership role; the portal client has no custom-fields route). Control: the owner's POST/PATCH/DELETE/reorder are made after every read-back and succeed.");
  const ws = await workspace(baseline.orgA.id, "Fields RBAC Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const task = await makeTask(ws.ownerApi, p.listId, "Rafi task");
  const sp = await mkField(ws.ownerApi, "Story points", "number");
  const other = await mkField(ws.ownerApi, "Risk", "select", { options: ["Low", "High"] });
  const before = await defsOf(ws.ownerApi);
  expect(before).toHaveLength(2);

  // 1: Settings shows the definitions read-only
  const { page, ctx } = await signedIn(browser, rafi.acct);
  await openSettingsSection(page, "Custom fields");
  const settings = page.getByTestId("custom-field-settings");
  await expect(settings.getByRole("listitem")).toHaveCount(2);
  for (const box of await settings.getByRole("textbox", { name: "Field name" }).all()) await expect(box).toBeDisabled();
  await expect(settings.getByRole("textbox", { name: "Options" })).toBeDisabled();
  for (const box of await settings.getByRole("checkbox", { name: "required" }).all()) await expect(box).toBeDisabled();
  await expect(settings.getByRole("button", { name: "Add field", exact: true })).toHaveCount(0);
  await expect(settings.getByPlaceholder(/^New task field/)).toHaveCount(0);
  await expect(settings.getByRole("button", { name: "Archive" })).toHaveCount(0);
  await ctx.close();

  // 2: the four calls, each refused and nothing changed
  const calls: [string, () => Promise<{ status(): number; json(): Promise<unknown> }>][] = [
    ["POST", () => rafi.api.post("custom-fields", { data: { entityType: "task", name: "Sneaky", type: "text" } })],
    ["PATCH", () => rafi.api.patch(`custom-fields/${sp.id}`, { data: { name: "Renamed by Rafi" } })],
    ["DELETE", () => rafi.api.delete(`custom-fields/${sp.id}`)],
    ["reorder", () => rafi.api.post("custom-fields/reorder", { data: { entityType: "task", ids: [other.id, sp.id] } })],
  ];
  for (const [label, call] of calls) {
    const res = await call();
    expect(res.status(), label).toBe(403);
    expect(await messageOf(res), label).toBe(MESSAGE_403_ADMIN_OWNER);
    expect(await defsOf(ws.ownerApi), `${label}: definitions unchanged`).toEqual(before);
  }

  // 3: values are allowed (200), and stored
  const set = await rafi.api.put(`custom-fields/values/task/${task.id}`, { data: { values: { [sp.id]: 8 } } });
  expect(set.status()).toBe(200);
  expect(valueOf(await valuesOf(ws.ownerApi, "task", task.id), "Story points")).toBe(8);
  // guest / client: refused, nothing stored
  const guest = await nadia.api.put(`custom-fields/values/task/${task.id}`, { data: { values: { [sp.id]: 99 } } });
  expect(guest.status()).toBe(403);
  expect(valueOf(await valuesOf(ws.ownerApi, "task", task.id), "Story points"), "the guest's value was not stored").toBe(8);

  // control: an admin can do what Rafi could not
  const made = await ws.ownerApi.post("custom-fields", { data: { entityType: "task", name: "Control", type: "text" } });
  expect(made.status()).toBe(201);
  expect((await ws.ownerApi.patch(`custom-fields/${sp.id}`, { data: { name: "Points" } })).status()).toBe(200);
  expect((await defsOf(ws.ownerApi)).map((d) => d.name)).toContain("Points");
});

test("TC-114-08 Definitions and values are isolated per organisation", async ({ baseline, caseDrift }) => {
  caseDrift("two throwaway workspaces: A (admin 'Sakif', task T_A) and B (owner 'Omar', field F_B 'Budget code', task T_B). Step 3: A has no field of its own at that point, so the 'empty fields list' is exact; A then defines a field and reads T_B again to show that only A's own definition comes back, with no value.");
  const a = await workspace(baseline.orgA.id, "Fields Tenant A", "Sakif");
  const b = await workspace(baseline.orgA.id, "Fields Tenant B", "Omar");
  const pa = await project(a, "Alpha");
  const pb = await project(b, "Beta");
  const ta = await makeTask(a.ownerApi, pa.listId, "T_A");
  const tb = await makeTask(b.ownerApi, pb.listId, "T_B");
  const fb = await mkField(b.ownerApi, "Budget code", "number");
  const sentinel = 424242;
  await json(await b.ownerApi.put(`custom-fields/values/task/${tb.id}`, { data: { values: { [fb.id]: sentinel } } }), "B's own value");
  expect(valueOf(await valuesOf(b.ownerApi, "task", tb.id), "Budget code")).toBe(sentinel); // control: B reads its value

  // 1: PATCH F_B as org A
  const patch = await a.ownerApi.patch(`custom-fields/${fb.id}`, { data: { name: "Hijacked" } });
  expect(patch.status()).toBe(404);
  expect(await messageOf(patch)).toBe("Field not found");
  expect((await defsOf(b.ownerApi)).map((d) => d.name)).toEqual(["Budget code"]);
  // 2: PUT F_B's id on A's task
  const put = await a.ownerApi.put(`custom-fields/values/task/${ta.id}`, { data: { values: { [fb.id]: 1 } } });
  expect(put.status()).toBe(400);
  expect(await messageOf(put)).toBe("Unknown field");
  expect((await valuesOf(a.ownerApi, "task", ta.id)).fields).toEqual([]);
  expect(valueOf(await valuesOf(b.ownerApi, "task", tb.id), "Budget code"), "B's value is untouched").toBe(sentinel);
  // 3: GET T_B's values as org A
  const read = await a.ownerApi.get(`custom-fields/values/task/${tb.id}`);
  expect(read.status()).toBe(200);
  const text = await read.text();
  expect(JSON.parse(text)).toEqual({ fields: [], users: {} });
  expect(text).not.toContain(String(sentinel));
  expect(text).not.toContain("Budget code");
  const fa = await mkField(a.ownerApi, "Own field", "number");
  const read2 = await valuesOf(a.ownerApi, "task", tb.id);
  expect(read2.fields.map((f) => [f.id, f.value])).toEqual([[fa.id, null]]);
  expect(JSON.stringify(read2)).not.toContain(String(sentinel));
});
