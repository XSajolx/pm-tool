import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "csv-parse/sync";
import { loadP0Cases, type Case } from "../src/cases.js";

type Annotation = { type: string; description?: string };
type Attachment = { name: string; path?: string };
type TestResult = { status: string; error?: { message?: string }; errors?: { message?: string }[]; attachments?: Attachment[] };
type PwTest = { projectName: string; status: string; annotations: Annotation[]; results: TestResult[] };
type Spec = { title: string; tests: PwTest[] };
export type Suite = { title?: string; specs?: Spec[]; suites?: Suite[] };
export type Report = { suites: Suite[]; errors?: { message?: string }[] };

export type Status = "pass" | "fail" | "blocked" | "not_run" | "unstable";
export type Row = { test_id: string; phase: string; row: number; module: string; feature: string; type: string; status: Status; reason: string; evidence: string };

const E2E_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const ANSI = /\u001b\[[0-9;]*m/g;
// fail > blocked > not_run > pass
const SEVERITY: Record<Status, number> = { unstable: 4, fail: 3, blocked: 2, not_run: 1, pass: 0 };
const OBSERVED_MAX = 300;

type Outcome = { status: Status; reason: string; evidence: string; project: string };

function* specs(suites: Suite[]): Generator<Spec> {
  for (const s of suites) {
    yield* s.specs ?? [];
    yield* specs(s.suites ?? []);
  }
}

const note = (t: PwTest, type: string) => t.annotations.filter((a) => a.type === type && a.description).map((a) => a.description!).join("; ");

function outcome(t: PwTest): Outcome {
  const last = t.results[t.results.length - 1];
  const drift = note(t, "case-drift");
  const driftReason = drift ? `case-drift: ${drift}` : "";
  const evidence = (last?.attachments ?? [])
    .filter((a) => a.path && /screenshot|trace/i.test(a.name))
    .map((a) => relative(E2E_DIR, a.path!))
    .join("; ");
  const base = { project: t.projectName, evidence };
  if (t.status === "skipped") {
    const blocked = t.annotations.find((a) => a.type === "blocked");
    const why = blocked ? blocked.description ?? "" : "skipped without blocked()";
    return { ...base, status: blocked ? "blocked" : "not_run", reason: [why, driftReason].filter(Boolean).join(" | ") };
  }
  // a pass never reports the declared finding: only what was observed to fail is a defect
  if (t.status === "expected" || t.status === "flaky") return { ...base, status: "pass", reason: driftReason };
  const raw = last?.error?.message ?? last?.errors?.[0]?.message ?? `${last?.status ?? t.status}`;
  const oneLine = raw.replace(ANSI, "").replace(/\s+/g, " ").trim();
  const observed = `observed: ${oneLine.length > OBSERVED_MAX ? `${oneLine.slice(0, OBSERVED_MAX - 1)}…` : oneLine}`;
  const reason = [note(t, "finding"), observed, driftReason].filter(Boolean).join(" | ");
  return { ...base, status: "fail", reason };
}

export function buildRows(cases: Case[], report: Report): Row[] {
  const byId = new Map<string, Outcome[]>();
  for (const spec of specs(report.suites)) {
    const id = /^(TC-\d+-\d+)\b/.exec(spec.title)?.[1];
    if (!id) continue; // harness tests
    for (const t of spec.tests) byId.set(id, [...(byId.get(id) ?? []), outcome(t)]);
  }
  return cases.map((c) => {
    const outs = byId.get(c.testId) ?? [];
    const head = { test_id: c.testId, phase: c.phase, row: c.row, module: c.module, feature: c.feature, type: c.type };
    if (!outs.length) return { ...head, status: "not_run", reason: "", evidence: "" };
    const worst = outs.reduce((a, b) => (SEVERITY[b.status] > SEVERITY[a.status] ? b : a));
    const reason = outs.length > 1 && worst.status === "fail" ? `${worst.project} failed: ${worst.reason}` : worst.reason;
    return { ...head, status: worst.status, reason, evidence: worst.evidence };
  });
}

const COLUMNS = ["test_id", "phase", "row", "module", "feature", "type", "status", "reason", "evidence"] as const;
const quote = (v: unknown) => {
  const s = String(v ?? "");
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows: Row[]) => [COLUMNS.join(","), ...rows.map((r) => COLUMNS.map((c) => quote(r[c])).join(","))].join("\n") + "\n";

const STATUSES: Status[] = ["pass", "fail", "blocked", "not_run"];
const statusesOf = (unstable: boolean): Status[] => (unstable ? [...STATUSES, "unstable"] : STATUSES);

/**
 * Marks a case `unstable` when its verdict differs from an earlier run (pass, fail or blocked on both sides; a case that was
 * not run in either run has no verdict to compare). The reason is prefixed with both verdicts.
 */
export function markUnstable(rows: Row[], previous: Map<string, Status>): Row[] {
  const ran = (s: Status | undefined) => s === "pass" || s === "fail" || s === "blocked";
  return rows.map((r) => {
    const prev = previous.get(r.test_id);
    if (!ran(prev) || !ran(r.status) || prev === r.status) return r;
    const why = `unstable: ${prev} in run 1, ${r.status} in run 2`;
    return { ...r, status: "unstable", reason: [why, r.reason].filter(Boolean).join(" | ") };
  });
}

/** Verdicts of an earlier run: a Playwright report.json, or the p0-results.csv this script wrote for it. */
export function readPrevious(path: string, cases: Case[]): Map<string, Status> {
  if (path.endsWith(".csv")) {
    const recs = parse(readFileSync(path, "utf8"), { columns: true }) as { test_id?: string; status?: string }[];
    if (!recs.length || !("test_id" in recs[0]!) || !("status" in recs[0]!)) throw new Error(`${path}: not a p0-results CSV (no test_id/status columns)`);
    return new Map(recs.map((r) => [r.test_id!, r.status as Status]));
  }
  return new Map(buildRows(cases, readReport(path)).map((r) => [r.test_id, r.status]));
}
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");

function countTable(label: string, rows: Row[], key: (r: Row) => string, statuses: Status[]): string {
  const keys = [...new Set(rows.map(key))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const line = (name: string, rs: Row[]) =>
    `| ${cell(name)} | ${statuses.map((s) => rs.filter((r) => r.status === s).length).join(" | ")} | ${rs.length} |`;
  return [
    `| ${label} | ${statuses.join(" | ")} | total |`,
    `|---|${statuses.map(() => "---|").join("")}---|`,
    ...keys.map((k) => line(k, rows.filter((r) => key(r) === k))),
    line("**Total**", rows),
  ].join("\n");
}

/** The host's timezone, read when the summary is generated, e.g. "Asia/Dhaka (UTC+06:00)". */
export function hostTimeZone(now = new Date()): string {
  const off = -now.getTimezoneOffset();
  const hhmm = `${String(Math.floor(Math.abs(off) / 60)).padStart(2, "0")}:${String(Math.abs(off) % 60).padStart(2, "0")}`;
  return `${Intl.DateTimeFormat().resolvedOptions().timeZone} (UTC${off < 0 ? "-" : "+"}${hhmm})`;
}

export type SummaryOptions = { /** set when compared with an earlier run: adds the unstable column and section */ compared?: boolean; timeZone?: string };

export function toSummary(rows: Row[], cases: Case[], errors: string[] = [], opts: SummaryOptions = {}): string {
  const title = new Map(cases.map((c) => [c.testId, c.title]));
  const statuses = statusesOf(Boolean(opts.compared));
  const fails = rows.filter((r) => r.status === "fail");
  const section = (heading: string, rs: Row[]) => {
    const lines = [`## ${heading} (${rs.length})`, ""];
    if (!rs.length) lines.push("None.");
    for (const r of rs) lines.push(`### ${r.test_id} ${cell(title.get(r.test_id) ?? "")}`, "", `- Reason: ${cell(r.reason)}`, `- Evidence: ${r.evidence || "none"}`, "");
    return lines;
  };
  const out = [
    "# P0 acceptance results",
    "",
    ...(errors.length ? [`> **RUN ERRORS (${errors.length}): the matrix may be incomplete**`, ...errors.map((e) => `> - ${cell(e)}`), ""] : []),
    `${rows.length} cases: ` + statuses.map((s) => `${rows.filter((r) => r.status === s).length} ${s}`).join(", "),
    "",
    "Evidence paths are relative to apps/e2e and point at gitignored local artifacts (test-results/), which are not committed. " +
      `Host timezone (read when this summary was generated): ${opts.timeZone ?? hostTimeZone()}.`,
    "",
    "## By phase",
    "",
    countTable("Phase", rows, (r) => r.phase, statuses),
    "",
    "## By module",
    "",
    countTable("Module", rows, (r) => r.module, statuses),
    "",
    ...(opts.compared ? [...section("Unstable", rows.filter((r) => r.status === "unstable")), ""] : []),
    ...section("Failures", fails),
  ];
  return out.join("\n") + "\n";
}

export function readReport(path: string): Report {
  const report = JSON.parse(readFileSync(path, "utf8")) as Report;
  if (!report || !Array.isArray(report.suites)) throw new Error(`${path}: not a Playwright JSON report (no "suites" array)`);
  return report;
}

/**
 * Writes the CSV and summary; returns the run errors recorded in the report (empty when clean).
 * With `previousPath` (an earlier run's report.json or p0-results.csv) cases whose verdict changed are marked unstable.
 */
export function run(reportPath: string, outDir: string, cases: Case[], previousPath?: string): { rows: Row[]; errors: string[] } {
  const report = readReport(reportPath);
  const errors = (report.errors ?? []).map((e) => (e.message ?? JSON.stringify(e)).replace(ANSI, "").split("\n")[0]!.trim());
  const built = buildRows(cases, report);
  const rows = previousPath ? markUnstable(built, readPrevious(previousPath, cases)) : built;
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "p0-results.csv"), toCsv(rows));
  writeFileSync(join(outDir, "summary.md"), toSummary(rows, cases, errors, { compared: Boolean(previousPath) }));
  return { rows, errors };
}

/** CLI: `results [--previous <earlier report.json or p0-results.csv>] [--report <report.json>] [--out <dir>]`. */
export function parseArgs(argv: string[]): { previous?: string; report: string; out: string } {
  const opts: { previous?: string; report: string; out: string } = { report: join(E2E_DIR, "test-results", "report.json"), out: join(E2E_DIR, "results") };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]!;
    const key = ({ "--previous": "previous", "--report": "report", "--out": "out" } as const)[flag as "--previous"];
    const value = argv[i + 1];
    if (!key || value === undefined || value.startsWith("--")) throw new Error(`results: unknown or incomplete argument "${flag}" (usage: results [--previous <path>] [--report <path>] [--out <dir>])`);
    opts[key] = value;
    i++;
  }
  return opts;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const dir = args.out;
  const { rows, errors } = run(args.report, dir, loadP0Cases(), args.previous);
  console.log(`wrote ${rows.length} rows to ${join(dir, "p0-results.csv")}: ` + statusesOf(Boolean(args.previous)).map((s) => `${rows.filter((r) => r.status === s).length} ${s}`).join(", "));
  if (errors.length) {
    console.error(`report.json has ${errors.length} run error(s), first: ${errors[0]}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
