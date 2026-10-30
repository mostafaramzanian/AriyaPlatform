# Phase 7.8 - Realtime acceptance matrix (live, documented results only)

**Date:** 2026-10-27 | **Repo:** `E:\Ariya-Dev` | **Branch:** `ui-redesign`
**Rule of this document:** a row is called **accepted** only when a *live* run in this repo produced an evidence record whose verdict is a pass. Everything else is listed explicitly as automated-only or not proven. **No test was rerun for this table** - it is a map of existing evidence, and it exists because the audit-outbox question that gated platform-wide declaration is now closed (see `PHASE-7.7-AUDIT-OUTBOX-RESIDUE-FORENSICS.md`).
**Environment of every result below (no exceptions):** dev only - web `http://localhost:13000`, api `http://localhost:13001/api/v1`, `ariya-dev-*` containers, single pm2 `ariya-api` instance, tenant `tenant-test-1`. No production-like run is claimed anywhere in this table.

## 1. The transport contract these rows were tested against

`apps\web\src\components\providers\RealtimeProvider.tsx:53-67` is the whole surface:

| server event | channels invalidated |
|---|---|
| `notification.created` | `notifications`, `inbox` |
| `announcement.published` | `announcements`, `inbox` |
| `message.created` | `messaging`, `inbox` |
| `conversation.updated` | `messaging` |
| `request.created`, `request.status_changed`, `approval.pending`, `reminder.created` | `inbox` |
| `inventory.changed`, `cms.changed` | `shared` |

Unknown events touch nothing (`:56`, `:176`). A live run is accepted here only when the frame was received **and** the consuming view re-read and repainted (harness criteria, e.g. `apps\web\p76-attendance-realtime-live-e2e.mjs`).

## 2. ACCEPTED - live evidence exists

