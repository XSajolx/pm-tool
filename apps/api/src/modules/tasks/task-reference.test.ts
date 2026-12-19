import { describe, expect, it } from "vitest";
import { isReferenceClash, nextTaskReference } from "./task-reference.js";

describe("nextTaskReference", () => {
  it("starts at PM-1 and follows the highest number used", () => {
    expect(nextTaskReference(null)).toBe("PM-1");
    expect(nextTaskReference(142)).toBe("PM-143");
  });
});

describe("isReferenceClash", () => {
  it("recognises the reference unique violation, also when wrapped", () => {
    const pg = { code: "23505", constraint_name: "tasks_org_reference_uq" };
    expect(isReferenceClash(pg)).toBe(true);
    expect(isReferenceClash({ message: "Failed query", cause: pg })).toBe(true);
  });
  it("ignores other errors", () => {
    expect(isReferenceClash({ code: "23505", constraint_name: "other_uq" })).toBe(false);
    expect(isReferenceClash(new Error("boom"))).toBe(false);
  });
});
