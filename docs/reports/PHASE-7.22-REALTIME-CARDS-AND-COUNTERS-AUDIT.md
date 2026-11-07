# PHASE 7.22 — READ-ONLY AUDIT: DASHBOARD CARDS, BADGES AND COUNTERS

**Status: AUDIT ONLY — no source, test, migration, seed or configuration file was changed; no database, API write, publish, restart or lifecycle action occurred.**
Charter: the Phase 7.22 execution prompt (read-only dashboard cards, badges and counters realtime audit).
Repository `E:\Ariya-Dev` · branch `ui-redesign` · HEAD `6ebdb4cab95fe757caa791705449156e3ca13481` · captured `2026-10-28T18:14:45Z` (`21:44:45+03:30`).
Evidence: `docs/evidence/phase-7.22/cards-counters-inventory.json` (validated JSON, 69 indicator rows + 5 surfaces with no aggregate).

This report answers one question for every card, KPI tile, badge and counter on the platform: **is the number on screen still true after the event that changes it — and how do we know?** Where the code does not settle a runtime question the row says so; nothing is promoted to "live" without a persisted artifact.

---

## 1. Executive summary

**69 displayed aggregates were discovered and classified.** Primary categories only (each row has exactly one; secondary flags are recorded per row):

| category | count | share | meaning |
|---|---|---|---|
| **R1** live verified | **3** | 4.3 % | producer → frame → consumer refetch → repaint, with a persisted artifact |
| **R2** realtime wired, not live-verified | **21** | 30.4 % | code path traceable end to end, no live capture asserts this value |
| **P1** polling | **0** | 0 % | no counter's primary refresh is a timer (the bell polls, but its realtime path is live-proven) |
| **C1** client-derived / page-local | **9** | 13.0 % | arithmetic over a loaded page or a capped list |
| **S1** stale risk | **36** | 52.2 % | nothing subscribed, or no producer for a relevant transition |
| **U1** unknown | **0** | 0 % | — |

Five findings dominate everything else:

1. **The platform has one realtime layer, and it is thin.** `RealtimeProvider.tsx:56-67` is the only event→channel map (10 events), served by exactly **32** production `useRealtimeVersion(...)` call sites across 31 files (`inbox` 19, `shared` 9, `notifications` 3, `announcements` 1, `messaging` 0). No sidebar, rail or nav badge exists anywhere: the entire shell contributes exactly **one** live indicator, the header bell.
2. **Two of the ten mapped events have no producer at all.** `approval.pending` and `reminder.created` do not occur as a string anywhere under `apps/api/src`; reminders reach users as `notification.created`. The map overstates the reminder path and promises an approval event that never fires.
3. **Read-state is invisible to realtime.** Marking a notification, an announcement or a letter read publishes nothing (`notification.service.ts:179-215`, `announcement.service.ts:242-266`). Every unread counter is therefore stale for a read performed *elsewhere* until something unrelated happens. The bell is the only surface that self-heals, because it re-reads after its own mutations and also polls every 60 s.
4. **Four different "unread" numbers can sit on one screen.** The bell shows the true aggregate (display-capped at 99); the home hero tile reads the same aggregate; the communications-centre notifications chip counts at most **5** loaded rows; the announcements chips (hero tile *and* communications centre) count at most the **10** rows of page 1. Two of the four are not the number they look like.
5. **One module has no realtime producer whatsoever.** No `publishToUsers` call exists anywhere under `apps/api/src/modules/commerce`. Commerce home KPIs, the purchase register strip, the tasks inbox and two management cards are consequently `S1`: their consumers are wired to `inbox`, but nothing in commerce ever bumps it.

**Genuinely live** (artifact-backed): the bell badge and the notification list (7.20D), the noticeboard row set and its total (7.20D), the HR leave approval queue (7.20F), the inventory stock register row (7.20D), and — at surface level, per Phase 7.16's E1 artifacts — HR attendance, the HR mission queues, production BOM change and commerce purchase. Everything else, including eight of the nine reporting screens' summary strips, is **not** live-verified and, in 36 cases, is not even wired.

---

## 2. Scope and methodology

### 2.1 What was searched (mechanical, reproducible)

Read-only `Get-ChildItem`/`Select-String` over `apps/web/src` and `apps/api/src` (never `node_modules`, never `generated/`):

| # | query | what it settled |
|---|---|---|
| 1 | `RealtimeProvider` across `apps/web/src` | one provider, mounted once at `app/layout.tsx:113` |
| 2 | `useRealtimeVersion\(\s*'(\w+)'` (tests excluded) | **32** call sites — `inbox` 19, `shared` 9, `notifications` 3, `announcements` 1, `messaging` 0 |
| 3 | `EVENT_CHANNELS` | 2 hits, both in `RealtimeProvider.tsx` |
| 4 | `setInterval\|refetchInterval\|refetchOnWindowFocus\|refetchOnReconnect` | **one** poll in the whole app (`CoreNotificationBell.tsx:94`); `visibilitychange` = **0** hits — no focus/visibility refresh exists |
| 5 | the 10 event literals across `apps/api/src` | producers per event; `approval.pending` and `reminder.created` = **0** |
| 6 | `publishToUsers` across `apps/api/src` | every fan-out site; **none under `modules/commerce`** |
| 7 | `toPersianDigits(` / `toLocaleString('fa-IR')` per file | where numbers are actually painted (117 files — used to bound the inventory, never as a classifier) |
| 8 | `@Get(` on every controller, filtered to `count\|stats\|summary\|total\|inbox\|dashboard` | the server-aggregate surface: 20 routes |
| 9 | `unread-count`, `/summary`, `/stats`, `*/overview` across web | which component reads which aggregate |
| 10 | `EventSource\|@Sse` | a fourth transport: the public blog's SSE channel (`cms-public-events.ts:40`) |

### 2.2 How a row was classified

- **R1** — only when a persisted artifact records *that value* (bell badge `1 → 2`; noticeboard `5 → 6`) or *that surface's repaint* (HR leave queue; stock row `25 → 32`). Phase 7.16's `LIVE ACCEPTED` rows are cited for the surfaces they name but do **not** promote the KPI strips inside those screens.
- **R2** — the producer exists, the consumer's effect lists the channel version in its deps, and the endpoint it re-reads is the one that produced the value. No live capture.
- **C1** — the displayed value is `.filter(...).length`, `.length`, `.reduce(...)` or a ratio over a page the client already loaded.
- **S1** — either nothing subscribes to a channel that matters, or the transition that changes the number has **no producer at all**. A mechanism label, not a product verdict.
- **P1** — the autonomous refresh is a timer. Zero rows earned it as a primary category because the only timer (`POLL_INTERVAL_MS = 60_000`) sits on a row whose event path is live-proven; it is recorded as that row's secondary flag.
- **U1** — insufficient evidence. Zero rows.

A value can hold two states at once; the row's `category` is the primary one and `secondary` carries the rest. **A WebSocket consumer alone was never treated as realtime**: R2 requires a producer for the same event and a re-read of the same endpoint.

### 2.3 What this audit deliberately did not do

No browser, no socket capture, no test run, no database read, no `pm2` mutation, no schedule touch, no git mutation. Where a claim would need any of those, the row says `static-only` and the question is parked in §13 instead of being guessed.

---
## 3. Baseline and final Git state

| | value |
|---|---|
| workspace | `E:\Ariya-Dev` (the only tree touched) |
| branch | `ui-redesign` |
| HEAD | `6ebdb4cab95fe757caa791705449156e3ca13481` (`6ebdb4c`, 2026-10-20T21:46:54+03:30) |
| baseline `git status --porcelain` | **1023** entries — `0` staged, `263` modified, `4` deleted, `756` untracked |
| baseline captured | `2026-10-28T18:14:45Z`, **before** either artifact existed |

The baseline is identical to the figure Phase 7.21 step 5 left behind (1023), so this phase inherited an untouched working tree. The 263 modified / 4 deleted / 756 untracked entries are pre-existing work in progress; **none of them was produced, touched or reverted here**. The final capture, and the exact delta this phase introduced, are in §14.

No `checkout`, `reset`, `clean`, `stash`, `add`, `commit` or `push` was issued at any point. The seven registered worktrees (`E:/Ariya-Dev` plus six `cline/*` trees) were listed once for orientation and never entered.

---

## 4. Inventory coverage and exclusions

### 4.1 Coverage

| module group | indicators | pages covered |
|---|---|---|
| core / shell | 19 | `/admin` (hero strip, action centre, communications centre), header bell, `/admin/notifications`, `/admin/announcements`, `/admin/messages`, `/admin/directory` |
| HR | 10 | `/admin/hr`, `/admin/hr/employees`, `/admin/hr/positions`, `/admin/hr/organization`, `/admin/hr/leave/approvals` |
| commerce | 6 | `/admin/commerce`, `/admin/commerce/purchases`, `/admin/commerce/purchases/[id]`, `/admin/commerce/tasks` |
| inventory | 7 | `/admin/inventory` + all six registers |
| production | 3 | `/admin/production`, `/admin/production/changes` |
| financial | 2 | `/admin/financial/check-requests` (+detail) |
| correspondence | 5 | cartable, sent, drafts, archive, search |
| reporting | 9 | all nine list reports |
| KPI | 2 | `/admin/kpis`, `/admin/kpis/[key]` |
| management | 6 | `/admin/management` (all six cards) |
| **total** | **69** | 30+ pages |

### 4.2 Surfaces examined that render **no** aggregate (recorded so "not covered" is not confused with "not found")

| surface | finding | evidence |
|---|---|---|
| sidebar / navigation rail | **no** badge, count or pending chip anywhere; `core-nav.ts` has no badge field | `Select-String badge\|count\|unread\|pending` over `CoreSidebar.tsx` = 0 hits |
| `/admin/calendar` | the "upcoming" panel renders rows; the only number is each reminder's own date | `CoreCalendarView.tsx:579-600` |
| `/admin/support`, `/admin/surveys` | page indicators and a per-row `questionCount`; no aggregate | `CoreSupportView.tsx:354`, `CoreSurveysView.tsx:278` |
| `/admin/blog`, blog editor, public blog | lists and forms, no counter — but all three **are** realtime-wired (`cms.changed` → `shared`; the public site has its own SSE channel) | `BlogListView.tsx:83`, `BlogEditForm.tsx:81`, `BlogLiveRefresh.tsx:21` |
| `/admin/modules`, `/admin/observability` | operational surfaces: categorical health badges, a paged telemetry table | `CoreModulesView.tsx:101`, `CoreObservabilityView.tsx:115` |

### 4.3 Explicit exclusions

- **Marketing site** — no authenticated aggregate.
- **Forms and wizards** (`CoreTicketCreateView`, `CheckRequestWizard`, `CommercePurchaseLinesEditor`, `ComposerBody`, `CoreSurveyEditorView`) — the numbers they render are form state, not persisted aggregates.
- **Row-level record fields** (amounts, day counts, step positions, `attachmentCount`, `questionCount`) — server-projected fields of one row, not aggregates over persisted state.
- **Observability / time-series UI** — ops plane, outside the business-counter mandate.

