import type { Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_ROLE, apiCall, json, messagesOf, mkChannel, openChannel, project, refusal, say, signedIn, workspace } from "./helpers.js";
import { statusesOf } from "../1b/helpers.js";

const FIRST_LINE = "Can we fix the login bug before Friday?";
const BODY = `${FIRST_LINE}\nIt blocks QA.`;
/** The message row that holds the multi-line body (the body is matched by its first line). */
const rowOf = (page: Page, first: string) => page.getByText(first).first().locator("xpath=ancestor::div[contains(@class,'group')][1]");
const listsOf = async (api: import("@playwright/test").APIRequestContext, listId: string) => json<{ id: string; title: string }[]>(await api.get(`tasks?listId=${listId}`), "tasks of list");

test("TC-47-01 Create a task from a message with pre-fill and back-link chip", async ({ browser, baseline, caseDrift, finding }) => {
  finding("a task created from a chat message has reference null and status null: nothing in the product assigns task references (tasks.reference is only filled by imports), and createTask sets no statusId for a top-level task, so the chip reads \"✓ <title>\" with no pill where the case expects \"✓ RIV-nn <title>\" and, after the reload, a status pill (To do). apps/api/src/modules/tasks/tasks.service.ts create() never sets reference; the chip (ChatPage.tsx MessageRow) renders it only when present.");
  caseDrift("a throwaway workspace: owner 'Sajol' (the case's admin Sajol is a workspace owner here), member 'Rafi', channel `design`, project 'Riverside' (Rafi on the team) with an extra list 'Sprint 3' made through the API. The picker offers 'Riverside › Sprint 3'. The task reference prefix is whatever the product assigns.");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Task From Msg Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }]);
  const sprint = await json<{ id: string }>(await ws.ownerApi.post(`spaces/${p.spaceId}/lists`, { data: { name: "Sprint 3" } }), "create list Sprint 3");
  const design = await mkChannel(ws.ownerApi, "design", { memberIds: [rafi.acct.id] });
  const msg = await say(rafi.api, design.id, BODY);

  const { page, ctx } = await signedIn(browser, ws.owner);
  await openChannel(page, "# design");
  // 1: hover Rafi's message → ✓ Task
  await rowOf(page, FIRST_LINE).hover();
  await rowOf(page, FIRST_LINE).getByTitle("Create a task from this message").click();
  // 2: banner and pre-fill (first line only)
  await expect(page.getByText(/^Rafi in #design: Can we fix the login bug before Friday\?/)).toBeVisible();
  const input = page.getByPlaceholder("Send client update tomorrow !high @siam #client-review");
  await expect(input).toHaveValue(FIRST_LINE);
  await page.locator("form").getByRole("combobox").selectOption({ label: "Riverside › Sprint 3" });
  const [res] = await Promise.all([page.waitForResponse(apiCall("tasks", "POST")), input.press("Enter")]);
  expect(res.status()).toBe(201);
  const sent = res.request().postDataJSON() as { sourceMessageId: string; description: string; listId: string; title: string };
  expect(sent.sourceMessageId).toBe(msg.id);
  expect(sent.listId).toBe(sprint.id);
  expect(sent.title).toBe(FIRST_LINE);
  expect(sent.description).toBe(`From #design — Rafi wrote:\n> ${FIRST_LINE}\n> It blocks QA.`);
  const task = (await res.json()) as { id: string; reference: string | null };
  expect.soft(task.reference ?? "(null)", "the case expects a RIV-nn reference on the new task").toMatch(/^[A-Z]+-\d+$/);
  await page.keyboard.press("Escape");

  // 3: the chip replaces the hover action; it links to /t/<id>
  const chip = page.getByRole("link", { name: new RegExp(`^✓ ${task.reference ? `${task.reference} ` : ""}${FIRST_LINE.replace("?", "\\?")}`) });
  await expect(chip).toBeVisible();
  await expect(chip).toHaveAttribute("href", `/t/${task.id}`);
  await rowOf(page, FIRST_LINE).hover();
  await expect(rowOf(page, FIRST_LINE).getByTitle("Create a task from this message")).toHaveCount(0);
  await chip.click();
  await expect(page).toHaveURL(new RegExp(`/t/${task.id}$`));

  // 4: after a reload of the channel the chip carries the status pill
  const first = (await statusesOf(ws.ownerApi, p.spaceId))[0]!.name; // the case's "e.g. To do": the space's first status
  await page.goto(`/chat/${design.id}`);
  await expect(chip).toBeVisible();
  expect.soft(await json<{ status: unknown }>(await ws.ownerApi.get(`tasks/${task.id}`), "task").then((t) => t.status), "the new task has a status").not.toBeNull();
  await expect.soft(chip.getByText(first, { exact: true }), `the chip shows the status pill "${first}"`).toBeVisible();
  const stored = await json<{ title: string; description: string; createdBy?: { id: string } }>(await ws.ownerApi.get(`tasks/${task.id}`), "task");
  expect(stored.title).toBe(FIRST_LINE);
  expect(stored.description).toBe(sent.description);
  expect((await messagesOf(ws.ownerApi, design.id))[0]).toMatchObject({ id: msg.id });
  await ctx.close();
});

