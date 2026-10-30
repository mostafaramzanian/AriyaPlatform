# Phase 7.16 — Realtime acceptance closure (evidence reconciliation, no re-test)

**Observation instant of every "as of" claim below:** `2026-10-27T18:40:52Z` (22:10:52 `+03:30` local).
**Workspace:** `E:\Ariya-Dev` — note that the session's working directory
`C:\Users\ramza\.cline\worktrees\1f416\Ariya-Dev` **does not exist as a filesystem tree** (verified by
`Test-Path`); every path in this report is the `E:\` one, which is the tree that was actually read.
**Branch/HEAD:** `ui-redesign` / `6ebdb4cab95fe757caa791705449156e3ca13481` — unchanged this phase;
`git status --porcelain` = 831 entries, staged = 0, stashes = 0.
**Environment of every result cited:** Development only — web `http://localhost:13000`, api
`http://localhost:13001/api/v1`, tenant `tenant-test-1`, a single API instance, in-process connection
registry. No production-like run is claimed anywhere in this document.

## 0. What this phase did, and what it deliberately did not do

This is an **evidence reconciliation**. It maps the existing realtime acceptance matrix
(`PHASE-7.8-REALTIME-ACCEPTANCE-MATRIX.md`) onto the artifacts that actually exist in the tree, and it
corrects the matrix where the artifact base is different from what 7.8 recorded.

| Did | Did not |
| --- | --- |
| Read product source, specs, harnesses, evidence JSONs, prior reports (read-only globs/`Select-String`/`Get-FileHash`) | Run **any** test — no jest, no live harness, no browser run |
| Re-derive every subscription site and every publisher call site from source, with line numbers | Modify product source, schema, migrations, database rows, users, or runtime configuration |
| Verify existence, run id and recorded verdict of every artefact it cites | Restart any service, activate any relay, or touch `.env*` |
| Name the precise gap for each surface that is not live-proven, plus the smallest test that closes it | Change the git state (no stage/commit/push/stash/reset/checkout) and no broad re-test of passing suites |

**Separation guard, stated explicitly:** the nine historical audit-outbox events of Phase 7.15 are an
**audit-plane** matter. Their scheduled read-only collection
(`sched_80d2c221-1b6d-4da0-8f44-83a3fb59487a`, one-time, `2026-10-28T16:15:00Z`) is not part of this
matrix, is not affected by it, and is not mentioned as evidence by any row below.

### 0.1 Rules of evidence used here (E-classes)

A row is called **LIVE ACCEPTED** only on evidence of class **E1**. Everything weaker is labelled with
the class it actually has, never upgraded.

| class | what it is | what it can prove |
| --- | --- | --- |
| **E1** | a live-browser run in this repo that produced a **persisted verdict artifact** (run id + verdict string + timestamps), on the real stack | receipt **and** re-read **and** repaint in a real browser — i.e. the acceptance claim |
| **E2** | a live-browser run that **left no artifact** (script only, results never recorded) | nothing that may be counted — recorded below as unrecoverable, with the reason |
| **E3** | a component/jsdom spec that mounts the **real** `RealtimeProvider` + the **real** view and asserts re-read + repaint | the consumer leg (version → effect → fetch → repaint), **not** the transport |
| **E4** | a unit/API spec of the publisher or of the audience rule | who is published to, and who is not — never that a browser received anything |
| **E5** | a document claim with no artifact behind it | nothing; listed only so it cannot be mistaken for evidence |

## 1. The transport map, re-derived from source (not from the matrix)

There is exactly **one** server gateway and **two** client wrappers. 7.8 treated the messaging row as if
the `RealtimeProvider` mapping were the whole story; it is not.

| link | location | verified fact |
| --- | --- | --- |
| the single socket endpoint | `components\providers\RealtimeProvider.tsx:206` — `new WebSocket(messagingSocketUrl(token))` | the provider and the chat client connect to the **same** `/ws/messaging` gateway (`lib\messaging-socket.ts:67,131`) |
| server gateway + registry | `apps\api\src\messaging\messaging.gateway.ts:79`, `connection-registry.ts:43,92`, `connection-registry.module.ts:16` | one **in-process** registry (`publishToUsers`), i.e. fan-out is bounded by the process |
| event → channel (provider) | `RealtimeProvider.tsx:53-67` | `notification.created`→`notifications`+`inbox`; `announcement.published`→`announcements`+`inbox`; `message.created`→`messaging`+`inbox`; `conversation.updated`→`messaging`; `request.created`/`request.status_changed`/`approval.pending`/`reminder.created`→`inbox`; `inventory.changed`/`cms.changed`→`shared` |
| unknown event | `RealtimeProvider.tsx:176` | bumps nothing (a newer server cannot break an older client) |
| dedupe | `RealtimeProvider.tsx:130-174` | one **replay key** (event + row + transition) delivered once per 60 s window; a second *transition* on the same row is delivered again |
| reconnect resync | `RealtimeProvider.tsx:209-215` | on `open`, **every** channel bumps once — each consumer re-reads its own authorized endpoint; frames are never replayed |
| chat client | `lib\messaging-socket.ts` + `components\core\CoreMessagesView.tsx:24,173,226` | separate wrapper: `conversation.subscribe` is the authorization probe, `onStatusChange`, exponential backoff, gap re-read over HTTP |
| `'messaging'` channel consumers in web source | search of all `*.ts(x)` for `'messaging'` | **none in production code** — only `RealtimeProvider.tsx:41,53,59` and its spec. The chat UI is refreshed by `MessagingSocket` handlers, not by a version bump |

