# P0 acceptance results

647 cases: 63 pass, 7 fail, 2 blocked, 575 not_run

## By phase

| Phase | pass | fail | blocked | not_run | total |
|---|---|---|---|---|---|
| 1a | 63 | 7 | 2 | 0 | 72 |
| 1b | 0 | 0 | 0 | 122 | 122 |
| 1c | 0 | 0 | 0 | 64 | 64 |
| 2a | 0 | 0 | 0 | 70 | 70 |
| 2b | 0 | 0 | 0 | 72 | 72 |
| 2c | 0 | 0 | 0 | 91 | 91 |
| 3a | 0 | 0 | 0 | 39 | 39 |
| 4a | 0 | 0 | 0 | 43 | 43 |
| 5a | 0 | 0 | 0 | 74 | 74 |
| **Total** | 63 | 7 | 2 | 575 | 647 |

## By module

| Module | pass | fail | blocked | not_run | total |
|---|---|---|---|---|---|
| Auth & Roles | 46 | 7 | 2 | 0 | 55 |
| Automations | 0 | 0 | 0 | 8 | 8 |
| Chat | 0 | 0 | 0 | 52 | 52 |
| Contracts | 0 | 0 | 0 | 18 | 18 |
| CRM | 0 | 0 | 0 | 43 | 43 |
| Dashboards | 0 | 0 | 0 | 31 | 31 |
| Docs | 0 | 0 | 0 | 134 | 134 |
| Inbox | 0 | 0 | 0 | 34 | 34 |
| Other | 0 | 0 | 0 | 60 | 60 |
| Productivity | 0 | 0 | 0 | 59 | 59 |
| Reporting | 0 | 0 | 0 | 14 | 14 |
| Resource Planning | 0 | 0 | 0 | 10 | 10 |
| Settings | 17 | 0 | 0 | 34 | 51 |
| Tasks | 0 | 0 | 0 | 78 | 78 |
| **Total** | 63 | 7 | 2 | 575 | 647 |

## Failures (7)

### TC-82-05 Guest is blocked from finance, rates, reports and settings writes

- Reason: GET /api/finance/invoices (the invoice list) answers 200 to a guest instead of 403 'Requires role: owner or admin': InvoicesController.list/summary/settings/:id carry no @Roles decorator (the rates, reports and SSO routes are guarded and do answer 403). Baseline has no invoices, so the guest saw an empty list; with invoices present the same route would return them. \| case-drift: Paths differ from the case: GET /api/invoices is GET /api/finance/invoices, GET /api/rates is GET /api/finance/rates, GET /api/reports/utilisation is GET /api/finance/reports/utilization (US spelling). The first would 404 before any guard; I used the real routes. Expectation unchanged.
- Evidence: test-results/artifacts/1a-row-82-TC-82-05-Guest-i-83fc2-reports-and-settings-writes-desktop/trace.zip

### TC-84-03 Direct URL to a hidden project shows not-found

- Reason: Opening a hidden project's URL makes the page call sub-resources that SUCCEED for a member who is not on the project: /api/time/summary/1b60afb5-382f-4ddc-8c94-368d5ce3ebf0 -> 200, /api/time/entries -> 200. The case expects 404 for the project and no successful sub-resource call, and no budget in any response. GET /api/time/summary/:projectId has no ProjectAccessService check and returns the hidden project's budgetAmount (98765 in this test) to the non-member; GET /api/time/entries?projectId=<id> also answers 200.
- Evidence: test-results/artifacts/1a-row-84-TC-84-03-Direct--97721-den-project-shows-not-found-desktop/trace.zip

### TC-84-04 Lists and tasks inside a hidden project are 404

- Reason: POST /api/time/entries with a hidden project's projectId + taskId answers 2xx and records the time for a member who is not on that project (TimeController.createManual / TimeService.assertProjectAndTask check org membership of the project only, never ProjectAccessService). The case expects 404 and no time entry. Reads, task PATCH and comments are correctly 404. \| case-drift: case calls GET /api/lists/<L1>/tasks; the route is GET /api/tasks?listId=<L1> (no /lists/:id/tasks route exists). Same behaviour, so I used the real route.
- Evidence: test-results/artifacts/1a-row-84-TC-84-04-Lists-a-7f979-de-a-hidden-project-are-404-desktop/trace.zip

### TC-85-02 Viewer cannot write tasks, comments or time

- Reason: A team member who is a project VIEWER can still write: POST time entry -> 201. TimeController.createManual/start only check the workspace role (WRITERS) and that the project is in the org, never ProjectAccessService.assertCanContributeList/Task, so the viewer's time entry is recorded (and for a hidden project too). The task POST/PATCH and comment routes do answer 403 "You're a viewer on this project - read-only". \| case-drift: Nadia is a workspace guest in the seed, and a guest is stopped by the role guard ('Requires role: owner or admin or member') before the project-viewer check can run, so the case's message "You're a viewer on this project - read-only" is only reachable by a team member who is a viewer on the project. I test both: Nadia (guest + viewer) must get 403 on all four writes, and a member who is a project viewer must get 403 with the case's exact message.
- Evidence: test-results/artifacts/1a-row-85-TC-85-02-Viewer--52bbd-rite-tasks-comments-or-time-desktop/trace.zip

### TC-85-03 Contributor can work but not manage

- Reason: A project CONTRIBUTOR (workspace member, not lead) is not stopped from managing: PATCH stage -> 200, POST stage -> 201, PATCH milestone -> 200. Members/roles/project-details answer 403 "Only the project lead can do that", but stage and milestone routes (PATCH /api/stages/:id, POST /api/projects/:id/stages, PATCH /api/milestones/:id) only check the workspace role, not ProjectAccessService.assertCanManage (only POST milestones has it). The case expects every one of them to be 403. \| case-drift: case says the working calls answer 200; POST answers 201 (NestJS default, no @HttpCode). Asserted as 2xx. Mina is a workspace member here (the seed's Mina is an admin), so a fresh member plays her.
- Evidence: test-results/artifacts/1a-row-85-TC-85-03-Contributor-can-work-but-not-manage-desktop/trace.zip

### TC-86-01 Immediate deactivation blocks every existing session at once

- Reason: With the browser clock pinned at local midday, the Deactivate panel's default 'Last day' is today with the hint 'Access ends right now.', but the web sends endDate = today 23:59:59 (local). WorkspaceService.deactivateMember treats endDate > now as scheduled (deactivated_at stays null, end_date = tonight), so the member keeps full access until midnight: the account is NOT blocked. Enforcement itself works (a deactivation with no endDate blocks at once; asserted as a control). \| case-drift: case says POST /api/members/<rafi>/deactivate answers 200; POST answers 201 (NestJS default, no @HttpCode). Asserted as 2xx.
- Evidence: test-results/artifacts/1a-row-86-TC-86-01-Immedia-dba9c-ry-existing-session-at-once-desktop/trace.zip

### TC-86-03 Default 'today' hint says 'right now' but the API receives end of day

- Reason: With the browser clock pinned at local midday, the Deactivate panel's default 'Last day' is today with the hint 'Access ends right now.', but the web sends endDate = today 23:59:59 (local). WorkspaceService.deactivateMember treats endDate > now as scheduled (deactivated_at stays null, end_date = tonight), so the member keeps full access until midnight: the account is NOT blocked. Enforcement itself works (a deactivation with no endDate blocks at once; asserted as a control). (case TC-86-03 documents exactly this: the UI copy promises immediate access loss.)
- Evidence: test-results/artifacts/1a-row-86-TC-86-03-Default-60fa1-the-API-receives-end-of-day-desktop/trace.zip

