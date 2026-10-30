# PHASE 7.21 — READ-ONLY DISCOVERY, STEPS 1–3

**Status: INVESTIGATION ONLY — no implementation, no live acceptance, no state change.**
Source of truth: `docs/PHASE-7.21-EXECUTION-PROMPT.md` §15 items 1–3. Evidence: `docs/evidence/phase-7.21/inventory.json`.
Repository `E:\Ariya-Dev` · branch `ui-redesign` · HEAD `6ebdb4c` · captured `2026-10-28T20:24:28+03:30` (`16:54:28Z`).

This report answers three questions with evidence and states plainly what it cannot answer:
what the realtime layer *actually* connects, which production surfaces subscribe to it, and **whether and when** the
announcement and notification publish paths emit. Nothing here is a fix, and nothing here authorises one.

Every claim below carries a `file:line`. Where the code does not settle a runtime question the answer is recorded
`UNKNOWN` — never inferred from a method name.

---

## A. Commands executed and files read

Commands (all read-only; full list with exit codes in `inventory.json` → `commands`):

| # | command (abridged) | exit | what it settled |
|---|---|---|---|
| 1 | `git rev-parse --abbrev-ref HEAD` · `git status --porcelain` | 0 | branch `ui-redesign`; baseline printed `1017` porcelain entries (`263` M, `4` D, `750` ??, `0` staged) captured **before** any artifact existed — the `??` figure was unreliable and is corrected in §I |
| 2 | `Select-String apps\api\src -Recurse -Include *.ts` over 10 event literals | 0 | which client-mapped event names exist in the API at all |
| 3 | `Select-String apps\web\src` over `useRealtimeVersion\(\s*'(\w+)'\s*\)`, tests excluded | 0 | the production consumer census, **recalculated** rather than inherited |
| 4 | `Select-String apps\api\src -Pattern publishToUsers`, specs excluded | 0 | every server fan-out site (`24` hits incl. interface + gateway) |
| 5 | `Select-String apps\api\src -Pattern createForUser`, specs excluded | 0 | every producer of notifications (`6` call sites) |
| 6 | `Select-String apps\web\src -Pattern messaging-socket\|MessagingSocket` | 0 | the second WebSocket's owner (`CoreMessagesView`) |
| 7 | `pm2.cmd list`, `Get-NetTCPConnection -State Listen`, `GET /api/v1/health`,`/ready` | 0 | runtime state, read-only: `200`/`200`, listeners `13000→25876`, `13001→14764` |

One command **failed by construction** and is recorded rather than hidden: a `foreach` built with the `??` operator
exited `1` under PowerShell 5.1 (`Unexpected token '??'`). It queried nothing; it was rewritten without `??` and
re-run (command 2). No state changed.

Files read in full: `apps/web/src/components/providers/RealtimeProvider.tsx` (all 330 lines, end to end),
`apps/api/src/messaging/connection-registry.ts` (:20–132), `apps/api/src/announcements/announcement.service.ts`
(:160–266), `apps/api/src/notifications/notification.service.ts` (:225–285), `apps/web/src/lib/messaging-socket.ts`
(:240–292), `apps/web/src/components/core/CoreHomeMetrics.tsx` (:53–110).
Files read in cited regions: the 6 `createForUser` producers; the `fanout` helpers of `leave`, `mission`,
`check-request`, `attendance`; `cms-realtime.ts`; `inventory-realtime.ts`; `commerce-notification.gateway.ts`.
Mechanical extraction: the effect body ±80 lines of **every** consumer listed in §C, written to
`.tmp-721-consumers.txt` (scratch, 160 lines) so the census is reproducible rather than recalled.

---

## B. Map A — every event the client maps, and who emits it

`RealtimeProvider.tsx:56-67` is the only event → channel map. The table below adds the **producer** column the
charter's §7 table does not have, and that column is where the surprises are.

