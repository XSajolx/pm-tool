/**
 * Helpers shared by the batch-B specs (rows 83-86, 107-113). Not a spec file. Built on auth-helpers.ts; nothing there changes.
 * Every mutation case runs in a throwaway workspace made by `workspace()`, so the baseline stays read-only.
 */
import { randomBytes } from "node:crypto";
import { expect, type APIRequestContext } from "@playwright/test";
import { bearer, fresh, newWorkspace, rename, tokenFor, withSql, type Account } from "./auth-helpers.js";
import type { OrgRole } from "../../src/seed.js";

export type Ws = {
  orgId: string;
  owner: Account;
  /** Owner's API context (x-org-id = this workspace). */
  ownerApi: APIRequestContext;
  /** Add a member / admin / guest to this workspace; returns the account, its token context and a re-sign-in. */
  add: (role: OrgRole, name?: string) => Promise<{ acct: Account; api: APIRequestContext }>;
};

const open: APIRequestContext[] = [];
/** Dispose every context made through this module (call from afterEach, or ignore: Playwright tears the process down). */
export async function disposeAll() {
  for (const c of open.splice(0)) await c.dispose().catch(() => {});
}

export async function ctxFor(a: Account, orgId: string): Promise<APIRequestContext> {
  const c = await bearer(await tokenFor(a), orgId);
  open.push(c);
  return c;
}

export async function workspace(orgAId: string, name: string, ownerName = "Sakif"): Promise<Ws> {
  const ws = await newWorkspace(orgAId, name);
  await rename(ws.owner.id, ownerName);
  const ownerApi = await ctxFor(ws.owner, ws.orgId);
  return {
    orgId: ws.orgId,
    owner: ws.owner,
    ownerApi,
    add: async (role, who) => {
      const acct = await fresh(ws.orgId, role);
      if (who) await rename(acct.id, who);
      return { acct, api: await ctxFor(acct, ws.orgId) };
    },
  };
}

/** Assert a helper HTTP call succeeded and return its JSON body. */
export async function json<T = any>(res: Awaited<ReturnType<APIRequestContext["get"]>>, label = "helper call"): Promise<T> {
  expect(res.ok(), `${label}: HTTP ${res.status()} ${res.ok() ? "" : await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

export const email = (tag: string) => `${tag}-${randomBytes(4).toString("hex")}@orbit-e2e.test`;

/** Create a space (it gets default statuses and a first list). */
export async function makeSpace(api: APIRequestContext, name: string) {
  return json<{ id: string; firstListId: string }>(await api.post("spaces", { data: { name } }), "create space");
}

export async function makeTask(api: APIRequestContext, listId: string, title: string, extra: Record<string, unknown> = {}) {
  return json<{ id: string; title: string }>(await api.post("tasks", { data: { listId, title, ...extra } }), "create task");
}

/** A project (creates its space, statuses, first list). Needs an admin/owner context. */
export async function makeProject(api: APIRequestContext, name: string, extra: Record<string, unknown> = {}) {
  const p = await json<{ id: string }>(await api.post("projects", { data: { name, ...extra } }), "create project");
  const [row] = await withSql((sql) => sql<{ space_id: string; list_id: string }[]>`select p.space_id, (select id from lists where space_id = p.space_id order by position limit 1) as list_id from projects p where p.id = ${p.id}`); // ARRANGEMENT: ids of the rows the create just made
  return { id: p.id, spaceId: row!.space_id, listId: row!.list_id };
}

export const path = (p: string, method: string) => (r: { url(): string; request(): { method(): string } }) => new URL(r.url()).pathname === `/api/${p}` && r.request().method() === method;

/** Same as `path`, for page.waitForRequest (the predicate receives a Request, not a Response). */
export const requestPath = (p: string, method: string) => (r: { url(): string; method(): string }) => new URL(r.url()).pathname === `/api/${p}` && r.method() === method;

/**
 * Pin what the page's `new Date()` returns to a fixed local time on the run's own local date (default 12:00), so what the web derives from "today"
 * (the Deactivate panel's default date comes from the UTC date, and the end of day is built from it) does not depend on the hour the suite runs at.
 * Playwright's page.clock.install was tried first and does not work for this: with the page clock ahead of the real clock by over an hour (any run before ~11:00
 * with a 12:00 pin) supabase-js sees its access token as expired and the app never settles (TC-86-01/03 timed out at 30 s). So only the no-argument
 * `new Date()` is pinned (it keeps ticking from the pinned instant); Date.now() stays real, which is what token expiry uses.
 * The server keeps its real clock; the pinned instant is on today's date so the end of that day is always after the server's now.
 * E2E_CLOCK_HOUR overrides the hour (used for the stability check in the report).
 */
export async function pinClock(page: import("@playwright/test").Page) {
  const d = new Date();
  d.setHours(Number(process.env.E2E_CLOCK_HOUR ?? 12), 0, 0, 0);
  await page.addInitScript((fixed: number) => {
    const Real = Date;
    const offset = fixed - Real.now();
    class PinnedDate extends Real {
      constructor(...args: any[]) {
        if (args.length === 0) super(Real.now() + offset);
        else super(...(args as [any]));
      }
    }
    (window as any).Date = PinnedDate;
  }, d.getTime());
}