**Consequence for the matrix.** A `message.created` frame *does* reach the provider (`'inbox'` bump →
`CoreDashboardActionWidgets:349`, `CoreHomeMetrics:57` re-read), but the chat surface that the messaging
row is really about is driven by a different client path with its own tests. Those are **two different
acceptance questions**, and 7.8 mixed them in one row.

### 1.1 Subscription sites, re-derived (production source, as of the observation instant)

`useRealtimeVersion(...)` sites — **31 call sites in 29 components** (counted; excludes the definition at
`RealtimeProvider.tsx:330`). Grouped by channel:

| channel | consumers (file:line) |
| --- | --- |
| `inbox` | `financial\CheckRequestListView.tsx:74` · `hr\HrAttendanceView.tsx:257` · `hr\HrMyAttendanceView.tsx:241` · `hr\HrMyAttendanceView.tsx:983` & `:1080` (both inside `HrSelfRequestsView`, exported at `:950`, rendered by `HrRequestWorkspaceView.tsx:83`) · `hr\HrTrafficReportView.tsx:292` · `hr\HrLeaveTeamView.tsx:79` · `hr\HrLeaveApprovalView.tsx:265` · `hr\HrMissionTeamView.tsx:79` · `hr\HrMissionApprovalView.tsx:161` · `reporting\HrPersonnelTrafficReportView.tsx:158` · `commerce\CommercePurchaseDetailView.tsx:257` · `commerce\CommerceTasksView.tsx:143` · `production\ProductionBomListView.tsx:154` · `production\ProductionBomDetailView.tsx:87` · `production\ProductionBomChangeListView.tsx:131` · `production\ProductionBomChangeDetailView.tsx:130` · `core\CoreDashboardActionWidgets.tsx:349` · `core\CoreHomeMetrics.tsx:57` |
| `notifications` | `core\CoreNotificationBell.tsx:89` · `core\CoreDashboardWidgets.tsx:185` |
| `announcements` | `core\CoreAnnouncements.tsx:184` |
| `shared` | `admin\BlogEditForm.tsx:81` · `admin\BlogListView.tsx:83` · `inventory\Inventory{Counts:127,Home:209,Items:110,Movements:262,Stock:136,Transfers:176,Warehouses:135}View.tsx` |
| `messaging` | **none** (see §1) |

Surfaces with **no subscription at all** (verified by the same exhaustive search — 0 references to
`useRealtimeVersion`/`RealtimeProvider`): `core\CoreNotificationsView.tsx` (the notifications **page**),
`hr\HrLeaveView.tsx` (leave **organization** tab). `components\marketing\BlogLiveRefresh.tsx` uses a
different transport (`revalidateBlog` over fetch) and stays outside this matrix, exactly as 7.8 scoped it.

### 1.2 Publishers, re-derived (post-commit, minimal payload, fail-closed)

| event | publisher (file:line) | audience rule |
| --- | --- | --- |
| `announcement.published` | `announcements\announcement.service.ts:201` — after the tx resolves | `ALL`→tenant users, `USERS`→explicit recipients, `GROUPS`→nobody; payload `{id,title,publishedAt}`; empty audience ⇒ no publish |
| `notification.created` | `notifications\notification.service.ts:257` | exactly the recipient `[user.id]`; payload is a hint, never the body |
| `message.created`, `conversation.updated`, `message.read`, `typing.changed`, `presence.changed` | `messaging\messaging.service.ts:678,451,491,684,746,756,776,795` | conversation members minus the actor |
| `cms.changed` | `modules\cms\cms-realtime.ts:47` | tenant's `blog.read` holders |
| `inventory.changed` | `modules\inventory\inventory-realtime.ts:43` | `inventory.read` holders, actor removed, deduped |
| `request.status_changed` — check-request | `modules\financial\check-request\check-request.service.ts:325-330` (one private `fanout()`, the module's only publish call site; submit's approvers resolved at `:649-652` through the real RBAC graph) | row requester, or `financial.check.approve` holders on submit; actor removed; empty ⇒ silent |
| `request.created` / `request.status_changed` — leave | `modules\hr\leave\leave.service.ts:480` / `:915` (private `fanout` at `:508`); `leave-approval.service.ts:446` | routed manager / requester / still-open approvers; actor excluded |
| `request.created` / `request.status_changed` — mission | `modules\hr\mission\mission.service.ts:798` / `:563` (private `fanout` at `:589`); `mission-approval.service.ts:445` | resolved approver / requester + open approvers; actor excluded |
| `request.status_changed` — attendance | `modules\hr\attendance\attendance.service.ts:551` | subject's login + current manager + `hr.attendance.read` holders |
| `request.status_changed` — production | `modules\production\bom\bom.service.ts:676`; `bom-change\bom-change.service.ts:841` | BOM-change audience, actor excluded |

**Two corrections to 7.8 already visible here:** (a) the inventory publisher exists and is tested (7.8
recorded it as "not verified in this pass"); (b) the `reminder.created` and `approval.pending` mappings in
`RealtimeProvider.tsx:63-64` have **no publisher anywhere in `apps\api\src`** — the only event names
emitted by the API are the ones tabulated above. Those two mappings are inert, which is safe but should
not be read as coverage.

## 2. Evidence inventory: what exists, what was examined and rejected, and why

### 2.1 E1 — live runs with a persisted verdict (the only rows allowed to say LIVE ACCEPTED)

