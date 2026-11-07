# SEARCH SURFACE INVENTORY — RAW (Ariya ERP)

> **Provenance.** This file was produced by the LEAD agent after teammate run `run_00001`
> (`surface-inventory`, task `task_0001`) **FAILED** at 2026-11-05T08:50:17Z with
> `"Your free allowance for ':free' models is used up"` — no output file was written. The inventory
> below was gathered directly with PowerShell/`Select-String` against `E:\Ariya-Dev`.
>
> **Method.** Every row cites `path:line` (relative to `E:\Ariya-Dev`). Frontend surfaces were found
> by scanning `apps/web/src/**` for `type="search"` inputs and for `data-testid` names containing
> `search|filter|lookup|picker`; the API layer was then read to determine whether each surface calls
> the server or filters a loaded array. Backend surfaces were found by scanning every
> `*.controller.ts` for `@Query()`, then reading each query DTO for a text parameter, then reading
> the repository line that implements the match. Match-type citations point at the first
> `mode: 'insensitive'` occurrence in the owning repository/service.
>
> **Honesty rules applied.** No Persian strings are quoted (console encoding garbles them). Where a
> surface exists but its text-search parameter could not be confirmed, the cell says `UNKNOWN` and
> section 5 states what would be needed to resolve it. Nothing here is inferred from a name alone.
>
> **Scope note.** `apps/web/src/app/**` contains 118 `page.tsx` routes; this inventory covers the 40
> frontend surfaces that actually hold search/filter state and the 57 controllers that accept
> `@Query(...)`. Purely numeric/date/enum filters are listed only where they sit next to a text box.

---

## 1. Summary counts

### 1.1 By category

| Category | Meaning | Frontend surfaces | Backend endpoints |
|---|---|---|---|
| **A** | Global platform search (`GET /search`) | 1 | 1 |
| **B** | Module-specific record search / filtered list | 27 | 34 |
| **C** | Reference selector / autocomplete (pick an entity while editing) | 7 | ~6 (reuse of B endpoints) |
| **D** | Action / capability discovery (natural-language "what do I want to do") | 1 (partial, static) | **0** — and it was 0 for *every* category: no endpoint, no table, no index. PHASE P-INTENT adds a **catalogue** (46 intents) surfaced as the `intents` field of `GET /search`; that is a field on an existing endpoint, not a new one, so this column stays 0 by the counting rule used here (§5.1). |
| **N/A** | Looks like search, is not (date/emoji/file/period pickers) | 4 | 0 |

### 1.2 By module (frontend surfaces)

| Module | Surfaces | Notes |
|---|---|---|
| core (directory, messages, notifications, announcements, surveys, trash, modules, dashboard) | 9 | only `CoreGlobalSearch` is category A |
| hr (employees, positions, leave, attendance, missions, org chart, traffic) | 7 | every list has a server `search` param (`hr/dto/hr-query.dto.ts:34`) |
| correspondence | 6 | has the ERP's only **dedicated** search endpoint: `GET /correspondence/search` |
| inventory (items, stock, movements, warehouses, counts) | 5 | the most consistent: every list takes `search` |
| commerce (suppliers, purchases, payments, receiving, returns, workflow, settings) | 6 | supplier list + supplier picker are separate surfaces |
| production (BOM list, BOM change list, BOM change item picker) | 3 | item picker is category C |
| financial (check requests) | 1 | list + register summary share one text param |
| reporting (10 report views) | 10 | 8 have `search`; 2 (HR leave/mission) do not |
| admin / cms / observability | 4 | blog list, log search, module list, workflow settings |

### 1.3 Databases (per `apps/api/prisma/**/schema.prisma`)

| Schema file | Models | Owning area |
|---|---|---|
| `core/schema.prisma` | 76 | core (users, search projection, audit, messaging, support, surveys…) |
| `commerce/schema.prisma` | 30 | commerce |
| `hr/schema.prisma` | 29 | hr |
| `schema.prisma` (root) | 20 | platform/lead/pricing shared |
| `inventory/schema.prisma` | 11 | inventory |
| `correspondence/schema.prisma` | 10 | correspondence |
| `cms/schema.prisma` | 8 | cms |
| `financial/schema.prisma` | 8 | financial |
| `production/schema.prisma` | 5 | production |
| `observability/schema.prisma` | 5 | observability |

**One fact that constrains everything below:** text search in this ERP is implemented as PostgreSQL
`contains` with `mode: 'insensitive'` (28 files, first hit per file listed in §3). The only
`to_tsvector` usage in the codebase is the Global Search projection (`apps/api/src/search/`), so
every module surface in category B is a **substring** match today, not a semantic or lexical one.
---

## 2. Frontend surfaces (`apps/web/src`)

`server` = the text value is sent to the API; `client` = a loaded array is filtered in the browser.
Endpoints are verified by reading the `*-api.ts` call site; `n/v` = not verified in this pass (§5).

### 2.1 core + platform

