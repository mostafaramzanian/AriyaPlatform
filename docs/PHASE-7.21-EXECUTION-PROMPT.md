# PHASE 7.21 — PLATFORM-WIDE SUMMARY CARDS, COUNTERS AND REALTIME CONSISTENCY

**Status: CHARTER — nothing implemented.** This document is the phase's authorising prompt; it changes no source.
Repository `E:\Ariya-Dev` · branch `ui-redesign` · Development only · host local `+03:30`.

---

## 0. Why this phase exists, and why it is not "fix the two home cards"

The reproduction: on the Home dashboard the personal notifications counter read **2** while the unread
announcements counter read **1**; a manual page refresh moved announcements to **2**.

That is not two broken cards. It is the visible tip of one class of defect: **an aggregate indicator whose value is
only ever re-read on mount, or only invalidated by a subset of the events that actually change it.** The same
mechanism is available to every card, tile, badge and counter in every module — and this repository already has a
shared invalidation layer, so the class is fixable once rather than 32 times.

The scope of this phase is therefore **every aggregate indicator on the platform**, discovered by evidence, with the
Home mismatch as the *first confirmed instance*, not the boundary.

---

## 1. Mission

For every summary card, KPI tile, dashboard counter, unread badge and pending-count widget in the ERP:

1. establish **what the number means** (source query, filters, actor scope, tenant scope, read-state, business
   definition) before calling anything a defect;
2. trace the **complete realtime path** from the business mutation to the repainted pixel, and record where it breaks;
3. correct the break at the **smallest shared layer** that fixes every affected consumer;
4. prove it with **focused tests** and, where the runtime gate allows, **live browser acceptance** — and state
   plainly which of the two each result is.

The goal is **not** that every card reacts to every event. It is that every card shows the correct, authoritative value
after the events that are relevant to it, **without a manual refresh** — and that an unrelated event does not cost a
refetch.

---

## 2. What counts as an indicator (scope enumeration, not a filename filter)

Do **not** search only for `Card`, `Dashboard` or `Summary` in filenames. An indicator is any rendered value that is
an aggregate over persisted state and can change after a business operation:

| family | examples in this codebase |
|---|---|
| hero/KPI strips and tiles | `CoreHomeMetrics.tsx`, `ManagementDashboardView.tsx` (`KpiTile`), `KpiListView.tsx` (`KpiCard`), `HrStatCard`, `CoreWidgetCard` |
| unread counters | notification bell, notifications view, announcements view, correspondence inbox badge, messaging unread per conversation |
| pending/approval counters | home inbox sources (`/home/inbox`), HR leave approval queue badge, mission approval, commerce tasks, financial check requests, production BOM changes |
| stock and movement totals | `InventoryStockView`, `InventoryMovementsView`, `InventoryItemsView`, `InventoryTransfersView`, `InventoryWarehousesView` |
| module dashboards | `HrDashboardView`, `CommerceHomeView`, `InventoryHomeView`, `ManagementDashboardView`, reporting surfaces |
| navigation rails / badges | any sidebar or top-bar badge fed by an aggregate |
| detail-page summaries | purchase/product/BOM/leave detail headers carrying totals or counts |

**Discovery method (mechanical, reproducible):**

```powershell
# 1. every realtime consumer and the channel it subscribes to
Get-ChildItem apps\web\src -Recurse -File -Include *.ts,*.tsx |
  Where-Object { $_.FullName -notmatch '__tests__' } |
  Select-String -Pattern "useRealtimeVersion\(\s*'(\w+)'\s*\)"

# 2. every aggregate-shaped fetch that is NOT realtime-aware
Get-ChildItem apps\web\src -Recurse -File -Include *.ts,*.tsx |
  Where-Object { $_.FullName -notmatch '__tests__' } |
  Select-String -Pattern 'unread-count|/home/inbox|pendingCount|unreadCount|\.total\b|count\b'

# 3. mount-only fetches: a fetch inside useEffect whose dep array is [] or [enabled]
# 4. import tracing: follow shared components into every page that renders them
```

