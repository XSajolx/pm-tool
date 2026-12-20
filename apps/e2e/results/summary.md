# P0 acceptance results

647 cases: 611 pass, 4 fail, 31 blocked, 0 not_run, 1 unstable

Evidence paths are relative to apps/e2e and point at gitignored local artifacts (test-results/), which are not committed. Host timezone (read when this summary was generated): Asia/Dhaka (UTC+06:00).

## By phase

| Phase | pass | fail | blocked | not_run | unstable | total |
|---|---|---|---|---|---|---|
| 1a | 69 | 1 | 2 | 0 | 0 | 72 |
| 1b | 120 | 0 | 2 | 0 | 0 | 122 |
| 1c | 62 | 1 | 0 | 0 | 1 | 64 |
| 2a | 70 | 0 | 0 | 0 | 0 | 70 |
| 2b | 68 | 0 | 4 | 0 | 0 | 72 |
| 2c | 85 | 1 | 5 | 0 | 0 | 91 |
| 3a | 35 | 0 | 4 | 0 | 0 | 39 |
| 4a | 40 | 1 | 2 | 0 | 0 | 43 |
| 5a | 62 | 0 | 12 | 0 | 0 | 74 |
| **Total** | 611 | 4 | 31 | 0 | 1 | 647 |

## By module

| Module | pass | fail | blocked | not_run | unstable | total |
|---|---|---|---|---|---|---|
| Auth & Roles | 52 | 1 | 2 | 0 | 0 | 55 |
| Automations | 8 | 0 | 0 | 0 | 0 | 8 |
| Chat | 52 | 0 | 0 | 0 | 0 | 52 |
| Contracts | 18 | 0 | 0 | 0 | 0 | 18 |
| CRM | 38 | 1 | 4 | 0 | 0 | 43 |
| Dashboards | 29 | 0 | 2 | 0 | 0 | 31 |
| Docs | 132 | 1 | 0 | 0 | 1 | 134 |
| Inbox | 29 | 0 | 5 | 0 | 0 | 34 |
| Other | 56 | 0 | 4 | 0 | 0 | 60 |
| Productivity | 55 | 0 | 4 | 0 | 0 | 59 |
| Reporting | 13 | 1 | 0 | 0 | 0 | 14 |
| Resource Planning | 10 | 0 | 0 | 0 | 0 | 10 |
| Settings | 41 | 0 | 10 | 0 | 0 | 51 |
| Tasks | 78 | 0 | 0 | 0 | 0 | 78 |
| **Total** | 611 | 4 | 31 | 0 | 1 | 647 |

## Unstable (1)

### TC-8-01 Insert a checklist from the slash menu and from the "[ ] " shortcut

- Reason: unstable: fail in run 1, pass in run 2
- Evidence: none


## Failures (4)

### TC-18-02 Global search lists docs with icon, title, project and snippet; Enter navigates

- Reason: observed: Error: expect(locator).toBeVisible() failed Locator: getByTestId('global-search').getByLabel('Search') Expected: visible Timeout: 5000ms Error: element(s) not found Call log: - Expect "toBeVisible" getByTestId('global-search').getByLabel('Search') with timeout 5000ms - waiting for getByTestId('glob…
- Evidence: test-results/artifacts/1c-row-18-TC-18-02-Global--6a2e8-and-snippet-Enter-navigates-desktop/trace.zip

### TC-52-02 Only one primary contact per company (server demotes the previous one)

- Reason: Opened from the company page, 'Edit contact' does not know the contact's company: the Company select shows 'No company' and the 'Primary contact for this company' checkbox is not rendered (it only shows when a company is selected), so Ms. Lee cannot be made primary from the UI as step 2 says. CompanyPage passes the raw company.contacts row (companyId only) to ContactDialog, which reads contact.company?.id. Saving that dialog would also send companyId: null. \| observed: Error: locator.evaluate: Error: strict mode violation: locator('form').filter({ has: getByRole('heading', { name: 'Edit contact' }) }).getByLabel('Company') resolved to 2 elements: 1) <select class="w-full rounded-md border border-border bg-white px-3 py-1.5 text-sm outline-none transition focus:bo… \| case-drift: company 'Dotbox' → 'Dotbox <uid>'. Because the checkbox is missing (finding), the server rule itself is exercised with PATCH /crm/contacts/<lee> {isPrimary: true} (a T13 probe, not the case's UI step) and the Contacts tab and the API are then read as the case says in steps 3 and 4.
- Evidence: test-results/artifacts/2c-row-52-TC-52-02-Only-on-45c6a-r-demotes-the-previous-one--desktop/trace.zip

### TC-82-05 Guest is blocked from finance, rates, reports and settings writes

- Reason: GET /api/finance/invoices (the invoice list) answers 200 to a guest instead of 403 'Requires role: owner or admin': InvoicesController.list/summary/settings/:id carry no @Roles decorator (the rates, reports and SSO routes are guarded and do answer 403). Baseline has no invoices, so the guest saw an empty list; with invoices present the same route would return them. \| observed: Error: expect(received).toBe(expected) // Object.is equality Expected: "Requires role: owner or admin" Received: "Requires role: owner or admin or member" \| case-drift: Paths differ from the case: GET /api/invoices is GET /api/finance/invoices, GET /api/rates is GET /api/finance/rates, GET /api/reports/utilisation is GET /api/finance/reports/utilization (US spelling). The first would 404 before any guard; I used the real routes. Expectation unchanged.
- Evidence: test-results/artifacts/1a-row-82-TC-82-05-Guest-i-83fc2-reports-and-settings-writes-desktop/trace.zip

### TC-161-03 Expenses net of refunds, personal and rejected excluded; margin

- Reason: The pending (unapproved) 45 Travel expense is counted: Expenses 295.00, Net 705.00, Margin 70.5%, categories Software 250.00 (84.75%) and Travel 45.00 (15.25%), expenseCount 3 instead of 2. ReportsService.pnl() only excludes personal and rejected rows. The case itself notes this and says to log it. Personal (80), rejected (120) and the refund (-50) behave as specified. \| observed: Error: API expenses expect(received).toBe(expected) // Object.is equality Expected: 250 Received: 295 \| case-drift: a throwaway workspace: owner 'Sakif' enters the approved rows (an admin's expense is approved on entry); the pending 45 Travel and the rejected 120 are entered by member 'Rafi' (members' expenses wait for approval), the 120 is then rejected by the owner. Income 1,000 on cash basis (one invoice paid in September). Money prints with the symbol.
- Evidence: test-results/artifacts/4a-row-161-TC-161-03-Expen-c0827-nd-rejected-excluded-margin-desktop/trace.zip