| file:line | component | route | calls (lib fn, endpoint, params) | filter | cat | semantic? | reason |
|---|---|---|---|---|---|---|---|
| `components/core/CoreGlobalSearch.tsx:331` (+`:386` mobile) | `CoreGlobalSearch` | header, every `/home/*` | `globalSearch()` → `GET /search` (`lib/search-api.ts:165-180`), params `q,limit,offset,sourceType` | **server** | **A** | **YES — already hybrid** | The only surface with a real retrieval index (`search/search.service.ts:142` lexical, `:156` semantic) plus intent suggestions (`:161`). |
| `components/core/CoreDirectoryView.tsx:318` | `CoreDirectoryView` | `/home/directory` | `directory-api.ts:68` `buildDirectoryQuery` (param `q`) → `GET /users/directory` (`:78`) | **server** | B | YES | Person lookup by name/department; server already matches `contains` (`users/directory.service.ts:128`). |
| `components/core/CoreMessagesView.tsx:1118` (+`:1329`) | `CoreMessagesView` | `/home/messages` | conversation list (`messaging-api.ts`) | **client** | B | limited YES | Message bodies are high-value private text, but this filters titles client-side; body search exists only via global search (`MESSAGE` source). |
| `components/core/CoreMessagesView.tsx:1042` | member picker | `/home/messages` | directory api | server (picker) | **C** | YES | Picking a person to add to a conversation — a name autocomplete. |
| `components/core/CoreNotificationsView.tsx:512` | `CoreNotificationsView` | `/home/notifications` | `notifications-api.ts:99` `buildNotificationQuery` (`q`) → `GET /notifications` (`:109`) | **server** | B | NO | Short structured titles already keyword-matched (`notifications/notification.service.ts:172`); semantics add noise. |
| `components/core/CoreAnnouncements.tsx:599` | `CoreAnnouncements` | `/home/announcements` | `announcements-api.ts` | **server** | B | YES | Long Persian bodies are exactly what semantic retrieval helps; server match is `contains` (`announcements/announcement.service.ts:88`). |
| `components/core/CoreAnnouncements.tsx:1035`, `:1237` | management/editor pickers | `/home/announcements` | same api | server | C | NO | Audience/department selection, not text search. |
| `components/core/CoreSurveysView.tsx:309` (+`355`,`363`) | `CoreSurveysView` | `/home/surveys` | `surveys-api.ts:214` (`search`) → `GET /surveys` | **server** | B | YES | Survey titles + question prose (`surveys/surveys.service.ts:487`). |
| `components/core/CoreTrashView.tsx:405` | `CoreTrashView` | `/home/trash` | `trash-api.ts:48` `listTrash` (`search`) → `GET /trash` (`:51`) | **server** | B | NO | The user hunts a specific known deleted row; the list is bounded (`trash/trash.service.ts:100`). |
| `components/core/CoreModulesList.tsx:152` | `CoreModulesList` | `/home/modules` | `modules-api.ts` | **client** | B | NO | Closed list of ~10 module names; semantic matching over it is pointless. |
| `components/core/CoreDashboardActionWidgets.tsx:446` | `CoreDashboardActionWidgets` | `/home` | none (static action list) | **client** | **D (partial)** | **YES — the real D gap** | Typing "I want to file leave" here filters a hard-coded widget list; no capability catalogue is consulted. See §5. |
### 2.2 hr

| file:line | component | route | calls | filter | cat | semantic? | reason |
|---|---|---|---|---|---|---|---|
| `components/hr/HrEmployeesView.tsx:2529` (+`:2646`) | `HrEmployeesView` | `/home/hr/employees` | `hr-api.ts:348-375` builds `search` → `GET /hr/employees` | **server** | B | YES | Persian names, titles, units — spelling variants beat substring (`hr/employees/employees.repository.ts:96`). |
| `components/hr/HrPositionsView.tsx:1064` | `HrPositionsView` | `/home/hr/positions` | `hr-api.ts` positions list | **server** | B | limited | Small controlled vocabulary (`hr/positions/positions.repository.ts:63`). |
| `components/hr/HrLeaveView.tsx:679`, `:701` | `HrLeaveView` | `/home/hr/leave` | `hr-api.ts:1252` `GET /hr/leave-requests/me`, `:1396` `/team` | **server** | B | NO | Dated requests with a reason field; users filter by state/date (`hr/leave/leave.repository.ts:353`). |
| `components/hr/HrMyAttendanceView.tsx:1616`, `:1642` | `HrMyAttendanceView` | `/home/hr/my-attendance` | `hr-api.ts:947` `GET /hr/attendance/me` | **server** | B | NO | Type/date filters over one's own rows (`hr/attendance/attendance.repository.ts:84`). |
| `components/hr/HrAttendanceView.tsx:630`, `:699` | `HrAttendanceView` | `/home/hr/attendance` | `GET /hr/attendance` | server (non-text) | B | NO | Day + range only; **no text box** — listed so it is not mistaken for one. |
| `components/hr/HrTrafficReportView.tsx:685`, `:734` | `HrTrafficReportView` | `/home/hr/traffic-report` | `hr-personnel-traffic-report-api.ts` | server | B | NO | Date-range report. |
| `components/hr/HrOrganizationView.tsx:1299` | `HrOrganizationView` | `/home/hr/organization` | `hr-api.ts` organization tree | **client** | B | YES | Unit names inside a tree; client-side node filter today (`hr/organization/organization.repository.ts:78`). |
| `components/hr/HrOrganizationChartStudio.tsx:525` | `HrOrganizationChartStudio` | `/home/hr/organization/chart` | `hr-api.ts` organization | **client** (picker) | **C** | YES | Autocomplete for "which node am I wiring". |

### 2.3 correspondence

| file:line | component | route | calls | filter | cat | semantic? | reason |
|---|---|---|---|---|---|---|---|
| `components/correspondence/CorrSearchView.tsx:483` | `CorrSearchView` | `/home/correspondence/search` | `correspondence-api.ts:639` `searchLetters()` → `GET /correspondence/search` (`:641`); params `q,letterNumber,subject,partyId,status,urgency,classification,category,dateFrom,dateTo,hasAttachments,confidential,signed,order,scope,limit,cursor` (`:602-625`); stats `GET /correspondence/search/stats` (`:653`) | **server** | B | **YES — highest value** | Long formal prose with heavy vocabulary variation; the server already offers `order=relevant` over 17 `contains` clauses (`correspondence/correspondence.service.ts:1368`). |
| `components/correspondence/CorrLetterList.tsx:304`, `:326` | `CorrLetterList` | `/home/correspondence` | `correspondence-api.ts` list | **client** | B | YES | Inbox rows filtered in the browser; body text is not in the list payload. |
| `components/correspondence/CorrArchiveView.tsx:731` | `CorrArchiveView` | `/home/correspondence/archive` | list api | **client** | B | YES | Same shape as inbox. |
| `components/correspondence/CorrDraftsView.tsx:372` | `CorrDraftsView` | `/home/correspondence/drafts` | list api | **client** | B | YES | The user's own prose. |
| `components/correspondence/CorrSentView.tsx:513` | `CorrSentView` | `/home/correspondence/sent` | list api | **client** | B | YES | Sent items. |
| `components/correspondence/InboxRow.tsx:291` | `InboxRow` | `/home/correspondence` | none (row-level highlight) | client | B | NO | Row rendering helper, not a query surface — listed to close the testid scan. |
| `components/correspondence/CorrReferralDialog.tsx:360` | `CorrReferralDialog` | `/home/correspondence/[id]` | directory api | server (picker) | **C** | YES | Choosing the colleague to refer a letter to. |
### 2.4 inventory