Then trace imports both ways: which pages render a shared card, and which cards a module's page composes. A
component may be shared by many modules and must behave identically in all of them.

**Required inventory columns** (one row per displayed value, not per file): module · route · component · file:line ·
displayed label (fa) · intended meaning · data source (endpoint + query params) · server-side or client-side
aggregation · refresh mechanism (realtime channel / mount-only / polling / manual) · event(s) that must invalidate it ·
shared by which modules · current evidence · test status.

**Duplication check:** for each *logical* counter (e.g. "unread notifications") list **every** implementation and
whether they agree on source, filters and refresh. Divergent duplicates are a first-class finding.

---

## 3. Measured starting state — this repository, `2026-10-28T15:55Z`

Recorded so the phase does not re-derive it, and so later claims can be checked against a baseline. Everything below
was read, not assumed.

### 3.1 The shared realtime layer (where most fixes will belong)

`apps/web/src/components/providers/RealtimeProvider.tsx` — **one** WebSocket per session, mounted once:

| anchor | fact |
|---|---|
| `:13-33` | transport is the raw-`ws` gateway `/ws/messaging`; frames are **hints only** (`{id,title,ts}`); every consumer re-reads through its own authorized endpoint |
| `:37-42` | five logical channels: `notifications`, `announcements`, `inbox`, `messaging`, `shared` |
| `:56-67` | `EVENT_CHANNELS` — the **only** event→channel map: `notification.created`→[notifications,inbox]; `announcement.published`→[announcements,inbox]; `message.created`→[messaging,inbox]; `conversation.updated`→[messaging]; `request.created`,`request.status_changed`,`approval.pending`,`reminder.created`→[inbox]; `inventory.changed`,`cms.changed`→[shared] |
| `:176` | a frame with no entry in the map bumps **nothing** (silent no-op) |
| `:214` | on reconnect **all** channels bump once — the targeted resync |
| `:100-108` | 60 s dedupe keyed on `event:id:kind:status`; a payload without a row id is never deduped; two *different* transitions on one row are both delivered |
| `:330` | `useRealtimeVersion(channel)` is the consumer API |

### 3.2 Consumer census (production code, measured)

**32** call sites of `useRealtimeVersion('<channel>')` outside tests: `inbox` **19**, `shared` **9**,
`notifications` **3**, `announcements` **1**, **`messaging` 0**.

By module: `hr` 9 · `inventory` 7 · `core` 6 · `production` 4 · `admin` 2 · `commerce` 2 · `financial` 1 ·
`reporting` 1.

Two facts to carry into the audit — stated as facts, not yet as defects:

- `message.created` bumps a `messaging` channel that **no production consumer subscribes to** — either dead weight in
  the map or a realtime gap in the messaging UI, which today drives itself through `lib/messaging-socket.ts`;
- nineteen `inbox` consumers means **one frame can cause nineteen refetches** when those surfaces are mounted
  together — correctness and cost must be judged together.

### 3.3 The Home strip (the reproduction's own code)

`apps/web/src/components/core/CoreHomeMetrics.tsx:53-107` — one `Promise.allSettled` over five reads, re-armed by
`useRealtimeVersion('inbox')`:

| tile | source | how the number is produced |
|---|---|---|
| نامه‌های خوانده‌نشده | `GET /correspondence/inbox/unread-count` | server aggregate |
| نیازمند اقدام | `GET /home/inbox` | **client-side sum** over `sources`, `pendingCount ?? unreadCount ?? 0`, `FORBIDDEN` excluded |
| اعلان‌های خوانده‌نشده | `GET /notifications/unread-count` | server aggregate |
| اطلاعیه‌های خوانده‌نشده | `GET /announcements?page=1` | **client-side filter over page 1 only**: `items.filter(a => !a.readAt).length` |
| یادآور‌های پیش رو | `GET /calendar/reminders/upcoming` | client-side `.length` of a bounded list |

Two structural risks the audit must settle with evidence, because either could produce the reported symptom
independently of the realtime path:

- **R-1** the announcements figure is a *page-1* count, not an aggregate — correct only while the caller's unread
  announcements fit on page 1, and its meaning changes with page size or ordering;
- **R-2** the strip subscribes to `inbox` alone while two of its five sources (`notifications`, `announcements`) have
  their own channels, so it is correct only as long as both events keep bumping `inbox` as a side effect of `:57-58`.

Other home consumers: `CoreDashboardWidgets.tsx:185` (`notifications`), `CoreDashboardActionWidgets.tsx:349` (`inbox`),
`CoreNotificationBell.tsx:89` (`notifications`), `CoreNotificationsView.tsx:84` (`notifications`),
`CoreAnnouncements.tsx:184` (`announcements`).

### 3.4 Test frameworks, and the specs that already exist (extend, never replace)

| layer | framework | how to run (verified) |
|---|---|---|
| web | Jest + React Testing Library (`apps/web/jest.config.js`, `jest.setup.ts`) | from `apps/web`: `cmd /c "npx jest <pattern> --silent 1>..\..\.tmp-721-jest-web.log 2>&1"`, then read the log. Verified `2026-10-28T16:0xZ`: `npx jest RealtimeProvider` ⇒ **1 suite, 15/15 passed, exit 0** (log kept at `.tmp-721-jest-web.log`). `npm test -- <pattern>` is equivalent (`test` = `jest`) |
| api | Jest, plus supertest e2e via `jest-e2e.json` (present) | unit: `node --experimental-vm-modules ../../node_modules/jest/bin/jest.js <paths>` (= `npm test --`); e2e: `npm run test:e2e` or `npm run test:e2e:<name>`, which need A2 |

Existing realtime specs to extend: `apps/web/src/components/providers/__tests__/RealtimeProvider.spec.tsx`,
`components/hr/__tests__/hr-realtime.spec.tsx`, `components/production/__tests__/production-realtime.spec.tsx`,
`components/admin/__tests__/BlogEditForm.realtime.spec.tsx`,
`components/reporting/__tests__/HrPersonnelTrafficReportView.realtime.spec.tsx`,
`lib/__tests__/messaging-socket.spec.ts`. House style already stated in two of them: **`useRealtimeVersion` is
deliberately not mocked** in consumer tests, because a mocked hook proves only that a mock was called.

### 3.5 Evidence and report conventions

- `docs/evidence/phase-7.19/` = `manifest.json` + `README.md` + one directory per capability holding numbered PNGs.
  The README is **rendered** from the manifest by an untracked harness (`.tmp-719-render-readme.cjs`); 7.20c added
  `.tmp-720c-evidence-index.cjs` and `.tmp-720c-patch-renderer.cjs`. Reuse that approach and **append** rows.
- A BOM written by `Set-Content -Encoding UTF8` once silently reset a 7.19 manifest. Write UTF-8 **without** BOM and
  never rewrite historical rows.
- Report naming convention: `docs/reports/PHASE-7.21-<SUBJECT>.md`.

### 3.6 Runtime facts and environment traps (measured, not assumed)

| fact | value |
|---|---|
| PM2 processes | `ariya-web` pid `21156` (42 h) · `ariya-api` pid `26880` (24 m) · `ariya-docker-watch` pid `25560` |
| listeners | `:13000` → pid `25876` (Next dev) · `:13001` → pid `9712` (Nest, child of `ariya-api`) |
| PM2 `watching` | **disabled** on all three; the reload trigger for `apps/api/src` is the Nest CLI watcher inside `ariya-api` |
| frontend edit side effect | `next dev` hot-reloads `:13000` — an open observer page can reload by itself the moment `apps/web` is saved. Finish frontend edits **before** the live run, or record that reload as part of the evidence |
| health endpoints | `/api/v1/health`, `/api/v1/ready` (bare `/health`, `/ready` are **404**) |
| PM2 from this shell | `pm2.ps1` is blocked by execution policy → use `pm2.cmd`; `pm2.cmd jlist` **fails** `ConvertFrom-Json` (duplicate `username`/`USERNAME` keys) → use `pm2.cmd list` |
| Jest through this shell | pipe to a file: `cmd /c "... 1>file 2>&1"`, then read it back. Piping native stderr into a PowerShell pipeline raises `NativeCommandError` and reports failure even when Jest exits `0` |

