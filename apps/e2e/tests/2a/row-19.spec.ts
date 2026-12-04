import { test, expect } from "../../src/fixtures.js";
import { docOf, expectNotFound, getDoc, makeDoc, para, sameDoc } from "./helpers.js";

test("TC-19-08 Cannot set icon on another organisation's doc", async ({ api }) => {
  const sajol = await api("sajol");
  const omar = await api("omar");
  const tag = Date.now().toString(36);
  const orgB = await makeDoc(omar, `Org B icon ${tag}`, docOf(para("b")), { icon: "📌", cover: "forest" });
  const own = await makeDoc(sajol, `Org A icon ${tag}`, docOf(para("a")));
  // control: the same PATCH on an own-org doc is accepted
  const ok = await sajol.patch(`documents/${own.id}`, { data: { icon: "🎯" } });
  expect(ok.status()).toBe(200);
  expect((await getDoc(sajol, own.id)).icon).toBe("🎯");

  await expectNotFound(await sajol.patch(`documents/${orgB.id}`, { data: { icon: "🎯" } }));
  const after = await getDoc(omar, orgB.id);
  sameDoc(orgB, after);
  expect(after.icon).toBe("📌");
  expect(after.cover).toBe("forest");
});
