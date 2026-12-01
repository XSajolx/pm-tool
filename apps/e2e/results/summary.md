# P0 acceptance results

647 cases: 517 pass, 99 fail, 31 blocked, 0 not_run

## By phase

| Phase | pass | fail | blocked | not_run | total |
|---|---|---|---|---|---|
| 1a | 63 | 7 | 2 | 0 | 72 |
| 1b | 90 | 30 | 2 | 0 | 122 |
| 1c | 52 | 12 | 0 | 0 | 64 |
| 2a | 58 | 12 | 0 | 0 | 70 |
| 2b | 64 | 4 | 4 | 0 | 72 |
| 2c | 67 | 19 | 5 | 0 | 91 |
| 3a | 33 | 2 | 4 | 0 | 39 |
| 4a | 37 | 4 | 2 | 0 | 43 |
| 5a | 53 | 9 | 12 | 0 | 74 |
| **Total** | 517 | 99 | 31 | 0 | 647 |

## By module

| Module | pass | fail | blocked | not_run | total |
|---|---|---|---|---|---|
| Auth & Roles | 46 | 7 | 2 | 0 | 55 |
| Automations | 7 | 1 | 0 | 0 | 8 |
| Chat | 49 | 3 | 0 | 0 | 52 |
| Contracts | 16 | 2 | 0 | 0 | 18 |
| CRM | 27 | 12 | 4 | 0 | 43 |
| Dashboards | 23 | 6 | 2 | 0 | 31 |
| Docs | 110 | 24 | 0 | 0 | 134 |
| Inbox | 25 | 4 | 5 | 0 | 34 |
| Other | 44 | 12 | 4 | 0 | 60 |
| Productivity | 51 | 4 | 4 | 0 | 59 |
| Reporting | 13 | 1 | 0 | 0 | 14 |
| Resource Planning | 10 | 0 | 0 | 0 | 10 |
| Settings | 40 | 1 | 10 | 0 | 51 |
| Tasks | 56 | 22 | 0 | 0 | 78 |
| **Total** | 517 | 99 | 31 | 0 | 647 |

## Failures (99)

### TC-2-06 Guest cannot upload or delete attachments

- Reason: The guest's Attachments block still renders the 📎 Attach button and a × on each file, and an empty task shows the contributor hint 'Drop files here, paste a screenshot, or attach from your computer.' instead of 'No attachments.'. TaskCollaboration.tsx:223 renders <TaskAttachments taskId={taskId} /> without canEdit, so TaskAttachments.tsx's canEdit defaults to true for every role. The API half holds: guest POST /files and DELETE /files/:id both answer 403.
- Evidence: test-results/artifacts/1b-row-2-TC-2-06-Guest-cannot-upload-or-delete-attachments-desktop/trace.zip

### TC-2-08 Attachment list respects project visibility

- Reason: POST /files with a taskId on a project the member is not on answers 201 and stores the file on that task (GET /files?taskId= does correctly answer 404 'Task not found'). FilesController.upload (files.controller.ts) never calls access.assertTask, and FilesService.upload (files.service.ts:46) only checks that the task is in the caller's organization.
- Evidence: test-results/artifacts/1b-row-2-TC-2-08-Attachment-list-respects-project-visibility-desktop/trace.zip

### TC-2-09 Cross-organization upload and listing is blocked

- Reason: GET /files?taskId=<org A task> answers 404 'Task not found' for a plain member of org B but 200 [] for an org B owner/admin, not the 404 the case expects. FilesController.list calls access.assertTask, whose isAdmin shortcut (project-access.service.ts:69) returns before any task lookup, then FilesService.listForTask just filters by org and returns []. No org A data leaks (POST and DELETE do answer 404 for both roles).
- Evidence: test-results/artifacts/1b-row-2-TC-2-09-Cross-org-d21e2-load-and-listing-is-blocked-desktop/trace.zip

### TC-24-01 Create a task from the list quick input

- Reason: The task created from the quick input carries no PM-nnn reference: tasks.reference stays null for every task created through POST /tasks (TasksService.create, tasks.service.ts:276, never assigns one), so the list row has no reference. Everything else in the case holds (201, row in the 'To Do' group, input clears, 'created this task' activity).
- Evidence: test-results/artifacts/1b-row-24-TC-24-01-Create-a-task-from-the-list-quick-input-desktop/trace.zip

### TC-24-03 Moving to a done status stamps completion and posts to chat

- Reason: (1) The panel's Activity tab does not show the change just made: TaskDetail's save.onSuccess (TaskDetail.tsx, the `save` mutation) invalidates only ["task", id] and ["tasks", listId], never ["activity", id] (TaskCollaboration.tsx), so the open panel keeps showing 'created this task' only until it is closed and reopened (after which 'marked this complete (In Progress → Done)' is there). (2) The channel line reads 'completed <title>' without the PM-nnn reference because POST /tasks never assigns task.reference (see TC-24-01).
- Evidence: test-results/artifacts/1b-row-24-TC-24-03-Moving--75ce0-ompletion-and-posts-to-chat-desktop/trace.zip

### TC-24-08 Viewer role cannot edit; non-member gets 404

- Reason: POST /tasks/:id/assignees accepts a project viewer: TasksController.addAssignee (tasks.controller.ts, the @Post(':id/assignees') handler) has @Roles but never calls access.assertCanContributeTask, unlike PATCH /tasks/:id, so a viewer can assign anyone to a Harbour task (200) while the same viewer's PATCH correctly answers 403 "You're a viewer on this project - read-only". The Delta checks (API 404, page 'That task could not be found.') hold.
- Evidence: test-results/artifacts/1b-row-24-TC-24-08-Viewer--af4c2-ot-edit-non-member-gets-404-desktop/trace.zip

### TC-24-11 Cross-tenant task access is blocked

- Reason: POST /tasks with the listId of another organization's list answers 201 instead of 404 'List not found': TasksController.create calls access.assertCanContributeList, which returns immediately for an admin (project-access.service.ts:76 isAdmin shortcut) without looking the list up, and TasksService.create (tasks.service.ts:276) inserts the row with the caller's organizationId and the foreign listId without validating the list. The planted row is not visible in org A's own list reads (they filter by organization), and the GET/PATCH/assignees/DELETE halves all answer 404 'Task not found' as expected.
- Evidence: test-results/artifacts/1b-row-24-TC-24-11-Cross-tenant-task-access-is-blocked-desktop/trace.zip

### TC-25-01 Create a project with client and lead

- Reason: After Create the dialog closes but the app stays on /projects instead of opening /projects/acccac72-7256-48f9-973f-6a11c780987c: NewProjectDialog's create.onSuccess (ProjectsPage.tsx) only invalidates queries and calls onClose(), it never navigates. Every other clause below was checked from the project page opened by clicking the new card.
- Evidence: test-results/artifacts/1b-row-25-TC-25-01-Create-a-project-with-client-and-lead-desktop/trace.zip

### TC-26-02 Start and complete a stage posts to the channel

- Reason: Completing a stage from 0% leaves progress at 0%, so the green bar is an empty track: the bar element is bg-green-500 (ProjectPage.tsx stage card) but its width is progressPct, and StagesService.update (stages.service.ts, the completed branch) sets completedAt/startedAt only, never progressPct. The case's user-visible clause (Completed with a green bar) is not met.
- Evidence: test-results/artifacts/1b-row-26-TC-26-02-Start-a-6380e--stage-posts-to-the-channel-desktop/trace.zip

### TC-26-06 Contributor and guest cannot manage stages

- Reason: A plain member can manage stages through the API: PATCH /stages/:id {status:'completed'} answers 200 and POST /projects/:id/stages answers 201 for a contributor on the project, where the case expects 403. StagesController.update/create/reorder/applyTemplate (stages.controller.ts) carry only @Roles('owner','admin','member') and never call access.assertCanManage, which ProjectsController uses for project edits. (The UI correctly hides the controls, guest POST answers 403 and member DELETE answers 403 via @Roles('owner','admin').)
- Evidence: test-results/artifacts/1b-row-26-TC-26-06-Contrib-ce606--guest-cannot-manage-stages-desktop/trace.zip

### TC-26-07 Cross-org stage access

- Reason: GET /stages/:id/activity for another organization's stage answers 200 (an empty timeline) instead of 404 'Stage not found': StagesController.activity (stages.controller.ts) calls StagesService.activityFor, which only runs activity.listFor(orgId, 'stage', id) and never loads the stage. No org A rows are returned. PATCH /stages/:id, DELETE /stages/:id and POST /projects/:id/stages do answer 404.
- Evidence: test-results/artifacts/1b-row-26-TC-26-07-Cross-org-stage-access-desktop/trace.zip

### TC-29-03 Complete and reopen a subtask

- Reason: The board card (and the list row) counter does not follow a completed subtask: GET /tasks?listId loads `subtasks: true` (TasksService.listByList, tasks.service.ts:93) without the `status` relation, so the web's `s.status?.category === 'done'` (BoardView.tsx:152, ListView.tsx:103) is never true and the card keeps '☑ 0/1' where the case expects '☑ 1/1'. The panel heading (from GET /tasks/:id, which does load status) does show (1/1). Complete/reopen statuses, strike-through and the absence of a channel line all behave as the case says.
- Evidence: test-results/artifacts/1b-row-29-TC-29-03-Complete-and-reopen-a-subtask-desktop/trace.zip

