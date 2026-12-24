import { test, expect } from "../../src/fixtures.js";
import { POST_DRIFT, addMembership, codesOf, ctxFor, entriesOf, hours1, insertEntry, json, logThisWeek, openDashboards, project, signedIn, thisMonday, useWorkspace, withSql, workload, workloadOf, workloadRows, workspace, DAY_MS, isoDay } from "./helpers.js";

const at = (dayIndex: number) => new Date(thisMonday().getTime() + dayIndex * DAY_MS + 9 * 3_600_000);

test("TC-103-01 Admin sees every active member with stacked bars and reconciled totals", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace of five people: owner 'Sakif', members 'Rafi', 'Tania' and 'Karim' and guest 'Nadia'; Karim is deactivated after logging, so the 5 members hold 1 guest and 1 deactivated and leave 3 active non-guests (Sakif, Rafi, Tania). Hours are logged in the REAL current week (the widget's 'this week' follows Date.now(), which the clock pin does not move): Sakif 4h on a project, Rafi 3h30m on a project and 1h30m on the internal code 'Admin', Karim 5h, and a 6h entry for Nadia written to the table (a guest cannot log, and the point is that her hours stay out). 'Entries logged this week for 3 people' is read as the three active people with hours being Sakif and Rafi plus Karim (before he was deactivated); Tania is the '0h / 40h · 0%' member.");
  const ws = await workspace(baseline.orgA.id, "Workload Co", "Sakif");
  const rafi = await ws.add("member", "Rafi");
  const tania = await ws.add("member", "Tania");
  const karim = await ws.add("member", "Karim");
  const nadia = await ws.add("guest", "Nadia");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: karim.acct }]);
  const admin = (await codesOf(ws.ownerApi)).Admin!;
  await logThisWeek(ws.ownerApi, p.id, 4 * 3600, 0);
  await logThisWeek(rafi.api, p.id, 3.5 * 3600, 0);
  await logThisWeek(rafi.api, admin.id, 1.5 * 3600, 1);
  await logThisWeek(karim.api, p.id, 5 * 3600, 0);
  await insertEntry(ws.orgId, nadia.acct.id, p.id, at(0), 6 * 3600); // ARRANGEMENT: a guest has no way to log time
  expect([200, 201]).toContain((await ws.ownerApi.post(`members/${karim.acct.id}/deactivate`, { data: {} })).status());

  const { page, ctx } = await signedIn(browser, ws.owner);
  await openDashboards(page);
  const rows = workloadRows(page);
  await expect(rows).toHaveCount(3);
  // the three active non-guests, none of the excluded
  for (const [name, text] of [["Sakif", "4h / 40h · 10%"], ["Rafi", "5h / 40h · 13%"], ["Tania", "0h / 40h · 0%"]] as const) {
    const row = rows.filter({ hasText: name });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(text);
  }
  await expect(workload(page).getByText("Karim")).toHaveCount(0);
  await expect(workload(page).getByText("Nadia")).toHaveCount(0);
  // footer: project 4 + 3.5 = 7.5h, internal 1.5h, leave 0h, team 9h of 3 x 40 = 120h expected
  for (const t of ["project 7.5h", "internal 1.5h", "leave 0h", "team 9h / 120h expected"]) await expect(workload(page).getByText(t, { exact: true })).toBeVisible();
  // the same numbers from the API (admin control that the excluded people and hours exist: they are in the table but not in the response)
  const w = await workloadOf(ws.ownerApi);
  expect(w.people.map((x) => x.userId).sort()).toEqual([ws.owner.id, rafi.acct.id, tania.acct.id].sort());
  expect(w.people.reduce((a, x) => a + x.projectHours, 0)).toBe(7.5);
  expect(w.people.reduce((a, x) => a + x.internalHours, 0)).toBe(1.5);
  expect(w.people.reduce((a, x) => a + x.expected, 0)).toBe(120);
  const stored = await withSql((sql) => sql<{ n: number }[]>`select count(*)::int as n from time_entries where organization_id = ${ws.orgId} and user_id in (${karim.acct.id}, ${nadia.acct.id})`); // ARRANGEMENT read: proves the excluded people's hours exist in the table
  expect(stored[0]!.n).toBe(2);
  await ctx.close();
});