| file:line | component | route | calls | filter | cat | semantic? | reason |
|---|---|---|---|---|---|---|---|
| `components/inventory/InventoryItemsView.tsx:409` (+`:399`,`:414`,`:533`) | `InventoryItemsView` | `/home/inventory/items` | `inventory-api.ts:417` `fetchItems` (`search`) → `GET /inventory/items` | **server** | B | **YES** | Item names/descriptions are free Persian text in a large catalogue; substring fails on variants (`inventory/item/item.repository.ts:46`). |
| `components/inventory/InventoryStockView.tsx:578`, `:621` | `InventoryStockView` | `/home/inventory/stock` | `inventory-api.ts:498` `fetchBalances`, `:533` `fetchStockOverview` (`search`) | **server** | B | YES | "Which warehouse holds X" is asked in natural language; server does 10 `contains` clauses (`inventory/stock/stock.repository.ts:216`). |
| `components/inventory/InventoryMovementsView.tsx:546`, `:644` | `InventoryMovementsView` | `/home/inventory/movements` | `inventory-api.ts:564` `fetchMovements` (`search`) | **server** | B | limited | Typed transactions with a free-text note per row. |
| `components/inventory/InventoryWarehousesView.tsx:450`, `:465` | `InventoryWarehousesView` | `/home/inventory/warehouses` | `inventory-api.ts:333` `fetchWarehouses` (`search`) | **server** | B | NO | A handful of short warehouse codes (`inventory/warehouse/warehouse.repository.ts:44`). |
| `components/inventory/InventoryCountsView.tsx:523`, `:528` | `InventoryCountsView` | `/home/inventory/counts` | `inventory-api.ts:829` `fetchCounts` (`search`) | **server** | B | NO | Stocktake documents identified by number/date. |
| `components/inventory/inventory-kit.tsx:499` | shared inventory kit | inventory pages | none | — | N/A | NO | Shared input shell, not its own surface. |

### 2.5 commerce

| file:line | component | route | calls | filter | cat | semantic? | reason |
|---|---|---|---|---|---|---|---|
| `components/commerce/CommerceSupplierListView.tsx:131`, `:144`, `:192` | `CommerceSupplierListView` | `/home/commerce/suppliers` | `supplier-api.ts:149` `buildSupplierListQuery` (`search`) → `GET /commerce/suppliers` (`:166`) | **server** | B | **YES** | Company names with Persian/Latin/typo variants — the classic semantic win (`commerce/supplier/supplier.repository.ts:140`). |
| `components/commerce/CommerceSupplierPicker.tsx:86`, `:93`, `:120` | `CommerceSupplierPicker` | `/home/commerce/purchases/new` (+edit) | `supplier-api.ts` supplier list | **server** (picker) | **C** | YES | Picking a supplier **while typing a purchase document**; a wrong pick is expensive. |
| `components/commerce/CommercePurchaseListView.tsx:463`, `:550` | `CommercePurchaseListView` | `/home/commerce/purchases` | `commerce-api.ts` purchase list → `GET /commerce/purchase-documents` | **server** | B | YES | Free-text document subjects + supplier names (`commerce/purchase/purchase.repository.ts:161`). |
| `components/commerce/CommerceHomeView.tsx:426`, `:434` | `CommerceHomeView` | `/home/commerce` | `commerce-api.ts` | **server** | B | limited | Dashboard peek; the same query is better served by the list page. |
| `components/commerce/CommercePurchaseDetailView.tsx:1662`–`:1776` | purchase history panel | `/home/commerce/purchases/[id]` | `commerce-api.ts:1408` workflow instances | **server** | B | NO | Actor/from/to filters over an audit timeline; no free-text box. |
| `components/commerce/settings/CommerceWorkflowSettings.tsx:231`, `CommerceWorkflowVersionList.tsx:225` | workflow configuration | settings surface (`n/v`) | `commerce-api.ts:1258`-family | **server** | B | NO | Configuration names in an admin list. |
### 2.6 production / financial / reporting / admin

| file:line | component | route | calls | filter | cat | semantic? | reason |
|---|---|---|---|---|---|---|---|
| `components/production/ProductionBomListView.tsx:506`, `:573`, `:581`, `:595`, `:651` | `ProductionBomListView` | `/home/production` | `production-api.ts:319` `buildProductionBomQuery` (`search`, `:311`) → `GET /production/boms` | **server** | B | YES | Product names + part titles in Persian (`production/bom/bom.dto.ts:266`). |
| `components/production/ProductionBomChangeListView.tsx:422`, `:509` | change-request list | `/home/production/changes` | production api (`bom-change.dto.ts:212`) | **server** | B | limited | Change reasons are short prose. |
| `components/production/ProductionBomChangeDetailView.tsx:543`, `:553`, `:559`, `:580` | item search in change form | `/home/production/changes/[id]` | production api (`bom-item.dto.ts:200`) | **server** (picker) | **C** | YES | Choosing an item to add to a BOM — highest-leverage category C surface. |
| `components/financial/CheckRequestListView.tsx:322`, `:372`, `:380` | `CheckRequestListView` | `/home/financial/check-requests` | `financial-api.ts:375` `buildListQuery` → `GET /financial/check-requests`; register summary `:358` (`search`) | **server** | B | limited | Amounts/dates dominate; free text is a payee description (`financial/check-request/check-request.repository.ts:281`). |
| `components/reporting/ReportingView.tsx:271` (+`:230`,`:247`) | reporting landing / purchase requests | `/home/reporting`, `/home/reporting/purchase-requests` | `purchase-report-api.ts` → `GET /reporting/commerce/purchase-documents` | **server** | B | limited | Report grid; `search` exists (`purchase-report.dto.ts:42`) but rows are numeric. |
| `components/reporting/PurchaseReportView.tsx:259` | `PurchaseReportView` | `/home/reporting/commerce/purchase-documents` | `purchase-report-api.ts` | **server** | B | NO | Same data, different view. |
| `components/reporting/PaymentHistoryReportView.tsx:257` | `PaymentHistoryReportView` | `/home/reporting/commerce/payment-history` | `payment-history-report-api.ts` (`:51`) | **server** | B | NO | Payment rows keyed by document number. |
| `components/reporting/ReceivingReportView.tsx:253` | `ReceivingReportView` | `/home/reporting/commerce/receiving` | `receiving-report-api.ts` (`:65`) | **server** | B | NO | Numeric receipt ledger. |
| `components/reporting/ReturnLifecycleReportView.tsx:266` | `ReturnLifecycleReportView` | `/home/reporting/commerce/return-lifecycle` | `return-lifecycle-report-api.ts` (`:48`) | **server** | B | NO | State-machine report. |
| `components/reporting/ProductionReportView.tsx:255` | `ProductionReportView` | `/home/reporting/production` | `production-report-api.ts` (`:43`) | **server** | B | NO | Numeric grid. |
| `components/reporting/ProductionBomChangeReportView.tsx:319` | BOM change report | `/home/reporting/production/bom-change-requests` | `production-bom-change-report-api.ts` (`:75`) | **server** | B | limited | Free-text change reason per row. |
| `components/reporting/HrPersonnelTrafficReportView.tsx:488` | personnel traffic report | `/home/reporting/hr/personnel-traffic` | `hr-personnel-traffic-report-api.ts` (`:70`) | **server** | B | NO | Attendance grid; the text field filters a person's name. |
| `components/reporting/HrLeaveReportView.tsx:254`, `HrMissionReportView.tsx:222` (+ reset `:307`, `:275`) | leave / mission reports | `/home/reporting/hr/leave-requests`, `/home/reporting/hr/mission-requests` | `hr-leave-report-api.ts`, `hr-mission-report-api.ts` | server (**no text param**) | B | NO | 4 `@Query` each, and **neither DTO declares a text field** — date/status only. |
| `components/admin/BlogListView.tsx:444` | `BlogListView` | `/home/blog` | `cms-api.ts` / `blog-api.ts` | **server** | B | YES | Article titles + bodies (`modules/cms/blog/blog.repository.ts:57`) — public content, already has `q`. |
| `components/kpi/KpiListView.tsx:270` | `KpiListView` | `/home/kpis` | `kpi-api.ts` | n/a (period) | N/A | NO | Period picker, not a text query. |
| `components/core/CoreJalaliDatePicker.tsx:144` | date picker (shared) | many | none | n/a | N/A | NO | Date input; included because its testid contains `picker`. |
| `components/core/CoreTicketDetailView.tsx:677` | attachment picker | `/home/support/[id]` | upload api | n/a | N/A | NO | File chooser, not entity search. |
| `components/core/CoreMessagesView.tsx:1613` | emoji picker | `/home/messages` | none | client | N/A | NO | Emoji list filter; unrelated to records. |
---