### TC-29-06 Only admins can delete subtasks

- Reason: An archived (deleted) subtask keeps showing under its parent: DELETE /tasks/:id only sets archivedAt (TasksService.remove, tasks.service.ts:672) and TasksService.findOne (tasks.service.ts:110) loads `subtasks` with no archivedAt filter, so GET /tasks/:parent still lists it. After Sajol clicks the cross, the row stays in the panel and the heading stays 'Subtasks (0/1)' instead of dropping; the activity entry 'archived' is recorded and the DELETE returns 200.
- Evidence: test-results/artifacts/1b-row-29-TC-29-06-Only-admins-can-delete-subtasks-desktop/trace.zip

### TC-30-01 Add an existing tag from the picker

- Reason: The task panel's Activity tab does not show the tag just added: TagsField (TaskExtras.tsx, `add` mutation onSuccess=refresh) invalidates only ['task', id] and ['tasks'], never ['activity', id] (the feed query in TaskCollaboration.tsx, staleTime 5 s), so in the same session (panel open or re-opened) the new 'added the tag design' row is missing until a page reload. The API records it (activity action tagged, to: design) and the pill, list row, board card and picker clauses all pass. Same root cause as the TC-24-03 finding. \| case-drift: case says POST /tasks/:id/tags returns 200; it answers 201 (NestJS default, no @HttpCode). Asserted as 2xx, every other clause kept.
- Evidence: test-results/artifacts/1b-row-30-TC-30-01-Add-an-existing-tag-from-the-picker-desktop/trace.zip

### TC-32-01 Add a milestone with a target date