### 4.4 A note on granularity

Repetitive strips are one row per *strip* with their constituent figures enumerated in `metric` (nine reporting views, six non-stock inventory registers). Enumerating each figure in those strips separately would add roughly 25 rows and change **no** classification, because every figure in a strip shares one endpoint, one channel subscription and one failure mode. This is disclosed rather than hidden; a stricter per-figure enumeration is a mechanical follow-up, not a new finding.

---

## 5. Full cards / counters matrix

All 69 rows, split into two reading views over the same IDs. **5.1** is the mechanics (where the number comes from and who re-reads it); **5.2** is the verdict (coverage, staleness, category, gap). The machine-readable row in `docs/evidence/phase-7.22/cards-counters-inventory.json` carries every field for the same ID, including `evidence` level, `fix` and `owner` decision.

Legend: `Cat` = primary category; `(sec)` = secondary categories; `S:` = source; `C:` = calculation; `P:` = producer; `X:` = consumer.

### 5.1 Mechanics — metric, source, calculation, scope, producer, channel and consumer

| ID | Module / page | Component | Metric | Source | Calculation | Scope | Server producer | Channel -> consumer |
|---|---|---|---|---|---|---|---|---|
| C-722-001 | core / /admin | CoreHomeMetrics | نامه‌های خوانده‌نشده | `GET /correspondence/inbox/unread-count` | server count | caller cartable | none for cartable read-state; a letter also creates a notification (correspondence.service.ts:1173 -> notification.service.ts:257) | inbox -> CoreHomeMetrics.tsx:57,74,82 |
| C-722-002 | core / /admin | CoreHomeMetrics | نیازمند اقدام | `GET /home/inbox` | client sum of (pendingCount ?? unreadCount ?? 0) over sources | 7 action sources | HR leave/mission, financial, messaging, notifications; COMMERCE_APPROVAL has none | inbox -> CoreHomeMetrics.tsx:83-88 |
| C-722-003 | core / /admin | CoreHomeMetrics | اعلان‌های خوانده‌نشده | `GET /notifications/unread-count` | server count (notification.count where readAt null) | caller only | notification.service.ts:257 | inbox (this tile) -> CoreHomeMetrics.tsx:57,76,89-90 |
| C-722-004 | core / /admin | CoreHomeMetrics | اطلاعیه‌های خوانده‌نشده | `GET /announcements?page=1&pageSize=10` | client filter over page 1 (10 rows): items.filter(a => !a.readAt).length | newest 10 visible published items | announcement.service.ts:201, guarded by recipients.length > 0 (GROUPS => empty) | inbox (this tile); the noticeboard listens to announcements -> CoreHomeMetrics.tsx:77,91-94 |
| C-722-005 | core / /admin | CoreHomeMetrics | یادآور‌های پیش رو | `GET /calendar/reminders/upcoming?limit=5` | client list length, capped at 5 | next 5 reminders | reminder-dispatcher.service.ts:141 emits notification.created, never reminder.created | inbox -> CoreHomeMetrics.tsx:78,95-96 |
| C-722-006 | core / every page (header) | CoreNotificationBell | bell unread badge, display capped at 99+ | `GET /notifications/unread-count` | server count; formatUnreadBadge caps display (notifications-api.ts:104-109) | caller only | notification.service.ts:257 | notifications -> CoreNotificationBell.tsx:78-98,189,217-224 |
| C-722-007 | core / /admin/notifications | CoreNotificationsView | header unread count («N خوانده‌نشده») | `GET /notifications/unread-count` | server count | caller only | notification.service.ts:257 | notifications -> CoreNotificationsView.tsx:84,91-93,206-207 |
| C-722-008 | core / /admin (dashboard) | CommunicationsCenter + AnnouncementsBody | tab chip: announcements unread | `GET /announcements?page=1&pageSize=10 (reported upward)` | client filter over the loaded page | newest 10 | as C-722-004 | announcements -> CoreCommunicationsCenter.tsx:53-57,71-95; CoreAnnouncements.tsx:194-196 |
| C-722-009 | core / /admin (dashboard) | NotificationsBody | tab chip: notifications unread | `GET /notifications?limit=5` | client filter over the 5 loaded rows | newest 5 | notification.service.ts:257 | notifications -> CoreCommunicationsCenter.tsx:71-95; CoreDashboardWidgets.tsx:194-196,202 |
| C-722-010 | core / /admin (dashboard) | RemindersWidget | widget badge «N مورد پیش رو» | `GET /calendar/reminders/upcoming?limit=5` | client list length, capped at 5 | next 5 | none of its own | none (this widget subscribes to nothing) -> CoreDashboardWidgets.tsx:248,258-274 |
| C-722-011 | core / /admin (dashboard) | ActionCenterWidget / AttentionBody | «کل موارد باز» header chip | `GET /home/inbox` | client sum of (pendingCount ?? unreadCount ?? 0) | 7 action sources | as C-722-002 | inbox -> CoreDashboardActionWidgets.tsx:344-375,743-752 |
| C-722-012 | core / /admin (dashboard) | ActionCenterWidget | tab chip: attention (same total) | `reported upward from AttentionBody` | client sum, same as C-722-011 | 7 sources | as C-722-002 | inbox -> CoreDashboardActionWidgets.tsx:726-730,757-786,792 |
| C-722-013 | core / /admin (dashboard) | ActionCenterWidget / MyRequestsBody | tab chip: «کار‌های من» | `GET /hr/leave-requests/me + GET /hr/missions/me` | client filter (status PENDING / SUBMITTED\|IN_APPROVAL) over pageSize 20 | first 20 of each | leave.service.ts:480, mission.service.ts:798 (request.created) | none (MyRequestsBody subscribes to nothing) -> CoreDashboardActionWidgets.tsx:63,463-471,592-621 |
| C-722-014 | core / /admin (dashboard) | ActionCenterWidget / TeamApprovalsBody | tab chip: «تأیید‌های تیم» | `GET /hr/leave-requests/approvals/pending + GET /hr/missions/approvals/pending` | client length of two complete arrays | the caller's routed steps | leave-approval.service.ts:446, mission-approval.service.ts:445 | none (TeamApprovalsBody subscribes to nothing) -> CoreDashboardActionWidgets.tsx:636-651,792-794 |
| C-722-015 | core / /admin (dashboard) | ActionCenterWidget / RequestSection | per-list badge «N در انتظار» | `the rows already loaded by its parent section` | client list length of the visible rows | that section's own rows | as the parent section | as the parent section -> CoreDashboardActionWidgets.tsx:497-517 |
| C-722-016 | core / /admin/messages | CoreMessagesView | per-conversation unread badge in the rail | `GET /conversations (unreadCount per row) + MessagingSocket frames` | server per-conversation count; local zeroing on open (:231) | caller's conversations | messaging.service.ts:678 (message.created), :746 (message.read, socket-only) | messaging (0 RealtimeProvider consumers) / the page's own MessagingSocket -> CoreMessagesView.tsx:173,231,357 |
| C-722-017 | core / /admin (messages, home) | messaging-api / home inbox MESSAGE source | messaging unread aggregate | `GET /conversations/unread-count (server: counts over memberships)` | server aggregate | caller's membership | messaging.service.ts:678 | inbox (only through /home/inbox) -> no component calls fetchUnreadCount; core-inbox.sources.ts:20 uses the server method |
| C-722-018 | core / /admin/announcements | CoreAnnouncements | «N اطلاعیه فعال» (page total) | `GET /announcements (server `total` for the same query)` | server total | visible published announcements, tenant+audience scoped | announcement.service.ts:201 | announcements -> CoreAnnouncements.tsx:184-190,210 |
| C-722-019 | core / /admin/directory | CoreDirectoryView | «N همکار در این صفحه» | `GET /users/directory (cursor page)` | client list length | the current page — and the label says so | n/a (no aggregate claimed) | none -> CoreDirectoryView.tsx:286 |
| C-722-020 | hr / /admin/hr | HrDashboardView | KPI: کارکنان کل | `GET /hr/organization/summary` | server count | tenant | none (HR employee changes emit nothing) | none (HrDashboardView subscribes to nothing) -> HrDashboardView.tsx:220,286,298-309 |
| C-722-021 | hr / /admin/hr | HrDashboardView | KPI: واحد‌های سازمانی | `GET /hr/organization/summary` | server count | tenant | none | none -> HrDashboardView.tsx:220,310-320 |
| C-722-022 | hr / /admin/hr | HrDashboardView | KPI: واحد‌های فعال | `GET /hr/organization/summary` | server count | tenant | none | none -> HrDashboardView.tsx:220,321-331 |
| C-722-023 | hr / /admin/hr | HrDashboardView | KPI: سمت‌های فعال | `GET /hr/organization/summary` | server count | tenant | none | none -> HrDashboardView.tsx:220,332-342 |
| C-722-024 | hr / /admin/hr | HrDashboardView | KPI: حضور و غیاب (window %) | `GET /hr/attendance?from..to&pageSize=100` | client count of present rows / active employees | today-window, first 100 attendance rows | attendance.service.ts:340/383/452 (request.status_changed) | none -> HrDashboardView.tsx:223,253-255,287-288,343-353 |
| C-722-025 | hr / /admin/hr | HrDashboardView | KPI: کارتابل درخواست‌ها | `GET /hr/leave-requests?status=PENDING&pageSize=1 (server total) + GET /hr/missions/approvals/pending (array length)` | mixed: server total for leave, client array length for missions | tenant leave PENDING + caller's mission queue | leave.service.ts:480, mission-approval.service.ts:445 | none -> HrDashboardView.tsx:222-224,296,354-364 |
| C-722-026 | hr / /admin/hr/employees | HrEmployeesView | summary strip (linked/missing accounts, without assignment, hired 90d) | `GET /hr/employees/summary` | server counts | tenant | none | none (HrEmployeesView subscribes to nothing) -> HrEmployeesView.tsx:1998 |
| C-722-027 | hr / /admin/hr/positions | HrPositionsView | summary strip | `GET /hr/positions/summary` | server counts | tenant | none | none -> HrPositionsView.tsx:483 |
| C-722-028 | hr / /admin/hr/organization | HrOrganizationView | summary strip | `GET /hr/organization/summary` | server counts | tenant | none | none -> HrOrganizationView.tsx:796 |
| C-722-029 | hr / /admin/hr/leave/approvals | HrLeaveApprovalView | queue rows and step counters («مرحله N از M») | `GET /hr/leave-requests/approvals/pending` | server array; per-row step positions are server fields | steps routed to the caller | leave-approval.service.ts:446 (request.status_changed), leave.service.ts:480 | inbox -> HrLeaveApprovalView.tsx:265 |
| C-722-030 | commerce / /admin/commerce | CommerceHomeView | KPI strip (all / submitted / in-circulation / month spend) | `GET /commerce/purchase-documents/summary` | server aggregation | tenant, current Jalali month for spend | none (commerce has no realtime publisher anywhere) | none (CommerceHomeView subscribes to nothing) -> CommerceHomeView.tsx:114,238-259,309-354 |
| C-722-031 | commerce / /admin/commerce | CommerceHomeView | KPI: my drafts | `GET /commerce/purchase-documents?status=DRAFT&requesterId=me (server total)` | server total (renders null, never 0, when the user id is unknown) | requester-scoped | none | none -> CommerceHomeView.tsx:59,309-332 |
| C-722-032 | commerce / /admin/commerce/purchases | CommercePurchaseListView | stat strip (statusCounts, inCirculationTotal) | `GET /commerce/purchase-documents/summary` | server aggregation | tenant | none | none (the register subscribes to nothing) -> CommercePurchaseListView.tsx:58,110-259 |
| C-722-033 | commerce / /admin/commerce/purchases | CommercePurchaseListView | footer total / pager («N سند») | `GET /commerce/purchase-documents (server total)` | server total | current filter | none | none -> CommercePurchaseListView.tsx (footer) |
| C-722-034 | commerce / /admin/commerce/tasks | CommerceTasksView | pending-decisions total | `GET /commerce/pending-decisions (server total)` | server total | caller's inbox, tenant-scoped | none (no commerce publisher) | inbox (wired, but nothing emits for commerce) -> CommerceTasksView.tsx:143 |
| C-722-035 | commerce / /admin/commerce/purchases/[id] | CommercePurchaseDetailView | document totals, line counts, approval counters | `GET /commerce/purchase-documents/:id` | server fields | one document | none | inbox -> CommercePurchaseDetailView.tsx:257 |
| C-722-036 | inventory / /admin/inventory | InventoryHomeView | 4 KPI cards (warehouses, items, occupied cells, drifted cells) + shares | `GET /inventory/stats` | server aggregates; percentages derived from server fields | tenant | inventory-realtime.ts:43 — audience = every inventory.read holder in the tenant, no actor exclusion | shared -> InventoryHomeView.tsx:209,325-409 |
| C-722-037 | inventory / /admin/inventory/stock | InventoryStockView | 4 KPI cards (items total/registered today, available, reserved, shortage) | `GET /inventory/stock/overview (same filters as the table)` | server aggregates | current warehouse/search predicate | inventory-realtime.ts:43 | shared -> InventoryStockView.tsx:136,208-224,481-540 |
| C-722-038 | inventory / /admin/inventory/movements | InventoryMovementsView | today pulse strip + ledger Σ | `GET /inventory/stock/movements/overview` | server aggregates | today, unfiltered by the table's filters | inventory-realtime.ts:43 | shared -> InventoryMovementsView.tsx:262,343-353 |
| C-722-039 | inventory / /admin/inventory/transfers | InventoryTransfersView | transfer KPI strip | `GET /inventory/stock/transfers/overview` | server aggregates | tenant | inventory-realtime.ts:43 | shared -> InventoryTransfersView.tsx:176,758 |
| C-722-040 | inventory / /admin/inventory/warehouses | InventoryWarehousesView | warehouse KPI strip (active %, locations, last audit) | `GET /inventory/warehouses/overview` | server aggregates; percentages derived | tenant | inventory-realtime.ts:43 | shared -> InventoryWarehousesView.tsx:135,360-438 |
| C-722-041 | inventory / /admin/inventory/counts | InventoryCountsView | count-session KPI strip (sessions, accuracy %, variance, last posted) | `GET /inventory/stock/stock-counts/overview` | server aggregates | tenant | inventory-realtime.ts:43 | shared -> InventoryCountsView.tsx:127,186-196,374-460 |
| C-722-042 | inventory / /admin/inventory/items | InventoryItemsView | item KPI strip | `GET /inventory/items/overview` | server aggregates | tenant | inventory-realtime.ts:43 | shared -> InventoryItemsView.tsx:110 |
| C-722-043 | production / /admin/production | ProductionBomListView | BOM register KPI strip | `GET /production/boms/summary` | server aggregates | tenant | bom.service.ts:676 (request.status_changed); bom-change.service.ts:841 | inbox -> ProductionBomListView.tsx:154 |
| C-722-044 | production / /admin/production | ProductionBomListView | BOM status pills (per-status counts) | `GET /production/boms/summary (statusCounts)` | server aggregates | unfiltered register | as C-722-043 | inbox -> ProductionBomListView.tsx:67,154 |
| C-722-045 | production / /admin/production/changes | ProductionBomChangeListView | change-request KPI strip + status pills | `GET /production/bom-change-requests/summary` | server aggregates | unfiltered register | bom-change.service.ts:841 (request.status_changed) | inbox -> ProductionBomChangeListView.tsx:131 |
| C-722-046 | financial / /admin/financial/check-requests | CheckRequestListView | status filter counts / footer total | `GET /financial/check-requests (server total)` | server total per filter | tenant | check-request.service.ts:329 (request.status_changed) | inbox -> CheckRequestListView.tsx:74 |
| C-722-047 | financial / /admin/financial/check-requests/[id] | CheckRequestDetailView | document header totals / timeline step counters | `GET /financial/check-requests/:id` | server fields | one request | check-request.service.ts:329 | inbox -> (detail view; no useRealtimeVersion) |
| C-722-048 | correspondence / /admin/correspondence | CorrInboxView | cartable KPI strip (total / unread / referrals) | `GET /correspondence/cartable/summary` | server aggregation, actor-scoped | caller's cartable | a letter addressed to the caller creates a notification (correspondence.service.ts:1173) which emits notification.created | none (CorrInboxView subscribes to nothing) -> CorrInboxView.tsx:22,77,151-152 |
| C-722-049 | correspondence / /admin/correspondence/sent | CorrSentView | sent KPI strip | `GET /correspondence/sent/summary` | server aggregation, sender-scoped | caller's sent items | as C-722-048 | none -> CorrSentView.tsx:79 |
| C-722-050 | correspondence / /admin/correspondence/drafts | CorrDraftsView | drafts KPI strip | `GET /correspondence/drafts/summary` | server aggregation, sender-scoped | caller's drafts | as C-722-048 | none -> CorrDraftsView.tsx:78 |
| C-722-051 | correspondence / /admin/correspondence/archive | CorrArchiveView | archive KPI strip + per-folder counts | `GET /correspondence/archive/summary` | server aggregation, caller-scoped | caller's archive | as C-722-048 | none -> CorrArchiveView.tsx:73 |
| C-722-052 | correspondence / /admin/correspondence/search | CorrSearchView | search result-stat banner | `GET /correspondence/search/stats` | server aggregation for the current query | one query | n/a (query-scoped) | none -> CorrSearchView.tsx:154 |
| C-722-053 | reporting / /admin/reporting | ReportingView (check-request report) | summary strip + summary chart (per-status buckets) | `GET /reporting/check-requests (server summary)` | server aggregation | tenant + applied filters | check-request.service.ts:329 | none (report views subscribe to nothing) -> ReportingView.tsx:83,357; ReportSummaryChart.tsx:31 |
| C-722-054 | reporting / /admin/reporting/purchase-requests | PurchaseReportView | summary strip + summary chart | `GET /reporting/purchase-requests` | server aggregation | tenant + filters | none (commerce has no publisher) | none -> PurchaseReportView.tsx:84,364 |
| C-722-055 | reporting / /admin/reporting/production | ProductionReportView | summary strip + summary chart | `GET /reporting/production` | server aggregation | tenant + filters | bom.service.ts:676 | none -> ProductionReportView.tsx:83,360 |
| C-722-056 | reporting / /admin/reporting/production/bom-change-requests | ProductionBomChangeReportView | summary strip + summary chart | `GET /reporting/production/bom-change-requests` | server aggregation | tenant + filters | bom-change.service.ts:841 | none -> ProductionBomChangeReportView.tsx:93,476 |
| C-722-057 | reporting / /admin/reporting/commerce/receiving | ReceivingReportView | summary strip + summary chart | `GET /reporting/receiving` | server aggregation | tenant + filters | none | none -> ReceivingReportView.tsx:63,380 |
| C-722-058 | reporting / /admin/reporting/commerce/payment-history | PaymentHistoryReportView | summary strip + summary chart | `GET /reporting/payment-history` | server aggregation | tenant + filters | none | none -> PaymentHistoryReportView.tsx:50,384 |
| C-722-059 | reporting / /admin/reporting/commerce/return-lifecycle | ReturnLifecycleReportView | summary strip + summary chart | `GET /reporting/return-lifecycle` | server aggregation | tenant + filters | none | none -> ReturnLifecycleReportView.tsx:64,390 |
| C-722-060 | reporting / /admin/reporting/hr/leave-requests | HrLeaveReportView | summary strip + summary chart | `GET /reporting/hr/leave-requests` | server aggregation | tenant + filters | leave.service.ts:480, leave-approval.service.ts:446 | none -> HrLeaveReportView.tsx:64,370 |
| C-722-061 | reporting / /admin/reporting/hr/personnel-traffic | HrPersonnelTrafficReportView | summary strip + summary chart | `GET /reporting/hr/personnel-traffic` | server aggregation | tenant + filters | attendance.service.ts:340/383/452 | inbox -> HrPersonnelTrafficReportView.tsx:158 |
| C-722-062 | kpi / /admin/kpis | KpiListView | one card per KPI (value + data-readiness) | `GET /kpis (server KPI runtime, one Jalali month)` | server value; NOT_AVAILABLE renders an em dash, never 0 | approved KPI definitions the caller may read | n/a (monthly aggregate) | none -> KpiListView.tsx:60,385 |
| C-722-063 | kpi / /admin/kpis/[key] | KpiDetailView | value, comparison, trend points | `GET /kpis/:technicalKey` | server values; trend series server-side | one KPI, one month | n/a | none -> KpiDetailView.tsx:34,404; KpiTrendChart.tsx:62 |
| C-722-064 | management / /admin/management | ManagementDashboardView / KpiStripCard | KPI strip (one tile per KPI) | `GET /kpis` | server value + server comparison | current Jalali month | n/a | none (this dashboard subscribes to nothing) -> ManagementDashboardView.tsx:307-333 |
| C-722-065 | management / /admin/management | ManagementDashboardView / CommerceQueueCard | «در انتظار تصمیم بازرگانی» count | `GET /commerce/pending-decisions?pageSize=1 (server total)` | server total | caller's inbox | none (no commerce publisher) | none -> ManagementDashboardView.tsx:382-402 |
| C-722-066 | management / /admin/management | ManagementDashboardView / MissionQueueCard | «در انتظار تأیید مأموریت» count | `GET /hr/missions/approvals/pending (array length)` | client array length | caller's queue | mission.service.ts:798, mission-approval.service.ts:445 | none -> ManagementDashboardView.tsx:402-423 |
| C-722-067 | management / /admin/management | ManagementDashboardView / FinancialDistributionCard | check-request status distribution | `GET /reporting/check-requests?pageSize=1 (server summary)` | server buckets | tenant | check-request.service.ts:329 | none -> ManagementDashboardView.tsx:423-444 |
| C-722-068 | management / /admin/management | ManagementDashboardView / CommerceDistributionCard | purchase-document status distribution | `GET /reporting/purchase-requests?pageSize=1` | server buckets | tenant | none | none -> ManagementDashboardView.tsx:444-465 |
| C-722-069 | management / /admin/management | ManagementDashboardView / ProductionDistributionCard | BOM status distribution | `GET /reporting/production?pageSize=1` | server buckets | tenant | bom.service.ts:676 | none -> ManagementDashboardView.tsx:465-490 |

