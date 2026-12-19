import { describe, expect, it } from "vitest";
import { likeContains } from "./like.js";

describe("likeContains", () => {
  it("wraps plain text in wildcards", () => {
    expect(likeContains("hello")).toBe("%hello%");
  });
  it("escapes LIKE wildcards and the escape character (row 123)", () => {
    expect(likeContains("0%")).toBe("%0\\%%");
    expect(likeContains("a_b")).toBe("%a\\_b%");
    expect(likeContains("0\\")).toBe("%0\\\\%");
  });
});
