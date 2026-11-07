# PHASE 7.21 — STEP 4: COUNTER SEMANTICS, SCHEDULED 7.15 READBACK, AND THE APPROVAL PACKAGE

**Status: INVESTIGATION ONLY — no implementation, no live acceptance, no database write, no service lifecycle action.**
Charter: `docs/PHASE-7.21-EXECUTION-PROMPT.md` §6 step 4, §15 step 4. Previous step: `docs/reports/PHASE-7.21-READONLY-DISCOVERY-STEPS-1-3.md`.
Evidence: `docs/evidence/phase-7.21/inventory.json`. Repository `E:\Ariya-Dev` · branch `ui-redesign` · HEAD `6ebdb4c`.
Opened `2026-10-28T17:04:39Z` (`20:34:39+03:30`); artifacts and the final git capture written `2026-10-28T17:10Z`.

This report answers three things and states plainly what it cannot: **what the four announcement/notification counter
definitions actually mean**, **whether the scheduled Phase 7.15 run produced a result**, and **what may be authorised
next**. Nothing here is a fix, and nothing here authorises one.

Every claim carries a `file:line`. Where the code does not settle a question the answer is recorded `UNKNOWN`.

---

## A. Commands executed and files read (this step)

All commands were read-only. The only writes this step performs are the two declared artifacts (this report and the
inventory update). No command touched source, tests, migrations, seed, runtime or data.

| # | command (abridged) | exit | what it settled |
|---|---|---|---|
| 1 | `git rev-parse --abbrev-ref HEAD` · `git rev-parse --short HEAD` · `git status --porcelain` (count-classified) | 0 | branch `ui-redesign`, HEAD `6ebdb4c`, **1019** porcelain entries (`263` M, `4` D, `752` ??, `0` staged) — captured **before** this step wrote anything |
| 2 | schedule inspection in **list** mode for the exact Phase 7.15 task | 0 | schedule exists, is enabled, and `lastRunAt`/`updatedAt` are set — read, never triggered |
| 3 | `Get-ChildItem C:\Users\ramza\.cline\cron -Recurse` (listing only) | 0 | the run record `reports\crun_6067250c-b852-4bd7-acf7-0e0c8eebbe98.md` |
| 4 | `Get-Item docs\reports\PHASE-7.15-HISTORICAL-OUTBOX-OUTCOMES.md` + `git status --porcelain -- <that file>` | 0 | deliverable size/mtime and its porcelain status |
| 5 | `Select-String` over §12 of the 7.15 report | 0 | the collection verdict, its window and its own timing disclosure |
| 6 | `Select-String`/`Get-Content` over the counter sources listed in §B | 0 | the seven displayed values and the four derivations |
| 7 | `Select-String apps\api\prisma` (126 `*.sql` files) + `src\auth\rbac\**` | 0 | which roles can hold `announcements.manage` (A3) |
| 8 | `Get-ChildItem apps\web\src -Recurse -Include *.spec.ts,*.spec.tsx` (counted) | 0 | 180 web specs; 34 in `components/core`; **no** `CoreHomeMetrics` spec of any kind |

Files read in cited regions this step: `CoreHomeMetrics.tsx` (all 258 lines), `CoreNotificationBell.tsx` (:1-200),
`CoreNotificationsView.tsx` (:55-175, :206-207), `CoreAnnouncements.tsx` (:1-235), `CoreCommunicationsCenter.tsx`
(all 117 lines), `CoreDashboardWidgets.tsx` (:72, :170, :183-206), `apps/web/src/lib/announcements-api.ts`,
`apps/web/src/lib/notifications-api.ts`, `apps/api/src/announcements/announcement.service.ts` (:1-330),
`announcement.controller.ts` (all 72 lines), `announcement.dto.ts`, `apps/api/src/notifications/notification.service.ts`
(:1-185), `dto/notification-query.dto.ts`, `apps/api/src/auth/rbac/guards/roles.guard.ts` (all 115 lines),
`services/permission.service.ts` (:55-130), `constants/permissions.ts`, `constants/roles.ts`,
`prisma/core/migrations/20261026090000_organization_announcements/migration.sql`, `apps/api/test/global-setup.ts`,
---

## B. Step 1 — the counter semantics

### B.1 How the four identities were established (no guessing)

The charter does **not** name a canonical set of four values for this family. What it does is:

- §6 "Pairs that **must not** be forced to match merely because they look related" — four pairs, of which the first two
  concern this family: *personal unread notifications vs. organisational unread announcements*, and *unread
  announcements vs. total published announcements*;
- §3.3 — the Home strip is five tiles, two of them in this family, and its two structural risks R-1/R-2;
- §15 step 4 (§6 semantics) — "the four pairs, starting with the two Home tiles".

Because the quartet is not named, the honest method is an **enumeration rule** rather than a guess: *every displayed
value in `apps/web/src` that renders an aggregate of announcement or notification state.* Applying it yields **seven**
displayed values, produced by **four distinct derivations**. All seven are recorded; the two the reproduction actually
compared are marked. Nothing is left out and nothing is invented.

### B.2 The four derivations