| event | channels (client) | client line | server producer | behaviour on receive |
|---|---|---|---|---|
| `notification.created` | `notifications`, `inbox` | :57 | `notification.service.ts:257` | bump both + toast (:178-187) |
| `announcement.published` | `announcements`, `inbox` | :58 | `announcement.service.ts:201` | bump both + toast (:178-187) |
| `message.created` | `messaging`, `inbox` | :59 | `messaging.service.ts:678` | bump `messaging` (0 consumers) **and** `inbox` (19 consumers) |
| `conversation.updated` | `messaging` | :60 | `messaging.service.ts:451,491,684,756` | bump a channel with 0 production consumers |
| `request.created` | `inbox` | :61 | `leave.service.ts:480`, `mission.service.ts:798` | bump `inbox` |
| `request.status_changed` | `inbox` | :62 | `leave-approval:446`, `mission-approval:445`, `attendance:340/383/452`, `check-request:329`, `bom:676`, `bom-change:841` | bump `inbox` |
| `approval.pending` | `inbox` | :63 | **none** | unreachable — the name exists only in the client map |
| `reminder.created` | `inbox` | :64 | **none** | unreachable — reminders arrive as `notification.created` (`reminder-dispatcher.service.ts:141`) |
| `inventory.changed` | `shared` | :65 | `inventory-realtime.ts:43` | bump `shared` (9 consumers) |
| `cms.changed` | `shared` | :66 | `cms-realtime.ts:47` | bump `shared` (9 consumers) |

An unmapped frame is not an error path: `EVENT_CHANNELS[event] ?? []` goes to `bump`, which returns immediately for an
empty list (`:176`, `:139`). Three server events **are** published yet never arrive through this map:

| server event | emitted at | where it lands |
|---|---|---|
| `message.read` | `messaging.service.ts:746` | `MessagingSocket` only (`messaging-socket.ts:280`) |
| `typing.changed` | `messaging.service.ts:776` | `MessagingSocket` only (`messaging-socket.ts:286`) |
| `presence.changed` | `messaging.service.ts:795` | `MessagingSocket` only (`messaging-socket.ts:292`) |

Transport facts the reproduction depends on (details in `inventory.json` → `transport`): one socket per session
(`:206`); `{event, data}` frames serialised once server-side (`connection-registry.ts:96`); a **60 s** replay key of
`event + payload.id + kind/status` (`:100-108`, window `:171`); a full five-channel resync on every reconnect
(`:214`); and a second WebSocket whenever a messaging page is open (`CoreMessagesView.tsx:173`).

---

## C. Map B — channel → production consumers (recounted from source, not inherited)

Recalculated by matching `useRealtimeVersion('…')` across `apps/web/src` (tests excluded). The charter's figures are
reproduced **exactly**: **32** production call sites — `inbox` 19, `shared` 9, `notifications` 3,
`announcements` 1, `messaging` **0**; by module `hr` 9, `inventory` 7, `core` 6, `production` 4, `admin` 2,
`commerce` 2, `financial` 1, `reporting` 1.

| channel | consumers (file@line) |
|---|---|
| `inbox` (19) | `CommercePurchaseDetailView:257`, `CommerceTasksView:143`, `CoreDashboardActionWidgets:349`, `CoreHomeMetrics:57`, `CheckRequestListView:74`, `HrAttendanceView:257`, `HrLeaveApprovalView:265`, `HrLeaveTeamView:79`, `HrMissionApprovalView:161`, `HrMissionTeamView:79`, `HrMyAttendanceView:241`/`:983`/`:1080`, `HrTrafficReportView:292`, `HrPersonnelTrafficReportView:158`, `ProductionBomChangeDetailView:130`, `ProductionBomChangeListView:131`, `ProductionBomDetailView:87`, `ProductionBomListView:154` |
| `shared` (9) | `BlogEditForm:81`, `BlogListView:83`, `InventoryCountsView:127`, `InventoryHomeView:209`, `InventoryItemsView:110`, `InventoryMovementsView:262`, `InventoryStockView:136`, `InventoryTransfersView:176`, `InventoryWarehousesView:135` |
| `notifications` (3) | `CoreDashboardWidgets:185`, `CoreNotificationBell:89`, `CoreNotificationsView:84` |
| `announcements` (1) | `CoreAnnouncements:184` |
| `messaging` (0) | — messaging surfaces use their own socket (`CoreMessagesView.tsx:173`), so the channel is inert |