- Reason: A milestone's target date is shown in the viewer's local zone although it is stored as UTC midnight: ProjectMilestones (ProjectPage.tsx, the 'Target ...' line) formats it with fmtShortDate (lib/format.ts:34, new Date(iso).toLocaleDateString without timeZone: 'UTC'). Entering 2026-10-15 and clicking Add milestone stores 2026-10-15T00:00:00.000Z; a browser west of Greenwich (probed here with America/Los_Angeles) shows 'Target Oct 14' on that row, and the row is flagged 'past target' a day early. In a UTC browser (the main run of this test) every clause of the case holds. (The task panel's milestone picker and the activity feed do format with timeZone: 'UTC'.)
- Evidence: test-results/artifacts/1b-row-32-TC-32-01-Add-a-milestone-with-a-target-date-desktop/trace.zip

### TC-32-05 Contributor cannot add or delete milestones

- Reason: A contributor can edit a milestone through the API: PATCH /milestones/:id answers 200 for a plain contributor (the project page hides every control from him, but the endpoint does not enforce it). MilestonesController.update (milestones.controller.ts, the @Patch('milestones/:id') handler) carries only @Roles('owner','admin','member') and never calls access.assertCanManage / assertProject, unlike create; the same handler lets any member mark a milestone reached (which posts to the project channel), retarget it or make it client-visible, and, by the code, nothing restricts it to milestones of projects the caller is on. The case's own clauses (no add form / Remove / date / Client-visible controls in the UI; POST 403 'Only the project lead can do that'; DELETE 403) all hold - the finding comes from an extra probe on the controls the UI hides.
- Evidence: test-results/artifacts/1b-row-32-TC-32-05-Contrib-9c319-ot-add-or-delete-milestones-desktop/trace.zip

### TC-32-08 Cross-org milestone access

- Reason: GET /milestones/:id/activity for another organization's milestone answers 200 (an empty list) instead of 404 'Milestone not found': MilestonesController.activity -> MilestonesService.activityFor (milestones.service.ts, activityFor) only runs activity.listFor(orgId, 'milestone', id) and never loads the milestone. No org A rows are returned (the query is org-scoped), PATCH and DELETE do answer 404 'Milestone not found', and the task link answers 400 'That milestone belongs to a different project'.
- Evidence: test-results/artifacts/1b-row-32-TC-32-08-Cross-org-milestone-access-desktop/trace.zip

### TC-34-06 Guest reads activity on visible tasks only

- Reason: A guest can read the activity of a task in a project she is not on: GET /tasks/:id/activity answers 200 with the rows for a Harbour task Nadia has no access to (GET /tasks/:id for the same task answers 404). TasksController.activity (tasks.controller.ts, the @Get(':id/activity') handler) passes straight to TasksService.activityFor, which only calls findOne(orgId, id) (tenant check) and never access.assertTask; every sibling read (GET /tasks/:id) does call assertTask. The rows leak actor names and field changes. The Riverside panel renders its rows as expected.
- Evidence: test-results/artifacts/1b-row-34-TC-34-06-Guest-r-c18a8-ivity-on-visible-tasks-only-desktop/trace.zip

### TC-35-10 Guest and viewer are blocked

- Reason: PATCH /tasks/bulk lets a project VIEWER change a task: Rafi (viewer on Harbour) bulk-patched Harbour task H-1 to priority low and results[] marks it ok:true. The bulk handler (TasksController.bulk, tasks.controller.ts, @Patch("bulk")) only has @Roles(owner, admin, member) and passes straight to TasksService.bulkUpdate, which checks the org but never calls ProjectAccessService.assertCanContributeTask (the single-task PATCH :id does, row 85). Guest Nadia is correctly refused with 403.
- Evidence: test-results/artifacts/5a-row-35-TC-35-10-Guest-and-viewer-are-blocked-desktop/trace.zip

### TC-37-02 Date phrase matrix

- Reason: (1) 'day after tomorrow' is read as 'tomorrow': parseQuickAdd (apps/web/src/lib/quickParse.ts) tests /\s(tomorrow\|tmr\|tmrw)\s/ BEFORE /\s(day after tomorrow)\s/, so the shorter word matches inside the phrase and the chip shows Tue, Sep 22 (the title keeps the leftover 'day after') where the case expects Wed, Sep 23; the later branch can never match. Every other phrase of the case's table matches. (2) 'in 1 month' skips a month when the day does not exist next month: parseQuickAdd (apps/web/src/lib/quickParse.ts, the `in N months` branch) does due.setMonth(due.getMonth() + n) on the day-of-month, so on Oct 31 it lands on Dec 1 (Nov 31 overflows) instead of staying in November. The case's own table (today = Mon 2026-09-21, and the real run date) passes in full; the month-end pin below is an extra probe of the same phrase.
- Evidence: test-results/artifacts/1b-row-37-TC-37-02-Date-phrase-matrix-desktop/trace.zip

### TC-37-09 Guest cannot quick-add

- Reason: The quick-add dialog shows no error when the create is refused: after POST /tasks answers 403 for a guest the dialog stays as typed (title still in the box, the 'Add task' button re-enabled) and nothing in it or on the page says the task was not created. QuickAdd.tsx's `create` mutation has no onError and renders no create.isError state, and the app has no global mutation-error handler (main.tsx QueryClient has only query defaults). The 'New task' sidebar button is shown to guests too. The 403 and 'no task created' clauses hold.
- Evidence: test-results/artifacts/1b-row-37-TC-37-09-Guest-cannot-quick-add-desktop/trace.zip

### TC-38-08 Guest access to CRM links and follow-ups

- Reason: GET /tasks/crm answers a guest. TasksController.forCrm (tasks.controller.ts, @Get("crm")) has no @Roles, and TasksService.forCrm only filters by organisation, so a guest (Nadia, viewer on Riverside) gets the follow-up rows of a company she has no access to, including the company, contact and deal on each task (the Client chips of the task panel show the same data to her). The case expects 403 ("guests never see pipeline data"). PATCH {dealId:null} is refused with 403 as expected.
- Evidence: test-results/artifacts/5a-row-38-TC-38-08-Guest-access-to-CRM-links-and-follow-ups-desktop/trace.zip

### TC-4-02 Inline marks toggle on and off with active state

- Reason: Clicking <> after B/I/U/S strips those marks (TipTap's Code mark excludes every other mark; DocEditor.tsx uses StarterKit's Code unchanged), and H then does nothing on code text, so the six marks cannot all be applied to one selection as the case expects. Each mark does work on its own (checked on a second line)
- Evidence: test-results/artifacts/1c-row-4-TC-4-02-Inline-ma-b3d34-n-and-off-with-active-state-desktop/trace.zip

### TC-4-05 Add, edit and remove a link; default protocol https

- Reason: Typing a scheme-less address (dotbox.kr/brief) and pressing Enter adds no link and shows no error: Link.setLink rejects it (TipTap 2.27 isAllowedUri regex refuses 'host/path'), so defaultProtocol 'https' is never applied by the toolbar (DocEditor.tsx applyLink). Steps 2-3 are verified with the full https URL. Also: the Remove button leaves the link in place (its handler calls setLinkValue("") then applyLink(), which still sees the old value and re-applies it)
- Evidence: test-results/artifacts/1c-row-4-TC-4-05-Add-edit--40f28-link-default-protocol-https-desktop/trace.zip

### TC-4-12 Pasted HTML is sanitised to the editor schema

- Reason: The pasted <img src=x onerror=...> is not dropped: it becomes an imageBlock node (src "x", resolved to /docs/x) because the doc schema accepts images (ImageBlock parses img tags). onerror/onmouseover/javascript: are all gone and nothing executes, but the case expects only "x" and the anchor text to survive
- Evidence: test-results/artifacts/1c-row-4-TC-4-12-Pasted-HT-ef0f7-itised-to-the-editor-schema-desktop/trace.zip

### TC-5-11 Non-author member cannot delete; owner can

- Reason: On the Docs index card menu the Delete item is enabled for a non-author member; the request is refused with 403 but the UI shows no error and no message (the card's delete mutation has no onError, DocsPage.tsx), so the failure is silent. Everything else in the case holds
- Evidence: test-results/artifacts/1c-row-5-TC-5-11-Non-author-member-cannot-delete-owner-can-desktop/trace.zip

### TC-8-06 Guest cannot tick or edit checklist items

- Reason: A guest's rejected checklist save (403) is silent: the checkbox stays ticked and the typed text stays in the editor, the editor is not read-only, and no error appears anywhere on the page (DocsPage.tsx save mutation has no onError). The header does not say "Edited just now by Nadia", but the rejection is not surfaced either
- Evidence: test-results/artifacts/1c-row-8-TC-8-06-Guest-cannot-tick-or-edit-checklist-items-desktop/trace.zip

### TC-9-02 Enter in the summary moves into the content; opens a closed toggle

- Reason: after collapsing the toggle with the chevron and clicking its summary, pressing Enter right away acts on the old caret inside the hidden content (the editor selection has not followed the click yet): a new paragraph is added in the hidden content and the toggle stays closed (repeatable; a later key or about 2 s lets the selection catch up and Enter then re-opens it). ToggleSummary Enter keymap reads the stale editor selection
- Evidence: test-results/artifacts/2a-row-9-TC-9-02-Enter-in--c1b18-ntent-opens-a-closed-toggle-desktop/trace.zip

### TC-10-09 Guest cannot edit tables

- Reason: For a guest the table toolbar (+ Row, + Col, - Row ...) is shown and enabled, the editor accepts typing, the rejected save (403) is silent, and no error appears (DocEditor.tsx never reads the role; the save mutation has no onError). The API refuses every write and the table is unchanged after reload
- Evidence: test-results/artifacts/1c-row-10-TC-10-09-Guest-cannot-edit-tables-desktop/trace.zip

### TC-11-01 Each banner variant inserts with the right icon and colour

- Reason: Right after insert the banner is empty, and the Placeholder extension (includeChildren) decorates the empty banner itself: its ::before shows the text "Type '/' for blocks, or just start writing…" over the variant icon, overlapping the paragraph's own placeholder (DocEditor.tsx docExtensions + doc-editor.css .callout::before). The icon only appears once text is typed. Colour, classes, data-callout, internal label and caret placement are as the case says
- Evidence: test-results/artifacts/1c-row-11-TC-11-01-Each-ba-404ac-h-the-right-icon-and-colour-desktop/trace.zip

### TC-13-01 Drag-and-drop PNG inserts an image block at the drop position

- Reason: POST /files answers 201 with image/png but the response has no documentId: FilesService.shape() (apps/api/src/modules/files/files.service.ts:147) returns taskId and channelId but not documentId (or expenseId). The row itself is stored with document_id set (read back from attachments below), the doc embeds the file and serves it
- Evidence: test-results/artifacts/1c-row-13-TC-13-01-Drag-an-4d8cd--block-at-the-drop-position-desktop/trace.zip

### TC-15-08 Crafted mention of a user from another organisation

- Reason: A crafted mention of an Org B user is accepted: DocumentsService.update() (documents.service.ts, the mentionedUserIds loop) calls notifyDirect without checking that the receiver belongs to the doc's organisation, so a notifications row (organization_id = Org A, receiver = Omar) is inserted and NotificationsService.insertAndPush emits notification:new to Omar's personal socket room. Omar's socket received the push carrying "Sajol mentioned you in <Org A doc title>" (an Org A doc title leaked to a non-member). It is not listed by his inbox API (org-scoped query) or shown in his UI. Hardening item as the case anticipates
- Evidence: test-results/artifacts/1c-row-15-TC-15-08-Crafted-c6a17-r-from-another-organisation-desktop/trace.zip

### TC-20-08 Templates and apply target are isolated per organisation

- Reason: POST /doc-templates/apply/<project of another organisation> answers 201 and creates the four kit documents under the caller's organisation with project_id pointing at the other organisation's project (DocTemplatesService.applyKit never checks the project's organisation; the controller only checks the role)
- Evidence: test-results/artifacts/2a-row-20-TC-20-08-Templat-52c37-e-isolated-per-organisation-desktop/trace.zip

### TC-21-04 Preview and restore a version; restore is itself undoable

- Reason: After "Restore this version" the open editor keeps showing the old text ("Beta") until the page is reloaded, although the restore succeeded and the API holds "Alpha": DocPage.onRestored bumps the editor key and invalidates the doc query in the same tick, so the editor remounts from the not-yet-refetched cached doc (DocsPage.tsx onRestored / DocEditor content prop is read once)
- Evidence: test-results/artifacts/2a-row-21-TC-21-04-Preview-03ccc--restore-is-itself-undoable-desktop/trace.zip

### TC-23-01 Presence pill shows and clears as people open and leave a doc

- Reason: closing the tab does not clear the closed user from the others' pill: after Sajol's tab is closed Rafi's pill still reads "2 here" (tooltip "Sajol, Mina have this doc open") well past the case's 5 s; ChatGateway.handleDisconnect reads client.rooms in the disconnect handler, where socket.io has already emptied it, so no doc:presence is re-emitted (it only clears when someone sends doc:leave or joins); the web app's doc:join is dropped when the page is opened by URL: DocsPage.tsx:303 emits it on connect, but ChatGateway.handleConnection (chat.gateway.ts:45-80) sets the socket identity only after an async token verify, so docJoin answers unauthorized and nothing retries; presence then does not appear (the steps below open /docs/<id> by URL as the case says) \| case-drift: the case waits 5 s for the pill to clear; the test waits on the pill itself (auto-waiting expect) instead of a fixed pause
- Evidence: test-results/artifacts/2a-row-23-TC-23-01-Presenc-a7e8e-people-open-and-leave-a-doc-desktop/trace.zip

### TC-23-03 Remote save during local edits shows the conflict banner; both choices work

- Reason: "Load their version (drops my unsaved edits)" does not drop them: clicking the button blurs the editor, which flushes the dirty edit as a save (DocEditor onBlur flush) that lands after the fresh GET; the editor then shows Sajol's text while the server keeps Rafi's discarded text and loses Sajol's change \| case-drift: both browsers reach the doc through an in-app link on an already-open socket (liveOpen); a plain page load usually loses the doc:join. 'Keep typing' is a steady stream of short chunks that ends once the banner shows (no fixed pause)
- Evidence: test-results/artifacts/2a-row-23-TC-23-03-Remote--c34ca-ct-banner-both-choices-work-desktop/trace.zip

### TC-23-08 User from another organisation cannot observe a doc room

- Reason: doc:join checks only that the socket is authenticated and that the id looks like a UUID (ChatGateway.docJoin): Omar (Org B) joins an Org A doc's room and receives doc:presence (names of Org A readers) and doc:changed (the doc's title, editor name and updatedAt); no canSee/org check
- Evidence: test-results/artifacts/2a-row-23-TC-23-08-User-fr-f69b5-n-cannot-observe-a-doc-room-desktop/trace.zip

### TC-61-09 Guest cannot attach or detach docs

- Reason: A guest is shown "+ Attach existing doc" and "New doc" on a project's Docs tab (DocsTab.tsx does not check the role); "Attach" is refused by the API (403) but nothing tells the guest (the attach mutation has no onError), and the picker stays open. The case asks for the buttons hidden or an error toast
- Evidence: test-results/artifacts/1c-row-61-TC-61-09-Guest-cannot-attach-or-detach-docs-desktop/trace.zip

### TC-62-12 Content PATCH by a viewer without access is refused

- Reason: P0: the document write paths never check the viewer. As Karim (a member with no access to a doc restricted to Sajol, who gets 403 on GET) PATCH title answers 200 (title became "pwned"), PATCH content answers 200 (content replaced), POST /duplicate answers 201 (an unrestricted copy of the doc is created, readable by anyone, so the restricted text leaks) and POST /links answers 201 (a project link was added). Cause: documents.controller.ts update/duplicate/addLink/removeLink/archive pass no viewer and DocumentsService.update()/duplicate()/addLink() call this.get(orgId, id) without the viewer (documents.service.ts: update l.199, addLink l.529, duplicate l.547; removeLink l.541 and archive l.562 likewise), while read paths (get, pdf, list, share, comments) do pass it. The case itself expects this to be a P0 defect
- Evidence: test-results/artifacts/1c-row-62-TC-62-12-Content-3a492-r-without-access-is-refused-desktop/trace.zip

### TC-63-12 Approver from another organisation is rejected

- Reason: POST /documents/:id/review accepts an approver who is not a member of the workspace: it answers 201, stores the Org B user as the doc's approver_id and writes a 'Review requested: <doc title>' notification (organization_id = Org A) for him, pushed live to his socket. This is the P0 leak of the doc title the case anticipates. documents.service.ts requestReview() (about line 392) never checks approverId against the org's memberships before notifyDirect. \| case-drift: U_B is a throwaway Org B member; the doc is a tagged Org A doc authored by Rafi
- Evidence: test-results/artifacts/2a-row-63-TC-63-12-Approve-fd947-er-organisation-is-rejected-desktop/trace.zip

### TC-64-01 Selection becomes a task linked back to the doc

- Reason: Clicking "✓ Task" in the selection toolbar crashes the page: the app's error boundary shows "Something went wrong!" with "Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node." (three page errors), and the quick-add dialog never appears. Reproduced with a triple click, with the keyboard selection and with a mouse drag, so it is not specific to how the text was selected. Responsible: apps/web/src/components/doc/DocEditor.tsx (the QuickAdd rendered as a sibling of the BubbleMenu at about line 313: onMakeTask sets taskFrom, the selection then changes and the BubbleMenu's tippy element is detached while React inserts the dialog). Nothing after step 2 of the case can be reached through the UI. \| case-drift: a throwaway workspace with an admin renamed Sajol stands in for the baseline (the project, its list and tasks are written): project 'Riverside' with its first list renamed 'Backlog' (SQL, arrangement only), and the starter kit's own 'Kickoff notes' doc given the selected sentence. This stack never assigns a task reference, so 'Attached to' shows '✓ <title>' with no 'RIV-nn' prefix (same drift as TC-14-01)
- Evidence: test-results/artifacts/2a-row-64-TC-64-01-Selecti-f03da-task-linked-back-to-the-doc-desktop/trace.zip

### TC-64-08 Guest cannot create a task from a doc

- Reason: The guest gets the full editing toolbar on a selection, including "✓ Task" (and bold, comment, snippet): the editor is editable for a guest (the case assumed a read-only renderer, "assumed" in its expected text). The two API calls the toolbar would lead to are refused with 403 and no rows are written, so nothing is created; the UI just offers an action that cannot succeed. DocEditor.tsx SelectionToolbar never reads the role.
- Evidence: test-results/artifacts/2a-row-64-TC-64-08-Guest-cannot-create-a-task-from-a-doc-desktop/trace.zip

### TC-66-04 Editing a snippet updates every doc that embeds it

- Reason: A doc that is already open does not pick up an edited snippet: after more than 10 s and repeated tab focus/visibility events D2 still shows the old snippet text; only a fresh load (D1, or a reload of D2) shows the new text. The app's QueryClient sets refetchOnWindowFocus: false (apps/web/src/main.tsx:387) and SnippetBlock's query (apps/web/src/components/doc/SnippetBlock.tsx) only sets staleTime 10 s, so nothing refetches it on focus. The other clauses (D1 fresh, no PATCH on either doc, updatedAt unchanged) hold. \| case-drift: a throwaway workspace with an admin renamed Mina; the snippet holds one single-word paragraph so changing S's text is a double-click on that word and typing the new one; "focus the tab" is a second tab taking and giving back the front plus focus/visibilitychange events, repeated until the new text shows or 35 s have passed (no fixed wait)
- Evidence: test-results/artifacts/2a-row-66-TC-66-04-Editing-f549f-es-every-doc-that-embeds-it-desktop/trace.zip

### TC-68-01 New project receives the default kit quietly

- Reason: The project's Docs tab lists the kit newest-first, i.e. in the reverse of the kit's order: QA checklist, Statement of work, Kickoff notes, Project brief (the case, and the Settings text "created under every new project (in this order)", expect Project brief first). The four docs, their icons and their filing under the project are right. documents.service.ts list() orders by updatedAt desc and the kit's inserts are made in template order, so the last-made doc comes first. Every other clause of the case (headings, no chat lines, no notifications, no activity rows) holds. \| case-drift: 'a workspace with the default kit' is a throwaway workspace (the kit is created lazily with its four defaults); its admin is renamed Sajol. Docs-tab order is the order the Docs tab shows. 'No notifications' is checked on the inbox of the creator and of the owner, with a control (a review request) that proves the inbox path works
- Evidence: test-results/artifacts/2a-row-68-TC-68-01-New-pro-8eff0-ves-the-default-kit-quietly-desktop/trace.zip

### TC-68-10 Kit cannot be applied to another organisation's project

- Reason: POST /doc-templates/apply/<Org B project> as an Org A admin answers 201 and inserts the kit's four documents with organization_id = Org A and project_id = the Org B project (a cross-tenant write; Org B's own list does not show them because it is filtered by organisation). Same defect as TC-20-08. Responsible: apps/api/src/modules/documents/doc-templates.service.ts applyKit() (never checks that projectId belongs to orgId) and doc-templates.controller.ts apply() (role check only).
- Evidence: test-results/artifacts/2a-row-68-TC-68-10-Kit-can-7bd38-ther-organisation-s-project-desktop/trace.zip

