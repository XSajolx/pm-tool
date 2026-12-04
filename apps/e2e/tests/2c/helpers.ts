/**
 * Helpers shared by the phase 2c specs (CRM). Not a spec file. Built on tests/1a/b-helpers.ts, tests/1b/helpers.ts and tests/2a/helpers.ts; nothing there changes.
 *
 * Every case runs in a throwaway workspace (`crm()`), so the baseline stays read-only and PRO-0001 / "first visit" are true for the workspace.
 * Names always carry a `uid()` suffix. Every helper HTTP call asserts `ok()` before its body is read.
 */
import { expect, request, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { API_URL } from "../../src/stack-env.js";
import { json, withSql, workspace, signedIn, ctxFor, pinClockAt, localDay, dragTo, type Account, type Ws } from "../1b/helpers.js";
import { pdfText, pdfLines } from "../2a/helpers.js";
import { requestPath } from "../1a/b-helpers.js";

export { requestPath, json, withSql, workspace, signedIn, ctxFor, pinClockAt, localDay, dragTo, pdfText, pdfLines };
export type { Account, Ws };

export const MESSAGE_403_ADMIN = "Requires role: owner or admin";

export type Co = { id: string; name: string };
export type Ct = { id: string; fullName: string; isPrimary: boolean; company: { id: string; name: string } | null };
export type Stage = { id: string; name: string; kind: "open" | "won" | "lost"; color: string; probability: number; position: number };
export type DealRow = {
  id: string;
  title: string;
  stageId: string | null;
  probability: number;
  currency: string;
  ownerId: string | null;
  position: number;
  closedAt: string | null;
  value: number;
  nextActionAt: string | null;
  nextActionRemindedAt: string | null;
  nextActionNote: string | null;
  lastActivityAt: string;
  expectedCloseDate: string | null;
  owner: { id: string; name: string } | null;
  project: { id: string; name: string } | null;
};
export type Section = { key: string; title: string; body: string };
export type Version = { id: string; version: number; title: string; total: number; currency: string; sentBy: { id: string; name: string } | null; pdfUrl: string | null; recipients: { id: string; contactId: string | null; name: string; token: string }[] };
export type Prop = {
  id: string;
  number: string;
  title: string;
  status: string;
  currency: string;
  total: number;
  validUntil: string | null;
  currentVersion: number;
  companyId: string | null;
  contactId: string | null;
  templateId: string | null;
  sections: Section[];
  company: { id: string; name: string } | null;
  contact: { id: string; name: string } | null;
  deal: { id: string; title: string } | null;
  versions: Version[];
};
export type Audit = { entries: { action: string; entityType: string; entityId: string; actor: { id: string; name: string } | null; changes: { field: string; from: unknown; to: unknown }[] }[] };

/** A throwaway workspace: owner 'Sakif', plus the named people asked for (admin 'Sajol', member 'Rafi', guests 'Nadia' / 'Kim'). */
export async function crm(orgAId: string, name: string, who: { sajol?: boolean; rafi?: boolean; nadia?: boolean; kim?: boolean } = {}) {
  const ws = await workspace(orgAId, name, "Sakif");
  const sajol = who.sajol ? await ws.add("admin", "Sajol") : undefined;
  const rafi = who.rafi ? await ws.add("member", "Rafi") : undefined;
  const nadia = who.nadia ? await ws.add("guest", "Nadia") : undefined;
  const kim = who.kim ? await ws.add("guest", "Kim") : undefined;
  return { ws, sajol, rafi, nadia, kim };
}

/** Make `acct` (an existing account) an admin of `other`'s workspace, so one account is in two workspaces (inviting an existing account adds the membership at once). */
export async function joinAsAdmin(other: Ws, acct: Account) {
  const res = await other.ownerApi.post("members/invite", { data: { email: acct.email, role: "admin" } });
  expect(res.status(), "invite an existing account").toBeLessThan(300);
  return ctxFor(acct, other.orgId);
}

export const mkCompany = async (api: APIRequestContext, name: string, extra: Record<string, unknown> = {}) => json<Co & { owner: { id: string; name: string } | null }>(await api.post("crm/companies", { data: { name, ...extra } }), `create company ${name}`);
export const mkContact = async (api: APIRequestContext, firstName: string, extra: Record<string, unknown> = {}) => json<Ct>(await api.post("crm/contacts", { data: { firstName, ...extra } }), `create contact ${firstName}`);

/** The org's pipeline stages (the first call seeds the defaults). */
export const stagesOf = async (api: APIRequestContext) => json<Stage[]>(await api.get("crm/deals/stages"), "stages");
export async function stageNamed(api: APIRequestContext, name: string): Promise<Stage> {
  const s = (await stagesOf(api)).find((x) => x.name === name);
  expect(s, `stage ${name}`).toBeTruthy();
  return s!;
}
export const mkDeal = async (api: APIRequestContext, title: string, extra: Record<string, unknown> = {}) => json<DealRow>(await api.post("crm/deals", { data: { title, ...extra } }), `create deal ${title}`);
export const dealOf = async (api: APIRequestContext, id: string) => json<DealRow>(await api.get(`crm/deals/${id}`), "deal");
export const mkProposal = async (api: APIRequestContext, dealId: string, extra: Record<string, unknown> = {}) => json<Prop>(await api.post("crm/proposals", { data: { dealId, ...extra } }), "create proposal");
export const proposalOf = async (api: APIRequestContext, id: string) => json<Prop>(await api.get(`crm/proposals/${id}`), "proposal");
export const sendProposal = async (api: APIRequestContext, id: string, recipients: { contactId?: string; name?: string; email?: string }[]) => json<Prop>(await api.post(`crm/proposals/${id}/send`, { data: { recipients } }), "send proposal");

/** Company + contact + deal (stage Lead unless `stage` is given), the usual "Dotbox website" set-up. */
export async function dotbox(api: APIRequestContext, tag: string, opts: { stage?: string; value?: number } = {}) {
  const company = await mkCompany(api, `Dotbox ${tag}`);
  const kim = await mkContact(api, "Mr.", { lastName: "Kim", title: "CEO", email: `kim-${tag}@dotbox.kr`, phone: "+82 2 1234", companyId: company.id, isPrimary: true });
  const stage = opts.stage ? await stageNamed(api, opts.stage) : undefined;
  const deal = await mkDeal(api, `Dotbox website ${tag}`, { companyId: company.id, contactId: kim.id, value: opts.value ?? 5000, ...(stage ? { stageId: stage.id } : {}) });
  return { company, kim, deal };
}

/** The error message of a refused call (NestJS puts it in `message`). */
export async function refusal(res: Awaited<ReturnType<APIRequestContext["get"]>>): Promise<string> {
  const b = (await res.json()) as { message?: string | string[] };
  return Array.isArray(b.message) ? b.message.join("; ") : (b.message ?? "");
}

/** A matcher for page.waitForResponse (exact pathname under /api, plus method). */
export const apiCall = (p: string | RegExp, method: string) => (r: { url(): string; request(): { method(): string } }) => {
  const pathname = new URL(r.url()).pathname.replace(/^\/api\//, "");
  return r.request().method() === method && (typeof p === "string" ? pathname === p : p.test(pathname));
};

/** The audit log (admin only) entries about one entity. */
export async function auditOf(admin: APIRequestContext, entityType: string, entityId: string) {
  const a = await json<Audit>(await admin.get(`audit?entityType=${entityType}&limit=200`), "audit");
  return a.entries.filter((e) => e.entityId === entityId);
}

/** A bare API context without credentials. */
export async function anonymousApi(): Promise<APIRequestContext> {
  return request.newContext({ baseURL: `${API_URL}/` });
}

/** `2026-07-04` for a Date, the UTC date the pages slice out of an ISO string. */
export const utcDay = (d: Date) => d.toISOString().slice(0, 10);

/** Local short date as the pages print it ("Dec 1"). */
export const shortDate = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });

/* ---------------- UI ---------------- */

/** The pipeline column of a stage, found from its name in the column header. */
export const column = (page: Page, stage: string): Locator => page.getByText(stage, { exact: true }).first().locator("xpath=../../..");
/** A deal card on the board (the card body holds the title, company, value, probability and owner initials). */
export const card = (page: Page, title: string): Locator => page.getByText(title, { exact: true }).first().locator("xpath=..");

/** Open a deal's drawer by URL, the way the inbox link does. */
export async function openDeal(page: Page, id: string, title: string): Promise<Locator> {
  await page.goto(`/crm/deals?deal=${id}`);
  const drawer = page.locator("aside").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  await expect(drawer).toBeVisible();
  return drawer;
}

/** Sign in through the form in a fresh context; the page's `new Date()` is pinned to the run date at noon unless `pin` is false. */
export const signIn = (browser: Parameters<typeof signedIn>[0], acct: Account, pin = true) => signedIn(browser, acct, { pin });

/* ---------------- batch 9b: public proposal links, portal, client-visible ---------------- */
import { test } from "../../src/fixtures.js";
import { anonymous } from "../2a/helpers.js";
import { makeProject, makeTask } from "../1a/b-helpers.js";
import { createDoc, getDoc, docOf, para, callout, type Doc, type PmNode } from "../1c/helpers.js";