Every artifact below was opened at the observation instant; the run id, the verdict string and the
timestamps are quoted **as recorded inside the artifact**, not as reported by a document.

| artifact (path in `E:\Ariya-Dev\`) | run id | recorded verdict | run window (inside the artifact) |
| --- | --- | --- | --- |
| `apps\web\p76-live-p76-1793107484266.json` | `p76-1793107484266` | `LIVE E2E PASS` | 13:24:44.271Z → 13:25:12.732Z |
| `apps\web\p76-live-p76-1793107360256.json` | `p76-1793107360256` | `LIVE E2E PASS` (reason: "every check in the chain passed") | … → 13:23:08.114Z |
| `apps\web\p76-live-p76-1793107138829.red-harness-filter-bug.json` | `p76-1793107138829` | `FAILED` — reason "STEP 1 every read issued before the punch answered 0 rows" (recorded in 7.8 as a **harness bug**, not a product failure) | … → 13:19:27.073Z |
| `apps\web\p74-live-p74-mvqj4yc8.json` | `p74-mvqj4yc8` | `LIVE E2E PASS` | 10:15:26.953Z → 10:17:51.891Z (20 steps) |
| `apps\web\p74-live-p74-mvqo3v3e.json` | `p74-mvqo3v3e` | `LIVE E2E PASS — STANDARD PRODUCT PATH` | 12:34:34.159Z → 12:36:02.691Z (22 steps) |
| `apps\web\p73-live-p73-r6.json` | `p73-r6` | `ok: true` (5 steps, includes a `document` read-back) | 08:06:46.031Z → 08:08:41.200Z |
| `apps\web\p72-live-p72-mvqay6qi.json` | `p72-mvqay6qi` | `ok: true` (3 steps + `controls`) | started 06:26:14.308Z |

Superseded attempts (kept, never counted): `p74-live-p74-mvqnuxpk.json` FAILED, `p74-…mvqim2t8/mvqizbkx.json`
FAILED, four `p74-live-*` INCOMPLETE, three `p74-live-*` BLOCKED, `p72-live-p72-mvqa4t55/mvqahbcp/mvqapuvz.json`
failed before `mvqay6qi`, `p73-live-p73-mvqd3oyw/r3/r4.json` failed before `r6`.

**7.1's evidence is real but not durable.** `C:\Users\ramza\AppData\Local\Temp\p71-evidence-greenD.json`,
`p71-evidence-greenC.json` and `p71-live-red.json` **do exist** as of the observation instant (verified),
but they live in `%TEMP%`, outside the repository — they are cited here as the AR-record of 7.1 with that
limitation stated, exactly as `PHASE-7-HR-REALTIME-CONSUMER-MATRIX.md` §12 records them.

Harnesses that produced these artifacts (all four are in `apps\web\`, all puppeteer):
`p76-attendance-realtime-live-e2e.mjs`, `phase74-mission-live-e2e.mjs`, `phase73-purchase-live-e2e.mjs`,
`production-bom-change-live-e2e.mjs`, plus the 7.1 predecessor `hr-realtime-live-e2e.mjs`.

### 2.2 Candidates examined for the six `not-proven` areas — and rejected, each for a named reason

The plan for this phase assumed some `not-proven` rows might merely be undocumented. Every candidate that
could plausibly have closed one was opened and classified. **None of them qualifies as E1.**

| candidate | what it actually is (verified) | classification / reason it cannot close a row |
| --- | --- | --- |
| `.tmp-rt61.cjs`, `.tmp-rt62.cjs`, `.tmp-rt62-mission.cjs`, `.tmp-rt63.cjs`, `.tmp-rt65.cjs`, `.tmp-rt67.cjs`, `.tmp-rt67b.cjs`, `.tmp-rt68.cjs`, `.tmp-rt68b.cjs` (repo root, 2026-10-27 00:47–01:22Z) | real puppeteer live-browser probes: each patches `window.WebSocket`, records frames into `window.__rt`, drives the real product path, and checks a DOM marker (e.g. `.tmp-rt61.cjs` drives commerce submit→approval with two signed-in users + an approver page; `.tmp-rt67.cjs` drives an HR punch against the personnel-traffic report) | **E2 — unrecoverable.** They print to the console only: **no `writeFileSync`/output artifact anywhere** (verified in all nine), and **no run id or verdict exists in any document**. `PHASE-7.2-BOM-CHANGE-LIVE-E2E.md:140` mentions them only as "the shape the earlier realtime harnesses used" (and as the source of the leftover `*@aria.test` accounts). A live run whose result was never recorded cannot be cited; re-running it is explicitly out of scope for this phase |
| `.tmp-A-live.json` (root) | an **HTML 404 page** — `<pre>Cannot GET /live</pre>` | not evidence at all (the file name is misleading). The genuine readiness artifact is the unrelated `.tmp-A2.json` / `.tmp-A-ready.json` (service readiness JSON, no realtime content) |
| `.tmp-N-inventory-e2e.log` (339 KB), `.tmp-N-inventory-e2e-attempt4.log`, `.tmp-w4f-inventory-e2e.log`, `.tmp-Q1-logs\e2e-ci.txt`, `logs\e2e-life*.log` | their only `realtime`/`socket`/`websocket` matches (6, 6, 6, 18, 6 respectively) are **exclusively the Nest boot banner** `LOG [WebSocketsController] MessagingGateway subscribed to "…"`. The runs themselves are API-level (`> @aria-erp/api@1.0.0 test:e2e:inventory … jest e2e test/inventory-entitlement.e2e-spec.ts`) or fetch-level; `chromium`/`playwright`/`page.` = **0** | **not E1 and not even a browser run** — the string hits are startup noise. This is the single most likely source of a false "we already tested inventory live" impression |
| `apps\web\phase51hr2d-hr-browser-e2e.mjs`, `inventory-dialog-probe.mjs`, `corr-dashboard-probe.mjs`, `inventory-ui-visual-qa.mjs`, `reporting-ui-visual-qa.mjs`, the `phase4x-*` validators | puppeteer UI/visual runs, but **0 references to `socket`/`realtime`/`WebSocket`** (verified by counting) — `phase51hr2d-hr-browser-e2e.mjs` uses `page.reload` 4× as part of its own flow | **not realtime evidence**: they prove rendering, not fan-out, and one of them explicitly reloads |
| `docs\reports\PHASE_49L_CLOSURE.md` (lines ~100-125), `docs\reports\PHASE_49F_MESSAGING_CONTRACT.md` | the **domain-events / RabbitMQ plane** (automation bus). 49L explicitly records that `message.sent` is *not* emitted to that broker **because** `MessagingService` fans out over WebSocket at chat frequency, and that `notification.created` is deliberately absent because `NotificationService.createForUser` *is* the delivery mechanism | **wrong plane.** These documents are about the audit/bus plane, not the socket. Citing them for a realtime row would repeat the very conflation 7.7 §5 warns about |
| `docs\PLATFORM-POPUP-DISMISSAL.md` ("14/14 checks passed, real Chrome"), `docs\PHASE-UI-5-FINAL-GAP-AND-UX-REPORT.md` ("browser-verified"), `docs\PHASE-LIVE-RUNTIME-E2E-SMOKE.md` | live browser checks about dismissal/UX/smoke | **0 realtime/socket references** (counted) — unrelated surfaces |
| `components\marketing\BlogLiveRefresh.tsx` | `revalidateBlog` over fetch | a **different transport**, outside this matrix by 7.8's own scope note |
| 7.8 §3's messaging row premise ("`RealtimeProvider` maps …") | the provider mapping is real, but the messaging **UI consumer** is `MessagingSocket` in `CoreMessagesView.tsx:24,173` | the row asked the wrong question; corrected in §4 |

### 2.3 E3/E4 — the automated evidence that does exist (never counted as live)

**E3 (consumer leg: real provider + real view, jsdom) — six files, verified by title:**

| spec | surfaces it proves |
| --- | --- |
| `components\hr\__tests__\hr-realtime.spec.tsx` | attendance register, leave approval queue, leave team register, mission approval/list, mission team register, `HrSelfRequestsView` (my leave **and** my missions), `HrMyAttendanceView`, traffic report — each with a `refuses to turn a frame into a read without <permission>` case |
| `components\core\__tests__\CoreAnnouncements.realtime.spec.tsx` | one case: `announcement.published` → re-read the authorized endpoint → render the new item, **no document reload** |
| `components\admin\__tests__\BlogEditForm.realtime.spec.tsx` | the dirty-guard: external update keeps unsaved edits (warn), applies when the form is clean |
| `components\production\__tests__\production-realtime.spec.tsx` | BOM list / BOM-change list / BOM detail / BOM-change detail refetch on an `inbox` bump |
| `components\reporting\__tests__\HrPersonnelTrafficReportView.realtime.spec.tsx` | re-read of the same window + repaint, operator kept in scope, permission refusal, replay-dedupe |
| `components\providers\__tests__\RealtimeProvider.spec.tsx` | channel mapping (incl. "`notification.created` bumps inbox AND notifications — never announcements"), unknown event = no-op, replay key semantics and the 60 s expiry |

**E3 for the chat transport:** `lib\__tests__\messaging-socket.spec.ts` — the largest single spec found (43
cases: handshake/backoff cap 30 s, token refresh on `4401`, re-subscribe on reconnect, offline gap re-read,
"never puts userId, senderId or tenantId in any outgoing frame", malformed-frame tolerance) plus
`components\core\__tests__\CoreMessagesView.spec.tsx` (24 cases; socket callbacks driven the way the real transport
fires them).

**E4 (publisher / audience) — verified titles:** `check-request-fanout.spec.ts` (submit→`financial.check.approve`
holders, no publish on lost race/throw, fail-closed with no holders, dedupe + actor exclusion, allocate);
`inventory-realtime.spec.ts` (`inventory.changed` to holders minus actor, silent when no audience, a resolver
failure never fails the committed write; and a `cms.changed` block); `attendance-fanout.spec.ts` (12 cases:
subject/manager/register rules, actor filtered from the manager rule but **never** from the subject rule,
write-conflict silence); `leave-fanout.spec.ts` (3); `mission-fanout.spec.ts` (3); `blog-public-events.spec.ts`
(the marketing SSE tick — publish/unpublish/delete/update transitions only, frame is content-free);
`messaging.gateway.spec.ts` (47 cases incl. 4401 handshake refusals, "never puts the tenant or any credential
field in the ready frame", subscribe-as-authorization-probe, send throttle); `inventory-isolation.spec.ts` (10
static guard cases).

**E4 gap, precisely:** **no spec anywhere in `apps\api\src` contains the literal `'notification.created'` or
`'announcement.published'`.** The socket publish at `notification.service.ts:257` and
`announcement.service.ts:201` is therefore **not asserted by any test**; the only notification spec
(`notification.publisher.spec.ts`) covers the RabbitMQ plane. A repo-wide search for `approval.pending` /
`reminder.created` finds them **only** in `RealtimeProvider.tsx:63-64` — there is no publisher for either.

## 3. The acceptance matrix (one row per module/area)

Status vocabulary is exactly the phase's: **LIVE ACCEPTED** only with E1; **NOT PROVEN** when the live
dimension has no evidence (the automated class is named in the evidence column); **BLOCKED** when a
prerequisite is missing in the product itself, so no amount of testing can close it.

| # | module / area | status | exact evidence | limitation | smallest remaining targeted test |
| --- | --- | --- | --- | --- | --- |
| 1 | HR attendance (register + subject) | **LIVE ACCEPTED** | **E1** `apps\web\p76-live-p76-1793107484266.json` (`p76-1793107484266`, `LIVE E2E PASS`) + `p76-live-p76-1793107360256.json`; **E1** 7.1 `%TEMP%\p71-evidence-greenD.json` + `p71-live-red.json` (the RED half is the falsification); **E3** `hr-realtime.spec.tsx`, `HrPersonnelTrafficReportView.realtime.spec.tsx` | dev, one tenant, one API instance; `clockOut`→subject and `clockIn`→subject's own login remain unexercised live (7.8 §3 last row) | none required for the accepted surface; to close the residual rules, add **one step** to `p76-attendance-realtime-live-e2e.mjs` (clockOut, same two sessions) |
| 2 | HR mission (approval / team / self) | **LIVE ACCEPTED** | **E1** `apps\web\p74-live-p74-mvqj4yc8.json` (`LIVE E2E PASS`) and `p74-live-p74-mvqo3v3e.json` (`LIVE E2E PASS — STANDARD PRODUCT PATH`) | the accepted run needed a valid configuration ("standard product path"); actors are run-scoped and deleted at teardown | none |
| 3 | Production BOM change | **LIVE ACCEPTED** | **E1** `apps\web\p72-live-p72-mvqay6qi.json` (`p72-mvqay6qi`, `ok: true`, 3 steps + `controls`) | 3 steps only; a control session (unauthorized third party) is recorded, and the row covers the detail/list registers | none |
| 4 | Commerce purchase | **LIVE ACCEPTED** | **E1** `apps\web\p73-live-p73-r6.json` (`p73-r6`, `ok: true`, 5 steps incl. a `document` read-back; `controls` + `finalState` present) | single tenant; local run | none |
| 5 | **Financial check-request list** | **NOT PROVEN** (live) | **E4** `check-request-fanout.spec.ts` (10 cases in 4 groups: requester on decide/allocate, `financial.check.approve` holders on submit, no publish on lost race or throw, fail-closed with no holders, actor excluded); subscriber `CheckRequestListView.tsx:74`; publisher `check-request.service.ts:325-330` | **no consumer-level spec at all** (`CheckRequestListView.spec.tsx` has 0 realtime refs) and **no live run** — the fan-out is proven only up to the socket boundary | `components\financial\__tests__\CheckRequestListView.realtime.spec.tsx`: mount the real provider + view, bump `inbox`, assert one re-read of the same filter/window + repaint + no reload |
| 6 | **Inventory (7 views)** | **NOT PROVEN** (live) | **E4** `inventory-realtime.spec.ts` (holders minus actor, dedupe, silent when no audience, resolver failure never fails the write) + `inventory-isolation.spec.ts`; subscribers `Inventory*View.tsx:127/209/110/262/136/176/135`; publisher `inventory-realtime.ts:43` | **no consumer spec for any of the 7 views**; the "realtime hits" in `.tmp-N-inventory-e2e.log` and friends are boot-banner noise (§2.2), not evidence | one representative spec — `InventoryStockView.realtime.spec.tsx` (shared bump → re-read + repaint); the other six share the identical `useRealtimeVersion('shared')` pattern, so one spec plus a source-pattern assertion is the minimum honest coverage |
| 7 | Core notifications (bell + dashboard widgets) | **NOT PROVEN** | **E3** `RealtimeProvider.spec.tsx` (mapping/dedupe only); subscribers `CoreNotificationBell.tsx:89`, `CoreDashboardWidgets.tsx:185`; publisher `notification.service.ts:257` | `CoreNotificationBell.spec.tsx` has **0 realtime refs**; **the socket publish itself is asserted by no test** (§2.3); no live run | `CoreNotificationBell.realtime.spec.tsx` (notifications bump → re-read unseen count + list) **plus** a small assertion of the publish added to `notification.service.spec.ts` |
| 8 | Core notifications **page** (`CoreNotificationsView`) | **BLOCKED** | exhaustive search: **0** references to `useRealtimeVersion`/`RealtimeProvider` in the file **and** in its spec | the page cannot refresh on a frame at all — a **product gap**, not a test gap. 7.8 §3 listed "core notifications" as subscribing; only the bell and the widgets do | needs a source change first (mirror `CoreAnnouncements.tsx:184,190`: read `useRealtimeVersion('notifications')` into the fetch effect deps) → **out of scope for this phase**; recommend explicit approval, then the row-7 spec shape |

| 9 | Noticeboard (`CoreAnnouncements`) | **NOT PROVEN** (live) | **E3** `CoreAnnouncements.realtime.spec.tsx` ("re-reads the authorized endpoint and renders the new item — no document reload"); **E4** publisher `announcement.service.ts:201` (audience rules, post-commit, empty ⇒ silent) | live run absent; `GROUPS` recipients resolve to nobody by design | a live two-session run is the only missing class; if the product does not require it, keep as automation-only **and say so in the acceptance record** |
| 10 | Admin blog — edit form / list | **NOT PROVEN** | **E3** `BlogEditForm.realtime.spec.tsx` (dirty guard); **E4** `cms.changed` covered inside `inventory-realtime.spec.ts`; subscribers `BlogEditForm.tsx:81`, `BlogListView.tsx:83` | `BlogListView.spec.tsx` has **0 realtime refs** — the list's own `shared` subscription is untested; no live run | `BlogListView.realtime.spec.tsx` (shared bump → list re-read + repaint); the dirty-guard half is already proven |
| 11 | HR leave (team / approvals / self tabs) | **NOT PROVEN** (live) | **E3** `hr-realtime.spec.tsx:380-720` (18 cases / 9 groups: approval queue, team register, `HrSelfRequestsView` leave+mission, permission refusals); **E4** `leave-fanout.spec.ts`; publishers `leave.service.ts:480,915`, `leave-approval.service.ts:446` | live run absent; the "self" tabs **do** subscribe (`HrMyAttendanceView.tsx:983,1080`) — a 7.8 omission corrected in §4 | live two-session harness (mirror `phase74-mission-live-e2e.mjs`) for the approval queue + one unauthorized control session. Minimum **automated** work: none — already covered |
| 12 | HR leave **organization** tab (`HrLeaveView`) | **NOT PROVEN** — decision missing | 0 references to `useRealtimeVersion` in `HrLeaveView.tsx` (36 KB org-wide aggregate) | it may be a deliberate no-subscription surface; **that decision is not recorded anywhere** | a product decision, not a test: either subscribe (then one spec) or record the exception here. Smallest step: one spec asserting **no** read happens on a frame, so the exception is pinned rather than assumed |
| 13 | **Messaging (chat)** | **NOT PROVEN** (live) | **E3** `messaging-socket.spec.ts` (43 cases: backoff cap, 4401 refresh, re-subscribe, offline gap re-read, "never puts userId, senderId or tenantId in any outgoing frame") + `CoreMessagesView.spec.tsx` (24 cases); **E4** `messaging.gateway.spec.ts` (47 cases: handshake refusals, credential-free ready frame, subscribe-as-authorization, send throttle) | **the wrong consumer was being judged** (§1/§4); the transport has never been run live end-to-end; the `'messaging'` provider channel is unconsumed | one live harness: two real logins in one conversation + a third unauthorized session, using the `p76` recipe (patch `WebSocket`, in-page frame recorder, DOM marker, sentinel). That single run closes receive / exclusion / no-reload / meaningful-change for this transport |
| 14 | Dashboard action widgets + home metrics (`inbox`) | **NOT PROVEN** | subscribers `CoreDashboardActionWidgets.tsx:349`, `CoreHomeMetrics.tsx:57`; no `.realtime.spec` for either | no live run, no consumer spec; they only benefit indirectly from other modules' `inbox` frames | optional, low value: one spec on `CoreHomeMetrics` (inbox bump → re-read). Do **not** build a live harness for these |
| 15 | Marketing blog refresh | **OUT OF SCOPE** | `components\marketing\BlogLiveRefresh.tsx` (`revalidateBlog` over fetch); **E4** `blog-public-events.spec.ts` (transitions only, content-free frame) | a different transport — 7.8 excluded it and so does this matrix | none in this matrix |
| 16 | HR attendance residual rules (`clockIn`→subject's own login, `clockOut`) | **NOT PROVEN** | **E4** `attendance-fanout.spec.ts` ("filters the actor out of the MANAGER rule, never out of the SUBJECT rule"); 7.1/7.6 cover `adjust` and the permission-holder rule live | 7.6's punch reached only the permission-holder rule | extend the existing `p76` harness by **one** `clockOut` step — no new harness |

### 3.1 The four acceptance dimensions, per area — classified by evidence class, not by opinion

Legend: **✅ E1** = proven by a live run with a persisted verdict · **◐ E3** = the consumer leg
(version → effect → fetch → repaint) is proven against the real provider in jsdom · **◇ E4** = the publisher
or audience rule is proven at unit level · **✗** = no evidence of that class exists.

| area | authorized recipient receives | unauthorized recipient gets nothing protected | UI refreshes with **no** full reload | the event causes a **meaningful** UI/read-state change |
| --- | --- | --- | --- | --- |
| HR attendance | ✅ E1 (p76, 7.1) | ✅ E1 (7.1 RED half: rules removed ⇒ 0 frames, 0 re-reads; p76 `gated`/`actorSocket`) | ✅ E1 (sentinel + in-page recorder; no reload) | ✅ E1 (register row `E-1002` appeared on an empty screen; manual-correction counter changed) |
| HR mission | ✅ E1 (p74 ×2) | ✅ E1 (p74 `controls`) | ✅ E1 | ✅ E1 (registers re-read; 20/22 asserted steps) |
| Production BOM change | ✅ E1 (p72) | ✅ E1 (`controls`, unauthorized third session) | ✅ E1 | ✅ E1 (3 steps) |
| Commerce purchase | ✅ E1 (p73) | ✅ E1 (`controls`) | ✅ E1 | ✅ E1 (5 steps + `document` read-back) |
| **Financial check-request list** | ◇ E4 (publisher + audience) | ◇ E4 (requester-only / approver-holders / fail-closed / actor excluded) | ✗ | ✗ |
| **Inventory (7 views)** | ◇ E4 | ◇ E4 (holders minus actor; dedupe; fail-closed) | ✗ | ✗ |
| **Core notifications (bell + widgets)** | ◇ E4 (publisher exists, **untested** for the socket) | ◇ E4 (audience = `[user.id]`, read path itself is authorization-scoped) | ✗ | ✗ |
| **Core notifications page** | ✗ **no subscription exists** | n/a | ✗ | ✗ |
| **Noticeboard (`CoreAnnouncements`)** | ◇ E4 | ◇ E4 (`GROUPS`→nobody, `USERS`→explicit) | ◐ E3 (asserts no document reload) | ◐ E3 (new item rendered) |
| **Admin blog (edit form)** | ◇ E4 | ◇ E4 (`blog.read` holders) | ◐ E3 (dirty guard, no overwrite of unsaved edits) | ◐ E3 |
| **Admin blog (list)** | ◇ E4 | ◇ E4 | ✗ | ✗ |
| **HR leave (team / approvals / self)** | ◇ E4 | ◇ E4 (actor excluded; permission refusals asserted per view) | ◐ E3 (`hr-realtime.spec.tsx`, "no reload" per surface) | ◐ E3 (queue/register/quota re-read and repaint) |
| HR leave (organization tab) | ✗ no subscription | n/a | ✗ | ✗ |
| **Messaging (chat)** | ◇ E4 (gateway + service fan-out to members) | ◇ E4 (identity taken from the socket; subscribe is the authorization probe; no credential/tenant in frames) | ◐ E3 (`messaging-socket.spec.ts` + `CoreMessagesView.spec.tsx`; HTTP fallback means the UI is never socket-dependent) | ◐ E3 (handlers re-read from Postgres; dedupe by `clientMessageId`) |

**What this table says in one line.** For the six areas you asked about, the *publisher* half is in good
shape (E4 everywhere), the *consumer* half is automated for noticeboard/blog-edit/leave/messaging and
**absent** for check-request, inventory, notifications and the blog list, and the *live* half is absent for
all six. That is a test-coverage map, not a defect list — with **one real exception**: the notifications
page has no consumer at all.

## 4. Corrections to the 7.8 matrix (each one verified, each one explicit)

7.8 itself is **left byte-unchanged** (its mtime `2026-10-27 17:55:10` predates this phase; nothing was
written to it). This document is the correction layer, so the historical record keeps its meaning and the
corrections stay traceable. Ten items, in descending importance:

1. **Messaging row judged the wrong consumer (the biggest error).** 7.8 §3 evaluated the messaging surface
   through `RealtimeProvider`'s mapping and concluded "no spec references the hook for messaging surfaces ⇒
   **none**". The real chat consumer is `MessagingSocket` (`CoreMessagesView.tsx:24,173,226`,
   `lib\messaging-socket.ts`), covered by two large specs (~45 cases each) plus the gateway spec. The row's
   *conclusion* ("no live run") is still correct; its *evidence description* was not.
2. **The `'messaging'` channel has no production consumer at all** — only `RealtimeProvider.tsx:41,53,59` and
   its spec reference it. `message.created` therefore still reaches the UI through the `'inbox'` half of its
   mapping (dashboard widgets/metrics), not through a chat subscription. 7.8 did not record this.
3. **Core notifications: the page is not a consumer.** 7.8 §3 treated "core notifications / announcements /
   dashboard widgets / home metrics" as one row whose "subscribes where" column names the bell, the
   announcement list, the widgets and the metrics. `CoreNotificationsView.tsx` — the page the
   `notification.created` toast links to (`RealtimeProvider.tsx:184`) — has **zero** subscription references,
   and neither does its spec. This is the only functional gap found in this phase.
4. **Inventory publisher: exists and is tested.** 7.8 recorded "not verified in this pass". Verified:
   `modules\inventory\inventory-realtime.ts:43` publishes `inventory.changed` to `inventory.read` holders
   minus the actor, and `inventory-realtime.spec.ts` asserts it, including the fail-closed and
   resolver-failure cases.
5. **HR leave "self" tabs do subscribe.** The subscription lives inside the exported `HrSelfRequestsView`
   (`HrMyAttendanceView.tsx:950`, versions read at `:983` and `:1080`), and both tabs are covered by
   `hr-realtime.spec.tsx` (my-leave decision → list **and** quota re-read; my-mission approval → re-read).
   7.8 §3 listed only `HrLeaveTeamView:79` and `HrLeaveApprovalView:265`.
6. **A third leave surface is unaccounted for:** `HrLeaveView.tsx` (organization tab, 36 KB) has no
   subscription and appears in no list — neither as a consumer nor as a documented exception.
7. **`BlogListView`'s own subscription is untested.** 7.8 wrote "partial — `BlogEditForm.realtime.spec.tsx`",
   accurate as far as it goes; `BlogListView.spec.tsx` has 0 realtime references, so the list half of that row
   has no coverage of any class.
8. **Two mappings are inert.** `request.created` / `approval.pending` / `reminder.created` are mapped at
   `RealtimeProvider.tsx:61-64`; the first has publishers (leave/mission), the latter two have **no publisher
   anywhere in `apps\api\src`** — a repo-wide search finds them only in the provider. Harmless, but they must
   not be read as covered surfaces.
9. **The notification/announcement socket publishes have no test.** No spec in `apps\api\src` contains the
   literal `'notification.created'` or `'announcement.published'`; `notification.publisher.spec.ts` is about
   the RabbitMQ plane. For the core plane the publisher half is therefore **E4-less** too — a gap 7.8's row
   did not name.
10. **Where a "we already tested it live" impression can come from, and why it is wrong here.** The only
    pre-7.1 live realtime probes in the tree are the nine `.tmp-rt6*.cjs` scripts (**E2 — no artifact, no run
    id, never reported**), and the only other `realtime`/`socket` strings inside the big run logs are the API
    boot banner (§2.2). The six `not-proven` rows therefore stay `NOT PROVEN`: no row was upgraded here.

**Carried forward unchanged:** 7.1's evidence lives in `%TEMP%` (`p71-evidence-green*.json`, `p71-live-red.json`)
— present at the observation instant, but not durable and not in the repository; the 7.x evidence JSONs sit in
the untracked `apps\web\` directory. Both facts constrain how these rows may be cited later.

## 5. The smallest test set that would close the real gaps (nothing here was executed)

Ordered by value per unit of work. Items 1–4 are **new** tests, not reruns; item 5 is one step added to an
existing harness. No broad suite, and **no rerun of any passing test**.

| order | work | target | what it closes |
| --- | --- | --- | --- |
| 1 | **Product decision + 1-line source change** — subscribe `CoreNotificationsView` to `'notifications'` exactly as `CoreAnnouncements.tsx:184,190` does, then its spec | `core\CoreNotificationsView.tsx` + one spec | row 8 (`BLOCKED`) — the only functional gap; **needs your explicit approval, because 7.16 changes no source** |
| 2 | consumer-leg specs (jsdom, real provider): `CheckRequestListView`, `InventoryStockView` (representative), `BlogListView`, `CoreNotificationBell` | `apps\web\src\components\**\__tests__\*.realtime.spec.tsx` | rows 5, 6, 7, 10 — turns ✗ into ◐ for the four surfaces that have no consumer test at all |
| 3 | one assertion added to `notification.service.spec.ts`: the created notification publishes `notification.created` to `[user.id]` (plus the same for `announcement.service.spec.ts`) | `apps\api\src\notifications\`, `apps\api\src\announcements\` | row 7's and row 9's ◇ gap — the two publishers with no test at all |
| 4 | live harnesses — **only if** the live class is required for these areas: one for check-request (requester + approver + unauthorized control), one for inventory (holder + control), one for the chat transport (two logins in one conversation + a third session) | `apps\web\`, reusing the `p76` recipe (patched `WebSocket`, in-page frame recorder, DOM marker, sentinel) | rows 5, 6, 13 — each harness closes all four dimensions for its module in one run |
| 5 | extend `p76-attendance-realtime-live-e2e.mjs` by **one** `clockOut` step | the existing harness | row 16 |

**Explicitly not worth doing:** a live harness per inventory view (the seven are one shared pattern); a live
harness for the dashboard widgets/metrics (row 14); and any rerun of `p72`/`p73`/`p74`/`p76` — their verdicts
stand exactly as recorded in §2.1.

## 6. What this phase does and does not declare

**Declared (unchanged from 7.8, now verified down to the artifact):** four modules are **LIVE ACCEPTED** under
dev conditions — HR attendance (two consumers, plus the 7.1 falsification), HR mission, production BOM change,
commerce purchase — each tied to the run id and artifact path in §2.1.

**Not declared:**

- **Platform-wide realtime acceptance** — the six areas in §3 are `NOT PROVEN` live, and this phase found no
  hidden evidence that would change that. The exact missing class for each is named in §3/§3.1, which is what
  makes the non-declaration actionable rather than vague.
- **Production readiness**, any **multi-instance** behaviour (the registry is in-process —
  `connection-registry.module.ts:16`; a two-instance probe exists at `.tmp-two-instance-probe.ps1` but it
  targets the **audit relay's single-flight claim**, not realtime fan-out), any **cross-tenant** claim, and any
  claim about a load level that was never measured. Those belong to Phase 7.18's scope, not here.
- **Any audit-plane conclusion.** The Audit Consumer quarantine gap (7.11/7.12) is a different plane, and the
  nine historical outbox events are handled by the Phase 7.15 collection alone. Nothing in this document
  changes their state, schedule or rows.

**Nothing was executed and nothing was changed.** No test was run, no service restarted, no relay activated,
no database row touched, and the git state is identical to the observation instant (831 untracked entries, 0
staged, 0 stashes, HEAD `6ebdb4ca…`).

## 7. Status summary

| status | count | surfaces |
| --- | --- | --- |
| **LIVE ACCEPTED** | 4 modules / 6 consumer surfaces | HR attendance (register + subject), HR mission, production BOM change, commerce purchase |
| **NOT PROVEN (live)** | 10 areas | check-request list · inventory (7 views) · notifications (bell + widgets) · noticeboard · blog edit · blog list · HR leave (team/approvals/self) · HR leave (organization) · messaging · dashboard widgets/metrics · attendance residual rules *(16 rows in §3)* |
| **BLOCKED** | 1 area | notifications **page** — no consumer exists; needs a source change, hence your approval |

**One-line answer to the question that started this phase:** the *"maybe some `not-proven` rows are just an
incomplete matrix"* hypothesis is **partly right about the evidence inventory and wrong about the
conclusion.** The matrix did misdescribe three things (messaging's consumer, inventory's publisher, leave's
self tabs) and missed one thing entirely (the notifications page has no consumer), but **no `not-proven` row
can be promoted**: the six areas have no live artifact of class E1 anywhere in the tree, and the one cluster
that came closest (`.tmp-rt6*.cjs`) cannot be cited because it left no record.