### TC-69-07 Cross-organisation star and org-scoped lists

- Reason: The case steps hold (step 1 answers 404 when the doc was never starred; lists are org-scoped), but the star toggle is not org-scoped once a star row exists: with B1 already starred in Org B, POST /documents/B1/star sent with x-org-id = Org A answers 201 {starred:false} and deletes the Org B star row (DocumentsService.toggleStar, documents.service.ts l.287: the existing-star lookup and delete use only documentId + userId; the org check this.get(orgId, ...) runs only on the insert branch). Low severity (the same user's own star) but it breaks "stars are scoped by organization_id"
- Evidence: test-results/artifacts/1c-row-69-TC-69-07-Cross-o-14cea-n-star-and-org-scoped-lists-desktop/trace.zip

### TC-39-10 Cross-organisation isolation of channels and DM invites

- Reason: GET /chat/channels/<Org B channel>/messages from an Org A member answers 403 "Not a member of this channel", not 404 "Channel not found" (the case: the org filter comes before membership). No data leaks, and the join call does answer 404. chat.service.ts listMessages() calls assertMember(channelId, userId) before any org check. \| case-drift: Tariq (Org B) → baseline Omar (the Org B persona) because the seed has no user named Tariq; the Org B channel #general-b is a fresh `general-b-<uid>` made by Omar.
- Evidence: test-results/artifacts/2b-row-39-TC-39-10-Cross-o-1a41b--of-channels-and-DM-invites-desktop/trace.zip

### TC-47-01 Create a task from a message with pre-fill and back-link chip

- Reason: a task created from a chat message has reference null and status null: nothing in the product assigns task references (tasks.reference is only filled by imports), and createTask sets no statusId for a top-level task, so the chip reads "✓ <title>" with no pill where the case expects "✓ RIV-nn <title>" and, after the reload, a status pill (To do). apps/api/src/modules/tasks/tasks.service.ts create() never sets reference; the chip (ChatPage.tsx MessageRow) renders it only when present. \| case-drift: a throwaway workspace: owner 'Sajol' (the case's admin Sajol is a workspace owner here), member 'Rafi', channel `design`, project 'Riverside' (Rafi on the team) with an extra list 'Sprint 3' made through the API. The picker offers 'Riverside › Sprint 3'. The task reference prefix is whatever the product assigns.
- Evidence: test-results/artifacts/2b-row-47-TC-47-01-Create--d32a9-pre-fill-and-back-link-chip-desktop/trace.zip

### TC-49-01 Basic text search across my channels with highlight

- Reason: step 1: Ctrl/Cmd+K on the chat page opens the chat Search panel but the focus ends up in the app-wide search palette (GlobalSearch.tsx also listens for Ctrl/Cmd+K on window and autofocuses its own input), not in the chat panel's input. The chat panel's input is not focused, so typing goes to the global palette. ChatPage.tsx:56-62 vs components/GlobalSearch.tsx:16/:66. \| case-drift: the phrase is 'login bug <uid>' (a unique suffix keeps the result set deterministic in the shared Org A) and the channels are fresh `design-<uid>`, `general-<uid>`, `finance-<uid>`; Rafi is the baseline Rafi, the posts are Sajol's. 'Search' is typed into the panel as 'login bug <uid>', so the highlighted phrase is the whole query.
- Evidence: test-results/artifacts/2b-row-49-TC-49-01-Basic-t-2d8e5--my-channels-with-highlight-desktop/trace.zip

### TC-51-07 RBAC: guest and client roles cannot read the CRM

- Reason: Guests can read the CRM: the sidebar shows the CRM section with Companies, GET /crm/companies and GET /crm/companies/<id> answer 200 with the company data (no @Roles on the CompaniesController GET handlers), and /crm/companies lists the company. The case's note names exactly this as the defect. \| case-drift: 'Mr. Kim (client role)' → a second guest named 'Kim': Orbit has no client membership role, so the seed (and the other phases) use a guest. Company 'Dotbox' → 'Dotbox <uid>'.
- Evidence: test-results/artifacts/2c-row-51-TC-51-07-RBAC-gu-fc189-t-roles-cannot-read-the-CRM-desktop/trace.zip

### TC-52-02 Only one primary contact per company (server demotes the previous one)

- Reason: Opened from the company page, 'Edit contact' does not know the contact's company: the Company select shows 'No company' and the 'Primary contact for this company' checkbox is not rendered (it only shows when a company is selected), so Ms. Lee cannot be made primary from the UI as step 2 says. CompanyPage passes the raw company.contacts row (companyId only) to ContactDialog, which reads contact.company?.id. Saving that dialog would also send companyId: null. \| case-drift: company 'Dotbox' → 'Dotbox <uid>'. Because the checkbox is missing (finding), the server rule itself is exercised with PATCH /crm/contacts/<lee> {isPrimary: true} (a T13 probe, not the case's UI step) and the Contacts tab and the API are then read as the case says in steps 3 and 4.
- Evidence: test-results/artifacts/2c-row-52-TC-52-02-Only-on-45c6a-r-demotes-the-previous-one--desktop/trace.zip

### TC-52-06 RBAC: only owner/admin can remove a contact

- Reason: The Remove confirmation, opened from the company page, reads "Remove undefined? They will disappear from lists but stay on past records." instead of "Remove Mr. Kim? …": CompanyPage hands ContactDialog the raw company.contacts row, which has no fullName (only the /crm/contacts list shapes one). The DELETE itself answers 200 {archived: true} and the contact leaves the list. \| case-drift: company 'Dotbox' → 'Dotbox <uid>'.
- Evidence: test-results/artifacts/2c-row-52-TC-52-06-RBAC-on-7f3d3--admin-can-remove-a-contact-desktop/trace.zip

### TC-53-01 Default stages are seeded on first visit

- Reason: The first visit to /crm/deals seeds the default stages twice: the board shows two Lead, two Qualified ... columns (12 columns) and GET /crm/deals/stages then returns twelve rows with positions 1-12 instead of six with positions 1-6. DealsService.board() runs stages() and list() (which itself calls stages()) in Promise.all, so two requests each find no rows and each insert the six defaults (deals.service.ts stages(): read, then insert, no lock or unique key). \| case-drift: 'Fresh organisation with no deal_stages rows' → a brand-new throwaway workspace (seeding is per org, so Org A may already have been seeded by an earlier test); the empty deal_stages table is confirmed with a count before the first visit. The board shows each column's name, WON/LOST tag and colour dot but not its probability, so the probabilities (and the colours, again) are read from GET /crm/deals/stages; the dot colours are asserted on the page too.
- Evidence: test-results/artifacts/2c-row-53-TC-53-01-Default-stages-are-seeded-on-first-visit-desktop/trace.zip

### TC-53-03 Drag a card to another stage updates stage, probability and activity

- Reason: The move is not optimistic: while PATCH /crm/deals/<id>/move is held, the card stays in Lead and only jumps to Negotiation once the server has answered and the board is refetched. DealsPage.onDragEnd writes the optimistic board with qc.setQueryData(["deal-board"], ...) but the board query is keyed ["deal-board", staleDays], so the write lands on a cache entry nothing renders. \| case-drift: a deal already in Negotiation (value 1,000) is added so 'max+1' and the column totals mean something: the dragged deal's position is 2, Negotiation shows count 2, $6,000.00 and $4,500.00 weighted. The move response is held by a route until the card is seen in Negotiation, which is what proves the move is optimistic. Activity 'stage_changed' is read from the audit log (GET /audit?entityType=deal).
- Evidence: test-results/artifacts/2c-row-53-TC-53-03-Drag-a--8686c-ge-probability-and-activity-desktop/trace.zip

### TC-54-01 Log a call on a deal and clear its stale flag

- Reason: After 'Log call' the board card keeps its 💤 20d idle flag: the stale flag only goes away on a reload. NotesPanel refreshes only the ["crm-notes"] queries, so the deal board (["deal-board", staleDays]) and the open drawer (["deal", id], the 'Last touched' row) are not refetched, although the server did set lastActivityAt to now (a reload and GET /crm/deals/<id> show it). \| case-drift: 'lastActivityAt 20 days ago' is set with a DB write (arrangement: the product only ever sets it to now); 'Dotbox website' → 'Dotbox website <uid>'. 'today' is the run's own date on both sides (no clock pin needed: the page and the assertions use the same real date).
- Evidence: test-results/artifacts/2c-row-54-TC-54-01-Log-a-c-2269e-al-and-clear-its-stale-flag-desktop/trace.zip

### TC-54-07 Tenant isolation: notes never cross organisations

- Reason: POST /crm/notes/deal/<A's deal> from an org B user answers 201 and stores a note under org B for a deal that is not B's (NotesService.create never checks the entity belongs to the org): an orphan row, invisible to A. The case itself expects 404 and calls this an integrity defect. \| case-drift: two throwaway workspaces stand in for Org A and Org B; 'Zed' is the owner of B, named Zed. Org A's note author is its owner.
- Evidence: test-results/artifacts/2c-row-54-TC-54-07-Tenant--6e397-s-never-cross-organisations-desktop/trace.zip

### TC-56-03 Edit sections: add, reorder, remove, save, preview

- Reason: After a successful PATCH (200) the "Save sections" button does not disappear when a section was added in the session: it stays until a reload, although the save persisted. ProposalPage derives `dirty` from JSON.stringify(sections) !== JSON.stringify(p.sections); the added section is {key, title, body} locally but comes back from the jsonb column as {key, body, title} (jsonb orders keys by length), so the strings never match again. Reload shows no button. \| case-drift: the draft PRO-0001 is made through the API in a throwaway workspace; 'Support' is added at the end, so moving it up twice puts it fifth, above Assumptions' former place, and removing Assumptions leaves Scope, Milestones, Timeline, Exclusions, Support, Terms.
- Evidence: test-results/artifacts/2c-row-56-TC-56-03-Edit-se-45f3d-reorder-remove-save-preview-desktop/trace.zip

### TC-56-10 Tenant isolation on create, template choice and links

- Reason: PATCH /crm/proposals/<A's proposal> {companyId: <org B's company>} answers 200 and the proposal now carries B's company: GET /crm/proposals/<id> returns company {id, name: 'Acme ...'} from the other organisation. ProposalsService.update() writes companyId/contactId without the organisation check that deals and contacts do, and get() joins the company without an organisation filter. The case itself notes this and expects 400 'Company not found in this organization'. \| case-drift: two throwaway workspaces stand in for Org A and Org B; Sakif owns A and every call uses x-org-id = A. Org B's template TB is given a distinctive section so that 'A's default template is used (TB ignored, not leaked)' can be checked by content.
- Evidence: test-results/artifacts/2c-row-56-TC-56-10-Tenant--6877b-e-template-choice-and-links-desktop/trace.zip

