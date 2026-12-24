import { useMemo, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { API_URL, INTEGRATION_SCOPES, api, type IntegrationScope, type IntegrationToken } from "../lib/api.js";
import { cn } from "../lib/utils.js";

/**
 * Integration gateway: tokens that let AI tools (Claude via MCP) and scripts
 * read and change this workspace, and the audit trail of every call they made.
 */
const SCOPE_HELP: Record<IntegrationScope, string> = {
  "members:read": "See members (to assign work)",
  "projects:read": "See projects, lists and statuses",
  "projects:write": "Create projects, lists and statuses (whole workspace only)",
  "tasks:read": "Read tasks",
  "tasks:write": "Create, change and trash tasks",
  "comments:write": "Comment on tasks",
  "audit:read": "Read its own call history",
};
const DEFAULT_SCOPES: IntegrationScope[] = ["members:read", "projects:read", "tasks:read", "tasks:write", "comments:write", "audit:read"];

const field = "rounded-md border border-border bg-white px-2.5 py-1.5 text-sm outline-none focus:border-indigo-500";
const fmtTime = (s: string | null) => (s ? new Date(s).toLocaleString() : "—");

export function IntegrationSettings() {
  const qc = useQueryClient();
  const { data: tokens = [] } = useQuery({ queryKey: ["integration-tokens"], queryFn: api.listIntegrationTokens });
  const since = useMemo(() => new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(), []);
  const { data: recentIssues } = useQuery({
    queryKey: ["integration-audit", "issues-24h", since],
    queryFn: () => api.getIntegrationAudit({ outcome: "issues", since, limit: 200 }),
  });
  const issueCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of recentIssues?.data ?? []) if (r.token_id) m.set(r.token_id, (m.get(r.token_id) ?? 0) + 1);
    return m;
  }, [recentIssues]);
  const [created, setCreated] = useState<(IntegrationToken & { token: string }) | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const revoke = useMutation({
    mutationFn: api.revokeIntegrationToken,
    onSuccess: () => {
      setConfirming(null);
      void qc.invalidateQueries({ queryKey: ["integration-tokens"] });
    },
  });
  const mcpUrl = `${API_URL}/api/integrations/mcp`;

  return (
    <div className="max-w-4xl" data-testid="integration-settings">
      <h1 className="text-lg font-semibold text-slate-900">Integrations</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Tokens let AI tools (Claude via MCP) and scripts work in this workspace. Changes they make show “via &lt;token&gt;” in activity, and every call
        — including failed ones — is listed below.
      </p>

      {created ? (
        <NewTokenPanel token={created} mcpUrl={mcpUrl} onDone={() => setCreated(null)} />
      ) : (
        <CreateTokenForm onCreated={(t) => { setCreated(t); void qc.invalidateQueries({ queryKey: ["integration-tokens"] }); }} />
      )}

      <section className="mt-6">
        <h2 className="text-sm font-semibold text-slate-800">Tokens · {tokens.filter((t) => !t.revoked_at).length} active</h2>
        <table className="mt-2 w-full text-sm">
          <thead className="text-left text-[11px] uppercase tracking-wide text-muted-foreground">
            <tr><th className="py-1.5">Name</th><th>Scopes</th><th>Projects</th><th>Last used</th><th>Issues (24 h)</th><th /></tr>
          </thead>
          <tbody>
            {tokens.map((t) => (
              <tr key={t.id} className={cn("border-t border-border align-top", t.revoked_at && "text-muted-foreground")}>
                <td className="py-2 font-medium">{t.name}{t.revoked_at && <span className="ml-1.5 text-[11px] font-normal">revoked</span>}</td>
                <td className="py-2"><div className="flex flex-wrap gap-1">{t.scopes.map((s) => <span key={s} className="rounded bg-muted px-1.5 py-0.5 text-[11px]">{s}</span>)}</div></td>
                <td className="py-2">{t.project_ids ? `${t.project_ids.length} project${t.project_ids.length === 1 ? "" : "s"}` : "All"}</td>
                <td className="py-2">{fmtTime(t.last_used_at)}</td>
                <td className="py-2">{issueCount.get(t.id) ?? 0}</td>
                <td className="py-2 text-right">
                  {!t.revoked_at && (confirming === t.id ? (
                    <span className="whitespace-nowrap text-xs">
                      Revoke now?{" "}
                      <button type="button" className="font-medium text-red-600 hover:underline" disabled={revoke.isPending} onClick={() => revoke.mutate(t.id)}>Yes, revoke</button>{" "}
                      <button type="button" className="text-muted-foreground hover:underline" onClick={() => setConfirming(null)}>Cancel</button>
                    </span>
                  ) : (
                    <button type="button" className="text-xs text-red-600 hover:underline" onClick={() => setConfirming(t.id)}>Revoke</button>
                  ))}
                </td>
              </tr>
            ))}
            {!tokens.length && <tr><td colSpan={6} className="border-t border-border py-3 text-muted-foreground">No tokens yet.</td></tr>}
          </tbody>
        </table>
      </section>

      <IntegrationCalls tokens={tokens} />
    </div>
  );
}