test("TC-103-05 Hours reconcile by category, rounding and archived exclusion", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sakif', member 'Rafi', project 'A'); 'Rafi this week' is the real current week. Expected figures are worked out from the inserted seconds (25380 + 7200 + 28800 = 61380; 7.05h rounds half up to 7.1, 17.05h to 17.1), not read back from the product. The 8h leave entry comes from a real leave request approved by the owner (a one-day vacation on this week's Monday), the archived 3h entry is a normal entry archived by a table write (no API archives an entry). 'Time Tracking totals' are read from GET /time/entries. The tooltip is the row's title attribute. " + POST_DRIFT);
  const ws = await workspace(baseline.orgA.id, "Reconcile Co", "Sakif");
  const rafi = await ws.add("member", "Rafi");
  const a = await project(ws, "A", [{ acct: rafi.acct }]);
  const code = (await codesOf(ws.ownerApi)).Admin!;
  const SEC = { project: 7 * 3600 + 3 * 60, internal: 2 * 3600, leave: 8 * 3600, archived: 3 * 3600 };
  await logThisWeek(rafi.api, a.id, SEC.project, 0);
  await logThisWeek(rafi.api, code.id, SEC.internal, 1);
  const gone = await logThisWeek(rafi.api, a.id, SEC.archived, 2);
  await withSql((sql) => sql`update time_entries set archived_at = now() where id = ${gone.id}`); // ARRANGEMENT: no API archives a time entry
  const monday = isoDay(thisMonday());
  const leave = await json<{ id: string }>(await rafi.api.post("time/leave", { data: { kind: "vacation", startDate: `${monday}T00:00:00.000Z`, endDate: `${monday}T00:00:00.000Z`, note: "day off" } }), "request leave");
  await json(await ws.ownerApi.post(`time/leave/${leave.id}/decision`, { data: { approve: true } }), "approve leave");
  const entries = await entriesOf(rafi.api, rafi.acct.id);
  const leaveEntry = entries.find((e) => e.source === "leave");
  expect(leaveEntry, "the approved leave wrote an entry").toBeTruthy();
  expect(leaveEntry!.durationSeconds).toBe(SEC.leave);

  const want = { projectHours: hours1(SEC.project), internalHours: hours1(SEC.internal), leaveHours: hours1(SEC.leave), totalHours: hours1(SEC.project + SEC.internal + SEC.leave) };
  expect(want).toEqual({ projectHours: 7.1, internalHours: 2, leaveHours: 8, totalHours: 17.1 });
  const w = await workloadOf(ws.ownerApi);
  const me = w.people.find((x) => x.userId === rafi.acct.id)!;
  expect(me).toMatchObject(want);
  expect(me.projects).toHaveLength(1);
  expect(me.projects[0]).toMatchObject({ id: a.id, name: "A", hours: 7.1, seconds: SEC.project });
  expect(me.leaveHours).toBe(8); // leave is not counted as internal
  expect(me.internalHours).toBe(2);

  const { page, ctx } = await signedIn(browser, ws.owner);
  await openDashboards(page);
  const row = workloadRows(page).filter({ hasText: "Rafi" });
  await expect(row).toHaveCount(1);
  await row.hover();
  await expect(row).toHaveAttribute("title", "Rafi: 7.1h project · 2h internal · 8h leave of 40h expected\nA 7.1h");
  await expect(row).toContainText("17.1h / 40h · 43%");
  // Time Tracking: every non-archived entry of the week adds up to the same seconds (the list itself still holds the archived 3h one)
  const live = entries.filter((e) => e.id !== gone.id);
  expect(live.reduce((s, e) => s + e.durationSeconds, 0)).toBe(61380);
  expect(entries.some((e) => e.id === gone.id)).toBe(true);
  test.info().annotations.push({ type: "note", description: "T13: GET /time/entries (Time Tracking) still lists the archived 3h entry, so the Time Tracking list total (20h 3m) is not the widget's 17.1h; the case only asks the widget to exclude it." });
  expect(entries.reduce((s, e) => s + e.durationSeconds, 0)).toBe(61380 + SEC.archived);
  await ctx.close();
});