test("TC-47-03 Guest role cannot create tasks from chat", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sajol', member 'Rafi' (the author), guest 'Nadia' as a viewer on project 'riverside', whose project channel is the one she is in. Nadia is Org A's guest persona; a throwaway guest is used because the case posts into the project channel and creates rows.");
  test.slow();
  const ws = await workspace(baseline.orgA.id, "Guest Task Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const nadia = await ws.add("guest", "Nadia");
  const p = await project(ws, "riverside", [{ acct: rafi.acct }, { acct: nadia.acct, role: "viewer" }]);
  const channels = await json<{ id: string; projectId: string | null }[]>(await nadia.api.get("chat/channels"), "nadia channels");
  const chan = channels.find((c) => c.projectId === p.id)!;
  expect(chan, "Nadia is in the project channel").toBeTruthy();
  const msg = await say(rafi.api, chan.id, `Please review ${p.id.slice(0, 6)}`);
  const before = await listsOf(ws.ownerApi, p.listId);

  // 1: through the UI, as far as the product lets her go
  const { page, ctx } = await signedIn(browser, nadia.acct);
  await openChannel(page, "riverside", "# riverside");
  await rowOf(page, msg.body).hover();
  const taskAction = rowOf(page, msg.body).getByTitle("Create a task from this message");
  const shown = (await taskAction.count()) > 0;
  let ui = "";
  if (shown) {
    await taskAction.click();
    const input = page.getByPlaceholder("Send client update tomorrow !high @siam #client-review");
    await expect(input).toHaveValue(msg.body);
    const submit = page.getByRole("button", { name: /Add task/ });
    if (await submit.isEnabled()) {
      const [res] = await Promise.all([page.waitForResponse(apiCall("tasks", "POST")), input.press("Enter")]);
      expect(res.status()).toBe(403);
      expect(((await res.json()) as { message: string }).message).toBe(MESSAGE_403_ROLE);
      ui = "; submitting it answered 403 with the role message";
    } else ui = "; the dialog opened but its submit button stayed disabled (the guest sees no list to file into), so no request was sent from the UI";
  }
  test.info().annotations.push({ type: "note", description: `T13: the "✓ Task" hover action is ${shown ? "shown" : "hidden"} to a guest (the case asks for a UI gap to be logged when it is shown)${shown ? "; the hover action is rendered for every role, ChatPage.tsx MessageRow onMakeTask is unconditional" : ""}${ui}.` });
  await ctx.close();

  // 2: directly
  const res = await nadia.api.post("tasks", { data: { listId: p.listId, title: "x", sourceMessageId: msg.id } });
  expect(res.status()).toBe(403);
  expect(await refusal(res)).toBe(MESSAGE_403_ROLE);
  // read-back as the owner: no task, no chip
  expect(await listsOf(ws.ownerApi, p.listId)).toEqual(before);
  expect((await messagesOf(ws.ownerApi, chan.id)).find((m) => m.id === msg.id)).not.toHaveProperty("task.id");
  // control: the member Rafi can make the same call
  const ok = await rafi.api.post("tasks", { data: { listId: p.listId, title: "x", sourceMessageId: msg.id } });
  expect(ok.status()).toBe(201);
  expect((await listsOf(ws.ownerApi, p.listId)).map((t) => t.title)).toEqual(["x"]);
});

test("TC-47-04 sourceMessageId must belong to the organisation", async ({ api, baseline, uid, caseDrift }) => {
  caseDrift("Org B message G1 → a message by baseline Omar in a fresh Org B channel; Sajol and list L1 → a throwaway workspace owner 'Sajol' and its project list (so the control task does not touch a baseline project).");
  const tag = uid();
  const ws = await workspace(baseline.orgA.id, "Source Msg Co", "Sajol");
  const p = await project(ws, "Riverside");
  const omar = await api("omar");
  const gb = await mkChannel(omar, `general-b-${tag}`);
  const g1 = await say(omar, gb.id, `G1 ${tag}`);
  const own = await mkChannel(ws.ownerApi, `own-${tag}`);
  const mine = await say(ws.ownerApi, own.id, `mine ${tag}`);
  const before = await listsOf(ws.ownerApi, p.listId);

  const s1 = await ws.ownerApi.post("tasks", { data: { listId: p.listId, title: "x", sourceMessageId: g1.id } });
  expect(s1.status()).toBe(400);
  expect(await refusal(s1)).toBe("Unknown chat message");
  const s2 = await ws.ownerApi.post("tasks", { data: { listId: p.listId, title: "x", sourceMessageId: "00000000-0000-0000-0000-000000000000" } });
  expect(s2.status()).toBe(400);
  expect(await refusal(s2)).toBe("Unknown chat message");
  const s3 = await ws.ownerApi.post("tasks", { data: { listId: p.listId, title: "x", sourceMessageId: "not-a-uuid" } });
  expect(s3.status()).toBe(400);
  expect(await refusal(s3)).toBe("Validation failed");
  expect(((await s3.json()) as { errors: Record<string, string[]> }).errors).toHaveProperty("sourceMessageId");
  expect(await listsOf(ws.ownerApi, p.listId)).toEqual(before);
  // control: a message of this organisation is accepted and shows as the chip on that message
  const ok = await ws.ownerApi.post("tasks", { data: { listId: p.listId, title: "x", sourceMessageId: mine.id } });
  expect(ok.status()).toBe(201);
  const created = (await ok.json()) as { id: string };
  expect((await messagesOf(ws.ownerApi, own.id)).find((m) => m.id === mine.id)).toMatchObject({ task: { id: created.id } });
  expect((await listsOf(ws.ownerApi, p.listId)).map((t) => t.id)).toEqual([created.id]);
});
