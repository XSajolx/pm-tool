import { test, expect } from "../../src/fixtures.js";
import { MESSAGE_403_MEMBER, MESSAGE_403_ROLE, apiCall, awaitLiveRow, json, messageRow, mkChannel, openChannel, pinsPanel, refusal, say } from "./helpers.js";

const pinUrl = (ch: string, m: string) => `chat/channels/${ch}/messages/${m}/pin`;
type Pin = { messageId: string; pinnedAt: string | null };

test("TC-46-01 Pin and unpin a message; panel order is newest first", async ({ as, api, baseline, uid, caseDrift }) => {
  caseDrift("#design → a fresh `design-<uid>` channel (baseline channels stay untouched); Sajol is the baseline admin Sajol; Rafi is added to the channel only so the messages have an author other than the pinner.");
  const tag = uid();
  const name = `design-${tag}`;
  const sajolApi = await api("sajol");
  const ch = await mkChannel(sajolApi, name, { memberIds: [baseline.people.rafi.id] });
  const m1 = await say(sajolApi, ch.id, `M1 older ${tag}`);
  const m2 = await say(sajolApi, ch.id, `M2 newer ${tag}`);

  const page = await as("sajol");
  await openChannel(page, `# ${name}`);
  const pinBtn = (text: string) => messageRow(page, text).getByTitle(/^(Pin to channel|Unpin)$/);
  const toggle = async (m: { id: string; body: string }) => {
    await messageRow(page, m.body).hover();
    const [res] = await Promise.all([page.waitForResponse(apiCall(pinUrl(ch.id, m.id), "POST")), pinBtn(m.body).click()]);
    return res;
  };

  // 1: pin M1, then M2; both rows carry "📌 Pinned"
  const r1 = await toggle(m1);
  expect([200, 201]).toContain(r1.status());
  expect(((await r1.json()) as Pin).pinnedAt).not.toBeNull();
  const r2 = await toggle(m2);
  expect(((await r2.json()) as Pin).pinnedAt).not.toBeNull();
  await expect(messageRow(page, m1.body).getByText("📌 Pinned")).toBeVisible();
  await expect(messageRow(page, m2.body).getByText("📌 Pinned")).toBeVisible();

  // 2: the panel reads "Pinned 2" and lists M2 above M1
  await page.getByRole("button", { name: "📌 Pins" }).click();
  const panel = pinsPanel(page);
  await expect(panel.getByText(/^Pinned\s*2$/)).toBeVisible();
  await expect(panel.locator("p").filter({ hasText: tag })).toHaveText([m2.body, m1.body]);

  // 3: Unpin on M2 in the panel
  const [off] = await Promise.all([page.waitForResponse(apiCall(pinUrl(ch.id, m2.id), "POST")), panel.getByRole("button", { name: "Unpin" }).first().click()]);
  expect(((await off.json()) as Pin).pinnedAt).toBeNull();
  await expect(pinsPanel(page).getByText(/^Pinned\s*1$/)).toBeVisible();
  await expect(messageRow(page, m2.body).getByText("📌 Pinned")).toHaveCount(0);
  await expect(messageRow(page, m1.body).getByText("📌 Pinned")).toBeVisible();

  // 4: hover M1 and click the pin again: it unpins and the panel is empty
  const again = await toggle(m1);
  expect(((await again.json()) as Pin).pinnedAt).toBeNull();
  await expect(pinsPanel(page).getByText("Nothing pinned yet. Hover a message and hit 📌 to keep it here.")).toBeVisible();
  await expect(page.getByText("📌 Pinned")).toHaveCount(0);
  expect(await json(await sajolApi.get(`chat/channels/${ch.id}/pins`), "pins")).toEqual([]);
});