### TC-57-06 RBAC/auth on version PDFs and send

- Reason: GET /api/crm/proposals/<id>/versions/1/pdf answers 200 with the PDF to a guest (Nadia): ProposalsController.pdf() has no @Roles decorator, so any member of the organisation, guests included, can download a sent proposal. The case's note names exactly this (expected 403, 'no @Roles today → 200'). \| case-drift: POST /send answers 201 (standing drift; the case says 200). 'Dotbox website' → 'Dotbox website <uid>'.
- Evidence: test-results/artifacts/2c-row-57-TC-57-06-RBAC-auth-on-version-PDFs-and-send-desktop/trace.zip

### TC-59-08 Data: idempotent acceptance

- Reason: Two parallel first POST /public/proposals/<token>/accept requests both pass the acceptedAt check in ProposalsService.accept (read-then-write, no transaction or conditional update), so a double-click writes the 'Mr. Kim signed proposal PRO-0001 v1' deal note twice, sends two '🎉' notifications to each of the creator and the deal owner and records two 'won' activity entries. The case itself flags this ('flag if reproduced'). The later sequential accept adds nothing (the early return works). \| case-drift: 'a minute later' → the third accept is sent right after the first two have answered, not after a 60 s sleep (no fixed sleeps); the early return on acceptedAt does not depend on elapsed time. POST answers 201 for each accepted call (NestJS default). 'one deal note' = notes on the deal with the signed text; 'one 🎉 notification per receiver' counted through GET /notifications for Sajol (creator) and Rafi (deal owner).
- Evidence: test-results/artifacts/2c-row-59-TC-59-08-Data-idempotent-acceptance-desktop/trace.zip

### TC-59-15 Mobile: signing on a phone

- Reason: The agreement checkbox and its label are smaller than the 44 px tap target the case asks to flag: the label row is 40 px high and the checkbox itself is the browser-default ~13 px square (PublicProposalPage.tsx: <label className="mt-3 flex items-start gap-2 text-sm"> around a mt-0.5 default input). Everything else on the phone (stacked fields, preview, banner, decline row) fits the 375 px width. \| case-drift: 'iPhone SE emulation (375 × 667)' → the mobile project's Pixel 7 context (touch, mobile) resized to 375 × 667 with setViewportSize. 'Button not obscured by the keyboard after blur' cannot show a real on-screen keyboard in emulation: it is checked as 'after blur the button is inside the viewport and is the element at its own centre point'. 'Tap Decline flow on another token' uses a second proposal's token (the first proposal is accepted by step 4, which closes the decline option for every recipient of it). POST accept answers 201 (NestJS default).
- Evidence: test-results/artifacts/2c-row-59-TC-59-15-Mobile-signing-on-a-phone-mobile/trace.zip

### TC-73-08 Preferences are per (organization, user)

- Reason: chat.inApp=false does not suppress the 'posted' row: chat messages insert their inbox rows directly (ChatService.notifyMentions → db.insert(notifications)), bypassing NotificationsService.insertAndPush where the per-type matrix is applied, and the 'all messages' branch explicitly skips the global preference. The case expects Nadia's Org A chat activity row to be suppressed after PATCH /notifications/preferences {chat:{inApp:false}}. \| case-drift: two throwaway workspaces stand in for Org A and Org B; Nadia is one fresh account that is a guest in both (a membership row added to the second). In each, a channel where she has notify 'all' gets one plain post (the 'chat activity' row) and one @Nadia mention. The notification_preferences rows are read by SQL because no API lists stored rows.
- Evidence: test-results/artifacts/2b-row-73-TC-73-08-Preferences-are-per-organization-user--desktop/trace.zip

