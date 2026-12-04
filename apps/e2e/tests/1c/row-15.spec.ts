import { test, expect } from "../../src/fixtures.js";
import { apiSignIn, withSql } from "../1a/auth-helpers.js";
import { path, contentPatch, docOf, editorOf, getDoc, inboxOf, json, makeDoc, nodesOf, noticesFor, openDoc, para, watchPushes, type PmNode } from "./helpers.js";

test("TC-15-01 Mention a teammate and deliver exactly one inbox notification", async ({ as, api, baseline, caseDrift }) => {
  caseDrift("persona names: the baseline user is called \"Rafi\", not \"Rafi Ahmed\"; the menu entry, chip and notification are asserted with \"Rafi\" (and his e-mail rafi@orbit-e2e.test as the hint)");
  const sajol = await api("sajol");
  const rafi = await api("rafi");
  const title = `Kickoff notes ${Date.now().toString(36)}`;
  const doc = await makeDoc(sajol, title, docOf({ type: "paragraph" }), { body: "" });
  const rafiPage = await as("rafi");
  const listed = rafiPage.waitForResponse(path("notifications", "GET"));
  await rafiPage.goto("/inbox"); // Rafi is signed in elsewhere with the inbox open
  expect((await listed).status()).toBe(200);
  expect(noticesFor(await inboxOf(rafi), doc.id)).toHaveLength(0); // before

  const page = await as("sajol");
  const ed = await openDoc(page, doc.id, title);
  await ed.click();
  await page.keyboard.type(" @Raf");
  const menu = page.getByTestId("mention-menu");
  await expect(menu).toBeVisible();
  const first = menu.getByRole("option", { selected: true });
  await expect(first).toContainText("Rafi");
  await expect(first).toContainText(baseline.people.rafi.email);
  await expect(menu.getByRole("option", { name: /Rafi/ })).toHaveCount(1);

  const saved1 = page.waitForResponse(contentPatch(doc.id));
  await page.keyboard.press("Enter");
  const chip = ed.locator(".doc-mention-user");
  await expect(chip).toHaveText("@Rafi");
  await expect(menu).toHaveCount(0);
  expect((await saved1).status()).toBe(200);
  const afterMention = await getDoc(sajol, doc.id);
  const para0 = afterMention.content!.content![0]!.content as PmNode[];
  expect(para0.map((n) => n.type)).toContain("mention");
  const at = para0.findIndex((n) => n.type === "mention");
  expect(para0[at]!.attrs).toMatchObject({ kind: "user", id: baseline.people.rafi.id, label: "Rafi" });
  expect(para0[at + 1]).toMatchObject({ type: "text" });
  expect(para0[at + 1]!.text!.startsWith(" ")).toBe(true); // the chip is followed by a space

  // one notification for Rafi
  const one = noticesFor(await inboxOf(rafi), doc.id);
  expect(one).toHaveLength(1);
  expect(one[0]).toMatchObject({ verb: "mentioned", category: "primary", title: `Sajol mentioned you in “${title}”`, data: { documentId: doc.id } });
  expect(one[0]!.triggeredBy?.name).toBe("Sajol");

  // two more sentences, two more autosaves: still exactly one
  for (const sentence of ["The first extra sentence.", "A second extra sentence."]) {
    const next = page.waitForResponse(contentPatch(doc.id));
    await page.keyboard.type(` ${sentence}`);
    expect((await next).status()).toBe(200);
  }
  await expect(ed).toContainText("A second extra sentence.");
  const saved = await getDoc(sajol, doc.id);
  expect(JSON.stringify(saved.content)).toContain("A second extra sentence.");
  expect(nodesOf(saved.content, "mention")).toHaveLength(1);
  expect(noticesFor(await inboxOf(rafi), doc.id)).toHaveLength(1);

  // Rafi's open inbox shows it (live push, or after a reload if the page does not refresh itself)
  await expect(rafiPage.getByText(`Sajol mentioned you in “${title}”`)).toBeVisible({ timeout: 15_000 });
});