### 5.2 Verdict — refresh mechanism, coverage, reconnect, staleness, evidence, category and gap

| ID | Refresh | Trigger coverage | Reconnect | Stale | Evidence level | Cat (sec) | Gap | Recommendation / owner |
|---|---|---|---|---|---|---|---|---|
| C-722-001 | realtime only | create indirect; read/archive none | yes (:214) | medium | static-only | **R2** (S1) | marking a letter read publishes nothing | publish read-state or poll — none |
| C-722-002 | realtime only | 1 of 7 sources has no producer; aggregate mixes pending and unread | yes | high | static-only | **R2** (S1) | one number summed over seven different metrics | per-source tiles or a commerce publisher — D-722-1 |
| C-722-003 | realtime only | create yes; read-state no | yes | low | static-only | **R2** | listens on inbox, not notifications; holds today only because the map bumps both | none required — none |
| C-722-004 | realtime only | ALL/USERS publish yes; GROUPS publish never; mark-read never | yes | high | static-only | **C1** (S1) | page-local arithmetic with a 10-row ceiling, plus a GROUPS producer gap, plus no read-state event | server-side unread aggregate, or a declared page-window semantic — D-722-2 |
| C-722-005 | realtime only | a fired reminder arrives as notification.created | yes | medium | static-only | **C1** (S1) | cannot express more than five | expose the server total — D-722-3 |
| C-722-006 | realtime + 60s poll (POLL_INTERVAL_MS :45) | create yes (live-proven); read-state no, but the bell refetches after its own reads (:167,:181) | yes | low | live-e2e -> docs/evidence/phase-7.20d/notifications.json (badge 1 -> 2, frame notification.created 08:05:23.120Z, no reload) | **R1** (P1, S1) | a second open surface learns about a read only via the 60s poll | publish read-state — D-722-4 |
| C-722-007 | realtime only (no poll here) | create yes; a read elsewhere no | yes | medium | static-only | **R2** (S1) | the same identity reading a notification in another tab never invalidates this page | read-state event, or the bell's poll — D-722-4 |
| C-722-008 | realtime | as C-722-004 | yes | high | static-only | **C1** (S1) | same defect class as C-722-004 on a second surface | share one aggregate — D-722-2 |
| C-722-009 | realtime | create yes | yes | high | static-only | **C1** (S1) | shows at most 5 while the bell shows the true count: two numbers for one fact on one screen | read /notifications/unread-count here (already authorised) — D-722-5 |
| C-722-010 | none | none | no | high | static-only | **C1** (S1) | a dashboard card with no invalidation at all and a hard 5 ceiling | subscribe to a channel and expose the total — D-722-3 |
| C-722-011 | realtime | as C-722-002 | yes | high | static-only | **R2** (S1) | the same mixed aggregate as the hero tile, shown a second time | share one derivation with C-722-002 — D-722-1 |
| C-722-012 | realtime | as C-722-002 | yes | high | static-only | **R2** (S1) | third rendering of one mixed number | single source of truth — D-722-1 |
| C-722-013 | none | none | no | high | static-only | **C1** (S1) | no invalidation at all AND a 20-row page window: a 21st pending request is invisible | subscribe to inbox; ask the server to count — D-722-6 |
| C-722-014 | none | none | no | high | static-only | **C1** (S1) | exact arithmetic over a server array, but the card never re-reads it while open | subscribe to inbox (the queue pages already do) — D-722-6 |
| C-722-015 | as the parent section | as the parent section | as the parent section | high | static-only | **C1** | a count that labels the list, so it is accurate for what is shown but not for what exists | none beyond the parent fix — none |
| C-722-016 | own WebSocket | new message yes; read on another device no (message.read is socket-local) | socket re-subscribe (messaging-socket.ts) | medium | static-only (7.20B/7.20C proved the messaging lane live, not this badge) | **R2** (S1) | `message.created` also bumps `inbox`, so a chat message refreshes 19 non-messaging registers | drop inbox from the message.created mapping, or justify it — D-722-7 |
| C-722-017 | as C-722-002 | as C-722-002 | yes | medium | static-only | **R2** | a real aggregate endpoint whose only consumer is the home inbox: no surface shows it as a badge | none, or surface it — none |
| C-722-018 | realtime | publish yes (ALL/USERS); GROUPS no; archive produces no frame | yes | medium | live-e2e -> docs/evidence/phase-7.20d/announcements.json (admin rows 5 -> 6 with frame, no reload) | **R1** (S1) | archive/read transitions emit nothing, so the total survives an archive until the next publish | emit on archive too — D-722-8 |
| C-722-019 | none | n/a | no | low | static-only | **C1** | none: the wording is honest, which is the counter-example the other C1 rows should follow | none — none |
| C-722-020 | none | none | no | high | static-only | **S1** | the HR landing page is a static snapshot: no channel, no poll, no focus refresh | subscribe to inbox (or a dedicated hr channel) — D-722-9 |
| C-722-021 | none | none | no | high | static-only | **S1** | as C-722-020 | as C-722-020 — D-722-9 |
| C-722-022 | none | none | no | high | static-only | **S1** | as C-722-020 | as C-722-020 — D-722-9 |
| C-722-023 | none | none | no | high | static-only | **S1** | as C-722-020 | as C-722-020 — D-722-9 |
| C-722-024 | none | none | no | high | static-only | **S1** (C1) | a percentage computed over a page-capped array, on a card that never refreshes | server-side attendance aggregate + channel subscription — D-722-9 |
| C-722-025 | none | none | no | high | static-only | **S1** (C1) | two different count semantics summed into one card, and no invalidation | one server-side counter + subscription — D-722-9 |
| C-722-026 | none | none | no | high | static-only | **S1** | the directory's own KPI strip never refreshes when an employee is created or linked | subscribe to a channel — D-722-9 |
| C-722-027 | none | none | no | high | static-only | **S1** | as C-722-026 | as C-722-026 — D-722-9 |
| C-722-028 | none | none | no | high | static-only | **S1** | as C-722-026 | as C-722-026 — D-722-9 |
| C-722-029 | realtime | submit/decide/withdraw yes (both producers publish) | yes | low | live-e2e -> docs/reports/PHASE-7.20F-CHECK-REQUEST-HR-LEAVE-UNBLOCK-AND-E2E.md (observer before/after screenshots 04 and 06) | **R1** | the queue is live; the *count* of steps is not a displayed aggregate beyond each row | none — none |
| C-722-030 | none | none | no | high | static-only | **S1** | a whole module whose KPIs cannot move without a manual reload, because no commerce route publishes a frame | publish commerce document/approval transitions (this also fixes C-722-034) — D-722-1 |
| C-722-031 | none | none | no | high | static-only | **S1** | as C-722-030 | as C-722-030 — D-722-1 |
| C-722-032 | none | none | no | high | static-only | **S1** | the register's own numbers are correct at load and never again | as C-722-030 — D-722-1 |
| C-722-033 | none | none | no | high | static-only | **S1** | the filter result is a snapshot; a new document does not appear | as C-722-030 — D-722-1 |
| C-722-034 | realtime (never fires for this data) | none: no commerce event exists | yes | high | static-only | **S1** (R2) | the classic wired-but-unfed case: the consumer is correct, the producer does not exist, so only an unrelated frame refreshes it | publish commerce approval/step transitions — D-722-1 |
| C-722-035 | realtime (inbox) | only via unrelated inbox frames | yes | medium | static-only (7.16 accepted the commerce purchase lane live; this detail surface was not the subject) | **R2** (S1) | as C-722-034 | as C-722-034 — D-722-1 |
| C-722-036 | realtime | receipts/issues/adjustments/counts/transfers all emit | yes | low | static-only for these digits (7.20D verified the stock register live) | **R2** | none structural; the only question is audience completeness (a reader without inventory.read sees nothing anyway) | none — none |
| C-722-037 | realtime | as C-722-036 | yes | low | live-e2e for the register row (7.20D inventory-verdict.json 11/11 clauses); the strip's own digits were not separately asserted | **R2** (R1 for the row cells) | the strip is a second read of the same predicate; a failure leaves «—», which is honest | none — none |
| C-722-038 | realtime | as C-722-036 | yes | low | static-only | **R2** | none | none — none |
| C-722-039 | realtime | as C-722-036 | yes | low | static-only | **R2** | none | none — none |
| C-722-040 | realtime | as C-722-036 | yes | low | static-only | **R2** | none | none — none |
| C-722-041 | realtime | as C-722-036 | yes | low | static-only | **R2** | none | none — none |
| C-722-042 | realtime | as C-722-036 | yes | low | static-only | **R2** | none | none — none |
| C-722-043 | realtime | BOM lifecycle publishes only through request.status_changed; BOM create/edit publishes nothing | yes | medium | static-only (7.16 accepted the BOM *change* register live, not this one) | **R2** (S1) | a BOM created or edited does not invalidate the strip; only its approval transitions do | emit on BOM create/edit, or accept and document — D-722-10 |
| C-722-044 | realtime | as C-722-043 | yes | medium | static-only | **R2** (S1) | as C-722-043 | as C-722-043 — D-722-10 |
| C-722-045 | realtime | submit/approve/reject publish | yes | low | static-only for the digits; the surface is LIVE ACCEPTED in PHASE-7.16 (p72-live-p72-mvqay6qi.json) | **R2** | none structural | none — none |
| C-722-046 | realtime | create/submit/decide publish; the actor is excluded by design | yes | medium | static-only (7.16: NOT PROVEN live; E4 fanout spec only) | **R2** | the list is wired; no live capture exists for this register | none (a live acceptance, not a code change) — D-722-11 |
| C-722-047 | none | none | no | high | static-only | **S1** | the register is live but the detail page it opens is not | subscribe the detail view too — D-722-11 |
| C-722-048 | none | none | no | high | static-only | **S1** | the frame that would refresh this strip already exists and is already delivered to this user; the strip simply never listens | add useRealtimeVersion('inbox') to the summary effect — D-722-12 |
| C-722-049 | none | none | no | high | static-only | **S1** | as C-722-048 | as C-722-048 — D-722-12 |
| C-722-050 | none | none | no | medium | static-only | **S1** | as C-722-048; drafts are self-authored, so the practical window is smaller | as C-722-048 — D-722-12 |
| C-722-051 | none | none | no | high | static-only | **S1** | as C-722-048 | as C-722-048 — D-722-12 |
| C-722-052 | none | n/a (a new query is a new read) | no | low | static-only | **S1** | stale only while the result set is on screen | none — none |
| C-722-053 | none | none | no | medium | static-only | **S1** | report screens are mount-time snapshots; that may be correct for a report, but it is not stated anywhere in the UI | decide the product rule (D-722-13) before adding invalidation — D-722-13 |
| C-722-054 | none | none | no | medium | static-only | **S1** | as C-722-053 | as C-722-053 — D-722-13 |
| C-722-055 | none | none | no | medium | static-only | **S1** | as C-722-053 | as C-722-053 — D-722-13 |
| C-722-056 | none | none | no | medium | static-only | **S1** | as C-722-053 | as C-722-053 — D-722-13 |
| C-722-057 | none | none | no | medium | static-only | **S1** | as C-722-053 | as C-722-053 — D-722-13 |
| C-722-058 | none | none | no | medium | static-only | **S1** | as C-722-053 | as C-722-053 — D-722-13 |
| C-722-059 | none | none | no | medium | static-only | **S1** | as C-722-053 | as C-722-053 — D-722-13 |
| C-722-060 | none | none | no | medium | static-only | **S1** | as C-722-053 | as C-722-053 — D-722-13 |
| C-722-061 | realtime | attendance transitions publish | yes | low | static-only | **R2** | the only report view that subscribes at all — which shows the other eight could | none for this row — D-722-13 |
| C-722-062 | none | n/a (a month is a closed period, but the current month is not) | no | low | static-only | **S1** | the current month's KPI is live data that never refreshes while the page is open | decide the freshness rule for the current month (D-722-14) — D-722-14 |
| C-722-063 | none | n/a | no | low | static-only | **S1** | as C-722-062 | as C-722-062 — D-722-14 |
| C-722-064 | none | none | no | high | static-only | **S1** | a management cockpit with six cards and zero invalidation | subscribe the queue cards at minimum (they have producers) — D-722-15 |
| C-722-065 | none | none | no | high | static-only | **S1** | count-only card (correct PII rule) with no producer and no subscription | publish commerce decisions + subscribe — D-722-1 |
| C-722-066 | none | none | no | high | static-only | **S1** (C1) | a producer exists and is unused by this card | subscribe to inbox — D-722-15 |
| C-722-067 | none | none | no | high | static-only | **S1** | as C-722-064 | subscribe to inbox — D-722-15 |
| C-722-068 | none | none | no | high | static-only | **S1** | as C-722-065 | as C-722-065 — D-722-1 |
| C-722-069 | none | none | no | high | static-only | **S1** | as C-722-064 | subscribe to inbox — D-722-15 |
## 6. Realtime architecture chain

