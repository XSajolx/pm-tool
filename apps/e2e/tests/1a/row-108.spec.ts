import { test, expect } from "../../src/fixtures.js";
import { WEB_URL } from "../../src/stack-env.js";
import { openSettingsSection, uiSignIn } from "./auth-helpers.js";
import { json, path, workspace } from "./b-helpers.js";

const NOTICE = "You can view these settings. Only owners and admins can change them.";
type Branding = { name: string; brandColor: string; brandLogoUrl: string | null; brandFooter: string | null; brandFaviconUrl: string | null };
const rgbOf = (s: string) => (s.match(/\d+/g) ?? []).slice(0, 3).map(Number) as [number, number, number];
const brandHex = (page: import("@playwright/test").Page) => page.evaluate(() => document.documentElement.style.getPropertyValue("--brand-hex"));

test("TC-108-01 Change accent colour recolours the app live", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Teal Co", "Sakif");
  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, ws.owner.email, ws.owner.password);
  await openSettingsSection(page, "Branding");
  await expect(page.getByRole("heading", { name: "Branding" })).toBeVisible();
  expect(await brandHex(page)).toBe("#6366f1"); // default indigo before the change
  // The accent is what active nav / primary buttons use: sample the active Settings section's text colour (text-indigo-700) before and after.
  const active = page.getByRole("button", { name: /^Branding/ });
  const before = rgbOf(await active.evaluate((el) => getComputedStyle(el).color));

  const patch = page.waitForResponse(path("branding", "PATCH"));
  await page.locator("input[type=color]").first().fill("#0f766e");
  const res = await patch;
  expect(res.status()).toBe(200);
  const body = (await res.json()) as Branding;
  expect(body).toMatchObject({ name: "Teal Co", brandColor: "#0f766e" });
  for (const k of ["brandLogoUrl", "brandFooter", "brandFaviconUrl"]) expect(body).toHaveProperty(k); // the full branding object

  // Live, no reload.
  await expect.poll(() => brandHex(page)).toBe("#0f766e");
  await expect.poll(async () => rgbOf(await active.evaluate((el) => getComputedStyle(el).color)), { message: "active item recoloured" }).not.toEqual(before);
  const [r, g, b] = rgbOf(await active.evaluate((el) => getComputedStyle(el).color));
  expect(g, "teal: green channel leads red").toBeGreaterThan(r + 30);
  expect(b, "teal: blue channel leads red").toBeGreaterThan(r + 30);
  expect(Math.abs(g - b), "teal, not blue/indigo").toBeLessThan(25);
  const band = page.locator("div.text-white[style*='background']").first();
  await expect(band).toHaveCSS("background-color", "rgb(15, 118, 110)");
  expect(((await (await ws.ownerApi.get("branding")).json()) as Branding).brandColor).toBe("#0f766e");
  await ctx.close();
});

test("TC-108-07 Member cannot change branding", async ({ browser, baseline }) => {
  const ws = await workspace(baseline.orgA.id, "Brand RBAC Co");
  const rafi = await ws.add("member", "Rafi");
  // Positive control: the owner's identical PATCH works.
  expect((await ws.ownerApi.patch("branding", { data: { brandColor: "#0f766e" } })).status()).toBe(200);

  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, rafi.acct.email, rafi.acct.password);
  await openSettingsSection(page, "Branding");
  await expect(page.getByText(NOTICE)).toBeVisible();
  await expect(page.getByLabel("Workspace name")).toBeDisabled();
  await expect(page.locator("input[type=color]").first()).toBeDisabled();
  await expect(page.getByLabel("Logo URL")).toBeDisabled();
  await expect(page.getByLabel("Favicon URL")).toBeDisabled();
  await expect(page.getByLabel("Footer line")).toBeDisabled();

  const patch = await rafi.api.patch("branding", { data: { brandColor: "#000000" } });
  expect(patch.status()).toBe(403);
  expect((await patch.json()).message).toBe("Requires role: owner or admin");
  expect((await rafi.api.get("branding")).status()).toBe(200);
  expect(((await (await ws.ownerApi.get("branding")).json()) as Branding).brandColor).toBe("#0f766e"); // unchanged
  await ctx.close();
});

