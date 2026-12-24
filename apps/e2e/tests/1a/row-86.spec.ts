import { test, expect } from "../../src/fixtures.js";
import { WEB_URL } from "../../src/stack-env.js";
import { apiSignIn, bearer, forgeToken, openSettingsSection, subjectOf, tokenFor, uiSignIn, withSql } from "./auth-helpers.js";
import { ctxFor, json, makeSpace, makeTask, path, pinClock, requestPath, workspace } from "./b-helpers.js";
import type { Page } from "@playwright/test";

const GOOGLE = { provider: "google", providers: ["google"] };
type Member = { id: string; accessEnded: boolean; deactivatedAt: string | null; endDate: string | null; role: string };
const people = async (api: Awaited<ReturnType<typeof ctxFor>>) => json<Member[]>(await api.get("members?includeDeactivated=true"), "members");

/** Open People & roles as `page`'s signed-in admin, click the row's Deactivate and return the panel. */
async function openPanel(page: Page, who: { name: string; email: string }) {
  await openSettingsSection(page, "People & roles");
  await page.getByRole("row").filter({ hasText: who.email }).getByRole("button", { name: "Deactivate" }).click();
  const panel = page.locator("div", { has: page.getByText(`Deactivate ${who.name}`, { exact: true }) }).last();
  await expect(panel).toBeVisible();
  return panel;
}

const FINDING_TODAY =
  "With the browser clock pinned at local midday, the Deactivate panel's default 'Last day' is today with the hint 'Access ends right now.', but the web sends endDate = today 23:59:59 (local). WorkspaceService.deactivateMember treats endDate > now as scheduled (deactivated_at stays null, end_date = tonight), so the member keeps full access until midnight: the account is NOT blocked. Enforcement itself works (a deactivation with no endDate blocks at once; asserted as a control).";

test("TC-86-01 Immediate deactivation blocks every existing session at once", async ({ browser, baseline, caseDrift, finding }) => {
  finding(FINDING_TODAY);
  caseDrift("case says POST /api/members/<rafi>/deactivate answers 200; POST answers 201 (NestJS default, no @HttpCode). Asserted as 2xx.");
  const ws = await workspace(baseline.orgA.id, "Deact Co");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const space = await makeSpace(ws.ownerApi, "Work");
  const task = await makeTask(ws.ownerApi, space.firstListId, "Rafi's task", { assigneeIds: [rafi.acct.id] });

  // Control: enforcement works. A deactivation with no end date blocks a second member at once (so the default-date path below is judged against a working mechanism).
  const mila = await ws.add("member", "Mila");
  expect((await sajol.api.post(`members/${mila.acct.id}/deactivate`, { data: {} })).status()).toBeLessThan(300);
  const blockedControl = await mila.api.get("spaces");
  expect(blockedControl.status()).toBe(403);
  expect((await blockedControl.json()).code).toBe("access_ended");

  // Rafi on a laptop (browser tab) and a phone (second token), both signed in before the deactivation.
  const laptopCtx = await browser.newContext({ baseURL: WEB_URL });
  const laptop = await laptopCtx.newPage();
  await uiSignIn(laptop, rafi.acct.email, rafi.acct.password);
  const laptopApi = await bearer((await apiSignIn(rafi.acct.email, rafi.acct.password)).token!, ws.orgId);
  const phoneApi = await bearer((await apiSignIn(rafi.acct.email, rafi.acct.password)).token!, ws.orgId);
  expect((await laptopApi.get("spaces")).status()).toBe(200);
  expect((await phoneApi.get("spaces")).status()).toBe(200);

  const sctx = await browser.newContext({ baseURL: WEB_URL });
  const spage = await sctx.newPage();
  await pinClock(spage); // the panel's default day comes from the browser clock: pinned so the verdict does not depend on the run hour
  await uiSignIn(spage, sajol.acct.email, sajol.acct.password);
  const panel = await openPanel(spage, { name: "Rafi", email: rafi.acct.email }); // 'Last day' left at its default
  const posted = spage.waitForRequest(requestPath(`members/${rafi.acct.id}/deactivate`, "POST"));
  const done = spage.waitForResponse(path(`members/${rafi.acct.id}/deactivate`, "POST"));
  await panel.getByRole("button", { name: "Deactivate", exact: true }).click();
  const sentEnd = (await posted).postDataJSON().endDate as string | null;
  const res = await done;
  expect(res.status()).toBeLessThan(300);
  const body = (await res.json()) as { deactivatedAt: string | null; endDate: string | null };
  expect(sentEnd, "the web sent an end date").not.toBeNull();
  expect.soft(body.deactivatedAt, "response deactivatedAt (case: <now> or endDate)").not.toBeNull();

  // Step 2: the row. deactivated_by = Sajol is stored state no API returns (members() omits it).
  const [row] = await withSql((sql) => sql<{ deactivated_by_id: string | null }[]>`select deactivated_by_id from memberships where organization_id = ${ws.orgId} and user_id = ${rafi.acct.id}`);
  expect(row!.deactivated_by_id).toBe(sajol.acct.id);

  // Step 3: both sessions are refused with access_ended and no data.
  const spaces = await laptopApi.get("spaces");
  expect.soft(spaces.status(), "laptop token GET /spaces").toBe(403);
  if (spaces.status() === 403) {
    const j = await spaces.json();
    expect(j.code).toBe("access_ended");
    expect(j.message).toBe("Your access to this workspace has ended");
  }
  const comment = await phoneApi.post(`tasks/${task.id}/comments`, { data: { body: "from the phone" } });
  expect.soft(comment.status(), "phone token POST comment").toBe(403);
  if (comment.status() === 403) expect((await comment.json()).code).toBe("access_ended");

  // Step 4: reload Rafi's tab.
  await laptop.reload();
  await expect.soft(laptop.getByRole("heading", { name: "Your access to Deact Co has ended" }), "AccessEnded page after reload").toBeVisible({ timeout: 10_000 });
  await laptopCtx.close();
  await sctx.close();
});

