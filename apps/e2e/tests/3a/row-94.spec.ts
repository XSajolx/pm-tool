import type { Page } from "@playwright/test";
import { test, expect } from "../../src/fixtures.js";
import { openSettingsSection } from "../1a/auth-helpers.js";
import { apiCall, ctxFor, fillWeek, inboxOf, json, msg, project, realWeek, signedInFixed, submitWeek, withSql, workspace } from "./helpers.js";

type Slot = { weekday: number; hour: number; week: "current" | "previous" };
const FRI_4PM: Slot = { weekday: 5, hour: 16, week: "current" };
const MON_9AM: Slot = { weekday: 1, hour: 9, week: "previous" };
const slotsOf = async (api: Awaited<ReturnType<typeof ctxFor>>) => json<Slot[]>(await api.get("time/timesheet/reminders"), "reminder slots");
const setSlots = async (api: Awaited<ReturnType<typeof ctxFor>>, slots: Slot[]) => json<Slot[]>(await api.put("time/timesheet/reminders", { data: { slots } }), "set slots");
const reminders = async (api: Awaited<ReturnType<typeof ctxFor>>) => (await inboxOf(api)).filter((n) => n.verb === "timesheet_reminder");
const REFUSED = "Requires role: owner or admin";
/** The "Missing-timesheet reminders" block of the Settings page. */
const block = (page: Page) => page.getByRole("heading", { name: "Missing-timesheet reminders" }).locator("xpath=..");
const NO_SWEEP = (what: string) => `no-safe-trigger: ${what} The only ways to run the sweep are the 10-minute timer (the harness API starts with BACKGROUND_JOBS=off) and GET /api/jobs/run, which runs every registered job across every organization on the shared database under 4 parallel workers and would flip other tests' verdicts; the slot's own due-check (weekday and hour of the server clock) cannot be met on demand.`;

test("TC-94-01 Defaults and schedule editing", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Reminder Slots Co", "Sakif");
  // 1: a workspace with no saved schedule answers the defaults
  expect(await slotsOf(ws.ownerApi)).toEqual([FRI_4PM, MON_9AM]);

  // 2: edit in Settings; every change is a PUT with the full slots array
  const { page, ctx } = await signedInFixed(browser, ws.owner);
  await openSettingsSection(page, "Time codes");
  const slots = () => block(page).getByRole("listitem").filter({ has: page.getByRole("combobox") }); // the slot rows (the preview below is a list too)
  await expect(slots()).toHaveCount(2);
  const put = async (act: () => Promise<unknown>, expected: Slot[]) => {
    const [res] = await Promise.all([page.waitForResponse(apiCall("time/timesheet/reminders", "PUT")), act()]);
    expect(res.status()).toBe(200);
    expect(res.request().postDataJSON()).toEqual({ slots: expected });
    expect(await res.json()).toEqual(expected);
  };
  // slot 1: hour to 5pm
  await put(() => slots().nth(0).getByRole("combobox").nth(1).selectOption({ label: "5pm" }), [{ ...FRI_4PM, hour: 17 }, MON_9AM]);
  // add a slot
  await put(() => block(page).getByRole("button", { name: "+ Add a reminder" }).click(), [{ ...FRI_4PM, hour: 17 }, MON_9AM, FRI_4PM]);
  await expect(slots()).toHaveCount(3);
  // change it to Thursday about last week
  await put(() => slots().nth(2).getByRole("combobox").nth(0).selectOption({ label: "Thursday" }), [{ ...FRI_4PM, hour: 17 }, MON_9AM, { ...FRI_4PM, weekday: 4 }]);
  await put(() => slots().nth(2).getByRole("combobox").nth(2).selectOption({ label: "last week" }), [{ ...FRI_4PM, hour: 17 }, MON_9AM, { weekday: 4, hour: 16, week: "previous" }]);
  // remove slot 2
  await put(() => slots().nth(1).getByRole("button", { name: "✕" }).click(), [{ ...FRI_4PM, hour: 17 }, { weekday: 4, hour: 16, week: "previous" }]);
  await expect(slots()).toHaveCount(2);

  // 3: read it back
  expect(await slotsOf(ws.ownerApi)).toEqual([{ weekday: 5, hour: 17, week: "current" }, { weekday: 4, hour: 16, week: "previous" }]);
  await page.reload();
  await openSettingsSection(page, "Time codes");
  await expect(slots().nth(0).getByRole("combobox").nth(1)).toHaveValue("17");
  await expect(slots().nth(1).getByRole("combobox").nth(0)).toHaveValue("4");
  await expect(slots().nth(1).getByRole("combobox").nth(2)).toHaveValue("previous");
  await ctx.close();
});

