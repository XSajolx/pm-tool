# P0 acceptance results

647 cases: 590 pass, 26 fail, 31 blocked, 0 not_run

Evidence paths are relative to apps/e2e and point at gitignored local artifacts (test-results/), which are not committed. Host timezone (read when this summary was generated): Asia/Dhaka (UTC+06:00).

## By phase

| Phase | pass | fail | blocked | not_run | total |
|---|---|---|---|---|---|
| 1a | 68 | 2 | 2 | 0 | 72 |
| 1b | 114 | 6 | 2 | 0 | 122 |
| 1c | 63 | 1 | 0 | 0 | 64 |
| 2a | 68 | 2 | 0 | 0 | 70 |
| 2b | 64 | 4 | 4 | 0 | 72 |
| 2c | 80 | 6 | 5 | 0 | 91 |
| 3a | 34 | 1 | 4 | 0 | 39 |
| 4a | 40 | 1 | 2 | 0 | 43 |
| 5a | 59 | 3 | 12 | 0 | 74 |
| **Total** | 590 | 26 | 31 | 0 | 647 |

## By module

| Module | pass | fail | blocked | not_run | total |
|---|---|---|---|---|---|
| Auth & Roles | 52 | 1 | 2 | 0 | 55 |
| Automations | 7 | 1 | 0 | 0 | 8 |
| Chat | 49 | 3 | 0 | 0 | 52 |
| Contracts | 18 | 0 | 0 | 0 | 18 |
| CRM | 33 | 6 | 4 | 0 | 43 |
| Dashboards | 29 | 0 | 2 | 0 | 31 |
| Docs | 131 | 3 | 0 | 0 | 134 |
| Inbox | 28 | 1 | 5 | 0 | 34 |
| Other | 50 | 6 | 4 | 0 | 60 |
| Productivity | 53 | 2 | 4 | 0 | 59 |
| Reporting | 13 | 1 | 0 | 0 | 14 |
| Resource Planning | 10 | 0 | 0 | 0 | 10 |
| Settings | 40 | 1 | 10 | 0 | 51 |
| Tasks | 77 | 1 | 0 | 0 | 78 |
| **Total** | 590 | 26 | 31 | 0 | 647 |

## Failures (26)

### TC-27-05 Calendar reschedule and unschedule by drag

