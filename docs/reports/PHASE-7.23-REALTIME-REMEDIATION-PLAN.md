# PHASE 7.23 — REALTIME REMEDIATION PLAN AND OWNER DECISION REGISTER

**Status: PLANNING ONLY — no source, test, migration, seed or configuration file was changed; no database write, state-changing HTTP request, publish, seed, migration, record creation, identity/role/permission change, service or PM2 lifecycle action, and no Git mutation occurred. Nothing below is authorised.**

**Amendment 1 — `2026-10-28`: one owner decision has been recorded; nothing is authorised by it.** After this report was closed, the owner answered **D-722-5** in the affirmative — **`OWNER_DECIDED — OPTION A`** (§2.5, log in §2.17) — and the decision was entered into the register. Recording a decision changes **no** authorisation state: **`R-723-01` remains `PLANNED — NOT AUTHORIZED FOR IMPLEMENTATION`**, no step was started, and no code, test, schema, seed, database, service or Git state was touched (§10.7). The other **14** decisions remain `OPEN`.

Charter: the Phase 7.23 execution prompt (realtime remediation planning from the Phase 7.21/7.22 evidence).
Repository `E:\Ariya-Dev` · branch `ui-redesign` · HEAD `6ebdb4cab95fe757caa791705449156e3ca13481` · captured `2026-10-28T18:34:49Z` (`22:04:49+03:30`).

Inputs read for this plan (nothing was rewritten):

| input | size | how it is used |
|---|---|---|
| `docs/reports/PHASE-7.22-REALTIME-CARDS-AND-COUNTERS-AUDIT.md` | 90,469 B · 645 lines | source of the 69 rows, the 18 gaps, the 3 waves and the 15 decisions |
| `docs/evidence/phase-7.22/cards-counters-inventory.json` | 55,502 B · 161 lines | per-row category, module, gap text and owner; the counts in §5 are computed from it |
| `docs/reports/PHASE-7.21-STEP-5-A3-AUTHORIZATION-AND-OWNER-DECISIONS.md` | 38,586 B | the A3 gate that still blocks any announcements live run (4 rows, irreversible) |
| `docs/reports/PHASE-7.21-STEP-4-SEMANTICS-AND-GATES.md` | 42,186 B | counter semantics; the A1/A2/A3 approval package |
| `docs/reports/PHASE-7.21-READONLY-DISCOVERY-STEPS-1-3.md` | 28,701 B | event map, publishers, consumer census |
| `docs/evidence/phase-7.21/inventory.json` | 45,875 B | 10 mapped events, 32 consumers, 18 limitations |
| `docs/reports/PHASE-7.16-REALTIME-ACCEPTANCE-CLOSURE.md`, `PHASE-7.20B/C/D/F` | — | which lanes already have live artifacts, and which do not |

**Language.** This report is in English because every report in this estate is (7.21–7.22 included) and because the code identifiers it cites are English. The mandated Persian summary is delivered in the session response, not duplicated here.

**No new JSON artifact is created in this phase.** The prompt allows one only if the plan cannot otherwise be expressed honestly. It can: the per-row data already lives in the validated 7.22 JSON, and duplicating it would create a second copy of the same facts that could drift. Where this report needs a *new* mapping (card → gap → step) the mapping is stated inline in §5, so it stays reviewable in one place.

---

## 1. Executive summary

The Phase 7.22 audit is finished and does not need repeating. It found **69 displayed aggregates**, classified them (**R1 3 / R2 21 / P1 0 / C1 9 / S1 36 / U1 0**), and reduced everything it found to **18 gaps** and **15 owner decisions**. This phase turns that audit into something the owner can *authorise in slices*: a decision register (§2), a dependency map (§3), a step-by-step program (§4), a card-by-card mapping (§5), a test/acceptance plan (§6), and an explicit statement of what each step costs in risk (§7).

**The shape of the program: 18 gaps → 19 steps → 5 bundles → 15 decisions.** Each of the 69 rows has exactly one primary bundle here; the 14 rows that need no change are counted separately, and the three totals below therefore add to 69 exactly. One of the 15 decisions has since been answered — **D-722-5, recorded `2026-10-28`** (§2.5, log in §2.17) — which changes a status and an authorisation state, and **not** the shape, the ordering or any count.