test("TC-94-02 Slot fires only for incomplete people, once", async ({ baseline, caseDrift, blocked }) => {
  caseDrift("the case sweeps at 'server clock Fri 2026-09-25 16:05'. The sweep cannot be started on demand without the global job (see blocked). Every clause that does not depend on the clock is checked through the workspace's own 'Send now' endpoint (POST /time/timesheet/reminders/send, which runs one slot of ONE organization and ignores the clock) against the server's real current week (the slot's 'current' week is always the server's own), with the same people and hours: Rafi 32h not submitted, Mina 40h submitted, Sakif 40h not submitted.");
  const ws = await workspace(baseline.orgA.id, "Reminder Fire Co", "Sakif");
  const rafi = await ws.add("member", "Rafi");
  const mina = await ws.add("member", "Mina");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: mina.acct }]);
  const week = realWeek();
  await fillWeek(rafi.api, p.id, week, 8, 4);
  await fillWeek(mina.api, p.id, week, 8, 5);
  await submitWeek(mina.api, week);
  await fillWeek(ws.ownerApi, p.id, week, 8, 5);
  await setSlots(ws.ownerApi, [FRI_4PM]);
  const label = week.toLocaleDateString("en-US");

  // who is behind, as the schedule preview sees it
  const preview = await json<{ people: { userId: string; hours: number; expected: number; submitted: boolean }[] }>(await ws.ownerApi.get("time/timesheet/reminders/preview"), "preview");
  expect(preview.people.map((x) => [x.userId, x.hours, x.expected, x.submitted]).sort()).toEqual([[rafi.acct.id, 32, 40, false], [ws.owner.id, 40, 40, false]].sort());

  // 1: the slot runs (the clock-independent half of the sweep)
  const first = await ws.ownerApi.post("time/timesheet/reminders/send", { data: FRI_4PM });
  expect([200, 201]).toContain(first.status());
  expect(await first.json()).toEqual({ sent: 2 });
  expect((await reminders(rafi.api)).map((n) => [n.title, n.body])).toEqual([["Your timesheet for this week isn't finished", `32h of 40h logged for the week of ${label} (8h to go) - not submitted yet`]]);
  expect((await reminders(ws.ownerApi)).map((n) => [n.title, n.body])).toEqual([["Your timesheet for this week isn't finished", `40h of 40h logged for the week of ${label} - not submitted yet`]]);
  expect(await reminders(mina.api)).toHaveLength(0);
  // 2: a second run sends nothing
  const second = await ws.ownerApi.post("time/timesheet/reminders/send", { data: FRI_4PM });
  expect(await second.json()).toEqual({ sent: 0 });
  expect(await reminders(rafi.api)).toHaveLength(1);
  expect(await reminders(ws.ownerApi)).toHaveLength(1);
  expect(await reminders(mina.api)).toHaveLength(0);
  // 3: the ledger has one row per receiver/slot/week
  const ledger = await withSql((sql) => sql<{ receiver_id: string }[]>`select receiver_id from reminders where organization_id = ${ws.orgId} and entity_type = 'timesheet_week'`); // DB read: the "reminders table" clause names a stored row and no API exposes the ledger
  expect(ledger.map((r) => r.receiver_id).sort()).toEqual([rafi.acct.id, ws.owner.id].sort());
  expect(ledger.map((r) => r.receiver_id)).not.toContain(mina.acct.id);

  blocked(NO_SWEEP("Step 1 'trigger the sweep' at server clock Fri 16:05 (and step 2 at 16:25), and the log line \"sent 2 timesheet reminder(s)\" that the sweep writes."));
});