All 32 sites re-read **over the network**: the version sits in a fetch effect's dependency array and the effect awaits
an HTTP read (per-file `refreshes` in `inventory.json` → `consumers`). No site uses the version only for local state,
so a bump is always an API call.

Measured amplification: `CoreHomeMetrics` alone issues **five** requests per `inbox` bump (`:74-78` —
`fetchInboxUnreadCount`, `fetchHomeInbox`, `getUnreadCount`, `listAnnouncements(1,false)`,
`listUpcomingReminders(5)`), and `message.created` bumps `inbox` for every conversation member. One chat message can
therefore re-read up to 19 non-messaging registers plus 5 Home requests.

Not covered by tests, measured: 11 of the 32 consumers have a realtime spec (list in `inventory.json` →
`test_inventory.web.realtime_specs`); **`CoreHomeMetrics` — the component in the reproduction — has none.**

---

## D. Step 3 — whether and when announcements and notifications publish

Answered from source only. No write was performed to observe any of it.

### D.1 `announcement.published` — `apps/api/src/announcements/announcement.service.ts`

| question | answer |
|---|---|
| emitted at all? | yes — `:201`, inside the `.then()` that runs **after** `$transaction` resolves (`:192-209`) → post-commit by construction |
| gated? | two conditions: `this.registry` present (`:198`) **and** `recipients.length > 0` (`:200`) |
| audience | `publishedAudienceUserIds` (`:217-239`): `ALL` → every user of the tenant (`:231-236`); `USERS` → the explicit recipients (`:224-229`); `GROUPS` → **`[]` (`:238`)**; `tenantId === null` → `[]` (`:218`) |
| ordering vs persistence | after commit; the audience query itself is awaited (`:199`) |
| failure handling | no `try/catch` at the call site; `publishToUsers` cannot throw (`connection-registry.ts:95-100`, `116-124`) and **its delivered count is discarded** |
| read-state | `markRead` (`:242-266`) publishes **nothing** — marking an announcement read has no realtime effect on any surface |

**Consequence that bears on the reproduction:** an announcement whose audience mode is `GROUPS` emits **no frame at
all**, while the read path still shows it (the list query resolves group recipients, and `markRead` counts them at
`:255`). "Refresh reveals it, realtime never did" is precisely the observable shape of that code path — recorded as a
mechanism (F-3), not as a verdict, because the audience mode of the item in the screenshot is data this step did not read.

### D.2 `notification.created` — `apps/api/src/notifications/notification.service.ts`

| question | answer |
|---|---|
| emitted at all? | yes — `:257`, **after** `prisma.notification.create` resolves (`:240-252`) |
| audience | the single recipient (`[user.id]`); the tenant is forced to the recipient's own (`:243-244`) |
| failure handling | `createForUser` has no `try/catch`; **every** caller wraps it — correspondence (`:1182-1188`), commerce gateway (`:161+`), reminder dispatcher (`:151`), support (`:995+`), messaging (`:704+`) |
| who produces notifications | 6 call sites (`inventory.json` → `notification_producers`): letter fan-out `correspondence.service.ts:1173`; referral `:2212`; `commerce-notification.gateway.ts:150`; `reminder-dispatcher.service.ts:141`; `support.service.ts:996`; `messaging.service.ts:696` (offline members only) |

**Ordering exception, recorded rather than smoothed over.** The correspondence referral creates its notification
**inside** the enclosing `$transaction` (comment `:2209` — *"inside the transaction's commit scope"*, call `:2212`, empty
catch `:2221`). That is a **pre-commit emit**: a later rollback would leave a delivered frame pointing at a row that no
longer exists. The client self-heals on its next re-read, but whether a rollback is reachable after `:2225` was **not
read** (`UNKNOWN`).

### D.3 The remaining events, for completeness

- `request.created` — `leave.service.ts:480`, `mission.service.ts:798`; post-commit via `fanout()`, which no-ops
  without a registry (`:501`/`:582`), resolves `employeeId → linked Core userId` (`:503-506`), and **never** sends to
  the actor who made the change (`:507`/`:588`).