test("TC-46-03 Any member can unpin anyone's pin; guest cannot pin", async ({ as, api, baseline, uid, caseDrift }) => {
  caseDrift("#design → a fresh `design-<uid>` channel with Sajol, Rafi and Nadia as members. After Rafi's unpin the test re-pins M1 through the API as Sajol before Nadia opens the panel, so a guest's panel read has content to show (otherwise an empty panel would prove nothing about the GET).");
  const tag = uid();
  const name = `design-${tag}`;
  const sajolApi = await api("sajol");
  const rafiApi = await api("rafi");
  const nadiaApi = await api("nadia");
  const ch = await mkChannel(sajolApi, name, { memberIds: [baseline.people.rafi.id, baseline.people.nadia.id] });
  const m1 = await say(sajolApi, ch.id, `M1 ${tag}`);
  const m2 = await say(sajolApi, ch.id, `M2 ${tag}`);
  await json(await sajolApi.post(pinUrl(ch.id, m1.id)), "pin M1");
  expect((await json<{ id: string }[]>(await rafiApi.get(`chat/channels/${ch.id}/pins`), "pins")).map((p) => p.id)).toEqual([m1.id]);

  // 1: Rafi (member) unpins Sajol's pin through the UI
  const rafi = await as("rafi");
  await openChannel(rafi, `# ${name}`);
  await expect(messageRow(rafi, m1.body).getByText("📌 Pinned")).toBeVisible();
  await messageRow(rafi, m1.body).hover();
  const [res] = await Promise.all([rafi.waitForResponse(apiCall(pinUrl(ch.id, m1.id), "POST")), messageRow(rafi, m1.body).getByTitle("Unpin").click()]);
  expect(res.ok()).toBe(true);
  expect(((await res.json()) as Pin).pinnedAt).toBeNull();
  await expect(messageRow(rafi, m1.body).getByText("📌 Pinned")).toHaveCount(0);
  expect(await json(await sajolApi.get(`chat/channels/${ch.id}/pins`), "pins")).toEqual([]);
  await json(await sajolApi.post(pinUrl(ch.id, m1.id)), "re-pin M1 (arrangement)");

  // 2: Nadia (guest) tries to pin M2 in the UI and directly
  const nadia = await as("nadia");
  await openChannel(nadia, `# ${name}`);
  await messageRow(nadia, m2.body).hover();
  const [refused] = await Promise.all([nadia.waitForResponse(apiCall(pinUrl(ch.id, m2.id), "POST")), messageRow(nadia, m2.body).getByTitle("Pin to channel").click()]);
  expect(refused.status()).toBe(403);
  expect(((await refused.json()) as { message: string }).message).toBe(MESSAGE_403_ROLE);
  const direct = await nadiaApi.post(pinUrl(ch.id, m2.id));
  expect(direct.status()).toBe(403);
  expect(await refusal(direct)).toBe(MESSAGE_403_ROLE);
  await expect(messageRow(nadia, m2.body).getByText("📌 Pinned")).toHaveCount(0);

  // 3: her panel still renders (GET pins is open to members) and shows M1
  await nadia.getByRole("button", { name: "📌 Pins" }).click();
  await expect(pinsPanel(nadia).getByText(/^Pinned\s*1$/)).toBeVisible();
  await expect(pinsPanel(nadia).getByText(m1.body, { exact: true })).toBeVisible();
  // Read-back as the owner persona: only M1 is pinned; M2 never was. Control: a member's pin on M2 works.
  expect((await json<{ id: string }[]>(await sajolApi.get(`chat/channels/${ch.id}/pins`), "pins")).map((p) => p.id)).toEqual([m1.id]);
  expect((await rafiApi.post(pinUrl(ch.id, m2.id))).status()).toBe(201);
});

test("TC-46-04 Pin scoping: non-member, other channel, other org", async ({ api, baseline, uid, caseDrift }) => {
  caseDrift("#leads-2026 → a fresh `leads-<uid>` (Sajol only); #design → a fresh `design-<uid>` with Rafi; Org B #general-b / message G1 → a fresh `general-b-<uid>` made by baseline Omar (the Org B persona) and his message.");
  const tag = uid();
  const sajolApi = await api("sajol");
  const rafiApi = await api("rafi");
  const omarApi = await api("omar");
  const leads = await mkChannel(sajolApi, `leads-${tag}`);
  const l1 = await say(sajolApi, leads.id, `L1 ${tag}`);
  const design = await mkChannel(sajolApi, `design-${tag}`, { memberIds: [baseline.people.rafi.id] });
  const m1 = await say(sajolApi, design.id, `M1 ${tag}`);
  const gb = await mkChannel(omarApi, `general-b-${tag}`);
  const g1 = await say(omarApi, gb.id, `G1 ${tag}`);

  const s1 = await rafiApi.post(pinUrl(leads.id, l1.id));
  expect(s1.status()).toBe(403);
  expect(await refusal(s1)).toBe(MESSAGE_403_MEMBER);
  const s2 = await rafiApi.post(pinUrl(design.id, g1.id));
  expect(s2.status()).toBe(404);
  expect(await refusal(s2)).toBe("Message not found");
  const s3 = await rafiApi.get(`chat/channels/${gb.id}/pins`);
  expect(s3.status()).toBe(403);
  expect(await refusal(s3)).toBe(MESSAGE_403_MEMBER);

  // Nothing was written: read back as the owning personas
  expect(await json(await sajolApi.get(`chat/channels/${leads.id}/pins`), "leads pins")).toEqual([]);
  expect(await json(await sajolApi.get(`chat/channels/${design.id}/pins`), "design pins")).toEqual([]);
  expect(await json(await omarApi.get(`chat/channels/${gb.id}/pins`), "org B pins")).toEqual([]);
  // Control: the same Rafi can pin a message of his own channel
  const ok = await rafiApi.post(pinUrl(design.id, m1.id));
  expect(ok.status()).toBe(201);
  expect(((await ok.json()) as Pin).pinnedAt).not.toBeNull();
});

