# P0 acceptance results

647 cases: 611 pass, 4 fail, 31 blocked, 0 not_run, 1 unstable

Evidence paths are relative to apps/e2e and point at gitignored local artifacts (test-results/), which are not committed. Host timezone (read when this summary was generated): Asia/Dhaka (UTC+06:00).

## By phase

| Phase | pass | fail | blocked | not_run | unstable | total |
|---|---|---|---|---|---|---|
| 1a | 70 | 0 | 2 | 0 | 0 | 72 |
| 1b | 120 | 0 | 2 | 0 | 0 | 122 |
| 1c | 64 | 0 | 0 | 0 | 0 | 64 |
| 2a | 70 | 0 | 0 | 0 | 0 | 70 |
| 2b | 67 | 1 | 4 | 0 | 0 | 72 |
| 2c | 84 | 2 | 5 | 0 | 0 | 91 |
| 3a | 35 | 0 | 4 | 0 | 0 | 39 |
| 4a | 39 | 1 | 2 | 0 | 1 | 43 |
| 5a | 62 | 0 | 12 | 0 | 0 | 74 |
| **Total** | 611 | 4 | 31 | 0 | 1 | 647 |

## By module

| Module | pass | fail | blocked | not_run | unstable | total |
|---|---|---|---|---|---|---|
| Auth & Roles | 53 | 0 | 2 | 0 | 0 | 55 |
| Automations | 8 | 0 | 0 | 0 | 0 | 8 |
| Chat | 52 | 0 | 0 | 0 | 0 | 52 |
| Contracts | 17 | 1 | 0 | 0 | 0 | 18 |
| CRM | 39 | 0 | 4 | 0 | 0 | 43 |
| Dashboards | 28 | 0 | 2 | 0 | 1 | 31 |
| Docs | 134 | 0 | 0 | 0 | 0 | 134 |
| Inbox | 28 | 1 | 5 | 0 | 0 | 34 |
| Other | 55 | 1 | 4 | 0 | 0 | 60 |
| Productivity | 55 | 0 | 4 | 0 | 0 | 59 |
| Reporting | 13 | 1 | 0 | 0 | 0 | 14 |
| Resource Planning | 10 | 0 | 0 | 0 | 0 | 10 |
| Settings | 41 | 0 | 10 | 0 | 0 | 51 |
| Tasks | 78 | 0 | 0 | 0 | 0 | 78 |
| **Total** | 611 | 4 | 31 | 0 | 1 | 647 |

## Unstable (1)

### TC-103-10 Cross-organization members and entries never appear

- Reason: unstable: fail in run 1, pass in run 2 \| case-drift: Org A and Org B are two throwaway workspaces; 'Sakif' is the owner of the first and also owner of the second (a table write adds the membership, as 1b row 71 does), 'Zed' is a member of the second who logged 5 x 8h = 40h this week. The browser keeps the first workspace after sign-in, so the test selects the wanted workspace and reloads. 'No orgId param accepted' is checked by sending ?orgId=<Org B> to the API.
- Evidence: none


## Failures (4)

### TC-75-02 Reject with a note via Enter key; requester receives the note

- Reason: observed: Error: expect(locator).toBeEnabled() failed Locator: getByRole('button', { name: 'Resubmit week' }) Expected: enabled Received: disabled Timeout: 5000ms Call log: - Expect "toBeEnabled" getByRole('button', { name: 'Resubmit week' }) with timeout 5000ms - waiting for getByRole('button', { name: 'Res… \| case-drift: a throwaway workspace: owner 'Sajol' (approver) and member 'Rafi' who submits the current week (the /timesheets page shows the current week, so W is this week). POST /notifications/:id/decide answers 201 where the case says 200. Escape is exercised first on the same card.
- Evidence: test-results/artifacts/2b-row-75-TC-75-02-Reject--39001-requester-receives-the-note-desktop/trace.zip

### TC-122-06 Engagement events are isolated per organisation

- Reason: An Org A admin asking GET /portal/engagement/<Org B project> gets 200 with an empty list, where the case expects 404. ProjectAccessService.canSeeProject (access/project-access.service.ts:42-44) answers true for any admin before it looks at the project, so assertProject never checks that the project belongs to the organisation; the list is empty only because PortalService.engagement filters by organizationId. No Org B event leaks. \| observed: Test timeout of 30000ms exceeded. \| case-drift: 'Org A admin / Org B project' → two throwaway workspaces, each with an admin and a Riverside the client opened; 'Query portal_events' is read through GET /portal/engagement of each organisation (event ids are disjoint, and each list holds exactly its own organisation's events). Both organisations' events exist, so an absent foreign row means something.
- Evidence: test-results/artifacts/2c-row-122-TC-122-06-Engag-1b2ee-e-isolated-per-organisation-desktop/trace.zip

### TC-158-11 Deadline expiry on open and on sign

- Reason: observed: Test timeout of 30000ms exceeded. \| case-drift: 'validUntil = yesterday (set via PATCH before send or DB)' is set through the API on create, which accepts a past date, so neither the server clock nor the database is touched. The case's second message variant ('The signing deadline has passed…' while the status is still sent) is probed with a second contract nobody opened (T13). 'Back to draft' is clicked because the case names it ('resets expiredAt'). The control for 'sign UI hidden' is the same page of a contract that has not expired.
- Evidence: test-results/artifacts/2c-row-158-TC-158-11-Deadline-expiry-on-open-and-on-sign-desktop/trace.zip

### TC-161-03 Expenses net of refunds, personal and rejected excluded; margin

- Reason: The pending (unapproved) 45 Travel expense is counted: Expenses 295.00, Net 705.00, Margin 70.5%, categories Software 250.00 (84.75%) and Travel 45.00 (15.25%), expenseCount 3 instead of 2. ReportsService.pnl() only excludes personal and rejected rows. The case itself notes this and says to log it. Personal (80), rejected (120) and the refund (-50) behave as specified. \| observed: Error: API expenses expect(received).toBe(expected) // Object.is equality Expected: 250 Received: 295 \| case-drift: a throwaway workspace: owner 'Sakif' enters the approved rows (an admin's expense is approved on entry); the pending 45 Travel and the rejected 120 are entered by member 'Rafi' (members' expenses wait for approval), the 120 is then rejected by the owner. Income 1,000 on cash basis (one invoice paid in September). Money prints with the symbol.
- Evidence: test-results/artifacts/4a-row-161-TC-161-03-Expen-c0827-nd-rejected-excluded-margin-desktop/trace.zip