- `request.status_changed` — `leave-approval:446`, `mission-approval:445`, `attendance:340`/`:383`/`:452`,
  `check-request:329`, `bom:676`, `bom-change:841`; post-commit. The attendance payload carries
  `{id, kind:'attendance', status}`, which is exactly what lets the client `replayKey` tell `recorded` from `closed` on
  the same row inside the 60 s window. `check-request`'s `fanout` is a synchronous `void` method (`:325-330`) that also
  excludes the actor (`:328`).
- `inventory.changed` (`inventory-realtime.ts:43`) and `cms.changed` (`cms-realtime.ts:47`) — post-commit, wrapped in
  `try/catch → logger.warn` (`:49` in both): a fan-out failure is logged and swallowed, never surfaced to the caller.
- `message.created` / `conversation.updated` — `messaging.service.ts:678`/`:684` from `announceMessage` (`:660-687`):
  every member gets `message.created`, then each member gets their own `conversation.updated`, because unread counts
  are per-member. Offline non-sender members additionally receive a persisted notification (`:689-703`).

### D.4 The registry's own failure semantics

`InProcessConnectionRegistry.publishToUsers` (`connection-registry.ts:92-131`) serialises once, then per connection:
a serialise failure returns `0` after a `warn` (`:95-100`); a closed socket is reaped (`:110-114`); a failed `send` is
caught, logged at **debug**, and dropped (`:116-124`). It **never throws** and returns a delivered count that every call
site ignores. At the business layer, "nobody was connected", "serialisation failed" and "the frame was written" are
therefore indistinguishable.

### D.5 Read-state changes are invisible to realtime

Marking announcements read (`announcement.service.ts:242-266`) and marking all notifications read (client-side,
`CoreNotificationBell.tsx:178`, `CoreNotificationsView.tsx:161`) publish nothing at all. A second open surface can
therefore only converge on mount, on a manual refresh, or on some unrelated event — never on the read itself.

---

## E. Evidence-backed findings