## 3. Backend surfaces (`apps/api/src`)

§3 was assembled in three passes: (1) every `*.controller.ts` scanned for `@Query(...)` — 57 files,
counts in the command log; (2) every `*.dto.ts` scanned for a text property
(`search|q|term|query|keyword|name|code|filter`) — 45 declarations; (3) the owning
`*repository/service` scanned for the match implementation.

**Guard column legend.** `†` = decorators read verbatim from that controller in this project session.
`n/v` = not re-read in this pass (the handler exists and takes a query DTO, but I did not open its
decorators; resolving it needs one `Select-String` on the file).

### 3.0 core + platform (the tables below are 3.1–3.5)

| controller:line | route | handler | DTO:line + params | module / db | tenant scoping | guards | match (file:line) | cat | sem? | reason |
|---|---|---|---|---|---|---|---|---|---|---|
| `search/search.controller.ts:61` | `GET /search` | `search` | `search/dto/search-query.dto.ts:22-92`: `q,limit,offset,sourceType` | core / `core_db` | `RequestContextService` + authorizer (`search/search.service.ts:95-115`, `:348-354`) | JWT only (no `@Roles`) | `to_tsvector` + pgvector (`search/search.repository.ts`, `persian-normalize.ts:26`) | **A** | **YES** | The only retrieval-grade surface; already hybrid, already Persian-normalized. |
| `users/users.controller.ts:164` | `GET /users/directory` | `listDirectory` | `users/dto/directory-query.dto.ts:35` `q?` | core | `dto` has no tenant field; service scopes from context (`users/directory.service.ts`) | n/v | `contains` insensitive (`users/directory.service.ts:128`) | B | YES | Person names — Persian variants are the norm. |
| `surveys/surveys.controller.ts:80` | `GET /surveys` | `list` | `surveys/dto/survey-query.dto.ts:58` `search?` | core | request-scoped (`@Request() req`) | n/v | `contains` (`surveys/surveys.service.ts:487`) | B | YES | Long question prose. |
| `notifications/notification.controller.ts:34` | `GET /notifications` | `list` | `notifications/dto/notification-query.dto.ts:58` `q?` | core | request-scoped | n/v | `contains` (`notifications/notification.service.ts:172`) | B | NO | Short system titles. |
| `announcements/announcement.controller.ts:17`, `:23` | `GET /announcements`, management list | `list`, `management` | `announcements/announcement.dto.ts:43`, `:71` `q?` (+`:66` `filter`) | core | request-scoped | n/v | `contains` (`announcements/announcement.service.ts:88`) | B | YES | Bodies are prose. |
| `announcements/announcement.controller.ts:74` | `GET /announcements/:id/read-report` | `readReport` | `ReadReportQueryDto` | core | request-scoped | n/v | n/a (no text param found) | B | NO | Read-receipt report. |
| `trash/trash.controller.ts:33-35` | `GET /trash` | `list` | inline `@Query('entityType'/'search'/'cursor')` (`trash.controller.ts:33-35`) | core | request-scoped | **none — no `@Roles` on the route** † | `contains` (`trash/trash.service.ts:100`) | B | NO | Bounded list of deleted rows. |
| `modules/cms/blog/blog.controller.ts:110-112`, `:153-158`, `:203-207` | `GET /blog/…` (public + admin) | list handlers | inline `@Query('q'/'category'/'tag'/'status'/'cursor'/'limit')` | cms / `cms_db` | n/a (public) / admin | n/v | `contains` (`modules/cms/blog/blog.repository.ts:57`) | B | YES | Article bodies; already exposes `q`. |
| `calendar/calendar.controller.ts:72`, `:84` | `GET /calendar/month`, `GET /calendar/reminders` | `month`, `listReminders` | `CalendarMonthQueryDto`, `ReminderQueryDto` | core | request-scoped | n/v | no text param found | B | NO | Date window only. |
| `support/support.controller.ts:89`, `:173` | `GET /tickets`, `GET /tickets/:id/comments` | `list`, comments | `TicketQueryDto`, `TicketCommentQueryDto` | core | request-scoped + agent flag (`search/search-authorizer.service.ts`) | n/v | no text param found | B | NO | **No server-side text search on tickets** — tickets are reachable only through `GET /search` (`TICKET`, `TICKET_COMMENT`). |
| `messaging/messaging.controller.ts:73`, `:120` | `GET /conversations`, `GET /conversations/:id/messages` | `list`, messages | `ConversationQueryDto`, `MessageQueryDto` | core | membership (`search/search-authorizer.service.ts`) | n/v | no text param found (`conversation.dto.ts:49` is a create field) | B | NO | Same: no server text search; `MESSAGE`/`CONVERSATION` only via `GET /search`. |
| `observability/observability.controller.ts:101`, `:107`, `:128`, `:134` | `GET /observability/logs|audit|security|lifecycle` | 4 handlers | `ApplicationLogQueryDto`, `AuditEventQueryDto`, … | observability / `observability` | admin | n/v | `contains` (`observability/dto/observability-query.dto.ts` — 1 insensitive hit) | B | NO | Operator forensics; exact tokens matter. |
| `home-inbox/home-inbox.controller.ts:13` | `GET /home-inbox` | `list` | `HomeInboxQueryDto` | core | request-scoped | n/v | n/a (aggregated list) | B | NO | Aggregator, not a search. |
| `platform/entitlement/module-feature.controller.ts:108`, `:129` | `GET …/feature-tenants` | list | `ListFeatureTenantsQueryDto` | core | admin | n/v | n/a | B | NO | Admin enumeration. |
| `pricing/admin-pricing-rules.controller.ts:96` | `GET …/estimates` | `listEstimates` | `ListEstimatesQueryDto` | platform | admin | n/v | n/a | B | NO | Admin list. |
| `commercial-documents/admin-commercial-documents.controller.ts:64` | `GET …/commercial-documents` | `list` | `ListCommercialDocumentsQueryDto` | platform | admin | n/v | n/a | B | NO | Admin list. |
| `integrations/integration.controller.ts:83` | `GET /integrations` | list | inline `limit/cursor` | platform | admin | n/v | n/a | N/A | NO | Pagination only. |
| `module-platform/module-provisioning.controller.ts:154` | `GET …/provisioning` | list | inline `take` | platform | admin | n/v | n/a | N/A | NO | Pagination only. |
### 3.1 hr (all module-gated; feature gate only where marked)