---

## 4. Gate: authorisation before any state change

This phase **stops at the boundary and asks**, exactly as 7.20J did. Three separate decisions:

| id | decision | why it cannot be assumed |
|---|---|---|
| **A1** | a controlled window for any `apps/api/src` edit (stop watcher → edit → test → type-check → lint → restart → health/ready) | `ariya-api` runs `nest start --watch`; saving an API file reloads the running service under a live browser session |
| **A2** | which test suites may run | the API **e2e** harness executes `db:migrate` + `db:seed` at start-up and tears data down afterwards (`apps/api/test/global-setup.ts:37,50,57`). It is fenced by an E2E-STAGING-ISOLATION guard: `E2E_SEED_OPT_IN`, `E2E_SEED_ALLOWED_DBS`, and a refusal when the target database is listed in `E2E_PG_FORBIDDEN_SYSTEM_IDS` (`:61-66,97-118`). It is a **write** whose target and scope must be authorised explicitly. Web Jest and API unit specs write nothing |
| **A3** | which live acceptance writes are permitted, and by which identity | every realtime proof needs one genuine business operation, i.e. a persisted record. Prefer existing DEV fixtures; any new record must be clearly marked and listed |

Frontend-only work (`apps/web`) may proceed without A1 **only after** verifying the actual process state — and it still
needs A3 for any live proof, because the proof *is* a business operation.

**No user, credential, role or permission may be created** without authorisation naming that exact requirement. A
missing identity that blocks a live test is documented as a **blocker**, never worked around.

---

## 5. Workstream P0 — Inventory (read-only, no edits)

Deliver the §2 table for **every** indicator, from a full scan of `apps/web/src` plus the API endpoints they call.
Rules that make the inventory honest:

- one row per **displayed value**, not per file: a strip of five tiles is five rows;
- record the **server** side too: endpoint, filters, actor/tenant scope, and whether the number is an SQL aggregate or
  is derived in the client (page-1 filtering and client-side sums are findings in their own right);
- record the refresh mechanism precisely: channel name, dep array, polling interval, or "mount only";
- mark every component shared by more than one module and name the modules;
- mark **duplicates**: the same logical counter implemented more than once, with a verdict on whether they agree.

Exit criterion: no indicator in the app that renders an aggregate value is missing from the table, and every row has
evidence (file:line + endpoint). A row without evidence is labelled `UNVERIFIED`, not filled in by inference.

---

## 6. Workstream P1 — Semantics before code

**No counter is a defect until its intended meaning is established.** For each inventory row record, in writing:

scope (own vs. organisation vs. tenant-wide) · filters (status, type, audience mode, date window) · read-state
definition (`readAt IS NULL`? per-user row? per-audience?) · whether it counts *items* or *actions* · whether it is a
snapshot or a movement total · which identity's permissions bound it · and whether the number is expected to be
monotonically stable, decrementing, or oscillating.

Pairs that **must not** be forced to match merely because they look related:

1. personal unread notifications vs. organisational unread announcements — different tables, different audience rules;
2. unread announcements vs. total published announcements — one is a read-state projection, the other a lifecycle count;
3. pending approvals *assigned to the caller* vs. *all* pending approvals in the tenant — a permission-bounded set;
4. inventory movement quantity vs. current stock balance — a delta stream vs. a derived balance.

For the Home reproduction specifically, settle **R-1** and **R-2** (§3.3) before touching the realtime map:

- does any endpoint expose an authoritative unread-announcements aggregate, or must one be counted? Is page 1 by
  definition the complete unread set for any realistic caller?
- reproduce the mismatch **read-only first** (two API reads before/after a page refresh, plus the persisted rows), so
  the observed `1 → 2` is attributed to a mechanism rather than narrated.

If the evidence does not reproduce the mismatch, the report says **`UNREPRODUCED`** with the observations that failed
to reproduce it. That is an acceptable outcome; a fabricated explanation is not.