| id | finding | evidence | status |
|---|---|---|---|
| **F-1** | The consumer census is reproduced exactly and was recalculated from source: 32 production call sites — `inbox` 19, `shared` 9, `notifications` 3, `announcements` 1, `messaging` 0; by module `hr` 9, `inventory` 7, `core` 6, `production` 4, `admin` 2, `commerce` 2, `financial` 1, `reporting` 1. | `inventory.json` → `consumers`; command 3, exit 0 | CONFIRMED |
| **F-2** | Two map entries have **no producer in the entire API**: `approval.pending` and `reminder.created` (`RealtimeProvider.tsx:63-64`). They are unreachable. Reminders do reach users, but as `notification.created` (`reminder-dispatcher.service.ts:141`), so the client map overstates the reminder path. | zero non-comment hits in `apps/api/src`; map at `:56-67` | CONFIRMED |
| **F-3** | A `GROUPS`-audience announcement emits **no frame at all**: `publishedAudienceUserIds` returns `[]` (`announcement.service.ts:238`) and the fan-out is guarded by `recipients.length > 0` (`:200`), while the read path still resolves group recipients (`:255`). The observable shape is exactly "the item appears on refresh but never live". | `announcement.service.ts:198-239` | CONFIRMED as a **mechanism**; whether it caused the screenshot is UNPROVEN (the item's `audienceMode` is data, not read) |
| **F-4** | One `inbox` frame costs **19** consumer refetches, and `CoreHomeMetrics` alone fires **five** requests per bump. | §C; `CoreHomeMetrics.tsx:74-78` | CONFIRMED |
| **F-5** | `message.created` maps to `['messaging','inbox']` (`:59`), so **a chat message re-reads 19 non-messaging registers**, while the `messaging` channel it also bumps has **0** consumers. | `:59`; `messaging.service.ts:678`; §C | CONFIRMED |
| **F-6** | Read-state transitions emit nothing server-side (`announcement.service.ts:242-266`) or client-side (`CoreNotificationBell.tsx:178`, `CoreNotificationsView.tsx:161`): after "mark all read", a second open surface keeps its stale counter until some unrelated event, a refresh or a remount. | §D.5 | CONFIRMED |
| **F-7** | **Correction to R-2 as stated.** The Home strip splits the two counters into two components that subscribe to **different** channels (`CoreHomeMetrics.tsx:57` → `inbox`; `CoreDashboardWidgets.tsx:185` → `notifications`), but both events that can change them map to **both** `notifications` *and* `inbox` (`:57`, `:58`). The strip therefore **over**-fetches (5 requests per unrelated inbox frame); it does not *miss* either event. R-2 as an under-subscription defect is not supported by source. | `RealtimeProvider.tsx:57-58`; `CoreHomeMetrics.tsx:57,104`; `CoreDashboardWidgets.tsx:185-186` | R-2 (as an under-subscription defect) **REJECTED**; the over-fetch it hides is real |
| **F-8** | The two adjacent tiles are derived by **two different rules**: the announcements tile is `items.filter(a => !a.readAt).length` over `listAnnouncements(1, false)` (`:91-93`, `:77`) — a client-side filter over page 1 — while the notifications tile is the server aggregate `getUnreadCount()` (`:76`). R-1 is structurally real; it is not able to explain the observed transition (see H3). | `CoreHomeMetrics.tsx:76-93` | CONFIRMED (structure) |
| **F-9** | `publishToUsers` never throws and its delivered count is discarded at every call site, so "no connection", "serialise failure" and "delivered" are indistinguishable to the business layer. | `connection-registry.ts:92-131`; §D.4 | CONFIRMED |
| **F-10** | The component in the reproduction has **no realtime test**: 11 of the 32 consumers have one, `CoreHomeMetrics` is not among them. | `inventory.json` → `test_inventory.web` | CONFIRMED |

---

## F. Hypothesis register — interim disposition

Settled against **source evidence only**. `H1`, `H2` and `H5` each have a runtime half that source cannot close: that
half needs a live listener plus an authorised write, so it is left `UNPROVEN` rather than guessed. Per §14, a hypothesis
that evidence contradicts is recorded `REJECTED` with the contradicting observation, never quietly dropped.

| id | disposition | the evidence that decided it |
|---|---|---|
| **H1** *missing / stale invalidation* | **REJECTED as a mechanism** for the two Home tiles. **UNPROVEN for the instance.** | Both events that can move those tiles map to `inbox` (`:57`, `:58`), and the strip's fetch effect depends on `inboxVersion` (`:57`, `:104`) — so *if* a frame is emitted and the socket is open, the strip **does** re-read. "The publish bumped no channel the strip consumes" is false by construction. What remains for the observed instance is *no frame was emitted* (H2's audience gate) or *no socket was open*; both need a capture. |
| **H2** *publisher gap* | **REJECTED as "not emitted at all"** (`:201` exists, post-commit). **CONFIRMED as "only for some audience modes"**: `GROUPS` → `[]` (`:238`) and `tenantId === null` → `[]` (`:218`), both under the `length > 0` guard (`:200`). **Instance causation UNPROVEN.** | `announcement.service.ts:192-239` |
| **H3** *page-1 count semantics* | **CONFIRMED as a latent defect; REJECTED as the explanation of the observed transition.** | Latent defect: the tile counts a client-side filter over page 1 (`CoreHomeMetrics.tsx:91-93`, `:77`). Refutation: a manual refresh re-reads **the same page-1 query**, and the value *changed* (1 → 2). A window that truncates cannot be repaired by re-reading the same window — so what moved was staleness, not arithmetic. The latent risk survives (unread items exceeding one page) and needs the page size, which belongs to step 4 (§6). |
| **H4** *two sources diverging by design* | **REJECTED as the explanation of the observed transition; the semantic warning stands.** | Two different tables *can* legitimately produce `2` vs `1` — but they cannot explain a value that changed between two identical reads of the same tile. H4 remains the reason not to "align" the numbers by redefining them (§6 step 4, §15 non-goals). |
| **H5** *dedupe masking a transition* | **REJECTED for the two Home tiles; UNPROVEN in general.** | `replayKey` = `event + payload.id + kind/status` (`:100-108`). Both events carry a unique row id, and `DRAFT → PUBLISHED` is one-way (`announcement.service.ts:179`), so no legitimate second transition on one row exists to suppress. The general case — a publisher omitting **both** `kind` and `status` *and* changing one row twice inside 60 s — was not enumerated: only the call sites of `leave`/`mission` were read, not their payload shapes. |