| controller:line | route | handler | DTO:line + params | module / db | tenant scoping | guards | match (file:line) | cat | sem? | reason |
|---|---|---|---|---|---|---|---|---|---|---|
| `modules/hr/employees/employees.controller.ts` (2 `@Query`) | `GET /hr/employees` | list | `modules/hr/dto/hr-query.dto.ts:34` `search?` | hr / `hr_db` | repository tenant filter | n/v | `contains` (`modules/hr/employees/employees.repository.ts:96`) | B | YES | Names + titles. |
| `modules/hr/positions/positions.controller.ts` (1 `@Query`) | `GET /hr/positions` | list | shares `hr-query.dto.ts:34` | hr | tenant | n/v | `contains` (`modules/hr/positions/positions.repository.ts:63`) | B | limited | Controlled vocabulary. |
| `modules/hr/organization/organization.controller.ts` (1 `@Query`) | `GET /hr/organization` | tree | shares `hr-query.dto.ts:34` | hr | tenant | n/v | `contains` (`modules/hr/organization/organization.repository.ts:78`) | B | YES | Unit names. |
| `modules/hr/leave/leave-requests.controller.ts` (3 `@Query`) | `GET /hr/leave-requests`, `/me`, `/team` | lists | `hr-query.dto.ts:34`; create field `modules/hr/dto/leave.dto.ts:319` `name?` | hr (+ feature `leave`) | self / team scope by actor | `@Roles(Permissions.HR_LEAVE_READ)`-family † | `contains` (`modules/hr/leave/leave.repository.ts:353`) | B | NO | State/date driven. |
| `modules/hr/leave/leave-types.controller.ts` (1 `@Query`) | `GET /hr/leave-types` | list | — | hr | tenant | n/v | n/a | B | NO | Tiny enum table. |
| `modules/hr/leave-policy/leave-policies.controller.ts` (1 `@Query`) | `GET /hr/leave-policies` | list | — | hr | tenant | n/v | n/a | B | NO | Policies by name. |
| `modules/hr/mission/mission.controller.ts` (6 `@Query`) | `GET /hr/missions`, `/me`, `/team` | lists | `modules/hr/dto/mission.dto.ts:371` `name?` | hr (+ feature `mission`) | self / team | n/v | not in the `insensitive` scan → `n/v` | B | NO | State/date driven. |
| `modules/hr/attendance/attendance.controller.ts` (2 `@Query`) | `GET /hr/attendance`, `/hr/attendance/me` | lists | `:126`-style inline | hr (module only — **no attendance feature**) | self vs. all | **`@RequiresModule(HR_MODULE_ID)` + `@Roles(Permissions.HR_ATTENDANCE_READ)`**; `/me` → **`@Roles(Permissions.HR_ATTENDANCE_READ_SELF)`** † | `contains` (`modules/hr/attendance/attendance.repository.ts:84`) | B | NO | Punch-clock rows. |

### 3.2 inventory

| controller:line | route | handler | DTO:line + params | module / db | tenant scoping | guards | match (file:line) | cat | sem? | reason |
|---|---|---|---|---|---|---|---|---|---|---|
| `modules/inventory/item/item.controller.ts` (1 `@Query`) | `GET /inventory/items` | list | `modules/inventory/item/item.dto.ts:111` `search?` (+`:64` `name?`) | inventory / `inventory_db` (+ feature `stock`) | repository tenant filter | n/v | `contains` (`modules/inventory/item/item.repository.ts:46`) | B | **YES** | Free-text item catalogue. |
| `modules/inventory/stock/stock.controller.ts` (8 `@Query`, incl. `:126` `warehouseId`) | `GET /inventory/stock/*` | balances, overview, movements, counts | `modules/inventory/stock/stock.dto.ts:267`, `:296`, `:315`, `:361` `search?` | inventory (+ `stock`) | repository tenant filter | n/v | `contains` ×10 (`modules/inventory/stock/stock.repository.ts:216`) | B | **YES** | Densest `contains` implementation in the codebase. |
| `modules/inventory/warehouse/warehouse.controller.ts` (1 `@Query`) | `GET /inventory/warehouses` | list | `modules/inventory/warehouse/warehouse.dto.ts:46`, `:63`, `:88`, `:95` | inventory (+ `stock`) | tenant | n/v | `contains` (`modules/inventory/warehouse/warehouse.repository.ts:44`) | B | NO | Few short codes. |
### 3.3 commerce

