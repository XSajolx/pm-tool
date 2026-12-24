import { useLayoutEffect, useRef, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { api, type Member, type Priority, type Status } from "../lib/api.js";
import { Avatar, PRIORITY } from "./ui.js";
import { TaskCollaboration } from "./TaskCollaboration.js";
import { CrmLinkField, CycleField, MilestoneField, StageField, SubtasksSection, TagsField, TrackTimeButton } from "./TaskExtras.js";
import { DocsTab } from "./DocsTab.js";
import { CustomFieldsPanel } from "./CustomFieldsPanel.js";
import { LinkedFiles } from "./LinkedFiles.js";
import { useEscape } from "../lib/useEscape.js";
import { useAuth } from "../lib/auth.js";
import { fmtDuration } from "../lib/format.js";

interface Props {
  taskId: string;
  listId: string;
  spaceId?: string;
  statuses: Status[];
  members: Member[];
  onClose: () => void;
}

export function TaskDetail({ taskId, listId, spaceId, statuses, members, onClose }: Props) {
  const qc = useQueryClient();
  const { role } = useAuth();
  const canDelete = role === "owner" || role === "admin";
  useEscape(onClose);

  // Archive, not hard delete: the row keeps its history and can be restored later.
  const remove = useMutation({
    mutationFn: () => api.deleteTask(taskId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["tasks", listId] });
      qc.invalidateQueries({ queryKey: ["space-overview"] });
      onClose();
    },
  });
  const { data: task } = useQuery({ queryKey: ["task", taskId], queryFn: () => api.getTask(taskId) });

  // Cancel first: if the list's first load is still in flight it was read before this change, and React Query
  // would hand that same request back instead of starting a new one (it only cancels a refetch when data exists).
  const refreshList = async () => {
    await qc.cancelQueries({ queryKey: ["tasks", listId] });
    await qc.invalidateQueries({ queryKey: ["tasks", listId] });
  };
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["task", taskId] });
    void refreshList();
    qc.invalidateQueries({ queryKey: ["activity", taskId] });
  };
  const addAssignee = useMutation({
    mutationFn: (userId: string) => api.addAssignee(taskId, userId),
    onSuccess: invalidate,
  });
  const removeAssignee = useMutation({
    mutationFn: (userId: string) => api.removeAssignee(taskId, userId),
    onSuccess: invalidate,
  });

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  // The task is read again when a change to it is saved: text typed in the meantime must survive that.
  const typing = useRef({ taskId, title: false, description: false });
  // Before paint, so the title box opens at its final height.
  useLayoutEffect(() => {
    if (typing.current.taskId !== taskId) typing.current = { taskId, title: false, description: false };
    if (!task) return;
    if (!typing.current.title) setTitle(task.title);
    if (!typing.current.description) setDescription(task.description ?? "");
  }, [task, taskId]);

  // The whole title stays readable: the box grows with the text.
  const titleRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [title, task]);

  const save = useMutation({
    mutationFn: (patch: Parameters<typeof api.updateTask>[1]) => api.updateTask(taskId, patch),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["task", taskId] });
      void refreshList();
      qc.invalidateQueries({ queryKey: ["activity", taskId] }); // the Activity tab shows the change just made
    },
  });

  return (
    <>
      {/* backdrop */}
      <div className="fixed inset-0 z-40 bg-black/20" onClick={onClose} />
      {/* panel */}
      <aside className="drawer-panel fixed right-0 top-0 z-50 flex h-dvh w-full max-w-[440px] flex-col border-l border-border bg-white shadow-xl" data-testid="task-panel">
        <header className="flex items-center justify-between border-b border-border px-4 py-3">
          <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            {task?.reference}
            {spaceId && <TrackTimeButton taskId={taskId} spaceId={spaceId} />}
            {task?.sourceMessage && (
              <Link
                to="/chat/$channelId"
                params={{ channelId: task.sourceMessage.channelId }}
                onClick={onClose}
                title={`${task.sourceMessage.author?.name ?? "Someone"}: ${task.sourceMessage.body}`}
                className="rounded-full border border-border bg-[#fbfbfa] px-2 py-0.5 text-[11px] text-slate-600 hover:text-indigo-700"
              >
                💬 From {task.sourceMessage.channel?.type === "dm" ? "a direct message" : `#${task.sourceMessage.channel?.name ?? "chat"}`}
              </Link>
            )}
          </span>
          {canDelete && (
            <button
              onClick={() => window.confirm("Delete this task? It will be archived and disappear from the list.") && remove.mutate()}
              disabled={remove.isPending}
              className="mr-1 rounded px-2 py-1 text-xs text-slate-500 hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
            >
              Delete
            </button>
          )}
          <button onClick={onClose} aria-label="Close task" className="rounded p-1 text-slate-400 hover:bg-muted">
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none">
              <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" />
            </svg>
          </button>
        </header>

        {!task ? (
          <div className="p-6 text-sm text-muted-foreground">Loading…</div>
        ) : (
          <div className="flex-1 overflow-y-auto">
            {/* Title */}
            <div className="px-5 pb-2 pt-4">
              <textarea
                ref={titleRef}
                aria-label="Task title"
                value={title}
                onChange={(e) => { typing.current.title = true; setTitle(e.target.value); }}
                onBlur={() => { typing.current.title = false; if (title !== task.title) save.mutate({ title }); }}
                rows={1}
                className="w-full resize-none overflow-hidden text-lg font-semibold text-slate-900 outline-none"
              />
            </div>

            {/* Field grid */}
            <div className="space-y-3 px-5 py-3">
              <Field label="Status">
                <select aria-label="Task status"
                  value={task.statusId ?? ""}
                  onChange={(e) => save.mutate({ statusId: e.target.value })}
                  className="rounded-md border border-border bg-white px-2 py-1 text-sm outline-none focus:ring-2 focus:ring-indigo-500/30"
                >
                  {statuses.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </Field>

              <Field label="Priority">
                <select aria-label="Task priority"
                  value={task.priority ?? ""}
                  onChange={(e) => save.mutate({ priority: e.target.value as Priority })}
                  className="rounded-md border border-border bg-white px-2 py-1 text-sm outline-none focus:ring-2 focus:ring-indigo-500/30"
                >
                  <option value="">None</option>
                  {(Object.keys(PRIORITY) as Priority[]).map((p) => (
                    <option key={p} value={p}>
                      {PRIORITY[p].label}
                    </option>
                  ))}
                </select>
              </Field>

              <Field label="Start date">
                <DateInput label="Start date"
                  value={task.startDate}
                  onChange={(iso) => save.mutate({ startDate: iso })}
                />
              </Field>

              <Field label="Due date">
                <DateInput label="Due date"
                  value={task.dueDate}
                  onChange={(iso) => save.mutate({ dueDate: iso })}
                />
              </Field>

              <Field label="Repeat">
                <RepeatField
                  recurrence={task.recurrence ?? null}
                  interval={task.recurrenceInterval ?? 1}
                  isSubtask={Boolean(task.parentTaskId)}
                  onChange={(recurrence, recurrenceInterval) => save.mutate({ recurrence, recurrenceInterval })}
                />
              </Field>

              <Field label="Estimate">
                <div className="flex flex-wrap items-center gap-2">
                  <EstimateInput
                    minutes={task.timeEstimateMinutes}
                    onChange={(m) => save.mutate({ timeEstimateMinutes: m })}
                  />
                  <LoggedVsEstimate loggedSeconds={task.loggedSeconds ?? 0} estimateMinutes={task.timeEstimateMinutes} />
                </div>
              </Field>

              {/* Row 114 */}
              <CustomFieldsPanel entityType="task" entityId={task.id} />

              {/* Row 119: default off; on = title, status and due date appear on the client portal */}
              <Field label="Client">
                <label className="inline-flex items-center gap-2 text-sm text-slate-700">
                  <input type="checkbox" checked={Boolean(task.clientVisible)} onChange={(e) => save.mutate({ clientVisible: e.target.checked })} className="h-4 w-4 accent-indigo-600" data-testid="task-client-visible" />
                  Visible on client portal
                </label>
              </Field>

              {/* Row 124 */}
              <LinkedFiles entityType="task" entityId={task.id} compact />

              <Field label="Assignees">
                <div className="flex flex-wrap items-center gap-1.5">
                  {task.assignees.map((a) => (
                    <span
                      key={a.user.id}
                      className="inline-flex items-center gap-1 rounded-full bg-muted py-0.5 pl-0.5 pr-1.5 text-xs"
                    >
                      <Avatar user={a.user} size={18} />
                      {a.user.name.split(" ")[0]}
                      <button
                        onClick={() => removeAssignee.mutate(a.user.id)}
                        className="text-slate-400 hover:text-red-500"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  {(() => {
                    const unassigned = members.filter(
                      (m) => !task.assignees.some((a) => a.user.id === m.id),
                    );
                    if (!unassigned.length) return null;
                    return (
                      <select aria-label="Add an assignee"
                        value=""
                        onChange={(e) => e.target.value && addAssignee.mutate(e.target.value)}
                        className="rounded-full border border-dashed border-border px-2 py-0.5 text-xs text-slate-500 outline-none"
                      >
                        <option value="">+ Assign</option>
                        {unassigned.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    );
                  })()}
                </div>
              </Field>

              <TagsField task={task} spaceId={spaceId} />
              <StageField task={task} spaceId={spaceId} />
              <MilestoneField task={task} spaceId={spaceId} />
              <CycleField task={task} spaceId={spaceId} />
              <CrmLinkField task={task} />
              <div className="grid grid-cols-[90px_1fr] items-start gap-2">
                <span className="pt-1 text-xs font-medium text-muted-foreground">Docs</span>
                <DocsTab entityType="task" entityId={task.id} compact />
              </div>
            </div>

            {/* Description */}
            <div className="border-t border-border px-5 py-4">
              <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Description
              </p>
              <textarea
                value={description}
                onChange={(e) => { typing.current.description = true; setDescription(e.target.value); }}
                onBlur={() => { typing.current.description = false; if (description !== (task.description ?? "")) save.mutate({ description }); }}
                placeholder="Add a description…"
                rows={4}
                className="w-full resize-none rounded-md border border-border p-2 text-sm outline-none focus:ring-2 focus:ring-indigo-500/30"
              />
            </div>

            <SubtasksSection task={task} listId={listId} />

            {/* Reactions, following, links, comments and history */}
            <TaskCollaboration taskId={taskId} listId={listId} statuses={statuses} />
          </div>
        )}
        {save.isPending && (
          <div className="border-t border-border px-5 py-1.5 text-xs text-muted-foreground">
            saving…
          </div>
        )}
      </aside>
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[90px_1fr] items-center gap-2">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

/** Date picker that can also clear the value (sends null). Dates are stored as UTC midnight. */
function DateInput({ label, value, onChange }: { label: string; value: string | null; onChange: (iso: string | null) => void }) {
  return (
    <div className="flex items-center gap-1.5">
      <input
        type="date"
        aria-label={label}
        value={value ? value.slice(0, 10) : ""}
        onChange={(e) => onChange(e.target.value ? new Date(e.target.value + "T00:00:00Z").toISOString() : null)}
        className="rounded-md border border-border bg-white px-2 py-1 text-sm outline-none focus:ring-2 focus:ring-indigo-500/30"
      />
      {value && (
        <button type="button" onClick={() => onChange(null)} title="Clear" className="text-xs text-slate-400 hover:text-red-500">
          ✕
        </button>
      )}
    </div>
  );
}

/** Row 95: logged hours beside the estimate, with a bar that turns red when the task runs over. */
export function LoggedVsEstimate({ loggedSeconds, estimateMinutes, compact }: { loggedSeconds: number; estimateMinutes: number | null; compact?: boolean }) {
  if (!loggedSeconds && !estimateMinutes) return null;
  const est = (estimateMinutes ?? 0) * 60;
  const pct = est ? Math.round((loggedSeconds / est) * 100) : null;
  const over = est > 0 && loggedSeconds > est;
  const tone = over ? "text-red-700" : pct !== null && pct >= 80 ? "text-amber-700" : "text-slate-600";
  const bar = over ? "bg-red-500" : pct !== null && pct >= 80 ? "bg-amber-500" : "bg-indigo-500";
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs ${tone}`} title={est ? `${fmtDuration(loggedSeconds)} logged of ${fmtDuration(est)} estimated` : `${fmtDuration(loggedSeconds)} logged (no estimate)`}>
      <span className="tabular-nums">
        {compact ? "" : "Logged "}
        {fmtDuration(loggedSeconds)}
        {est ? ` · ${pct}%` : ""}
        {over ? ` · over by ${fmtDuration(loggedSeconds - est)}` : ""}
      </span>
      {est > 0 && (
        <span className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-100">
          <span className={`block h-full rounded-full ${bar}`} style={{ width: `${Math.min(100, pct ?? 0)}%` }} />
        </span>
      )}
    </span>
  );
}

/** Estimate typed as "2h", "90m", "1h 30m" or "1.5"; stored as whole minutes. */
export function EstimateInput({ minutes, onChange }: { minutes: number | null; onChange: (m: number | null) => void }) {
  const [text, setText] = useState(formatMinutes(minutes));
  const typing = useRef(false); // an earlier save finishing must not wipe what is being typed now
  useEffect(() => {
    if (!typing.current) setText(formatMinutes(minutes));
  }, [minutes]);
  const commit = () => {
    typing.current = false;
    const parsed = parseEstimate(text);
    if (parsed === undefined) {
      setText(formatMinutes(minutes));
      return;
    }
    if (parsed !== minutes) onChange(parsed);
  };
  return (
    <input
      value={text}
      onChange={(e) => {
        typing.current = true;
        setText(e.target.value);
      }}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      placeholder="e.g. 2h 30m"
      className="w-28 rounded-md border border-border bg-white px-2 py-1 text-sm outline-none focus:ring-2 focus:ring-indigo-500/30"
    />
  );
}

export function formatMinutes(m: number | null | undefined): string {
  if (!m) return "";
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return h && rest ? `${h}h ${rest}m` : h ? `${h}h` : `${rest}m`;
}

/** Returns null for empty, undefined for unparseable. */
export function parseEstimate(text: string): number | null | undefined {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  if (/^\d+(\.\d+)?$/.test(t)) return Math.round(parseFloat(t) * 60);
  let total = 0;
  let matched = false;
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|m|min|mins|minute|minutes|d|day|days)/g)) {
    matched = true;
    const n = parseFloat(m[1]!);
    const unit = m[2]!;
    total += unit.startsWith("d") ? n * 8 * 60 : unit.startsWith("h") ? n * 60 : n;
  }
  return matched ? Math.round(total) : undefined;
}

/** Repeat rule picker: none / every N days / weeks / months. Subtasks don't repeat on their own. */
function RepeatField({
  recurrence,
  interval,
  isSubtask,
  onChange,
}: {
  recurrence: "daily" | "weekly" | "monthly" | null;
  interval: number;
  isSubtask: boolean;
  onChange: (recurrence: "daily" | "weekly" | "monthly" | null, interval: number) => void;
}) {
  if (isSubtask) return <span className="text-xs text-muted-foreground">Subtasks follow their parent</span>;
  return (
    <div className="flex items-center gap-1.5">
      <select aria-label="Repeat"
        value={recurrence ?? ""}
        onChange={(e) => onChange((e.target.value || null) as "daily" | "weekly" | "monthly" | null, interval)}
        className="rounded-md border border-border bg-white px-2 py-1 text-sm outline-none focus:ring-2 focus:ring-indigo-500/30"
      >
        <option value="">Does not repeat</option>
        <option value="daily">Daily</option>
        <option value="weekly">Weekly</option>
        <option value="monthly">Monthly</option>
      </select>
      {recurrence && (
        <label className="flex items-center gap-1 text-xs text-slate-600">
          every
          <input
            type="number"
            min={1}
            max={365}
            value={interval}
            onChange={(e) => onChange(recurrence, Math.max(1, Number(e.target.value) || 1))}
            className="w-14 rounded-md border border-border px-1.5 py-1 text-sm outline-none focus:ring-2 focus:ring-indigo-500/30"
          />
          {recurrence === "daily" ? "day(s)" : recurrence === "weekly" ? "week(s)" : "month(s)"}
        </label>
      )}
      {recurrence && <span className="text-[11px] text-muted-foreground" title="The next instance is created when this one is completed">↻ next on completion</span>}
    </div>
  );
}
