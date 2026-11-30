import { io } from "socket.io-client";
import { test, expect } from "../../src/fixtures.js";
import { API_URL } from "../../src/stack-env.js";
import { apiLog, forgeToken, subjectOf, tokenFor } from "../1a/auth-helpers.js";
import { caretAtDocEnd, caretParagraphIndex, contentPatch, docOf, editorOf, getDoc, headerStatus, json, listen, liveOpen, makeDoc, openDoc, para, path, pollDoc, textOf, watchFrames } from "./helpers.js";

const pill = (page: import("@playwright/test").Page) => page.getByTestId("doc-presence");
/** The pill reads "<first name> is here" after the avatar initial(s). */
const here = (name: string) => new RegExp(`^[A-Z]{1,3}${name} is here$`);
const SOCKET_URL = API_URL.replace(/\/api$/, "");

test("TC-23-01 Presence pill shows and clears as people open and leave a doc", async ({ as, api, caseDrift, finding }) => {
  finding("closing the tab does not clear the closed user from the others' pill: after Sajol's tab is closed Rafi's pill still reads \"2 here\" (tooltip \"Sajol, Mina have this doc open\") well past the case's 5 s; ChatGateway.handleDisconnect reads client.rooms in the disconnect handler, where socket.io has already emptied it, so no doc:presence is re-emitted (it only clears when someone sends doc:leave or joins)");
  caseDrift("the case waits 5 s for the pill to clear; the test waits on the pill itself (auto-waiting expect) instead of a fixed pause. Each person reaches the doc through an in-app link on an already-open socket (liveOpen): after a plain page load the web app's first doc:join is usually dropped because it is sent before the server has verified the socket (observation recorded)");
  test.slow();
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Presence ${Date.now()}`, docOf(para("shared page")));
  const [rafi, sajolPage, mina] = [await as("rafi"), await as("sajol"), await as("mina")];
  const frames = { rafi: watchFrames(rafi), sajol: watchFrames(sajolPage), mina: watchFrames(mina) };

  // 1: Rafi opens: his own presence frame has only him in it, so there is no pill
  const hopsRafi = await liveOpen(rafi, frames.rafi, doc.id, doc.title);
  const last = frames.rafi.events("doc:presence").filter((p) => p.docId === doc.id).at(-1)!;
  expect(last.people.map((p: { name: string }) => p.name)).toEqual(["Rafi"]);
  await expect(pill(rafi)).toBeHidden();

  // 2: Sajol opens
  const hopsSajol = await liveOpen(sajolPage, frames.sajol, doc.id, doc.title);
  await expect(pill(rafi)).toHaveText(here("Sajol"));
  await expect(pill(rafi)).toHaveClass(/bg-green-50/);
  await expect(pill(rafi).getByTitle("Sajol")).toBeVisible(); // his avatar
  await expect(pill(sajolPage)).toHaveText(here("Rafi"));
  await expect(pill(sajolPage).getByTitle("Rafi")).toBeVisible();

  // 3: Mina opens; Rafi's pill counts two and the tooltip names them
  const hopsMina = await liveOpen(mina, frames.mina, doc.id, doc.title);
  await expect(pill(rafi)).toHaveText(/2 here$/);
  await pill(rafi).hover();
  await expect(pill(rafi)).toHaveAttribute("title", /^(Sajol, Mina|Mina, Sajol) have this doc open$/);

  // 4: Sajol closes his tab: Rafi's pill goes back to Mina alone
  await sajolPage.close();
  await expect(pill(rafi), "the pill returns to Mina alone").toHaveText(here("Mina"), { timeout: 10_000 });
  await expect(pill(rafi)).toHaveAttribute("title", "Mina has this doc open");
  await expect(pill(mina)).toHaveText(here("Rafi")); // control: Mina sees only Rafi now
  test.info().annotations.push({ type: "observation", description: `extra in-app opens before each socket joined the doc room: Rafi ${hopsRafi}, Sajol ${hopsSajol}, Mina ${hopsMina}` });
});

test("TC-23-02 Remote save refreshes an idle reader in place", async ({ as, api, caseDrift }) => {
  caseDrift("both browsers reach the doc through an in-app link on an already-open socket (liveOpen); a plain page load usually loses the doc:join (sent before the socket is verified). The case's 'no content in the WebSocket frames (only byName/title/updatedAt)' is checked as: no content/body field and none of the typed text; the frame also carries docId and byUserId (identifiers, no content)");
  test.slow();
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Live refresh ${Date.now()}`, docOf(para("First paragraph"), para("Second paragraph"), para("Third paragraph")));
  const rafi = await as("rafi");
  const sajolPage = await as("sajol");
  const framesR = watchFrames(rafi);
  const framesS = watchFrames(sajolPage);
  await liveOpen(rafi, framesR, doc.id, doc.title);
  await liveOpen(sajolPage, framesS, doc.id, doc.title);
  await expect(pill(rafi)).toHaveText(here("Sajol")); // both are in the room

  // 1: Rafi's caret in paragraph 2
  const edR = editorOf(rafi);
  await edR.locator("p").nth(1).click();
  await expect.poll(() => caretParagraphIndex(rafi)).toBe(1);

  // 2: Sajol appends a paragraph and waits for the autosave
  const refetch = rafi.waitForResponse((r) => new URL(r.url()).pathname === `/api/documents/${doc.id}` && r.request().method() === "GET");
  const saved = sajolPage.waitForResponse(contentPatch(doc.id));
  await caretAtDocEnd(sajolPage);
  await sajolPage.keyboard.press("Enter");
  await sajolPage.keyboard.type("Appended by Sajol");
  expect((await saved).status()).toBe(200);

  // 3: Rafi's editor within 2 s, no reload
  await expect(edR.locator("p")).toHaveCount(4, { timeout: 2000 });
  await expect(edR.locator("p").last()).toHaveText("Appended by Sajol", { timeout: 2000 });
  expect(await caretParagraphIndex(rafi)).toBe(1); // still in paragraph 2
  await expect(edR.locator("p").nth(1)).toHaveText("Second paragraph");
  await expect(rafi.getByText(/^Edited just now by Sajol$/)).toBeVisible({ timeout: 2000 });
  expect((await refetch).status()).toBe(200); // the refresh was a GET of the doc, triggered by the socket event
  const changed = framesR.events("doc:changed").filter((p) => p.docId === doc.id);
  expect(changed.length).toBeGreaterThan(0);
  for (const c of changed) {
    expect(Object.keys(c).sort()).toEqual(["byName", "byUserId", "docId", "title", "updatedAt"]);
    expect(c.byName).toBe("Sajol");
  }
  expect(framesR.received.join("\n")).not.toContain("Appended by Sajol");
  expect(textOf((await getDoc(sajol, doc.id)).content!)).toContain("Appended by Sajol");
});