| controller:line | route | handler | DTO:line + params | module / db | tenant scoping | guards | match (file:line) | cat | sem? | reason |
|---|---|---|---|---|---|---|---|---|---|---|
| `modules/commerce/supplier/supplier.controller.ts:65` | `GET /commerce/suppliers` | `list` | `ListSuppliersQueryDto` (`supplier.dto.ts:122` `name?`; shared `modules/commerce/dto/commerce-query.dto.ts:51` `search?`) | commerce / `commerce_db` (+ feature `purchase`) | repository tenant filter | `@Roles(Permissions.COMMERCE_READ)` † | `contains` (`modules/commerce/supplier/supplier.repository.ts:140`) | B | **YES** | Company names. |
| `modules/commerce/supplier/supplier.controller.ts:131`, `:142` | `GET /commerce/suppliers/:id/…` | sub-lists | `CommercePageQueryDto` (`commerce-query.dto.ts:51`) | commerce | tenant | n/v | `n/v` | B | NO | Detail sub-lists. |
| `modules/commerce/purchase/purchase.controller.ts:102` | `GET /commerce/purchase-documents` | `list` | `ListPurchaseDocumentsQueryDto` (`commerce-query.dto.ts:51`) | commerce (+ `purchase`) | repository tenant filter | n/v | `contains` (`modules/commerce/purchase/purchase.repository.ts:161`) | B | YES | Free-text subjects. |
| `modules/commerce/purchase/purchase.controller.ts:254`, `:293` | `…/timeline`, `…/history` | timeline, history | `PurchaseTimelineQueryDto`, `PurchaseHistoryQueryDto` | commerce | tenant | n/v | `n/v` | B | NO | Actor/date timeline. |
| `modules/commerce/payment/payment-history.controller.ts:69` | `GET /commerce/payment-history` | list | `ListPaymentsQueryDto` | commerce | tenant | n/v | `contains` ×9 (`modules/commerce/payment/payment-history.repository.ts:160`) | B | NO | Numeric ledger. |
| receiving list (`modules/commerce/receiving/receiving-history.repository.ts:384`) | `GET /commerce/receiving-*` | list | shared `commerce-query.dto.ts:51` | commerce | tenant | n/v | `contains` | B | NO | Numeric. |
| returns list (`modules/commerce/returns/return-history.repository.ts:428`) | `GET /commerce/return-*` | list | shared | commerce | tenant | n/v | `contains` | B | NO | Numeric. |
| `modules/commerce/commercial/commercial.controller.ts:92`, `:133`, `:217`, `:244` | `GET /commerce/commercial-*` | 4 lists | `CommercePageQueryDto`, `CommercialDocumentQueryDto` (`commercial.dto.ts:158` `name?`) | commerce | tenant | n/v | `contains` (`commercial-configuration.repository.ts:190`) | B | NO | Configuration names. |
| `modules/commerce/quotation/quotation.controller.ts:87` | `GET /commerce/price-quotations` | `list` | `ListQuotationsQueryDto` | commerce | tenant | n/v | `n/v` | B | limited | Supplier + item text. |
| `modules/commerce/workflow/workflow-configuration.controller.ts:101`, `:147`; `workflow-execution.controller.ts:74`; `workflow-line-routing.controller.ts:91` | `GET /commerce/workflow-*` | 4 lists | `List*QueryDto` | commerce | tenant | n/v | `contains` (`workflow-configuration.repository.ts:274`, `workflow-line-routing.repository.ts:119`) | B | NO | Admin config. |
| `modules/commerce/completion/purchase-completion-policy.controller.ts:93` | `GET /commerce/completion-policies` | `list` | `ListPurchaseCompletionPoliciesQueryDto` | commerce | tenant | n/v | `contains` (`purchase-completion-policy.repository.ts:108`) | B | NO | Policy names. |
| `modules/commerce/pending/pending-decisions.controller.ts:44` | `GET /commerce/pending-decisions` | `list` | `CommercePageQueryDto` | commerce | tenant | n/v | n/a | B | NO | Decision queue. |
### 3.4 financial / production / correspondence

| controller:line | route | handler | DTO:line + params | module / db | tenant scoping | guards | match (file:line) | cat | sem? | reason |
|---|---|---|---|---|---|---|---|---|---|---|
| `modules/financial/check-request/check-request.controller.ts` (2 `@Query`) | `GET /financial/check-requests` | `list`, register | `modules/financial/check-request/check-request.dto.ts:218` `search?` | financial / `financial_db` (+ feature `check-request`) | repository tenant filter | n/v | `contains` (`modules/financial/check-request/check-request.repository.ts:281`) | B | limited | Payee description only. |
| `modules/production/bom/bom.controller.ts` (2 `@Query`) | `GET /production/boms` | `list`, item search | `modules/production/bom/bom.dto.ts:266` `search?`; `bom-item.dto.ts:200` `search?` | production / `production_db` (+ feature `bom`) | repository tenant filter | n/v | **`n/v`** — production has no `mode: 'insensitive'` hit | B / **C** | YES | Product + part names; **match implementation unverified** (§5). |
| `modules/production/bom-change/bom-change.controller.ts` (2 `@Query`) | `GET /production/bom-changes` | `list`, detail search | `modules/production/bom-change/bom-change.dto.ts:212` `search?` | production (+ `bom`) | tenant | n/v | `n/v` | B | limited | Change reasons. |
| `modules/correspondence/correspondence.controller.ts:99` | **`GET /correspondence/search`** | `search` | `modules/correspondence/dto/letter.dto.ts:243` `q?` (+`:412`, `:468` list variants; `:450` `name?`) | correspondence / `correspondence_db` | visibility predicate in service, not tenant-wide | **`@UseGuards(JwtAuthGuard)` only — no `@RequiresModule`, no `@RequiresFeature`, no `@Roles`** † | `contains` ×17 (`modules/correspondence/correspondence.service.ts:1368`) | B | **YES** | The only endpoint with real relevance ordering (`order=relevant`) and a measured `tookMs`. |
| `modules/correspondence/correspondence.controller.ts:112`, `:176`, + others | `GET /correspondence/drafts`, `/sent`, inbox | lists | `CorrespondenceQueryDto` (`:303` `folderId`, `:450` `name?`) | correspondence | per-user | JWT only † | `contains` (`correspondence.service.ts:1368`) | B | YES | Same data, different window. |

### 3.5 reporting (10 read-only controllers, all module/feature gated)

