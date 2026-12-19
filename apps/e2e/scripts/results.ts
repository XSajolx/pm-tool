import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { loadP0Cases, type Case } from "../src/cases.js";

type Annotation = { type: string; description?: string };
type Attachment = { name: string; path?: string };
type TestResult = { status: string; error?: { message?: string }; errors?: { message?: string }[]; attachments?: Attachment[] };
type PwTest = { projectName: string; status: string; annotations: Annotation[]; results: TestResult[] };
type Spec = { title: string; tests: PwTest[] };
export type Suite = { title?: string; specs?: Spec[]; suites?: Suite[] };
export type Report = { suites: Suite[]; errors?: { message?: string }[] };

export type Status = "pass" | "fail" | "blocked" | "not_run";
export type Row = { test_id: string; phase: string; row: number; module: string; feature: string; type: string; status: Status; reason: string; evidence: string };

const E2E_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const ANSI = /\u001b\[[0-9;]*m/g;
// fail > blocked > not_run > pass
const SEVERITY: Record<Status, number> = { fail: 3, blocked: 2, not_run: 1, pass: 0 };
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
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");

function countTable(label: string, rows: Row[], key: (r: Row) => string): string {
  const keys = [...new Set(rows.map(key))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const line = (name: string, rs: Row[]) =>
    `| ${cell(name)} | ${STATUSES.map((s) => rs.filter((r) => r.status === s).length).join(" | ")} | ${rs.length} |`;
  return [
    `| ${label} | pass | fail | blocked | not_run | total |`,
    "|---|---|---|---|---|---|",
    ...keys.map((k) => line(k, rows.filter((r) => key(r) === k))),
    line("**Total**", rows),
  ].join("\n");
}

export function toSummary(rows: Row[], cases: Case[], errors: string[] = []): string {
  const title = new Map(cases.map((c) => [c.testId, c.title]));
  const fails = rows.filter((r) => r.status === "fail");
  const out = [
    "# P0 acceptance results",
    "",
    ...(errors.length ? [`> **RUN ERRORS (${errors.length}): the matrix may be incomplete**`, ...errors.map((e) => `> - ${cell(e)}`), ""] : []),
    `${rows.length} cases: ` + STATUSES.map((s) => `${rows.filter((r) => r.status === s).length} ${s}`).join(", "),
    "",
    "## By phase",
    "",
    countTable("Phase", rows, (r) => r.phase),
    "",
    "## By module",
    "",
    countTable("Module", rows, (r) => r.module),
    "",
    `## Failures (${fails.length})`,
    "",
  ];
  if (!fails.length) out.push("None.");
  for (const r of fails) {
    out.push(`### ${r.test_id} ${cell(title.get(r.test_id) ?? "")}`, "", `- Reason: ${cell(r.reason)}`, `- Evidence: ${r.evidence || "none"}`, "");
  }
  return out.join("\n") + "\n";
}

export function readReport(path: string): Report {
  const report = JSON.parse(readFileSync(path, "utf8")) as Report;
  if (!report || !Array.isArray(report.suites)) throw new Error(`${path}: not a Playwright JSON report (no "suites" array)`);
  return report;
}

/** Writes the CSV and summary; returns the run errors recorded in the report (empty when clean). */
export function run(reportPath: string, outDir: string, cases: Case[]): { rows: Row[]; errors: string[] } {
  const report = readReport(reportPath);
  const errors = (report.errors ?? []).map((e) => (e.message ?? JSON.stringify(e)).replace(ANSI, "").split("\n")[0]!.trim());
  const rows = buildRows(cases, report);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "p0-results.csv"), toCsv(rows));
  writeFileSync(join(outDir, "summary.md"), toSummary(rows, cases, errors));
  return { rows, errors };
}

function main() {
  const dir = join(E2E_DIR, "results");
  const { rows, errors } = run(join(E2E_DIR, "test-results", "report.json"), dir, loadP0Cases());
  console.log(`wrote ${rows.length} rows to ${join(dir, "p0-results.csv")}: ` + STATUSES.map((s) => `${rows.filter((r) => r.status === s).length} ${s}`).join(", "));
  if (errors.length) {
    console.error(`report.json has ${errors.length} run error(s), first: ${errors[0]}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
