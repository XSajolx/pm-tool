/**
 * Helpers shared by the phase 1b specs. Not a spec file. Built on tests/1a/auth-helpers.ts and b-helpers.ts; nothing there changes.
 * Every mutating case builds its own throwaway workspace (`workspace()` + `project()`), so the baseline Riverside / Harbour / Acme Site stay read-only.
 */
import { expect, type APIRequestContext, type Browser, type Locator, type Page } from "@playwright/test";
import { WEB_URL } from "../../src/stack-env.js";
import { uiSignIn, withSql, type Account } from "../1a/auth-helpers.js";
import { ctxFor, json, makeProject, makeTask, path, pinClock, requestPath, workspace, type Ws } from "../1a/b-helpers.js";

export { ctxFor, json, makeTask, path, pinClock, requestPath, workspace, withSql };
export type { Account, Ws };

export type ProjectRole = "lead" | "contributor" | "viewer";
export type Project = { id: string; spaceId: string; listId: string };

/** A project in the workspace with the given team (default contributor). Needs the workspace owner's context. */
export async function project(ws: Ws, name: string, team: { acct: Account; role?: ProjectRole }[] = [], extra: Record<string, unknown> = {}): Promise<Project> {
  const p = await makeProject(ws.ownerApi, name, extra);
  for (const m of team) {
    await json(await ws.ownerApi.post(`projects/${p.id}/members`, { data: { userIds: [m.acct.id] } }), "add project member");
    if (m.role && m.role !== "contributor") await json(await ws.ownerApi.patch(`projects/${p.id}/members/${m.acct.id}/role`, { data: { role: m.role } }), "set project role");
  }
  return p;
}

/** Real sign-in through the form in its own browser context (the caller closes `ctx`). */
export async function signedIn(browser: Browser, acct: Account, opts: { pin?: boolean } = {}): Promise<{ page: Page; ctx: Awaited<ReturnType<Browser["newContext"]>> }> {
  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  if (opts.pin) await pinClockAt(page);
  await uiSignIn(page, acct.email, acct.password);
  return { page, ctx };
}

export async function statusesOf(api: APIRequestContext, spaceId: string) {
  return json<{ id: string; name: string; category: string }[]>(await api.get(`spaces/${spaceId}/statuses`), "statuses");
}

export type TaskRow = {
  id: string;
  title: string;
  reference: string | null;
  statusId: string | null;
  priority: string | null;
  startDate: string | null;
  dueDate: string | null;
  completedAt: string | null;
  assignees: { user: { id: string; name: string } }[];
  subtasks: unknown[];
  tags?: { id: string; name: string }[];
};

export async function taskById(api: APIRequestContext, id: string) {
  return json<TaskRow>(await api.get(`tasks/${id}`), "get task");
}

export async function tasksOfList(api: APIRequestContext, listId: string) {
  return json<TaskRow[]>(await api.get(`tasks?listId=${listId}`), "list tasks");
}

export async function activityOf(api: APIRequestContext, taskId: string) {
  return json<{ entries?: any[] } | any[]>(await api.get(`tasks/${taskId}/activity`), "task activity");
}

/** Multipart upload to POST /files. */
export async function upload(api: APIRequestContext, taskId: string, name: string, mimeType: string, buffer: Buffer) {
  return api.post("files", { multipart: { file: { name, mimeType, buffer }, taskId } });
}

/** A valid 1x1 PNG padded (after IEND, which decoders ignore) to `bytes`. */
export function pngBuffer(bytes: number): Buffer {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  return Buffer.concat([png, Buffer.alloc(Math.max(0, bytes - png.length))]);
}

/** A small PDF-looking file padded to `bytes` (the app only reads the mime type and size). */
export function pdfBuffer(bytes: number): Buffer {
  const head = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");
  return Buffer.concat([head, Buffer.alloc(Math.max(0, bytes - head.length), 0x20)]);
}

/** Local calendar day as YYYY-MM-DD, `offsetDays` from today (the browser and this process share the machine's zone). */
export function localDay(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export const midnightUtc = (day: string) => `${day}T00:00:00.000Z`;

export { expect };

/** Pointer drag with intermediate moves (dnd-kit's PointerSensor needs > 5 px of travel). `hold` runs while the pointer is over the target, before the drop. */
export async function dragTo(page: Page, source: Locator, target: Locator, hold?: () => Promise<void>) {
  const s = (await source.boundingBox())!;
  const t = (await target.boundingBox())!;
  const sx = s.x + s.width / 2;
  const sy = s.y + s.height / 2;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(sx + 12, sy + 12, { steps: 4 });
  await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2, { steps: 20 });
  if (hold) await hold();
  await page.mouse.up();
}

/** The run's "today" for month-relative cases: E2E_CLOCK_DATE (YYYY-MM-DD, used for the month-boundary stability checks) or the real date. */
export function runDate(): Date {
  const e = process.env.E2E_CLOCK_DATE;
  const d = e ? new Date(`${e}T12:00:00`) : new Date();
  d.setHours(12, 0, 0, 0);
  return d;
}

/** Like pinClock (only the no-argument `new Date()` is pinned, Date.now stays real so token expiry is unaffected) but honours E2E_CLOCK_DATE. */
export async function pinClockAt(page: Page) {
  const fixed = runDate().getTime();
  await page.addInitScript((f: number) => {
    const Real = Date;
    const offset = f - Real.now();
    class PinnedDate extends Real {
      constructor(...args: any[]) {
        if (args.length === 0) super(Real.now() + offset);
        else super(...(args as [any]));
      }
    }
    (window as any).Date = PinnedDate;
  }, fixed);
}