| controller:line | route | DTO:line + `search?` | module / feature | guards | match | cat | sem? |
|---|---|---|---|---|---|---|---|
| `modules/reporting/purchase-report.controller.ts:64` (+`:78` xlsx, `:89` docx, `:105` aging, `:137` timeline) | `GET /reporting/commerce/purchase-documents` | `purchase-report.dto.ts:42` | commerce / `purchase` | `@Roles(Permissions.COMMERCE_READ)` † | `contains` (`purchase.repository.ts:161`) | B | NO |
| `modules/reporting/payment-history-report.controller.ts` (3 `@Query`) | `GET /reporting/commerce/payment-history` | `payment-history-report.dto.ts:51` | commerce / `purchase` | † | `contains` (`payment-history.repository.ts:160`) | B | NO |
| `modules/reporting/receiving-report.controller.ts:54`, `:61`, `:72` | `GET /reporting/commerce/receiving` | `receiving-report.dto.ts:65` | commerce / `purchase` | † | `contains` (`receiving-history.repository.ts:384`) | B | NO |
| `modules/reporting/return-lifecycle-report.controller.ts:54`, `:61`, `:72`, `:96` | `GET /reporting/commerce/return-lifecycle` | `return-lifecycle-report.dto.ts:48` | commerce / `purchase` | † | `contains` (`return-history.repository.ts:428`) | B | NO |
| `modules/reporting/check-request-report.controller.ts` (4 `@Query`) | `GET /reporting/financial/check-requests` | `check-request-report.dto.ts:29` | financial / `check-request` | `@Roles(Permissions.FINANCIAL_CHECK_READ)` † | `contains` (`check-request.repository.ts:281`) | B | NO |
| `modules/reporting/hr-personnel-traffic-report.controller.ts` (4 `@Query`) | `GET /reporting/hr/personnel-traffic` | `hr-personnel-traffic-report.dto.ts:70` | hr / **module only** | `@Roles(Permissions.HR_ATTENDANCE_READ)` † | `contains` (`attendance.repository.ts:84`) | B | NO |
| `modules/reporting/hr-leave-report.controller.ts` (4 `@Query`) | `GET /reporting/hr/leave-requests` | **no text param** | hr / `leave` | `@Roles(Permissions.HR_LEAVE_READ)` † | `contains` (`leave.repository.ts:353`) | B | NO |
| `modules/reporting/hr-mission-report.controller.ts` (4 `@Query`) | `GET /reporting/hr/mission-requests` | **no text param** | hr / `mission` | `@Roles(Permissions.HR_MISSION_READ)` † | `n/v` | B | NO |
| `modules/reporting/production-report.controller.ts:67`, `:81`, `:92`, `:116` | `GET /reporting/production` | `production-report.dto.ts:43` | production / `bom` | `@Roles(Permissions.PRODUCTION_BOM_READ)` † | `n/v` | B | NO |
| `modules/reporting/production-bom-change-report.controller.ts:66`, `:82`, `:96`, `:121` | `GET /reporting/production/bom-change-requests` | `production-bom-change-report.dto.ts:75` | production / `bom` | † | `n/v` | B | limited |
---

## 4. Cross-reference — frontend surface → backend endpoint

| Frontend surface | Endpoint it reaches | Backend row (§3) |
|---|---|---|
| `CoreGlobalSearch` | `GET /search` | 3.0 row 1 (**A**) |
| `CoreDirectoryView`, member picker, `CorrReferralDialog` | `GET /users/directory` | 3.0 row 2 |
| `CoreNotificationsView` | `GET /notifications` | 3.0 row 4 |
| `CoreAnnouncements` | `GET /announcements` | 3.0 row 5 |
| `CoreSurveysView` | `GET /surveys` | 3.0 row 3 |
| `CoreTrashView` | `GET /trash` | 3.0 row 7 |
| `CoreMessagesView` | `GET /conversations` (+ client filter) | messaging row — **no text param** |
| `CoreModulesList` | `GET /modules` (client filter) | not in §3 (no text param) |
| `CoreDashboardActionWidgets` | **none** | **none — category D has zero backend** |
| `HrEmployeesView` | `GET /hr/employees` | 3.1 row 1 |
| `HrPositionsView` | `GET /hr/positions` | 3.1 row 2 |
| `HrLeaveView`, `HrMyAttendanceView` | `GET /hr/leave-requests/{me,team}`, `GET /hr/attendance/me` | 3.1 rows 4, 8 |
| `HrAttendanceView`, `HrTrafficReportView` | `GET /hr/attendance`, `GET /reporting/hr/personnel-traffic` | 3.1 row 8, 3.5 |
| `HrOrganizationView`, `HrOrganizationChartStudio` | `GET /hr/organization` | 3.1 row 3 |
| `CorrSearchView` | `GET /correspondence/search` + `/stats` | 3.4 correspondence row |
| `CorrLetterList/Archive/Drafts/Sent` | `GET /correspondence` (+ client filter) | 3.4 last row |
| `InventoryItemsView` | `GET /inventory/items` | 3.2 row 1 |
| `InventoryStockView`, `InventoryMovementsView`, `InventoryCountsView` | `GET /inventory/stock/*` | 3.2 row 2 |
| `InventoryWarehousesView` | `GET /inventory/warehouses` | 3.2 row 3 |
| `CommerceSupplierListView`, `CommerceSupplierPicker` | `GET /commerce/suppliers` | 3.3 row 1 |
| `CommercePurchaseListView`, `CommerceHomeView` | `GET /commerce/purchase-documents` | 3.3 row 3 |
| `CommercePurchaseDetailView` (history) | workflow instances + history | 3.3 rows 4, 10 |
| `ProductionBomListView`, `ProductionBomChangeDetailView` (item picker) | `GET /production/boms` | 3.4 row 2 |
| `ProductionBomChangeListView` | `GET /production/bom-changes` | 3.4 row 3 |
| `CheckRequestListView` | `GET /financial/check-requests` + register summary | 3.4 row 1 |
| `ReportingView` / `PurchaseReportView` | `GET /reporting/commerce/purchase-documents` | 3.5 row 1 |
| `PaymentHistoryReportView` / `ReceivingReportView` / `ReturnLifecycleReportView` | `GET /reporting/commerce/{payment-history,receiving,return-lifecycle}` | 3.5 rows 2–4 |
| `ProductionReportView` / `ProductionBomChangeReportView` | `GET /reporting/production[/bom-change-requests]` | 3.5 rows 9–10 |
| `HrPersonnelTrafficReportView` | `GET /reporting/hr/personnel-traffic` | 3.5 row 6 |
| `HrLeaveReportView` / `HrMissionReportView` | `GET /reporting/hr/{leave,mission}-requests` | 3.5 rows 7–8 |
| `BlogListView` | `GET /blog/...?q=` | 3.0 blog row |
| `CommerceWorkflowSettings` / `VersionList` | `GET /commerce/workflow-*` | 3.3 row 10 (**route `n/v`**) |
---

