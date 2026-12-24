import { test } from "../../src/fixtures.js";
import { expect, inviteClient, json, mkCompany, mkContact, mkDeal, project, workspace } from "../5a/helpers.js";

/** A guest sees the projects they were invited to, never client records, sales documents, staffing or form answers. */
test("GUEST-01 guests cannot read client records or hidden projects", async ({ baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Guest Reads Co");
  const g = await ws.add("guest", "Gita");
  const m = await ws.add("member", "Rafi");
  const p = await project(ws, "Hidden");
  const co = await mkCompany(ws.ownerApi, "Dotbox");
  const c = await mkContact(ws.ownerApi, "Mina", { companyId: co.id });
  const d = await mkDeal(ws.ownerApi, "Rebrand", { companyId: co.id });
  const paths = ["crm/contacts", `crm/contacts/${c.id}`, "crm/deals", "crm/deals/board", `crm/deals/${d.id}`, "crm/estimates", "crm/proposals", "crm/proposal-templates", "crm/contracts", "crm/contract-templates", "crm/meetings", `crm/notes/company/${co.id}`, "portal/access", "resourcing", `resourcing/plan-vs-logged/${p.id}`, `custom-fields/values/company/${co.id}`, `custom-fields/values/project/${p.id}`, `automations/trail?entityType=project&entityId=${p.id}`];
  const open: string[] = [];
  for (const path of paths) if ((await g.api.get(path)).ok()) open.push(path);
  expect(open).toEqual([]);
  for (const path of paths.slice(0, 12)) expect((await m.api.get(path)).status(), `member: ${path}`).toBe(200);
  for (const path of paths.slice(14).filter((x) => x.includes(p.id))) expect((await m.api.get(path)).status(), `member not on the project: ${path}`).toBe(404);
  // On a project they were invited to, a guest sees who has client access, but not the link that opens the portal as that client.
  const q = await project(ws, "Shared", [{ acct: g.acct, role: "viewer" }]);
  await inviteClient(ws.ownerApi, [q.id]);
  const links = async (api: typeof g.api) => (await json<{ link: string | null }[]>(await api.get(`portal/access?projectId=${q.id}`), "client links")).map((r) => Boolean(r.link));
  expect(await links(g.api)).toEqual([false]);
  expect(await links(ws.ownerApi)).toEqual([true]);
});
