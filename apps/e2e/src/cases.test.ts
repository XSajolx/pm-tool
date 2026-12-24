import { describe, expect, it } from "vitest";
import { loadP0Cases } from "./cases.js";

const FINANCE_MODULES = ["Invoicing", "Payments", "Recurring Billing", "Expenses", "Rate Cards", "Finance", "Estimates", "Budgets"];

describe("loadP0Cases", () => {
  const cases = loadP0Cases();

  it("returns the 647 non-finance P0 cases", () => {
    expect(cases).toHaveLength(647);
    expect(cases.every((c) => c.priority === "P0")).toBe(true);
  });

  it("has well-formed unique test ids", () => {
    const ids = cases.map((c) => c.testId);
    expect(ids.every((id) => /^TC-\d+-\d+$/.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("contains no finance module", () => {
    expect(cases.filter((c) => FINANCE_MODULES.includes(c.module))).toEqual([]);
  });

  it("matches the per-phase counts", () => {
    const counts: Record<string, number> = {};
    for (const c of cases) counts[c.phase] = (counts[c.phase] ?? 0) + 1;
    expect(counts).toEqual({ "1a": 72, "1b": 122, "1c": 64, "2a": 70, "2b": 72, "2c": 91, "3a": 39, "4a": 43, "5a": 74 });
  });
});
