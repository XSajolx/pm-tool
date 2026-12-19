import { describe, expect, it } from "vitest";
import { parse } from "csv-parse/sync";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRows, markUnstable, parseArgs, readPrevious, readReport, run, toCsv, toSummary, type Report, type Status } from "./results.js";
import type { Case } from "../src/cases.js";

const c = (n: number, extra: Partial<Case> = {}): Case => ({
  testId: `TC-1-${n}`, row: n, module: "Tasks", feature: "Create, edit", title: `Title ${n}`, type: "functional", priority: "P0",
  preconditions: "", steps: "", expected: "", phase: "1", ...extra,
});
const cases = [c(1), c(2), c(3), c(4, { module: "Auth", phase: "2" })];

const spec = (title: string, tests: unknown[]) => ({ title, tests });
const t = (projectName: string, status: string, annotations: unknown[], result: Record<string, unknown> = {}) => ({
  projectName, status, annotations, results: [{ status: status === "unexpected" ? "failed" : status === "skipped" ? "skipped" : "passed", attachments: [], ...result }],
});

const report: Report = {
  suites: [
    { title: "harness.spec.ts", specs: [spec("harness works", [t("desktop", "expected", [])])] },
    {
      title: "tasks.spec.ts",
      specs: [
        spec("TC-1-1 Title 1", [t("desktop", "expected", [{ type: "case-drift", description: "label renamed" }])]),
        spec("TC-1-2 Title 2", [
          t("desktop", "unexpected", [{ type: "finding", description: "X" }], {
            error: { message: "\u001b[31mError: boom\u001b[39m\nsecond line" },
            attachments: [{ name: "screenshot", path: `${process.cwd()}/test-results/artifacts/a/shot.png` }, { name: "trace", path: `${process.cwd()}/test-results/artifacts/a/trace.zip` }],
          }),
        ]),
      ],
      suites: [
        {
          title: "nested",
          specs: [
            spec("TC-1-3 Title 3", [t("desktop", "skipped", [{ type: "blocked", description: "no-email-sink" }, { type: "fixme" }])]),
            spec("TC-9-9 Not in cases", [t("desktop", "expected", [])]),
          ],
        },
      ],
    },
    {
      title: "auth.spec.ts",
      specs: [
        spec("TC-1-1 Title 1", [t("mobile", "unexpected", [], { error: { message: "mobile broke" } })]),
      ],
    },
  ],
};