export { anonymous, makeProject, makeTask, createDoc, getDoc, docOf, para, callout };
export type { Doc, PmNode };

export const HEX48 = /^[0-9a-f]{48}$/;
export const NOT_VALID = "This link is not valid";

export type Notif = { id: string; verb: string; title: string; body: string | null; entityType: string; entityId: string; createdAt: string };
/** The receiver's live inbox rows (the API returns up to 200, newest first). */
export const notificationsOf = async (api: APIRequestContext) => json<Notif[]>(await api.get("notifications"), "notifications");
export const countTitled = (rows: Notif[], title: string) => rows.filter((n) => n.title === title).length;

/** A public (no credentials) call that does not throw on non-2xx: status, parsed JSON (or null) and the raw text. */
export async function publicCall(method: "get" | "post", p: string, data?: unknown) {
  const anon = await anonymousApi();
  try {
    const res = method === "get" ? await anon.get(p) : await anon.post(p, { data });
    const text = await res.text();
    let body: any = null;
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: res.status(), body, text };
  } finally {
    await anon.dispose();
  }
}

/**
 * Open a public token page in a fresh context with no storage state. `ready` must become visible; if the page sticks (an earlier batch saw the
 * portal stay on "Opening your portal…" while the API answered 200) only the page load is retried, and each retry is annotated.
 */
export async function openAnon(browser: Parameters<typeof anonymous>[0], url: string, ready: (p: Page) => Locator, opts: { clock?: boolean; before?: (p: Page) => void; safeToReload?: () => Promise<boolean> } = {}) {
  const { page, ctx } = await anonymous(browser);
  if (opts.clock) await pinClockAt(page);
  opts.before?.(page);
  const retries = await gotoReady(page, url, ready, opts.safeToReload);
  return { page, ctx, retries };
}

/** goto + wait for `ready`, retrying only the page load (annotated) when the page sticks. Returns the number of retries. */
/** `safeToReload`: asked before each retry; false = the page already reached the API (e.g. a view was counted), so keep waiting instead of reloading. */
export async function gotoReady(page: Page, url: string, ready: (p: Page) => Locator, safeToReload?: () => Promise<boolean>): Promise<number> {
  await page.goto(url);
  let retries = 0;
  for (;;) {
    try {
      await expect(ready(page)).toBeVisible({ timeout: 15_000 });
      return retries;
    } catch (e) {
      if (retries === 3) throw e;
      if (safeToReload && !(await safeToReload())) {
        await expect(ready(page)).toBeVisible({ timeout: 60_000 });
        return retries;
      }
      retries++;
      test.info().annotations.push({ type: "note", description: `T13: public page ${url.replace(/\/(p|portal)\/[^/?]+/, "/$1/<token>")} did not render within 15 s; the page load was retried (retry ${retries}); every verdict assertion runs after the retry` });
      await page.reload();
    }
  }
}

export const tokenOfLink = (link: string) => link.split("/").pop()!;

export const mkMilestone = async (api: APIRequestContext, projectId: string, name: string, extra: Record<string, unknown> = {}) =>
  json<{ id: string; name: string; clientVisible: boolean }>(await api.post(`projects/${projectId}/milestones`, { data: { name, ...extra } }), `milestone ${name}`);
export const milestonesOf = async (api: APIRequestContext, projectId: string) => json<{ id: string; name: string; clientVisible: boolean }[]>(await api.get(`projects/${projectId}/milestones`), "milestones");

/** Stage names for a project (in order), the first `completed`, the second `active`. */
export async function mkStages(api: APIRequestContext, projectId: string, names: string[]) {
  const out: { id: string; name: string }[] = [];
  for (const n of names) out.push(await json<{ id: string; name: string }>(await api.post(`projects/${projectId}/stages`, { data: { name: n } }), `stage ${n}`));
  return out;
}
export const setStage = async (api: APIRequestContext, id: string, status: "not_started" | "active" | "completed") => json(await api.patch(`stages/${id}`, { data: { status } }), `stage → ${status}`);

/** Move a task to a status of the given category (done stamps completedAt). */
export async function setTaskCategory(api: APIRequestContext, spaceId: string, taskId: string, category: "done" | "active" | "not_started") {
  const st = (await json<{ id: string; name: string; category: string }[]>(await api.get(`spaces/${spaceId}/statuses`), "statuses")).find((s) => s.category === category);
  expect(st, `a ${category} status`).toBeTruthy();
  return json(await api.patch(`tasks/${taskId}`, { data: { statusId: st!.id } }), `task → ${category}`);
}

