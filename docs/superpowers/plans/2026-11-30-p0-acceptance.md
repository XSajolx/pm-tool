# P0 Acceptance Test Pass (non-finance) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run every non-finance P0 test case (647) against Orbit on a fully local stack and produce a pass / fail / blocked matrix per case, module and phase, so we know what is deliverable before the new contract.

**Architecture:** A new workspace package `apps/e2e` holds a Playwright suite. A local Supabase stack (Docker, via the Supabase CLI) provides auth and Postgres, so nothing touches the hosted project. Global setup resets the database, migrates, seeds the personas named in the cases, and signs each persona in once. Each test case becomes one Playwright test titled with its `test_id`, at the layer its *expected* line names: UI expectations in the browser, status-code and row expectations through the API. A results script joins the Playwright JSON report with `test-cases.csv` into a matrix.

**Tech Stack:** Playwright (chromium + one mobile project), Supabase CLI local stack, Drizzle migrations (existing), Node 22, TypeScript, vitest (for the results script only).

**Spec:** `~/Documents/pm-tool-graph/qa/test-cases.csv` (the cases: `test_id,row,module,feature,title,type,priority,preconditions,steps,expected`) and `~/Documents/pm-tool-graph/qa/release-plan.csv` (feature → phase). The finance split is the one in memory `orbit-nonfinance-before-contract`.

## Global Constraints

- Never point at the hosted Supabase project or production DB. `stack.sh` and global setup refuse to run unless `SUPABASE_URL` and `DATABASE_URL` hosts are `localhost` / `127.0.0.1`.
- No product code changes in this plan. A failing case is a finding, not a bug to fix here; fixes get their own plan.
- Never weaken an assertion to make a case pass. If the case's `expected` disagrees with the code's evident intent, annotate `case-drift` and ledger a ruling.
- Scope = `priority == "P0"` and the case's `row` not finance. Finance = release-plan `module` in {Invoicing, Payments, Recurring Billing, Expenses, Rate Cards, Finance, Estimates, Budgets} or feature name containing profitab / wip / aged receiv / p&l / overdue invoice. Expected count: **647**.
- Test title format: `` `${test_id} ${title}` `` exactly as in the CSV, one test per case.
- e2e servers use their own ports: API **3334**, web **5174**. The dev servers on 3333 / 5173 keep running untouched.
- Test credentials are generated per run and written only to `apps/e2e/.auth/` (git-ignored); never printed in logs or chat.
- Pin every new dependency to an exact version published at least 14 days ago (`@playwright/test`, `supabase` CLI); record the versions in the ledger.
- Branch `test/p0-acceptance` from `main`. The gateway branch and its workspace are not touched.

## Review Focus

1. **Data bleed between tests:** a test that renames, deletes or locks a shared seeded entity breaks later tests. Every test that mutates creates its own uniquely named entities (`uid()` suffix); shared baseline rows are read-only.
2. **Lockout cases lock a persona other tests need:** 5 wrong passwords lock the account for 15 min. Lockout and reset cases use throwaway users from `freshUser()`, never a baseline persona.
3. **Tenant cases that only check the status code:** "No rows in org A change" must be asserted by reading the rows back as an Org A persona after the attempt.
4. **Timing-dependent UI (chat realtime, toasts, "Uploading 2…")**: use Playwright's auto-waiting `expect(...).toBeVisible()` / `toHaveText`, never fixed sleeps; transient text is asserted with `toBeVisible` then `toBeHidden`.
5. **Emails:** auth emails (reset) land in the local stack's mail catcher and are read from it; app emails through Resend have no local sink, so cases whose only expectation is an app email are `blocked: no-email-sink`, not passed.

---

## DAG

```mermaid
graph LR
  T0[T0 local Supabase stack] --> T1[T1 seed personas]
  T1 --> T2[T2 Playwright harness]
  T2 --> T3[T3 results matrix]
  T3 --> P1a[T4 1a · 72] & P1b[T5 1b · 122] & P1c[T6 1c · 64] & P2a[T7 2a · 70] & P2b[T8 2b · 72] & P2c[T9 2c · 91] & P3a[T10 3a · 39] & P4a[T11 4a · 43] & P5a[T12 5a · 74]
  P1a & P1b & P1c & P2a & P2b & P2c & P3a & P4a & P5a --> T13[T13 report + graph + Obsidian]
```

Phase tasks are independent of each other; run them in phase order so early findings inform later fixtures.

---

### Task 0: Local Supabase stack

**Files:**
- Create: `apps/e2e/package.json` (name `@pm/e2e`, private; scripts `stack`, `e2e`, `results` — no `test` script, so `turbo run test` skips it)
- Create: `apps/e2e/supabase/config.toml` (from `npx supabase@<pinned> init`, then: asymmetric JWT signing key enabled via `[auth] signing_keys_path`, email confirmations off, site_url `http://localhost:5174`)
- Create: `apps/e2e/scripts/stack.sh` (`up` | `down` | `env`)
- Modify: `.gitignore` (`apps/e2e/.auth/`, `apps/e2e/test-results/`, `apps/e2e/playwright-report/`, `apps/e2e/supabase/signing_keys.json`, `apps/e2e/.uploads/`)