| id | derivation | endpoint / query | server definition | bounded by a page? |
|---|---|---|---|---|
| **D1** | server aggregate, notifications, caller-scoped | `GET /notifications/unread-count` | `notification.service.ts:166-172` — `count({ userId, tenantId, readAt: null })`; served by `Notification_userId_readAt_idx`; comment: "never materialises notification rows" | **no** — true aggregate |
| **D2** | client filter over **page 1** of announcements | `GET /announcements?page=1&pageSize=10` | `announcement.service.ts:38-78`: `where` = tenant + `status:'PUBLISHED'` + `startsAt ≤ now < endsAt` + audience OR; items page + `total` in one `$transaction`; `readAt` attached per item from `AnnouncementReadState` (`:69-75`) | **yes** — `items.filter(a => !a.readAt).length` over ≤10 rows (`CoreHomeMetrics.tsx:91-93`) |
| **D3** | client filter over **page 1** of notifications | `GET /notifications?limit=5` | `notification.service.ts:132-160`: `{userId, tenantId}` ownership, optional `state` filter, ordering `createdAt desc, id desc`, over-fetch by one for `hasMore` | **yes** — `items.filter(isUnread).length` over ≤5 rows (`CoreDashboardWidgets.tsx:195, 202`) |
| **D4** | server **lifecycle** total of announcements | same `GET /announcements` response, field `total` | `announcement.service.ts:67` — `count({ where })` over the same audience/status/window predicate; **read-state is not part of the predicate** | no — but it counts *published*, not *unread* |

Page-size facts needed to read D2/D3 (previously `UNKNOWN`, §G.2 of the step 1–3 report — now closed): the client
hard-codes `pageSize=10` for announcements (`apps/web/src/lib/announcements-api.ts:78`); `AnnouncementQueryDto` defaults
to 10 and caps at 50; `NOTIFICATION_PAGE_SIZE = 20` and `NOTIFICATION_MAX_PAGE_SIZE = 100`
(`notifications-api.ts:61-62`); the dashboard widget asks for `WIDGET_LIST_SIZE = 5`
(`CoreDashboardWidgets.tsx:72, 170`).

### B.3 The seven displayed values

| id | label (fa) | component · file:line | derivation | channel(s) subscribed | refresh mechanism | compared in the reproduction? |
|---|---|---|---|---|---|---|
| **V1** | «اطلاعیه‌های خوانده‌نشده» | `CoreHomeMetrics.tsx` — label `:176`, value `:91-93` | **D2** | `inbox` only (`:57`, dep `:104`) | realtime bump → full 5-request re-read; **no poll**, no manual control | **yes** |
| **V2** | «اعلان‌های خوانده‌نشده» | `CoreHomeMetrics.tsx` — label `:168`, value `:89-90` | **D1** | `inbox` only (`:57`, dep `:104`) | same 5-request re-read; **no poll** | **yes** |
| **V3** | bell badge (formatted `formatUnreadBadge`) | `CoreNotificationBell.tsx` — count `:78-87`, badge `:189` | **D1** | `notifications` (`:89`) | realtime bump **+ 60 s `setInterval`** (`:45, :94-96`) → self-healing | no |
| **V4** | notifications page header «… خوانده‌نشده» | `CoreNotificationsView.tsx` — `:91-104`, rendered `:206-207` | **D1** | `notifications` (`:84`) | realtime bump + own mark-read/mark-all → `refreshCount()`; no poll | no |
| **V5** | communications-centre «اعلان‌های شخصی» tab chip | `CoreDashboardWidgets.tsx:195, 202` → `CoreCommunicationsCenter.tsx:53-55, 71, 88-95` | **D3** | `notifications` (`:185`) | realtime bump; body mounts only when the tab is opened (`CoreCommunicationsCenter.tsx:104-106`) | no |
| **V6** | communications-centre «اطلاعیه‌های سازمانی» tab chip | `CoreAnnouncements.tsx:195` → `CoreCommunicationsCenter.tsx:102` | **D2** | `announcements` (`:184`) | realtime bump; lazy tab mount as V5 | no |
| **V7** | announcements feed footer «N اطلاعیه فعال / در سازمان» | `CoreAnnouncements.tsx:210` (`data.total`) | **D4** | `announcements` (`:184`) | same effect as V6 — same component | no |

Two adjacent, non-counted unread markers use the same rule as D2 and are recorded for completeness: the per-row «جدید»
### B.4 The four required questions, answered per counter

**(1) Source and exact definition** — D1/D2/D3/D4 in §B.2; the endpoint, the predicate and the arithmetic are all
above. One definitional asymmetry is decisive and must not be papered over: **D2/D3 count *unread rows inside one
page*; D1 counts *every unread row*; D4 counts *every published row, read or not*.**

**(2) Page-1 count vs. total records** — D2 is bounded by `pageSize=10`, ordered `publishedAt desc nulls last,
createdAt desc, id asc` (`announcement.service.ts:64`). It is therefore the unread count of the **ten newest visible
announcements**, not of all visible announcements. D3 is bounded by 5 (widget). The same response carries `total`
(D4), which is the *complete* visible-published count — so V1 and V7 sit in the same payload but measure different
things, and a difference between them is expected, not a defect. `R-1` is therefore **structurally real and now
quantified**: V1 is correct as an unread count only while the caller's unread items all fall inside the newest ten
visible announcements. Nothing enforces that invariant, and no endpoint exposes the true unread total.

