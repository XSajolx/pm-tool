import { describe, expect, it } from "vitest";
import { isSlugClash, slugBase } from "./org-slug.js";

describe("slugBase", () => {
  it("lower-cases and joins words with dashes", () => {
    expect(slugBase("Reject Co")).toBe("reject-co");
    expect(slugBase("  4S — Digital!! ")).toBe("4s-digital");
  });
  it("falls back to 'workspace' and caps the length", () => {
    expect(slugBase("!!!")).toBe("workspace");
    expect(slugBase("a".repeat(80))).toHaveLength(48);
  });
});

describe("isSlugClash", () => {
  it("recognises the slug unique violation, also when wrapped", () => {
    const pg = { code: "23505", constraint_name: "organizations_slug_uq" };
    expect(isSlugClash(pg)).toBe(true);
    expect(isSlugClash({ message: "Failed query", cause: pg })).toBe(true);
  });
  it("ignores other errors", () => {
    expect(isSlugClash({ code: "23505", constraint_name: "memberships_org_user_uq" })).toBe(false);
    expect(isSlugClash(new Error("boom"))).toBe(false);
  });
});
