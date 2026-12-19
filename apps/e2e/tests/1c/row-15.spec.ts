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

test("TC-15-08 Crafted mention of a user from another organisation", async ({ as, api, baseline }) => {
  const note = (description: string) => void test.info().annotations.push({ type: "note", description });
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

  // control: the mechanism works for a colleague, so an empty inbox for Omar means something
  expect(noticesFor(await inboxOf(rafiApi), doc.id, "mentioned")).toHaveLength(1);
  // the live push is beyond the steps: its control waits (bounded) without asserting
  const pushDeadline = Date.now() + 10_000;
  while (!rafiWatch.pushes.some((n) => n.entityId === doc.id) && Date.now() < pushDeadline) await new Promise((r) => setTimeout(r, 250));
  await omarWatch.flush(); // everything the server sent Omar before this has arrived

  // 2: Omar's notifications (his org B inbox, every tab)
  expect(noticesFor(await inboxOf(omarApi), doc.id)).toHaveLength(0);
  for (const tab of ["mentions", "replies", "alerts", "later", "cleared"]) {
    const list = await json<{ entityId: string; data: { documentId?: string } | null }[]>(await omarApi.get(`notifications?tab=${tab}`), `inbox ${tab}`);
    expect(list.filter((n) => n.entityId === doc.id || n.data?.documentId === doc.id), `Omar's ${tab} tab`).toHaveLength(0);
  }
  // Probe beyond the steps (note, never asserted): did a live notification:new reach Omar's open socket?
  const omarPushes = omarWatch.pushes.filter((n) => n.entityId === doc.id);
  const rafiPushed = rafiWatch.pushes.some((n) => n.entityId === doc.id);
  note(
    omarPushes.length
      ? `probe beyond the steps: Omar's socket received ${omarPushes.length} notification:new push(es) for the Org A doc, title(s) ${omarPushes.map((n) => JSON.stringify(n.title)).join(", ")} (an Org A doc title reaches a non-member; NotificationsService.insertAndPush emits to his personal room)`
      : `probe beyond the steps: no notification:new reached Omar's socket (control: Rafi's push ${rafiPushed ? "arrived" : "did NOT arrive within 10 s, so this probe is inconclusive"})`,
  );

  // 3: Omar signs in (Org B) and opens his inbox
  const page = await as("omar");
  const listed = page.waitForResponse(path("notifications", "GET"));
  await page.goto("/inbox");
  expect((await listed).status()).toBe(200);
  await expect(page.getByText(/mentioned you/)).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(`Crafted mention ${tag}`);

  // "ideally no row is inserted at all ... raise as hardening item if a row with organizationId=OrgA appears": recorded as a note, never asserted.
  // DB read: the case's expected text names the stored row (organization_id = Org A); no API shows another org's rows to Omar.
  const rows = await withSql((sql) => sql<{ id: string; organization_id: string }[]>`select id, organization_id from notifications where receiver_id = ${omar.id} and entity_id = ${doc.id}`);
  note(
    rows.length
      ? `hardening item (the case's "ideally"): ${rows.length} notification row(s) for Omar exist, organization_id ${rows.map((r) => (r.organization_id === baseline.orgA.id ? "Org A" : r.organization_id)).join(", ")}; DocumentsService.update() calls notifyDirect for mentionedUserIds without checking the receiver belongs to the doc's organisation`
      : "no notification row was inserted for Omar (the case's \"ideally\" holds)",
  );
  omarWatch.close();
  rafiWatch.close();
});