test("TC-86-02 Scheduled last day keeps access until end of that day", async ({ browser, baseline, caseDrift }) => {
  caseDrift("case says 'Advance the clock (or DB end_date)'; the test moves memberships.end_date into the past (arrangement) instead of changing the system clock. 'tomorrow 23:59:59 local (ISO)' is checked against the stored end_date as returned by GET /members.");
  const ws = await workspace(baseline.orgA.id, "Schedule Co");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  // tomorrow on the local calendar (the date input and the app's "today" are local days; a UTC date is still yesterday between 00:00 and the UTC offset)
  const t = new Date();
  t.setDate(t.getDate() + 1);
  const tomorrow = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;

  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, sajol.acct.email, sajol.acct.password);
  const panel = await openPanel(page, { name: "Rafi", email: rafi.acct.email });
  await panel.getByLabel("Last day").fill(tomorrow);
  await expect(panel.getByText("Access ends at the end of that day.")).toBeVisible();
  const done = page.waitForResponse(path(`members/${rafi.acct.id}/deactivate`, "POST"));
  await panel.getByRole("button", { name: "Deactivate", exact: true }).click();
  expect((await done).status()).toBeLessThan(300);

  const m = (await people(sajol.api)).find((x) => x.id === rafi.acct.id)!;
  expect(m.deactivatedAt).toBeNull();
  expect(new Date(m.endDate!).getTime()).toBe(new Date(`${tomorrow}T23:59:59`).getTime());
  const badge = page.getByRole("row").filter({ hasText: rafi.acct.email }).getByText(/^Leaves /);
  await expect(badge).toHaveText(`Leaves ${new Date(m.endDate!).toLocaleDateString()}`);

  // Step 2: Rafi works normally today.
  const rafiApi = await ctxFor(rafi.acct, ws.orgId);
  expect((await rafiApi.get("spaces")).status()).toBe(200);
  const me0 = await json<{ memberships: { organizationId: string; accessEnded: boolean }[] }>(await (await bearer(await tokenFor(rafi.acct))).get("auth/me"));
  expect(me0.memberships.find((x) => x.organizationId === ws.orgId)?.accessEnded).toBe(false);

  // Step 3: the date passes (ARRANGEMENT: end_date moved into the past); no background job runs.
  await withSql((sql) => sql`update memberships set end_date = now() - interval '1 minute' where organization_id = ${ws.orgId} and user_id = ${rafi.acct.id}`);
  const after = await rafiApi.get("spaces");
  expect(after.status()).toBe(403);
  expect((await after.json()).code).toBe("access_ended");
  const me1 = await json<{ memberships: { organizationId: string; accessEnded: boolean }[] }>(await (await bearer(await tokenFor(rafi.acct))).get("auth/me"));
  expect(me1.memberships.find((x) => x.organizationId === ws.orgId)?.accessEnded).toBe(true);
  await ctx.close();
});