test("TC-46-05 Add a bookmark with scheme normalisation", async ({ as, api, baseline, uid, caseDrift }) => {
  caseDrift("#design → a fresh `design-<uid>` channel with Rafi and Sajol. The bookmark target opens in a new tab; external hosts are answered by a stub route so the run makes no outbound request.");
  test.slow();
  const tag = uid();
  const name = `design-${tag}`;
  const sajolApi = await api("sajol");
  const rafiApi = await api("rafi");
  const ch = await mkChannel(sajolApi, name, { memberIds: [baseline.people.rafi.id] });
  const probe = await mkChannel(sajolApi, `probe-${tag}`, { memberIds: [baseline.people.rafi.id] });

  const rafi = await as("rafi");
  const sajol = await as("sajol");
  for (const p of [rafi, sajol]) await p.context().route(/^https?:\/\/(?!localhost)/, (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>stub</title>" }));
  await openChannel(rafi, `# ${name}`);
  await openChannel(sajol, `# ${name}`);
  await awaitLiveRow(sajol, rafiApi, sajolApi, { id: probe.id, name: `probe-${tag}` });

  const add = async (label: string, url: string) => {
    await rafi.getByRole("button", { name: "+ Bookmark" }).click();
    await rafi.getByPlaceholder("Label (e.g. Figma)").fill(label);
    await rafi.getByPlaceholder("https://…").fill(url);
    const [res] = await Promise.all([rafi.waitForResponse(apiCall(`chat/channels/${ch.id}/bookmarks`, "POST")), rafi.getByRole("button", { name: "Add", exact: true }).click()]);
    return res;
  };
  // 1: label "Figma", URL "figma.com/file/abc"
  const first = await add("Figma", "figma.com/file/abc");
  expect(first.status()).toBe(201);
  expect(await first.json()).toMatchObject({ label: "Figma", url: "https://figma.com/file/abc" });
  // 3: another one
  const second = await add("Staging", "https://staging.dotbox.dev");
  expect(await second.json()).toMatchObject({ label: "Staging", url: "https://staging.dotbox.dev" });

  // 2: the pill shows the full URL as its title and opens in a new tab
  const pill = rafi.getByRole("link", { name: "🔖 Figma" });
  await expect(pill).toHaveAttribute("title", "https://figma.com/file/abc");
  await expect(pill).toHaveAttribute("target", "_blank");
  const [popup] = await Promise.all([rafi.context().waitForEvent("page"), pill.click()]);
  expect(popup.url()).toBe("https://figma.com/file/abc");
  await popup.close();

  // the second pill appears after the first, for Rafi and (live, no reload) for Sajol
  for (const page of [rafi, sajol]) {
    const pills = page.getByRole("link", { name: /^🔖 / });
    await expect(pills).toHaveText(["🔖 Figma", "🔖 Staging"]);
  }
  const listed = (await json<{ id: string; bookmarks: { label: string; url: string }[] }[]>(await sajolApi.get("chat/channels"), "channels")).find((c) => c.id === ch.id)!;
  expect(listed.bookmarks.map((b) => [b.label, b.url])).toEqual([["Figma", "https://figma.com/file/abc"], ["Staging", "https://staging.dotbox.dev"]]);
});