- Reason: observed: Error: expect(locator).toBeVisible() failed Locator: getByRole('button').filter({ hasText: 'PM-143 dated sq4xxq2w' }).first().getByText('—', { exact: true }).first() Expected: visible Received: hidden Timeout: 5000ms Call log: - Expect "toBeVisible" getByRole('button').filter({ hasText: 'PM-143 dat… \| case-drift: The case names 2026-09-22 / 25 Sep / 23 Sep. The calendar opens on the browser's current month, so the same flow runs on days 16, 20 and 18 of the run's own month. The grid is a fixed 42 cells from the Monday on/before the 1st, so next-month days 1-14 and previous-month days 25-31 repeat in the edge cells; days 15-24 appear in exactly one cell in every month. Expected bodies have the same shape (<YYYY-MM>-20T00:00:00.000Z, <YYYY-MM>-18T00:00:00.000Z, null).
- Evidence: test-results/artifacts/1b-row-27-TC-27-05-Calenda-6e174-dule-and-unschedule-by-drag-desktop/trace.zip

### TC-4-12 Pasted HTML is sanitised to the editor schema

- Reason: The pasted <img src=x onerror=...> is not dropped: it becomes an imageBlock node (src "x", resolved to /docs/x) because the doc schema accepts images (ImageBlock parses img tags). onerror/onmouseover/javascript: are all gone and nothing executes, but the case expects only "x" and the anchor text to survive \| observed: Error: expect(locator).toHaveCount(expected) failed Locator: locator('script, [onmouseover], [onerror]') Expected: 0 Received: 3 Timeout: 5000ms Call log: - Expect "toHaveCount" locator('script, [onmouseover], [onerror]') with timeout 5000ms - waiting for locator('script, [onmouseover], [onerror]')…
- Evidence: test-results/artifacts/1c-row-4-TC-4-12-Pasted-HT-ef0f7-itised-to-the-editor-schema-desktop/trace.zip

### TC-64-01 Selection becomes a task linked back to the doc

- Reason: Clicking "✓ Task" in the selection toolbar crashes the page: the app's error boundary shows "Something went wrong!" with "Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node." (three page errors), and the quick-add dialog never appears. Reproduced with a triple click, with the keyboard selection and with a mouse drag, so it is not specific to how the text was selected. Responsible: apps/web/src/components/doc/DocEditor.tsx (the QuickAdd rendered as a sibling of the BubbleMenu at about line 313: onMakeTask sets taskFrom, the selection then changes and the BubbleMenu's tippy element is detached while React inserts the dialog). Nothing after step 2 of the case can be reached through the UI. \| observed: Error: expect(received).toMatchObject(expected) - Expected - 1 + Received + 1 Object { "listId": "682a9b86-f167-441e-8393-069d43f7c7da", - "title": "Send revised SOW to Dotbox by Friday", + "title": "Send revised SOW to Dotbox by", } \| case-drift: a throwaway workspace with an admin renamed Sajol stands in for the baseline (the project, its list and tasks are written): project 'Riverside' with its first list renamed 'Backlog' (SQL, arrangement only), and the starter kit's own 'Kickoff notes' doc given the selected sentence. This stack never assigns a task reference, so 'Attached to' shows '✓ <title>' with no 'RIV-nn' prefix (same drift as TC-14-01)
- Evidence: test-results/artifacts/2a-row-64-TC-64-01-Selecti-f03da-task-linked-back-to-the-doc-desktop/trace.zip

### TC-68-10 Kit cannot be applied to another organisation's project

- Reason: POST /doc-templates/apply/<Org B project> as an Org A admin answers 201 and inserts the kit's four documents with organization_id = Org A and project_id = the Org B project (a cross-tenant write; Org B's own list does not show them because it is filtered by organisation). Same defect as TC-20-08. Responsible: apps/api/src/modules/documents/doc-templates.service.ts applyKit() (never checks that projectId belongs to orgId) and doc-templates.controller.ts apply() (role check only). \| observed: Error: Org B's own kit docs are there expect(received).toHaveLength(expected) Expected length: 4 Received length: 5 Received array: [{"organization_id": "ab343a15-b8a9-427e-80de-53556352db50", "title": "B-only"}, {"organization_id": "ab343a15-b8a9-427e-80de-53556352db50", "title": "Kickoff notes"},…
- Evidence: test-results/artifacts/2a-row-68-TC-68-10-Kit-can-7bd38-ther-organisation-s-project-desktop/trace.zip

### TC-49-01 Basic text search across my channels with highlight

- Reason: step 1: Ctrl/Cmd+K on the chat page opens the chat Search panel but the focus ends up in the app-wide search palette (GlobalSearch.tsx also listens for Ctrl/Cmd+K on window and autofocuses its own input), not in the chat panel's input. The chat panel's input is not focused, so typing goes to the global palette. ChatPage.tsx:56-62 vs components/GlobalSearch.tsx:16/:66. \| observed: Error: focus is in the chat panel's input expect(locator).toBeFocused() failed Locator: getByPlaceholder(/^Search messages…/) Expected: focused Received: inactive Timeout: 5000ms Call log: - focus is in the chat panel's input getByPlaceholder(/^Search messages…/) with timeout 5000ms - waiting for g… \| case-drift: the phrase is 'login bug <uid>' (a unique suffix keeps the result set deterministic in the shared Org A) and the channels are fresh `design-<uid>`, `general-<uid>`, `finance-<uid>`; Rafi is the baseline Rafi, the posts are Sajol's. 'Search' is typed into the panel as 'login bug <uid>', so the highlighted phrase is the whole query.
- Evidence: test-results/artifacts/2b-row-49-TC-49-01-Basic-t-2d8e5--my-channels-with-highlight-desktop/trace.zip