## 5. Gaps and anomalies

### 5.1 Category D (action discovery) has no backend at all
The only "describe what you want to do" input in the web app is the dashboard widget filter
(`components/core/CoreDashboardActionWidgets.tsx:446`), and it filters a hard-coded array — it never
calls the API. **Every capability is discoverable only by knowing which module page to open.** This is
the gap PHASE P-INTENT closes: the catalogue now lives at
`apps/api/src/search/intent/intent-catalogue.ts` (**46** distinct `id:` entries across 8 module
namespaces: commerce, core, correspondence, financial, hr, inventory, production, reporting) and is
returned as the `intents` field of the `GET /search` response
(`search/search.types.ts:116`, mirrored in `apps/web/src/lib/search-api.ts:148`) — **not** a separate
`/search/intents` route; there is no such route.

### 5.2 Two module surfaces look searchable but have NO server-side text search
- **Tickets** — `support/support.controller.ts:89` takes `TicketQueryDto`, which declares no text
  field (it did not appear in the DTO scan). Subject/body are reachable **only** through
  `GET /search` (`TICKET`, `TICKET_COMMENT`).
- **Messages/conversations** — `messaging/messaging.controller.ts:73`, `:120` take query DTOs with no
  text field (`messaging/dto/conversation.dto.ts:49` `name?` is a *create* field). `CoreMessagesView`
  therefore filters only the page it already loaded.

Consequence: the two highest-value private corpora are **not reachable per-module**; they must go
through the global index.

### 5.3 Duplicate / near-duplicate endpoints (semantics must not be added to all of them)
- `GET /commerce/purchase-documents` (`purchase.controller.ts:102`), the report variant
  (`purchase-report.controller.ts:64`) and the two export variants (`:78`, `:89`) all read the same
  rows through `purchase.repository.ts:161`. Making one semantic and not the others yields two
  different notions of "matching" for one document set.
- `GET /hr/attendance` (`attendance.controller.ts`) and `GET /reporting/hr/personnel-traffic`
  share `attendance.repository.ts:84`.
- Supplier text is matched at three sites (`supplier.repository.ts:140` + handlers `:131`, `:142`), so
  a supplier can be found from one surface and not another.

### 5.4 Endpoints whose search is genuinely unsafe to make semantic
- **`GET /trash`** — the route carries **no `@Roles(...)`** (verified) and `trash.service.ts:100`
  searches titles of deleted rows. Fuzzy recall would widen what a user can *learn about* other
  people's deleted items; the bounded list is the safe design.
- **`GET /observability/{logs,audit,security,lifecycle}`** — operator forensics: exact tokens and
  exact time bounds are the point; fuzzy recall undermines an audit answer.
- **`GET /commerce/workflow-*`, `/commerce/commercial-*`** — configuration identifiers that other
  records reference **by exact string**; a fuzzy match invites acting on the wrong workflow version.
- **`GET /financial/check-requests`** — money. `search?` matches a payee description; a semantic false
  positive means acting on the wrong payment request.

### 5.5 Surfaces that look like search and are not (recorded so they are not "fixed" by mistake)
`CoreJalaliDatePicker.tsx:144`, `CoreMessagesView.tsx:1613` (emoji), `CoreTicketDetailView.tsx:677`
(file chooser), `KpiListView.tsx:270` (period), `CoreAnnouncements.tsx:1035`/`:1237` (audience),
`HrAttendanceView.tsx:630`/`:699` and `HrTrafficReportView.tsx:685`/`:734` (date range only),
`inventory-kit.tsx:499`, `InboxRow.tsx:291`.
### 5.6 What could NOT be determined in this pass (`UNKNOWN`)
1. **Production match implementation.** `bom.dto.ts:266`, `bom-item.dto.ts:200`,
   `bom-change.dto.ts:212` declare `search?`, but no `mode: 'insensitive'` appears anywhere under
   `modules/production/**`. Either a different operator is used, or the parameter is accepted and
   ignored. **To resolve:** read the Prisma `where` builder in `production/bom/**` for `contains`.
2. **HR mission match implementation** — same shape (`mission.dto.ts:371` `name?`), no `insensitive`
   hit under `modules/hr/mission/**`.
3. **Guards marked `n/v`** in §3 (~30 handlers). **To resolve:** one
   `Select-String -Pattern '@Roles|@RequiresModule|@RequiresFeature' -Context 0,1` per controller.
4. **Exact route of the commerce workflow settings pages** (`CommerceWorkflowSettings.tsx:231`,
   `CommerceWorkflowVersionList.tsx:225`) — no `page.tsx` under `app/home/commerce/**` imports them;
   they may render from `/home/settings`. **To resolve:** grep the import site.
5. **`POST`/`PATCH` body fields that look like search** — outside the `@Query` scan. The DTO scan did
   catch `name?` create fields (`item.dto.ts:64`), and a create-form field is not a search surface.
6. **Public/unauthenticated surfaces** were not enumerated; only `/home/blog` was inventoried.

### 5.7 Confidence

| Area | Confidence | Basis |
|---|---|---|
| Frontend surface list | **high** | `type="search"` scan (41 hits) + `data-testid` scan (95 hits); every row cited |
| Frontend server-vs-client | **high** for the 12 `*-api.ts` files read directly; **medium** elsewhere (inferred from the api layer's declared params) |
| Backend route + DTO + param names | **high** | every row cites a controller line and a DTO line |
| Backend match implementation | **high** for the 28 files with `mode: 'insensitive'`; **UNKNOWN** for production/mission |
| Guard decorators | **high** for the ~12 marked `†`; **`n/v`** for the rest |
| Category assignment | **high** (A/B/C/D are structural); the `sem?` column is a **recommendation**, not a fact |

**Bottom line for the search project.** The ERP has **one** retrieval-grade surface (`GET /search`),
**34** module endpoints doing substring matching over their own tables, **7** entity pickers that
re-implement list search inside forms, and **zero** server support for the category users actually
think in ("what can I do here"). Platform-wide semantic search therefore has to be built **through the
`SEARCH_SOURCE_PORT` seam** (`apps/api/src/platform/search-source/search-source.contract.ts`; two
registered sources as of phase HR-SEARCH-1 — `commerce.purchase-document` and `hr.leave-request`,
`apps/api/src/modules/hr/leave/leave-search-source.service.ts`) rather than by teaching 34 repositories to
embed — §5.3 shows the same rows are already reachable from three endpoints with three different
matching rules, so per-repository embedding would multiply the inconsistency instead of removing it.