/** Type steadily on `page` until `stop()` flips; every chunk is shorter than the 800 ms autosave debounce, so the doc stays dirty. */
function typeUntil(page: import("@playwright/test").Page, first: string, stop: { done: boolean }) {
  return (async () => {
    await page.keyboard.type(first, { delay: 60 });
    while (!stop.done) await page.keyboard.type("..", { delay: 80 });
  })();
}

test("TC-23-03 Remote save during local edits shows the conflict banner; both choices work", async ({ as, api, caseDrift }) => {
  caseDrift("both browsers reach the doc through an in-app link on an already-open socket (liveOpen); a plain page load usually loses the doc:join. 'Keep typing' is a steady stream of short chunks that ends once the banner shows (no fixed pause)");
  test.slow();
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Conflict ${Date.now()}`, docOf(para("Base text")));
  const rafi = await as("rafi");
  const sajolPage = await as("sajol");
  const framesR = watchFrames(rafi);
  const framesS = watchFrames(sajolPage);
  await liveOpen(rafi, framesR, doc.id, doc.title);
  await liveOpen(sajolPage, framesS, doc.id, doc.title);
  await expect(pill(rafi)).toHaveText(here("Sajol"));
  const banner = rafi.getByTestId("doc-remote-change");
  const edR = editorOf(rafi);
  const edS = editorOf(sajolPage);

  /** Rafi is mid-edit while Sajol saves `text`; resolves once the banner is up and Rafi has stopped typing. */
  async function conflict(rafiText: string, sajolText: string) {
    await caretAtDocEnd(rafi);
    const stop = { done: false };
    const typing = typeUntil(rafi, rafiText, stop);
    await expect(headerStatus(rafi)).toHaveText("Saving…"); // dirty
    const saved = sajolPage.waitForResponse(contentPatch(doc.id));
    await caretAtDocEnd(sajolPage);
    await sajolPage.keyboard.press("Enter");
    await sajolPage.keyboard.type(sajolText);
    expect((await saved).status()).toBe(200);
    await expect(banner).toBeVisible();
    stop.done = true;
    await typing;
  }

  // 1-3: first round, "Keep mine"
  await conflict("Rafi draft", "Sajol change");
  await expect(banner).toContainText("Sajol saved this doc just now while you were editing. Your next save will overwrite theirs.");
  await expect(banner.getByRole("button", { name: "Keep mine" })).toBeVisible();
  await expect(banner.getByRole("button", { name: "Load their version (drops my unsaved edits)" })).toBeVisible();
  const kept = rafi.waitForResponse(contentPatch(doc.id));
  await banner.getByRole("button", { name: "Keep mine" }).click();
  await expect(banner).toBeHidden();
  expect((await kept).status()).toBe(200);
  const afterKeep = await pollDoc(sajol, doc.id, (d) => textOf(d.content!).includes("Rafi draft") && !textOf(d.content!).includes("Sajol change"), "Rafi's version saved over Sajol's");
  expect(textOf(afterKeep.content!)).toContain("Rafi draft");
  expect(textOf(afterKeep.content!)).not.toContain("Sajol change");
  // Sajol's screen refreshes to Rafi's version
  await expect(edS).toContainText("Rafi draft");
  await expect(edS).not.toContainText("Sajol change");
  // the overwritten state is kept as a version
  const versions1 = await json<{ id: string }[]>(await sajol.get(`documents/${doc.id}/versions`), "versions");
  const bodies1 = await Promise.all(versions1.map(async (v) => (await json<{ body: string }>(await sajol.get(`documents/${doc.id}/versions/${v.id}`), "version")).body));
  expect(bodies1.some((b) => b.includes("Sajol change")), "a version holds Sajol's overwritten text").toBe(true);

  // 4: second round, "Load their version"
  await conflict("Rafi draft 2", "Sajol change 2");
  await expect(banner).toContainText("Sajol saved this doc just now while you were editing.");
  const bodyBefore = textOf((await getDoc(sajol, doc.id)).content!);
  expect(bodyBefore).toContain("Sajol change 2");
  expect(bodyBefore).not.toContain("Rafi draft 2");
  const lateSave = rafi.waitForResponse(contentPatch(doc.id), { timeout: 8000 }).then((r) => r.status(), () => null); // clicking the banner blurs the editor, which flushes any dirty edit
  await banner.getByRole("button", { name: "Load their version (drops my unsaved edits)" }).click();
  await expect(banner).toBeHidden();
  await expect(edR).toContainText("Sajol change 2"); // remounted with Sajol's content
  await expect(edR).not.toContainText("Rafi draft 2"); // his local text is gone
  await expect(headerStatus(rafi)).toHaveText(/^Edited .+ by .+$/);
  const flushed = await lateSave;
  const final = await getDoc(sajol, doc.id);
  test.info().annotations.push({
    type: "observation",
    description: `after "Load their version" Rafi's editor shows Sajol's text, but the blur caused by clicking the banner button ${flushed === null ? "sent no save" : `sent a save (HTTP ${flushed})`}; the server copy afterwards ${textOf(final.content!).includes("Rafi draft 2") ? "holds Rafi's discarded text and not Sajol's change 2" : "holds Sajol's change 2"}`,
  });
  // History shows the overwritten states as versions
  await rafi.getByTestId("doc-history-toggle").click();
  const versions2 = await json<{ id: string }[]>(await sajol.get(`documents/${doc.id}/versions`), "versions");
  await expect(rafi.getByTestId("doc-version-row")).toHaveCount(versions2.length);
  const bodies2 = await Promise.all(versions2.map(async (v) => (await json<{ body: string }>(await sajol.get(`documents/${doc.id}/versions/${v.id}`), "version")).body));
  expect(bodies2.some((b) => b.includes("Sajol change") && !b.includes("Sajol change 2"))).toBe(true);
});

test("TC-23-07 Socket authentication", async ({ baseline }) => {
  test.slow();
  const rafi = baseline.people.rafi;
  const sub = await subjectOf(rafi.id);
  const now = Math.floor(Date.now() / 1000);
  const expired = forgeToken({ sub, email: rafi.email, iat: now - 7200, exp: now - 3600 }).token;
  const fresh = forgeToken({ sub, email: rafi.email }).token; // same key, not expired: control that the expiry is what is rejected
  const garbage = `not-a-jwt-${Date.now().toString(36)}`;
  const docId = crypto.randomUUID();

  const probe = async (token: string | undefined) => {
    const socket = io(SOCKET_URL, { auth: token === undefined ? {} : { token }, transports: ["websocket"], reconnection: false });
    const events: string[] = [];
    let id: string | undefined;
    const acks: unknown[] = [];
    let reason: string | undefined;
    socket.onAny((name) => events.push(name));
    socket.on("connect", () => {
      id = socket.id;
      socket.emit("doc:join", docId, (ack: unknown) => acks.push(ack));
    });
    socket.on("disconnect", (r) => (reason = r));
    const logFrom = apiLog().length;
    return {
      socket,
      events,
      acks,
      get id() { return id; },
      get reason() { return reason; },
      settle: async () => {
        await expect.poll(() => reason, { message: "server dropped the socket", timeout: 15_000 }).toBeDefined();
      },
      newLog: () => apiLog().slice(logFrom),
    };
  };

  // control first: a valid (forged, same key) token authenticates and joins
  const authed = await listen(fresh);
  await authed.join(docId);
  expect(authed.events.some((e) => e.name === "doc:presence")).toBe(true);
  authed.close();

  for (const [what, token, logged] of [["no token", undefined, false], ["garbage token", garbage, true], ["expired token", expired, true]] as const) {
    const p = await probe(token);
    await p.settle();
    expect(p.reason, what).toBe("io server disconnect"); // the server hung up
    expect(p.socket.connected, what).toBe(false);
    expect(p.events.filter((e) => e === "doc:presence"), `${what}: no presence`).toEqual([]);
    expect(p.acks.filter((a) => (a as { joined?: string })?.joined), `${what}: never joined`).toEqual([]);
    const log = p.newLog();
    if (logged) {
      expect(log, `${what}: logged`).toContain(`socket ${p.id} rejected: bad token`);
      expect(log, `${what}: the token is not echoed`).not.toContain(token!);
    } else {
      test.info().annotations.push({ type: "observation", description: `no-token socket: log line for it = ${log.includes(`socket ${p.id} rejected`)} (the gateway disconnects without logging when auth.token is missing)` });
    }
    p.socket.close();
  }
});

test("TC-23-08 User from another organisation cannot observe a doc room", async ({ as, api, baseline, finding }) => {
  finding("doc:join checks only that the socket is authenticated and that the id looks like a UUID (ChatGateway.docJoin): Omar (Org B) joins an Org A doc's room and receives doc:presence (names of Org A readers) and doc:changed (the doc's title, editor name and updatedAt); no canSee/org check");
  test.slow();
  const sajol = await api("sajol");
  const doc = await makeDoc(sajol, `Room ${Date.now()}`, docOf(para("Org A page")));
  const rafi = await as("rafi");
  const framesR = watchFrames(rafi);
  await liveOpen(rafi, framesR, doc.id, doc.title);

  // control: an Org A colleague in the room receives presence and changes
  const colleague = await listen(await tokenFor(baseline.people.sajol));
  await colleague.join(doc.id);
  await expect(pill(rafi)).toHaveText(here("Sajol"));
  // 1: Omar connects and joins
  const omar = await listen(await tokenFor(baseline.people.omar));
  await omar.socket.timeout(5000).emitWithAck("doc:join", doc.id);

  // 2: Rafi saves an edit
  const saved = rafi.waitForResponse(contentPatch(doc.id));
  await caretAtDocEnd(rafi);
  await rafi.keyboard.type(" edited by Rafi");
  expect((await saved).status()).toBe(200);
  await expect.poll(() => colleague.events.filter((e) => e.name === "doc:changed").length, { message: "the Org A colleague got the change" }).toBeGreaterThan(0);

  // 3: what Omar received
  const got = omar.events.map((e) => e.name);
  expect.soft(got.filter((n) => n === "doc:presence"), "Omar receives no doc:presence for an Org A doc").toEqual([]);
  expect.soft(got.filter((n) => n === "doc:changed"), "Omar receives no doc:changed for an Org A doc").toEqual([]);
  await expect.soft(pill(rafi), "Rafi's pill does not show Omar").not.toContainText("Omar");
  await expect.soft(pill(rafi)).toHaveText(here("Sajol"));
  colleague.close();
  omar.close();
});