### TC-77-02 Follow a project and receive project_activity for chat-feed events

- Reason: Creating a task in a followed project sends Rafi nothing: TasksService.create posts no project event (only completion goes through chatEvents.postForList), although the case lists "create a task in P" among the events that must reach followers. Every other listed event (complete a task, stage change, milestone reached, doc created and shared in the project) does produce its project_activity row.
- Evidence: test-results/artifacts/1b-row-77-TC-77-02-Follow--da0b8-tivity-for-chat-feed-events-desktop/trace.zip

### TC-77-10 Following an entity you cannot access must not leak its activity

- Reason: POST /notifications/follows accepts a project the caller cannot open: The follow is accepted (201) for Rafi (org member, not a project member; GET /projects/P is 404 for him) and for guest Nadia, and, which is what fails the case (it tolerates an accepted follow only if nothing is delivered), every later project event is fanned out to him as project_activity, with task titles and doc names in the title. NotificationsController.follow / NotificationsService.follow (notifications.controller.ts:106, notifications.service.ts:612) have no access check and notifyFollowers (notifications.service.ts:657) fans out to every follows row without re-checking access: a P0 broken-access-control defect, as the case predicts.
- Evidence: test-results/artifacts/1b-row-77-TC-77-10-Followi-efb65--must-not-leak-its-activity-desktop/trace.zip

### TC-77-11 Cross-organization follow attempts produce no notifications in either workspace

- Reason: POST /notifications/follows accepts a task from another workspace: Nadia (Org A only) is given a follow row for Org B's task TB, and when Mina (Org B) comments on TB a notifications row for receiver Nadia is written with Org B's organization_id (a non-member of that workspace). The follow endpoint checks neither that the entity exists in the caller's workspace nor that the caller may see it (notifications.service.ts:612 follow(), controller notifications.controller.ts:106); followersOf (notifications.service.ts:651) is not scoped by organization, so fan-out crosses the tenant boundary. A P0 defect, as the case predicts.
- Evidence: test-results/artifacts/1b-row-77-TC-77-11-Cross-o-2c60b-cations-in-either-workspace-desktop/trace.zip

### TC-82-05 Guest is blocked from finance, rates, reports and settings writes

- Reason: GET /api/finance/invoices (the invoice list) answers 200 to a guest instead of 403 'Requires role: owner or admin': InvoicesController.list/summary/settings/:id carry no @Roles decorator (the rates, reports and SSO routes are guarded and do answer 403). Baseline has no invoices, so the guest saw an empty list; with invoices present the same route would return them. \| case-drift: Paths differ from the case: GET /api/invoices is GET /api/finance/invoices, GET /api/rates is GET /api/finance/rates, GET /api/reports/utilisation is GET /api/finance/reports/utilization (US spelling). The first would 404 before any guard; I used the real routes. Expectation unchanged.
- Evidence: test-results/artifacts/1a-row-82-TC-82-05-Guest-i-83fc2-reports-and-settings-writes-desktop/trace.zip

### TC-84-03 Direct URL to a hidden project shows not-found

- Reason: Opening a hidden project's URL makes the page call sub-resources that SUCCEED for a member who is not on the project: /api/time/entries -> 200, /api/time/summary/acd3bd08-3587-471b-8c96-44030be2830d -> 200. The case expects 404 for the project and no successful sub-resource call, and no budget in any response. GET /api/time/summary/:projectId has no ProjectAccessService check and returns the hidden project's budgetAmount (98765 in this test) to the non-member; GET /api/time/entries?projectId=<id> also answers 200.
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

### TC-87-06 Member cannot read or edit another member's entries; admin can

- Reason: A plain member reads every colleague's time by simply omitting userId: GET /api/time/entries (no query) returns all of the workspace's entries, with each person's name, project, task and description. The case's step 1 (?userId=<Mina> -> 403) does hold, but TimeService.list/resolveUser (time.service.ts) only checks an explicit userId and applies no per-user filter when none is given, although its own comment says "Members see their own". The web Time Tracking page calls exactly that unfiltered route.
- Evidence: test-results/artifacts/1b-row-87-TC-87-06-Member--ab97d--member-s-entries-admin-can-desktop/trace.zip

### TC-90-01 Start and stop a timer from the sidebar

- Reason: After Stop the sidebar does not return to the project select: it keeps showing the running timer (clock and Stop button) until the page is reloaded. POST /time/stop succeeds (entry closed, endedAt set), but the refetch of GET /api/time/running answers 200 with an EMPTY body when nothing runs (TimeController.running returns null), and the web client's request() calls res.json() on it (apps/web/src/lib/api.ts, request(): only 204 is special-cased), which throws; react-query keeps the stale running timer as data (TimerBar.tsx useQuery 'timer'). The same stale state would follow any stop from a task card. \| case-drift: case says POST /time/stop answers 200; it answers 201 (NestJS default, no @HttpCode), asserted as 2xx. Also: the case waits 65 seconds and expects "00:01:05" and durationSeconds 65±1. Elapsed time must not be asserted against the wall clock, so the running timer's start is moved back 65 s in the table right after ▶, and the clock / duration are asserted as 65 s plus the few seconds the test itself takes (clock 00:01:05 to 00:01:29, durationSeconds 65 to 95). Everything else is as written.
- Evidence: test-results/artifacts/1b-row-90-TC-90-01-Start-and-stop-a-timer-from-the-sidebar-desktop/trace.zip

### TC-96-09 Week-boundary defect: UTC+12/+13 Monday morning logs into last week

- Reason: QuickLogPage logs 'today' as a LOCAL 09:00 converted to ISO (start.setHours(9,0,0,0); start.toISOString()). In Pacific/Auckland (UTC+13) at 08:00 on Mon 28 Sep 2026 that is Mon 09:00 local = Sun 27 Sep 20:00Z, so POST /time/entries is sent with startedAt 2026-09-27T20:00:00.000Z and the hour is stored on Sunday 27 Sep, in the PREVIOUS week (21-27 Sep), not on Mon 28 Sep. QuickLogPage.tsx log mutation; TimeTrackingPage anchors the day with `${date}T09:00:00.000Z` instead. \| case-drift: a throwaway workspace with member 'Rafi'; the phone is Pacific/Auckland with its clock pinned to Mon 28 Sep 2026 08:00 local (= Sun 27 Sep 19:00Z). The case's 'Expected' says the entry must be on Mon 28 and to log the current behaviour as a defect, so the assertions are the correct ones (they fail and carry the finding). 'Open Timesheets on desktop' is the same Auckland browser on a desktop viewport, moved to the week of 28 Sep with the next-week arrow (the page's own 'current week' is 21-27 Sep at that instant). 'Today so far' is not asserted: the page's 14-day 'recent' window follows the real clock, which this pinned date is months away from.
- Evidence: test-results/artifacts/3a-row-96-TC-96-09-Week-bo-3647f-morning-logs-into-last-week-desktop/trace.zip

### TC-98-10 Display of dates in UTC-negative browsers

- Reason: In an America/New_York browser the Time off list formats the stored 2026-10-05T00:00Z / 2026-10-09T00:00Z with new Date(d).toLocaleDateString() in local time and shows "10/4/2026 → 10/8/2026", one day early, while the PTO entries are correctly written on 5-9 Oct (TimeOffPanel.tsx: const fmt = (d) => new Date(d).toLocaleDateString(); no timeZone: "UTC"). The case itself says to log it as a defect and to format in UTC; the test asserts the correct text. \| case-drift: Sajol (admin) is the throwaway workspace's owner, renamed Sajol: the approver is the first owner/admin who is not the requester, so one manager keeps it deterministic. POST answers 201 where the case says 200 (NestJS default, no @HttpCode). The case's 'Expected' describes the current wrong display and says to log it; the assertion is the correct text (10/5/2026 → 10/9/2026), so it fails and carries the finding. The approver's notification text is server-formatted (machine zone), so it is recorded as a T13 note, not asserted.
- Evidence: test-results/artifacts/3a-row-98-TC-98-10-Display-of-dates-in-UTC-negative-browsers-desktop/trace.zip

### TC-99-10 Cross-organization project id never resolves

- Reason: GET /projects/<orgB id>/activity answers 200 {entries:[],statuses:{},users:{}} for another organisation's project instead of 404 "Project not found" (the other endpoints /members, /stages, /milestones and GET /projects/:id do 404); no Org B data leaks. ProjectsController.activity: access.assertProject passes for a missing/foreign id when the viewer is an admin/owner, and listForProject just filters by org.
- Evidence: test-results/artifacts/1b-row-99-TC-99-10-Cross-o-faac0-n-project-id-never-resolves-desktop/trace.zip

### TC-100-06 Archived and trashed projects excluded unless the status filter asks for archived

- Reason: With Status = All statuses the Overview lists the trashed project Y (status active, archivedAt set) next to X: the page asks GET /projects?archived=true, which returns every row incl. archivedAt-set ones, and the page filters only on status. The case says Y must NOT appear in All (it also leaks into the CSV export). \| case-drift: the case says X is 'status archived (archivedAt null)'; the API stamps archivedAt when status becomes archived, so archivedAt is cleared on X by an arrangement UPDATE to reach the stated precondition.
- Evidence: test-results/artifacts/1b-row-100-TC-100-06-Archi-e6ba0-us-filter-asks-for-archived-desktop/trace.zip