### 6.1 The four transports (and the one that does not exist)

| transport | where | who uses it for counters |
|---|---|---|
| **one platform WebSocket** `/ws/messaging` | `RealtimeProvider.tsx:206` → `messagingSocketUrl(token)`; server side `messaging.gateway.ts:58` + `InProcessConnectionRegistry` | every R2/R1 row on a page (31 files) |
| **a second, page-local WebSocket** | `CoreMessagesView.tsx:173` (`MessagingSocket`) | the messaging rail's per-conversation badge (C-722-016) — and it is the only consumer of `message.read`, `typing.changed`, `presence.changed` |
| **public SSE** `GET /blog/events/live` | `cms-public-events.ts:40` → `BlogLiveRefresh.tsx:21` | the marketing blog only (a content tick, not a counter) |
| **polling** | `CoreNotificationBell.tsx:94`, `POLL_INTERVAL_MS = 60_000` | the bell badge only |
| ~~focus / visibility refresh~~ | — | **absent**: `visibilitychange` = 0 hits, `refetchOnWindowFocus` = 0 hits. A tab that has been in the background for two hours re-reads nothing when it is focused again |

### 6.2 The map, with the producer column that matters

`RealtimeProvider.tsx:56-67` — the only event→channel map:

| event | channels | producer | verdict |
|---|---|---|---|
| `notification.created` | `notifications`, `inbox` | `notification.service.ts:257` (post-commit) | real |
| `announcement.published` | `announcements`, `inbox` | `announcement.service.ts:201` (post-commit, `recipients.length > 0`) | real but audience-gated |
| `message.created` | `messaging`, `inbox` | `messaging.service.ts:678` | real |
| `conversation.updated` | `messaging` | `messaging.service.ts:451/491/684/756` | real, **0 consumers** |
| `request.created` | `inbox` | `leave.service.ts:480`, `mission.service.ts:798` | real |
| `request.status_changed` | `inbox` | `leave-approval:446`, `mission-approval:445`, `attendance:340/383/452`, `check-request:329`, `bom:676`, `bom-change:841` | real — the workhorse |
| `approval.pending` | `inbox` | **none** | unreachable |
| `reminder.created` | `inbox` | **none** (reminders arrive as `notification.created`) | unreachable |
| `inventory.changed` | `shared` | `inventory-realtime.ts:43`, audience = every `inventory.read` holder, **no actor exclusion** | real |
| `cms.changed` | `shared` | `cms-realtime.ts:47`, audience = every `blog.read` holder | real |

