/** Harness regression tests (no TC id, so the results report skips them) for two workspace bugs fixed on 2026-12-21. */
import { test, expect } from "../../src/fixtures.js";
import { bearer, newWorkspace, tokenFor } from "./auth-helpers.js";
import { addMembership } from "../1b/c-helpers.js";
import { withSql } from "../1b/helpers.js";

test("Regression: a person's workspaces come back oldest membership first (stable default workspace)", async ({ baseline }) => {
  const first = await newWorkspace(baseline.orgA.id, "Probe Order One");
  const second = await newWorkspace(baseline.orgA.id, "Probe Order Two");
  const third = await newWorkspace(baseline.orgA.id, "Probe Order Three");
  const u = first.owner;
  await addMembership(second.orgId, u.id, "member");
  await addMembership(third.orgId, u.id, "member");
  // scramble: make "third" the oldest and "first" the newest
  await withSql((sql) => sql`update memberships set created_at = now() - interval '3 days' where user_id = ${u.id} and organization_id = ${third.orgId}`);
  await withSql((sql) => sql`update memberships set created_at = now() - interval '2 days' where user_id = ${u.id} and organization_id = ${second.orgId}`);
  await withSql((sql) => sql`update memberships set created_at = now() where user_id = ${u.id} and organization_id = ${first.orgId}`);
  const me = await (await bearer(await tokenFor(u))).get("auth/me");
  const ids = ((await me.json()) as { memberships: { organizationId: string }[] }).memberships.map((m) => m.organizationId);
  expect(ids).toEqual([third.orgId, second.orgId, first.orgId]);
});

test("Regression: workspaces with the same name created at the same moment all succeed (no slug-clash 500)", async ({ baseline }) => {
  const { owner } = await newWorkspace(baseline.orgA.id, "Probe Same Base");
  const ctx = await bearer(await tokenFor(owner));
  const name = `Probe Same ${Date.now().toString(36)}`;
  const res = await Promise.all(Array.from({ length: 8 }, () => ctx.post("auth/organizations", { data: { name } })));
  const statuses = res.map((r) => r.status());
  expect(statuses, "every create answers 201").toEqual(Array(8).fill(201));
  const slugs = await Promise.all(res.map(async (r) => ((await r.json()) as { slug: string }).slug));
  expect(new Set(slugs).size).toBe(8);
});
