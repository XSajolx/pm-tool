import { describe, expect, it } from "vitest";
import { pickMain, splitMoney } from "./currency.js";

describe("currency totals", () => {
  it("prefers the workspace default, else the most used", () => {
    expect(pickMain([], "USD")).toBe("USD");
    expect(pickMain([{ currency: "BDT", n: 9 }, { currency: "USD", n: 1 }], "USD")).toBe("USD");
    expect(pickMain([{ currency: "EUR", n: 1 }, { currency: "BDT", n: 9 }], "USD")).toBe("BDT");
  });
  it("never adds two currencies together", () => {
    const r = splitMoney([{ currency: "USD", due: 100 }, { currency: "BDT", due: 5000 }, { currency: "USD", due: 0.1 }, { currency: "EUR", due: 0 }], ["due"], "USD");
    expect(r).toEqual({ main: { due: 100.1 }, others: [{ currency: "BDT", due: 5000 }] });
  });
});