| module | event -> channel | surface proven live | harness | evidence (verdict as recorded) |
|---|---|---|---|---|
| HR attendance | `request.status_changed` -> `inbox` | `HrMyAttendanceView` (subject's own login, `adjust`) **and** `HrPersonnelTrafficReportView` (every holder of `hr.attendance.read`, subject with no login and no manager) | `hr-realtime-live-e2e.mjs` (7.1), `p76-attendance-realtime-live-e2e.mjs` (7.6) | `p76-live-p76-1793107484266.json` **LIVE E2E PASS**; `p76-live-p76-1793107360256.json` **LIVE E2E PASS**; 7.1 paths recorded in `PHASE-7-HR-REALTIME-CONSUMER-MATRIX.md` |
| HR mission | `request.created`, `request.status_changed` -> `inbox` | mission approval/team/self registers re-read on the frame | `phase74-mission-live-e2e.mjs` (7.4, re-run 7.5) | `p74-live-p74-mvqj4yc8.json` **LIVE E2E PASS**; `p74-live-p74-mvqo3v3e.json` **LIVE E2E PASS - STANDARD PRODUCT PATH** |
| Production BOM change | `request.status_changed` -> `inbox` | BOM-change detail/list registers | `production-bom-change-live-e2e.mjs` (7.2) | `p72-live-p72-mvqay6qi.json` `ok: true` (3 steps, control session recorded) |
| Commerce purchase | `request.status_changed` -> `inbox` | purchase detail + tasks registers | `phase73-purchase-live-e2e.mjs` (7.3) | `p73-live-p73-r6.json` `ok: true` (finished `2026-10-27T08:08:41Z`, with a `document` read-back block) |

Superseded attempts and their recorded reasons (kept for honesty, not counted as acceptance): `p74-live-p74-mvqnuxpk.json` FAILED (7.5 first attempt), `p74-live-p74-mvqim2t8/…mvqizbkx.json` FAILED, four `p74-live-*` INCOMPLETE, three `p74-live-*` BLOCKED (valid configuration not available); `p72-live-p72-mvqa4t55/mvqahbcp/mvqapuvz.json` failed (timeout, stubbed detail view, fetch failure) before `mvqay6qi`; `p73-live-p73-mvqd3oyw/r3/r4.json` failed before `r6`; `p76-live-p76-1793107138829.red-harness-filter-bug.json` FAILED and is named as a harness bug, not a product failure - the two later runs pass.

## 3. NOT accepted - no live evidence (listed explicitly, not implied)

| surface | subscribes where | backend publisher exists? | live run | test coverage that touches the hook |
|---|---|---|---|---|
| Financial check-request list | `components\financial\CheckRequestListView.tsx:74` (`inbox`) | yes - `modules\financial\check-request\check-request.service.ts:329` (`request.status_changed`) | **none** | **none** - `CheckRequestListView.spec.tsx` exists but never references `useRealtimeVersion`/`RealtimeProvider` |
| Inventory (7 views) | `InventoryCountsView.tsx:127`, `InventoryHomeView.tsx:209`, `InventoryItemsView.tsx:110`, `InventoryMovementsView.tsx:262`, `InventoryStockView.tsx:136`, `InventoryTransfersView.tsx:176`, `InventoryWarehousesView.tsx:135` (all `shared`) | not verified in this pass | **none** | **none** - six view specs exist, none references the hook |
| Core notifications / announcements / dashboard widgets / home metrics | `CoreNotificationBell.tsx:89`, `CoreAnnouncements.tsx:184`, `CoreDashboardWidgets.tsx:185`, `CoreDashboardActionWidgets.tsx:349`, `CoreHomeMetrics.tsx:57` | yes (`notification.created`, `announcement.published` - `announcement.service.ts:201`) | **none** | partial - `CoreAnnouncements.realtime.spec.tsx`, `RealtimeProvider.spec.tsx` (automated only) |
| Admin blog edit/list | `components\admin\BlogEditForm.tsx:81`, `BlogListView.tsx:83` (`shared`) | yes - `cms-realtime.ts:47` (`cms.changed`) | **none** | partial - `BlogEditForm.realtime.spec.tsx` (automated only) |
| HR leave team/approval/self | `HrLeaveTeamView.tsx:79`, `HrLeaveApprovalView.tsx:265` (`inbox`) | yes - `leave.service.ts:480/915`, `leave-approval.service.ts:436-446` | **none** | `hr-realtime.spec.tsx` (18 cases, automated only) |
| Messaging | `RealtimeProvider` maps `message.created`/`conversation.updated` -> `messaging`/`inbox` | yes - `messaging.service.ts:451, 491, 678, 746, 756, 776, 795` | **none** | **none** - no spec references the hook for messaging surfaces |
| Marketing blog live refresh | `components\marketing\BlogLiveRefresh.tsx` | separate mechanism (`revalidateBlog` via fetch, not the socket) | **none** | n/a - different transport, outside this table |
| HR attendance/mission rules not exercised live | - | - | **none** | manager rule (actor-filtered) and reconnect resync: automated only (`attendance-fanout.spec.ts`, `RealtimeProvider.spec.tsx`). Refinement of the 7.1 line "clockIn/clockOut LIVE E2E NOT RUN": the 7.6 run *did* drive a punch whose only reachable audience was rule 3 (permission holders), so `clockIn` -> register holders is now live-proven; `clockIn` -> subject's own login and `clockOut` remain unproven live. |

## 4. Limits of these results

- **Dev only, one tenant (`tenant-test-1`), one API instance.** Multi-instance fanout, cross-tenant isolation, and production transport health are not covered by any row above.
- Acceptance is **per surface**, not per module: e.g. HR attendance has two live-proven consumers and several unproven rules (above); HR mission is live-proven on the approval/team/self registers driven by the harness.
- The unproven rows are not "failures" - they are simply untested live. Two of them (financial, inventory) additionally have **no automated coverage of the subscription itself**, which is a gap in the test suite, not a runtime defect.
- The dev tenant's users were repeatedly created and deleted by the runs themselves (see 7.7 §6); that is why some of these runs' audit events are stuck, and it also means each accepted row's actor set is run-scoped.

## 5. Dependency on Phase 7.7 (why the two planes are not conflated)

- The realtime frames in §2 travel `service -> ConnectionRegistry.publishToUsers -> socket -> RealtimeProvider -> version bump -> view re-read`. The **audit outbox relays are not in that path**; they are a separate, per-context transactional-outbox → `AUDIT_PORT` path.
- The 9 stuck audit rows of 7.7 were produced by the *same* runs that passed the realtime tests above (their throwaway actors were deleted at teardown). So: realtime acceptance stands, and the audit residue is an audit-plane durability issue - not evidence against any row in §2.
- Concretely, Phase 7.6's punch is proven on both planes: frame delivered and repainted (evidence `p76-live-p76-1793107484266.json`), and its audit row exists in `core."AuditLog"` at `13:25:11.886Z` written synchronously through `HrAuditGateway` (7.7 §7).

## 6. Verdict of this matrix

- **Live-accepted (dev conditions):** HR attendance (2 consumers), HR mission, production BOM change, commerce purchase - 4 modules, each with a named passing evidence record.
- **Not accepted / not proven live:** financial check-request list, inventory (7 views), core notifications & announcements & dashboard widgets, admin blog, HR leave, messaging, marketing blog refresh, and the specific HR rules named in §3.
- **Therefore platform-wide realtime acceptance is NOT declared by this document.** What is declared is the subset above, each tied to the run that proved it, with the remainder explicit.