test("TC-86-03 Default 'today' hint says 'right now' but the API receives end of day", async ({ browser, baseline, finding }) => {
  finding(FINDING_TODAY + " (case TC-86-03 documents exactly this: the UI copy promises immediate access loss.)");
  const ws = await workspace(baseline.orgA.id, "Today Co");
  const sajol = await ws.add("admin", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const rafiApi = await ctxFor(rafi.acct, ws.orgId);

  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await pinClock(page);
  await uiSignIn(page, sajol.acct.email, sajol.acct.password);
  const panel = await openPanel(page, { name: "Rafi", email: rafi.acct.email });
  await expect(panel.getByText("Access ends right now.")).toBeVisible();
  const posted = page.waitForRequest(requestPath(`members/${rafi.acct.id}/deactivate`, "POST"));
  const done = page.waitForResponse(path(`members/${rafi.acct.id}/deactivate`, "POST"));
  await panel.getByRole("button", { name: "Deactivate", exact: true }).click();
  const sentEnd = (await posted).postDataJSON().endDate as string | null;
  expect((await done).status()).toBeLessThan(300);

  expect(sentEnd, "the web sent an end date").not.toBeNull();
  // EXPECTED per the UI copy: access ends immediately. The member row and Rafi's next call must agree.
  const m = (await people(sajol.api)).find((x) => x.id === rafi.acct.id)!;
  expect.soft(m.deactivatedAt, "membership deactivated_at after choosing 'right now'").not.toBeNull();
  const r = await rafiApi.get("spaces");
  expect.soft(r.status(), "Rafi's GET /spaces right after 'Access ends right now.'").toBe(403);
  await ctx.close();
});

test("TC-86-09 Members and guests cannot offboard anyone", async ({ as, api, baseline }) => {
  const mina = baseline.people.mina.id;
  const sakif = await api("sakif");
  // Positive control: an owner can read open work (read-only call, nothing changes).
  expect((await sakif.get(`/members/${mina}/open-work`)).status()).toBe(200);
  for (const who of ["rafi", "nadia"] as const) {
    const a = await api(who);
    const calls = [
      await a.post(`/members/${mina}/deactivate`, { data: {} }),
      await a.post(`/members/${mina}/reactivate`),
      await a.post(`/members/${mina}/reassign`, { data: { toUserId: baseline.people.tania.id } }),
      await a.get(`/members/${mina}/open-work`),
    ];
    for (const r of calls) {
      expect(r.status(), `${who} ${r.url()}`).toBe(403);
      expect((await r.json()).message).toBe("Requires role: owner or admin");
    }
  }
  // Mina is untouched.
  const m = ((await (await sakif.get("/members?includeDeactivated=true")).json()) as Member[]).find((x) => x.id === mina)!;
  expect(m.accessEnded).toBe(false);

  const page = await as("rafi");
  await page.goto("/");
  await openSettingsSection(page, "People & roles");
  await expect(page.getByRole("row").filter({ hasText: baseline.people.mina.email })).toBeVisible();
  await expect(page.getByRole("button", { name: "Deactivate" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reactivate" })).toHaveCount(0);
});

test("TC-86-10 Deactivation is tenant-scoped by member lookup", async ({ baseline, caseDrift }) => {
  caseDrift("'4S' and 'Dotbox' are two throwaway workspaces and Mr. Kim a member of the second only (the seed's Kim is an Org A guest). Sajol is admin of the first.");
  const four = await workspace(baseline.orgA.id, "Four S Deact");
  const dot = await workspace(baseline.orgA.id, "Dotbox Deact");
  const sajol = await four.add("admin", "Sajol");
  const kim = await dot.add("member", "Mr. Kim");
  // Positive control: in his own workspace the owner can see Kim and Sajol can deactivate a 4S member.
  const own = await four.add("member", "Own");
  expect((await dot.ownerApi.get("members")).status()).toBe(200);
  const toDot = await ctxFor(sajol.acct, dot.orgId);

  const r1 = await sajol.api.post(`members/${kim.acct.id}/deactivate`, { data: {} });
  expect(r1.status()).toBe(404);
  expect((await r1.json()).message).toBe("Member not found");
  const r2 = await toDot.post(`members/${kim.acct.id}/deactivate`, { data: {} });
  expect(r2.status()).toBe(403);
  expect((await r2.json()).message).toBe("Not a member of this organization");
  const kimNow = (await people(dot.ownerApi)).find((x) => x.id === kim.acct.id)!;
  expect(kimNow.accessEnded).toBe(false);
  expect(kimNow.deactivatedAt).toBeNull();
  expect(kimNow.endDate).toBeNull();
  expect((await sajol.api.post(`members/${own.acct.id}/deactivate`, { data: {} })).status()).toBeLessThan(300);
});

test("TC-86-16 SSO auto-join does not resurrect a deactivated membership", async ({ browser, baseline }) => {
  // Google sign-in is simulated with a Google-provider token signed by the local stack key: the case tests Orbit's own handling of the claim.
  const ws = await workspace(baseline.orgA.id, "SSO Back Co");
  const rafi = await ws.add("member", "Rafi");
  // A domain no other test uses: every throwaway user shares @orbit-e2e.test, so using it would auto-join users from parallel SSO tests into this workspace (and Rafi into theirs).
  // ARRANGEMENT: give Rafi's app row an address on that private domain (the API reads users.email for the domain match).
  const domain = `sso-${Math.random().toString(36).slice(2, 10)}.test`;
  const rafiEmail = `rafi@${domain}`;
  await withSql((sql) => sql`update users set email = ${rafiEmail} where id = ${rafi.acct.id}`);
  expect((await ws.ownerApi.patch("auth/sso", { data: { ssoDomain: domain } })).status()).toBe(200);
  expect((await ws.ownerApi.post(`members/${rafi.acct.id}/deactivate`, { data: {} })).status()).toBeLessThan(300);

  const { token, payload } = forgeToken({ sub: await subjectOf(rafi.acct.id), email: rafiEmail, app_metadata: GOOGLE });
  const me = await json<{ memberships: { organizationId: string; accessEnded: boolean; role: string }[] }>(await (await bearer(token)).get("auth/me"), "auth/me");
  const mine = me.memberships.filter((m) => m.organizationId === ws.orgId);
  expect(mine).toHaveLength(1);
  expect(mine[0]!.accessEnded).toBe(true);
  expect((await people(ws.ownerApi)).filter((m) => m.id === rafi.acct.id)).toHaveLength(1);
  const scoped = await (await bearer(token, ws.orgId)).get("members");
  expect(scoped.status()).toBe(403);
  expect((await scoped.json()).code).toBe("access_ended");

  // Control: a different address on the same domain, same simulated claim, DOES auto-join (so SSO is live and the check above is not vacuous).
  const other = forgeToken({ email: `join-${Date.now()}@${domain}`, app_metadata: GOOGLE });
  const joined = await json<{ memberships: { organizationId: string }[] }>(await (await bearer(other.token)).get("auth/me"), "auth/me (control)");
  expect(joined.memberships.map((m) => m.organizationId)).toContain(ws.orgId);

  const { injectSession } = await import("./auth-helpers.js");
  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await injectSession(page, token, payload);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Your access to SSO Back Co has ended" })).toBeVisible();
  await ctx.close();
});

test("TC-86-21 Deactivated admin's token cannot perform admin actions (token replay)", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Replay Co");
  const mina = await ws.add("admin", "Mina");
  const rafi = await ws.add("member", "Rafi");
  const stolen = await tokenFor(mina.acct); // captured before the deactivation
  const replay = await bearer(stolen, ws.orgId);
  // Control: before deactivation the same token is a working admin token.
  expect((await replay.get("invitations")).status()).toBe(200);
  expect((await replay.patch(`members/${rafi.acct.id}/role`, { data: { role: "member" } })).status()).toBe(200);

  expect((await ws.ownerApi.post(`members/${mina.acct.id}/deactivate`, { data: {} })).status()).toBeLessThan(300);

  const calls = [
    await replay.post("members/invite", { data: { email: "replay-target@orbit-e2e.test", role: "member" } }),
    await replay.patch(`members/${rafi.acct.id}/role`, { data: { role: "admin" } }),
    await replay.post(`members/${mina.acct.id}/reactivate`),
  ];
  for (const r of calls) {
    expect(r.status(), r.url()).toBe(403);
    expect((await r.json()).code).toBe("access_ended");
  }
  // She is still deactivated and Rafi's role was not changed.
  const list = await people(ws.ownerApi);
  expect(list.find((m) => m.id === mina.acct.id)?.accessEnded).toBe(true);
  expect(list.find((m) => m.id === rafi.acct.id)?.role).toBe("member");
  // The identity endpoint is NoOrg: still 200, and says access ended for this workspace.
  const me = await (await bearer(stolen)).get("auth/me");
  expect(me.status()).toBe(200);
  const body = (await me.json()) as { memberships: { organizationId: string; accessEnded: boolean }[] };
  expect(body.memberships.find((m) => m.organizationId === ws.orgId)?.accessEnded).toBe(true);
});