---

## 7. Workstream P2 — Trace the complete realtime path

For every inventory row, walk and record each hop:

```
business mutation → persisted state → event published → WS delivered → event→channel mapping
→ version bump → consumer effect re-runs → authoritative re-read → repaint
```

Checked at each hop (each is a labelled finding, `PASS` / `FAIL` / `N/A` with evidence):

1. the event is published **after** the transaction commits, never inside it, never on rollback;
2. the correct event name and channel are used — and the frame is actually emitted by *this* mutation;
3. the frontend subscribes to the channel the map bumps (bidirectional map audit, below);
4. the event invalidates **every** affected counter, not a neighbour;
5. shared components update identically when mounted in different modules;
6. subscription setup/cleanup is correct: one socket per session, no duplicate listeners on mount/unmount;
7. frames cannot be missed while a component is mid-mount or while the socket is `connecting` (mount race);
8. reconnect restores correct values (the `ALL_CHANNELS` bump at `:214`) and a missed frame degrades to a re-read;
9. duplicate delivery does not double-count (dedupe key at `:100-108`, and consumers must be idempotent refetchers);
10. concurrent events cannot leave a stale value (out-of-order re-reads must not be applied as "latest wins" on a
    version that was already superseded);
11. the event payload is not being used as an aggregate (a hint must never be trusted as a count).

**Bidirectional map audit** — the core deliverable of P2. Two tables that must agree:

- *events → channels*: for each event in `EVENT_CHANNELS`, is there a real publisher, after commit, emitting it? Which
  surface changes when it fires?
- *channels → consumers*: for each channel, which consumers subscribe, and is there at least one event that bumps it?
  A channel bumped by an event but consumed by nobody (today: `messaging`) and a consumer subscribed to a channel no
  event ever bumps are both findings.

Additionally record, for every aggregate, whether a **manual refresh** yields a different value than the realtime path.
A difference is the cleanest possible proof that the invalidation is incomplete — and it is exactly the reported
symptom.

---

## 8. Workstream P3 — Remediation, smallest reusable correction

Decide the fix's **layer** explicitly, and justify it: shared card/hook · shared invalidation layer (`EVENT_CHANNELS`
/ `useRealtimeVersion`) · module consumer · backend publisher · aggregate query/semantics.

Rules:

- **prefer invalidation over arithmetic.** `count + 1` / `count - 1` is only acceptable against a proven idempotent
  event contract with a dedupe key; otherwise refetch the authoritative aggregate;
- **map events to aggregates**, never refetch everything on every frame; an unrelated event must cost nothing;
- **one shared subscription.** Never one socket per card. If a new channel is needed, it goes in the same map and the
  same provider;
- **do not change what a number means** to make it match a neighbour; if the semantics are wrong (R-1), fix the
  semantics and say so — a page-1 count becoming a real aggregate is a *meaning* change that must be declared;
- preserve authorization, tenant isolation, personal-vs-organisational scoping, unread semantics and dedupe;
- no unrelated redesign, no broad refactor, no cosmetic changes riding along.

Every change must name: the defective consumers it fixes, the modules affected, and any limitation it leaves behind.

---

## 9. Workstream P4 — Test coverage

Use the existing frameworks only (web Jest + RTL, API Jest). Extend the specs named in §3.4; do not stand up a new
framework. Minimum suite, each mapped to the implementation it guards:

| # | case | how it must be proved |
|---|---|---|
| 1 | a relevant event refreshes the correct aggregate | render the consumer, deliver the frame through the real provider path, assert exactly one authoritative re-read and the new value |
| 2 | an unrelated event causes **no** refresh | count fetch calls; unrelated frame ⇒ call count unchanged |
| 3 | multiple consumers of the same counter update consistently | mount two/three consumers of one channel, one frame, all repaint to the same value |
| 4 | duplicate delivery does not double-count | same frame twice inside the dedupe window ⇒ one bump, identical final value |
| 5 | missed event + reconnect/resync restores the value | drop the socket, change the server value, reconnect ⇒ consumers re-read and converge |
| 6 | read/unread transitions update **all** affected counters | mark-one-read and mark-all-read: bell, view and home tile all move |
| 7 | personal vs. organisational counters stay correctly scoped | one identity's read state must not move another scope's number |
| 8 | tenant boundaries and authorization preserved | cross-tenant/cross-role assertions fail closed |
| 9 | mount/unmount/reopen creates no duplicate subscription | assert socket/effect counts after a remount cycle |
| 10 | manual refresh and realtime refresh converge | same authoritative value through both paths |