### TC-50-03 Toggle the feed off and on

- Reason: observed: Error: expect(locator).toBeVisible() failed Locator: getByRole('link', { name: 'Sajol completed Second task' }) Expected: visible Timeout: 5000ms Error: element(s) not found Call log: - Expect "toBeVisible" getByRole('link', { name: 'Sajol completed Second task' }) with timeout 5000ms - waiting for… \| case-drift: a throwaway workspace (owner 'Sajol', member 'Rafi' on project 'Riverside'); the PATCH answers {channelId, activityFeed} (the case's {activityFeed:false} plus the channel id). The tasks are completed by Sajol through PATCH /tasks/:id.
- Evidence: test-results/artifacts/2b-row-50-TC-50-03-Toggle-the-feed-off-and-on-desktop/trace.zip

### TC-50-08 Chat failure never blocks the action

- Reason: observed: Error: expect(received).toEqual(expected) // deep equality - Expected - 1 + Received + 1 Array [ - "completed Fix footer", + "completed PM-2 Fix footer", ] \| case-drift: the failure is induced on a throwaway project's channel by a DB trigger that rejects inserts into `messages` for that one channel id (arrangement; dropped afterwards). The case's other suggestion, revoking INSERT for the DB role, would break every parallel test, and deleting the channel row only reaches the silent `no channel` return (see the T13 note).
- Evidence: test-results/artifacts/2b-row-50-TC-50-08-Chat-failure-never-blocks-the-action-desktop/trace.zip

### TC-52-02 Only one primary contact per company (server demotes the previous one)

- Reason: Opened from the company page, 'Edit contact' does not know the contact's company: the Company select shows 'No company' and the 'Primary contact for this company' checkbox is not rendered (it only shows when a company is selected), so Ms. Lee cannot be made primary from the UI as step 2 says. CompanyPage passes the raw company.contacts row (companyId only) to ContactDialog, which reads contact.company?.id. Saving that dialog would also send companyId: null. \| observed: Error: the Primary checkbox is offered for a contact that belongs to Dotbox expect(locator).toBeVisible() failed Locator: locator('form').filter({ has: getByRole('heading', { name: 'Edit contact' }) }).getByLabel('Primary contact for this company') Expected: visible Timeout: 5000ms Error: element(s… \| case-drift: company 'Dotbox' → 'Dotbox <uid>'. Because the checkbox is missing (finding), the server rule itself is exercised with PATCH /crm/contacts/<lee> {isPrimary: true} (a T13 probe, not the case's UI step) and the Contacts tab and the API are then read as the case says in steps 3 and 4.
- Evidence: test-results/artifacts/2c-row-52-TC-52-02-Only-on-45c6a-r-demotes-the-previous-one--desktop/trace.zip

### TC-52-06 RBAC: only owner/admin can remove a contact

- Reason: The Remove confirmation, opened from the company page, reads "Remove undefined? They will disappear from lists but stay on past records." instead of "Remove Mr. Kim? …": CompanyPage hands ContactDialog the raw company.contacts row, which has no fullName (only the /crm/contacts list shapes one). The DELETE itself answers 200 {archived: true} and the contact leaves the list. \| observed: Error: expect(received).toBe(expected) // Object.is equality Expected: "Remove Mr. Kim? They will disappear from lists but stay on past records." Received: "Remove undefined? They will disappear from lists but stay on past records." \| case-drift: company 'Dotbox' → 'Dotbox <uid>'.
- Evidence: test-results/artifacts/2c-row-52-TC-52-06-RBAC-on-7f3d3--admin-can-remove-a-contact-desktop/trace.zip

### TC-53-03 Drag a card to another stage updates stage, probability and activity