Three published events bypass the map entirely and reach only the page-local socket: `message.read` (`messaging.service.ts:746`), `typing.changed` (`:776`), `presence.changed` (`:795`).

### 6.3 The chain, and its seven break points

`business mutation → post-commit publish → per-user fan-out → frame → handleEvent → bump(channels) → consumer effect re-runs → authorized endpoint → repaint`

| # | link | what breaks it | which rows |
|---|---|---|---|
| 1 | the mutation emits | no publisher exists | all of commerce (6), approval/reminder events |
| 2 | the audience resolves | `GROUPS` → empty recipient set → no frame at all | C-722-004, 008, 018 (partially) |
| 3 | the frame is delivered | nobody connected: `publishToUsers` returns a count **every call site discards** (`connection-registry.ts:130`) | silent everywhere |
| 4 | the event is mapped | unmapped event → `EVENT_CHANNELS[event] ?? []` → `bump([])` → immediate return | `approval.pending`, `reminder.created` |
| 5 | a consumer subscribed | no `useRealtimeVersion` in the file at all | 36 S1 rows |
| 6 | the effect re-runs | the version is read but omitted from the effect's deps | none found (32/32 are in deps) |
| 7 | the re-read is the right read | a re-read of a **page** instead of an aggregate (heals nothing) | C-722-004, 008, 009, 013 |

### 6.4 Reconnect, dedupe and cost

- **Reconnect**: exponential backoff 1 s → 30 s (`:243-251`); `socket.onopen` bumps **all five** channels (`:214`). That is a genuine resync — **but only for surfaces that subscribe**. For the 36 S1 rows a reconnect changes nothing, because there is no consumer to re-run.
- **Dedupe**: `replayKey = event + payload.id + kind/status` inside a 60 s window (`:100-108`, `:171-173`). A second *transition* on one row is delivered; a byte-identical repeat is dropped. No counter row can be suppressed by this unless a publisher omits both `kind` and `status` and changes one row twice inside a minute.
- **Cost**: one `inbox` frame re-runs **19** consumer effects; `CoreHomeMetrics` alone issues five requests per bump (`fetchInboxUnreadCount`, `fetchHomeInbox`, `getUnreadCount`, `listAnnouncements`, `listUpcomingReminders`, `:73-79`). `message.created` bumps `inbox` as well, so **a chat message re-reads 19 non-messaging registers** — and the `messaging` channel it also bumps has zero production consumers.

---
## 7. Notifications / announcements deep dive

The eight propositions in the phase brief were re-tested against the **current** code rather than copied from Phase 7.21. Each is recorded `CONFIRMED`, `ADJUSTED` or `REFUTED`, with the line that settles it.

| # | proposition | verdict | evidence |
|---|---|---|---|
| 1 | the bell counter uses `GET /notifications/unread-count` with ~60 s polling | **CONFIRMED, and understated** | `CoreNotificationBell.tsx:80` (the read), `:45` `POLL_INTERVAL_MS = 60_000`, `:94-98` the interval. The poll is not the only path: `:89` subscribes to `notifications` and `:98` lists the version as a dep, so a frame re-reads immediately **and** restarts the interval. Read-state has no event, so the poll is the *only* way a read performed in another tab reaches this badge (≤60 s). |
| 2 | the home unread-announcements counter is computed from page 1 and has no polling | **CONFIRMED**, with the ceiling quantified | `CoreHomeMetrics.tsx:77` `listAnnouncements(1, false)`; `announcements-api.ts:78` pins `pageSize=10`; the server default is also 10 (`announcement.service.ts:59`); `:91-94` `items.filter(a => !a.readAt).length`. No `setInterval` in the file. |
| 3 | the communications-centre notification counter is computed from a page-limited client set | **CONFIRMED**, ceiling = 5 | `CoreDashboardWidgets.tsx:72` `WIDGET_LIST_SIZE = 5`; `:170` `listNotifications({ limit: 5 })`; `:194-196` reports `items.filter(isUnread).length` upward; `:202` paints the same number as a badge. |
| 4 | there is no read-state event | **CONFIRMED — absent on both sides** | server: `notification.service.ts:179-215` (`markRead`/`markAllRead`) contains **no** publish call; `announcement.service.ts:242-266` (`markRead`) publishes nothing. client: after marking read the bell re-reads its own count (`:167`, `:181`) and the notifications page re-reads its own list; neither broadcasts. |
| 5 | an unread *aggregate* and a *loaded count* differ in meaning | **CONFIRMED, quantified** | see the table below: four different numbers can describe "unread" on `/admin` alone. |
| 6 | announcements behave differently per audience, especially `GROUPS` | **CONFIRMED as a mechanism** | publish: `announcement.service.ts:201` is guarded by `recipients.length > 0` (`:200`); `publishedAudienceUserIds` returns an empty set for `GROUPS` (`:238`, recorded in 7.21 and not re-read here); the read path still resolves group recipients on the same row. Consequence: a `GROUPS` announcement appears on refresh and **never** live, on every surface. |
| 7 | `notification.created`, `reminder.created` and the events actually published differ | **CONFIRMED** | `reminder.created` and `approval.pending` have **zero** producers in `apps/api/src`. Reminders arrive as `notification.created` (`reminder-dispatcher.service.ts:141` → `notification.service.ts:257`). `message.read` / `typing.changed` / `presence.changed` are published but never mapped, so they reach only the page-local socket. |
| 8 | reconnect/resync happens, yet a stale value can remain | **CONFIRMED, with a sharper edge** | `RealtimeProvider.tsx:209-215`: `onopen` bumps **all five** channels, so a reconnect is a genuine resync — **for subscribers only**. The 36 `S1` rows subscribe to nothing, so a reconnect heals exactly nothing on them; and even for subscribers, a change with no event (any read-state) is invisible until the next unrelated frame or a reload. |

### 7.1 Four numbers, one word

On the default dashboard plus the header, all of these are labelled "unread" and only two of them are the same figure:

| surface | value shown | scope it actually measures | ceiling |
|---|---|---|---|
| header bell (C-722-006) | `GET /notifications/unread-count` | every unread notification the caller owns | none (display capped at `99+`) |
| home hero «اعلان‌های خوانده‌نشده» (C-722-003) | same endpoint | identical | none |
| communications centre, «اعلان‌های شخصی» chip (C-722-009) | `items.filter(isUnread).length` | unread among the **5 newest** | **5** |
| home hero «اطلاعیه‌های خوانده‌نشده» (C-722-004) and the communications-centre announcements chip (C-722-008) | `items.filter(a => !a.readAt).length` | unread among the **10 newest** visible published announcements | **10** |