**(3) Effect of `readAt`, publication status, audience and tenant** — read-state is per-user and separate from the row:
announcements use an `AnnouncementReadState` row upserted per `(announcementId, userId)` (`:260-264`), attached to items
as `readAt` (`:69-75`), and `absent row` ≡ `readAt null` ≡ unread; notifications carry a row-level `readAt` column, and
`state=unread|read` maps to `readAt: null` / `not null` (`notification.service.ts:143-144`). Publication status and the
display window filter **announcements only** (`status:'PUBLISHED'`, `startsAt ≤ now < endsAt`, `:43-56`); notifications
have no status field. Audience filtering exists only for announcements: `audienceMode='ALL'` OR `userRecipients` contains
the caller OR `groupRecipients` contains a key in `userGroupKeys(...)`. **`userGroupKeys` returns `[]` unconditionally**
(`:108-111`, a fail-closed `TODO(directory)`) — so the `GROUPS` disjunct can never match. Tenant: both services scope on
the actor's tenant *and* the caller's own id, resolved from `RequestContextService` and cross-checked against the
controller's subject (`notification.service.ts:112-130`).

**(4) Expected behaviour after a realtime event vs. after a full refresh** — the event→channel map
(`RealtimeProvider.tsx:56-67`) sends `notification.created` → `[notifications, inbox]` and `announcement.published` →
`[announcements, inbox]`, so **V1/V2 are reached through `inbox` and V3–V7 through their own channel; every one of the
seven is invalidated by the publish event** (this re-confirms F-7 of the previous report). A full refresh re-runs the
same queries, so the only way a value can differ between realtime and refresh is that the realtime bump did not happen
or the socket was not delivering — never that refresh reads a different query.

What is **not** equivalent across the seven: after a **read-state** change (`markAnnouncementRead`,
`markNotificationRead`, `markAllNotificationsRead`) the server publishes **nothing** — `announcement.service.ts:242-266`
does an upsert and returns, and no announcements/notifications file calls `publishToUsers` except the publish site
(`:201`). Each surface updates only itself (V3/V4 patch their own list and re-call `refreshCount()`), so **V1 and V2 keep
a stale number until some unrelated `inbox`-bumping event, a remount or a manual refresh** (F-6, re-confirmed). V3 is
### B.5 Which values are genuinely inconsistent, and which are simply different metrics