| bundle | theme (the owner's proposed order) | steps | gaps | rows |
|---|---|---|---|---|
| **B1** | unify the meaning of the notification / unread counters | 2 | G-722-002, G-722-003 | 3 |
| **B2** | read-state visibility and unread refresh | 4 | G-722-005, G-722-011, G-722-013 | 6 |
| **B3** | commerce producers and the mixed «نیازمند اقدام» tile | 2 | G-722-001, G-722-015 | 11 |
| **B4** | dashboard action centre, focus resync, fan-out observability | 4 | G-722-004, G-722-010, G-722-016, G-722-017 | 3 |
| **B5** | remaining KPI / counter gaps | 7 | G-722-006, 007, 008, 009, 012, 014, 018 | 32 |
| — | accepted as-is (no code change; documented, not fixed) | 0 | none | 14 |
| | **total** | **19** | **18** | **69** |

**Where the code burden actually is.** Splitting the 19 steps by the tree they touch:

| step type | count | API reload possible | durable data | owner gate |
|---|---|---|---|---|
| `apps/web/src` only | **11** | no | none | 8 of the 11 are already named by a decision |
| `apps/api/src` (publisher, contract or new field) | **5** | yes (`nest --watch` reloads on save) | none — the writes already happen; only the fan-out is new | all 5 |
| mixed (client + contract half) | **2** | yes, on the contract half | none | 2 |
| evidence only (live acceptance runs) | **1** | no | **yes — demo rows; §7.3 shows they are not all deletable** | yes, separately |

**32 of the 69 rows can leave `S1`/`C1` with no new event, no new endpoint and no new publisher**: the frames they need are already delivered today and only the dependency array is missing. That is the most useful number in this plan — the estate's largest defect class is a *wiring omission*, not a missing capability. The ceiling matters too: wiring alone takes those rows to **R2, never to R1**; only new evidence (`R-723-19`) can move a row to R1.

**The decisive constraint is not technical, but neither is it uniform.** Ranking by the Phase 7.22 criteria (risk of a *misleading* number → operational importance → probability of unbounded staleness → divergence of meaning → missing producer/consumer → polling dependence → cost and risk of the fix → owner decision required):

- **B1 first** — the only defect in the audit whose damage does not depend on how long a user looks: two chips labelled "unread" on one screen showing different numbers (C-722-009 ≤ 5 vs C-722-006 the true count). It is also the cheapest: one client-side read of an endpoint that is already authorised.
- **B2 second** — without a read-state hint, every unread counter is stale for a read performed elsewhere, and the single surface that self-heals does so by accident (a 60 s timer).
- **B3 third** — commerce is a module with **zero** producers; nothing a user does in commerce can move a commerce counter. Eleven rows sit on that one absence.
- **B4 fourth** — the dashboard's own "what needs me" surface is the least live part of the dashboard, and the two structural questions (`message.created` inflating 19 registers; no resync on tab focus) change the same request-volume budget, so they must be decided together.
- **B5 last** — not unimportant (32 rows, plus the evidence debt behind 21 `R2` rows) but *bounded*: most of it is one-line wiring whose value is capped by the same missing decisions, and no code at all can lift the 21 `R2` rows to `R1`.

**What is not in this plan:** no field renamed, no endpoint removed, no event deleted, no UI redesigned, no button moved, no Wave started. Every code step is revertible by reverting its own commit. Exactly one class of work — the live evidence runs — writes rows that the API cannot delete again (§7.3).

**What the owner must decide before any code moves:** the 15 decisions in §2 — of which **one, D-722-5, has since been recorded** (`2026-10-28`, §2.17), leaving **14 open**. They are not equally urgent — **5** of them guard the bundles (D-722-1, 2, 4, 6, 12); the rest can wait for their own bundle. D-722-15 is the exception: it is the only decision that authorises durable demo rows, and its announcements lane is **still blocked by the Phase 7.21 A3 gate**, which was never closed.

---

## 2. Owner decision register (D-722-1 … D-722-15)

Every decision below is quoted **verbatim** from `PHASE-7.22-REALTIME-CARDS-AND-COUNTERS-AUDIT.md` §12; the question text is not reconstructed from a summary, and no decision is dropped, merged or renamed. Each entry then records, in the same order every time:

`options` (only those that really exist in this codebase) → `technical recommendation + reason` → `consequence` (yes / no) → `risk and reversibility` → `depends on` → `live run or write needed` → `exact owner approval required` → `class`, where **PRODUCT** = changes what a number *means* to a user or what the business chooses to show, **TECHNICAL** = a choice among equivalent mechanisms with no user-visible meaning change, **AUTHORIZATION** = permission to run something that writes.

The class matters: a PRODUCT decision cannot be delegated to the implementer, and an AUTHORIZATION decision cannot be inferred from a PRODUCT one. One further bullet was added on **`2026-10-28`**, when the owner began answering: **`Decision (recorded <date>)`** — the status (`OWNER_DECIDED — OPTION A` and the like), the owner's own words, and the list of things the answer does *not* authorise. A decision without that bullet is `OPEN`; a decision with it is **decided, but not thereby authorised for implementation**. The running log of recorded decisions is §2.17.

### D-722-1 · Commerce realtime emission, and its audience

- **Verbatim:** "Should commerce emit realtime events at all — and to whom (`inbox` or a new `commerce` channel)?"
- **Options that exist:** **(a)** add a `publishToUsers` fan-out to `inbox` on commerce transitions, mirroring `check-request.service.ts:329` (actor excluded); **(b)** the same publisher but on a **new** `commerce` channel registered in `RealtimeProvider.tsx:56-67`, which additionally requires adding `useRealtimeVersion('commerce')` to 11 consumer rows; **(c)** emit nothing and accept manual refresh; **(d)** emit **and** stop counting commerce inside the mixed home tile (the second half of D-722-1's consequence, shared with G-722-015).
- **Recommendation:** **(a)**, because all affected consumers already subscribe to `inbox` (`CommerceTasksView.tsx:143`, `CommercePurchaseDetailView.tsx:257`), so a dedicated channel buys nothing today and costs extra edits. **But** there is one reason to prefer **(b)** now: `inbox` is the channel `message.created` already over-fans (G-722-010), so if the owner intends to shrink `inbox` (D-722-7), commerce is the last module that should be added to it. Choosing a dedicated channel is a *rename-free* way to keep that later split possible. This coupling is recorded, not hidden.
- **Consequence:** **yes** → 11 rows (`C-722-002, 011, 012, 030…035, 065, 068`) become refreshable on their own transitions; one new publisher. **no** → commerce stays a manually-refreshed module and the home tile keeps mixing it into «نیازمند اقدام», which the audit records as actively misleading (C-722-002, C-722-011).
- **Risk / reversibility:** medium — a publisher added to existing write paths; `nest --watch` reloads the API on save (an unplanned restart window for whoever is using it). Reversible by reverting the commit; the frames simply stop. No durable data.
- **Depends on:** D-722-7 (channel/volume policy), D-722-15 (two management tiles, C-722-065/068, cannot move before this).
- **Live run or write?** Live: **yes** — one two-tab run is needed to prove the fan-out, and it **writes a commerce document** in order to have something to change. That write is durable, so it needs its own authorisation (§6.4, §7.3).
- **Exact owner approval required:** "Authorise a commerce fan-out to **`inbox`** / **a new `commerce` channel** (choose one), with actor exclusion, for document-status and pending-decision transitions — and accept that the proving run creates a real commerce document."
- **Class:** **PRODUCT** (emit at all, and whether commerce keeps counting inside «نیازمند اقدام») **+ TECHNICAL** (channel and audience mechanics).

### D-722-2 · What «اطلاعیه‌های خوانده‌نشده» means

- **Verbatim:** "What is «اطلاعیه‌های خوانده‌نشده»: a true unread count (new endpoint) or 'unread among the newest 10' (declared in the UI)?"
- **Options that exist:** **(a)** a bounded unread aggregate on the announcements service (a new `GET /announcements/unread-count`, or an added field on the existing list response) with both surfaces (**C-722-004** hero tile, **C-722-008** communications chip) reading it; **(b)** keep the page-local arithmetic and change the wording so the ceiling is declared on both surfaces — the honest-label pattern **C-722-019** already demonstrates; **(c)** remove the counter from the hero tile. Independently of (a)/(b), the **`GROUPS` blind spot** needs its own answer: `announcement.service.ts:200-201` guards the fan-out with `recipients.length > 0`, and a `GROUPS` publication resolves to an empty per-user set, so **no frame is emitted at all** — no computation change can repair that.
- **Recommendation:** **(a)** for the number, because it sits beside the notification count on the hero strip and is therefore read as an aggregate; **(b)** is legitimate *only if* paired with **(a2)** for `GROUPS` — publishing on an audience predicate (the `inventory.changed` / `cms.changed` pattern at `inventory-realtime.ts:41` and `cms-realtime.ts:45`) rather than a per-user recipient list, so a `GROUPS` publication reaches every `announcements.read` holder.
- **Consequence:** **yes** → a bounded aggregate plus two surfaces reading it, and with (a2) `GROUPS` publications refresh at all. **no** → the counter keeps a 10-row ceiling and **must say so in the UI**, while the `GROUPS` hole stays open silently.
- **Risk / reversibility:** contract change (new route or new response field) → API reload on save; **no durable data**; reversible, but a *published field* is harder to withdraw than to add — an argument for a separate field rather than redefining `total`.
- **Depends on:** nothing. Together with D-722-5 it is the most independent pair in the set.
- **Live run or write?** The `GROUPS` half can only be proven by a real publication, i.e. the announcements lane of the live run — **blocked by the Phase 7.21 A3 gate** (§3.3).
- **Exact owner approval required:** "Choose **bounded aggregate** or **declared 10-row window**; and state separately whether a `GROUPS` publication must refresh these surfaces (which requires an audience-based publish)."
- **Class:** **PRODUCT** (the meaning of "unread") **+ TECHNICAL** (endpoint vs field; audience-based publish).

### D-722-3 · Reminders beyond 5, and the two dead map entries

- **Verbatim:** "Should reminders count beyond 5, and should the widget subscribe?"
- **Options that exist:** **(a)** expose a server total for upcoming reminders (one field on the calendar list response) **and** subscribe the widget (`CoreDashboardWidgets.tsx:248-274`) to `inbox`; **(b)** keep the 5-row preview, relabel it as a preview, subscribe nothing; **(c)** leave it exactly as it is; **(d)** delete the two dead map entries `approval.pending` and `reminder.created` from `RealtimeProvider.tsx:63-64`; **(e)** keep them and emit them deliberately.
- **Recommendation:** **(a)** for the counter, and **(d)** rather than (e) for the map. `reminder.created` has **zero producers** anywhere under `apps/api/src` (reminders arrive as `notification.created`) and `approval.pending` likewise, so the entries are a false specification; (e) would mean inventing a producer for work `notification.created` already does.
- **Consequence:** **yes** → `C-722-005` and `C-722-010` (2 rows) leave `C1`, and the map stops promising events that cannot fire. **no** → the reminders card stays a 5-cap snapshot and the map keeps misdescribing the platform to every future reader.
- **Risk / reversibility:** low. (d) is client-only and trivially revertible. (a) adds one field (contract change) → API reload; no durable data.
- **Depends on:** nothing. It shares only a file with D-722-4/D-722-6 (`CoreDashboardWidgets.tsx`), so the three can be sequenced freely but should land as separate commits.
- **Live run or write?** Not required — the notifications lane already holds a 7.20D artifact; the total is unit-testable.
- **Exact owner approval required:** "Approve exposing a reminders **total** (contract change) and subscribing the widget; confirm the two dead map entries are **deleted**, not implemented."
- **Class:** **PRODUCT** (does a preview become a count?) **+ TECHNICAL** (the deletion).

### D-722-4 · Read-state as a published event

- **Verbatim:** "Is a read-state event acceptable (a new published contract)?"
- **Options that exist:** **(a)** publish a `notification.read` / `announcement.read` hint with an **actor-only** audience (`publishToUsers([actorId], …)`) on the existing `notifications` / `announcements` channels, plus two map entries; **(b)** publish nothing and accept ≤60 s staleness on the bell (its timer) and **unbounded** staleness everywhere else; **(c)** a client-only partial answer — resync on tab focus (D-722-6 / G-722-016), which repairs "I came back to the tab" but not "another visible tab is open right now".
- **Recommendation:** **(a)**, staged behind (c) if the owner wants a cheaper first step. The audience must be the actor alone: marking something read is a private act, and a broader audience would leak *who read what* to colleagues — a disclosure with no product justification. Note that the write already happens (`notification.service.ts:179-215`, `announcement.service.ts:242-266`), so the hint adds **no new durable data**.
- **Consequence:** **yes** → `C-722-001, 006, 007, 018` converge across tabs instantly. **no** → the bell stays ≤60 s stale and every other unread counter on the platform stays stale indefinitely for a read performed elsewhere; this is the single most repeated failure in the audit.
- **Risk / reversibility:** medium — it publishes a new event name. Any future consumer can subscribe to it, so its *semantics* (hint, not authoritative state) must be written down next to the map. API reload on save; no durable data; reversible.
- **Depends on:** D-722-8 (for `C-722-018`, whose total also needs an *archive* frame), D-722-6 (the focus path covers part of the same symptom).
- **Live run or write?** Live: yes, one two-tab run. It writes **nothing new on the reader's side for notifications** (a `readAt` update, which the read already performs), but the announcements half inserts `AnnouncementReadState` rows that remain (§7.3).
- **Exact owner approval required:** "Authorise a read-state hint event with an **actor-only** audience on `notifications` and `announcements` (state whether `inbox` is included so the home hero tile, C-722-003, reacts) — and confirm a hint-only contract is acceptable."
- **Class:** **PRODUCT** (is a read event part of the platform's contract?) **+ TECHNICAL** (audience).

### D-722-5 · One fact, one number on the communications centre

- **Verbatim:** "Must the communications-centre notifications chip agree with the bell?"
- **Options that exist:** **(a)** the chip (`CoreDashboardWidgets.tsx:72,170,194-196,202`) reads `GET /notifications/unread-count` — an already-authorised route the same page already calls for the hero tile; **(b)** keep the chip as a page-local preview (unread among 5 loaded rows) **and** label it as such; **(c)** hide the chip.
- **Recommendation:** **(a)** — the cheapest step in the entire plan: client-only, no new endpoint, no contract change, and it removes the only *visible self-contradiction* the audit found.
- **Consequence:** **yes** → one number for one fact; the chip can no longer disagree with the bell. **no** → two numbers stay on one screen, both labelled "unread", and the user has no way to tell which is true.
- **Risk / reversibility:** minimal — one extra request per load; no durable data; client-only; trivially revertible.
- **Depends on:** nothing technically, **but it should be taken with D-722-4**: agreeing the *value* without the read-state event makes the chip correct at load and stale from the next read onwards. D-722-5 alone is still strictly better than today.
- **Live run or write?** Not required. A unit spec asserting the chip equals the endpoint value is the acceptance evidence.
- **Exact owner approval required:** "Confirm the communications-centre chip shows the **true unread aggregate** (not a page-local preview)."
- **Class:** **PRODUCT** (which number is the product's number), with a zero-risk technical implementation.

- **Decision (recorded `2026-10-28`) — `OWNER_DECIDED — OPTION A`.** The owner's words: *«چیپ مرکز ارتباطات باید از همان aggregate واقعی تعداد کل اعلان‌های خوانده‌نشده استفاده کند که زنگوله استفاده می‌کند»* — "…not the unread count that merely exists inside the client's limited window." Read against the options above: **(a) is chosen**, **(b) and (c) are rejected**. The chip must show the **true total unread aggregate — the same one the bell already uses**. **Reason recorded:** semantic agreement between two counters that carry the same word ("unread") on one screen; one fact must have one number, and the user must have no way to tell which of the two is true.
- **Step status:** `R-723-01` = **`PLANNED — NOT AUTHORIZED FOR IMPLEMENTATION`** (§4.2). This entry records *what* was decided; it does not authorise the work.
- **What this decision does *not* authorise:** implementation of `R-723-01`; any new endpoint, API change or contract change; any event, schema change, publish, durable row or demo record; any live-E2E run; and any other `D-722-*` decision — **14 remain `OPEN`** (§8).
- **Code verification performed while recording this (read-only inspection; no file changed, no spec run):** the target aggregate already exists and is caller-scoped — `GET /notifications/unread-count` (`notification.controller.ts:24-41`, behind `JwtAuthGuard`) → `notificationService.getUnreadCount` → `prisma.notification.count({ where: { ...ownership(userId), readAt: null } })` (`notification.service.ts:162-172`). The bell already consumes exactly that (`CoreNotificationBell.tsx:13,78-98,189`), as do `CoreHomeMetrics.tsx:76` and `CoreNotificationsView.tsx:91`, through the existing web helper `getUnreadCount()` (`notifications-api.ts:83-84`). The chip's number is today a page-local derivation inside `CoreDashboardWidgets.tsx` — `:72` (`WIDGET_LIST_SIZE = 5`), `:170` (the limited fetch), `:195` (the value reported upward), `:202` (the widget's own badge) — consumed as the tab badge in `CoreCommunicationsCenter.tsx:71,88-94,105`. **Consequence: the owner's chosen option is a client-only change** — no new endpoint, no contract change, no API reload — subject to the open sub-question below.
- **Open sub-question this record raises (not decided, and not mine to decide):** the *value* becomes one; the *rendering* does not. The bell renders through `formatUnreadBadge`, which caps the display at `UNREAD_BADGE_CAP = 99` (`۹۹+` above it), while the chip renders the exact figure with `toPersianDigits`. Above 99 unread the two surfaces would therefore still show different strings **while agreeing on the fact**. Either cap the chip identically or accept the difference in writing — a wording choice for the owner. It does **not** affect the client-only determination.
- **Acceptance criteria, in the owner's proposed shape (§6.2, tier **U** — no live run):** both surfaces must read **one definition and one source** for the unread count, and their behaviour must be defined and asserted in three situations: **(i) page load** — the chip equals the endpoint value even when the loaded page is shorter (7 unread with 5 loaded → the chip renders `۷`, and the spec **fails on today's implementation**); **(ii) read-state change** — after a notification is marked read (from the bell or the notifications page), both surfaces agree on the same new value and the chip stops reporting its own arithmetic; **(iii) independent refetch** — a separate reload of the widget re-reads the aggregate instead of recomputing from what happens to be loaded.
- **Recorded as hypotheses, not facts (to be proven when the step is executed, if it is authorised):** that the two derivations in `CoreDashboardWidgets.tsx` (`:195`, `:202`) can be replaced by one fetched value without changing the widget's loading / empty / error contract; that a single extra `unread-count` call per widget load is acceptable against the request budget that D-722-6 governs; and that no other consumer of `NotificationsBody` depends on the page-local figure. This amendment did **not** run any test, so none of the three is asserted here as established.

### D-722-6 · The dashboard action centre, focus resync, and observable delivery

- **Verbatim:** "Should the action centre subscribe, and should the platform resync on tab focus?"
- **Options that exist:** **(a)** add `useRealtimeVersion('inbox')` to the three action-centre bodies' load callbacks (`CoreDashboardActionWidgets.tsx:344-375, 463-471, 636-651`) — client-only, 2 rows and 3 tabs; **(b)** additionally add **one** `visibilitychange → visible` listener in `RealtimeProvider` that bumps all five channels (today `onopen` already does exactly this, `:209-215`, so the mechanism is proven and reusable); **(b1)** as (b) but *guarded* — bump only when the tab was hidden for longer than a threshold (e.g. 60 s), so rapid tab switching cannot produce a refetch storm; **(c)** additionally make fan-out non-delivery observable — `connection-registry.ts:130` already **returns** a delivered count that every call site discards, so surfacing it is a small, local change; **(d)** do nothing.
- **Recommendation:** **(a) and (c) now**, **(b1) after the wiring wave**. (a) is client-only and ends the dashboard's status as the least live surface in the app. (c) is the cheapest observability win in the plan: it is what turns "nobody was connected" from indistinguishable-from-success into a log line. (b1) is the right long-term answer, but its cost scales with the subscriber count — 32 today, roughly twice that after the wiring wave — so a threshold guard must ship with it; and it should be decided together with D-722-7 because both spend the same request-volume budget.
- **Consequence:** **yes** → the action centre becomes live; a backgrounded tab self-heals on return; silent non-delivery becomes visible. **no** → the dashboard stays a mount-time snapshot, a tab that sat in the background all night still shows last night's numbers, and a fan-out that reached nobody still looks successful.
- **Risk / reversibility:** (a) client-only, trivially revertible, one extra request per `inbox` frame per body. (b) can amplify requests on every focus event — hence (b1). (c) adds log volume. None of the three reloads the API by itself; **no durable data** in any of them.
- **Depends on:** D-722-4 (focus resync covers only part of the read-state staleness), D-722-7 (shared budget), and it is the natural companion of every wiring step in §4.
- **Live run or write?** Focus resync can be accepted with a unit spec plus a manual browser check; a scripted live capture is optional and writes nothing.
- **Exact owner approval required:** "Authorise the three action-centre subscriptions (client-only). Decide separately: does the platform resync on tab focus — and if so, with what guard threshold? And should fan-out delivery become observable?"
- **Class:** **PRODUCT** (should the dashboard be live at all) **+ TECHNICAL** (threshold, observability).

### D-722-7 · The cost of `message.created` on `inbox`

- **Verbatim:** "Should `message.created` keep bumping `inbox` (19 refetches per chat message)?"
- **Options that exist:** **(a)** stop bumping `inbox` for `message.created` and instead subscribe the surfaces that genuinely need chat updates to the **`messaging`** channel — which today has **0** consumers, so the channel is free and the change is a *move*, not a deletion; **(b)** keep the amplification and document it; **(c)** keep it until the wiring wave is measured, then decide.
- **Recommendation:** **(a)**, shipped as **one commit** that removes the `inbox` entry *and* adds the narrow consumer(s) in the same change. The home view's messaging contribution is served by `core-inbox.sources.ts:20` via `/home/inbox`, so that tile must be subscribed to `messaging` at the same time; otherwise the change trades over-refresh for under-refresh. Quantified: a chat message currently costs 19 refetches; after the §4 wiring wave it would cost roughly 40; option (a) brings it to 2 (the messaging page's own socket already drives the rail, C-722-016).
- **Consequence:** **yes** → chat stops invalidating 19 unrelated registers and the `messaging` channel acquires its first consumer. **no** → the cost is accepted, written down, and grows with every subscriber this plan adds.
- **Risk / reversibility:** medium only because of the pairing requirement — a partial application is a regression, not a no-op. One commit, with specs asserting that a `message.created` frame no longer bumps `inbox` **and** that the messaging tile still re-reads. Client-only: no API reload. No durable data.
- **Depends on:** D-722-1 (if a `commerce` channel is created, the same "narrow channel over broad bus" principle should govern it), D-722-6 (shared volume budget).
- **Live run or write?** A two-tab messaging run is optional — the lane was already proven live in 7.20B/7.20C. A mapping spec is sufficient.
- **Exact owner approval required:** "Choose: **move** the chat invalidation to a dedicated `messaging` consumer (stop bumping `inbox`), or **accept and document** the amplification."
- **Class:** **PRODUCT** (home-tile reactivity vs request cost) **+ TECHNICAL** (the mapping edit).

### D-722-8 · Does archiving an announcement emit a frame?

- **Verbatim:** "Should archiving an announcement emit a frame?"
- **Options that exist:** **(a)** emit on archive — today the fan-out is guarded by `dto.status === 'PUBLISHED'` (`announcement.service.ts:198`), so archiving is silent; the event can reuse the `announcements` channel, which the noticeboard already subscribes to (`CoreAnnouncements.tsx:184-190,210`), so only the producer plus a one-line map entry change; **(b)** emit nothing and let the page total survive an archive until the next unrelated publication.
- **Recommendation:** **(a)**. It is a genuine product question only in the narrow sense that the owner is choosing whether "N اطلاعیه فعال" is allowed to lag reality; technically it is the smallest producer-side change in the plan.
- **Consequence:** **yes** → `C-722-018` follows an archive. **no** → the noticeboard's own count of what exists is wrong after every archive until something else publishes.
- **Risk / reversibility:** low — one guard, one mapping line; API reload on save; no durable data (the archive write already happens).
- **Depends on:** D-722-4 (the same surface is also stale after a read performed elsewhere).
- **Live run or write?** A live proof requires publishing and archiving an announcement — **the announcements lane, blocked by the Phase 7.21 A3 gate** (§3.3). This is the second reason that gate matters.
- **Exact owner approval required:** "Authorise a frame on **archive** — and state whether the same applies to create and draft edits, which are silent today as well."
- **Class:** **PRODUCT** (may a count of what exists lag?) **+ TECHNICAL** (the guard).

### D-722-9 · Should the HR landing page and the three HR registers be live?

- **Verbatim:** "Should the HR landing page and the three HR registers be live?"
- **Options that exist:** **(a)** subscribe the four effects (`HrDashboardView`, `HrEmployeesView`, `HrPositionsView`, `HrOrganizationView`) to `inbox` — client-only, one line each, 9 rows; **(b)** as (a) **plus** a producer for HR organisation changes (employee/position/organisation create/update currently emit nothing at all), either on `inbox` or on a new `hr` channel; **(c)** a page-local poll instead; **(d)** leave them static.
- **Recommendation:** **(a)** — but the owner must know its honest limit, because this is the one place where the "cheap" fix does not deliver the whole promise. `inbox` frames come from HR *leave / mission / attendance*, financial check-request and BOM-approval transitions; **no HR organisation change emits anything**. So after (a), `C-722-020…023` refresh whenever *anything else* on the platform changes, and still do not refresh when an employee is created. Only **(b)** closes that. Separately, `C-722-024` (attendance %) is arithmetic over a page-capped array and `C-722-025` sums two different count semantics — meaning questions (compute server-side, or label the window) that (a)/(b) do not touch.
- **Consequence:** **yes to (a)** → 9 rows leave `S1`, at the cost of 4 extra requests per `inbox` frame. **yes to (b) as well** → the four master-data KPIs also follow employee/position/organisation writes. **no** → HR remains a manually-refreshed module.
- **Risk / reversibility:** (a) client-only, trivially revertible, no API reload, no durable data. (b) is an API change on HR write paths (reload on save; audience rule to state; no durable data).
- **Depends on:** nothing — it is independent of every other bundle.
- **Live run or write?** (a) needs no live run: `hr-realtime.spec.tsx` already carries 18 cases across 9 groups to extend. A live proof of (b) would create an HR employee/position record → durable, so it needs its own authorisation.
- **Exact owner approval required:** "Authorise client-side subscriptions for the HR landing page and the three HR registers. State separately whether an **HR organisation-data producer** (employee/position/organisation changes) is in scope — without it those four KPIs refresh only on unrelated platform events."
- **Class:** **PRODUCT** (how live must HR be) **+ TECHNICAL** (subscription vs producer) **+ AUTHORIZATION** (only if a live proof writes HR data).

### D-722-10 · BOM create/edit emission

- **Verbatim:** "Should BOM create/edit emit, not just approvals?"
- **Options that exist:** **(a)** emit on BOM create/update, mirroring the existing change-path publisher (`bom-change.service.ts:841`) — today `bom.service.ts:676` publishes only `request.status_changed`, so the strip follows approvals and nothing else; **(b)** accept the approval-only invalidation and document it; **(c)** poll the strip.
- **Recommendation:** **(a)**, because the pattern already exists in the sibling service and the audience rule can be copied from the same module. Note the shared consequence: the management cockpit's BOM status distribution (`C-722-069`) rides the same producer, so one change serves two bundles.
- **Consequence:** **yes** → `C-722-043/044` and `C-722-069` follow every BOM write. **no** → a BOM created or edited today stays invisible to the register's own strip until some unrelated approval happens.
- **Risk / reversibility:** medium — a publisher added to a write path; API reload on save; no durable data; reversible. The audience needs a stated rule (per-user recipients vs a permission-based audience such as `inventory.changed`).
- **Depends on:** D-722-15 (shares `C-722-069`), D-722-1 (channel convention, if one is adopted).
- **Live run or write?** A live proof requires creating or editing a BOM — a durable master-data write. A cheaper path exists: 7.16 §2.4 already records a **surface-level** live acceptance for BOM *change*, and the module has `bom-change-fanout.spec.ts`, so a fan-out spec may be judged sufficient.
- **Exact owner approval required:** "Authorise emission on BOM create/edit with a stated audience; or accept and document approval-only invalidation. State whether a live proof may create a BOM."
- **Class:** **PRODUCT** (should the strip follow all writes) **+ TECHNICAL** **+ AUTHORIZATION** (only for the live proof).

### D-722-11 · Live acceptance for the financial register

- **Verbatim:** "Is a live acceptance run for the financial register authorised (it was `NOT PROVEN` in 7.16)?"
- **Options that exist:** **(a)** authorise a two-identity live run — it writes a **check-request document** (and, to observe a status transition, a decision on it) so the register can be seen moving without a reload; **(b)** rely on the existing specs (`check-request-fanout`, `CheckRequestListView.tsx:74`) and leave `C-722-046` at R2 permanently; **(c)** authorise only the client-only detail-page subscription (`C-722-047`, `G-722-012`) and defer the live run.
- **Recommendation:** **(c) now, (b) as the default stance, (a) only in an owner-approved window.** The code path is traceable end to end (`check-request.service.ts:329`, actor excluded), so the risk sits in the proving write, not in the wiring: a check request is a financial document, and the audit could not establish that such documents are deletable through the API.
- **Consequence:** **yes** → the register can move from R2 toward R1 and `C-722-046` stops being an unverified claim. **no** → one register stays permanently "wired but unproven", which is a legitimate choice as long as it is written down.
- **Risk / reversibility:** (a) writes durable financial data with no proven cleanup path and cannot be undone by code. (c) has no side effect at all.
- **Depends on:** nothing — the cleanest single-purpose authorisation in the set.
- **Live run or write?** Yes under (a); this decision defines whether it may happen.
- **Exact owner approval required:** "Authorise — or decline — a live acceptance run that **creates a check-request document**; and separately authorise the client-only detail-page subscription."
- **Class:** **AUTHORIZATION** (the run) **+ TECHNICAL** (the subscription).

### D-722-12 · Wave 1.1 — the four correspondence subscriptions

- **Verbatim:** "Is Wave 1.1 authorised (four one-line subscriptions)?"
- **Options that exist:** **(a)** add `useRealtimeVersion('inbox')` to the summary effect of `CorrInboxView`, `CorrSentView`, `CorrDraftsView`, `CorrArchiveView` — client-only, four lines, 4 rows; **(b)** decline and leave correspondence static; **(c)** authorise (a) **and** state a rule for the added cost (4 extra requests per `inbox` frame for a correspondence user).
- **Recommendation:** **(a)**. It is the cheapest fix in the audit and the frame it needs **already arrives**: a letter reaching the caller produces `notification.created` → `inbox` today. This is also the best candidate for a first *proof of process*: it is small enough that a mistake cannot hide, and it demonstrates the full cycle (decision → plan item → commit → spec → acceptance) before any bundle with a publisher in it is attempted.
- **Honest limit (so the owner does not over-credit it):** the strips will follow *new letters*; they will not follow the user's own read/archive actions, because those transitions publish nothing (`C-722-001`) — that half is D-722-4.
- **Consequence:** **yes** → 4 rows leave `S1` and the sample "a letter arrived but the cartable total did not move" becomes impossible. **no** → the cheapest available improvement in the estate is declined, and correspondence stays a manual-refresh area despite the event already flowing.
- **Risk / reversibility:** minimal — client-only, one dependency per view, no API reload, no durable data, trivially revertible. The only new cost is request volume on `inbox` frames.
- **Depends on:** nothing. It is the most independent step in the plan.
- **Live run or write?** Not required: the notification lane already has a 7.20D artifact (bell badge `1 → 2`, list row, frame, no reload). A spec per view is the acceptance evidence.
- **Exact owner approval required:** "Authorise the four correspondence subscriptions (`CorrInboxView`, `CorrSentView`, `CorrDraftsView`, `CorrArchiveView`) and accept +4 requests per `inbox` frame for correspondence users."
- **Class:** **TECHNICAL** (one-line wiring), with a PRODUCT-adjacent note that it makes the cartable counts follow the platform bus.

### D-722-13 · Should a report refresh while it is being read?

- **Verbatim:** "Should a **report** refresh while it is being read?"
- **Options that exist:** **(a)** uniform rule "all nine subscribe" (`HrPersonnelTrafficReportView.tsx:158` is today the only one); **(b)** uniform rule "none subscribe" — remove that one subscription; **(c)** a type-based rule (transactional registers follow, period/statistical reports do not); **(d)** neither — keep the snapshots but give every report an explicit **refresh control and an "as of" timestamp**, so freshness is user-controlled and the document cannot change under a reader mid-comparison.
- **Recommendation:** **(d)** if the owner wants freshness at all; otherwise **(b)**. The audit's finding is *inconsistency*, not staleness — one screen subscribes and eight do not, with no stated rule. A report is a document: rows that renumber themselves while someone is reading them is a worse failure mode than a document that is visibly five minutes old. (d) delivers both properties (the reader can refresh; the numbers do not move unasked) at the cost of a small, non-redesign UI addition. (a) is the wrong default for period reports, and (c) is the same answer as (d) with a more complex rule.
- **Consequence:** **yes to (d)** → one stated rule, nine consistent screens, a visible "as of" time. **no** → the accidental inconsistency persists and eight of nine report screens remain mount-time snapshots (9 rows stay `S1`).
- **Risk / reversibility:** low. (b) deletes one subscription (trivially revertible); (d) adds a control and a timestamp — a UI change that must not grow into a redesign, and should be specified before it is written.
- **Depends on:** D-722-14 — **the same freshness rule must govern both decisions**; taking them apart would recreate exactly the inconsistency this decision exists to remove.
- **Live run or write?** Not required: specs per view (if a rule is adopted) plus one live screenshot-free check of the timestamp behaviour.
- **Exact owner approval required:** "State the rule: **all reports live** / **no report live** / **live only for open periods** / **manual refresh + 'as of' timestamp**."
- **Class:** **PRODUCT** (what a report *is* in this product) **+ TECHNICAL** (how the rule is implemented).

### D-722-14 · May the current month's KPI change under the reader?

- **Verbatim:** "Is the **current month's** KPI allowed to change under the reader?"
- **Options that exist:** **(a)** KPIs are live: subscribe the KPI views and let the open period move; **(b)** KPIs are frozen documents with an "as of" timestamp; **(c)** the natural hybrid — an **open** period is live, a **closed** period is a historical fact and must never change; **(d)** manual refresh only.
- **Recommendation:** **(c)**, implemented as one rule stated once (the client already knows the current Jalali period, and the KPI payload carries the period). It is also the rule that makes D-722-13 coherent: a report of a closed period is a document; an operational/summary surface over an open period is a live metric.
- **Honest limit:** a purely client-side "is this period open?" test is a date comparison on data the server already sent; a server-side flag would be more robust but is a contract change and should not be smuggled in as part of a wiring step.
- **Consequence:** **yes** → the KPI screens get a stated freshness rule and `C-722-062/063` stop being "live data that never refreshes while you read it". **no** → the KPI screens stay documents, and the owner should then also take the (b) half of D-722-13 so the platform is at least consistent.
- **Risk / reversibility:** low — client-only wiring plus a rule; no API reload; no durable data; revertible.
- **Depends on:** D-722-13 (one rule, both decisions), D-722-15 (the cockpit's KPI strip, `C-722-064`, is the same kind of tile and should follow the same rule).
- **Live run or write?** Not required — unit specs on the view. A live demo would write nothing (KPI values come from existing data).
- **Exact owner approval required:** "State whether an **open period** KPI is live and a **closed period** KPI is frozen — or whether all KPI screens are documents."
- **Class:** **PRODUCT** (freshness semantics) **+ TECHNICAL** (period-openness test).

### D-722-15 · Is the management cockpit live, and is the multi-lane evidence run authorised?

- **Verbatim:** "Is the management cockpit live, and is a multi-lane live-evidence run authorised (it writes demo rows)?"
- **Options that exist — two separable questions that the audit deliberately puts in one decision:**
  - **Cockpit wiring (code):** **(a)** subscribe the six cards (`ManagementDashboardView.tsx:307-490`) to `inbox`; **(b)** leave the cockpit static.
  - **Evidence runs (writes):** **(c)** run one two-tab acceptance per lane — the audit names five: notifications, announcements, inventory, HR approvals, commerce; **(d)** run only the lanes that need no new business write; **(e)** defer all evidence runs to a dedicated, separately authorised phase (a "7.24 evidence window") and keep the cockpit/code work in this phase.
- **Recommendation:** **(a)** yes, and **(e)** for the evidence — split the decision. The cockpit is client-only wiring whose producers already exist, and two of its six tiles (`C-722-065/068`) cannot move until D-722-1 resolves, while a third (`C-722-069`) rides D-722-10. The evidence runs are a different kind of act: they **write business rows**, and two of the five lanes are already special — the **announcements** lane is **blocked by the Phase 7.21 A3 gate** (publishing is irreversible; 4 rows; no delete route, §7.3 of 7.21), and the **commerce** lane writes a purchase document. Separating them means the code work is not held hostage to the write authorisation, and the writes are enumerated on their own page rather than approved as a side effect of a wiring decision.
- **Also worth recording:** the existing artifacts cover *rows, lists and one badge* (notifications `1 → 2`; announcement rows `5 → 6`; inventory stock row; HR leave repaint). They do **not** cover any KPI strip. So "we already ran the notifications lane" does not lift a single `R2` **strip** to `R1`; each lane needs its own strip-level capture, and the per-lane write set must be stated before execution.
- **Consequence:** **yes to (a)** → the cockpit follows its five existing producers and `C-722-066/067/069` leave `S1`. **yes to (c)** → up to 21 `R2` rows can gain artifacts. **no to either** → the cockpit stays a static snapshot and 21 rows stay permanently unverified — acceptable only if it is written down as a deliberate choice.
- **Risk / reversibility:** (a) client-only, revertible, no durable data. (c) writes durable rows in financial, HR, commerce and announcement tables; announcement archive is one-way; `AnnouncementReadState` rows persist.
- **Depends on:** D-722-1 (two tiles), D-722-10 (BOM tile), D-722-14 (freshness rule), Phase 7.21 A3 (the announcements lane).
- **Live run or write?** This is the decision that says whether any live run may happen at all, and it is the only one whose "yes" creates rows the API cannot delete.
- **Exact owner approval required (three separate grants):** ① "Authorise the cockpit subscriptions (client-only)." ② "Authorise lane-by-lane evidence runs, with the write set of each lane enumerated **before** execution — or restrict them to lanes that write nothing new." ③ "State whether the announcements lane waits for the A3 authorisation, which is a prerequisite, not a formality."
- **Class:** **AUTHORIZATION** (the runs, the A3 dependency) **+ PRODUCT** (is the cockpit a live surface) **+ TECHNICAL** (wiring).

---

### 2.16 Decision classes at a glance

| decision | class | bundle it gates | plan steps it gates | rows | writes data when executed |
|---|---|---|---|---|---|
| D-722-1 | PRODUCT + TECHNICAL | B3 | R-723-07, R-723-08 | 11 | only for its live proof (a commerce document) |
| D-722-2 | PRODUCT + TECHNICAL | B1 | R-723-02 | 2 | no |
| D-722-3 | PRODUCT + TECHNICAL | B2 | R-723-04, R-723-05 | 2 | no |
| D-722-4 | PRODUCT + TECHNICAL | B1, B2 | R-723-03 | 4 | `AnnouncementReadState` rows on the announcements half |
| D-722-5 | PRODUCT | B1 | R-723-01 | 1 | no |
| D-722-6 | PRODUCT + TECHNICAL | B4 | R-723-09, R-723-10, R-723-11 | 3 | no |
| D-722-7 | PRODUCT + TECHNICAL | B4 | R-723-12 | 1 | no |
| D-722-8 | PRODUCT + TECHNICAL | B2 | R-723-06 | 1 | no |
| D-722-9 | PRODUCT + TECHNICAL (+ AUTHORIZATION for its live proof) | B5 | R-723-13 | 9 | only if the HR producer half is live-proven (an HR record) |
| D-722-10 | PRODUCT + TECHNICAL (+ AUTHORIZATION for its live proof) | B5 | R-723-18 | 3 | only if a live proof creates/edits a BOM |
| D-722-11 | **AUTHORIZATION** + TECHNICAL | B5 | R-723-15 | 2 | **yes**, under option (a) — a check-request document |
| D-722-12 | TECHNICAL | B5 | R-723-14 | 4 | no |
| D-722-13 | PRODUCT + TECHNICAL | B5 | R-723-16 | 9 | no |
| D-722-14 | PRODUCT + TECHNICAL | B5 | R-723-17 | 3 | no |
| D-722-15 | **AUTHORIZATION** + PRODUCT + TECHNICAL | B5 | R-723-17 (management half), R-723-19 | 6 | **yes**, under option (c) — the only decision that authorises irreversible demo rows |

Read down the last column: **13 of the 15 decisions can be answered without authorising any new durable row.** Only D-722-11 and D-722-15 have a "yes" whose side effect is data. That is the main reason the plan can start before the evidence question is settled.

### 2.17 Recorded owner decisions (the decision log)

One decision has been answered so far. Every owner reply adds one row here, in the same shape — a row records **what was decided**, not permission to execute.

| decision | status | recorded | the decision, in the owner's terms | what it does not authorise | step | step status |
|---|---|---|---|---|---|---|
| **D-722-5** | **`OWNER_DECIDED — OPTION A`** | `2026-10-28` | the communications-centre chip must read the **true total unread aggregate — the same one the bell uses** — and not the unread count of the client's limited ≤ 5-row window; option (a) chosen, (b) and (c) rejected; reason: one fact, one number | implementing `R-723-01`; any new endpoint / API / contract change; any event, schema, publish or durable/demo row; any live-E2E; any other `D-722-*` decision | `R-723-01` | **`PLANNED — NOT AUTHORIZED FOR IMPLEMENTATION`** |

Read the log honestly, because a register that overstates its own progress is worse than no register: this row changes **one decision's status and one step's status**, and nothing else in this document. **No count moved** — §5.11 still reconciles to 54 fix + 1 evidence-only + 14 accepted = 69; **no order changed** — §1's ranking and §3's dependency map are untouched, since agreement on a value never depended on any other decision; **no estimate appeared**. §8.1's first six gating decisions became **five**: D-722-5 is answered, and **D-722-12, D-722-4, D-722-2, D-722-3, D-722-6** remain the shortest path to a startable bundle.

---

## 3. Dependency map

### 3.1 Decision → decision

| decision | depends on (take together or after) | affects | why |
|---|---|---|---|
| D-722-1 | D-722-7 (channel convention), D-722-15 (two of its tiles) | D-722-15 | if the estate intends to shrink `inbox`, commerce should not be added to it — the channel choice is cheaper now than a rename later |
| D-722-2 | — | — | independent; the `GROUPS` half depends on a live run (A3), not on another decision |
| D-722-3 | — | — | independent; shares only a file with D-722-4/D-722-6 |
| D-722-4 | D-722-8 (both touch `C-722-018`) | D-722-5, D-722-6, D-722-8 | five surfaces read "unread"; without the event, agreeing the value (D-722-5) fixes the number only at load |
| D-722-5 | should be taken with D-722-4 | — | as above: value agreement without invalidation is a half-fix (still an improvement) |
| D-722-6 | D-722-7 (shared request budget) | every wiring step | it decides *how often* all 60+ consumers will re-read |
| D-722-7 | D-722-6 | D-722-1 | it sets the volume convention the commerce decision then follows |
| D-722-8 | D-722-4 (same surface, different trigger) | — | one surface, two independent staleness causes |
| D-722-9 | — | — | independent of every other decision |
| D-722-10 | D-722-15, D-722-1 (channel convention) | D-722-15 | `C-722-069` sits in the cockpit but is fixed by the BOM producer |
| D-722-11 | — | — | independent; the only decision that is purely an authorisation |
| D-722-12 | — | — | independent; recommended first step for process reasons |
| D-722-13 | **must be taken with D-722-14** | — | one freshness rule must govern reports and KPIs, or the incoherence simply moves |
| D-722-14 | **must be taken with D-722-13**; D-722-15 (cockpit KPI tile) | D-722-15 | same rule, same tile type |
| D-722-15 | D-722-1, D-722-10, D-722-14, and the Phase 7.21 **A3** authorisation for its announcements lane | — | the cockpit is the sum of five other producers; its evidence run is the only irreversible act in the plan |

| **two groups that must not be split** | members | reason |
|---|---|---|
| volume budget | D-722-6, D-722-7 | both change how many requests one frame costs; deciding one without the other produces a number nobody can reason about |
| freshness rule | D-722-13, D-722-14 | they are the same question asked of two surfaces; splitting them recreates the accidental inconsistency they exist to remove |

### 3.2 Decision → plan step (1:1, no step without a decision)

| step | decision | gap | bundle |
|---|---|---|---|
| R-723-01 | D-722-5 — **recorded `2026-10-28`** (`OWNER_DECIDED — OPTION A`), step **not** authorised | G-722-003 | B1 |
| R-723-02 | D-722-2 | G-722-002 | B1 |
| R-723-03 | D-722-4 | G-722-005 | B2 |
| R-723-04 | D-722-3 | G-722-011 | B2 |
| R-723-05 | D-722-3 | G-722-013 | B2 |
| R-723-06 | D-722-8 | archive half of `C-722-018` | B2 |
| R-723-07 | D-722-1 | G-722-001 | B3 |
| R-723-08 | D-722-1 | G-722-015 | B3 |
| R-723-09 | D-722-6 | G-722-004 | B4 |
| R-723-10 | D-722-6 | G-722-016 | B4 |
| R-723-11 | D-722-6 | G-722-017 | B4 |
| R-723-12 | D-722-7 | G-722-010 | B4 |
| R-723-13 | D-722-9 | G-722-006 | B5 |
| R-723-14 | D-722-12 | G-722-007 | B5 |
| R-723-15 | D-722-11 | G-722-012 | B5 |
| R-723-16 | D-722-13 | G-722-009 | B5 |
| R-723-17 | D-722-14 + D-722-15 | G-722-008 | B5 |
| R-723-18 | D-722-10 | G-722-014 | B5 |
| R-723-19 | D-722-15 (option c) | G-722-018 | B5 (evidence) |

Every one of the 18 gaps is covered: G-722-001…018 appear at least once above, and no step exists that no gap justifies.

### 3.3 Cross-phase gates this plan inherits (it does not re-open them)

| gate | source | what it blocks in this plan | status |
|---|---|---|---|
| **A3** — announcements live acceptance | `PHASE-7.21-STEP-5` §F/§G/§H | the announcements lane of R-723-19; the `GROUPS` half of R-723-02; the live proof of R-723-06 | **executable once the owner answers 7.21 §H; blocked on nothing technical.** Its write set is 4 rows for create-then-publish, publishing is monotonic (`DRAFT → PUBLISHED → ARCHIVED`, never back) and **no route deletes an announcement** |
| **A1** — a controlled window for source edits | `PHASE-7.21-STEP-4` §E.1 | every step in this plan that touches `apps/*/src` | not granted; each bundle therefore requests its own window (see §9) |
| **A2** — test authorisation, commands classified by side effect | `PHASE-7.21-STEP-4` §E.2 | running the new specs, which is where the acceptance evidence comes from | not granted |
| **7.16 acceptance rows 5–7, 9–11** | `PHASE-7.16` §2.4 | `C-722-046` (financial register) and the strip-level evidence of the 21 `R2` rows | still **NOT PROVEN (live)** |

### 3.4 The critical path, and what runs in parallel

```
proof-of-process (cheapest):   D-722-12 ──▶ R-723-14 ──▶ spec ──▶ accept ──▶ (process validated)
platform-wide live-ness:       D-722-4 ──▶ R-723-03 ──▶ wiring wave (R-723-09/13/14/16/17)
                                                            │
commerce chain:                D-722-1 ──▶ R-723-07 ──▶ R-723-17 (C-722-065, 068)
                                        └─▶ R-723-08
cockpit/BOM chain:             D-722-10 ──▶ R-723-18 ──▶ R-723-17 (C-722-069)
evidence chain (last):         A3 (7.21) ──▶ R-723-19 lane 2 (announcements)
                               D-722-11 ──▶ R-723-19 lane 5 (financial, writes a document)
```

- **Nothing blocks R-723-14, R-723-04, R-723-09, R-723-13, R-723-16** — all client-only, all with a decision that has no dependants.
- **The longest chain** to a fully live dashboard ends at `R-723-17`, which waits on D-722-1 for two tiles and D-722-10 for a third; a fully *verified* dashboard ends one node later at `R-723-19`, which waits on A3.
- **No cycles.** The only bidirectional-looking pair are D-722-6 ↔ D-722-7 and D-722-13 ↔ D-722-14, and in both cases the map above resolves them as "take together", not "after each other".

### 3.5 Three mechanisms, and which is honestly right where

Not every card should be moved to a WebSocket. The plan therefore tags every step with the mechanism it uses, and the tag is part of the acceptance criteria:

| mechanism | definition | where it is the right answer | steps |
|---|---|---|---|
| **EVENT** | a producer publishes, the map routes, subscribers re-read | where the transition already has (or will get) a real producer: check-request, leave, mission, BOM, announcements, notifications, inventory | R-723-03, R-723-06, R-723-07, R-723-12, R-723-18 |
| **WIRING** (event, no new producer) | the frame exists today; only the subscription is missing | the largest, cheapest class in the estate: 32 rows | R-723-09, R-723-13, R-723-14, R-723-15 (client half), R-723-17 (client half) |
| **REFRESH-ON-FOCUS** | a controlled resync when a tab becomes visible again | surfaces with no producer at all (HR master data, reminders) and as a safety net for everything else | R-723-10 |
| **POLL** | an autonomous timer | **nowhere in this plan.** The only timer in the platform is the bell's 60 s poll, and the audit kept `P1 = 0` because that row is also live-proven. Adding a timer to a counter with no producer was considered and rejected: it hides a missing producer behind repeated work, which is exactly what `G-722-018` exists to make visible | — |
| **SEMANTIC** | the number's meaning is narrowed, or the surface is given an explicit refresh + "as of" | page-scoped counters that are *correct for what they show* but read as aggregates: C-722-019 is the model; the 10-row and 5-row chips are the defects | R-723-01, R-723-02 (option b), R-723-16 (option d) |

**The rule applied:** a counter gets an event only if a transition *exists and is worth publishing*; a page-local number gets a label or a refresh control, not a socket; and a timer is used only where the owner explicitly accepts polling as the product answer — which, at this date, no decision requests.

## 4. Remediation program

Nineteen steps, each traceable to one gap and one decision, each with its own acceptance criteria. **Nothing here is scheduled or started.** The recording of D-722-5 (§2.5, §2.17) is a decision entry, not a start: no step below has been authorised, and the one step whose decision is now recorded still carries **`PLANNED — NOT AUTHORIZED FOR IMPLEMENTATION`**. The step's mechanism tag (from §3.5) is part of its definition. "API reload" below always means: `nest --watch` reloads the API when the file is saved — i.e. whoever is using the environment loses a few seconds of service; it is not a deployment.

### Bundle B1 — unify the meaning of the notification / unread counters (3 rows)

#### R-723-01 · the communications chip reads the true aggregate · `SEMANTIC`/`WIRING` · G-722-003 · D-722-5
- **Status:** **`PLANNED — NOT AUTHORIZED FOR IMPLEMENTATION`.** The decision behind it is recorded (`D-722-5 = OWNER_DECIDED — OPTION A`, `2026-10-28`, §2.5/§2.17); this step has **not** been authorised, is not scheduled, and no work on it may begin on the strength of the decision alone.
- **Cards:** `C-722-009` (chip) against `C-722-006` (bell) — today two numbers, one word.
- **Current → expected:** unread among the ≤5 loaded rows → the same server aggregate the bell reads.
- **Minimum change:** in `CoreDashboardWidgets.tsx` — the two derivations at `:195` and `:202` (plus the limited fetch at `:170`, `WIDGET_LIST_SIZE = 5` at `:72`) — read the existing `GET /notifications/unread-count` through the helper the bell already imports (`getUnreadCount()`, `notifications-api.ts:83`). No new endpoint, no contract change. **Precision on the word "already":** the route is already **authorised and in use on this dashboard surface** — the header bell (`CoreNotificationBell.tsx:78-98`), the hero metrics (`CoreHomeMetrics.tsx:76`) and the notifications page (`CoreNotificationsView.tsx:91`) all call it — but the communications-centre widget itself calls it **nowhere today**, so this step adds **one** call per widget load of an interface that is already on the page. Confirmed by read-only inspection on `2026-10-28` (§2.5), not by running anything.
- **Layers:** `apps/web/src` only.
- **Tests:** unit — one spec asserting the chip equals the endpoint value and **differs** from `items.filter(isUnread).length` when the passenger list is shorter; integration — none; live-E2E — not required.
- **API reload:** no. **Durable data:** none.
- **Multi-user / tenant / permission / reconnect:** the endpoint is caller-scoped server-side; a reconnect still bumps all channels, so no new reconnect semantics.
- **Acceptance:** with 7 unread notifications of which 5 are loaded, the chip renders **7**; the spec fails on the old implementation. The harness exists — `CoreDashboard.spec.tsx` (855 lines) already mocks `getUnreadCount` and renders the communications centre; what does **not** exist today is any assertion on this chip's number, which is why the tier is **U** (§6.1).
- **Acceptance shape recorded by the owner (`2026-10-28`, §2.5):** one definition and one source for both surfaces, asserted in three situations — **(i)** page load, **(ii)** a read-state change, **(iii)** an independent refetch of the widget — with the rendering-cap sub-question (§2.5) left open until the owner rules on it.
- **Assumptions still unproven at this point (§2.5):** replaceability of both derivations without disturbing the widget's loading/empty contract; the request-budget cost of one extra call (governed by D-722-6); and the absence of other consumers relying on the page-local figure.

#### R-723-02 · what "unread announcements" means · `SEMANTIC` (+ `EVENT` for the `GROUPS` half) · G-722-002 · D-722-2
- **Cards:** `C-722-004` (hero tile, 10-row ceiling), `C-722-008` (communications chip, same ceiling).
- **Current → expected:** client filter over page 1 → either a bounded server aggregate read by both surfaces **(option a)**, or a page-local number whose wording declares the window **(option b)**; plus, if the owner wants `GROUPS` publications to refresh anything, an audience-based publish instead of the `recipients.length > 0` guard.
- **Minimum change (a):** one bounded count on the announcements service + one API helper + two call sites. **(b):** two label strings, no logic change. **(a2):** change the publish audience in `announcement.service.ts:200` to the `inventory.changed`/`cms.changed` pattern.
- **Layers:** (a)/(a2) `apps/api/src/announcements/**` + two web call sites; (b) `apps/web/src` only.
- **Tests:** unit — the aggregate (bounded, tenant-scoped, published-only) and one assertion per surface; integration — (a2) a fan-out spec asserting a frame is emitted when the recipient set resolves empty but the audience is non-empty; live-E2E — required only for (a2), and **blocked by A3**.
- **API reload:** yes for (a)/(a2); no for (b). **Durable data:** none.
- **Multi-user / tenant / permission / reconnect:** the count must stay tenant- and audience-scoped exactly like `total` (a new aggregate that ignores audience would leak the existence of announcements the caller cannot see — the one way this step can cause real harm, and therefore a mandatory test case).
- **Acceptance:** either "the tile shows the same number with 3 and with 30 published announcements" (a), or "both surfaces carry wording that names the 10-row window" (b); and, if (a2) is taken, a `GROUPS` publication produces a frame with `publishToUsers` returning **> 0** for a holder of `announcements.read`.

### Bundle B2 — read-state visibility and unread refresh (6 rows)

#### R-723-03 · a read-state hint event · `EVENT` · G-722-005 · D-722-4
- **Cards:** `C-722-001`, `C-722-006`, `C-722-007`, `C-722-018` (four surfaces that stay stale when a read happens elsewhere).
- **Current → expected:** marking read publishes nothing → publishes a **hint** to the actor only, on the existing `notifications` / `announcements` channels (and `inbox` only if the owner wants the home hero tile, `C-722-003`, to react).
- **Minimum change:** a post-commit publish in the two read paths (`notification.service.ts:179-215`, `announcement.service.ts:242-266`) + two map entries in `RealtimeProvider.tsx:56-67` + the consumer effects already exist.
- **Layers:** `apps/api/src/notifications/**`, `apps/api/src/announcements/**`, `apps/web/src/components/providers/RealtimeProvider.tsx`.
- **Tests:** unit — a fan-out spec asserting exactly one recipient, the actor, and none otherwise (including when the actor is the only member of a shared audience); integration — the map assertion; live-E2E — two tabs, one read, second tab's badge moves with no reload and no other user's badge moves.
- **API reload:** yes. **Durable data:** none for notifications (a `readAt` update the read already performs); the announcements half inserts `AnnouncementReadState` rows, which persist.
- **Multi-user / tenant / permission / reconnect:** the audience must be the actor alone — a mistake here leaks reading behaviour to colleagues (the highest-severity failure mode in the plan). Tenant scoping is already enforced by the ownership predicate; reconnect re-reads, so no new resync logic.
- **Acceptance:** in tab B, the bell badge drops from *n* to *n−1* within one frame of a read performed in tab A, **with no reload**; a spec proves `publishToUsers` is called with exactly `[actorId]`.

#### R-723-04 · repair the event map · `SEMANTIC`/`TECHNICAL` · G-722-011 · D-722-3
- **Cards:** none directly; it changes what the map *promises* to every future reader and developer (`C-722-005`, `C-722-010` sit under the dead `reminder.created` entry).
- **Current → expected:** ten mapped events, two of which (`approval.pending`, `reminder.created`) have **zero producers** anywhere under `apps/api/src` → either deleted, or kept with a producer that is deliberately written.
- **Minimum change:** remove the two entries (or add the producers); nothing else reads them.
- **Layers:** `apps/web/src/components/providers/RealtimeProvider.tsx` only.
- **Tests:** unit — `RealtimeProvider.spec.tsx` already asserts the map; extend it to assert the two entries are absent (or that their producers exist, if kept).
- **API reload:** no. **Durable data:** none.
- **Multi-user / tenant / permission / reconnect:** none — an unmapped event already routes to `bump([])` and returns.
- **Acceptance:** the map's key count and its documented producer column agree; a reader of the map can no longer implement a subscriber for an event that never fires.

#### R-723-05 · the reminders card · `SEMANTIC`/`WIRING` · G-722-013 · D-722-3
- **Cards:** `C-722-005` (hero «یادآور‌های پیش رو», hard 5 ceiling), `C-722-010` (widget badge «N مورد پیش رو», no invalidation at all).
- **Current → expected:** a card that cannot show more than 5 and never re-reads → a card that shows the server total and re-reads on `inbox`.
- **Minimum change:** one total field on the calendar reminders response (contract change) + `useRealtimeVersion('inbox')` in the two load callbacks (`CoreDashboardWidgets.tsx:248-274`).
- **Layers:** `apps/api/src/**/calendar/**` (one field) + `apps/web/src` (two effects).
- **Tests:** unit — widget spec for both branches (total > 5 renders as a number, not a list of five); integration — none; live-E2E — not required (the notification lane already holds a 7.20D artifact).
- **API reload:** yes (the field). **Durable data:** none.
- **Multi-user / tenant / permission / reconnect:** the total must be caller-scoped (a reminder is personal data) — a shared or unscoped count here would be a privacy defect; the calendar route's existing scope is the model.
- **Acceptance:** with 9 upcoming reminders the card renders **9**; a spec proves the value comes from the server field, not from `items.length`.

#### R-723-06 · a frame on announcement archive · `EVENT` · archive half of `C-722-018` · D-722-8
- **Cards:** `C-722-018` («N اطلاعیه فعال», the noticeboard's page total — the same row also carries the read-state half, R-723-03).
- **Current → expected:** archive is silent (`announcement.service.ts:198` guards the fan-out on `PUBLISHED`) → archive emits on the `announcements` channel, which `CoreAnnouncements.tsx` already subscribes to.
- **Minimum change:** extend the publish condition to cover the archive transition, plus one map entry if the event name is distinct; no consumer change.
- **Layers:** `apps/api/src/announcements/announcement.service.ts` (+ `RealtimeProvider.tsx` map).
- **Tests:** unit — a fan-out spec for the archive path; integration — the map assertion; live-E2E — required, and **blocked by A3** (publishing/archiving is irreversible).
- **API reload:** yes. **Durable data:** none (the archive write already happens).
- **Multi-user / tenant / permission / reconnect:** the audience must match the publish path's (whoever could see the announcement); archiving is a management action, so the actor may be the only recipient — the audit did not settle who should learn about an archive, and the plan flags that as part of the answer rather than guessing.
- **Acceptance:** after an archive, the noticeboard total decreases **without a reload** in a second tab; spec asserts a frame is emitted for the archive transition.

### Bundle B3 — commerce producers and the mixed «نیازمند اقدام» tile (11 rows)

#### R-723-07 · the commerce fan-out · `EVENT` · G-722-001 · D-722-1
- **Cards:** `C-722-030…035` (home KPI strip, my drafts, register stat strip, footer/pager total, pending-decisions total, document/line totals), `C-722-065` (cockpit «در انتظار تصمیم بازرگانی»), `C-722-068` (cockpit purchase-document status distribution).
- **Current → expected:** the module publishes **nothing** (`publishToUsers` = 0 hits under `apps/api/src/modules/commerce`), so these counters move only when an unrelated `inbox` frame arrives → they move on their own transitions.
- **Minimum change:** a fan-out on the document-status and pending-decision transitions, mirroring `check-request.service.ts:329`, with the actor excluded; `RealtimeProvider` needs a map entry only if a new channel is chosen (D-722-1).
- **Layers:** `apps/api/src/modules/commerce/**` (+ the map, conditionally).
- **Tests:** unit — a fan-out spec: audience resolution from the document's own permission edges, actor exclusion, dedupe, silence when the audience resolves empty; integration — in-process gateway delivery; live-E2E — two identities, two tabs, one document transition.
- **API reload:** yes. **Durable data:** none from the code — but the **live proof writes a purchase document**, which is durable.
- **Multi-user / tenant / permission / reconnect:** the audience is the hard part: commerce documents have owners and approvers, and a wrong audience either leaks a document's existence or silently reaches nobody. Tenant scoping must be inherited from the document's own resolver, not re-derived. Reconnect is unaffected (the existing `onopen` resync).
- **Acceptance:** with tab A performing one commerce transition, tab B's pending-decisions counter increases within one frame **and** a third identity that is not an approver receives nothing; `publishToUsers` returns **> 0**.

#### R-723-08 · split «نیازمند اقدام», or define it · `SEMANTIC` · G-722-015 · D-722-1
- **Cards:** `C-722-002` (hero tile), `C-722-011` (dashboard header chip), `C-722-012` (communications-centre attention chip) — three renderings of one mixed number.
- **Current → expected:** `sum(pendingCount ?? unreadCount)` over **seven** sources of two different kinds (`CoreHomeMetrics.tsx:83-88`, `home-inbox.service.ts:26-31`) → either seven labelled tiles, or one number whose definition ("open items" = pending decisions + unread items, or pending only) is written down and reflected in the label.
- **Minimum change:** (a) per-source tiles — client-only, using the response the page already receives; (b) keep one number and change the `/home/inbox` definition + the label — a contract change.
- **Layers:** (a) `apps/web/src` only; (b) `apps/api/src/**` + the label.
- **Tests:** unit — a derivation spec enumerating all **seven** sources and asserting the rendered values equal the server's; (b) additionally a service spec pinning the definition.
- **API reload:** no for (a); yes for (b). **Durable data:** none.
- **Multi-user / tenant / permission / reconnect:** the response is caller-scoped already; the real risk is *semantic drift* — the three surfaces must change together, or the estate acquires a fourth meaning of "needs action".
- **Acceptance:** every rendering of the number is either identical to the others or explicitly labelled with its source; a spec lists the seven sources and fails if one is added without updating the tile.

### Bundle B4 — dashboard action centre, focus resync, observability (3 rows)

#### R-723-09 · the action centre subscribes · `WIRING` · G-722-004 · D-722-6
- **Cards:** `C-722-013` (my tasks — also page-capped at 20), `C-722-014` (team approvals).
- **Current → expected:** the file contains no `useRealtimeVersion` at all (`CoreDashboardActionWidgets.tsx:344-375, 463-471, 636-651`) → all three bodies refresh on `inbox`.
- **Minimum change:** one hook call per body, added to each load callback's dependencies.
- **Layers:** `apps/web/src` only.
- **Tests:** unit — three assertions (one per body); the existing action-centre specs must not regress.
- **API reload:** no. **Durable data:** none.
- **Multi-user / tenant / permission / reconnect:** team approvals must stay scoped to the viewer's approval rights; the subscription changes *when* the request repeats, never *what* it asks for.
- **Acceptance:** with an approval performed in another tab, both the team-approvals and my-tasks counters change with no reload; a spec asserts each body re-reads on a version bump.
- **Known residual:** `C-722-013`'s 20-row page window is **not** fixed by this step — the badge would still under-report beyond 20 open items. A true count needs a server total (a contract change not covered by any of the 15 decisions) → recorded in §8.2.

#### R-723-10 · guarded resync on tab focus · `REFRESH-ON-FOCUS` · G-722-016 · D-722-6
- **Cards:** indirectly all 36 `S1` rows — the reason this is a step of its own rather than a line inside another one.
- **Current → expected:** `visibilitychange` = 0 hits and `refetchOnWindowFocus` = 0 hits anywhere → one listener in `RealtimeProvider` that bumps all channels when a tab returns, **guarded** so it fires only after a hidden threshold (proposed 60 s).
- **Minimum change:** one listener reusing the existing resync path — `RealtimeProvider.tsx:209-215` already does exactly this on `onopen`, so the mechanism is proven in-tree.
- **Layers:** `apps/web/src` only.
- **Tests:** unit — fires once per qualifying focus, does not fire below the threshold, does not fire when the tab was never hidden.
- **API reload:** no. **Durable data:** none.
- **Multi-user / tenant / permission / reconnect:** a focus is per-client, so there is no audience question; the risk is a **request wave** — every focus re-reads every mounted subscriber (32 today, ~60+ after the wiring wave). The threshold is the mitigation, and D-722-6 requires the owner to accept the volume.
- **Acceptance:** a tab hidden for > 60 s and then focused performs exactly one re-read wave (counted, not estimated); ten rapid alt-tabs perform none.

#### R-723-11 · make fan-out delivery observable · `TECHNICAL` · G-722-017 · D-722-6
- **Cards:** none — structural. Today "delivered to nobody" is indistinguishable from "delivered".
- **Current → expected:** `connection-registry.ts:130` returns a count that **every call site discards** → the count is logged or emitted at the fan-out sites.
- **Minimum change:** consume the already-returned value at the existing call sites (no signature change).
- **Layers:** `apps/api/src` (registry + fan-out sites).
- **Tests:** unit — the existing `connection-registry.spec.ts` gains an assertion that the return value is consumed; the registry itself needs no new behaviour.
- **API reload:** yes. **Durable data:** none. **Privacy:** log the **count only**, never recipient ids at info level.
- **Multi-user / tenant / permission / reconnect:** none — it observes delivery, it does not change it.
- **Acceptance:** a fan-out that reaches zero connections produces a distinguishable record; a delivery that reached 2 sockets logs the count 2.

#### R-723-12 · move the chat invalidation off the bus · `WIRING` · G-722-010 · D-722-7
- **Cards:** `C-722-016` (per-conversation badge, the only consumer that actually needs this event) — and, as a side effect, the cost paid by all **19** `inbox` consumers on every chat message.
- **Current → expected:** `message.created` → `messaging` **and** `inbox` (19 refetches, while the `messaging` channel has 0 consumers) → `messaging` only, with the home messaging tile subscribed to `messaging` **in the same commit**.
- **Minimum change:** one line removed from the map (`RealtimeProvider.tsx:59`) and one subscription added at the home tile's load callback (`core-inbox.sources.ts:20` / `CoreHomeMetrics`).
- **Layers:** `apps/web/src` only.
- **Tests:** unit — a map assertion (`message.created` ∉ `inbox`, ∈ `messaging`) **and** a home-tile spec asserting it re-reads on a `messaging` frame; both specs must be in the same change.
- **API reload:** no. **Durable data:** none.
- **Multi-user / tenant / permission / reconnect:** the messaging page already runs its own socket and local zeroing; removing `inbox` from this event does not touch it. The regression risk is entirely "someone forgets the second half", which the paired spec exists to catch.
- **Acceptance:** a chat message produces **zero** refetches against the notification/correspondence registers (asserted, not eyeballed) while the home messaging tile still updates; the `messaging` channel has ≥ 1 consumer.

### Bundle B5 — remaining KPI / counter / evidence gaps (32 rows + the evidence debt)

#### R-723-13 · wire the HR landing page and the three registers · `WIRING` · G-722-006 · D-722-9
- **Cards:** `C-722-020…028` (six landing KPIs + three register summary strips).
- **Current → expected:** no `useRealtimeVersion` in `HrDashboardView`, `HrEmployeesView`, `HrPositionsView`, `HrOrganizationView` → the four effects re-read on `inbox`.
- **Minimum change:** one hook per view, added to each load callback's dependencies — **plus** the honest caveat: with no HR organisation producer, employee/position/organisation writes still emit nothing, so `C-722-020…023` refresh only on *unrelated* platform events. Closing that half is the producer option inside D-722-9.
- **Layers:** `apps/web/src` only for the wiring; `apps/api/src/**` only if the owner also wants the HR producer.
- **Tests:** unit — extend `hr-realtime.spec.tsx` (18 cases across 9 groups today) with one assertion per view; integration — the map is unchanged; live-E2E — not required; a live proof of the producer half would write an HR record and needs its own authorisation.
- **API reload:** no for the wiring. **Durable data:** none for the wiring.
- **Multi-user / tenant / permission / reconnect:** HR data is tenant-scoped and permission-gated server-side; the wiring does not change the request. Reconnect behaves as today (all channels bumped on `onopen`).
- **Acceptance:** with an HR approval decided in another tab, all four screens re-read with no reload; a spec asserts each view's effect depends on the version.

#### R-723-14 · wire the four correspondence strips · `WIRING` · G-722-007 · D-722-12
- **Cards:** `C-722-048…051` (cartable, sent, drafts, archive KPI strips).
- **Current → expected:** static while a `notification.created` frame for the caller's own letter **already arrives** → each summary effect re-reads on `inbox`.
- **Minimum change:** one `useRealtimeVersion('inbox')` per view (`CorrInboxView.tsx:22,77`, `CorrSentView.tsx:79`, `CorrDraftsView.tsx:78`, `CorrArchiveView.tsx:73`), added to the four summary effects' dependencies.
- **Layers:** `apps/web/src` only.
- **Tests:** unit — one spec per view asserting a version bump re-reads the summary; integration — none; live-E2E — not required (the notification lane already holds a 7.20D artifact); **this is the recommended first step of the whole plan** for process reasons.
- **API reload:** no. **Durable data:** none.
- **Multi-user / tenant / permission / reconnect:** the cartable is actor-scoped server-side; the only new cost is 4 requests per `inbox` frame for a correspondence user.
- **Acceptance:** with a letter created in another tab, all four strips' totals change with no reload; a spec per view fails on the current code.
- **Honest limit:** the user's own read/archive actions still publish nothing (`C-722-001`) — that half is R-723-03, not this step.

#### R-723-15 · wire the financial detail page · `WIRING` · G-722-012 · D-722-11
- **Cards:** `C-722-047` (detail header totals), and it lifts the coherence of `C-722-046` (the register).
- **Current → expected:** `CheckRequestDetailView` has no subscription while the register does (`CheckRequestListView.tsx:74`) — the page you land on does not follow the row you clicked → it re-reads on `inbox`.
- **Minimum change:** one hook in the detail effect.
- **Layers:** `apps/web/src` only.
- **Tests:** unit — extend the existing financial specs; integration — none; live-E2E — **not** required for the wiring; the register's own R2→R1 move is a separate authorisation (D-722-11 option a) that writes a check request.
- **API reload:** no. **Durable data:** none.
- **Multi-user / tenant / permission / reconnect:** the detail read is permission-gated server-side; the actor is deliberately excluded from the fan-out, so a user's own transition is reflected by their local re-read, not by a frame.
- **Acceptance:** a status change made by a second identity moves the detail page's totals with no reload; the spec is anchored to the version hook, not to a timer.

#### R-723-16 · adopt one freshness rule for the nine report screens · `SEMANTIC` · G-722-009 · D-722-13
- **Cards:** `C-722-053…061` (eight mount-time snapshots + the one screen that subscribes, `HrPersonnelTrafficReportView.tsx:158`).
- **Current → expected:** one screen follows the data and eight do not, with no stated rule → a single stated rule applied to all nine, whichever the owner picks: all live, none live, live only for open periods, or manual refresh + an "as of" timestamp.
- **Minimum change depends on the option:** removing one subscription (`C-722-061`) is a one-line change; the timestamp/refresh option adds a small UI affordance to a shared report shell; "all live" adds nine subscriptions.
- **Layers:** `apps/web/src/components/reporting/**` (and, if the rule is "open periods only", a period-openness test — see R-723-17).
- **Tests:** unit — one spec per view if a rule is adopted (asserting either "re-reads on version" or "does not re-read"); integration — none; live-E2E — not required.
- **API reload:** no. **Durable data:** none.
- **Multi-user / tenant / permission / reconnect:** reports are permission-gated server-side; a refresh control must re-issue an authorised request only. The failure mode this rule prevents is a *reader* comparing numbers that moved under them.
- **Acceptance:** all nine screens behave identically under the adopted rule, and that rule is written in the report/consumer docs next to the map — a spec per view proves it, and no view may be an exception without a written reason.

#### R-723-17 · apply the freshness rule to KPI and the management cockpit · `SEMANTIC`/`WIRING` · G-722-008 (management half) · D-722-14 + D-722-15
- **Cards:** `C-722-062`, `C-722-063` (KPI list and detail), `C-722-064`, `C-722-066`, `C-722-067`, `C-722-069` (cockpit: KPI strip, mission approvals, check-request distribution, BOM distribution). `C-722-065`/`C-722-068` belong to R-723-07 because their absence is a missing commerce producer, and `C-722-069` additionally rides R-723-18.
- **Current → expected:** `ManagementDashboardView.tsx:307-490`, `KpiListView.tsx:60`, `KpiDetailView.tsx:34` contain **zero** subscriptions → the cockpit cards re-read on `inbox`, and the KPI tiles follow the open/closed-period rule the owner states.
- **Minimum change:** subscribe the cockpit's cards to `inbox`; implement the KPI rule as a period test in the view (client-side date comparison against the payload's period) unless the owner wants a server flag.
- **Layers:** `apps/web/src` only (plus `apps/api/src/**` if a period flag is added).
- **Tests:** unit — extend `ManagementDashboardView.spec.tsx` and add KPI view specs for both branches of the rule; integration — none; live-E2E — not required.
- **API reload:** no. **Durable data:** none.
- **Multi-user / tenant / permission / reconnect:** the cockpit's KPI strip must respect the same permission scoping it already does; two of its six cards remain unfixable until R-723-07 lands, and the plan states that rather than pretending the cockpit becomes fully live on its own.
- **Acceptance:** with an approval performed elsewhere, the cockpit's approvals and distribution cards change with no reload; a KPI in a **closed** period does not change while a KPI in the **open** period does — both asserted by specs, not by observation.

#### R-723-18 · emit on BOM create/edit · `EVENT` · G-722-014 · D-722-10
- **Cards:** `C-722-043` (BOM register KPI strip), `C-722-044` (status pills), and it completes `C-722-069` (cockpit BOM distribution).
- **Current → expected:** `bom.service.ts:676` publishes only `request.status_changed`, so create/edit is invisible to the register's own strip → the strip follows every BOM write.
- **Minimum change:** add the publish call to the create/update paths, mirroring `bom-change.service.ts:841`, with a stated audience rule.
- **Layers:** `apps/api/src/modules/production/bom/**`.
- **Tests:** unit — a fan-out spec (audience, actor exclusion, silence on empty audience); integration — in-process delivery; live-E2E — optional; a live proof would create/edit a BOM, i.e. durable master data, so it needs its own authorisation (7.16 already recorded a surface-level BOM-change acceptance).
- **API reload:** yes. **Durable data:** none from the code; the live proof is the only write.
- **Multi-user / tenant / permission / reconnect:** the audience must be derived from the BOM register's own read edge (the `inventory.changed` pattern), not from a guessed role name — a wrong audience either leaks a BOM's existence or reaches nobody, and BOM data is production-sensitive.
- **Acceptance:** creating a BOM in tab A moves tab B's register strip and status pills with no reload; a spec asserts the publish on the create path.

#### R-723-19 · strip-level live evidence, lane by lane · `EVIDENCE ONLY` · G-722-018 · D-722-15 (option c)
- **Cards:** the 21 `R2` rows — most visibly the inventory strips (`C-722-036…042`), production (`C-722-045`), financial (`C-722-046`), the one reporting subscriber (`C-722-061`), and the notification/announcement/HR rows whose existing artifacts cover *rows, lists and one badge*, not the strips.
- **Current → expected:** wired ≠ proven → one two-tab capture per lane recording the value before, the change, the frame with timestamp, the value after, and that no reload occurred.
- **Lanes and their write sets (to be enumerated before execution):** ① notifications — a notification-producing action; ② **announcements — blocked by A3** (4 rows, irreversible); ③ inventory — a stock movement (writes stock rows); ④ HR approvals — a leave/mission decision (7.20F already proved the *repaint*, not the strip); ⑤ commerce — a document transition (writes a purchase document). ⑥ financial — a check-request create/decision (D-722-11).
- **Minimum change:** none — evidence only. This is the step with no code in it.
- **Layers:** none (`docs/evidence/**` gains artifacts).
- **Tests:** the live harness itself; each lane's artifact must name the two identities, the two tabs, the timestamps, and the exact value change.
- **API reload:** no. **Durable data:** **yes — this is the step that writes rows**, and the audit could not establish that all of them are deletable.
- **Multi-user / tenant / permission / reconnect:** each lane needs **two** identities (an actor and an observer) and the observer must be an authorised viewer, or the capture proves the wrong thing; reconnect behaviour is not exercised by these runs.
- **Acceptance:** for every lane run, a persisted artifact showing value → frame (with timestamp) → new value, no reload, and (where applicable) that the actor was excluded. A lane that cannot be run is recorded as **not proven**, not as passed.

### 4.20 Ordering: the proposed sequence, and two evidence-based adjustments

The owner's proposed order is adopted as the default: **(1)** unify the meaning of the notification counters → **(2)** read-state and unread refresh → **(3)** commerce producers/consumers → **(4)** the dashboard action centre → **(5)** the remaining KPI and counter gaps. It is also the order in which the bundles appear above (B1…B5), so the report can be read against the decision.

Two adjustments are proposed, and both are additive rather than re-orderings:

| adjustment | what it is | why the evidence supports it | what it does **not** change |
|---|---|---|---|
| **step 0 — R-723-14** (correspondence, 4 rows) | run it *before* B1 as a rehearsal | it is the only step where the frame already arrives, the change is one line per view, the decision (D-722-12) has no dependants, and its acceptance evidence is a spec — so it exercises the whole decision → plan-item → commit → spec → acceptance loop at near-zero risk, before any bundle containing a publisher | it does not reprioritise B1–B5, and the owner may decline it without affecting anything else |
| **split D-722-15's two halves** | take the cockpit **wiring** as part of B5; move the **evidence runs** into their own authorisation (option e: a separate evidence window) | the wiring is client-only and its producers already exist; the evidence runs are the only irreversible act in the plan, and two of the lanes are already gated (A3, and a commerce document write) | it does not cancel the evidence work — it stops the code work from waiting on it |

**An alternative order was considered and rejected:** "do the producers first (commerce, BOM, read-state) because they are the real capability gaps". Rejected because producer work is the *riskiest* class in the plan (API reload, a new audience rule, a live proof that writes business rows) while being blocked by nothing — so it need not go first; and because the cheap client-only wave converts **32 rows** from `S1`/`C1` to `R2`, which shrinks the problem the producer work has to be verified against. Doing producers first would mean proving new events on a platform whose consumers are still half-unwired.

**What a step looks like when it is executed** (process, not code): ① the decision is answered in writing; ② the step is confirmed against §4 (cards, minimum change, acceptance criteria); ③ the change is written with its spec in the **same** commit; ④ the spec is run and its output recorded; ⑤ the acceptance criterion in this report is evaluated literally; ⑥ a live run only if §6 says the step needs one **and** the authorisation exists; ⑦ the row's classification in the 7.22 inventory is updated **only** with an artifact or a spec as evidence — never by assertion.

**How each bundle will be judged done:**

| bundle | done when |
|---|---|
| B1 | no two surfaces on one screen disagree about "unread"; the chip value is provably the aggregate |
| B2 | a read performed in one tab is visible in another without a reload, and the map no longer promises events that cannot fire |
| B3 | the first commerce transition ever observed moving a commerce counter on a second tab; «نیازمند اقدام» has one written meaning |
| B4 | the dashboard's three action bodies re-read on frames, a returning tab self-heals once, and a zero-recipient fan-out is observable |
| B5 | 32 more rows are wired, the cross-cutting freshness rule is stated for reports **and** KPIs, and the evidence debt is either closed lane by lane or explicitly recorded as declined |

---

## 5. Card ↔ gap ↔ step traceability (all 69 rows)

One row per displayed aggregate, in the inventory's own order and with its own classification. The `gap`, `decision` and `step` columns are this phase's mapping; the classification and the metric text belong to the validated 7.22 JSON and are not re-derived here. `—` in `gap` means the audit recorded no structural gap for that row, and `accepted` in the last column means "documented as-is, no code change planned".

### 5.1 core / shell — 19 rows

| card | class | gap | decision | step | note | disposition |
|---|---|---|---|---|---|---|
| C-722-001 | R2 | G-722-005 | D-722-4 | R-723-03 | unread letters; a cartable read publishes nothing | fix |
| C-722-002 | R2 | G-722-001 + G-722-015 | D-722-1 | R-723-08 | «نیازمند اقدام»: 7 sources, 2 kinds, 1 number | fix |
| C-722-003 | R2 | — | none | — | listens on `inbox` not `notifications`; correct because the map bumps both | accepted |
| C-722-004 | C1 | G-722-002 | D-722-2 | R-723-02 | hero unread announcements, 10-row ceiling | fix |
| C-722-005 | C1 | G-722-013 | D-722-3 | R-723-05 | upcoming reminders, hard 5 cap | fix |
| C-722-006 | R1 | G-722-005 | D-722-4 | R-723-03 | bell badge — live; only the read-state half is open | fix |
| C-722-007 | R2 | G-722-005 | D-722-4 | R-723-03 | header unread count | fix |
| C-722-008 | C1 | G-722-002 | D-722-2 | R-723-02 | communications chip: announcements, 10-row ceiling | fix |
| C-722-009 | C1 | G-722-003 | D-722-5 | R-723-01 | communications chip: notifications, ≤ 5 while the bell tells the truth | fix |
| C-722-010 | C1 | G-722-013 | D-722-3 | R-723-05 | reminders widget badge: no invalidation at all | fix |
| C-722-011 | R2 | G-722-015 | D-722-1 | R-723-08 | «کل موارد باز» header chip: second rendering of the mixed number | fix |
| C-722-012 | R2 | G-722-015 | D-722-1 | R-723-08 | attention chip: third rendering | fix |
| C-722-013 | C1 | G-722-004 | D-722-6 | R-723-09 | «کار‌های من» chip: 20-row page window remains after the fix (§8.2) | partial |
| C-722-014 | C1 | G-722-004 | D-722-6 | R-723-09 | «تأیید‌های تیم» chip: correct arithmetic, never re-read | fix |
| C-722-015 | C1 | — | none | — | per-list badge: accurate for what it shows — the model the other C1 rows should follow | accepted |
| C-722-016 | R2 | G-722-010 | D-722-7 | R-723-12 | per-conversation unread badge; also the 19-register cost | fix |
| C-722-017 | R2 | — | none | — | a real messaging aggregate whose only consumer is `/home/inbox` | accepted |
| C-722-018 | R1 | G-722-005 + archive silence | D-722-4, D-722-8 | R-723-03, R-723-06 | noticeboard page total: two independent staleness causes | fix |
| C-722-019 | C1 | — | none | — | «N همکار در این صفحه»: honest wording, the counter-example | accepted |

### 5.2 hr — 10 rows

| card | class | gap | decision | step | note | disposition |
|---|---|---|---|---|---|---|
| C-722-020 | S1 | G-722-006 | D-722-9 | R-723-13 | KPI: کارکنان کل; no producer for employee writes either | fix (partial without the producer half) |
| C-722-021 | S1 | G-722-006 | D-722-9 | R-723-13 | KPI: واحد‌های سازمانی | fix (as above) |
| C-722-022 | S1 | G-722-006 | D-722-9 | R-723-13 | KPI: واحد‌های فعال | fix (as above) |
| C-722-023 | S1 | G-722-006 | D-722-9 | R-723-13 | KPI: سمت‌های فعال | fix (as above) |
| C-722-024 | S1 | G-722-006 | D-722-9 | R-723-13 | KPI: حضور و غیاب — a % over a page-capped array; the arithmetic is a meaning question (D-722-9) | fix + semantic note |
| C-722-025 | S1 | G-722-006 | D-722-9 | R-723-13 | KPI: کارتابل درخواست‌ها — two count semantics summed | fix + semantic note |
| C-722-026 | S1 | G-722-006 | D-722-9 | R-723-13 | employees summary strip: never refreshes when an employee changes | fix |
| C-722-027 | S1 | G-722-006 | D-722-9 | R-723-13 | positions summary strip | fix |
| C-722-028 | S1 | G-722-006 | D-722-9 | R-723-13 | organization summary strip | fix |
| C-722-029 | R1 | — | none | — | leave queue and step counters — live end to end | accepted |

### 5.3 commerce — 6 rows

| card | class | gap | decision | step | note | disposition |
|---|---|---|---|---|---|---|
| C-722-030 | S1 | G-722-001 | D-722-1 | R-723-07 | home KPI strip: a module whose numbers cannot move | fix |
| C-722-031 | S1 | G-722-001 | D-722-1 | R-723-07 | KPI: my drafts | fix |
| C-722-032 | S1 | G-722-001 | D-722-1 | R-723-07 | register stat strip: correct at load, never again | fix |
| C-722-033 | S1 | G-722-001 | D-722-1 | R-723-07 | footer/pager filter-result total: a snapshot | fix |
| C-722-034 | S1 | G-722-001 | D-722-1 | R-723-07 | pending-decisions total: the classic correct consumer with no producer | fix |
| C-722-035 | R2 | G-722-001 | D-722-1 | R-723-07 | document/line totals on the detail page | fix |

### 5.4 inventory — 7 rows

| card | class | gap | decision | step | note | disposition |
|---|---|---|---|---|---|---|
| C-722-036 | R2 | — (audience completeness only) | none | R-723-19 (evidence) | 4 KPI cards; wired to `inventory.changed` with a permission audience | accepted; R2→R1 needs evidence |
| C-722-037 | R2 | — | none | R-723-19 (evidence) | item totals strip; a failed read renders «—», which is honest | accepted; needs evidence |
| C-722-038 | R2 | — | none | R-723-19 (evidence) | today pulse strip + ledger | accepted; needs evidence |
| C-722-039 | R2 | — | none | R-723-19 (evidence) | transfer KPI strip | accepted; needs evidence |
| C-722-040 | R2 | — | none | R-723-19 (evidence) | warehouse KPI strip | accepted; needs evidence |
| C-722-041 | R2 | — | none | R-723-19 (evidence) | count-session KPI strip | accepted; needs evidence |
| C-722-042 | R2 | — | none | R-723-19 (evidence) | item KPI strip | accepted; needs evidence |

**On inventory:** this is the healthiest module in the audit (one event, one channel, seven subscribers, a derived audience) and the plan deliberately changes **no code** here. The only open question is whether every intended viewer holds `inventory.read` — a permissions question, not a code defect, and unresolved (`UNKNOWN`) because the audit did not read the database.

### 5.5 production — 3 rows

| card | class | gap | decision | step | note | disposition |
|---|---|---|---|---|---|---|
| C-722-043 | R2 | G-722-014 | D-722-10 | R-723-18 | BOM register KPI strip: only approvals invalidate it | fix |
| C-722-044 | R2 | G-722-014 | D-722-10 | R-723-18 | BOM status pills | fix |
| C-722-045 | R2 | — | none | R-723-19 (evidence) | change-request strip + pills: no structural gap | accepted; needs evidence |

### 5.6 financial — 2 rows

| card | class | gap | decision | step | note | disposition |
|---|---|---|---|---|---|---|
| C-722-046 | R2 | G-722-018 | D-722-11 | R-723-19 (lane 6) | register status counts: wired, no live capture exists | fix only by evidence (needs authorisation) |
| C-722-047 | S1 | G-722-012 | D-722-11 | R-723-15 | detail page does not follow the row it was opened from | fix |

### 5.7 correspondence — 5 rows

| card | class | gap | decision | step | note | disposition |
|---|---|---|---|---|---|---|
| C-722-048 | S1 | G-722-007 | D-722-12 | R-723-14 | cartable KPI strip: the frame already arrives and is ignored | fix |
| C-722-049 | S1 | G-722-007 | D-722-12 | R-723-14 | sent KPI strip | fix |
| C-722-050 | S1 | G-722-007 | D-722-12 | R-723-14 | drafts KPI strip: self-authored, so the window is shorter | fix |
| C-722-051 | S1 | G-722-007 | D-722-12 | R-723-14 | archive KPI strip + per-folder counts | fix |
| C-722-052 | S1 | — | none | — | search result-stat banner: stale only while its own result set is on screen | accepted |

### 5.8 reporting — 9 rows

| card | class | gap | decision | step | note | disposition |
|---|---|---|---|---|---|---|
| C-722-053 | S1 | G-722-009 | D-722-13 | R-723-16 | purchase report summary strip | fix per the stated rule |
| C-722-054 | S1 | G-722-009 | D-722-13 | R-723-16 | production report summary strip | fix per the stated rule |
| C-722-055 | S1 | G-722-009 | D-722-13 | R-723-16 | check-request report summary strip | fix per the stated rule |
| C-722-056 | S1 | G-722-009 | D-722-13 | R-723-16 | BOM-change report summary strip | fix per the stated rule |
| C-722-057 | S1 | G-722-009 | D-722-13 | R-723-16 | leave-request report summary strip | fix per the stated rule |
| C-722-058 | S1 | G-722-009 | D-722-13 | R-723-16 | mission report summary strip | fix per the stated rule |
| C-722-059 | S1 | G-722-009 | D-722-13 | R-723-16 | commerce receiving/payment report strip | fix per the stated rule |
| C-722-060 | S1 | G-722-009 | D-722-13 | R-723-16 | return-lifecycle report strip | fix per the stated rule |
| C-722-061 | R2 | G-722-009 | D-722-13 | R-723-16 | HR personnel traffic — **the only report that subscribes**; the exception the rule removes | fix per the stated rule |

### 5.9 kpi — 2 rows

| card | class | gap | decision | step | note | disposition |
|---|---|---|---|---|---|---|
| C-722-062 | S1 | G-722-008 | D-722-14 | R-723-17 | KPI list card: live data that never refreshes while read | fix per the period rule |
| C-722-063 | S1 | G-722-008 | D-722-14 | R-723-17 | KPI detail: value, comparison, trend | fix per the period rule |

### 5.10 management — 6 rows

| card | class | gap | decision | step | note | disposition |
|---|---|---|---|---|---|---|
| C-722-064 | S1 | G-722-008 | D-722-15 | R-723-17 | cockpit KPI strip: six cards, zero invalidation | fix |
| C-722-065 | S1 | G-722-001 | D-722-1 | R-723-07 | «در انتظار تصمیم بازرگانی»: correct PII rule, no producer, no subscription | fix (depends on R-723-07) |
| C-722-066 | S1 | G-722-008 | D-722-15 | R-723-17 | «در انتظار تأیید مأموریت»: a producer exists and is unused by this card | fix |
| C-722-067 | S1 | G-722-008 | D-722-15 | R-723-17 | check-request status distribution | fix |
| C-722-068 | S1 | G-722-001 | D-722-1 | R-723-07 | purchase-document status distribution | fix (depends on R-723-07) |
| C-722-069 | S1 | G-722-008 + G-722-014 | D-722-15, D-722-10 | R-723-17 + R-723-18 | BOM status distribution: needs both the subscription and the BOM producer | fix (two causes) |

### 5.11 Reconciliation and counts

| disposition | rows | ids |
|---|---|---|
| **fix** by a plan step (code) | **54** | C-722-001, 002, 004…014, 016, 018, 020…028, 030…035, 043, 044, 047, 048…051, 053…069 |
| **fix only by evidence** (no code change possible) | **1** | C-722-046 (financial register: wired, unproven - D-722-11 decides whether it is ever run) |
| **accepted as-is** (no code change, documented) | **14** | C-722-003, 015, 017, 019, 029, 036…042, 045, 052 |
| **total** | **69** | 54 + 1 + 14 = 69; every id appears exactly once in the tables 5.1 to 5.10 |

Three of the 54 "fix" rows carry a stated residual - they are fixed *and* flagged, not silently closed:

| row | residual | recorded in |
|---|---|---|
| C-722-013 | the 20-row page window survives the subscription; a true count needs a server total (a contract change outside all 15 decisions) | R-723-09, 8.2 |
| C-722-024 | attendance percent is computed over a page-capped array - the subscription does not fix the arithmetic | R-723-13, D-722-9 |
| C-722-025 | two different count semantics summed into a single card | R-723-13, D-722-9 |

Separately, the **evidence debt** is cross-cutting rather than a bucket: 21 rows sit at R2 because no artifact asserts them, and that number does not change by writing code. Closing it is R-723-19, which is why that step is kept apart from the code bundles.

**A recorded decision does not move a row, and "fix" is not an authorisation.** On `2026-10-28` the owner answered D-722-5 (§2.5, §2.17): `C-722-009` keeps its `fix` disposition, the table above keeps reconciling to 54 + 1 + 14 = 69, and nothing in §5.1–§5.10 renumbers. In this chapter **"fix" means "the audit, this plan and now the owner agree this number should change"**; it does **not** mean work may start — the step that would carry it out (`R-723-01`) stays `PLANNED — NOT AUTHORIZED FOR IMPLEMENTATION` until the owner authorises that bundle (§9).

**Reconciliation note (disclosed, not smoothed over):** in the validated 7.22 JSON, `C-722-001` carries `owner = "none"` while the same report's gap register (`G-722-005`) and decision `D-722-4` both list `C-722-001` among the rows a read-state event would fix. This plan follows the **gap/decision** reading (a cartable read publishes nothing, which is exactly `G-722-005`) and therefore maps `C-722-001 → D-722-4`. The discrepancy is a field-level inconsistency inside the 7.22 evidence set, it is recorded here rather than silently resolved, and it does not change any count: the row needs a fix under either reading, because its own `gap` text names the missing publish. **The 7.22 JSON was not edited to make this report look consistent.**

**What "accepted" means, precisely:** not "no gap exists" but "the audit found nothing worth changing, and this plan agrees". Three of those 14 rows (`C-722-019`, `C-722-015`, `C-722-017`) are positive examples the rest of the estate should copy — in particular `C-722-019`, whose label admits it counts a page.

## 6. Test and acceptance plan

The per-step acceptance criteria are written in §4 and are deliberately phrased as *observable outcomes* ("the chip renders 7", "the badge drops by one with no reload"), not as "a spec exists". This section defines the tiers those criteria are evaluated in, what each tier can and cannot prove, and the protocol a live run must follow. **No live run is executed or scheduled by this phase.**

### 6.1 The four tiers, and what each one actually proves

| tier | what it is | what it proves | what it cannot prove |
|---|---|---|---|
| **U** — unit / in-process spec | a `*.spec.ts(x)` in the component's own `__tests__/` folder or the API's `*-fanout.spec.ts` pattern, with the transport mocked or replaced by the in-process registry | the map's contents; that a consumer effect re-reads on a version bump; that an audience resolves to the intended recipients; that the actor is excluded; that an empty audience produces no frame | that a frame reached a browser, or that any pixel changed |
| **I** — API integration (in-process gateway) | the existing pattern: service → publish → real `InProcessConnectionRegistry` | delivery, dedupe, per-user fan-out, the return count from `connection-registry.ts:130` | anything about the client, or about a second API instance |
| **F** — client component spec with a mocked realtime version | the existing `*.realtime.spec.tsx` pattern (`CoreAnnouncements.realtime.spec.tsx`, `BlogEditForm.realtime.spec.tsx`, `hr-realtime.spec.tsx`) | that the component re-reads when the version it watches changes | that the version changed because of a real event |
| **L** — live two-tab / two-identity acceptance with a persisted artifact | a real environment, two sessions, recorded before/after values, frame timestamps and the absence of a reload | **the only tier that can move a row to `R1`** | nothing about scale: the registry is instance-local (7.18A), so `L` on one instance says nothing about two |

The estate's realtime suites are currently **U/I/F only** (`RealtimeProvider.spec.tsx`, `CoreAnnouncements.realtime.spec.tsx`, `BlogEditForm.realtime.spec.tsx`, `hr-realtime.spec.tsx`, five `*-fanout.spec.ts`, `inventory-realtime.spec.ts`, `connection-registry.spec.ts`, `messaging.gateway.spec.ts`). Phase 7.22 §9.2 recorded the three gaps this plan inherits: `CoreHomeMetrics` has **no spec of any kind**; no spec asserts the two client derivations in `CoreDashboardActionWidgets`; and **no spec anywhere asserts convergence after a read performed elsewhere** — a test shape that does not exist in the 512 spec files.

### 6.2 Tiers required per step

| step | required tiers | live run (L)? |
|---|---|---|
| R-723-01 | U (one spec, must fail on the current code) | no |
| R-723-02 | U for (a)/(b); I for the `GROUPS` audience half | only for the `GROUPS` half — **A3-blocked** |
| R-723-03 | U (actor-only audience) + F + I | yes (two tabs, one read) |
| R-723-04 | U (map assertion) | no |
| R-723-05 | U (both branches of the total) | no |
| R-723-06 | U + I | yes — **A3-blocked** |
| R-723-07 | U (audience, actor exclusion, empty-audience silence) + I | yes, if the owner accepts the document write |
| R-723-08 | U (enumerating all seven sources) | no |
| R-723-09 | F (three assertions) | no |
| R-723-10 | U (fires once, honours the threshold) | optional — a manual browser check is enough to accept it |
| R-723-11 | U (the return value is consumed) | no |
| R-723-12 | U (map + the paired home-tile assertion, same commit) | no |
| R-723-13 | F (one per view) — plus I only if the HR producer half is taken | no (wiring); yes if the producer half is |
| R-723-14 | F (one per view) | no — the notification lane already has a 7.20D artifact |
| R-723-15 | F | no for the wiring; the register's own `L` is D-722-11's question |
| R-723-16 | F (one per view, asserting either "re-reads" or "does not") | no |
| R-723-17 | F (cockpit + both KPI branches) | no |
| R-723-18 | U + I | optional (7.16 has a surface-level BOM-change acceptance) |
| R-723-19 | none — it *is* the `L` tier | yes, lane by lane |

**Eleven of the nineteen steps need no live run at all.** That is the practical dividend of the ordering: the riskiest tier is confined to four steps, and two of those are already gated externally. The D-722-5 record of `2026-10-28` changes **no** tier: `R-723-01` stays **U only — no live run**, and its acceptance shape is the three-situation one written in §2.5 (page load / read-state change / independent refetch). Note the ceiling this implies, because it is the honest limit of the decision just recorded: once the chip and the bell read one source, `C-722-009` still reaches at most **`R2`** — a code change here cannot manufacture live evidence, and the `R1` claim belongs to `R-723-19`, the one step no code can replace.

### 6.3 The acceptance rule (applies to every step)

A step is accepted when **all** of the following hold, and not before:

1. **The decision is written down** — the option chosen, with its consequence, in the owner's words (§2).
2. **The spec exists and was run**, with its real output recorded — not "should pass".
3. **The spec would fail on the pre-change code.** A spec that passes before and after proves nothing; this is stated because it is the most common way a "tested" fix turns out to be untested.
4. **The §4 acceptance sentence is evaluated literally.** "The chip renders 7" is checked with a value where 7 ≠ the page-local number.
5. **For `L` steps**, the artifact holds all six elements: the before value, the action, the frame (event name + timestamp), the after value, the evidence that no reload occurred, and both identities. **A missing element means NOT PROVEN** — not "probably fine".
6. **Nothing else changed.** The commit contains the change, its spec, and nothing incidental; a step that quietly edits a neighbouring surface gets its own review rather than riding along.

### 6.4 Live-run protocol (only when an authorisation exists)

| precondition | detail |
|---|---|
| two identities | one actor, one observer; the observer must **hold the permission** the surface depends on, or the capture proves the wrong thing |
| two sessions | distinct browser profiles or windows; the observer session must remain visible and **must not be reloaded** during the observation window |
| write set declared first | the acting step, the tables it writes, and which of those rows cannot be deleted afterwards — enumerated *before* the run, per 7.21 §G |
| tenant | the development tenant only; never a production tenant |
| evidence location | `docs/evidence/phase-7.23/` — written by the run, never by hand-tuned afterwards |
| capture content | before/after values, socket frame with timestamp, identity names, and an explicit statement that no reload/manual refresh occurred |
| aftermath | the rows written are listed in the artifact, including any that cannot be removed through the API (7.21 §G.2 established that an announcement can never return to `DRAFT` and has no delete route) |

### 6.5 What no tier here can prove (stated so it is not assumed)

1. **Cross-instance delivery.** `InProcessConnectionRegistry` holds sockets in memory; a second API instance without a shared bus degrades every `R1`/`R2` row to "no realtime". No test in this plan covers that, and none can, until the mechanism exists.
2. **A real network drop and reconnect.** A spec can assert that `onopen` bumps all five channels; only a live socket termination proves the reconnect path end to end. This plan's `L` steps do not include that scenario — it belongs with the multi-instance question.
3. **Perceived freshness.** Whether a user *notices* a number change is a product judgement, not a measurement. The plan therefore never writes "the user sees it live"; it writes what the artifact recorded.
4. **Audience completeness on permission-derived channels.** Whether every intended viewer holds `inventory.read` / `blog.read` is a DB question this phase did not read. Both channels remain `UNKNOWN` on that point (7.22 §13.4).

### 6.6 Test data and fixtures

- **No step requires a new fixture, seed or migration.** The client-only steps are covered by mocks in the existing spec folders; the API steps follow the existing in-process fan-out spec pattern.
- **The only writes in this plan are the `L` runs** (R-723-07, R-723-19 lanes), and their retention policy must be stated by the owner before execution.
- **No test in this plan needs the database directly.** If a future step does, that is a new authorisation, not an extension of these.

---

## 7. Risks and limitations

### 7.1 Risks the plan introduces (each with the control that bounds it)

| # | risk | why it is real here | control written into the plan |
|---|---|---|---|
| 1 | **Request amplification** | every new subscriber costs one request per matching frame; the wiring wave takes the subscriber count from **32 to roughly 60+**, and the focus resync adds a whole re-read wave per qualifying focus | R-723-12 removes the largest existing amplification (19 refetches per chat message); R-723-10 ships **guarded** (threshold) rather than on every focus; acceptance requires the wave to be **counted**, not estimated |
| 2 | **Publishing new contracts** | a read-state hint, a commerce event and an archive frame all become things future code depends on | the hint is named and documented as a **hint, not authoritative state**; every new event's audience rule is written next to the map; each is one commit, revertible |
| 3 | **Audience mistakes — the highest-severity failure mode** | a wrong audience on the read-state hint discloses *who read what*; a wrong audience on commerce/BOM either leaks a document's existence or reaches nobody | audience resolution is **inherited from the document's own resolver**, never re-derived from a role name; actor-only for read-state; every fan-out spec must assert the negative case (the wrong third identity receives nothing) |
| 4 | **Partial application of a paired step** | R-723-12 and R-723-13 are moves, not deletions: removing `inbox` from `message.created`, or subscribing HR strips without the producer, trades over-refresh for under-refresh if only half lands | each is one commit with **paired specs** in the same change; acceptance states both halves |
| 5 | **An API reload at the wrong moment** | 5 API steps + 2 mixed steps reload the process on save (`nest --watch`) | each bundle requests its own edit window (A1-style) instead of assuming a blanket one; client-only steps never reload |
| 6 | **A live proof writes durable rows** | R-723-07's proof writes a commerce document; R-723-19's lanes write stock, HR, financial and announcement rows | the write set is enumerated **before** execution (§6.4); lanes that need no new write are preferred; the retention policy is the owner's to state |
| 7 | **The A3 irreversibility** | publishing an announcement cannot be undone (no delete route, monotonic status) | the announcements lane is treated as **gated**, and both steps that need it (R-723-02's `GROUPS` half, R-723-06) are marked blocked rather than rescheduled around |
| 8 | **Better numbers than the user asked for** | "live" can be added to a surface that is deliberately a document (a report, a historical KPI) | D-722-13/D-722-14 are asked *before* any wiring, and the SEMANTIC tag covers the alternatives |

### 7.2 Limitations of this plan (what it does not do or know)

1. **It decides nothing.** Every option that changes meaning, cost or what the platform publishes is left to the owner; the recommendations are explicitly recommendations, and each says why.
2. **It does not re-audit.** It inherits 7.21/7.22 evidence and does not re-derive any classification. Where it adds a mapping (card → gap → step, §5), it says so.
3. **No code can lift the 21 `R2` rows.** Only artifacts can. That is why `R-723-19` exists and why it is the only step that writes.
4. **The registry is instance-local.** A second API instance without a shared bus degrades every realtime row. This is a standing architectural constraint (7.18A), it is not fixed by any step here, and it is the main reason no step claims "live" as a durable property.
5. **Granularity is inherited.** Repetitive strips are one row per *strip* (7.22 §4.4); this plan therefore touches strips as single items and does not enumerate their internal figures.
6. **Permission-audience completeness is `UNKNOWN`.** Whether every intended viewer holds `inventory.read` / `blog.read` (and now the analogous edges for commerce and BOM) is a database question, unread by this phase.
7. **No effort estimates.** This phase did not read the repository's commit history, so any "it will take N hours" figure would be invented. The plan gives ordering and dependencies, which is what the owner needs to authorise; sizing follows once a bundle is picked.
8. **The 7.21 `2 vs 1` Home mismatch is not closed here.** Its candidate causes are now precisely named (G-722-002, G-722-005, the `GROUPS` gate), and B1/B2 may fix or expose it — but closing it still needs the live capture 7.21 called A3. **No step in this plan claims to have explained it.**
9. **No production or scale testing is proposed.** Single-instance behaviour is all this plan can honestly cover (`§6.5`).
10. **One field-level inconsistency inside the 7.22 evidence set is inherited and disclosed** (`C-722-001`'s `owner` value, §5.11). The 7.22 artifacts were not edited to remove it.

### 7.3 The one irreversible class of work, enumerated

Everything in this plan is revertible **except** the rows a live run writes. Naming them is the point of this subsection: an approval for evidence must be an approval for *these* writes.

| lane / step | what would be written | deletable through the API afterwards? |
|---|---|---|
| announcements (R-723-02 `GROUPS` half, R-723-06, R-723-19 lane 2) | 1 `Announcement` row + recipient rows + 1 audit row (create path), or 1 row **updated** (publish path: status, `publishedAt`, `publisherId`, `publisherName`, `version + 1`) + 1 audit row; reading on the observer side adds `AnnouncementReadState` rows | **No.** There is no delete route for an announcement (the only `DELETE` is for an attachment) and status is monotonic — `DRAFT → PUBLISHED → ARCHIVED`, never back. Archiving is a *second* write and keeps the row and its audit trail |
| commerce (R-723-07's live proof, R-723-19 lane 5) | a purchase document (and, for a status transition, its status/audit rows) | **Not established.** The audit did not verify a deletion path, so this plan does not claim one |
| financial (R-723-19 lane 6, if D-722-11 option a) | a check-request document (and a decision on it) | **Not established.** Same reason |
| HR (R-723-19 lane 4, or D-722-9's producer half) | a leave/mission request and its status transitions; an employee/position record in the producer case | **Not established** for requests; master-data rows in a working register are effectively permanent by product design |
| inventory (R-723-19 lane 3) | stock movement rows — an immutable ledger by design | **No**, by design |
| notifications (R-723-19 lane 1) | one `Notification` row + `readAt` updates; observer reads update `readAt` | the row exists as a business record; the plan treats it as persistent |
| every code step | **nothing** | — |

**The direct consequence for approval:** an owner who authorises **code only** can have **17 of the 19 steps** — every step except R-723-07's live proof and R-723-19. An owner who wants zero durable writes can still have the entire wiring wave, the map repair, the semantic fixes, the commerce fan-out *code*, the BOM emission *code* and the read-state event *code*; what they cannot have is the evidence that lifts a row to `R1`. That trade-off is the owner's, and the plan states it in one place so it is not discovered halfway through a bundle.

---

## 8. Open owner decisions

**Fourteen of the 15 decisions are open; one has been recorded.** On `2026-10-28` the owner answered **D-722-5** (`OWNER_DECIDED — OPTION A`, §2.5, log in §2.17) — that entry records the decision and nothing more. This phase itself answered, implied and pre-empted **none** of them; no fix, schedule, window or run was requested; and no step was authorised by the recorded answer.

### 8.1 The decisions, in the order that unblocks the most

| order | decision | the exact answer needed | unblocks | class |
|---|---|---|---|---|
| 1 | **D-722-12** | "Authorise the four correspondence subscriptions — yes/no" | R-723-14 (the recommended rehearsal) and the process itself | TECHNICAL |
| 2 | **D-722-5** — **answered `2026-10-28`** (`OWNER_DECIDED — OPTION A`) | "The chip shows the true aggregate — yes/no" → **yes, the true aggregate** (the bell's number, not the ≤ 5-row window) | R-723-01 (the step itself still needs its own authorisation), the visible contradiction | PRODUCT |
| 3 | **D-722-4** | "Read-state hint allowed, actor-only audience — yes/no; is `inbox` included?" | R-723-03 (the largest single improvement) | PRODUCT + TECHNICAL |
| 4 | **D-722-2** | "Bounded aggregate **or** declared 10-row window; and must `GROUPS` refresh?" | R-723-02, both surfaces | PRODUCT |
| 5 | **D-722-3** | "Expose a reminders total — yes/no; delete the two dead entries — yes/no" | R-723-04, R-723-05 | PRODUCT |
| 6 | **D-722-6** | "Action centre subscribes — yes/no; focus resync — yes/no and with what threshold; delivery count observable — yes/no" | R-723-09, R-723-10, R-723-11 | PRODUCT + TECHNICAL |
| 7 | **D-722-7** | "Move the chat invalidation to `messaging` **or** accept the cost" | R-723-12, and the volume budget D-722-6 spends | PRODUCT |
| 8 | **D-722-1** | "Commerce emits — yes/no; `inbox` **or** a new `commerce` channel; does commerce stay inside «نیازمند اقدام»?" | R-723-07, R-723-08, two cockpit tiles | PRODUCT + TECHNICAL |
| 9 | **D-722-9** | "HR wiring — yes/no; is the HR organisation producer in scope — yes/no" | R-723-13 (9 rows) | PRODUCT |
| 10 | **D-722-10** | "BOM create/edit emits — yes/no; audience rule; may a live proof create a BOM?" | R-723-18, one cockpit tile | PRODUCT |
| 11 | **D-722-8** | "Archive emits a frame — yes/no" | R-723-06 | PRODUCT |
| 12 | **D-722-13 + D-722-14** (taken together) | "The freshness rule for reports and KPIs — which of the four options?" | R-723-16, R-723-17 (12 rows) | PRODUCT |
| 13 | **D-722-15** | three separate grants: cockpit wiring / evidence runs lane by lane / the announcements lane waits for A3 | R-723-17, R-723-19 | AUTHORIZATION |
| 14 | **D-722-11** | "May a run create a check-request document — yes/no; and the detail-page subscription — yes/no" | R-723-15, R-723-19 lane 6 | AUTHORIZATION |

Read as a single column: **order 1–6 unlocks five of the five bundles' first steps** (the correspondence rehearsal, B1, B2's core and B3's precondition), while everything after order 7 only unlocks work inside a bundle that is already startable. With **order 2 recorded on `2026-10-28`**, the still-unanswered decisions in that band are exactly **D-722-12, D-722-4, D-722-2, D-722-3, D-722-6** — the order of the rows themselves is unchanged, because recording an answer never re-ranks the questions that remain.

### 8.2 Questions this phase observed that are *not* among the 15

Recorded so they are not lost, and explicitly **not** proposed as new decisions in this phase — a phase that invents its own decision register would be doing exactly what its charter forbids.

| observation | why it is not one of the 15 | what it would need if the owner wants it |
|---|---|---|
| `C-722-013`'s 20-row page window («کار‌های من») | 7.22 scoped G-722-004 to the subscription; the ceiling was recorded inside the row's note, not as its own gap | a bounded server total for my-tasks — a contract change with its own design |
| the HR organisation producer (employee/position/organisation) | it is *inside* D-722-9 as an option, so it is asked there | nothing new — answered by D-722-9 |
| **multi-instance realtime** (a shared bus, or an explicit single-instance constraint) | no 7.22 gap covers it; 7.18A recorded the failure mode | a new, separately-numbered decision (e.g. `D-723-1`) **if** the owner wants it in scope; this phase does not register it |
| the 7.21 **A3** owner answers (the items in 7.21 §H.1) | a prerequisite from an earlier phase, not a 7.23 question | the answers themselves; until then the announcements lane cannot run |
| the "as of" control and refresh button (D-722-13 option d) | it is one option *inside* D-722-13 | a UI specification before it is written, so it stays a control and does not become a redesign |
| `C-722-001`'s `owner` field in the 7.22 JSON | a documentation inconsistency, not a product question | nothing — disclosed in §5.11 and left as found |
| per-figure enumeration of the repetitive strips (7.22 §4.4) | a granularity choice the audit disclosed, not a defect | a mechanical extension of the inventory if the owner wants a per-figure matrix |

### 8.3 A reply format that is enough to start

The owner can authorise bundle by bundle without reading §4 in full. This shape is sufficient:

```
D-722-12: yes
D-722-5:  yes        # RECORDED 2026-10-28 — Option A: the chip reads the real unread aggregate,
                     # the same one the bell uses (NOT the ≤5-row page window)
D-722-4:  yes, actor-only, inbox NOT included
D-722-2:  option (a) bounded aggregate + GROUPS must refresh
D-722-3:  expose the total = yes; delete both dead entries = yes
D-722-6:  action centre yes / focus resync yes with a 60s threshold / delivery count yes
D-722-7:  move to messaging
edit window: <date/time range, or "after hours">
test-run permission: yes
evidence runs: deferred | lane by lane (<list>) | declined
```

If an answer is "no", the plan needs nothing further: the corresponding step is dropped and its rows move to the *accepted* column with the reason recorded. A decision to live with a number is as legitimate as a decision to fix it, as long as it is written down.

---

## 9. Proposed next steps

The sequence is deliberately boring: **one authorisation → one bundle → one commit per step → one acceptance record → then the next.** No step starts on the strength of a previous step's approval.

| # | action | who | gate that must open first | side effects |
|---|---|---|---|---|
| 1 | Answer the **five** remaining gating decisions (D-722-12, 4, 2, 3, 6) using §8.3 — D-722-5 was recorded on `2026-10-28` and no longer needs an answer | owner | — | none |
| 1b | The question the owner attached to D-722-5 before authorising it: **is `R-723-01` really a client-only change, or does it need an API change?** | planner (read-only) | — | none — it is a code inspection, not a change. **Already performed while recording the decision**: answer **client-only** (one existing route, one existing helper, no contract change); the only thing left is the owner's rendering-cap sub-question (§2.5) |
| 2 | Grant an edit window + test-run permission for **one** bundle at a time (A1/A2-style, as 7.21 prepared) | owner | step 1 | an API reload inside the window, for API steps only |
| 3 | Execute **R-723-14** as the rehearsal: four subscriptions, four specs, one acceptance record | implementer | steps 1–2 (D-722-12) | client-only; no durable data |
| 4 | Execute bundle **B1** (R-723-01, R-723-02) | implementer | D-722-5 (**recorded** — the step still needs its own authorisation, §2.5), D-722-2 (**open**); a window for R-723-02 if option (a) | API reload if (a); no durable data |
| 5 | Execute bundle **B2** (R-723-03…06) — the read-state hint is the highest-value single change in the plan | implementer | D-722-4, D-722-3, D-722-8; a window | API reload; `AnnouncementReadState` rows only on the announcements half |
| 6 | Execute bundle **B3** (R-723-07, R-723-08) | implementer | D-722-1; a window | API reload; live proof (if taken) writes a commerce document |
| 7 | Execute bundle **B4** (R-723-09…12) | implementer | D-722-6, D-722-7 | client-only |
| 8 | Execute bundle **B5 code half** (R-723-13…18) | implementer | D-722-9, 10, 11, 13, 14, 15(wiring) | API reload for R-723-18 and any producer half |
| 9 | Decide the evidence question separately: defer, run lane by lane, or decline (R-723-19) | owner | D-722-11, D-722-15(c), and **A3** for the announcements lane | durable demo rows, per §7.3 |
| 10 | Re-classify the 7.22 inventory rows that gained an artifact or a spec — **only** with evidence, and only if the owner authorises editing that frozen artifact (or a successor file) | owner + implementer | steps 3–9 | a second evidence artifact, if the 7.22 JSON stays frozen |

**Two things this plan deliberately does not do, and will not do without a new instruction:**

1. **It does not start.** There is no "while we are here" step: no field renamed, no endpoint removed, no event deleted, no UI rearranged, no Wave 1/2/3 item taken up, no service touched. Phase 7.22 §11's waves were *proposals*; this report re-derives them as bundles with decisions attached, and that is the extent of the change.
2. **It does not treat a review of this document as an authorisation.** Reading the plan, agreeing with its analysis and approving a bundle are three different acts; only the third moves anything, and it must name the bundle.

**Stop condition for this phase:** the report is written, self-verified, and the working tree is unchanged apart from this one file (§10). The phase ends here and waits. **Amendment 1 (`2026-10-28`)** then recorded exactly one owner decision inside that same file (§10.6) and changed nothing else, so the phase stops again in the same state — with **14** decisions open instead of 15, and `R-723-01` carrying `PLANNED — NOT AUTHORIZED FOR IMPLEMENTATION`.

---

## 10. Side-effect audit — what did and did not happen

### 10.1 What this phase wrote

| | value |
|---|---|
| the only file written | `docs/reports/PHASE-7.23-REALTIME-REMEDIATION-PLAN.md` |
| size | at **content completion**: 131,102 B · 1,044 lines — re-measured at the phase's **final verification** (after the metadata rows below were reconciled): **131,917 B · 1,046 lines**. The ~815-byte difference *is* this table plus the note underneath it. **Amendment 1** (`2026-10-28`, §10.6) then measured the file at **144,209 B · 1,073 lines** immediately before its own record was written into it |
| sections | 10 `##` sections (§1–§10), **58 `###` subsections** (56 at content completion, plus §2.17 and §10.6 from Amendment 1, with the stop condition renumbered to §10.7), **19 `####` step blocks** (R-723-01…19), **15 decision subsections** (`D-722-1…15`), **72 `| C-722-0…` table rows** (69 matrix rows + 3 residual rows) |
| mtime | `2026-10-28T18:49:58Z` at content completion; `18:50:53Z` at final verification (`+03:30`: `22:19:58` / `22:20:53`) — both inside this phase, which began `18:34:49Z` |
| SHA-256 | the same two checkpoints: `A92268F2693BC8ACC2AC7702022A1AE8D0C479E8F0339E8B70A19FC0F07AA0C5`, then `8707B1D24A94E780E2CD66F8D75977EB3D60043A7FCC095929F8DD63240FFE3F`. Writing a *third* checkpoint here would move it again by exactly the bytes of that sentence. Amendment 1's checkpoint, taken before its own §10.6 table existed: `git hash-object` **`b1ff6b5838d6f02f937297135fbbdef969958d82`**, mtime `19:02:53Z` |
| declared placeholders | real `TODO` / `PLACEHOLDER` / `PENDING-DETAIL` / `TBD` markers in the body: **none**. The only occurrence of those strings in this file is *this row*, which names them in order to deny them |
| new JSON artifact | **none, by design** — the prompt permits one only if the plan cannot otherwise be stated honestly; the per-row data already lives in the validated 7.22 JSON, and duplicating it would create a second copy of the same facts that could drift. The one *new* mapping this phase produced (card → gap → step) is written inline in §5 so it remains reviewable in a single place |

**A self-reference note, because the table above records the artifact's own identity:** those four numbers were measured when the report's content was complete. Editing this table afterwards changes the hash and the mtime, and if the text length changes, the byte count as well — so the hash identifies the *content*, not the file's final instant, and it can never certify the file that contains it. The statements that carry the real evidential weight are the ones in §10.3, which do not self-reference: the porcelain count rose from **1024 to exactly 1025** with this single path added, the 263 modified and 4 deleted entries did not move, and no file under `apps/api/src` or `apps/web/src` has an mtime later than the phase baseline. Anyone re-verifying this phase should re-measure those, not the hash. **Amendment 1 (§10.6) followed exactly that discipline:** it re-ran the porcelain count, the two source-tree mtime checks and the 7.22 JSON validity check *after* its edit and recorded them beside the pre-edit values, instead of asserting that editing a report is harmless.

One write inside the file deserves disclosure: the §5.11 counts table was rewritten by a PowerShell line-block replacement (`WriteAllLines`, UTF-8 without BOM) after an initial count proved wrong (54 fix / 1 evidence-only / 14 accepted, not the earlier wording). That command touched **this report only** — no other path was passed to it — and the file's own history is therefore: created by the editor, appended by the editor, one line-block repair by PowerShell.

### 10.2 What was not touched

| surface | evidence | verdict |
|---|---|---|
| `apps/api/src` | **1,210 files**, files modified after the baseline (`18:34:49Z`) = **0**; newest mtime in the whole tree is `2026-10-28T15:40:30Z` (`schema.prisma`), i.e. ~3 hours **before** this phase started | untouched |
| `apps/web/src` | **608 files**, files modified after the baseline = **0**; newest mtime is `2026-10-27T20:40:12Z` (`CoreNotificationBell.tsx`), i.e. a day before | untouched |
| the 7.22 report | 90,469 B, mtime `2026-10-28T18:31:33Z` — **older than the baseline** | unchanged |
| the 7.22 inventory | 55,502 B, mtime `2026-10-28T18:30:25Z`, still **valid JSON** when re-parsed in this phase | unchanged, still valid |
| the 7.21 artifacts read here | report mtime `17:41:19Z`, inventory `17:40:49Z`, inventory still **valid JSON** | unchanged |
| database | no connection was opened, no query was issued, no migration or seed ran | untouched |
| HTTP | no request was made to any API route; no publish, no retry, no webhook | untouched |
| services / PM2 | no start, stop, restart or kill | untouched |
| identities | no user, role, permission or grant was created, changed or revoked | untouched |
| Git | `git status` (read), `git rev-parse` (read), `git stash list` (read). **No** add, commit, push, stash, reset, checkout, restore, clean or config change. HEAD is still `6ebdb4c`, branch still `ui-redesign`, stash list still empty | untouched |
| credentials | nothing was read from or printed out of any secret store; no token appears in this report | untouched |

### 10.3 Git baseline → final

| | baseline (`18:34:49Z`, phase start) | final (`18:49:04Z`) | delta |
|---|---|---|---|
| branch | `ui-redesign` | `ui-redesign` | — |
| HEAD | `6ebdb4c` | `6ebdb4c` | — |
| `git status --porcelain` entries | **1024** | **1025** | **+1** |
| staged | 0 | 0 | — |
| modified (` M`) | 263 | **263** | **0** |
| deleted (` D`) | 4 | **4** | **0** |
| untracked (`??`) | 757 | 758 | +1 |
| stashes | 0 | 0 | — |

The single new entry is exactly `?? docs/reports/PHASE-7.23-REALTIME-REMEDIATION-PLAN.md` — no other path was added. **The unchanged 263 modified / 4 deleted entries are the proof that no tracked file in this working tree was edited by this phase**: had any `apps/*/src` file been touched, those counts would have moved. The pre-existing work in progress (which belongs to earlier phases and to the owner) was neither produced, touched, reverted nor hidden here.

The report is untracked, as is the whole `docs/evidence/` tree from the previous phase — nothing was staged or committed, per the charter.

### 10.4 Environment observations worth recording for whoever reads this plan

1. **There is a second worktree that does *not* contain these artifacts:** `C:\Users\ramza\.cline\worktrees\1f416\Ariya-Dev` is a `git worktree` of the same repository (`git dir` = `E:/Ariya-Dev/.git/worktrees/Ariya-Dev5`) but it is checked out on branch **`cline/1f416`** at the same commit, and the Phase 7.22 report and its inventory **do not exist there** (`Test-Path` = False for both). Anyone reading this phase's outputs must read them from `E:\Ariya-Dev`, or they will conclude the previous phase never ran.
2. **All commands in this phase were read-only**, with three exceptions that are all disclosed above: the editor writes that created and appended this report, and the single PowerShell line-block repair of the report's own §5.11 table. Inspection commands were `git status/rev-parse/stash list`, `Get-ChildItem`/`Get-FileHash`/`Test-Path`, `Get-Item`, `Get-Content`/`Select-String`, and two `ConvertFrom-Json` parses. No command was run with a side effect outside this repository's report file.
3. **Timestamps:** the phase's true baseline in UTC was `2026-10-28T18:34:49Z` (`22:04:49+03:30`) and the final capture `18:49:04Z` — a window of about **14 minutes**. The mtime comparisons in §10.2 use the UTC baseline, not the local clock, so a timezone mistake cannot have loosened them.

### 10.5 The phase's own completion criteria, checked one by one

| the prompt's criterion | where it is satisfied | checked how |
|---|---|---|
| every one of the 15 decisions is matched to the original text | §2 quotes each decision **verbatim** from 7.22 §12, with the question reproduced as written | all 15 headers present (`D-722-1`…`D-722-15`, 216 decision id mentions in the file); no decision invented, merged, renamed, split or dropped |
| all 69 items are connected to a gap, a "no fix needed" state, or an unknown state | §5.1–§5.10 lists all 69 ids once each; §5.11 totals **54 fix + 1 evidence-only + 14 accepted = 69** | the ids were enumerated from the validated 7.22 JSON by a read-only command, then grouped; the tables contain 72 `| C-722-0…` rows (69 in the matrices + 3 in the residual table) |
| priorities are set by evidence and risk | §1 (ranking by the 7.22 eight criteria), §4.20 (ordering argument, including the rejected alternative), §7.1 (risks with their controls) | the ordering argument is explicit; where this phase proposes a *different* sequence it says why and marks the change as additive, not a reprioritisation |
| no change to source, tests, DB or service lifecycle | §10.2 | 0 files newer than the baseline under `apps/api/src` (1,210 files) and `apps/web/src` (608 files); 0 staged, 263 modified unchanged; no DB/HTTP/service action |
| the final Git state and the delta versus the baseline are reported | §10.3 | 1024 → 1025, delta **+1 file**, and the new entry is named |
| a Persian summary with the report path, the first priorities and the owner decisions is delivered at the end | the session response, not this file | language convention: every report in this estate is English, so the mandated summary is delivered in the response and not duplicated here (§15 of 7.22 set the same precedent in reverse) |
| **(Amendment 1)** an owner decision may be *recorded* without authorising anything and without touching anything but this report | §2.5, §2.17, §10.6 | porcelain 1,025 → 1,025 with the same single entry, `HEAD`/branch unchanged, 0 files newer under both source trees, 7.21/7.22 not edited, no test/build/run — re-verified *after* the edit, not assumed |

### 10.6 Amendment 1 — recording owner decision D-722-5 (documentation only)

The report was closed, then re-opened exactly once — `2026-10-28` — to enter one owner answer into the register. The instruction that authorised it was explicitly documentation-only: *record the decision and plan; change no code and no data.* This subsection is the side-effect audit of that amendment, in the same form as §10.1–§10.3.

**What changed, in full:** §2.5 (the decision block), a new §2.17 (the decision log), the §2 preamble's format note, one cell in §3.2's step→decision table, the §4 preamble line, the `R-723-01` step block, a note in §5.11, the §6.2 ceiling note, §8/§8.1/§8.3, §9 (a new pre-authorisation row, two amended rows, the stop line) and §5's banner. **All of it inside this one file.**

| item | before the amendment | after it |
|---|---|---|
| files written by Phase 7.23 | 1 — `docs/reports/PHASE-7.23-REALTIME-REMEDIATION-PLAN.md` | **1 — the same file.** No new report, no JSON artifact, no evidence file |
| this report | 132,653 B · 1,046 lines · mtime `18:52:02Z` · blob `588cb9348be418a6e3c8c75cb016fca13b9744e9` | **144,209 B · 1,073 lines · mtime `19:02:53Z` · blob `b1ff6b5838d6f02f937297135fbbdef969958d82`** — measured immediately before this table was written, so the table itself adds its own few kilobytes. As §10.1 says, a file cannot certify its own final byte count; re-measure rather than trust a number printed inside it |
| `git status --porcelain` | 1,025 entries: 263 modified, 4 deleted, 758 untracked, 0 staged, 0 stashed | **1,025 — 263 / 4 / 758 / 0 / 0: identical.** The count does not move because the one path was already untracked; no git object was created by the amendment |
| the single Phase 7.23 entry | `?? docs/reports/PHASE-7.23-REALTIME-REMEDIATION-PLAN.md` | **the same path, still the only one** |
| `HEAD` / branch | `6ebdb4cab95fe757caa791705449156e3ca13481` on `ui-redesign` | **unchanged** — no stage, commit, push, stash, reset, checkout or cleanup |
| `apps/api/src` · `apps/web/src` | 0 files newer than the phase baseline `18:34:49Z` | **0 files newer**, re-checked after the amendment. The six source files this amendment *read* (`CoreDashboardWidgets.tsx`, `CoreCommunicationsCenter.tsx`, `CoreNotificationBell.tsx`, `notifications-api.ts`, `notification.controller.ts`, `notification.service.ts`) carry mtimes from `2026-10-14` to `2026-10-27` — all **before** the phase began, i.e. they were read, not written |
| the 7.21 / 7.22 reports and both inventories | frozen, read-only inputs | **not edited** (§10.2 holds); the 7.22 JSON was re-parsed and is still valid |
| database · HTTP · services | untouched | untouched — no connection, query, migration, seed, publish, request, PM2 or service-lifecycle action |
| tests · builds · specs | none run | **none run.** Every claim in the decision block of §2.5 rests on *reading* code, and the spec this step would need was **not** written; where an assumption could not be established by reading, it is listed in §2.5 as a hypothesis, not a fact |

**What this amendment deliberately did not do:** it did not start `R-723-01`, did not open bundle B1, did not write the unit spec, did not run any suite, did not touch the 7.22 inventory it cites, and did not decide the rendering-cap sub-question of §2.5 on the owner's behalf. **A recorded decision is a fact about the owner's intent; it is not a permission.**

### 10.7 Stop condition

This phase ends here. It produced exactly one artifact, analysed it into 15 decisions, 18 gaps, 19 steps and 5 bundles, and wrote down what each step would cost. **No bundle was started, no Wave was entered, no code, schema, test, endpoint, event, subscription or configuration was touched, and no live run was performed or scheduled.**

Per the charter: *"پس از ساخت گزارش متوقف شو و منتظر تأیید صریح مالک بمان. هیچ اصلاحی را آغاز نکن."* — stop after the report and wait for explicit owner confirmation; begin no remediation. That is the state this document leaves the work in, and the next action belongs to the owner (the reply template in §8.3 is the shortest path).

**Amendment 1 and this stop condition.** The phase was re-opened once, after closing, in documentation-only scope, to record one owner decision (§10.6) — and it stops again here. Exactly one thing in the wait state moved: **15 open decisions became 14 open and 1 recorded**, with `R-723-01` renamed from "gated by D-722-5" to `PLANNED — NOT AUTHORIZED FOR IMPLEMENTATION`. Every authorisation in §8 is still unopened, the Phase 7.21 **A3** gate is still closed, and the reply template of §8.3 is still the shortest path. **Implementing `R-723-01` — or starting any other step, endpoint, event, subscription change or live run — requires a separate, explicit authorisation that names it.**

*— end of report —*
