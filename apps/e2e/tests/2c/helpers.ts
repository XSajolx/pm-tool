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
