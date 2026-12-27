import { test, expect } from "../../src/fixtures.js";
import { crm, dotbox, mkProposal, proposalOf, publicCall, sendProposal } from "./helpers.js";

/**
 * Regressions: an accept racing a decline must never leave a signed proposal "declined",
 * and one recipient must never end up both accepted and declined.
 * Each round is a fresh proposal; the race is fired with both requests in flight together.
 */
const ROUNDS = 8;
type Rc = { token: string; acceptedAt: string | null; declinedAt: string | null };
const sign = { signerName: "Mr. Kim", signerTitle: "CEO", agreed: true };

test("Proposal race: one recipient accepts while another declines → stays accepted", async ({ baseline, uid }) => {
  const c = await crm(baseline.orgA.id, "CRM Race Two Co", { sajol: true, rafi: true });
  for (let i = 0; i < ROUNDS; i++) {
    const { kim, deal } = await dotbox(c.rafi!.api, `${uid()}r${i}`, { stage: "Proposal" });
    const p = await mkProposal(c.sajol!.api, deal.id);
    const sent = await sendProposal(c.sajol!.api, p.id, [{ contactId: kim.id }, { name: "Ms. Lee", email: `lee-${uid()}@dotbox.kr` }]);
    const [kimRc, leeRc] = sent.versions[0]!.recipients as unknown as Rc[];
    const [a, d] = await Promise.all([
      publicCall("post", `public/proposals/${kimRc!.token}/accept`, sign),
      publicCall("post", `public/proposals/${leeRc!.token}/decline`, { reason: "Too expensive" }),
    ]);
    expect(a.status, `round ${i}: accept`).toBe(201);
    expect([200, 201, 400], `round ${i}: decline answers`).toContain(d.status);
    expect((await proposalOf(c.sajol!.api, p.id)).status, `round ${i}: a signed proposal stays accepted`).toBe("accepted");
  }
});

test("Proposal race: the same recipient accepts and declines at once → never both", async ({ baseline, uid }) => {
  const c = await crm(baseline.orgA.id, "CRM Race One Co", { sajol: true, rafi: true });
  for (let i = 0; i < ROUNDS; i++) {
    const { kim, deal } = await dotbox(c.rafi!.api, `${uid()}s${i}`, { stage: "Proposal" });
    const p = await mkProposal(c.sajol!.api, deal.id);
    const sent = await sendProposal(c.sajol!.api, p.id, [{ contactId: kim.id }]);
    const token = (sent.versions[0]!.recipients[0] as unknown as Rc).token;
    const [a, d] = await Promise.all([
      publicCall("post", `public/proposals/${token}/accept`, sign),
      publicCall("post", `public/proposals/${token}/decline`, { reason: "Changed my mind" }),
    ]);
    expect(a.status, `round ${i}: accept`).toBe(201);
    const got = await proposalOf(c.sajol!.api, p.id);
    const rc = got.versions[0]!.recipients[0] as unknown as Rc;
    expect(rc.acceptedAt, `round ${i}: the signature stands`).toBeTruthy();
    expect(rc.declinedAt, `round ${i}: an accepted recipient is not also declined (decline answered ${d.status})`).toBeNull();
    expect(got.status, `round ${i}: proposal status`).toBe("accepted");
  }
});
