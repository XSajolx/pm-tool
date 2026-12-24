import { test, expect } from "../src/fixtures.js";

test("as(sakif) lands on the app shell, not the sign-in page", async ({ as }) => {
  const page = await as("sakif");
  await page.goto("/");
  await expect(page.getByRole("button", { name: /sign in/i })).toHaveCount(0);
  await expect(page.getByRole("navigation").first()).toBeVisible();
  expect(new URL(page.url()).pathname).not.toMatch(/sign-?in|login/);
});

test("api(rafi) lists Riverside", async ({ api }) => {
  const res = await (await api("rafi")).get("/projects");
  expect(res.status()).toBe(200);
  const projects = (await res.json()) as { name: string }[];
  expect(projects.map((p) => p.name)).toContain("Riverside");
});

test("api(omar) cannot see Riverside (404)", async ({ api, baseline }) => {
  const res = await (await api("omar")).get(`/projects/${baseline.projects.riverside.id}`);
  expect(res.status()).toBe(404);
});