test("TC-103-09 Members see only themselves; guests excluded", async ({ browser, baseline, caseDrift }) => {
  caseDrift("a throwaway workspace (owner 'Sakif', members 'Rafi', 'Tania' and 'Karim' with hours this week, guest 'Nadia'); Nadia also has a 6h entry written to the table so an empty list cannot be an absence of hours.");
  const ws = await workspace(baseline.orgA.id, "Workload RBAC Co", "Sakif");
  const rafi = await ws.add("member", "Rafi");
  const tania = await ws.add("member", "Tania");
  const karim = await ws.add("member", "Karim");
  const nadia = await ws.add("guest", "Nadia");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: tania.acct }, { acct: karim.acct }]);
  await logThisWeek(ws.ownerApi, p.id, 2 * 3600, 0);
  await logThisWeek(rafi.api, p.id, 3 * 3600, 0);
  await logThisWeek(tania.api, p.id, 4 * 3600, 0);
  await logThisWeek(karim.api, p.id, 5 * 3600, 0);
  await insertEntry(ws.orgId, nadia.acct.id, p.id, at(0), 6 * 3600); // ARRANGEMENT: a guest has no way to log time

  // admin control: the owner sees the four people with hours, and none of them is the guest
  const all = await workloadOf(ws.ownerApi);
  expect(all.people.map((x) => x.userId).sort()).toEqual([ws.owner.id, rafi.acct.id, tania.acct.id, karim.acct.id].sort());

  // 1: Rafi
  const r = await signedIn(browser, rafi.acct);
  await openDashboards(r.page);
  const rows = workloadRows(r.page);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Rafi");
  await expect(rows.first()).toContainText("3h / 40h · 8%");
  const res = await rafi.api.get("time/workload");
  expect(res.status()).toBe(200);
  const body = await res.text();
  const mine = JSON.parse(body) as { people: { userId: string; name: string; totalHours: number }[] };
  expect(mine.people).toHaveLength(1);
  expect(mine.people[0]).toMatchObject({ userId: rafi.acct.id, name: "Rafi", totalHours: 3 });
  for (const other of ["Sakif", "Tania", "Karim", "Nadia"]) expect(body).not.toContain(other);
  await expect(workload(r.page).getByText(/Sakif|Tania|Karim|Nadia/)).toHaveCount(0);

  // 2: Nadia (guest)
  const gres = await nadia.api.get("time/workload");
  expect(gres.status()).toBe(200);
  const gbody = await gres.text();
  expect((JSON.parse(gbody) as { people: unknown[] }).people).toEqual([]);
  for (const other of ["Sakif", "Rafi", "Tania", "Karim"]) expect(gbody).not.toContain(other);
  const g = await signedIn(browser, nadia.acct);
  await openDashboards(g.page);
  await expect(workload(g.page).getByText("No one has logged time this week.")).toBeVisible();
  await expect(workload(g.page).getByText(/Sakif|Rafi|Tania|Karim/)).toHaveCount(0);
  await r.ctx.close();
  await g.ctx.close();
});

test("TC-103-10 Cross-organization members and entries never appear", async ({ browser, baseline, caseDrift }) => {
  caseDrift("Org A and Org B are two throwaway workspaces; 'Sakif' is the owner of the first and also owner of the second (a table write adds the membership, as 1b row 71 does), 'Zed' is a member of the second who logged 5 x 8h = 40h this week. The browser keeps the first workspace after sign-in, so the test selects the wanted workspace and reloads. 'No orgId param accepted' is checked by sending ?orgId=<Org B> to the API.");
  const a = await workspace(baseline.orgA.id, "Workload Tenant A", "Sakif");
  const b = await workspace(baseline.orgA.id, "Workload Tenant B", "Omar");
  const rafi = await a.add("member", "Rafi");
  const zed = await b.add("member", "Zed");
  const pa = await project(a, "Riverside", [{ acct: rafi.acct }]);
  const pb = await project(b, "Zed Project", [{ acct: zed.acct }]);
  await addMembership(b.orgId, a.owner.id, "owner");
  await logThisWeek(rafi.api, pa.id, 3 * 3600, 0);
  for (let d = 0; d < 5; d++) await logThisWeek(zed.api, pb.id, 8 * 3600, d);
  const sakifInA = a.ownerApi;
  const sakifInB = await ctxFor(a.owner, b.orgId);

  // admin control: in Org B the same user sees Zed's 40h
  const inB = await workloadOf(sakifInB);
  expect(inB.people.find((x) => x.userId === zed.acct.id)).toMatchObject({ name: "Zed", totalHours: 40 });

  const { page, ctx } = await signedIn(browser, a.owner);
  await useWorkspace(page, a.orgId);
  await openDashboards(page);
  const rows = workloadRows(page);
  await expect(rows).toHaveCount(2); // Sakif (0h) and Rafi
  await expect(rows.filter({ hasText: "Rafi" })).toContainText("3h / 40h · 8%");
  await expect(rows.filter({ hasText: "Sakif" })).toContainText("0h / 40h · 0%");
  await expect(workload(page).getByText("Zed")).toHaveCount(0);
  await expect(workload(page).getByText("Zed Project")).toHaveCount(0);
  for (const t of ["project 3h", "internal 0h", "team 3h / 80h expected"]) await expect(workload(page).getByText(t, { exact: true })).toBeVisible();
  // the API scopes by the auth context: an orgId query parameter changes nothing
  const plain = await workloadOf(sakifInA);
  const spoof = await workloadOf(sakifInA, `?orgId=${b.orgId}`);
  expect(spoof).toEqual(plain);
  expect(plain.people.map((x) => x.userId).sort()).toEqual([a.owner.id, rafi.acct.id].sort());
  expect(JSON.stringify(spoof)).not.toContain("Zed");
  await ctx.close();
});