The two 5/10 chips are the ones that can disagree visibly with the bell while both are "correct". This is the same class of defect as the Phase 7.21 reproduction, and it is not fixable by aligning the numbers — it is fixable by making the chips read the aggregate the bell already reads.

### 7.2 What the two unread aggregates are (server side)

- Notifications: a bounded `count` on `Notification_userId_readAt_idx` — `where: { ...ownership(userId), readAt: null }` (`notification.service.ts:166-172`). Authoritative, cheap, per-user.
- Announcements: **there is no unread aggregate endpoint at all.** The list route returns `{ items, total, page, pageSize }` where `total` is the visible published set, and per-row `readAt` is merged from the read-state table (`announcement.service.ts:59-75`). Everything "unread" about announcements is therefore client arithmetic over a page — which is why C-722-004 and C-722-008 exist as findings rather than as a bug report.

### 7.3 The reminder path

A reminder is created (`POST /calendar/reminders`), the dispatcher fires on a 30 s tick, and the user receives `notification.created`. The client map's `reminder.created` entry (`:64`) is dead code that has never had a producer; the `/home/inbox` `MESSAGE`/`NOTIFICATION` sources add their own counts on top. The practical effect on the counters is benign — the frame that arrives does bump `inbox` — but it means the map cannot be read as a specification of what the platform emits, and any future publisher that emits `reminder.created` would silently reach nothing beyond `inbox`.

---
## 8. Module-by-module findings

### 8.1 Core / shell — 19 indicators: R1 2, R2 5, C1 9, S1 3