export type AccessRow = { id: string; email: string; name: string | null; projectIds: string[]; status: "active" | "expired" | "revoked"; expiresAt: string | null; revokedAt: string | null; link: string; lastOpenedAt: string | null; lastSentAt: string | null };
/** Invite a client without sending mail (the sink-free arrangement); returns the access row and its token. */
export async function inviteClient(api: APIRequestContext, projectIds: string[], extra: Record<string, unknown> = {}) {
  const email = `client-${Math.random().toString(36).slice(2, 10)}@orbit-e2e.test`;
  const row = await json<AccessRow>(await api.post("portal/access", { data: { email, name: "Mr. Kim", projectIds, send: false, ...extra } }), "invite client");
  return { row, token: tokenOfLink(row.link) };
}
export const accessOf = async (api: APIRequestContext, projectId: string) => json<AccessRow[]>(await api.get(`portal/access?projectId=${projectId}`), "access list");

/** What the portal API says for one project (the guest read; it logs an 'opened' event). */
export const guestProject = (token: string, projectId: string) => publicCall("get", `public/portal/${token}/projects/${projectId}`);

/** A portal-ready "Riverside": 3 stages (1 completed, 1 active), 2 client-visible milestones, 4 client-visible tasks (1 completed), 1 client-visible doc "Scope". */
export async function riverside(admin: APIRequestContext, opts: { leadId?: string; name?: string; docContent?: PmNode } = {}) {
  const name = opts.name ?? "Riverside";
  // a default stage template of exactly three stages, so the new project starts with them
  await json(await admin.post("stage-templates", { data: { name: `Riverside ${Math.random().toString(36).slice(2, 8)}`, stages: ["Discovery", "Design", "Build"], isDefault: true } }), "stage template");
  const p = await makeProject(admin, name, opts.leadId ? { leadId: opts.leadId } : {});
  const stages = await json<{ id: string; name: string }[]>(await admin.get(`projects/${p.id}/stages`), "project stages");
  expect(stages.map((s) => s.name)).toEqual(["Discovery", "Design", "Build"]);
  await setStage(admin, stages[0]!.id, "completed");
  await setStage(admin, stages[1]!.id, "active");
  const ms = [await mkMilestone(admin, p.id, "Design sign-off", { clientVisible: true, targetDate: "2027-03-01T00:00:00.000Z" }), await mkMilestone(admin, p.id, "Launch", { clientVisible: true, targetDate: "2027-04-01T00:00:00.000Z" })];
  const tasks: { id: string; title: string }[] = [];
  for (const t of ["Homepage wireframes", "Brand audit", "Content outline", "Kickoff notes"]) {
    const made = await makeTask(admin, p.listId, t);
    await json(await admin.patch(`tasks/${made.id}`, { data: { clientVisible: true } }), "flag task client-visible");
    tasks.push(made);
  }
  await setTaskCategory(admin, p.spaceId, tasks[3]!.id, "done");
  const content = opts.docContent ?? docOf(para("Scope paragraph"));
  const doc = await createDoc(admin, { title: "Scope", content, body: "Scope paragraph", projectId: p.id });
  await json(await admin.patch(`documents/${doc.id}`, { data: { clientVisible: true } }), "flag doc client-visible");
  const { row, token } = await inviteClient(admin, [p.id]);
  return { project: p, stages, milestones: ms, tasks, doc, access: row, token };
}

/** A doc's clientVisible flag as the API returns it (the shared Doc type of tests/1c does not list it). */
export const docVisible = async (api: APIRequestContext, id: string) => ((await getDoc(api, id)) as unknown as { clientVisible: boolean }).clientVisible;

/* ---------------- batch 9c: contracts and portal decisions (additive) ---------------- */

/** A public call with request headers; it does not throw on non-2xx and also returns the raw bytes. */
export async function publicRaw(method: "get" | "post", p: string, opts: { data?: unknown; headers?: Record<string, string> } = {}) {
  const anon = await request.newContext({ baseURL: `${API_URL}/`, extraHTTPHeaders: opts.headers ?? {} });
  try {
    const res = method === "get" ? await anon.get(p) : await anon.post(p, { data: opts.data });
    const bytes = await res.body();
    const text = bytes.toString("utf8");
    let body: any = null;
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: res.status(), body, text, bytes, contentType: res.headers()["content-type"] ?? "" };
  } finally {
    await anon.dispose();
  }
}