test("TC-15-08 Crafted mention of a user from another organisation", async ({ as, api, baseline, finding }) => {
  finding("A crafted mention of an Org B user is accepted: DocumentsService.update() (documents.service.ts, the mentionedUserIds loop) calls notifyDirect without checking that the receiver belongs to the doc's organisation, so a notifications row (organization_id = Org A, receiver = Omar) is inserted and NotificationsService.insertAndPush emits notification:new to Omar's personal socket room. Omar's socket received the push carrying \"Sajol mentioned you in <Org A doc title>\" (an Org A doc title leaked to a non-member). It is not listed by his inbox API (org-scoped query) or shown in his UI. Hardening item as the case anticipates");
  const sajol = await api("sajol");
  const omarApi = await api("omar");
  const rafiApi = await api("rafi");
  const omar = baseline.people.omar;
  const mention = (id: string, label: string): PmNode => ({ type: "mention", attrs: { kind: "user", id, label } });
  const tag = Date.now().toString(36);
  const doc = await makeDoc(sajol, `Crafted mention ${tag}`, docOf(para("start")), { body: "start" });
  const omarToken = (await apiSignIn(omar.email, omar.password)).token!;
  const rafiToken = (await apiSignIn(baseline.people.rafi.email, baseline.people.rafi.password)).token!;
  const omarWatch = await watchPushes(omarToken);
  const rafiWatch = await watchPushes(rafiToken);
  expect(noticesFor(await inboxOf(omarApi), doc.id)).toHaveLength(0);

  // 1: PATCH the Org A doc with a mention of Omar (Org B) and, as the positive control, one of Rafi (Org A)
  const content = docOf({ type: "paragraph", content: [{ type: "text", text: "start " }, mention(omar.id, "Omar"), { type: "text", text: " and " }, mention(baseline.people.rafi.id, "Rafi")] });
  const res = await sajol.patch(`documents/${doc.id}`, { data: { content, body: "start @Omar and @Rafi" } });
  expect(res.status()).toBe(200);
  expect(nodesOf((await getDoc(sajol, doc.id)).content, "mention")).toHaveLength(2); // the node itself is stored: the PATCH is accepted

  // control: the mechanism works for a colleague, in the inbox and as a live push
  expect(noticesFor(await inboxOf(rafiApi), doc.id, "mentioned")).toHaveLength(1);
  await expect.poll(() => rafiWatch.pushes.filter((n) => n.entityId === doc.id).length, { message: "Rafi's live push (control)" }).toBe(1);
  await omarWatch.flush(); // everything the server sent Omar before this has arrived

  // 2: Omar's notifications (his org B inbox, every tab)
  expect(noticesFor(await inboxOf(omarApi), doc.id)).toHaveLength(0);
  for (const tab of ["mentions", "replies", "alerts", "later", "cleared"]) {
    const list = await json<{ entityId: string; data: { documentId?: string } | null }[]>(await omarApi.get(`notifications?tab=${tab}`), `inbox ${tab}`);
    expect(list.filter((n) => n.entityId === doc.id || n.data?.documentId === doc.id), `Omar's ${tab} tab`).toHaveLength(0);
  }
  // nothing was pushed to Omar's open app either
  expect.soft(omarWatch.pushes.filter((n) => n.entityId === doc.id), "no live notification:new reached the Org B user").toHaveLength(0);

  // 3: Omar signs in (Org B) and opens his inbox
  const page = await as("omar");
  const listed = page.waitForResponse(path("notifications", "GET"));
  await page.goto("/inbox");
  expect((await listed).status()).toBe(200);
  await expect(page.getByText(/mentioned you/)).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(`Crafted mention ${tag}`);

  // "ideally no row is inserted at all": notifyDirect does not check that the receiver belongs to the doc's organisation.
  // DB read: the case's expected text names the stored row (organization_id = Org A); no API shows another org's rows to Omar.
  const rows = await withSql((sql) => sql<{ id: string; organization_id: string }[]>`select id, organization_id from notifications where receiver_id = ${omar.id} and entity_id = ${doc.id}`);
  expect.soft(rows, "no notification row for the Org B user, in any organisation").toHaveLength(0);
  omarWatch.close();
  rafiWatch.close();
});