**Interfaces:**
- Produces: `stack.sh env` prints `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL` (the stack's Postgres, db `postgres`), `MAIL_URL` (mail catcher) as `KEY=value` lines, all localhost.

- [ ] **Step 1:** `git switch -c test/p0-acceptance main`; create the package and `supabase init` inside `apps/e2e`.
- [ ] **Step 2:** `stack.sh up` → `supabase start`. Expected: stack running; `curl $SUPABASE_URL/auth/v1/.well-known/jwks.json` returns a key with `"alg":"ES256"`. If the pinned CLI cannot sign ES256, ledger a ruling (newer pinned CLI) — do not add an HS256 path to `TokenService`.
- [ ] **Step 3:** Prove the API accepts local tokens: create one user with the admin API, password-grant a token, start the API against the stack (`DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY` from `stack.sh env`, `API_PORT=3334`, `UPLOAD_DIR=apps/e2e/.uploads`) after `drizzle-kit migrate`, and call an authenticated route. Expected: not 401.
- [ ] **Step 4:** Commit `test(e2e): local Supabase stack for acceptance runs`.

### Task 1: Seed personas and baseline

**Files:**
- Create: `apps/e2e/src/cases.ts`
- Create: `apps/e2e/src/seed.ts`
- Test: `apps/e2e/src/cases.test.ts` (vitest)

**Interfaces:**
- Produces: `loadP0Cases(qaDir = process.env.ORBIT_QA_DIR ?? "~/Documents/pm-tool-graph/qa"): Case[]` with `Case = { testId, row, module, feature, title, type, priority, preconditions, steps, expected, phase }`, filtered by the Global Constraints scope.
- Produces: `seedBaseline(env): Promise<Baseline>` where `Baseline = { orgA: { id, name: "Org A" }, orgB: { id, name: "Org B" }, people: Record<Persona, { id, email, orgId, role }>, projects: { riverside: { id, spaceId, listId } , harbour: {...}, acmeSite: {...} } }` and `Persona = "sakif" | "sajol" | "mina" | "rafi" | "tania" | "karim" | "nadia" | "kim" | "omar"`.
- Produces: `freshUser(env, orgId, role): Promise<{ id, email, password }>` for cases that lock, reset or delete a user.

Roles (from the cases' preconditions): Sakif owner, Sajol admin, Mina admin, Rafi / Tania / Karim member, Nadia guest on Riverside, Kim client, all Org A; Omar member of Org B only. Riverside has Rafi as contributor and Nadia as guest.

- [ ] **Step 1: failing test** — `loadP0Cases()` returns 647 cases; every `testId` matches `/^TC-\d+-\d+$/` and is unique; no case has a finance module; phase counts equal `{1a:72,1b:122,1c:64,2a:70,2b:72,2c:91,3a:39,4a:43,5a:74}`.
- [ ] **Step 2:** run `pnpm --filter @pm/e2e exec vitest run src/cases.test.ts` → FAIL (module missing).
- [ ] **Step 3:** implement `loadP0Cases` (CSV with quoted multi-line fields — use `csv-parse/sync`, pinned).
- [ ] **Step 4:** run → PASS.
- [ ] **Step 5:** implement `seedBaseline`: auth users through the local admin API (service role key), app rows the way `apps/api/src/db/seed.ts` inserts them (users, organizations, memberships with role, a space with To Do / In Progress / In Review / Done, the three projects). Passwords are random per run and written with the baseline to `apps/e2e/.auth/baseline.json`.
- [ ] **Step 6:** verify: run seed against a freshly migrated stack, then sign in as every persona through `POST http://localhost:3334/api/auth/sign-in`. Expected: 9 successes; Omar's `GET /projects` lists no Org A project.
- [ ] **Step 7:** commit `test(e2e): case loader and persona seed`.

### Task 2: Playwright harness

**Files:**
- Create: `apps/e2e/playwright.config.ts` (projects `desktop` = chromium 1440×900 with `grepInvert: /@mobile/`, `mobile` = Pixel 7 with `grep: /@mobile/` (the `ux-mobile` cases); `workers: 4`; `retries: 0`; reporters `list` + `json` to `test-results/report.json`; `webServer` entries start API :3334 and web :5174 with the stack env, `reuseExistingServer: false`)
- Create: `apps/e2e/src/global-setup.ts` (refuse non-local hosts → reset `public` schema → migrate → `seedBaseline` → UI sign-in per persona into `.auth/<persona>.json` storage state)
- Create: `apps/e2e/src/fixtures.ts`
- Test: `apps/e2e/tests/harness.spec.ts`

**Interfaces:**
- Produces fixtures: `as(persona: Persona): Promise<Page>` (browser page with that persona's storage state); `api(persona: Persona): Promise<APIRequestContext>` (baseURL `http://localhost:3334/api`, bearer + `x-org-id`); `baseline: Baseline`; `uid(): string` (8-char unique suffix); `blocked(reason: string)` (marks the test `fixme` with annotation `blocked:<reason>`); `finding(note: string)` / `caseDrift(note: string)` (annotations read by T3).
- Produces convention: one spec file per release-plan row, `tests/<phase>/row-<row>.spec.ts`, one `test()` per case.

- [ ] **Step 1: failing test** `harness.spec.ts`: `as("sakif")` lands on the app shell (not the sign-in page); `api("rafi").get("/projects")` is 200 and includes Riverside; `api("omar").get("/projects/<riverside id>")` is 404.
- [ ] **Step 2:** `pnpm --filter @pm/e2e e2e tests/harness.spec.ts` → FAIL (no config).
- [ ] **Step 3:** implement config, global setup, fixtures.
- [ ] **Step 4:** run → 3 passed; run twice in a row → still 3 passed (setup is repeatable).
- [ ] **Step 5:** commit `test(e2e): Playwright harness with persona fixtures`.

### Task 3: Results matrix

**Files:**
- Create: `apps/e2e/scripts/results.ts`
- Test: `apps/e2e/scripts/results.test.ts` (vitest, small fixture report)

**Interfaces:**
- Consumes: `loadP0Cases`; Playwright `test-results/report.json`.
- Produces: `apps/e2e/results/p0-results.csv` with columns `test_id,phase,row,module,feature,type,status,reason,evidence` where `status ∈ pass | fail | blocked | not_run`, and `apps/e2e/results/summary.md` (counts per phase and module, then every `fail` with its reason).

Status rules: passed → `pass`; failed / timed out → `fail` (reason = first line of the error, or the `finding` annotation); `fixme` with `blocked:` → `blocked`; a case with no test → `not_run`. `evidence` = relative path of the failure screenshot / trace when present.

- [ ] **Step 1: failing test** — given a fixture report with one passed, one failed (annotation `finding: X`), one `blocked:no-email-sink` and a 4-case CSV, the CSV has 4 rows with statuses `pass, fail, blocked, not_run` and reason `X` on the fail.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** run → PASS.
- [ ] **Step 5:** commit `test(e2e): results matrix`.

### Tasks 4–12: One task per phase

| Task | Phase | Cases |
|---|---|---|
| 4 | 1a Foundation | 72 |
| 5 | 1b | 122 |
| 6 | 1c | 64 |
| 7 | 2a | 70 |
| 8 | 2b | 72 |
| 9 | 2c | 91 |
| 10 | 3a | 39 |
| 11 | 4a | 43 |
| 12 | 5a | 74 |

**Files:** Create `apps/e2e/tests/<phase>/row-<row>.spec.ts` for each row in the phase.

**Interfaces:** Consumes the T2 fixtures and `baseline`; nothing new is produced.

Per case:
- Arrange the case's `preconditions` with `api(...)` calls (fast, deterministic), using `uid()` names; only baseline personas and projects are shared.
- Act at the layer the `steps` name ("click", "open" → browser; "call POST /files" → API).
- Assert every clause of `expected` — UI text with `toHaveText` / `toBeVisible`, statuses with `expect(res.status()).toBe(...)`, "no rows change" by reading back as an Org A persona.
- Tag `ux-mobile` cases `@mobile`.
- A case the stack cannot exercise (app email, third-party OAuth, payment provider) → `blocked("<reason>")`.

- [ ] **Step 1:** write the phase's specs.
- [ ] **Step 2:** run `pnpm --filter @pm/e2e e2e tests/<phase>`.
- [ ] **Step 3:** for each failure, re-read the case and the test. Test wrong → fix the test. Product disagrees with the case → keep the assertion, add `finding("<what the product did>")`. Case outdated against clear code intent → `caseDrift(...)` + ledger ruling.
- [ ] **Step 4:** run again; `pnpm --filter @pm/e2e results`; every case of the phase is `pass`, `fail` with a finding, or `blocked` — none `not_run`.
- [ ] **Step 5:** commit `test(e2e): phase <phase> P0 cases (<pass>/<total> pass)`.

### Task 13: Report

**Files:**
- Modify: `apps/e2e/results/summary.md` (regenerated)
- Create: `~/Documents/pm-tool-graph/qa/results/2026-11-30-p0-run.csv` (copy of the matrix)
- Create: `~/Documents/pm-tool-graph/qa/tools/augment-p0-run.py` (adds one `p0run_<test_id>` status onto each existing test-case node and one node per finding, linked to its feature)
- Obsidian (yumme vault): note "Orbit — 18 P0 acceptance run", linked from "Orbit release plan.md"

- [ ] **Step 1:** full run `pnpm --filter @pm/e2e e2e && pnpm --filter @pm/e2e results`. Expected: 647 rows, 0 `not_run`.
- [ ] **Step 2:** write graph + Obsidian; commit `test(e2e): P0 acceptance run results`; push the branch and open a draft PR (results only, no product changes).
- [ ] **Step 3:** STOP — report the per-phase pass rate and the findings list to the user. ClickUp updates and product fixes need their go-ahead.