/** The message of a publicCall/publicRaw refusal. */
export const messageOf = (r: { body: any }): string => (Array.isArray(r.body?.message) ? r.body.message.join("; ") : (r.body?.message ?? ""));

export type ContractSigner = {
  id: string;
  role: "client" | "company";
  name: string;
  email: string | null;
  contactId: string | null;
  userId: string | null;
  token: string | null;
  sentAt: string | null;
  viewedAt: string | null;
  viewCount: number;
  signedAt: string | null;
  signatureType: "typed" | "drawn" | null;
  signatureName: string | null;
  signatureTitle: string | null;
  signatureImage: string | null;
  signatureIp: string | null;
  declinedAt: string | null;
  declineReason: string | null;
};
export type ContractEvent = { id: string; kind: string; detail: string | null; at: string; ip: string | null; actor: { id: string; name: string } | null; signer: { id: string; name: string; role: string } | null };
export type ContractRow = {
  id: string;
  number: string;
  title: string;
  kind: string;
  status: "draft" | "sent" | "viewed" | "signed" | "declined" | "expired";
  fields: { fee?: number | null; currency?: string; startDate?: string | null; endDate?: string | null; custom?: Record<string, string> };
  validUntil: string | null;
  requireCountersign: boolean;
  sentAt: string | null;
  viewedAt: string | null;
  signedAt: string | null;
  declinedAt: string | null;
  declineReason: string | null;
  expiredAt: string | null;
  pdfKey: string | null;
  templateId: string | null;
  company: { id: string; name: string } | null;
  contact: { id: string; name: string; email: string | null } | null;
  deal: { id: string; title: string } | null;
  project: { id: string; name: string } | null;
  createdBy: { id: string; name: string } | null;
  sections: Section[];
  rendered: Section[] | null;
  signers: ContractSigner[];
  events: ContractEvent[];
};
export type ContractTemplate = { id: string; name: string; kind: string; description: string | null; sections: Section[]; isDefault: boolean; archivedAt: string | null };

export const mkContract = async (api: APIRequestContext, data: Record<string, unknown> = {}) => json<ContractRow>(await api.post("crm/contracts", { data }), "create contract");
export const contractOf = async (api: APIRequestContext, id: string) => json<ContractRow>(await api.get(`crm/contracts/${id}`), "contract");
export const contractAct = async (api: APIRequestContext, id: string, action: "send" | "reopen") => json<ContractRow>(await api.post(`crm/contracts/${id}/${action}`), `contract ${action}`);
export const contractTemplatesOf = async (api: APIRequestContext) => json<ContractTemplate[]>(await api.get("crm/contract-templates"), "contract templates");
export const clientSigners = (c: ContractRow) => c.signers.filter((s) => s.role === "client");
export const tokenOfSigner = (c: ContractRow, name: string) => {
  const s = c.signers.find((x) => x.role === "client" && x.name === name);
  expect(s?.token, `a token for signer ${name}`).toBeTruthy();
  return s!.token!;
};
/** The same 1x1 PNG a canvas would export, as a data URL. */
export const TINY_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
export const typedSignature = (name: string, extra: Record<string, unknown> = {}) => ({ signatureType: "typed", name, agreed: true, ...extra });
export const publicContractPath = (token: string) => `public/contracts/${token}`;

/** Company "Dotbox" with Kim (kim@dotbox.kr, primary) and, when asked, Lee; the names are exact because the case texts quote them. */
export async function dotboxCrm(api: APIRequestContext, opts: { lee?: boolean; companyName?: string } = {}) {
  const company = await mkCompany(api, opts.companyName ?? "Dotbox");
  const kim = await mkContact(api, "Kim", { email: "kim@dotbox.kr", companyId: company.id, isPrimary: true });
  const lee = opts.lee ? await mkContact(api, "Lee", { email: "lee@dotbox.kr", companyId: company.id }) : undefined;
  return { company, kim, lee };
}

/** The signature_user_agent a client signer left: no API exposes it (the signer shape stops at signatureIp). */
export const signerUserAgent = async (signerId: string) => (await withSql((sql) => sql<{ ua: string | null }[]>`select signature_user_agent as ua from contract_signers where id = ${signerId}`))[0]!.ua;

export const notesOf = async (api: APIRequestContext, entity: "deal" | "company" | "contact", id: string) => json<{ id: string; body: string; kind: string }[]>(await api.get(`crm/notes/${entity}/${id}`), "notes");

/** Rows of the receiver's inbox about one entity with one verb. */
export const inboxRows = (rows: Notif[], entityId: string, verb: string) => rows.filter((n) => n.entityId === entityId && n.verb === verb);