**Where the source reading leaves the observed reproduction.** Of the five hypotheses, the surviving explanation for a
tile that changed only on refresh is a **frame that was never emitted or never delivered** — with the `GROUPS` audience
gate (F-3) as the only code path that silently excises an announcement's fan-out, and a closed/absent socket as the
other candidate. Distinguishing them requires the capture that A3 gates; it cannot be settled from reading.

---

## G. Unresolved — recorded as UNKNOWN, not inferred

1. The `audienceMode` of the announcement in the reproduction: data, not read (a read-only query was not authorised as data access).
2. The page size of `listAnnouncements(1, …)` and the server definitions of `getUnreadCount` / `fetchInboxUnreadCount` — step 4 (§6 semantics), deliberately out of scope here.
3. Whether the observer's socket was open at publish time.
4. Whether the correspondence-referral transaction can still roll back after `correspondence.service.ts:2225`.
5. Whether any `leave`/`mission` payload omits `kind`/`status` (H5's general case).
6. How the two Home tiles behaved at the moment of the screenshot: no frame was captured, so H1/H2/H5 remain formally open at the instance level.

---

## H. As found → as left

| | before this task | after this task |
|---|---|---|
| `apps/api/src/**` | untouched | untouched — no file created, edited, formatted or deleted |
| `apps/web/src/**` | untouched | untouched |
| tests / fixtures | untouched | untouched — no spec added, none run except the one read-only suite recorded below |
| database | untouched | untouched — no migration, seed, SQL or record written |
| runtime | `ariya-web`, `ariya-api`, `ariya-docker-watch` online | unchanged — no start, stop, reload or restart issued (`pm2` was only *listed*) |
| git | 1016 porcelain entries (the capture printed 1017 — corrected in §I) | 1016 pre-existing entries **plus** the three new untracked entries in §I = **1019**; nothing staged, committed, stashed or reset |
| artifacts | dir `docs/evidence/phase-7.21/` existed, empty | `inventory.json` written; report written; scratch `.tmp-721-consumers.txt` written |

The only suite executed in this step was the one the previous step had already run and whose result is unchanged:
`npx jest RealtimeProvider` → 1 suite, **15/15 passed**, exit 0 (log `.tmp-721-jest-web.log`). No other suite was run,
because the API e2e entries execute `db:migrate` + `db:seed` and therefore need A2.

Independently checked, not merely asserted: **no** file under `apps/api/src` or `apps/web/src` has a `LastWriteTime`
later than `19:10:30`, while this task's first artifact was written at `20:23`. The newest pre-existing writes in that
tree — `modules/hr/dto/leave-approval.dto.ts` and its spec at `19:00-19:07`, the generated `*-client` type files at
`19:10` — predate this session and belong to the pre-existing 263 modified entries; they are not products of this step.

---

## I. Git status — exact scope of the scan

Measured with `git status --porcelain | ForEach-Object { $_.Substring(0,2) } | Group-Object` (grouping by the two-char
status prefix avoids the `??` regex that failed under PowerShell 5.1 and produced the earlier, wrong untracked count).

| measurement | pre-task | post-task |
|---|---|---|
| total porcelain entries | **1016** (derived — see the note) | **1019** |
| tracked modified (` M`) | 263 | 263 |
| deleted (` D`) | 4 | 4 |
| untracked (`??`) | 749 (derived) | **752** |
| staged / index (`M`/`A`/`R` in column 1) | 0 | 0 |

The three entries this task added, verbatim from `git status --porcelain`:

```
?? docs/evidence/phase-7.21/
?? docs/reports/PHASE-7.21-READONLY-DISCOVERY-STEPS-1-3.md
?? .tmp-721-consumers.txt
```

Everything else — 263 modified, 4 deleted, 749 untracked — is **pre-existing work in progress that this task did not
touch**. The scan scope is therefore exactly: two documentation paths plus one scratch file, nothing under
`apps/api/src`, `apps/web/src`, `test/`, or any file whose status changed from one class to another.

**Baseline correction, recorded instead of reconciled silently.** The pre-task capture reported `1017` entries and `750`
untracked because its `??` filter used an operator PowerShell 5.1 does not support; only the total and the ` M`/` D`
counts were reliable. Today's count-classified measurement is internally consistent with exactly three new entries
(`750 − 1 = 749`; `749 + 3 = 752`; `749 + 263 + 4 = 1016`; `1016 + 3 = 1019`), so the earlier figure was one too high —
a defect of the capturing command, not a change in the repository. Both numbers are stated so a future reader can judge
the delta rather than trust it.

Ignore status, checked rather than assumed: `.tmp-721-jest-web.log` matches `.gitignore:37 *.log` and never enters
porcelain; `.tmp-721-consumers.txt` is **not** ignored (`.gitignore:73` holds `*.tmp`, not `.tmp-*`), so it is listed
explicitly above. It is scratch evidence for §C and can be deleted when the phase closes — it is not a source artifact.

---

## J. What this step does not establish, and the next gate

Not established (and not to be read into this report): that the reproduction is fixed by any single line above; that a
`GROUPS` announcement caused it; that the strip's page-1 derivation produced the value on screen; or that any consumer
behaves correctly at runtime — only that its effect is wired to a network re-read.

The evidence is now sufficient to raise the three authorisations the charter requires, with concrete lists. **They are
drafted, not exercised** — nothing below has been performed.

**A1 — a controlled window for source edits (candidate list, conditional on step 4):**

- `apps/web/src/components/core/CoreHomeMetrics.tsx` — the derivation of the announcements tile (`:91-93`) and its
  dependency set (`:57`, `:104`), if step 4 decides the tile must read an aggregate instead of page 1.
- `apps/web/src/components/core/__tests__/CoreHomeMetrics.realtime.spec.tsx` — **new**; F-10 shows this component has
  no realtime test while 11 of its 32 peers do.
- `apps/api/src/announcements/announcement.service.ts` — **only if** step 4 establishes that a `GROUPS` audience should
  receive a frame (F-3); the smallest change would be confined to `publishedAudienceUserIds` (`:217-239`) and its guard
  (`:200`). No other API file is implied by the evidence gathered here.

**A2 — which suites may run:**

- `npx jest src/components/core/__tests__/CoreHomeMetrics.realtime.spec.tsx` (the new spec) and the five existing
  realtime specs — no database, no writes;
- full web suite `npx jest` in `apps/web` (180 spec files);
- API **unit** `npm run test` in `apps/api` (`testRegex .*\.spec\.ts$`) — in-process only;
- API **e2e** (`test:e2e`, `test:e2e:ci`, `test:e2e:financial-check`, `:inventory`, `:procurement`,
  `:seed-conformance`) — these run `db:migrate` + `db:seed` from `apps/api/test/global-setup.ts`, so this is the item
  that actually needs A2: an explicit statement that the local database may be migrated and reseeded.

**A3 — the live acceptance writes:**

- one announcement published with `audienceMode = ALL` and one with `audienceMode = GROUPS`, from a session holding the
  announcement publish permission, with a listener page open in another tab;
- assertion set: was a frame received at all; did the `announcements`/`inbox` version advance; did the Home tile re-read
  and change; within what interval. This is the only way to close H1/H2/H5 at the instance level;
- it needs the owner's answer on **which identity** may perform the publish, and whether created announcement rows must
  be removed afterwards. No user, role or permission needs to be created for this.

Step 4 of §15 — settling §6 semantics for the four pairs, starting with the two Home tiles — is the correct next move and
needs no authorisation: it is reading only. It is what decides whether A1's third bullet exists at all.