House conventions to respect: `useRealtimeVersion` is **not** mocked in consumer tests; provider-level behaviour is
tested in `RealtimeProvider.spec.tsx`; API-unit specs must not require a live database; the **API e2e** suite needs an
explicit A2 authorisation.

A green unit test is `TEST-ONLY` evidence. It never becomes `LIVE E2E PASS` by assertion.

---

## 10. Workstream P5 — Live E2E acceptance

For each distinct shared implementation and each affected module group, when A3 allows it:

1. record the **authoritative** value first: the API response (and the persisted row where relevant) plus the rendered
   UI value;
2. open the observer page and **prove its connection is live** before mutating anything (socket status or a captured
   frame);
3. trigger **exactly one** genuine supported business operation, in the real UI or API;
4. confirm the persisted result and the expected event frame (name + id);
5. confirm the card/badge changed **without a page reload**, and that route/navigation state did not change
   unexpectedly;
6. confirm the observer made **no** unintended mutation requests;
7. re-read the authoritative value and compare it with the rendered value;
8. capture screenshots, sanitised network evidence, event identifiers, record ids and the before/after numbers.

**Repair rule:** do not repeatedly fire side-effecting operations to repair a harness. Where a harness mis-scores,
correct the scoring from evidence already recorded.

**Classification vocabulary** (exactly one per scenario):

`LIVE E2E PASS` · `TEST-ONLY` · `PARTIAL` · `BLOCKED` · `NOT TESTED`

And the distinction that must be stated whenever it applies: **a delivered frame that does not repaint the card is not
a pass.** Record "frame received / UI unchanged" explicitly, with the frame id.

Blockers are documented precisely — the missing identity, permission, prerequisite or service operation, and the exact
request that failed. Never invent a permission, never widen scope silently.

---

## 11. Runtime and repository safety (non-negotiable)

- work only in `E:\Ariya-Dev` on branch `ui-redesign`;
- preserve all tracked and untracked WIP, evidence and historical records; **no** `git add`, `commit`, `push`, `stash`,
  `reset`, `checkout`;
- do not touch `E:\ERP`, production, publish-work or backups;
- do not create users, credentials, roles or permissions without authorisation naming that requirement;
- do not alter historical audit/outbox rows, ticket comments marked `KEEP`, or any scheduled run (7.15 stays
  `PENDING BY SCHEDULE` until `2026-10-28T16:15:00Z`; read its report — never trigger, cancel or reschedule it);
- do not activate audit producers or drain `platform.audit.retained`;
- **watcher guard:** obtain A1 before editing `apps/api/src`, restarting a service, or changing runtime configuration.
  Frontend-only work may proceed after verifying the actual process state — and `next dev` hot-reload is itself a
  runtime effect on any open observer page.

---

## 12. Deliverables

Create:

- `docs/reports/PHASE-7.21-PLATFORM-SUMMARY-CARDS-REALTIME-AUDIT.md`
- `docs/evidence/phase-7.21/`

The report contains, in this order:

| § | content |
|---|---|
| **A** | **Complete inventory** — every card/counter: route, component:line, meaning, source of truth, refresh mechanism, event dependency, shared-by, status |
| **B** | **Root-cause analysis** — the Home mismatch in full, plus each distinct issue found elsewhere, each with the observations that establish it |
| **C** | **Change summary** — files changed, why each was needed, affected shared consumers, limitations |
| **D** | **Verification matrix** — per distinct implementation and module group: tests run, results, live evidence, classification |
| **E** | **Outstanding work** — explicitly what remains blocked, partial or untested; no claim of platform-wide acceptance while coverage is incomplete |
| **F** | **Preservation** — what was preserved, and the **exact** scope of every scan performed; never claim "the whole repository is unchanged" on the strength of a partial scan |