function CreateTokenForm({ onCreated }: { onCreated: (t: IntegrationToken & { token: string }) => void }) {
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<IntegrationScope[]>(DEFAULT_SCOPES);
  const [limit, setLimit] = useState(false);
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const { data: projects = [] } = useQuery({ queryKey: ["projects"], queryFn: () => api.getProjects(), enabled: limit });
  const create = useMutation({
    mutationFn: () => api.createIntegrationToken({ name: name.trim(), scopes, project_ids: limit ? projectIds : null }),
    onSuccess: (t) => { setName(""); setScopes(DEFAULT_SCOPES); setLimit(false); setProjectIds([]); onCreated(t); },
  });
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const blocked = limit && scopes.includes("projects:write");
  const ready = name.trim() && scopes.length && (!limit || projectIds.length) && !blocked;

  return (
    <section className="mt-5 rounded-lg border border-border bg-white p-4">
      <h2 className="text-sm font-semibold text-slate-800">New token</h2>
      <input className={cn(field, "mt-2 w-full max-w-sm")} placeholder="Name, e.g. Claude (MCP)" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
      <div className="mt-3 grid gap-1.5 sm:grid-cols-2">
        {INTEGRATION_SCOPES.map((s) => (
          <label key={s} className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={scopes.includes(s)} onChange={() => setScopes((x) => toggle(x, s))} />
            <span><span className="font-mono text-xs">{s}</span><span className="block text-[11px] text-muted-foreground">{SCOPE_HELP[s]}</span></span>
          </label>
        ))}
      </div>
      <label className="mt-3 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={limit} onChange={(e) => setLimit(e.target.checked)} /> Limit to specific projects
      </label>
      {limit && (
        <div className="mt-2 max-h-40 overflow-y-auto rounded-md border border-border p-2">
          {projects.map((p) => (
            <label key={p.id} className="flex items-center gap-2 py-0.5 text-sm">
              <input type="checkbox" checked={projectIds.includes(p.id)} onChange={() => setProjectIds((x) => toggle(x, p.id))} /> {p.name}
            </label>
          ))}
        </div>
      )}
      {blocked && <p className="mt-2 text-xs text-amber-700">projects:write needs a token for the whole workspace — untick it or remove the project limit.</p>}
      {create.isError && <p className="mt-2 text-xs text-red-600">{(create.error as Error).message}</p>}
      <button type="button" disabled={!ready || create.isPending} onClick={() => create.mutate()} className="mt-3 rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">
        Create token
      </button>
    </section>
  );
}