| pair / group | relationship | verdict |
|---|---|---|
| **V2, V3, V4** | all three are **D1** | **consistent by construction** — same endpoint, predicate and scoping. Divergence can only be *temporal* (V2 has no poll; V3 polls every 60 s). Not a metric difference. |
| **V1, V6** | both **D2**, same page size 10 | **same metric, same rule — divergent invalidation**: V1 listens to `inbox`, V6 to `announcements`, and V6 exists only while its tab is mounted. Genuinely inconsistent *transiently*; the defect is in invalidation, not arithmetic. |
| **V5 vs V2/V3/V4** | **D3 (≤5)** vs **D1 (unbounded)** | **genuine inconsistency of one logical counter** ("unread notifications"): the chip can show `۵` while the bell beside it shows `۲۰۰`. This is exactly the §2 duplication-check case — same name, two rules. |
| **V1 vs V2** (the reproduction's own tiles) | **D2 (≤10)** vs **D1 (unbounded)**, both invalidated by `inbox` only | **different metrics.** A differently-sized number here is *not* a defect and must not be "aligned" (§6). Nor can it explain the reproduction: a refresh re-reads the same page-1 query, so a value that *changes* on refresh is staleness, not arithmetic (H3, re-confirmed). |
| **V7 vs V1** | **D4 (lifecycle)** vs **D2 (read-state)** | **different metrics by definition** — charter §6 pair 2. Must never be forced to match. |
| **V1 vs V3/V4/V5** | announcements vs notifications | different tables and audience rules — charter §6 pair 1. Not comparable. |

**Consequence for the phase's mission statement.** Only two comparisons above are defects in the sense §0 uses:
**V5's page filter** (a duplicate of an authoritative aggregate) and **V1/V6's invalidation asymmetry**. The tile that
started the phase (V1) is not wrong in its arithmetic; it is (a) a bounded projection whose bound is undocumented, and
(b) the announcements surface with no read-state invalidation and no poll. Both are **`PRODUCT DECISION REQUIRED`**:
whether «اطلاعیه‌های خوانده‌نشده» means "unread in your feed" (D2, page-bounded, cheap) or "unread anywhere in your
organisation" (needs a **new** aggregate endpoint — A1), and whether the communications-centre chip must agree with the
bell. The client comment describes the mechanism ("items' readAt on the first page", `CoreHomeMetrics.tsx:23`), not the
product meaning. **R-1 is closed as a structural fact and escalated as a product decision; it is not closed as "correct".**




---

## C. Step 2 — the scheduled Phase 7.15 outcome (read-only readback)

Inspected in **list mode only**; no trigger, run-now, cancel, resume, edit or reschedule action was issued, and the
schedule's `enabled` flag was not touched.

| field | value (measured, not inferred) |
|---|---|
| title | `PHASE 7.15 follow-up - historical outbox outcome collection (read-only)` |
| `scheduleId` | `sched_80d2c221-1b6d-4da0-8f44-83a3fb59487a` |
| `specId` (from the run record) | `cspec_44136377-db15-4849-9424-d24284f2d7b9` |
| kind | `one_off` (one-time schedule) |
| intended run instant | `2026-10-28T16:15:00Z` = `19:45` local (schedule metadata `__hubScheduleRunAt`) |
| **observed status** | **result exists — run `status: done`** |
| run id | `crun_6067250c-b852-4bd7-acf7-0e0c8eebbe98` |
| `startedAt` / duration | `2026-10-28T16:15:14.432Z`, completed in **10 m 59 s** (→ ends ≈ `16:26:13Z`), consistent with the schedule's `lastRunAt`/`updatedAt` `2026-10-28T16:26:12Z` |
| run record location | `C:\Users\ramza\.cline\cron\reports\crun_6067250c-b852-4bd7-acf7-0e0c8eebbe98.md` (12 361 bytes). The schedules workspace itself is **empty (0 entries)**, so the run record lives under `cron\reports` |
| completed execution result | **yes** — the run wrote its deliverable `docs/reports/PHASE-7.15-HISTORICAL-OUTBOX-OUTCOMES.md`, `LastWriteTime` `2026-10-28 19:55:33` local = **`16:25:33Z`**, whose status line reads «COLLECTED — 9 of 9 `SUCCESS` (section 12)» over the section-12 window `16:16:05Z – 16:17:55Z` |
| outcome | 9 × `SUCCESS`; 0 pending; 0 failed (its §12.8). It claims closure of the actor-identity defect **at the data level for these nine only**, and lists its non-claims (Production/`E:\ERP`, the 894/371 backfill, the 7.8 Realtime matrix, observation of the relay at the *original* schedule) |
| writes by that run | per its §0/§12.10 and the run record: **no database write** (SELECT-only), no service lifecycle action, `HEAD` still `6ebdb4c`, nothing staged — the report file is its only write, and it is **untracked** in git (`?? docs/reports/PHASE-7.15-HISTORICAL-OUTBOX-OUTCOMES.md`) |

**Discrepancy between the scheduled 7.15 run and the separately completed 7.15A — recorded, not smoothed over.** The
scheduled run did **not** observe the relay process the nine events at their scheduled instants. Its own §12.6 discloses
that the nine were actually recorded at `2026-10-27 23:25:44Z`, *before* their original `next_at`, because **7.15A
advanced only `next_at`** of these nine rows under explicit operator authorization; consequently the scheduled due
instants (`2026-10-28 04:39:43Z – 16:07:00Z`) elapsed with the outbox already empty and with **no relay log line at
all**. The scheduled run's result is therefore a **17-hour durability and independent re-measurement** of a write 7.15A
had already caused — a data-level confirmation, **not** a second observation of the relay obeying its schedule. 7.15A
and the scheduled 7.15 run are **not** conflated here: different operations, different days, different evidence, and
only the second is a scheduled execution.

Two further measured facts belong with that result and are **not** reconciled to the letter: the run's stated collection
window (`16:16:05Z–16:17:55Z`) precedes its own artifact mtime (`16:25:33Z`) by ~8 minutes, and the schedule's
`lastRunAt` (`16:26:12Z`) follows that mtime by ~39 s. That is consistent with "queries 16:16–16:18, report written
16:25, session closed 16:26", but the intermediate minutes are evidenced by nothing read here — recorded `UNKNOWN`, not
asserted as either consistent or contradictory. Aggregates in that run are `1480 / 49 / 386` rather than the predicted
`1275 / 10 / 381`, reconciled in its §12.4 by 204 unrelated rows written by 7.16–7.20 acceptance work.

**Effect of the 7.15 run on this phase's evidence.** None that contradicts anything: it touched no file under `apps/`,
and its report is a pre-existing untracked artifact (written `16:25:33Z`, i.e. **before** the step 1–3 baseline was taken
at `16:54:28Z`). The three artifacts of the previous step remained the only new porcelain entries.

---

## D. Step 3 — updated H1–H5 register, and three corrections to the step 1–3 report

### D.1 Correction 1 — F-3's read-path clause is **wrong** (the mechanism narrows, it does not widen)

The step 1–3 report stated: *"an announcement whose audience mode is `GROUPS` emits no frame at all, while the read path
still shows it (the list query resolves group recipients, and `markRead` counts them at `:255`)"*. Two of those three
clauses are now falsified by reading the helper the list query calls:

- `userGroupKeys` is a **stub returning `[]` unconditionally** (`announcement.service.ts:108-111`, `TODO(directory)`:
  *"Fail-closed empty until that integration is implemented"*). The `groupRecipients` disjunct is therefore
  `groupKey: { in: [] }` — never satisfiable — in the list query (`:52`), in `markRead`'s visibility probe (`:255`) and
  in `readReport`'s audience gate, which short-circuits even earlier: `audienceMode === 'GROUPS'` → `{ resolvable:
  false, total: 0, read: 0, unread: 0, items: [] }` (`:280-281`).
- `markRead` at `:255` is a **visibility probe**, not a count of recipients; the count is `total - read` inside
  `readReport` (`:316`), and for `GROUPS` that path returns zeroes by construction.

**Consequence.** `GROUPS` is consistently fail-closed on **both** paths — fan-out (`:238`) *and* read. A `GROUPS`
announcement is therefore **invisible to everyone** today; it cannot present as "appears on refresh but never arrives
live", because there is nothing for a refresh to reveal. The mechanism F-3 describes (a publish that emits no frame) is
**still CONFIRMED**, and it remains a real product-level gap (a manager can publish an announcement that reaches nobody
and the UI says nothing, `CoreAnnouncements.tsx:155` even documents that read/delivery is not tracked) — but **it is
withdrawn as a candidate explanation of the reproduction**. The previous report's §D.1 sentence above is superseded by
this paragraph; the underlying `:217-239`/`:200` citations stand.

### D.2 Correction 2 — R-1 is closed as a fact: **no authoritative unread-announcements aggregate exists**

`announcement.controller.ts` declares exactly ten routes (all listed in §A.7): list, `management`, create, edit,
attachment upload/remove/url, `:id/read-report`, `:id/read`, `:id/status`. There is **no** unread-count or aggregate
endpoint. The only server-side unread number is per-announcement and manager-only (`:id/read-report` → `unread`). So the
answer to §6's question — *"does any endpoint expose an authoritative unread-announcements aggregate, or must one be
counted?"* — is: **none exists, and `total` in the list payload is not it** (it counts published, not unread).
Choosing an aggregate therefore means **adding an endpoint** (A1), which is a product/architecture decision, not a bug
fix.

### D.3 Correction 3 — F-10 restated more precisely (no `CoreHomeMetrics` spec of any kind)

The previous report said `CoreHomeMetrics` has no realtime spec while 11 of 32 consumers do. Recounted from source:
`apps/web/src` holds **180** spec files; `components/core` holds 34, of which exactly three are realtime specs
(`CoreAnnouncements.realtime.spec.tsx`, `CoreNotificationBell.realtime.spec.tsx`,
`CoreNotificationsView.realtime.spec.tsx`); and **no spec file mentions `CoreHomeMetrics`, `useHomeOverview` or
`core-home-metrics` at all** (a repository-wide search over `*.spec.ts*` returned nothing). The finding therefore
strengthens: the component in the reproduction is not merely missing its *realtime* test — it has **no test**.

### D.4 The register, updated by step 4

Each row states whether the status concerns the **mechanism** or the **specific reported symptom** (the `1 → 2`
transition), as §15 step 3 requires.

| id | status after step 4 | mechanism or instance? | evidence | smallest next observation that would close it |
|---|---|---|---|---|
| **H1** *missing / stale invalidation* | **REJECTED as the mechanism** (a publish *does* reach both tiles, `RealtimeProvider.tsx:57-58`). **CONFIRMED as a partial-staleness mechanism for read-state changes** — new in step 4. **Instance UNPROVEN.** | mechanism | publish events reach V1/V2 through `inbox`; but no read-state transition emits anything (`announcement.service.ts:242-266`) and V1/V2 have **no poll** while V3 polls every 60 s (`CoreNotificationBell.tsx:45,94-96`). Net: a tile can be stale indefinitely with the socket perfectly healthy. | one capture with the socket state, the frame log and two API reads (A3) |
| **H2** *publisher gap* | **REJECTED as "not emitted at all"** (`:201`, post-commit). **CONFIRMED as audience-gated, and narrowed**: `GROUPS` → `[]` (`:238`) is deliberate fail-closed, matching a read path that hides `GROUPS` too (`:108-111`, `:280-281`). `tenantId === null` → `[]` (`:218`) is unreachable for a published row, because `transition` requires an actor with a tenant (`:174`, `:31`). **Withdrawn as an explanation of the reproduction** (§D.1). | mechanism | `announcement.service.ts:108-111, 192-239, 280-281` | none for the mechanism; the *product* question ("should `GROUPS` reach anyone?") is an owner decision |
| **H3** *page-1 count semantics* | **CONFIRMED as a latent, quantified defect** (V1 ≤ 10, D2) — now with the page size known (`announcements-api.ts:78`, DTO default 10, cap 50). **REJECTED as the explanation of the transition** (a refresh re-reads the same window). | mechanism (latent) | §B.2, §B.4(2) | a data read of the caller's visible-published set vs. page 1 (not authorised here) |
| **H4** *two sources diverging by design* | **REJECTED as the explanation; the warning now has a number.** Step 4 shows the two Home tiles are D2 vs D1 — different metrics — and that V5 vs V2/V3/V4 is a *real* duplicate divergence of one logical counter. | mechanism | §B.5 | none — this is a semantics/product question, not a defect to reproduce |
| **H5** *dedupe masking a transition* | **REJECTED for these tiles; UNPROVEN in general** (unchanged — step 4 read no further payload shapes). | mechanism | `RealtimeProvider.tsx:100-108`; `announcement.service.ts:178-179` (one-way `DRAFT → PUBLISHED`) | enumerate every publisher's payload for the `kind`/`status` omission case |

**Where step 4 leaves the reproduction.** With the `GROUPS` path withdrawn (§D.1) and the metric difference excluded
(§B.5), the surviving explanations for "the value changed on refresh but not live" are narrow and specific: (i) a
`announcement.published` frame that was emitted but not delivered to that session (socket closed/absent, or the registry
not bound — `registry` is `@Optional()` in `announcement.service.ts:24`, so a runtime without the module silently
publishes nothing, `:198`); (ii) the observer's session holding a different tenant/scope than the publisher assumed; or
(iii) **no new announcement at all** — i.e. the change came from the read path's window/audience predicate crossing a
threshold between the two reads, which a refresh re-evaluates but a frame does not cause. All three are **`UNPROVEN`**
and all three need the same single capture.

---

## E. Step 4 (deliverable) — the approval package, prepared and **not executed**

None of the three items below has been performed. No file was edited, no test was run, no record was created, removed
or published, and no process was touched while preparing them. Earlier authorisations (7.20J, and the architectural
decisions R1/R2) are **not** treated as authorisation for this phase.

### E.1 A1 — a controlled window for source edits

| item | statement |
|---|---|
| proposed web files | `apps/web/src/components/core/CoreHomeMetrics.tsx` — **only** the announcements tile's derivation (`:91-93`) and, if the tile's channel changes, its subscription/dep set (`:57`, `:104`); `apps/web/src/components/core/__tests__/CoreHomeMetrics.realtime.spec.tsx` — **new** file (no spec of any kind exists today, §D.3) |
| conditionally proposed web file | `apps/web/src/components/core/CoreDashboardWidgets.tsx` (`:195`, `:202`) — only if the owner decides the communications-centre chip must read D1 instead of D3 (the genuine duplicate divergence in §B.5) |
| conditionally proposed api file | `apps/api/src/announcements/announcement.service.ts` — **only** if the owner decides (a) `GROUPS` must reach its members and/or (b) a true unread-aggregate must exist. Smallest plausible scopes: `userGroupKeys` (`:108-111`) + `publishedAudienceUserIds` (`:217-239`) for (a); a new count method/route (controller `:16-25`) for (b). **Neither is justified by the evidence alone** — (a) needs the directory contract, (b) is a meaning change that §8 says must be declared, not smuggled |
| files explicitly **not** in scope | `notification.service.ts`, `RealtimeProvider.tsx`, `connection-registry.ts`, every other module's consumers, all migrations/seed/schema, all generated clients |
| could the Nest watcher reload the API? | **yes, if any `apps/api/src` file is saved.** `ariya-api` runs `nest start --watch` (`start:dev`, `apps/api/package.json`); PM2 `watching` is disabled, so the reload comes from the in-process watcher, not PM2. This is exactly why A1 exists. A web-only window does **not** reload the API, but `next dev` hot-reload can refresh an open browser tab — which is itself an observation to record during a live run (charter §3.6) |
| required safeguards | web edits: finish before any capture, or declare the reload as part of the evidence; api edits: stop the watcher (or accept a controlled reload), then `npm run lint`, `npm run type-check` (web) / `npm run lint` + `npm run build`-equivalent type check (api), then focused tests, then a deliberate restart, then health/ready |
| observable health checks | `GET /api/v1/health` → `200`, `GET /api/v1/ready` → `200` (bare `/health`, `/ready` are `404`); `pm2.cmd list` shows `ariya-api` online and, if restarted deliberately, **one** increment in `restarts` — recorded, not inferred |
| under **this** task | **no restart and no source edit occurred**, and none will until A1 is granted in writing |
| new prerequisite discovered by step 4 | `CoreHomeMetrics` has no test at all, so the "extend an existing spec" convention cannot be followed — a **new** spec file is unavoidable, which is itself part of what A1 must authorise |

### E.2 A2 — test authorisation, with every command classified by side effect

| # | command | class | side effects to expect | authorised now? |
|---|---|---|---|---|
| 1 | `npx jest src/components/core/__tests__/CoreHomeMetrics.realtime.spec.tsx` (from `apps/web`, output piped to a log file per charter §3.6) | **LOCAL-ONLY** | runs Node/Jest in-process; no network, no database; writes only the log | **no** (the spec does not exist until A1) |
| 2 | `npx jest` (full web suite, 180 spec files) from `apps/web` | **LOCAL-ONLY** | in-process Jest; jsdom; no database write | **no** — proposed, not run |
| 3 | the five existing realtime specs (`RealtimeProvider.spec.tsx`, `hr-realtime.spec.tsx`, `production-realtime.spec.tsx`, `BlogEditForm.realtime.spec.tsx`, `HrPersonnelTrafficReportView.realtime.spec.tsx`) — the run of `RealtimeProvider` already executed in the previous step, 15/15 passed | **LOCAL-ONLY** | in-process; no database | previously run, not re-run here |
| 4 | `npm run test` in `apps/api` (`testRegex .*\.spec\.ts$`) | **LOCAL-ONLY** | in-process Node; API-unit specs must not require a live database (charter §9) | **no** — proposed |
| 5 | `npm run lint` / `npm run type-check` (web) and `npm run lint` (api) | **READ-ONLY** (lint/tsc emit no files in check mode) | none; `lint:fix` and `format` are **excluded** | **no** — proposed |
| 6 | `npm run test:e2e`, `test:e2e:ci`, `test:e2e:financial-check`, `:inventory`, `:procurement`, `:seed-conformance` | **DATABASE-WRITING — hard-excluded** | `apps/api/test/global-setup.ts:50` runs `npm run db:migrate` (Prisma `migrate deploy` across **nine** schemas) and `:57` runs `npm run db:seed`, gated by the E2E-STAGING-ISOLATION guard (`E2E_SEED_OPT_IN`, `E2E_SEED_ALLOWED_DBS`, `E2E_PG_FORBIDDEN_SYSTEM_IDS`, `:61-66, 90-97`) | **NO — requires a separate, explicit A2 grant naming the target database** |
| 7 | `npm run db:migrate`, `npm run db:seed` | **DATABASE-WRITING — hard-excluded** | migrates/seeds the Development cluster | **NO (never under this phase's read-only rules)** |
| 8 | anything touching `E:\ERP`, Production, or another cluster | **out of scope entirely** | — | **NO** |

Caveat recorded for honesty: command 2 (full web suite) is `LOCAL-ONLY` **as configured**, but the suite must be
re-checked for specs that reach the network before it is run — that check is itself cheap and read-only, and is proposed
as a precondition of A2 rather than assumed here.

### E.3 A3 — live acceptance: **BLOCKED — OWNER DECISION REQUIRED**

A3 cannot be reduced to "click publish once" after step 4, because the publish route is permission-gated by a
permission that **no seeding path grants**, and because publishing is **irreversible for the row it touches**.

| item | finding |
|---|---|
| exact UI operation | «انتشار» on a `DRAFT` row of `AnnouncementManagementView` (`CoreAnnouncements.tsx:141, 222`) → `window.confirm` → `transitionAnnouncement(id, 'PUBLISHED', version)` (`announcements-api.ts:89`) → `PATCH /announcements/:id/status` — **or**, if a pre-existing DEV draft is unavailable, create one first via «اطلاعیه جدید» (`POST /announcements`) |
| intended observable outcome | a listening session (second tab) receives an `announcement.published` frame, the `announcements`/`inbox` versions advance, V1/V6/V3/V4 re-read, and the value moves **without** a refresh; recorded per tab, with timestamps, for both `audienceMode = ALL` and `audienceMode = GROUPS` |
| anticipated **writes** | transition path: 1 `Announcement` row **updated** (`status → PUBLISHED`, `publishedAt`, `publisherId`, `publisherName`, `version + 1`, `announcement.service.ts:183-188`) + 1 audit row (`:190` → `this.audit(tx, ...)`, same transaction). Create path adds 1 `Announcement` row, N `AnnouncementUserRecipient`/`AnnouncementGroupRecipient` rows (`:120-130`), 1 audit row. **Reading a notification on the observer side adds 1 `AnnouncementReadState` row per call** (`:260-264`); `markAllNotificationsRead` updates every unread `Notification` row for that user (`notification.service.ts:179+`) |
| identity / role required | `announcements.manage` (`announcement.controller.ts:22-34, 68`), checked by `RolesGuard` → `PermissionSource.getEffectivePermissions` → `PermissionService.getUserPermissions` |
| **why this is a blocker** | `announcements.manage` **is not granted to any role by any seeding path**: the permission row exists (`core/migrations/20261026090000_organization_announcements/migration.sql:24-27` inserts id `announcements-manage`, `ON CONFLICT DO NOTHING`) but **no `RolePermission` insert for it exists in any of the 126 `*.sql` files**, and the code-side catalogue does not mirror it either (`constants/roles.ts` contains **no** `ANNOUNCEMENTS_*` entry; the `SUPER_ADMIN` array is an explicit enumeration, and `permissions.ts:8` only declares the string). `RolesGuard` has **no** SUPER_ADMIN bypass (`roles.guard.ts:61-101`: it requires the string in the effective permission set). Whether an operator granted the row by hand in the DEV database is **DB data that this step is not authorised to read** → `UNKNOWN` |
| therefore | either (a) the owner authorises a **read-only** DB check for who (if anyone) holds it, or (b) the owner names an existing identity that already holds it, or (c) the owner authorises **creating a role/permission grant** — a write the charter forbids without explicit authorisation. **None of these can be assumed** |
| retention / cleanup | publishing is one-way: `:178-179` permits `DRAFT → PUBLISHED` and `PUBLISHED → ARCHIVED`, never back to `DRAFT`. So an announcement used for the test cannot be restored to its prior state; the best available cleanup is a second write (`ARCHIVED`), which keeps the row and its audit trail. `AnnouncementReadState` rows and any notification rows written by the observer are also persistent. **The policy for both must be stated by the owner before anything is written** |
| prefer existing fixtures | `prisma/seed.ts` contains **no** announcement fixture at all (search over the file returns nothing), so no DEV draft exists to reuse from the seed; whether an operator-created draft exists is, again, DB data |
| under **this** task | no identity, role, permission, announcement, notification or read-state row was created, modified, published or deleted; no DB was queried |
| **classification** | **`BLOCKED — OWNER DECISION REQUIRED`** on (i) which identity may publish, and (ii) the retention/cleanup policy for the rows it writes |

---

## F. As found → as left

| | before this task | after this task |
|---|---|---|
| `apps/api/src/**` | untouched | untouched — no file created, edited, formatted or deleted |
| `apps/web/src/**` | untouched | untouched |
| tests / fixtures | untouched | untouched — **no suite was run in this step** (not even the one the previous step ran) |
| database | untouched | untouched — no connection, no query, no migrate, no seed, no record written or deleted |
| runtime | `ariya-web` / `ariya-api` / `ariya-docker-watch` online (as measured in the previous step) | unchanged — `pm2` was **not** invoked in this step, and no process was started, stopped, reloaded or reconfigured |
| scheduled Phase 7.15 | one-time schedule, `enabled`; its run had **already completed** at `16:26:12Z` — 18 minutes before this task opened — and its result existed but had not been read | **unchanged** — inspected in list mode only; the result is now read and recorded (§C); the schedule was not triggered, cancelled, paused, resumed or rescheduled |
| artifacts | `docs/evidence/phase-7.21/inventory.json`, `docs/reports/PHASE-7.21-READONLY-DISCOVERY-STEPS-1-3.md`, scratch `.tmp-721-consumers.txt` | **1 new untracked entry** — `docs/reports/PHASE-7.21-STEP-4-SEMANTICS-AND-GATES.md` (this file) — plus `inventory.json` **modified in place** on an already-untracked path, so it adds no porcelain entry (§G) |

Nothing in this step read a database, ran a suite, wrote a record, restarted a process or changed an approval state.

---

## G. Git status — initial vs. final, and what belongs to whom

Both counts use the same defect-free method (group by the two-character status prefix; the PowerShell 5.1 `??` trap
recorded in the previous report is avoided).

| | initial (this task, before any artifact) | final (after the two artifacts) |
|---|---|---|
| entries | **1019** | **1020** |
| ` M` tracked modified | 263 | 263 |
| ` D` deleted | 4 | 4 |
| `??` untracked | 752 | **753** |
| staged | 0 | 0 |
| branch / HEAD | `ui-redesign` / `6ebdb4c` | `ui-redesign` / `6ebdb4c` |

Attributable to **this** task (exactly one new entry — the inventory update edits an existing untracked path):

- `?? docs/reports/PHASE-7.21-STEP-4-SEMANTICS-AND-GATES.md` (**new**)
- `?? docs/evidence/phase-7.21/` (**pre-existing** from step 1–3; its `inventory.json` was **modified** by this step, which
  does not change the porcelain count because the directory entry already existed)

Everything else — the 263 modified, the 4 deleted and the remaining 752 untracked entries — is **pre-existing
work in progress**, untouched by this task, including the untracked `docs/reports/PHASE-7.15-HISTORICAL-OUTBOX-OUTCOMES.md`
written by the scheduled run at `16:25:33Z`. Nothing was staged, committed, pushed, stashed, reset, checked out or
cleaned.

---

## H. Limitations and the owner's open decisions

| # | limitation / decision | status |
|---|---|---|
| 1 | **Whose number is «اطلاعیه‌های خوانده‌نشده»?** D2 (unread within the newest 10 visible published items) or a true aggregate (needs a new endpoint)? No code, test or comment states the intent | `PRODUCT DECISION REQUIRED` — decides whether A1's third bullet exists |
| 2 | **Must the communications-centre notifications chip (D3, ≤5) agree with the bell/page (D1)?** This is the one genuine duplicate divergence found | `PRODUCT DECISION REQUIRED` — decides whether `CoreDashboardWidgets.tsx` enters A1 |
| 3 | **Should a `GROUPS` announcement reach anyone?** Today it reaches nobody on either path and the UI does not say so | `PRODUCT DECISION REQUIRED` + needs the directory contract; **not** a bug to fix silently |
| 4 | **Which identity may publish (A3)**, and does any DEV identity hold `announcements.manage`? | **BLOCKED — OWNER DECISION REQUIRED**; source shows no grant exists on any seeding path, the database was not read |
| 5 | **Retention/cleanup policy** for the rows an A3 publish writes (announcement + audit + read-state + notifications), given publishing is one-way | **BLOCKED — OWNER DECISION REQUIRED** |
| 6 | The `1 → 2` instance remains **UNREPRODUCED** without a live capture; step 4 narrowed the candidates but closed none | `UNPROVEN`; needs A3 |
| 7 | The correspondence-referral pre-commit emit (`correspondence.service.ts:2212`, inside the transaction) and the reachability of a rollback after `:2225` | still `UNKNOWN` — out of scope of step 4 |
| 8 | `CoreHomeMetrics` has no test at all, so no existing spec can be extended for the fix | recorded; shapes A1 |
| 9 | Runtime drift vs. charter §3.6 (listener pid, API restarts) was recorded in the previous step and **not** re-measured here, because `pm2` was deliberately not invoked | carried forward unchanged; no service was restarted "to check" |

---

## I. Stop conditions, checked rather than assumed

| condition (from the step-4 brief) | outcome |
|---|---|
| the scheduled task cannot be inspected without triggering it | **not encountered** — the result was fully readable in list mode and from its own run record; nothing was triggered |
| a counter's identity cannot be grounded in the report/source | **not encountered** — grounded in §B.1/§B.2 with the enumeration rule declared explicitly |
| any proposed command has uncertain write or runtime effects | **encountered once and fenced** — the API e2e commands write (migrate + seed); they are classified `DATABASE-WRITING` and left unauthorised (§E.2 rows 6–7) |
| the workspace or branch differs from the required values | **not encountered** — `E:\Ariya-Dev` on `ui-redesign` at `6ebdb4c`, `0` staged |
| a new approval, credential, identity, role, permission or data mutation would be needed | **encountered** — A3's publish requires `announcements.manage`, which no seeding path grants; recorded `BLOCKED` rather than worked around |