Evidence conventions: append rows to the phase manifest, never rewrite historical ones, never delete existing scratch
files; write UTF-8 **without** BOM; render the README with the existing renderer approach and then verify the historical
entries are still intact.

---

## 13. Completion criteria

The phase is complete only when **all** of the following hold:

1. the application-wide inventory is documented, with evidence per row;
2. the Home mismatch has an evidence-backed explanation — or is honestly classified `UNREPRODUCED`;
3. every distinct affected shared implementation has focused regression coverage;
4. every safe, reachable live scenario has been tested, or its precise blocker documented;
5. the report distinguishes test coverage from live acceptance, scenario by scenario;
6. no unrelated business data, access control or runtime safety boundary was compromised.

---

## 14. Hypothesis register (to be **settled**, not assumed)

Named so the investigation is falsifiable. Each hypothesis is opened, evidenced and closed `CONFIRMED` / `REJECTED` in
report §B.

| id | hypothesis | the evidence that settles it |
|---|---|---|
| **H1** | *Missing / stale invalidation.* The publish bumped no channel the Home strip consumes, so the tile kept its mount-time value until the manual refresh refetched it. | capture the frame in the browser during a publish; assert whether the `announcements` / `inbox` version advanced and whether the strip refetched |
| **H2** | *Publisher gap.* `announcement.published` is not emitted after commit by this publish path at all — or only for some audience modes — while the 7.19 capture came from a different producer. | read the publish path in `apps/api/src/announcements` and whatever fans out to the WS gateway; deliver a publish with a listener attached |
| **H3** | *Count semantics (R-1).* The tile counts only page 1 (`items.filter(a => !a.readAt)`), so its value can differ from the authoritative unread set regardless of realtime. | compare the tile's derivation with the API after publishing while unread items exceed one page, and with any aggregate endpoint |
| **H4** | *Two sources diverging by design.* Personal notifications and organisational announcements are different tables with different visibility rules; the screenshot's `2` vs `1` may not be an inconsistency at all. | settle §6 semantics for both counters **before** calling the difference a defect |
| **H5** | *Dedupe masking a real transition.* The 60 s `replayKey` drops a second frame for the same row when a payload carries no discriminating field (`kind` / `status` omitted by that publisher). | publish twice on one row inside 60 s with a listener attached; confirm whether the second transition reaches consumers |

A hypothesis contradicted by evidence is recorded `REJECTED` with the contradicting observation — never quietly dropped.

---

## 15. First actions for the executing agent (all read-only — no authorisation required)

1. run the §2 discovery commands and write `docs/evidence/phase-7.21/inventory.json` (one row per **displayed value**);
2. read `RealtimeProvider.tsx` end to end and reproduce the two map-audit tables of §7 — including the `messaging`
   channel's zero production consumers;
3. read the **publish** path for announcements and notifications on the API side (`apps/api/src/announcements`,
   `apps/api/src/notifications`, `apps/api/src/messaging/*`, plus whichever service fans out to the gateway) and record
   **whether and when** each emits — without editing anything;
4. settle §6 semantics for the four pairs, starting with the two Home tiles in the screenshot;
5. capture the `git status --porcelain` baseline **before** any change, so report §F can state the scan scope exactly;
6. only then request A1 / A2 / A3 with a concrete list: files to change, tests to run, records to write.

**Non-goals, restated:** not every card must react to every event; no new test framework; no new WebSocket; no change
to what a number *means* merely to make two numbers agree; no broad refactor or redesign; no invented permission and no
invented root cause.

---

### Document control

- scope of this charter: authorises investigation; **no** code, data or runtime change has been made by it;
- it intentionally duplicates nothing from the 7.19/7.20 reports; where those already prove something, cite them;
- any deviation from these rules must be recorded in report §C/§E, not applied silently.