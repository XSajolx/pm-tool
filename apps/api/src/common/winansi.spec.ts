import { describe, expect, it } from "vitest";
import { pdfText } from "./winansi.js";

describe("pdfText", () => {
  it("keeps typographic punctuation at its WinAnsi code", () => {
    expect(pdfText("“a” – b… €")).toBe("\x93a\x94 \x96 b\x85 \x80");
  });
  it("falls back to the base letter, then to ?", () => {
    expect(pdfText("Wiśniewska Łódź é")).toBe("Wisniewska Lódz é");
    expect(pdfText("আ")).toBe("?");
  });
  it("escapes the string delimiters", () => {
    expect(pdfText("a(b)\\")).toBe("a\\(b\\)\\\\");
  });
});