- Reason: The move is not optimistic: while PATCH /crm/deals/<id>/move is held, the card stays in Lead and only jumps to Negotiation once the server has answered and the board is refetched. DealsPage.onDragEnd writes the optimistic board with qc.setQueryData(["deal-board"], ...) but the board query is keyed ["deal-board", staleDays], so the write lands on a cache entry nothing renders. \| observed: Error: optimistic: the card is in Negotiation before the server has answered expect(locator).toBeVisible() failed Locator: getByText('Negotiation', { exact: true }).first().locator('../../..').getByText('Dotbox website bkwpsbf5', { exact: true }) Expected: visible Timeout: 5000ms Error: element(s) … \| case-drift: a deal already in Negotiation (value 1,000) is added so 'max+1' and the column totals mean something: the dragged deal's position is 2, Negotiation shows count 2, $6,000.00 and $4,500.00 weighted. The move response is held by a route until the card is seen in Negotiation, which is what proves the move is optimistic. Activity 'stage_changed' is read from the audit log (GET /audit?entityType=deal).
- Evidence: test-results/artifacts/2c-row-53-TC-53-03-Drag-a--8686c-ge-probability-and-activity-desktop/trace.zip

### TC-54-01 Log a call on a deal and clear its stale flag

- Reason: After 'Log call' the board card keeps its 💤 20d idle flag: the stale flag only goes away on a reload. NotesPanel refreshes only the ["crm-notes"] queries, so the deal board (["deal-board", staleDays]) and the open drawer (["deal", id], the 'Last touched' row) are not refetched, although the server did set lastActivityAt to now (a reload and GET /crm/deals/<id> show it). \| observed: Error: expect(locator).toContainText(expected) failed Locator: locator('aside').filter({ has: getByRole('heading', { name: 'Dotbox website 67b5jphd', exact: true }) }).getByText('Last touched') Expected substring: "Last touched Dec 20" Received string: "Last touched Nov 30" Timeout: 5000ms Call log… \| case-drift: 'lastActivityAt 20 days ago' is set with a DB write (arrangement: the product only ever sets it to now); 'Dotbox website' → 'Dotbox website <uid>'. 'today' is the run's own date on both sides (no clock pin needed: the page and the assertions use the same real date).
- Evidence: test-results/artifacts/2c-row-54-TC-54-01-Log-a-c-2269e-al-and-clear-its-stale-flag-desktop/trace.zip

### TC-56-03 Edit sections: add, reorder, remove, save, preview