test("TC-94-05 Members cannot edit or send reminders", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace: owner 'Sakif' (positive control), members 'Rafi' and 'Mina'. Step 4's note (the preview exposes teammates' hours to members) is a T13 note, not part of the verdict.");
  const ws = await workspace(baseline.orgA.id, "Reminder Rbac Co", "Sakif");
  const rafi = await ws.add("member", "Rafi");
  const mina = await ws.add("member", "Mina");
  const custom: Slot[] = [{ weekday: 3, hour: 10, week: "current" }];
  await setSlots(ws.ownerApi, custom); // control: the owner can write; the member's attempts below must leave this exactly as it is

  // 1: Settings for Rafi
  const { page, ctx } = await signedInFixed(browser, rafi.acct);
  await openSettingsSection(page, "Time codes");
  const b = block(page);
  await expect(b.getByRole("listitem")).toHaveCount(1);
  const selects = b.getByRole("listitem").getByRole("combobox");
  await expect(selects).toHaveCount(3);
  for (let i = 0; i < 3; i++) await expect(selects.nth(i)).toBeDisabled();
  await expect(b.getByRole("button", { name: "Send now" })).toHaveCount(0);
  await expect(b.getByRole("button", { name: "✕" })).toHaveCount(0);
  await expect(b.getByRole("button", { name: "+ Add a reminder" })).toHaveCount(0);
  await expect(b.getByText("Who's behind right now")).toHaveCount(0);
  await ctx.close();
  // 2-3: the API refuses
  const put = await rafi.api.put("time/timesheet/reminders", { data: { slots: [] } });
  expect(put.status()).toBe(403);
  expect(await msg(put)).toBe(REFUSED);
  const send = await rafi.api.post("time/timesheet/reminders/send", { data: FRI_4PM });
  expect(send.status()).toBe(403);
  expect(await msg(send)).toBe(REFUSED);
  expect(await slotsOf(ws.ownerApi)).toEqual(custom); // the schedule did not change
  expect(await reminders(mina.api)).toHaveLength(0); // nothing was sent
  // 4: the preview is open to a member
  const preview = await rafi.api.get("time/timesheet/reminders/preview");
  expect(preview.status()).toBe(200);
  const people = ((await preview.json()) as { people: { userId: string }[] }).people;
  test.info().annotations.push({ type: "t13-note", description: `GET /time/timesheet/reminders/preview answered a member 200 with ${people.length} people (${people.filter((x) => x.userId !== rafi.acct.id).length} of them teammates, each with hours and expected hours); the case recommends @Roles` });
});

