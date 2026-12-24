import { z, type ZodTypeAny } from "zod";
import type { IntegrationContext, IntegrationScope } from "./integration-api.types.js";
import { commentSchema, linkSchema, patchTaskSchema, type IntegrationApiService } from "./integration-api.service.js";
import { auditQuerySchema, type IntegrationReadService } from "./integration-read.service.js";
import { createListSchema, createProjectSchema, createStatusSchema, createTaskSchema, type IntegrationWriteService } from "./integration-write.service.js";

export interface McpDeps {
  api: IntegrationApiService;
  read: IntegrationReadService;
  write: IntegrationWriteService;
}

export interface McpToolDef {
  name: string;
  description: string;
  /** null = any valid token. Checked exactly like the REST twin. */
  scope: IntegrationScope | null;
  input: ZodTypeAny;
  run: (deps: McpDeps, ctx: IntegrationContext, input: any) => Promise<unknown> | unknown;
}

const id = z.string().uuid();
const none = z.object({}).strict();

/** Each tool mirrors one REST route (see docs/integration-gateway/api.md). */
export const MCP_TOOLS: McpToolDef[] = [
  { name: "whoami", description: "This token's workspace, name, scopes and project limits.", scope: null, input: none, run: (d, c) => d.read.me(c) },
  { name: "list_members", description: "Active workspace members (ids for assignee_ids).", scope: "members:read", input: none, run: (d, c) => d.read.members(c) },
  { name: "list_projects", description: "Projects this token can see.", scope: "projects:read", input: none, run: (d, c) => d.read.listProjects(c) },
  {
    name: "get_project",
    description: "One project with its lists and statuses (ids for create_task).",
    scope: "projects:read",
    input: z.object({ project_id: id }).strict(),
    run: (d, c, i) => d.read.getProject(c, i.project_id),
  },
  { name: "create_project", description: "Create a project (workspace-wide tokens only). Returns it with its default list and statuses.", scope: "projects:write", input: createProjectSchema, run: (d, c, i) => d.write.createProject(c, i) },
  {
    name: "create_list",
    description: "Add a list to a project.",
    scope: "projects:write",
    input: createListSchema.extend({ project_id: id }),
    run: (d, c, { project_id, ...rest }) => d.write.createList(c, project_id, rest),
  },
  {
    name: "create_status",
    description: "Add a status to a project; position 0 puts it first.",
    scope: "projects:write",
    input: createStatusSchema.extend({ project_id: id }),
    run: (d, c, { project_id, ...rest }) => d.write.createStatus(c, project_id, rest),
  },
  {
    name: "list_tasks",
    description: "Tasks ordered by updated_at; pass next_cursor back to page or poll.",
    scope: "tasks:read",
    input: z
      .object({
        updated_since: z.string().datetime({ offset: true }).optional(),
        project_ids: z.array(id).min(1).max(200).optional(),
        cursor: z.string().max(500).optional(),
        limit: z.number().int().min(1).max(200).default(100),
      })
      .strict(),
    run: (d, c, i) => d.api.listTasks(c, { ...i, project_ids: i.project_ids }),
  },
  { name: "get_task", description: "One task.", scope: "tasks:read", input: z.object({ task_id: id }).strict(), run: (d, c, i) => d.api.getTask(c, i.task_id) },
  {
    name: "create_task",
    description: "Create a task or (with parent_task_id) a subtask; one level of subtasks only.",
    scope: "tasks:write",
    input: createTaskSchema,
    run: (d, c, i) => d.write.createTask(c, i),
  },
  {
    name: "update_task",
    description: "Change a task: title, description, status, assignees, estimate, priority, due date.",
    scope: "tasks:write",
    input: z.object({ task_id: id, changes: patchTaskSchema }).strict(),
    run: (d, c, i) => d.api.patchTask(c, i.task_id, i.changes),
  },
  { name: "trash_task", description: "Move a task to Trash (restorable for 30 days).", scope: "tasks:write", input: z.object({ task_id: id }).strict(), run: (d, c, i) => d.write.trashTask(c, i.task_id) },
  {
    name: "add_comment",
    description: "Comment on a task.",
    scope: "comments:write",
    input: commentSchema.extend({ task_id: id }),
    run: (d, c, i) => d.api.addComment(c, i.task_id, i.body),
  },
  {
    name: "add_link",
    description: "Attach an http(s) link to a task.",
    scope: "tasks:write",
    input: linkSchema.extend({ task_id: id }),
    run: (d, c, i) => d.api.addLink(c, i.task_id, { url: i.url, ...(i.title ? { title: i.title } : {}) }),
  },
  {
    name: "list_my_audit",
    description: "This token's own call history; outcome \"issues\" for failures only.",
    scope: "audit:read",
    input: auditQuerySchema.omit({ token_id: true }).strict(),
    run: (d, c, i) => d.read.audit(c.orgId, i, c.tokenId),
  },
];

export const MCP_TOOL_NAMES = MCP_TOOLS.map((t) => t.name);
