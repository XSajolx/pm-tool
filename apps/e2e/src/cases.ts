import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse } from "csv-parse/sync";

export type Case = {
  testId: string;
  row: number;
  module: string;
  feature: string;
  title: string;
  type: string;
  priority: string;
  preconditions: string;
  steps: string;
  expected: string;
  phase: string;
};

const FINANCE_MODULES = new Set(["invoicing", "payments", "recurring billing", "expenses", "rate cards", "finance", "estimates", "budgets"]);
const FINANCE_FEATURE = /profitab|wip|aged receiv|p&l|overdue invoice/i;

const isFinance = (module: string, feature: string) => FINANCE_MODULES.has(module.trim().toLowerCase()) || FINANCE_FEATURE.test(feature);

const read = (path: string) => parse(readFileSync(path, "utf8"), { columns: true, skip_empty_lines: true, bom: true }) as Record<string, string>[];

/** P0 cases outside finance, joined to the release plan for their phase. */
export function loadP0Cases(qaDir = process.env.ORBIT_QA_DIR ?? "~/Documents/pm-tool-graph/qa"): Case[] {
  const dir = qaDir.startsWith("~") ? join(homedir(), qaDir.slice(1)) : qaDir;
  const plan = new Map(read(join(dir, "release-plan.csv")).map((r) => [r.trs_row!, r]));
  const out: Case[] = [];
  for (const r of read(join(dir, "test-cases.csv"))) {
    if (r.priority !== "P0") continue;
    const p = plan.get(r.row!);
    if (!p) throw new Error(`${r.test_id}: row ${r.row} not in release-plan.csv`);
    if (isFinance(p.module!, p.feature!) || isFinance(r.module!, r.feature!)) continue;
    out.push({
      testId: r.test_id!, row: Number(r.row), module: r.module!, feature: r.feature!, title: r.title!, type: r.type!,
      priority: r.priority!, preconditions: r.preconditions!, steps: r.steps!, expected: r.expected!, phase: p.phase!,
    });
  }
  return out;
}
