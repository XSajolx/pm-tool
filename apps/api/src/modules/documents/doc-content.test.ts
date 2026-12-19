import { describe, expect, it } from "vitest";
import { newlyMentioned, type PmNode } from "./doc-content.js";

const mention = (id: string): PmNode => ({ type: "mention", attrs: { kind: "user", id, label: id } });
const doc = (...ids: string[]): PmNode => ({ type: "doc", content: [{ type: "paragraph", content: ids.map(mention) }] });

describe("newlyMentioned", () => {
  const members = new Set(["rafi", "karim", "sajol"]);
  it("returns people mentioned for the first time", () => {
    expect(newlyMentioned(doc("rafi"), doc("rafi", "karim"), "sajol", members)).toEqual(["karim"]);
  });
  it("never notifies the author", () => {
    expect(newlyMentioned(null, doc("sajol"), "sajol", members)).toEqual([]);
  });
  it("drops mentions of people outside the workspace (TC-15-08)", () => {
    expect(newlyMentioned(doc(), doc("omar", "rafi"), "sajol", members)).toEqual(["rafi"]);
  });
});