### TC-101-09 Contributor is read-only in UI and API

- Reason: PATCH /milestones/:id as a project contributor (Rafi, workspace member) is not refused: the handler checks only the organization (milestones.controller.ts update() has no assertCanManage), so the contributor can set reachedAt on a milestone (and rename it, change its date) - the case's own note calls a 200 here a defect. \| case-drift: 'Sajol' is a plain workspace member made project lead in a throwaway workspace (the baseline Sajol is a workspace admin, and an admin may delete, so the case's 'Sajol: DELETE -> 403' only holds for a lead who is not an admin). Step 4's refusal is the role guard's own message 'Requires role: owner or admin'. POST answers 201 where the case says 200 (NestJS default, no @HttpCode).
- Evidence: test-results/artifacts/4a-row-101-TC-101-09-Contributor-is-read-only-in-UI-and-API-desktop/trace.zip

### TC-101-10 Milestones of another organization are unreachable

- Reason: GET /milestones/:id/activity for another organization's milestone answers 200 with an empty list, not 404 'Milestone not found': milestones.service.ts activityFor() (line 271) only filters the audit rows by organization and never loads the milestone, so the case's 'All calls 404' fails for this one call (PATCH and POST signoff do answer 404; no Org B data is returned). \| case-drift: 'Org B' is a second throwaway workspace (owner 'Omar'); 'Sakif (Org A)' is the first workspace's owner. The Org B milestone id is made through its owner's API. POST /milestones/:id/signoff answers 404 as the case says.
- Evidence: test-results/artifacts/4a-row-101-TC-101-10-Miles-21a97-rganization-are-unreachable-desktop/trace.zip

### TC-102-10 Cross-organization isolation of the feed

- Reason: GET /projects/<other org's project id>/activity answers 200 {entries:[],statuses:{},users:{}} for an admin/owner instead of 404 (same cause as TC-99-10): ProjectAccessService.assertProject lets owners/admins through for any id and ActivityService.listForProject returns an empty feed when the project is not in the caller's org. No Org B data is returned.
- Evidence: test-results/artifacts/1b-row-102-TC-102-10-Cross-53835-ation-isolation-of-the-feed-desktop/trace.zip

### TC-105-10 Contributors, viewers and guests cannot set progress

- Reason: PATCH /stages/:id/progress is open to every workspace member regardless of project role: a project contributor (Rafi) and a project viewer who is a workspace member both get 200 and change the stage's percent (stages.controller.ts setProgress() has @Roles('owner','admin','member') and no assertCanManage; StagesService.setProgress only checks the organization). Only workspace guests are refused (by @Roles). The case calls a 200 for the contributor an access-control defect. \| case-drift: a throwaway workspace: owner 'Sakif', 'Sajol' (member, project lead), 'Rafi' (member, contributor), 'Vera' (member, project viewer - the case's 'viewer' as a plain member), 'Nadia' (guest, project viewer, as in the baseline) and 'Kim' (guest, not on the project: 'a guest user'). Each person gets their own stage (Design, Build, QA, Discovery) so one successful PATCH cannot hide another. The UI is inspected for Rafi, Vera and Nadia before any PATCH; Kim cannot see the project at all (404 on its stages), which is checked instead of a page.
- Evidence: test-results/artifacts/4a-row-105-TC-105-10-Contr-25a14--guests-cannot-set-progress-desktop/trace.zip

### TC-117-09 Export contains no secrets or foreign-tenant data