function NewTokenPanel({ token, mcpUrl, onDone }: { token: IntegrationToken & { token: string }; mcpUrl: string; onDone: () => void }) {
  const [copied, setCopied] = useState("");
  const copy = (label: string, text: string) => void navigator.clipboard.writeText(text).then(() => setCopied(label));
  const cli = `claude mcp add --transport http orbit ${mcpUrl} --header "Authorization: Bearer ${token.token}"`;
  return (
    <section className="mt-5 rounded-lg border border-emerald-300 bg-emerald-50 p-4" data-testid="new-token">
      <h2 className="text-sm font-semibold text-emerald-900">“{token.name}” created — copy the token now</h2>
      <p className="mt-1 text-xs text-emerald-800">It is shown only once. Orbit keeps a hash, not the token.</p>
      {[["Token", token.token], ["MCP URL", mcpUrl], ["Claude Code", cli]].map(([label, value]) => (
        <div key={label} className="mt-2">
          <p className="text-[11px] font-medium uppercase tracking-wide text-emerald-900">{label}</p>
          <div className="mt-0.5 flex items-start gap-2">
            <code className="flex-1 break-all rounded border border-emerald-200 bg-white px-2 py-1 text-xs">{value}</code>
            <button type="button" className="text-xs font-medium text-emerald-800 hover:underline" onClick={() => copy(label!, value!)}>{copied === label ? "Copied" : "Copy"}</button>
          </div>
        </div>
      ))}
      <button type="button" onClick={onDone} className="mt-3 rounded-md border border-emerald-400 bg-white px-3 py-1.5 text-sm">I’ve saved it</button>
    </section>
  );
}

function IntegrationCalls({ tokens }: { tokens: IntegrationToken[] }) {
  const [issuesOnly, setIssuesOnly] = useState(true);
  const [tokenId, setTokenId] = useState("");
  const pages = useInfiniteQuery({
    queryKey: ["integration-audit", issuesOnly, tokenId],
    queryFn: ({ pageParam }) => api.getIntegrationAudit({ outcome: issuesOnly ? "issues" : undefined, token_id: tokenId || undefined, cursor: pageParam || undefined, limit: 50 }),
    initialPageParam: "",
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const rows = pages.data?.pages.flatMap((p) => p.data) ?? [];
  const nameOf = new Map(tokens.map((t) => [t.id, t.name]));

  return (
    <section className="mt-8">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-sm font-semibold text-slate-800">{issuesOnly ? "Issues" : "All calls"}</h2>
        <div className="flex rounded-md border border-border text-xs">
          <button type="button" className={cn("px-2 py-1", issuesOnly && "bg-indigo-50 font-medium text-indigo-700")} onClick={() => setIssuesOnly(true)}>Issues</button>
          <button type="button" className={cn("px-2 py-1", !issuesOnly && "bg-indigo-50 font-medium text-indigo-700")} onClick={() => setIssuesOnly(false)}>All calls</button>
        </div>
        <select className={cn(field, "py-1 text-xs")} value={tokenId} onChange={(e) => setTokenId(e.target.value)}>
          <option value="">Every token</option>
          {tokens.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </div>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="text-left text-[11px] uppercase tracking-wide text-muted-foreground">
            <tr><th className="py-1.5">When</th><th>Token</th><th>Call</th><th>Status</th><th>Code</th><th>Message</th><th>Request id</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-border align-top">
                <td className="whitespace-nowrap py-1.5 pr-2">{fmtTime(r.created_at)}</td>
                <td className="pr-2">{r.token_id ? nameOf.get(r.token_id) ?? "deleted token" : "unknown token"}</td>
                <td className="pr-2 font-mono">{r.tool ? `mcp · ${r.tool}` : r.route}{r.replayed && <span className="ml-1 text-muted-foreground">(replay)</span>}</td>
                <td className={cn("pr-2 font-medium", r.status >= 500 ? "text-red-700" : r.status >= 400 ? "text-amber-700" : "text-emerald-700")}>{r.status}</td>
                <td className="pr-2 font-mono">{r.error_code ?? "—"}</td>
                <td className="pr-2">{r.error_message ?? "—"}</td>
                <td className="font-mono text-[10px] text-muted-foreground">{r.request_id}</td>
              </tr>
            ))}
            {!rows.length && !pages.isLoading && <tr><td colSpan={7} className="border-t border-border py-3 text-muted-foreground">{issuesOnly ? "No issues." : "No calls yet."}</td></tr>}
          </tbody>
        </table>
      </div>
      {pages.hasNextPage && (
        <button type="button" className="mt-2 text-xs text-indigo-700 hover:underline" disabled={pages.isFetchingNextPage} onClick={() => void pages.fetchNextPage()}>Load more</button>
      )}
    </section>
  );
}