test("TC-94-06 Sweep never crosses organizations", async ({ baseline, caseDrift, blocked }) => {
  caseDrift("the case's step 1 (the sweep at Fri 16:05 writing Rafi's row under 4S and Bob's under org B) needs the global sweep (see blocked). Step 2 and the 'each body uses its own org's expected hours' clause are checked through each organization's own 'Send now' (POST /time/timesheet/reminders/send), which ignores the clock and runs one slot of one org, against the server's real current week. A throwaway workspace A: owner 'Sakif', admin 'Sajol', member 'Rafi' (40h capacity); workspace B: owner 'Omar', member 'Bob' (20h capacity).");
  const a = await workspace(baseline.orgA.id, "Sweep Tenant A", "Sakif");
  const b = await workspace(baseline.orgA.id, "Sweep Tenant B", "Omar");
  const sajol = await a.add("admin", "Sajol");
  const rafi = await a.add("member", "Rafi");
  const bob = await b.add("member", "Bob");
  await json(await b.ownerApi.patch(`time/calendar/members/${bob.acct.id}`, { data: { weeklyCapacityHours: 20 } }), "Bob's capacity");
  const pa = await project(a, "Riverside", [{ acct: rafi.acct }]);
  const week = realWeek();
  await fillWeek(rafi.api, pa.id, week, 8, 4); // 32h of 40h
  await setSlots(a.ownerApi, [FRI_4PM]);
  await setSlots(b.ownerApi, [FRI_4PM]);
  const label = week.toLocaleDateString("en-US");
  const ledgerOf = (orgId: string) => withSql((sql) => sql<{ receiver_id: string; organization_id: string }[]>`select receiver_id, organization_id from reminders where organization_id = ${orgId} and entity_type = 'timesheet_week'`); // DB read: the ledger rows' organization_id is what the clause names and no API exposes it

  // 2: Sajol forces the slot in 4S
  const sent = await sajol.api.post("time/timesheet/reminders/send", { data: FRI_4PM });
  expect([200, 201]).toContain(sent.status());
  expect(await sent.json()).toEqual({ sent: 3 }); // Sakif, Sajol and Rafi are behind; Bob is not in this organization
  expect((await reminders(rafi.api)).map((n) => n.body)).toEqual([`32h of 40h logged for the week of ${label} (8h to go) - not submitted yet`]);
  expect((await ledgerOf(a.orgId)).map((r) => r.receiver_id).sort()).toEqual([a.owner.id, sajol.acct.id, rafi.acct.id].sort());
  expect(await ledgerOf(b.orgId)).toEqual([]); // Bob's ledger is untouched
  expect(await reminders(bob.api)).toHaveLength(0);
  expect(await reminders(b.ownerApi)).toHaveLength(0);
  // each body uses its own org's expected hours: org B's own run says 20h
  const sentB = await b.ownerApi.post("time/timesheet/reminders/send", { data: FRI_4PM });
  expect(await sentB.json()).toEqual({ sent: 2 });
  expect((await reminders(bob.api)).map((n) => n.body)).toEqual([`0h of 20h logged for the week of ${label} (20h to go) - not submitted yet`]);
  expect((await ledgerOf(b.orgId)).map((r) => r.organization_id)).toEqual([b.orgId, b.orgId]);
  expect((await ledgerOf(a.orgId)).every((r) => r.organization_id === a.orgId)).toBe(true);
  expect((await reminders(rafi.api)).map((n) => n.body)).toEqual([`32h of 40h logged for the week of ${label} (8h to go) - not submitted yet`]); // unchanged

  blocked(NO_SWEEP("Step 1 'trigger the sweep at Fri 16:05' across both organizations."));
});

test("TC-94-09 Slot time is evaluated in the API server's timezone", async ({ browser, baseline, caseDrift, blocked }) => {
  caseDrift("the case sets the API server to TZ=UTC with Dhaka staff and asks when the Friday reminder arrives. This harness's API has no TZ set (it follows the machine zone, UTC+6 on this machine, which happens to be Dhaka) and the sweep cannot be started on demand (see blocked). The documented clause 'there is no workspace timezone setting / hours are not labelled UTC' is checked in the API and the Settings page.");
  const ws = await workspace(baseline.orgA.id, "Reminder Zone Co", "Sakif");
  const slots = await slotsOf(ws.ownerApi);
  expect(slots.every((s) => Object.keys(s).sort().join() === "hour,week,weekday")).toBe(true); // a slot is a weekday, an hour and a week: no zone
  const { page, ctx } = await signedInFixed(browser, ws.owner);
  await openSettingsSection(page, "Time codes");
  await expect(block(page).getByRole("listitem").filter({ has: page.getByRole("combobox") })).toHaveCount(2);
  const text = (await block(page).innerText()) + (await block(page).getByRole("option").allInnerTexts()).join(" ");
  expect(text).not.toMatch(/UTC|time ?zone/i); // the hour is not labelled, nor is there a zone picker
  await ctx.close();

  blocked(NO_SWEEP("Step 1 'observe when Dhaka users receive the Friday reminder' (16:00 UTC = 22:00 Dhaka) under an API started with TZ=UTC."));
});

test("TC-94-14 Serverless: job runs only via external scheduler", async ({ baseline, blocked }) => {
  await workspace(baseline.orgA.id, "Reminder Cron Co", "Sakif");
  blocked(NO_SWEEP("Step 1 'confirm no setInterval sweep runs' (an absence over a 10-minute timer cannot be observed) and step 2 'invoke the registered job \"time.timesheet-reminders\" from the scheduler endpoint at Fri 16:0x', which is GET /api/jobs/run and runs every job in every organization."));
});