test("TC-108-08 Branding is per organisation", async ({ browser, baseline, caseDrift }) => {
  caseDrift("Four differences from the case. (1) 'org A' and 'org B' are two throwaway workspaces (Teal Org A, #0f766e, with a logo and footer; Indigo Org B, default #6366f1) so the baseline orgs stay untouched; Sakif is the owner of A and became a member of B through POST /members/invite. (2) The org switcher is clicked and --brand-hex, the sidebar name and the logo are asserted in A, in B and back in A, as the case says. (3) 'open a B invoice PDF' is done by fetching GET /finance/invoices/:id/pdf for a draft invoice in each workspace and reading the PDF bytes (the renderer writes uncompressed text), asserting B's PDF has B's name and colour and none of A's name, footer or colour, with A's own PDF as the control. (4) The invoice PDF has no logo slot, so 'no bleed of A's logo' is asserted on the sidebar only; the PDF clause covers the footer, name and colour.");
  const A = await workspace(baseline.orgA.id, "Teal Org A", "Sakif");
  const B = await workspace(baseline.orgA.id, "Indigo Org B", "Bob");
  // Sakif is also a member of B (inviting an existing account adds the membership at once).
  expect((await B.ownerApi.post("members/invite", { data: { email: A.owner.email, role: "member" } })).status()).toBeLessThan(300);
  const logo = "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='8'%3E%3Crect width='8' height='8' fill='%230f766e'/%3E%3C/svg%3E";
  const footerA = "Teal Org A footer line 4242";
  expect((await A.ownerApi.patch("branding", { data: { brandColor: "#0f766e", brandLogoUrl: logo, brandFooter: footerA } })).status()).toBe(200);
  const bBranding = (await (await B.ownerApi.get("branding")).json()) as Branding;
  expect(bBranding.brandColor).toBe("#6366f1");
  expect(bBranding.brandLogoUrl).toBeNull();

  const ctx = await browser.newContext({ baseURL: WEB_URL });
  const page = await ctx.newPage();
  await uiSignIn(page, A.owner.email, A.owner.password);
  const sidebar = page.locator("aside").first();
  // Org A: teal, its own name and logo.
  await expect(sidebar).toContainText("Teal Org A");
  await expect.poll(() => brandHex(page)).toBe("#0f766e");
  await expect(sidebar.locator("img").first()).toHaveAttribute("src", logo);

  // Switch to B.
  await sidebar.getByRole("button", { name: /Teal Org A/ }).click();
  await page.getByRole("button", { name: /Indigo Org B/ }).click();
  await expect(sidebar).toContainText("Indigo Org B");
  await expect.poll(() => brandHex(page)).toBe("#6366f1");
  await expect(sidebar.locator("img")).toHaveCount(0);
  await expect(sidebar).not.toContainText("Teal Org A");

  // Back to A.
  await sidebar.getByRole("button", { name: /Indigo Org B/ }).click();
  await page.getByRole("button", { name: /Teal Org A/ }).click();
  await expect.poll(() => brandHex(page)).toBe("#0f766e");
  await expect(sidebar.locator("img").first()).toHaveAttribute("src", logo);
  await ctx.close();

  // PDFs: an invoice in each workspace; B's must carry B's name/colour and nothing of A's.
  const mk = async (api: typeof A.ownerApi, title: string) => {
    const inv = await json<{ id: string }>(await api.post("finance/invoices", { data: { title, items: [{ description: "Work", quantity: 1, unitPrice: 100 }] } }), "create invoice");
    const res = await api.get(`finance/invoices/${inv.id}/pdf`);
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("application/pdf");
    return (await res.body()).toString("latin1");
  };
  const pdfA = await mk(A.ownerApi, "A invoice");
  const pdfB = await mk(B.ownerApi, "B invoice");
  // Control: A's own PDF carries A's brand (so the absence in B's PDF is meaningful).
  expect(pdfA).toContain("Teal Org A");
  expect(pdfA).toContain(footerA);
  expect(pdfA).toContain("0.059 0.463 0.431 rg");
  expect(pdfB).toContain("Indigo Org B");
  expect(pdfB).not.toContain("Teal Org A");
  expect(pdfB).not.toContain(footerA);
  expect(pdfB).not.toContain("0.059 0.463 0.431 rg");
});