describe("results matrix", () => {
  const rows = buildRows(cases, report);
  const by = Object.fromEntries(rows.map((r) => [r.test_id, r]));

  it("has one row per case with the four statuses", () => {
    expect(rows.map((r) => r.status)).toEqual(["fail", "fail", "blocked", "not_run"]);
  });
  it("fail reason is the finding annotation plus what was observed, evidence lists screenshot and trace", () => {
    expect(by["TC-1-2"]!.reason).toBe("X | observed: Error: boom second line");
    expect(by["TC-1-2"]!.evidence).toBe("test-results/artifacts/a/shot.png; test-results/artifacts/a/trace.zip");
  });
  it("blocked keys on the blocked annotation", () => {
    expect(by["TC-1-3"]!.reason).toBe("no-email-sink");
  });
  it("duplicate ids: worst outcome wins and the failing project is named", () => {
    expect(by["TC-1-1"]!.status).toBe("fail");
    expect(by["TC-1-1"]!.reason).toContain("mobile");
    expect(by["TC-1-1"]!.reason).toContain("mobile broke");
  });
  it("skipped without blocked is not_run; drift on a pass keeps pass", () => {
    const r = buildRows([c(1), c(5)], {
      suites: [{ title: "x", specs: [
        spec("TC-1-1 Title 1", [t("desktop", "expected", [{ type: "case-drift", description: "renamed" }])]),
        spec("TC-1-5 T", [t("desktop", "skipped", [{ type: "fixme" }])]),
      ] }],
    });
    expect(r[0]).toMatchObject({ status: "pass", reason: "case-drift: renamed" });
    expect(r[1]).toMatchObject({ status: "not_run", reason: "skipped without blocked()" });
  });
  it("a pass never reports its declared finding; a fail without one reports only what was observed, on one capped line", () => {
    const long = "Error: expect(received).toBe(expected)\n\n  Expected: 404\n  Received: 201\n" + "x".repeat(500);
    const r = buildRows([c(1), c(2)], { suites: [{ title: "x", specs: [
      spec("TC-1-1 a", [t("desktop", "expected", [{ type: "finding", description: "declared defect" }])]),
      spec("TC-1-2 b", [t("desktop", "unexpected", [], { error: { message: long } })]),
    ] }] });
    expect(r[0]).toMatchObject({ status: "pass", reason: "" });
    expect(r[1]!.reason.startsWith("observed: Error: expect(received).toBe(expected) Expected: 404 Received: 201 x")).toBe(true);
    expect(r[1]!.reason).not.toContain("\n");
    expect(r[1]!.reason.length).toBe("observed: ".length + 300);
    expect(r[1]!.reason.endsWith("…")).toBe(true);
  });
  it("CSV round-trips quoting and column order", () => {
    const tricky = buildRows([c(1, { feature: 'say "hi", ok\nline2' })], { suites: [] });
    const parsed = parse(toCsv(tricky), { columns: true }) as Record<string, string>[];
    expect(Object.keys(parsed[0]!).join(",")).toBe("test_id,phase,row,module,feature,type,status,reason,evidence");
    expect(parsed[0]!.feature).toBe('say "hi", ok\nline2');
    expect(parsed[0]!.status).toBe("not_run");
  });
  it("summary has per-phase, per-module counts and the fail list", () => {
    const md = toSummary(rows, cases);
    expect(md).toMatch(/\| 1 \| 0 \| 2 \| 1 \| 0 \| 3 \|/);
    expect(md).toMatch(/\| Auth \| 0 \| 0 \| 0 \| 1 \| 1 \|/);
    expect(md).toContain("TC-1-2");
    expect(md).toContain("shot.png");
  });

  it("case-drift is kept on blocked and not_run rows", () => {
    const r = buildRows([c(1), c(2)], { suites: [{ title: "x", specs: [
      spec("TC-1-1 a", [t("desktop", "skipped", [{ type: "blocked", description: "no-sink" }, { type: "case-drift", description: "d1" }])]),
      spec("TC-1-2 b", [t("desktop", "skipped", [{ type: "fixme" }, { type: "case-drift", description: "d2" }])]),
    ] }] });
    expect(r[0]).toMatchObject({ status: "blocked", reason: "no-sink | case-drift: d1" });
    expect(r[1]).toMatchObject({ status: "not_run", reason: "skipped without blocked() | case-drift: d2" });
  });
  it("top-level report errors: banner in summary, returned to caller, matrix still written", () => {
    const dir = mkdtempSync(join(tmpdir(), "res-"));
    writeFileSync(join(dir, "r.json"), JSON.stringify({ suites: [], errors: [{ message: "\u001b[31mglobal-setup blew up\u001b[39m\nstack" }] }));
    const { rows, errors } = run(join(dir, "r.json"), join(dir, "out"), cases);
    expect(errors).toEqual(["global-setup blew up"]);
    expect(rows).toHaveLength(4);
    const md = readFileSync(join(dir, "out", "summary.md"), "utf8");
    expect(md.indexOf("RUN ERRORS")).toBeGreaterThan(-1);
    expect(md.indexOf("RUN ERRORS")).toBeLessThan(md.indexOf("## By phase"));
    expect(md).toContain("global-setup blew up");
  });
  it("summary states where evidence lives and the host timezone", () => {
    const md = toSummary(rows, cases, [], { timeZone: "Asia/Dhaka (UTC+06:00)" });
    expect(md).toContain("gitignored local artifacts");
    expect(md).toContain("Host timezone (read when this summary was generated): Asia/Dhaka (UTC+06:00).");
    expect(toSummary(rows, cases)).toMatch(/Host timezone \(read when this summary was generated\): \S+ \(UTC[+-]\d\d:\d\d\)\./);
  });
  it("unstable: a changed verdict is marked with both verdicts; not_run on either side is not compared", () => {
    const prev = new Map<string, Status>([["TC-1-1", "pass"], ["TC-1-2", "fail"], ["TC-1-3", "fail"]]);
    const marked = markUnstable(rows, prev);
    expect(marked.map((r) => r.status)).toEqual(["unstable", "fail", "unstable", "not_run"]);
    expect(marked[0]!.reason).toMatch(/^unstable: pass in run 1, fail in run 2 \| /);
    expect(marked[2]!.reason).toBe("unstable: fail in run 1, blocked in run 2 | no-email-sink");
    const md = toSummary(marked, cases, [], { compared: true, timeZone: "UTC (UTC+00:00)" });
    expect(md).toContain("| Phase | pass | fail | blocked | not_run | unstable | total |");
    expect(md).toContain("## Unstable (2)");
    expect(md.indexOf("## Unstable")).toBeLessThan(md.indexOf("## Failures"));
  });
  it("without --previous the output is the same as before the option existed", () => {
    const dir = mkdtempSync(join(tmpdir(), "res-"));
    writeFileSync(join(dir, "r.json"), JSON.stringify(report));
    run(join(dir, "r.json"), join(dir, "out"), cases);
    expect(readFileSync(join(dir, "out", "p0-results.csv"), "utf8")).toBe(toCsv(buildRows(cases, report)));
    const md = readFileSync(join(dir, "out", "summary.md"), "utf8");
    expect(md).toBe(toSummary(buildRows(cases, report), cases, []));
    expect(md).not.toContain("unstable");
  });
  it("--previous reads an earlier report.json or p0-results.csv", () => {
    const dir = mkdtempSync(join(tmpdir(), "res-"));
    writeFileSync(join(dir, "r.json"), JSON.stringify(report));
    run(join(dir, "r.json"), join(dir, "out1"), cases);
    const fromCsv = readPrevious(join(dir, "out1", "p0-results.csv"), cases);
    const fromJson = readPrevious(join(dir, "r.json"), cases);
    expect([...fromCsv]).toEqual([...fromJson]);
    const { rows: same } = run(join(dir, "r.json"), join(dir, "out2"), cases, join(dir, "out1", "p0-results.csv"));
    expect(same.map((r) => r.status)).toEqual(["fail", "fail", "blocked", "not_run"]);
    expect(parseArgs(["--previous", "a.csv", "--out", "o"])).toMatchObject({ previous: "a.csv", out: "o" });
    expect(() => parseArgs(["--previous"])).toThrow(/incomplete/);
    expect(() => parseArgs(["--bogus", "x"])).toThrow(/unknown/);
  });
  it("a report without suites is a clear error naming the file", () => {
    const dir = mkdtempSync(join(tmpdir(), "res-"));
    writeFileSync(join(dir, "bad.json"), "{}");
    expect(() => readReport(join(dir, "bad.json"))).toThrow(/bad\.json.*suites/);
  });
});