- Reason: After a successful PATCH (200) the "Save sections" button does not disappear when a section was added in the session: it stays until a reload, although the save persisted. ProposalPage derives `dirty` from JSON.stringify(sections) !== JSON.stringify(p.sections); the added section is {key, title, body} locally but comes back from the jsonb column as {key, body, title} (jsonb orders keys by length), so the strings never match again. Reload shows no button. \| observed: Error: the Save sections button disappears once saved expect(locator).toHaveCount(expected) failed Locator: getByRole('button', { name: 'Save sections' }) Expected: 0 Received: 1 Timeout: 5000ms Call log: - the Save sections button disappears once saved getByRole('button', { name: 'Save sections' }… \| case-drift: the draft PRO-0001 is made through the API in a throwaway workspace; 'Support' is added at the end, so moving it up twice puts it fifth, above Assumptions' former place, and removing Assumptions leaves Scope, Milestones, Timeline, Exclusions, Support, Terms.
- Evidence: test-results/artifacts/2c-row-56-TC-56-03-Edit-se-45f3d-reorder-remove-save-preview-desktop/trace.zip

### TC-59-15 Mobile: signing on a phone

- Reason: The agreement checkbox and its label are smaller than the 44 px tap target the case asks to flag: the label row is 40 px high and the checkbox itself is the browser-default ~13 px square (PublicProposalPage.tsx: <label className="mt-3 flex items-start gap-2 text-sm"> around a mt-0.5 default input). Everything else on the phone (stacked fields, preview, banner, decline row) fits the 375 px width. \| observed: Error: label tap target >= 44 px high expect(received).toBeGreaterThanOrEqual(expected) Expected: >= 44 Received: 40 \| case-drift: 'iPhone SE emulation (375 × 667)' → the mobile project's Pixel 7 context (touch, mobile) resized to 375 × 667 with setViewportSize. 'Button not obscured by the keyboard after blur' cannot show a real on-screen keyboard in emulation: it is checked as 'after blur the button is inside the viewport and is the element at its own centre point'. 'Tap Decline flow on another token' uses a second proposal's token (the first proposal is accepted by step 4, which closes the decline option for every recipient of it). POST accept answers 201 (NestJS default).
- Evidence: test-results/artifacts/2c-row-59-TC-59-15-Mobile-signing-on-a-phone-mobile/trace.zip

### TC-78-02 Subject reference [PM-142] files the mail as a comment on that task

- Reason: observed: Error: Rafi follows: HTTP 404 {"message":"Task not found","error":"Not Found","statusCode":404} expect(received).toBe(expected) // Object.is equality Expected: true Received: false \| case-drift: The webhook (a POST) answers 201 where the case says 200 (NestJS default, no @HttpCode); asserted as 200 or 201, every other clause as written. A throwaway workspace: owner 'Sajol' (project lead), admin 'Mina' (the member who sends the mail), member 'Rafi' (follows the task). The task's reference 'PM-142' is a DB write (the product never assigns references; precondition arrangement). A second mail from an unknown sender shows the author falling back to the lead.
- Evidence: test-results/artifacts/2b-row-78-TC-78-02-Subject-5959a-l-as-a-comment-on-that-task-desktop/trace.zip

### TC-82-05 Guest is blocked from finance, rates, reports and settings writes

- Reason: GET /api/finance/invoices (the invoice list) answers 200 to a guest instead of 403 'Requires role: owner or admin': InvoicesController.list/summary/settings/:id carry no @Roles decorator (the rates, reports and SSO routes are guarded and do answer 403). Baseline has no invoices, so the guest saw an empty list; with invoices present the same route would return them. \| observed: Error: http://localhost:3334/api/finance/invoices expect(received).toBe(expected) // Object.is equality Expected: 403 Received: 200 \| case-drift: Paths differ from the case: GET /api/invoices is GET /api/finance/invoices, GET /api/rates is GET /api/finance/rates, GET /api/reports/utilisation is GET /api/finance/reports/utilization (US spelling). The first would 404 before any guard; I used the real routes. Expectation unchanged.
- Evidence: test-results/artifacts/1a-row-82-TC-82-05-Guest-i-83fc2-reports-and-settings-writes-desktop/trace.zip

### TC-88-08 Cross-org project cannot be written into a grid cell

- Reason: observed: Error: log time: HTTP 404 {"message":"Project not found","error":"Not Found","statusCode":404} expect(received).toBe(expected) // Object.is equality Expected: true Received: false \| case-drift: the case fixes the date 2026-09-22; the run date's own Tuesday is used.
- Evidence: test-results/artifacts/1b-row-88-TC-88-08-Cross-o-90b7a-be-written-into-a-grid-cell-desktop/trace.zip

### TC-97-01 Board shows derived statuses, counts and sorting

- Reason: observed: Error: set cell 2026-09-21 8h: HTTP 404 {"message":"Project not found","error":"Not Found","statusCode":404} expect(received).toBe(expected) // Object.is equality Expected: true Received: false \| case-drift: the board lists every active non-guest member, including the manager who opens it, which the case's '5 people' omits; so the manager is the case's 'Sakif' row (40h, approved) and opens the board himself ('Sajol' -> that same person), which keeps the case's five people, counts and order literally. Zed is sent back after submitting 8h; Ann has 8h and is then deactivated; Nadia is a guest.
- Evidence: test-results/artifacts/3a-row-97-TC-97-01-Board-s-dfaba-statuses-counts-and-sorting-desktop/trace.zip

### TC-110-02 Add a public holiday and a company closure

- Reason: observed: Error: expect(locator).toContainText(expected) failed Locator: locator('li').filter({ hasText: 'Victory Day' }) Expected substring: "Wed, Dec 16" Timeout: 5000ms Error: element(s) not found Call log: - Expect "toContainText" locator('li').filter({ hasText: 'Victory Day' }) with timeout 5000ms - wai… \| case-drift: case says 200; POST answers 201 (NestJS default, no @HttpCode). Asserted as 2xx.
- Evidence: test-results/artifacts/1a-row-110-TC-110-02-Add-a-cfcf5-liday-and-a-company-closure-desktop/trace.zip

### TC-123-04 Member sees no tasks, comments or projects from projects they are not on

- Reason: observed: Error: expect(received).toContain(expected) // indexOf Expected value: "Harbour pier" Received array: ["PM-2 Harbour pier", "PM-1 Riverside pier plan"]
- Evidence: test-results/artifacts/1b-row-123-TC-123-04-Membe-8f3aa-om-projects-they-are-not-on-desktop/trace.zip

### TC-123-09 Wildcard and injection characters are treated literally

- Reason: The Docs group treats % and _ as wildcards: searching "0%" returns a document without a literal "0%" and "a_b" returns the document "aXb notes" (SearchService.searchDocs -> DocumentsService.list builds `%${q}%` from the raw query without escaping % and _). Tasks, Contacts, Companies, Chat and Comments escape correctly; no 500s, tables intact. \| observed: Error: expect(received).toEqual(expected) // deep equality - Expected - 1 + Received + 1 Array [ - "100% done", + "PM-13 100% done", ] \| case-drift: search needs at least 2 characters (GlobalSearch UI and SearchService both return nothing for 1), so the single-character queries of the case are adapted keeping the intent: "%" -> "0%" (must match only the literal "100% done") and "\" -> "0\" (a backslash after a character); the lone "%" and "\" are asserted to answer 200 with no groups.
- Evidence: test-results/artifacts/1b-row-123-TC-123-09-Wildc-b2cdc-cters-are-treated-literally-desktop/trace.zip

### TC-124-08 Guest role cannot add, refresh or unlink

- Reason: The API refuses the guest (403 on add, refresh and unlink) and allows the read, but the task panel shows the guest '+ Link a file', ↻ and ×: no caller passes canEdit to <LinkedFiles> (TaskDetail.tsx:200 and the project, company, contact and doc pages), so it is always true. The case expects them hidden when the viewer cannot edit. \| observed: Error: expect(locator).toHaveCount(expected) failed Locator: getByTestId('linked-files-task').getByRole('button', { name: '+ Link a file' }) Expected: 0 Received: 1 Timeout: 5000ms Call log: - Expect "soft toHaveCount" getByTestId('linked-files-task').getByRole('button', { name: '+ Link a file' }) … \| case-drift: a throwaway workspace: guest 'Nadia' is a viewer on 'Riverside'; the task stands in for T-42, and the linked file is a Drive link added by the owner. Refresh is probed with a Drive link: a member's refresh answers 400 'Connect the provider…' (Drive is not connected), which proves the role gate passes, while the guest gets 403 first.
- Evidence: test-results/artifacts/5a-row-124-TC-124-08-Guest-role-cannot-add-refresh-or-unlink-desktop/trace.zip

### TC-125-06 Guest and client roles cannot use the Trash

- Reason: The sidebar shows the Trash item to guests: Sidebar.tsx renders <NavLink to="/trash"> unconditionally (only the Settings section is role-gated), while the case expects it hidden for guest/client roles. The API itself is correct (403). \| observed: Error: sidebar Trash item hidden for guests expect(locator).toHaveCount(expected) failed Locator: locator('aside').getByRole('link', { name: 'Trash', exact: true }) Expected: 0 Received: 1 Timeout: 3000ms Call log: - sidebar Trash item hidden for guests locator('aside').getByRole('link', { name: 'T… \| case-drift: Orbit has no 'client' membership role (clients use token portal links); the client-role member of the case is a second guest (Kim).
- Evidence: test-results/artifacts/1b-row-125-TC-125-06-Guest-1a748--roles-cannot-use-the-Trash-desktop/trace.zip

### TC-127-01 Export reflects the filtered, searched and sorted set

- Reason: The exported file is NOT in the on-screen order: ExportCsvButton is fed `filtered` (the filter result in the list's own position order) and the Sort control is applied later, inside ListView/TableView, so with Sort = Due date the page shows the tasks sorted while the CSV keeps creation order. The case expects 'exactly N rows in the on-screen order'. Separately, the list page has no search box and no status filter, which the case's preconditions assume. \| observed: Error: file order equals the on-screen order expect(received).toEqual(expected) // deep equality - Expected - 2 + Received + 2 Array [ - "Home footer osxftvla", - "Home banner osxftvla", "Home hero osxftvla", + "Home footer osxftvla", "Contact form osxftvla", + "Home banner osxftvla", "About osxftv… \| case-drift: a throwaway workspace; 'Sajol' is the owner 'Sajol'. The task list page of this build has Priority, Assignee and Tag filters and a Sort control, but NO status filter and NO search box, so the case's 'status In progress + search home' cannot be set. The test uses the Priority filter (High) for the filter, and the Sort control (Due date) for the sort; seven tasks, so the filter changes the count (7 → 5) and the sort changes the order. The exported rows are compared with what the page shows.
- Evidence: test-results/artifacts/5a-row-127-TC-127-01-Expor-fcb8b-red-searched-and-sorted-set-desktop/trace.zip

### TC-128-04 Task panel fits the screen and all fields are reachable

- Reason: observed: Test timeout of 90000ms exceeded. \| case-drift: 'with the keyboard open' is emulated by shrinking the viewport height to 330 px (what an on-screen keyboard leaves); no real soft keyboard exists in the harness.
- Evidence: test-results/artifacts/1b-row-128-TC-128-04-Task--0e4db-nd-all-fields-are-reachable-mobile/trace.zip

### TC-153-03 No rule chains: automated changes never fire other rules

- Reason: A manual move into a done-category status does not fire a 'A task moves to a status' rule: ActivityService/TasksService record that change as action 'completed' (tasks.service.ts verb), and AutomationsService.triggerOf maps 'completed' only to task_completed, so rule B (task_status_changed 'Done') never runs for a person's move to Done. The case expects 'a manual move to Done by a person still fires B'. The status trigger itself works (rule A fires on a manual move to In Review). \| observed: Error: expect(received).toEqual(expected) // deep equality - Expected - 1 + Received + 1 Array [ 1, - 0, + 1, 0, 1, ] \| case-drift: a throwaway workspace: owner 'Sakif' is the project lead, admin 'Sajol' builds the rule, member 'Rafi' acts on the task, guest 'Nadia' is the person assigned. Rules are created AFTER the two tasks so that task creation does not fire rule C. 'B never runs' cannot be told apart from 'B never fires at all' in this build (see the finding), so the non-vacuous chain check is rule D: A's move to Done writes a 'completed' row that D (task completed) WOULD match if chains were allowed. The case's 'activity_log.rule_id' is read as the rule shown on the task's activity rows.
- Evidence: test-results/artifacts/5a-row-153-TC-153-03-No-ru-659e8-nges-never-fire-other-rules-desktop/trace.zip

### TC-161-03 Expenses net of refunds, personal and rejected excluded; margin

- Reason: The pending (unapproved) 45 Travel expense is counted: Expenses 295.00, Net 705.00, Margin 70.5%, categories Software 250.00 (84.75%) and Travel 45.00 (15.25%), expenseCount 3 instead of 2. ReportsService.pnl() only excludes personal and rejected rows. The case itself notes this and says to log it. Personal (80), rejected (120) and the refund (-50) behave as specified. \| observed: Error: API expenses expect(received).toBe(expected) // Object.is equality Expected: 250 Received: 295 \| case-drift: a throwaway workspace: owner 'Sakif' enters the approved rows (an admin's expense is approved on entry); the pending 45 Travel and the rejected 120 are entered by member 'Rafi' (members' expenses wait for approval), the 120 is then rejected by the owner. Income 1,000 on cash basis (one invoice paid in September). Money prints with the symbol.
- Evidence: test-results/artifacts/4a-row-161-TC-161-03-Expen-c0827-nd-rejected-excluded-margin-desktop/trace.zip

