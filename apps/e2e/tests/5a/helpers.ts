/**
 * Helpers shared by the phase 5a specs (task templates, bulk actions, recurring tasks, CRM links, stage templates). Not a spec file.
 * Built on tests/4a/helpers.ts (UTC / en-US browsers pinned to the run's own day), tests/2c/helpers.ts (CRM, portal) and tests/1b/helpers.ts; nothing there changes.
 *
 * Every case runs in a throwaway workspace (`workspace()`), so the baseline stays read-only and per-organisation flags (the default stage template) belong to the test.
 * Dates the SERVER derives from its own clock (recurrence) are chosen relative to the run's UTC day, away from any boundary; dates the case fixes in the data
 * (project start dates, due dates read back from offsets) stay literal, because the product computes them from the data and not from the clock.
 */
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { json, makeTask, project, statusesOf, taskById, tasksOfList, activityOf, workspace, withSql, type Ws, type Account } from "../1b/helpers.js";
import { mkMilestone, mkStages, mkCompany, mkContact, stageNamed, mkDeal, refusal, inviteClient, guestProject, openAnon, anonymous, publicCall } from "../2c/helpers.js";
import { apiCall, midnight, utcDay, signedIn, shortDate, DAY_MS } from "../4a/helpers.js";

export { json, makeTask, project, statusesOf, taskById, tasksOfList, activityOf, workspace, withSql, mkMilestone, mkStages, mkCompany, mkContact, stageNamed, mkDeal, refusal, inviteClient, guestProject, openAnon, anonymous, publicCall, apiCall, midnight, utcDay, signedIn, shortDate, DAY_MS, expect };
export type { Ws, Account };

export const MESSAGE_403_ADMIN = "Requires role: owner or admin";

export type FullTask = {
  id: string;
  title: string;
  listId: string;
  statusId: string | null;
  stageId: string | null;
  milestoneId: string | null;
  priority: string | null;
  startDate: string | null;
  dueDate: string | null;
  completedAt: string | null;
  recurrence: string | null;
  recurrenceInterval: number;
  recurredFromId: string | null;
  timeEstimateMinutes: number | null;
  description: string | null;
  companyId: string | null;
  contactId: string | null;
  dealId: string | null;
  parentTaskId: string | null;
  stage: { id: string; name: string } | null;
  milestone: { id: string; name: string; targetDate: string | null } | null;
  company: { id: string; name: string } | null;
  contact: { id: string; firstName: string; lastName: string | null } | null;
  deal: { id: string; title: string } | null;
  assignees: { user: { id: string; name: string } }[];
  subtasks: { id: string; title: string; dueDate: string | null; statusId: string | null; listId: string; assignees: unknown[] }[];
  tags: { id: string; name: string }[];
};
export const fullTask = async (api: APIRequestContext, id: string) => json<FullTask>(await api.get(`tasks/${id}`), "get task");

/** The project's stage of this name; created when the project does not have it yet. */
export async function ensureStage(api: APIRequestContext, projectId: string, name: string) {
  const have = (await json<{ id: string; name: string }[]>(await api.get(`projects/${projectId}/stages`), "stages")).filter((s) => s.name === name);
  if (have.length) return have[0]!;
  return (await mkStages(api, projectId, [name]))[0]!;
}

export const statusIdOf = async (api: APIRequestContext, spaceId: string, name: string) => {
  const s = (await statusesOf(api, spaceId)).find((x) => x.name === name);
  expect(s, `status ${name}`).toBeTruthy();
  return s!.id;
};

export const mkTag = async (api: APIRequestContext, name: string) => json<{ id: string; name: string }>(await api.post("tags", { data: { name } }), `tag ${name}`);

/** A task template as GET /task-templates returns it. */
export type TaskTemplate = {
  id: string;
  name: string;
  taskCount: number;
  subtaskCount: number;
  milestoneCount: number;
  items: { title: string; dueOffsetDays: number | null; stageName: string | null; milestoneName: string | null; tags: string[]; subtasks: { title: string; dueOffsetDays: number | null }[] }[];
  milestones: { name: string; offsetDays: number | null }[];
};
export const templatesOf = async (api: APIRequestContext) => json<TaskTemplate[]>(await api.get("task-templates"), "task templates");
export const mkTemplate = async (api: APIRequestContext, listId: string, name: string) => json<{ id: string; name: string }>(await api.post("task-templates/from-list", { data: { listId, name } }), `template ${name}`);

export type StageTemplate = { id: string; name: string; stages: string[]; isDefault: boolean };
export const stageTemplatesOf = async (api: APIRequestContext) => json<StageTemplate[]>(await api.get("stage-templates"), "stage templates");
export const mkStageTemplate = async (api: APIRequestContext, name: string, stages: string[], isDefault = false) => json<StageTemplate>(await api.post("stage-templates", { data: { name, stages, isDefault } }), `stage template ${name}`);

/** The list-view row of a task (the row is a role=button holding the "Select task" checkbox). */
export const listRow = (page: Page, title: string): Locator => page.getByRole("button").filter({ hasText: title }).filter({ has: page.getByRole("checkbox", { name: "Select task" }) });

/** Company "Dotbox", contact "Mr. Kim" and deal "Website redesign" (stage Proposal) as the cases quote them. Distinct names (sentinels) can be passed in. */
export async function dotboxSet(api: APIRequestContext, names: { company?: string; last?: string; deal?: string } = {}) {
  const company = await mkCompany(api, names.company ?? "Dotbox");
  const kim = await mkContact(api, "Mr.", { lastName: names.last ?? "Kim", companyId: company.id, isPrimary: true });
  const stage = await stageNamed(api, "Proposal");
  const deal = await mkDeal(api, names.deal ?? "Website redesign", { companyId: company.id, contactId: kim.id, stageId: stage.id });
  return { company, kim, deal, stage };
}

/** The run's own UTC day, `n` days away, as a midnight timestamp. */
export const dayIso = (n: number) => midnight(utcDay(n));

/** Org "B": a second throwaway workspace with an admin who is NOT in the first one. */
export async function otherOrg(orgAId: string, name: string) {
  const ws = await workspace(orgAId, name, "Omar");
  const admin = await ws.add("admin", "Omar B");
  return { ws, admin };
}