- Reason: export.json holds whole rows: projects[].inboundToken (the secret in the project's email-in address, key of an unauthenticated route, inbound-email.service.ts:82) and documents[].shareToken (opens the document publicly, documents.service.ts:338) are in the archive (export.service.ts:76). The case says no webhook secrets / API keys. The integration-token sentinels, hashes, auth subjects and org B data are absent. The integrations table is never read by the export, so those sentinels are not evidence of protection. \| case-drift: 'Drive connected; Stripe/QBO configured' is arranged by DB inserts into the integrations table (arrangement): a Google Drive and a QuickBooks row whose token columns hold whole-value sentinels, since the real connect needs a consent screen. 'Password hashes' are the members' real Supabase bcrypt hashes (auth.users.encrypted_password, read-only) and 'auth subjects' are users.auth_subject: neither can be planted, both are real values that cannot occur by chance. Org B is a second throwaway workspace with its own distinctive records. The word grep is replaced by whole values: the project's real email-in token and the document's real share token (read back through the API), the integration sentinels, the real hashes and subjects.
- Evidence: test-results/artifacts/5a-row-117-TC-117-09-Expor-da1d0-rets-or-foreign-tenant-data-desktop/trace.zip

### TC-120-04 Revoke stops access immediately and is auditable

- Reason: Step 4: the project's activity feed does not show the revocation. guest_revoked (and guest_invited) are recorded with entityType 'invitation' (PortalService.revokeAccess), but ActivityService.listForProject only selects list/project/stage/milestone/document/task entities, so GET /projects/<id>/activity and the feed on the project page never list it. The entry exists in the organisation audit log (GET /audit?entityType=invitation) with the email and Sajol as actor, which is asserted and passes. \| case-drift: 'Guest has the portal open in another browser' = a fresh context with no storage that opened the portal first; 'curl' = a request with no credentials; the guest sees the API's own message ('This link isn't valid any more') under the heading. 'Open the project activity feed' → the project's activity (GET /projects/<id>/activity, which the feed on the project page renders) AND the audit log (GET /audit), because that is where guest_revoked is recorded.
- Evidence: test-results/artifacts/2c-row-120-TC-120-04-Revok-84deb-mmediately-and-is-auditable-desktop/trace.zip

### TC-120-11 Cross-organisation ids are rejected on create, resend and revoke

- Reason: Steps 1 and 4: for an owner or admin, ProjectAccessService.assertProject lets any project id through (canSeeProject returns true when visibleProjectIds is null, without checking the project exists in the organisation). So POST /portal/access with org B's project id answers 400 'Pick at least one project' (the answer for any unknown id) instead of 404 'Project not found', and GET /portal/access?projectId=<P_B> answers 200 [] instead of 404. Nothing of org B is disclosed (a random unknown id answers identically, which the test asserts) and no row is created; steps 2 and 3 answer 404 'Access link not found' as the case says. \| case-drift: 'No email is sent' is read from the API log: the mailer writes one '[email not configured] to=<address>' line for every send it is asked to make, so the log text written after the requests must not mention org B's invitee, while a resend by B's own owner (the control) does write one. 'Org B project id P_B and access id A_B' are created by a second throwaway workspace's owner.
- Evidence: test-results/artifacts/2c-row-120-TC-120-11-Cross-1688a-on-create-resend-and-revoke-desktop/trace.zip

### TC-121-02 Request changes on a document requires a note

- Reason: The team's document page shows no client decision: DocsPage.tsx and the doc editor never read clientDecision / clientDecisionNote (they appear only in PortalProjectView and the milestone row of ProjectPage). The decision is stored and returned by GET /documents/:id, and the inbox carries the notification, but nothing on the document says 'changes requested' or shows the note. \| case-drift: POST …/decisions answers 201 where the case says 200 (NestJS default). 'Scope' is the client-visible doc of a throwaway workspace. 'Team doc shows changes requested with the note' is read from the document the API returns (clientDecision / clientDecisionNote); the doc page itself has no place that shows a client decision, see the finding.
- Evidence: test-results/artifacts/2c-row-121-TC-121-02-Reque-0aeca--a-document-requires-a-note-desktop/trace.zip

### TC-122-01 Opening the portal is logged and stamps last opened

- Reason: Error: 2 events per load: home and project (1 retries, 1 after a logged event) \| case-drift: 'kim@dotbox.com' → a generated client address, name 'Mr. Kim' (the row text reads the name); 'Riverside' is the project of a throwaway workspace. The guest's page load is counted like the proposal view of TC-58-02: each load logs two 'opened' events (the portal home and the project), so the expected number is 2 × (1 + loads), where a reload is added only when the page stayed on its loading text AFTER an event had already been logged.
- Evidence: test-results/artifacts/2c-row-122-TC-122-01-Openi-3985e-gged-and-stamps-last-opened-desktop/trace.zip

### TC-122-06 Engagement events are isolated per organisation

- Reason: An Org A admin asking GET /portal/engagement/<Org B project> gets 200 with an empty list, where the case expects 404. ProjectAccessService.canSeeProject (access/project-access.service.ts:42-44) answers true for any admin before it looks at the project, so assertProject never checks that the project belongs to the organisation; the list is empty only because PortalService.engagement filters by organizationId. No Org B event leaks. \| case-drift: 'Org A admin / Org B project' → two throwaway workspaces, each with an admin and a Riverside the client opened; 'Query portal_events' is read through GET /portal/engagement of each organisation (event ids are disjoint, and each list holds exactly its own organisation's events). Both organisations' events exist, so an absent foreign row means something.
- Evidence: test-results/artifacts/2c-row-122-TC-122-06-Engag-1b2ee-e-isolated-per-organisation-desktop/trace.zip

### TC-123-09 Wildcard and injection characters are treated literally

- Reason: The Docs group treats % and _ as wildcards: searching "0%" returns a document without a literal "0%" and "a_b" returns the document "aXb notes" (SearchService.searchDocs -> DocumentsService.list builds `%${q}%` from the raw query without escaping % and _). Tasks, Contacts, Companies, Chat and Comments escape correctly; no 500s, tables intact. \| case-drift: search needs at least 2 characters (GlobalSearch UI and SearchService both return nothing for 1), so the single-character queries of the case are adapted keeping the intent: "%" -> "0%" (must match only the literal "100% done") and "\" -> "0\" (a backslash after a character); the lone "%" and "\" are asserted to answer 200 with no groups.
- Evidence: test-results/artifacts/1b-row-123-TC-123-09-Wildc-b2cdc-cters-are-treated-literally-desktop/trace.zip

### TC-124-05 Non-http schemes are rejected so no javascript: anchor can be rendered

- Reason: POST /api/linked-files accepts javascript: and data: URLs and stores them; parseFileUrl keeps any scheme the URL constructor parses (provider 'link') and the task panel renders <a href={url}> for them. The case's observed-in-code warning is confirmed; expected 400 and nothing stored.
- Evidence: test-results/artifacts/5a-row-124-TC-124-05-Non-h-9e0a3-ript-anchor-can-be-rendered-desktop/trace.zip

### TC-124-08 Guest role cannot add, refresh or unlink

- Reason: The API refuses the guest (403 on add, refresh and unlink) and allows the read, but the task panel shows the guest '+ Link a file', ↻ and ×: no caller passes canEdit to <LinkedFiles> (TaskDetail.tsx:200 and the project, company, contact and doc pages), so it is always true. The case expects them hidden when the viewer cannot edit. \| case-drift: a throwaway workspace: guest 'Nadia' is a viewer on 'Riverside'; the task stands in for T-42, and the linked file is a Drive link added by the owner. Refresh is probed with a Drive link: a member's refresh answers 400 'Connect the provider…' (Drive is not connected), which proves the role gate passes, while the guest gets 403 first.
- Evidence: test-results/artifacts/5a-row-124-TC-124-08-Guest-role-cannot-add-refresh-or-unlink-desktop/trace.zip

### TC-124-10 Cross-organisation ids are rejected

- Reason: Step 4: POST /api/linked-files with entityType 'company' and org B's company id answers success and stores a row under org A pointing at org B's company id; the controller guards only 'task' and 'project' entities (linked-files.controller.ts guard()). The case expects 404; the case itself rates this P2. \| case-drift: org A and org B are two throwaway workspaces ('Rafi' is a member of A; 'Omar' owns B, with a task, a linked file and a company).
- Evidence: test-results/artifacts/5a-row-124-TC-124-10-Cross-organisation-ids-are-rejected-desktop/trace.zip

### TC-125-06 Guest and client roles cannot use the Trash

- Reason: The sidebar shows the Trash item to guests: Sidebar.tsx renders <NavLink to="/trash"> unconditionally (only the Settings section is role-gated), while the case expects it hidden for guest/client roles. The API itself is correct (403). \| case-drift: Orbit has no 'client' membership role (clients use token portal links); the client-role member of the case is a second guest (Kim).
- Evidence: test-results/artifacts/1b-row-125-TC-125-06-Guest-1a748--roles-cannot-use-the-Trash-desktop/trace.zip

### TC-127-01 Export reflects the filtered, searched and sorted set

- Reason: The exported file is NOT in the on-screen order: ExportCsvButton is fed `filtered` (the filter result in the list's own position order) and the Sort control is applied later, inside ListView/TableView, so with Sort = Due date the page shows the tasks sorted while the CSV keeps creation order. The case expects 'exactly N rows in the on-screen order'. Separately, the list page has no search box and no status filter, which the case's preconditions assume. \| case-drift: a throwaway workspace; 'Sajol' is the owner 'Sajol'. The task list page of this build has Priority, Assignee and Tag filters and a Sort control, but NO status filter and NO search box, so the case's 'status In progress + search home' cannot be set. The test uses the Priority filter (High) for the filter, and the Sort control (Due date) for the sort; seven tasks, so the filter changes the count (7 → 5) and the sort changes the order. The exported rows are compared with what the page shows.
- Evidence: test-results/artifacts/5a-row-127-TC-127-01-Expor-fcb8b-red-searched-and-sorted-set-desktop/trace.zip

### TC-127-07 Member exports only what they can see

- Reason: Time Tracking shows and exports other people's time to a member: the page calls GET /time/entries with no userId, and TimeService.list only restricts by user when a userId is given (resolveUser returns undefined for none), so Rafi, who is not on Harbour, receives the owner's Harbour entries (project name, task title, note) in the API response, on the page and in the CSV. The case expects 'his own entries only'. Rafi's task lists and the project overview ARE filtered by project access. \| case-drift: a throwaway workspace: owner 'Sakif', member 'Rafi' on 'Riverside' only, and a second project 'Harbour' that Rafi is not on. 'Open a shared list / Workspace view' is Riverside's list page plus the Workspace overview page (/overview); both exports are made by Rafi and the owner (positive control). The Time Tracking page lists the signed-in person's entries of the last 14 days; time is logged one day before the run.
- Evidence: test-results/artifacts/5a-row-127-TC-127-07-Member-exports-only-what-they-can-see-desktop/trace.zip

### TC-158-06 Drawn signature requires a PNG data URL and size limit

- Reason: The executed/public PDF does not show a drawn signature image: crm/pdf.ts has no image support and ContractsService.render (contracts.service.ts:486-491) prints only the text '(drawn signature on file)', so 'PDF shows the image' fails. The image is stored and shown on the public page and the contract page.; A 320,000-character PNG data URL answers 413 Payload Too Large, not 400 'Signature image is too large': the API sets no body-size option (main.ts / app.setup.ts have no json limit), so the framework's default JSON body limit (about 100 kB) stops the request before the zod schema (max 300,000) or validateSignature (contracts.service.ts:662) can answer. The same limit makes every drawn image above ~100 kB unusable although the product allows up to 300,000. \| case-drift: The over-limit message: the case itself notes that the zod max (300,000) also answers 400; the test asserts 400 and records the actual answer. 'Real small PNG' = the 1x1 PNG a canvas would export, sent through the API for a second signer (Lee) as the positive control; Kim then draws on the canvas with the mouse. Refused calls are read back as the admin: Kim's signer row stays unsigned.
- Evidence: test-results/artifacts/2c-row-158-TC-158-06-Drawn-1a5b3-PNG-data-URL-and-size-limit-desktop/trace.zip

### TC-159-09 Cross-tenant templates are isolated

- Reason: POST /crm/contracts with a templateId that belongs to another organisation answers 201 and builds the contract from the caller's own default template, where the case expects 400/404 'Template not found'. ContractsService.create (contracts.service.ts:255) looks the id up only among the caller's templates and silently falls back to the kind's default (then to any template) instead of refusing an unknown id. No Org A text reaches the new contract. \| case-drift: 'Org A / Mina admin of org B' → two throwaway workspaces; Mina is an admin added to the second. Step 3 is exactly as the case words it: the answer is 200 {removed:true}, 'ideally 404' is recorded as a T13 note, and the assertion is that Org A's row is untouched.
- Evidence: test-results/artifacts/2c-row-159-TC-159-09-Cross-tenant-templates-are-isolated-desktop/trace.zip

### TC-153-03 No rule chains: automated changes never fire other rules

- Reason: A manual move into a done-category status does not fire a 'A task moves to a status' rule: ActivityService/TasksService record that change as action 'completed' (tasks.service.ts verb), and AutomationsService.triggerOf maps 'completed' only to task_completed, so rule B (task_status_changed 'Done') never runs for a person's move to Done. The case expects 'a manual move to Done by a person still fires B'. The status trigger itself works (rule A fires on a manual move to In Review). \| case-drift: a throwaway workspace: owner 'Sakif' is the project lead, admin 'Sajol' builds the rule, member 'Rafi' acts on the task, guest 'Nadia' is the person assigned. Rules are created AFTER the two tasks so that task creation does not fire rule C. 'B never runs' cannot be told apart from 'B never fires at all' in this build (see the finding), so the non-vacuous chain check is rule D: A's move to Done writes a 'completed' row that D (task completed) WOULD match if chains were allowed. The case's 'activity_log.rule_id' is read as the rule shown on the task's activity rows.
- Evidence: test-results/artifacts/5a-row-153-TC-153-03-No-ru-659e8-nges-never-fire-other-rules-desktop/trace.zip

### TC-161-03 Expenses net of refunds, personal and rejected excluded; margin

- Reason: The pending (unapproved) 45 Travel expense is counted: Expenses 295.00, Net 705.00, Margin 70.5%, categories Software 250.00 (84.75%) and Travel 45.00 (15.25%), expenseCount 3 instead of 2. ReportsService.pnl() only excludes personal and rejected rows. The case itself notes this and says to log it. Personal (80), rejected (120) and the refund (-50) behave as specified. \| case-drift: a throwaway workspace: owner 'Sakif' enters the approved rows (an admin's expense is approved on entry); the pending 45 Travel and the rejected 120 are entered by member 'Rafi' (members' expenses wait for approval), the 120 is then rejected by the owner. Income 1,000 on cash basis (one invoice paid in September). Money prints with the symbol.
- Evidence: test-results/artifacts/4a-row-161-TC-161-03-Expen-c0827-nd-rejected-excluded-margin-desktop/trace.zip