- The shell contains exactly **one** aggregate: the header bell. The navigation rail has no counter at all — a deliberate design (Phase 49C-3 removed the static rail's badge), and it is the reason the platform's "how many things need me" question has no single answer today.
- `CoreHomeMetrics` is the most expensive card in the app: one `inbox` frame causes **five** requests (`:73-79`), and its own `inbox` subscription means every one of the 19 inbox consumers runs on every work-item frame.
- All nine C1 rows are in this module. Four of them are the same defect: unread computed by filtering a loaded page (5 or 10 rows).
- `AttentionBody`, `MyRequestsBody` and `TeamApprovalsBody` recompute their badges from arrays but **none of the three subscribes to a channel** — so the dashboard's "action centre" is the least live part of the dashboard.

### 8.2 HR — 10 indicators: R1 1, S1 9

- The HR landing page is a **static snapshot**: six KPI cards, no `useRealtimeVersion`, no poll, no focus refresh. Its own docblock claims "EVERY NUMBER IS THE SERVER'S", which is true of the *source* and silent about *freshness*: two of the six are also client arithmetic (attendance % over a 100-row page; mission queue length).
- The three register strips (`employees`, `positions`, `organization` summaries) are server aggregates with **no subscription**. Creating an employee changes all three and refreshes none.
- The one live surface, the leave approval queue, is live because both ends exist: `leave.service.ts:480` / `leave-approval.service.ts:446` publish, and `HrLeaveApprovalView.tsx:265` listens. It is the template the other eight HR screens did not follow.

### 8.3 Commerce — 6 indicators: S1 5, R2 1

- **No commerce route publishes anything.** `publishToUsers` has zero call sites under `apps/api/src/modules/commerce`. The module's own home page, register strip, footer count and tasks inbox are therefore all `S1`, and `CommerceTasksView.tsx:143` is the purest example of a correct consumer with no producer.
- The KPIs themselves are honest (server aggregation, `null` never rendered as `0`, spend computed server-side over the Jalali month). The defect is delivery, not arithmetic.

### 8.4 Inventory — 7 indicators: R2 7

- The healthiest module. One event (`inventory.changed`), one channel (`shared`), seven registers all subscribed, and a permission-based audience that is derived from the read edge rather than guessed (`inventory-realtime.ts:41`). No actor exclusion, so a user's second tab stays correct.
- The only open question is audience completeness (does every intended viewer hold `inventory.read`?), which is a permissions question, not a code defect.
- Live status: the stock **row** is R1 (7.20D, 11/11 clauses); the KPI **strips** are R2 because no artifact asserts their digits.

### 8.5 Production — 3 indicators: R2 3

- BOM **change** is fully wired (`bom-change.service.ts:841`) and was surface-level LIVE ACCEPTED in 7.16.
- The BOM **register** strip and its status pills listen to `inbox`, which is bumped only by `request.status_changed` — i.e. by approval transitions. Creating or editing a BOM emits nothing, so the strip under-reports until the next approval anywhere in the platform.

### 8.6 Financial — 2 indicators: R2 1, S1 1

- The check-request **register** is wired (`check-request.service.ts:329`), and the actor is deliberately excluded from the fan-out.
- The **detail** page has no subscription at all: the page you land on after clicking a row does not follow the row.

### 8.7 Correspondence — 5 indicators: S1 5

- The sharpest S1 group in the audit: a letter arriving for the caller **already produces** a `notification.created` frame that reaches this user's socket, and none of the five correspondence strips listens for it. The fix is one dependency, not a new event.
- The correspondence KPIs themselves are server-side and actor-scoped, so once subscribed they would be correct.

### 8.8 Reporting — 9 indicators: R2 1, S1 8

- Eight of the nine report screens are mount-time snapshots. Only the personnel-traffic report subscribes (`:158`).
- Whether a *report* should refresh is genuinely a product question (D-722-13): a report is a document, and a document that mutates under the reader can be worse than a stale one. The finding is the **inconsistency** — one screen subscribes and eight do not, with no stated rule.

### 8.9 KPI and Management — 8 indicators: S1 8

- `/admin/kpis` and the management cockpit are both entirely unwired. The management cockpit is the one place where "six cards, five producers already exist, zero subscriptions" is purely a wiring gap.

### 8.10 Blog / CMS (no aggregate, but realtime-relevant)

- `cms.changed` is a real, permission-audienced event, the list and the edit form both subscribe, and the public site has its own SSE channel. 7.20D proved create and edit repaint; **publish repaint was not observed**. Since no *counter* is involved, the finding belongs to the content-freshness class, not to this matrix.

---
## 9. Existing test and live-E2E evidence

### 9.1 The test estate, counted (not inherited)

| | count |
|---|---|
| web spec files (`apps/web/src/**/*.spec.ts(x)`) | **180** |
| api spec files (`apps/api/src/**/*.spec.ts`) | **332** |
| web specs by module | hr 23, commerce 20, core 15, reporting 14, production 8, inventory 7, financial 6, admin 5, correspondence 5, kpi 2, management 1, providers 1 |

Realtime-relevant suites (all **E3/E4** — unit or in-process specs, never a browser):

| suite | what it pins |
|---|---|
| `components/providers/__tests__/RealtimeProvider.spec.tsx` | the event→channel map, dedupe, toasts |
| `components/core/__tests__/CoreAnnouncements.realtime.spec.tsx` | re-read on the `announcements` channel |
| `components/admin/__tests__/BlogEditForm.realtime.spec.tsx` | dirty-guard behaviour on `cms.changed` |
| `components/hr/__tests__/hr-realtime.spec.tsx` | 18 cases across 9 groups (queue, team, self) |
| api `*-fanout.spec.ts` (attendance, leave, mission, check-request, bom-change) + `inventory-realtime.spec.ts` + `connection-registry.spec.ts` + `messaging.gateway.spec.ts` | holder resolution, actor exclusion, dedupe, silence when the audience is empty, registry failure semantics |

**What that proves:** the mapping, the dedupe and each consumer's re-read effect are pinned. **What it does not prove:** that any number on screen is live. A spec that asserts a refetch ran is not an observation that a badge changed.

### 9.2 Gaps in the estate that this audit can name precisely

- `CoreHomeMetrics` has **no spec of any kind** (recorded in 7.21; unchanged).
- No spec asserts the two client-side derivations in `CoreDashboardActionWidgets` (`:463-471`, `:636-651`).
- No spec asserts **staleness**: that a surface showing an unread counter converges after a read performed elsewhere. A test of that shape does not exist anywhere in the 512 spec files.
- No spec names the `GROUPS` → no-frame path for announcements at the point where a *tile* consumes it (7.21 recorded the mechanism; no consumer test exists).

### 9.3 Live evidence, by artifact (the only basis for R1)

| artifact | verdict | what it records |
|---|---|---|
| `docs/evidence/phase-7.20d/notifications.json` | **LIVE E2E PASS** | observer bell badge `1 → 2`, new list row, `notification.created` at `08:05:23.120Z`, `navigationEntries 1 → 1`, observer writes `[]` |
| `docs/evidence/phase-7.20d/announcements.json` | **LIVE E2E PASS** | noticeboard admin rows `5 → 6`, `announcement.published` frame, no reload |
| `docs/evidence/phase-7.20d/inventory-verdict.json` | **LIVE E2E PASS** (recomputed, 11/11) | stock row on-hand `25 → 32` after a 7-unit receipt, no reload, observer wrote nothing |
| `docs/evidence/phase-7.20d/blog2.json`, `blog3.json` | create **PASS**, edit **PASS**, publish **repaint NOT OBSERVED** | `cms.changed` delivered; the published-filter view did not repaint |
| `docs/reports/PHASE-7.20F-…` | **HR LEAVE PASS** (live, two identities) | observer repaint after request creation and after the decision |
| `docs/reports/PHASE-7.16-REALTIME-ACCEPTANCE-CLOSURE.md` §2.4 | **LIVE ACCEPTED** (E1) | HR attendance, HR mission, production BOM change, commerce purchase (`p76`, `p74`, `p72`, `p73` artifacts) |
| `docs/reports/PHASE-7.20B`, `7.20C` | live | messaging send/receive across two identities |
| 7.16 §2.4 rows 5–7, 9–11 | **NOT PROVEN (live)** | financial check-request, inventory views, core notification widgets, noticeboard, admin blog, HR leave — at that date |

### 9.4 The honest reading of that table

Live evidence exists for **five lanes**: notifications, announcements, inventory stock, messaging, and the HR-approval family (leave live in 7.20F; attendance/mission/BOM-change/commerce surface-level in 7.16). It exists **for rows, lists and one badge** — not for KPI strips, not for the two client-derived unread chips, not for any report screen, and not for anything in commerce beyond the purchase register.

That is why R1 is 3 rows, not 20. The platform's realtime layer is better than its evidence, and this report refuses to convert the difference into a claim.

---
## 10. Prioritized gaps

Ranked by the phase's eight criteria, weighted in this order: (1) risk of a *misleading* number, (2) operational importance, (3) probability of unbounded staleness, (4) divergence of meaning between screens, (5) missing producer or consumer, (6) dependence on polling or manual refresh, (7) cost and risk of the fix, (8) owner decision required.

Every gap states **whether a fix could reload the API or create durable data** — the criterion the owner needs in order to authorise anything.

### 10.1 Rank 1–6 (misleading numbers, or nothing wired at all)

| ID | Gap | Evidence | Current → expected | Minimum change | Layers | Tests needed | Risks / side effects | Owner |
|---|---|---|---|---|---|---|---|---|
| **G-722-001** | **Commerce emits nothing** — six counters and two management cards cannot move on their own | `publishToUsers` = 0 hits under `apps/api/src/modules/commerce`; consumers at `CommerceTasksView.tsx:143`, `CommercePurchaseDetailView.tsx:257` | refreshes only on an unrelated `inbox` frame → refreshes on its own transitions | add a commerce fanout (document status + pending-decision changes) to `inbox`, mirroring `check-request.service.ts:329` | `modules/commerce/**`, `RealtimeProvider.tsx:56-67` only if a channel is added | fanout spec + one live two-tab run | **can reload the API** (nest `--watch` on save); **no durable data** if the fanout is read-only | **D-722-1** |
| **G-722-002** | **The unread-announcements counters are page-local** (`C-722-004`, `C-722-008`) — two surfaces, one 10-row ceiling, plus a `GROUPS` blind spot | `announcements-api.ts:78`, `CoreHomeMetrics.tsx:91-94`, `CoreAnnouncements.tsx:194-196`, `announcement.service.ts:200/238` | "unread announcements" is really "unread among the 10 newest" → a true count | add a bounded unread aggregate to the announcements route, or declare the page-window semantic in the UI | `announcements.controller/service`, `CoreHomeMetrics.tsx`, `CoreAnnouncements.tsx` | unit spec on the aggregate + the two existing component specs | API reload on save; **no durable data**; a new endpoint is a contract change | **D-722-2** |
| **G-722-003** | **Two notification counts on one screen** (`C-722-009` vs `C-722-006`): the chip shows ≤5, the bell shows the truth | `CoreDashboardWidgets.tsx:72,170,194-196,202` | chip = unread among the 5 loaded rows → unread total | read `GET /notifications/unread-count` in the chip (an already-authorised route) | `CoreDashboardWidgets.tsx` | one spec asserting the chip equals the endpoint | none (read-only call); API reload not required | **D-722-5** |
| **G-722-004** | **The dashboard action centre subscribes to nothing** — three tabs, three client-derived counts, two page-capped at 20 | `CoreDashboardActionWidgets.tsx:344-375, 463-471, 636-651` (no `useRealtimeVersion` in the file) | static until mount/retry → refresh on `inbox` | add `useRealtimeVersion('inbox')` to the three bodies' load callbacks | `CoreDashboardActionWidgets.tsx` only | existing tests must not regress; one assertion per body | client only; **no durable data** | **D-722-6** |
| **G-722-005** | **Read-state has no event**, so every unread counter is stale for a read performed elsewhere | `notification.service.ts:179-215`, `announcement.service.ts:242-266`; client mark-reads at `CoreNotificationBell.tsx:178`, `CoreNotificationsView.tsx:161` | a second tab keeps the old count until an unrelated frame | publish a minimal `notification.read` / `announcement.read` hint on the existing channels | `notifications/**`, `announcements/**`, `RealtimeProvider.tsx` map | fanout spec + a two-tab live run | API reload on save; **no durable data** (the read already writes `readAt`) | **D-722-4** |
| **G-722-006** | **The HR family is unwired** — landing page plus three register strips (9 rows) | no `useRealtimeVersion` in `HrDashboardView`, `HrEmployeesView`, `HrPositionsView`, `HrOrganizationView` | snapshot at mount → refresh on the relevant events | subscribe the four effects to `inbox` (or a dedicated `hr` channel) | four HR components | extend `hr-realtime.spec.tsx` | client only; **no durable data** | **D-722-9** |
### 10.2 Rank 7–12 (wired-but-idle, or one missing dependency)

| ID | Gap | Evidence | Current → expected | Minimum change | Layers | Tests | Risks / side effects | Owner |
|---|---|---|---|---|---|---|---|---|
| **G-722-007** | **Correspondence strips ignore a frame that already arrives** — the cheapest fix in the audit | `CorrInboxView.tsx:22,77`; `CorrSentView.tsx:79`; `CorrDraftsView.tsx:78`; `CorrArchiveView.tsx:73`; a letter already triggers `notification.created` → `inbox` | static → re-read on `inbox` | one `useRealtimeVersion('inbox')` per view, added to the summary effect's deps | four correspondence components | one spec per view | client only; **no durable data**; +4 requests per inbox frame for a correspondence user | **D-722-12** |
| **G-722-008** | **The management cockpit and the KPI screens never refresh** (8 rows) | `ManagementDashboardView.tsx:307-490`, `KpiListView.tsx:60`, `KpiDetailView.tsx:34` — no subscriptions | snapshot → refresh on the events that already exist | subscribe the queue/distribution cards to `inbox`; leave the KPI tiles to D-722-14 | `ManagementDashboardView.tsx`, KPI views | extend `ManagementDashboardView.spec.tsx` | client only; **no durable data**; a monthly KPI is arguably a document (D-722-14) | **D-722-15** |
| **G-722-009** | **Reporting is inconsistent by accident, not by rule** — 1 of 9 subscribes | `HrPersonnelTrafficReportView.tsx:158` is the only subscriber; the other eight report views contain `useRealtimeVersion` = 0 | one screen follows the data, eight do not | adopt a rule: remove the one subscription, or add it to all nine and state why | `components/reporting/**` | one spec per view if a rule is adopted | client only; **no durable data** | **D-722-13** |
| **G-722-010** | **`message.created` refreshes 19 non-messaging registers while `messaging` has 0 consumers** | `RealtimeProvider.tsx:59`; census `inbox` 19 / `messaging` 0 | a chat message costs 19 refetches and delivers no messaging update through the platform socket | drop `inbox` from `message.created`, or justify and document the cost | `RealtimeProvider.tsx:59` | `RealtimeProvider.spec.tsx` mapping assertion | client only; **no durable data**; if dropped, the home inbox tile stops reacting to chat unless a dedicated consumer is added | **D-722-7** |
| **G-722-011** | **Two dead map entries** (`approval.pending`, `reminder.created`) misdescribe the platform | `RealtimeProvider.tsx:63-64`; 0 producers in the whole API | the map promises two events that cannot fire | delete the two entries, or emit them deliberately | `RealtimeProvider.tsx` (+ a publisher if kept) | mapping assertion | client only if deleted; **no durable data** | **D-722-3** |
| **G-722-012** | **The financial detail page does not follow its own row** | `CheckRequestDetailView` has no `useRealtimeVersion`; the register does (`CheckRequestListView.tsx:74`) | detail is a snapshot | subscribe the detail effect | `components/financial/**` | extend the existing financial specs | client only; **no durable data** | **D-722-11** |

### 10.3 Rank 13–18 (semantic, structural or evidence debt)

| ID | Gap | Evidence | Current → expected | Minimum change | Layers | Tests | Risks | Owner |
|---|---|---|---|---|---|---|---|---|
| **G-722-013** | The reminders widget has **no** invalidation and a hard 5 ceiling (`C-722-010`, `C-722-005`) | `CoreDashboardWidgets.tsx:248-274` | a card that never updates → a card that follows the calendar | subscribe it and show the server total | `CoreDashboardWidgets.tsx`, calendar route | widget spec | client only; a new total field is a contract change | **D-722-3** |
| **G-722-014** | The BOM register strip is invalidated only by approvals, never by BOM writes (`C-722-043/044`) | `bom.service.ts:676` publishes only `request.status_changed` | create/edit invisible to the strip | emit on BOM create/edit, or accept and document | `modules/production/bom/**` | fanout spec | API reload; **no durable data** | **D-722-10** |
| **G-722-015** | «نیازمند اقدام» sums seven metrics of two different kinds (`C-722-002/011/012`) | `CoreHomeMetrics.tsx:83-88`; `home-inbox.service.ts:26-31`; sources in `core-inbox.sources.ts`, `hr-inbox.sources.ts`, `commerce-inbox.source.ts`, `check-request-inbox.source.ts`, `correspondence-inbox.source.ts` | one number over `pendingCount ?? unreadCount` → per-source tiles or a defined "open items" metric | split the tiles, or define the metric | `CoreHomeMetrics.tsx` (+ the `/home/inbox` contract) | derivation spec | client only if the tiles change; a contract change is API | **D-722-1** |
| **G-722-016** | **No focus/visibility refresh anywhere** | `visibilitychange` = 0 hits, `refetchOnWindowFocus` = 0 hits | a backgrounded tab stays stale indefinitely → one bump on becoming visible | one listener in `RealtimeProvider` that bumps all channels on `visibilitychange → visible` | `RealtimeProvider.tsx` | provider spec | client only; **no durable data**; one refetch wave (19 consumers) per focus | **D-722-6** |
| **G-722-017** | The registry **discards the delivered count**, so "nobody was connected" is indistinguishable from "delivered" | `connection-registry.ts:130` returns a count; every call site ignores it | silent non-delivery → an observable count | log/emit the count at the fan-out sites | `connection-registry.ts` + call sites | registry spec exists | API reload; **no durable data**; log volume | **D-722-6** |
| **G-722-018** | **21 R2 rows have no live evidence at all** | §9.3 | wired ≠ proven | one two-tab acceptance run per lane (five lanes, not 21 rows) | none — evidence only | live harness | **creates durable demo rows** if a lane needs a producer action: this is the one gap whose closure needs an A3-style authorisation | **D-722-15** |

---
## 11. Proposed remediation plan (not started)

Staged so that each wave is independently valuable, independently authorisable and independently reversible. **Nothing in this section has been implemented, requested or scheduled.**

### Wave 1 — wiring only (client-side, no contract change, no API reload)

| step | rows closed | change | why first |
|---|---|---|---|
| W1.1 | C-722-048…051 (4) | add `useRealtimeVersion('inbox')` to the four correspondence summary effects | the frame **already arrives**; the fix is one dependency per view |
| W1.2 | C-722-011…015 (5) | subscribe the three action-centre bodies | the dashboard's own "what needs me" surface stops being static |
| W1.3 | C-722-020…025 (6) | subscribe the HR landing page's effects | six HR rows become at least R2 |
| W1.4 | C-722-026…028 (3), C-722-047 (1), C-722-064…069 (6) | subscribe the register strips, the financial detail and the management cards | the events for mission/financial/production/BOM already exist |
| W1.5 | C-722-009 (1) | read the notification aggregate in the communications chip | removes a visible contradiction on one screen |

Cost: no schema, no endpoint, no publisher — a dependency array plus a load callback. Risk: more requests per frame (each new subscriber costs one request per matching frame). API reload: not needed. Durable data: none.

### Wave 2 — producers and semantics (API + contract; needs authorisation and a live window)

| step | rows closed | change | risk |
|---|---|---|---|
| W2.1 | C-722-030…035, 065, 068 (8) | a commerce fanout (document status, pending decisions) | new publisher; needs an audience rule and a live two-tab run |
| W2.2 | C-722-004, 008 (2) | an announcements unread aggregate **or** an explicit page-window semantic | contract change; D-722-2 decides which |
| W2.3 | C-722-001, 006, 007, 018 (4) | a read-state hint event | small, but it changes a published contract |
| W2.4 | C-722-005, 010, 013 (3) | reminders: expose the total and subscribe the widget | one field plus one subscription |
| W2.5 | C-722-043, 044 (2) | emit on BOM create/edit | a new fan-out site on a write path |

### Wave 3 — structural and evidence

| step | rows closed | change |
|---|---|---|
| W3.1 | G-722-010, G-722-011, G-722-016 | fix the map (`message.created`, two dead entries) and add a focus/visibility resync |
| W3.2 | G-722-015 | decide what «نیازمند اقدام» means, then split it or document it |
| W3.3 | G-722-018 | five live two-tab acceptance runs (notifications, announcements, inventory, HR approvals, commerce) — evidence only, but it writes demo rows |
| W3.4 | G-722-017 | make fan-out delivery observable |

**Ordering argument:** Wave 1 touches only components the existing events already reach, so it can move ~20 of the 36 S1 rows to R2 without a single new event. Wave 2 is where the owner's product decisions bind. Wave 3 is hygiene plus the evidence debt that keeps 21 rows at R2.

---
## 12. Owner decisions required

Fifteen decisions block the fixes above. They are separated from the technical proposals on purpose: each changes what a number **means** or what the platform **publishes**, and none may be decided by an implementer.

| ID | question | blocks | if yes | if no |
|---|---|---|---|---|
| **D-722-1** | Should commerce emit realtime events at all — and to whom (`inbox` or a new `commerce` channel)? | G-722-001, 015; C-722-030…035, 065, 068 | 8 rows become refreshable; one new publisher | commerce stays a manual-refresh module and the home tile keeps mixing it in |
| **D-722-2** | What is «اطلاعیه‌های خوانده‌نشده»: a true unread count (new endpoint) or "unread among the newest 10" (declared in the UI)? | G-722-002; C-722-004, 008 | a bounded aggregate plus two surfaces reading it | the counter keeps a 10-row ceiling and must say so |
| **D-722-3** | Should reminders count beyond 5, and should the widget subscribe? | G-722-011, 013; C-722-005, 010 | one field, one subscription; the dead `reminder.created` entry resolved | the tile stays a 5-cap preview |
| **D-722-4** | Is a read-state event acceptable (a new published contract)? | G-722-005; C-722-001, 006, 007, 018 | cross-tab unread converges instantly | staleness stays ≤60 s on one surface and unbounded on the rest |
| **D-722-5** | Must the communications-centre notifications chip agree with the bell? | G-722-003; C-722-009 | one number for one fact | two numbers stay on one screen, both labelled "unread" |
| **D-722-6** | Should the action centre subscribe, and should the platform resync on tab focus? | G-722-004, 016, 017 | the dashboard becomes live; a focus wave costs 19 refetches | the dashboard stays a snapshot |
| **D-722-7** | Should `message.created` keep bumping `inbox` (19 refetches per chat message)? | G-722-010; C-722-016 | cost drops; the home tile stops reacting to chat | the cost is accepted and documented |
| **D-722-8** | Should archiving an announcement emit a frame? | C-722-018 | the noticeboard total follows an archive | the total survives an archive until the next publish |
| **D-722-9** | Should the HR landing page and the three HR registers be live? | G-722-006; C-722-020…028 | 9 rows leave S1 | HR stays a manual-refresh module |
| **D-722-10** | Should BOM create/edit emit, not just approvals? | G-722-014; C-722-043, 044 | the BOM strip follows every write | the strip follows approvals only |
| **D-722-11** | Is a live acceptance run for the financial register authorised (it was `NOT PROVEN` in 7.16)? | G-722-012; C-722-046 | the register moves from R2 toward R1 | the register stays unproven live |
| **D-722-12** | Is Wave 1.1 authorised (four one-line subscriptions)? | G-722-007; C-722-048…051 | four strips leave S1 at near-zero risk | the cheapest fix in the audit is declined |
| **D-722-13** | Should a **report** refresh while it is being read? | G-722-009; C-722-053…061 | one stated rule applies to all nine screens | the accidental inconsistency persists |
| **D-722-14** | Is the **current month's** KPI allowed to change under the reader? | C-722-062, 063, 069 | the KPI screens get a freshness rule | the KPI screens stay documents |
| **D-722-15** | Is the management cockpit live, and is a multi-lane live-evidence run authorised (it writes demo rows)? | G-722-008, 018; C-722-064…069 | the cockpit follows its five existing producers; R2 rows gain evidence | the cockpit stays static and R2 stays unevidenced |

---
## 13. Limitations and unresolved questions

1. **No live verification was performed in this phase, by design.** 21 rows sit at R2 because nothing asserts them live. §9.3 names the five lanes that would close them; D-722-15 is the decision that would authorise the runs, and those runs write demo rows.
2. **Granularity.** Repetitive strips are one row per strip with their figures enumerated in `metric` (§4.4). Per-figure enumeration would add ~25 rows and change no classification.
3. **R1 is narrow on purpose.** A surface-level live acceptance (7.16) does not promote the KPI strip inside that surface. This makes R1 look smaller than a generous reading would; the stricter rule is the one that survives an audit.
4. **Audience completeness was not measured.** `inventory.changed` and `cms.changed` fan out to a *permission* audience resolved server-side (`inventory-realtime.ts:41`, `cms-realtime.ts:45`). Whether every intended viewer actually holds `inventory.read` / `blog.read` is a permissions question this audit did not read from a database.
5. **The `GROUPS` branch is cited, not re-read.** This phase re-verified the guard (`announcement.service.ts:200-201`) and cites Phase 7.21 for `publishedAudienceUserIds` returning an empty set at `:238`. It was not re-opened here; the citation is explicit so a reader can check it.
6. **No runtime sample of any timer or ceiling.** `POLL_INTERVAL_MS = 60_000`, `WIDGET_LIST_SIZE = 5`, `pageSize = 10`, `MY_REQUESTS_PAGE_SIZE = 20` are read from source; their *effect* (how long a stale number stays visible) is arithmetic, not observation.
7. **The whole realtime layer is instance-local.** `InProcessConnectionRegistry` holds connections in memory, so every R1/R2 row degrades to "no realtime" the moment a second API instance runs without a shared bus. None exists today; 7.18A records the failure mode.
8. **`U1 = 0` is a statement about this codebase, not about the platform.** Every displayed aggregate was traceable because the aggregate surface is small (20 routes, 31 consumer files). A future feature that paints a number from an untraceable field would deserve U1.
9. **Unresolved from Phase 7.21 and not re-tested here:** whether the observed `2 vs 1` Home mismatch is explained by any gap in this report. The candidates are now precisely listed (G-722-002, G-722-005 and the `GROUPS` gate), but closing it still needs the live capture 7.21 called A3.
10. **Owner decisions D-722-1…15 are all open.** No fix, approval or schedule was requested or implied. Every `owner` value in the JSON names one of them, or `none`.
11. **Authoring constraint, disclosed.** The two §5 tables were generated from the validated JSON by a read-only extraction command, so they match the evidence file; long sections were written in chunks because the editor rejects single writes above ~6,000 characters, and the report's section order was repaired twice with `Set-Content` after a chunk landed mid-table. Both repairs touched only this report.

---
## 14. Final safety and side-effect audit

### 14.1 What was written

| path | size | what |
|---|---|---|
| `docs/reports/PHASE-7.22-REALTIME-CARDS-AND-COUNTERS-AUDIT.md` | 90,463 B · 645 lines | this report |
| `docs/evidence/phase-7.22/cards-counters-inventory.json` | 55,502 B · 161 lines | 69 indicator rows + 5 no-aggregate surfaces + coverage, tally and limitations; **JSON validated** (`ConvertFrom-Json` → 69 indicators, 19 top-level keys) |

Nothing else was created, edited, moved or deleted — including by the four `Set-Content`/`Add-Content` calls, which touched only these two paths (one stripped trailing commas from the JSON, one appended the generated matrix, two repaired the report's section order).

### 14.2 What was not touched

| surface | state | how it is established |
|---|---|---|
| `apps/api/src/**`, `apps/web/src/**` | untouched | no write of any kind; the porcelain delta proves it (§14.4), and a direct mtime check reports **0** files under either tree newer than the `21:44:45` baseline. The only recent mtimes under `apps/` are Next's own gitignored `.next/dev/cache/**`, churned by the already-running dev server |
| tests, specs, fixtures | untouched | none created, edited or run |
| migrations / seed / Prisma schema | untouched | no `prisma` command was issued |
| database | untouched | **0** statements; no `psql`, no driver script, no `.cjs` probe |
| API writes / publish | none | no HTTP request of any kind; no announcement, notification or reminder created |
| users / roles / permissions | none created or changed | — |
| runtime | unchanged | no `pm2` invocation at all (not even `list`), no start/stop/restart/reload |
| schedules | untouched | the scheduler was not called in any mode |
| dependencies | untouched | no `npm`/`npx`/`pnpm` install or upgrade |
| git | no mutation | no `add`, `commit`, `push`, `stash`, `checkout`, `reset`, `clean`; `git stash list` = **0** |
| `E:\ERP`, production, `publish-work`, backups | never opened | — |
| secrets | none printed or stored | no credential, token, password or connection string appears in either artifact |

### 14.3 The one command that exited non-zero

A `Select-String`/regex one-liner failed to parse (`Unexpected token ')'` — a backtick inside a character class under PowerShell 5.1). It queried nothing and changed nothing; it was rewritten without the backtick and re-run. Recorded rather than omitted, because a silently-failing query is how an audit acquires a hole.

### 14.4 Git: baseline → final

| | baseline (`18:14:45Z`) | final (`18:28:21Z`) | delta |
|---|---|---|---|
| branch | `ui-redesign` | `ui-redesign` | — |
| HEAD | `6ebdb4c` | `6ebdb4c` | — |
| porcelain entries | **1023** | **1024** | **+1** |
| staged | 0 | 0 | 0 |
| modified | 263 | 263 | 0 |
| deleted | 4 | 4 | 0 |
| untracked | 756 | 757 | **+1** |

The single new entry is `?? docs/reports/PHASE-7.22-REALTIME-CARDS-AND-COUNTERS-AUDIT.md`. The inventory JSON adds **no** porcelain line because `docs/evidence/` was already untracked as a collapsed directory entry (Phase 7.21's `phase-7.21/` sits in it); with `git status -uall` the file count would be `+2`, not `+1`. Both numbers are stated so a future reader can judge the delta rather than trust it.

**The modified and deleted counts are unchanged (263 / 4), which is the proof that no source file was touched**: any edit under `apps/` would have moved a number here, and the Nest `--watch` process would have reloaded the API. The `ariya-api` watcher was not triggered.

---

## 15. Stop condition

This phase ends here and authorises nothing: no Wave 1, 2 or 3 step, no new endpoint, no new event, no subscription change, no live run. The evidence is sufficient to *choose* — 69 identified values, 18 ranked gaps, 15 owner decisions, and a wave plan whose first step is four one-line dependencies — but the choice belongs to the owner.

**No remediation was started. No file under `apps/` was opened for writing. No database, broker, socket or service was contacted.**
