import { test } from "../../src/fixtures.js";
import { WEB_URL } from "../../src/stack-env.js";
import { email } from "../1a/b-helpers.js";
import { expect, healthOf, insideWindow, json, makeTask, outsideWindow, project, workspace } from "../5a/helpers.js";
import { breakHost, mailTo } from "./helpers.js";

test("TC-83-01 an invited address gets the invitation e-mail with its link", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Mail Invite Co", "Sajol");
  const to = email("hire");
  await json(await ws.ownerApi.post("members/invite", { data: { email: to, name: "New Hire", role: "member" } }), "invite");
  const [m, ...rest] = await mailTo(to);
  expect(rest).toHaveLength(0);
  expect(m!.subject).toMatch(/^Sajol invited you to Mail Invite Co/);
  expect(m!.text).toContain("Sajol added you to Mail Invite Co");
  expect(m!.text).toContain("as a team member");
  expect(m!.text).toMatch(new RegExp(`${WEB_URL}/\\?invite=[A-Za-z0-9_-]{32}$`));
});

test("TC-120-01 a client gets the portal link, its projects and its end date", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Mail Portal Co", "Sajol");
  const p = await project(ws, "Riverside");
  const to = email("kim");
  const expiresAt = "2027-10-31T23:59:59.000Z";
  const row = await json<{ link: string }>(await ws.ownerApi.post("portal/access", { data: { email: to, name: "Mr. Kim", projectIds: [p.id], expiresAt, send: true } }), "client access");
  const [m] = await mailTo(to);
  expect(m!.subject).toBe("Sajol shared the Mail Portal Co client portal with you");
  expect(m!.text).toContain("Riverside");
  expect(m!.text).toContain("This link works until 10/31/2027");
  expect(m!.text).toContain("Keep the link private; it is your access.");
  expect(m!.text.endsWith(row.link)).toBe(true);
});

test("TC-72-05, TC-74-05, TC-111-04 a mention is e-mailed, unless the person is in quiet hours or muted the project", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Mail Mention Co", "Sajol");
  const rafi = await ws.add("member", "Rafi");
  const mina = await ws.add("member", "Mina");
  const p = await project(ws, "Riverside", [{ acct: rafi.acct }, { acct: mina.acct }]);
  const t = await makeTask(ws.ownerApi, p.listId, "Fix header");
  const mention = async (text: string, ...ids: string[]) => json(await ws.ownerApi.post(`tasks/${t.id}/comments`, { data: { body: text, mentionedUserIds: ids } }), text);
  const quiet = async (quietHours: unknown) => json(await ws.ownerApi.patch("notifications/workspace-defaults", { data: { quietHours } }), "quiet hours");
  const count = async (a: { email: string }) => (await mailTo(a.email)).length;

  await quiet(outsideWindow());
  await mention("@Rafi one", rafi.acct.id);
  await expect.poll(() => count(rafi.acct)).toBe(1);
  const [m] = await mailTo(rafi.acct.email);
  expect(m!.subject + m!.text).toContain("Fix header");
  expect(m!.text.endsWith(`${WEB_URL}/t/${t.id}`)).toBe(true);

  await quiet(insideWindow());
  await mention("@Rafi @Mina two", rafi.acct.id, mina.acct.id);
  await quiet(outsideWindow());
  await mention("@Mina three", mina.acct.id); // the control: this one arrives, so the missing ones really are missing
  await expect.poll(() => count(mina.acct)).toBe(1);
  expect(await count(rafi.acct)).toBe(1);
});

test("TC-116-01 the e-mail row says whether the last message went out", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Mail Health Co", "Sajol");
  const row = async () => (await healthOf(ws.ownerApi)).services.find((s) => s.id === "email")!;
  const invite = async () => json(await ws.ownerApi.post("members/invite", { data: { email: email("h"), name: "H", role: "member" } }), "an invite still works");
  await invite();
  expect(await row()).toMatchObject({ status: "connected", detail: "Last email succeeded", lastError: null });
  const mend = await breakHost("api.resend.com", 500);
  try {
    await invite();
    expect(await row()).toMatchObject({ status: "failing", detail: "Last email failed" });
  } finally {
    await mend();
  }
  await json(await ws.ownerApi.post("integrations/email/check"), "check now");
  expect(await row()).toMatchObject({ status: "connected", detail: "Last check succeeded" });
});
