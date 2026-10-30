# Phase 7.16.2 — Realtime consumer-test closure (executes the 7.16 §5 small-test plan, tests only)

**Workspace:** `E:\Ariya-Dev` · **Branch:** `ui-redesign` · **HEAD:** `6ebdb4c` (unchanged by this phase)
**Authority for scope:** `docs/reports/PHASE-7.16-REALTIME-ACCEPTANCE-CLOSURE.md` §5, read here as the
*only* work list. Nothing outside that table was added.

**One-line verdict.** Row 2 of that plan — the four consumer-leg specs it names — is now written and
green (4 files, **19 cases**), falsified by removing each component's realtime dep (16 of 19 cases fail),
and restored exactly. Row 3 (two API-side publisher assertions) is **not executed**, because its target
lives inside `apps/api/src`, which this phase's guardrails forbid editing; its exact content is recorded
below so an authorized phase can run it without re-deriving anything. Rows 4–5 are live/browser work and
are out of scope. **No module is promoted to `LIVE ACCEPTED`.**

## 0. What this phase did, and what it deliberately did not do

| done | not done |
| --- | --- |
| Added 4 jsdom consumer-leg specs (19 cases) under `apps\web\src\components\**\__tests__\*.realtime.spec.tsx` | Edited `apps\api\src`, schema, migrations, database rows, runtime configuration or relay state |
| Ran only those 4 specs, plus their 4 sibling suites in the same invocation (interference check) | Ran the full web suite, any e2e spec, any browser run, or a live harness |
| Temporarily removed 6 realtime-dependency entries and restored them byte-for-byte (falsification) | Restarted any service or addressed the shared API |
| Re-verified that row 3's targets are outside this phase's allowed edit surface | Repeated the 7.16 reconciliation, or re-run any previously passing suite for its own sake |
| Wrote this report | Interfered with the 7.15 scheduled collection, or touched any of its 9 events |

## 1. Scope resolution: the 7.16 §5 table, row by row

§5 is a five-row table and its preamble is explicit: *"Items 1–4 are **new** tests, not reruns; item 5 is
one step added to an existing harness. No broad suite, and **no rerun of any passing test**."*
Disposition of every row, so nothing is left ambiguous:

| row | work named in §5 | disposition in 7.16.2 |
| --- | --- | --- |
| 1 | subscribe `CoreNotificationsView` to `'notifications'` + one spec | **Already closed by 7.16.1** (4-hunk source fix + a 6-case spec, 21/21 tests). Not repeated here. |
| 2 | consumer-leg specs (jsdom, real provider): `CheckRequestListView`, `InventoryStockView` (representative), `BlogListView`, `CoreNotificationBell` | **Executed here — this is the whole automated scope of this phase** (§2, §3, §4). |
| 3 | "one assertion added to `notification.service.spec.ts` … plus the same for `announcement.service.spec.ts`" | **Not executed — outside this phase's allowed edit surface.** Both targets are inside `apps\api\src` (`notifications\`, `announcements\`), which the guardrails name first: *do not edit `apps/api/src`*. Content recorded in §1.1. |
| 4 | live harnesses (check-request, inventory, chat transport), reusing the `p76` recipe | **Not executed** — needs a browser/live run; excluded by the guardrails and by the 7.15 window. |
| 5 | extend `p76-attendance-realtime-live-e2e.mjs` by one `clockOut` step | **Not executed** — live harness work, same reason. |

### 1.1 Row 3, recorded so it can be executed later without re-derivation

Re-verified this phase (read-only search): the literals `'notification.created'` and
`'announcement.published'` appear **only** in their own publishers and in no spec anywhere in
`apps\api\src` — `notification.service.ts:257` and `announcement.service.ts:201`. The two assertions to
add, exactly as §5 words them:

* `notification.service.spec.ts` — the created notification publishes `notification.created` to
  `[user.id]` (exactly the recipient, never a tenant-wide audience), payload
  `{ id, type, title, sourceType, sourceId, createdAt }`, **after** the row is committed — so a create
  that throws publishes nothing, and an unbound (optional) registry publishes nothing.
* `announcement.service.spec.ts` — `announcement.published` goes to the resolved audience
  (`ALL` → tenant users, `USERS` → explicit recipients, `GROUPS` → nobody by design), payload
  `{ id, title, publishedAt }`, and an empty audience ⇒ **silent** (no publish).

**Why it is deferred rather than done:** a test file inside `apps/api/src` is still `apps/api/src`. The
guardrail is not satisfied by "it is only a spec". This is a deliberate, documented boundary, not an
oversight — the same discipline that made 7.16.1 wait for explicit approval before touching product
source.

## 2. The four new consumer-leg specs

Each file defines its own `FakeWebSocket` (the same fake transport the existing realtime specs drive),
mounts the **real** view inside the **real** `RealtimeProvider`, opens the socket, and only then takes
its baselines — because socket OPEN bumps every channel once (the reconnect-resync contract,
`RealtimeProvider.tsx:209-215`). No component is stubbed; only the network layer is mocked, exactly as
each view's own pre-existing spec already did.

| spec (new) | proves | surface | frame used | 7.16 row | lines | cases |
| --- | --- | --- | --- | --- | --- | --- |
| `components\financial\__tests__\CheckRequestListView.realtime.spec.tsx` | consumer leg | financial check-request register | `request.status_changed` → `inbox` | row 5 | 307 | 6 |
| `components\inventory\__tests__\InventoryStockView.realtime.spec.tsx` | consumer leg | inventory stock register (the plan's named **representative** of the seven `'shared'` inventory views) | `inventory.changed` → `shared` | row 6 | 310 | 4 |
| `components\admin\__tests__\BlogListView.realtime.spec.tsx` | consumer leg | admin blog **list** (the half with 0 realtime refs — 7.16 §4 item 7) | `cms.changed` → `shared` | row 10 | 258 | 5 |
| `components\core\__tests__\CoreNotificationBell.realtime.spec.tsx` | consumer leg | header bell + unread badge | `notification.created` → `notifications` | row 10 (bell) | 256 | 4 |

**The frames are the real ones, not invented shapes.** Each payload mirrors its publisher:

| event | publisher | payload used in the spec |
| --- | --- | --- |
| `request.status_changed` | `check-request.service.ts:652,740,831,894,950,1004,1062` | `{ id, kind: 'check-request', status }` |
| `inventory.changed` | `modules\inventory\inventory-realtime.ts:43` | `{ entity, id }`, `entity ∈ 'stock' \| 'item' \| 'warehouse' \| 'count' \| 'transfer'` |
| `cms.changed` | `modules\cms\cms-realtime.ts:47` | `{ resource, id }` |
| `notification.created` | `notifications\notification.service.ts:257` | `{ id, type, title, sourceType, sourceId, createdAt }` |

This matters for the duplicate-frame cases: the provider's replay key is `event:id[:kind|status]`
(`RealtimeProvider.tsx:100-108`), so `request.status_changed` keys include the **transition** while the
other three key on the row alone. The specs assert those two different behaviours instead of one guessed
one.

## 3. The 19 cases, and the dimension each one closes

The phase procedure named four dimensions — event→refetch, visible state update, permission-aware
behaviour, duplicate frames — plus a cross-channel negative. Coverage:

| dimension | check-request | inventory stock | blog list | bell |
| --- | --- | --- | --- | --- |
| event → re-read of the view's own authorized endpoint | yes | yes | yes | yes |
| visible state update on screen | status badge `0 → 2`; row title | `onHand` `۲۴ → ۲۵`; KPI strip; reconciliation banner | new row title | badge absent → `3`; announced label |
| window preserved (no reset/remount) | status filter; numeric page | warehouse filter; page | status view; cursor page | n/a (count takes no args) |
| permission-aware | no read without `financial.check.read`; 403 keeps forbidden | no read without `inventory.read` | 403 keeps forbidden | channel isolation (below) |
| duplicate frame | replay deduped; a **second transition** is a new fact | replay deduped; new row id is a new fact | replay deduped; new row id is a new fact | replay deduped; new notification is a new fact |
| foreign-channel negative | — (its dedupe case covers the replay key) | `notification.created` must not re-read | `request.status_changed` must not re-read | `announcement.published` + `cms.changed` must not re-read |

Case titles as reported by jest (`--json`), so the report and the run agree verbatim:

**`CheckRequestListView.realtime.spec.tsx`** — 6 cases
1. re-reads the SAME window and paints the new state the frame only hinted at
2. keeps the applied status filter while re-reading through it
3. re-reads the CURRENT page window instead of resetting to page one
4. turns no frame into a read without `financial.check.read`
5. dedupes a replayed frame — a second transition on the same row is a new fact
6. a 403 keeps the forbidden surface — a frame can never render a row

**`InventoryStockView.realtime.spec.tsx`** — 4 cases
1. re-reads its own authorized reads on a frame and repaints the new quantity
2. keeps the selected warehouse filter while re-reading through it
3. turns no frame into a read without `inventory.read`
4. dedupes a replay, ignores foreign channels, and reads again for a new row

**`BlogListView.realtime.spec.tsx`** — 5 cases
1. re-reads the same status view and paints the row the frame only hinted at
2. keeps the selected status view while re-reading through it
3. keeps the CURRENT cursor page instead of resetting to page one
4. dedupes a replay, ignores foreign channels, and reads again for a new row
5. a 403 keeps the forbidden surface — a frame can never render a row

**`CoreNotificationBell.realtime.spec.tsx`** — 4 cases
1. re-reads the count endpoint and repaints the badge the frame only hinted at
2. ignores events that target other channels — correct-channel proof
3. dedupes a replayed frame — a new notification is a new fact
4. **PINNED:** an open panel refreshes the badge but keeps the list read at open time (§6)

## 4. Commands run, and their exit codes

All from `apps\web`, using the hoisted binaries (`npx` is blocked on this host by the PowerShell
execution policy, exactly as the 7.16.1 report notes). `<NEW>` = the four new spec paths; `<SIB>` = the
four pre-existing sibling specs (`CheckRequestListView.spec.tsx`, `InventoryStockView.spec.tsx`,
`BlogListView.spec.tsx`, `CoreNotificationBell.spec.tsx`).

| # | command | exit | result |
| --- | --- | --- | --- |
| 1 | `node ../../node_modules/jest/bin/jest.js <NEW> <SIB> --ci` | **0** | Suites **8/8 passed**, Tests **76/76 passed** (19 new + 57 pre-existing) |
| 2 | `node ../../node_modules/jest/bin/jest.js <NEW> --ci --json --outputFile=…` | **0** | `numTotalTests 19, numPassedTests 19, numFailedTests 0, success true` |
| 3 | `node ../../node_modules/typescript/bin/tsc --noEmit` | **0** | no diagnostics |
| 4 | `node ../../node_modules/eslint/bin/eslint.js <NEW>` | **0** | no findings |
| 5 | `node ../../node_modules/eslint/bin/eslint.js <the 4 temporarily-edited components>` | **0** | no findings — proves the restores left them clean, including no unused-`sharedVersion`-style residue |
| 6 | falsification: `node ../../node_modules/jest/bin/jest.js <NEW> --ci` with the deps removed | **1** | Tests **16 failed, 3 passed, 19 total** (§5) |

Run 1 includes the four sibling suites deliberately: this phase temporarily edited those four components
(and restored them), so "the pre-existing coverage still passes afterwards" is a regression check made
necessary by this phase's own actions — not a re-run for its own sake. The pre-existing
`InventoryStockView.spec.tsx` also emits its usual `act(...)` warnings; those are pre-existing noise (7
of them in that file alone), and the new `InventoryStockView.realtime.spec.tsx` emits none.

**Not run, on purpose:** the full web suite, any API/e2e suite, any live harness, any browser session, any
service restart.

## 5. Falsification: remove the dep, watch it fail

The claim each spec makes is *"this frame causes this re-read"*. To show the claim is load-bearing rather
than incidental, the realtime dependency was removed from the four components' effect arrays, the four
specs were re-run, and the edits were then reverted exactly.

| component (file:line of the dep array) | dep removed | expected to break | measured |
| --- | --- | --- | --- |
| `financial\CheckRequestListView.tsx:119` | `inboxVersion` | every re-read case | **5 failed / 1 passed** |
| `inventory\InventoryStockView.tsx:205` and `:228` | `sharedVersion` (balances + KPI-strip reads) | balance/overview re-reads | **3 failed / 1 passed** |
| `admin\BlogListView.tsx:124` | `sharedVersion` | every re-read case | **5 failed / 0 passed** |
| `core\CoreNotificationBell.tsx:98` | `realtimeVersion` | badge, dedupe, pinned | **3 failed / 1 passed** |

**The three survivors are not weakness — they are the mirror image of the claim.** They are the cases
that assert *absence* of a read: the bell's channel-isolation case, `InventoryStockView`'s
"no read without `inventory.read`", and `CheckRequestListView`'s "no read without
`financial.check.read`". Removing a dependency cannot *create* a read, so a test that requires none must
stay green; its job is to fail the other way — if a future change ever made a frame produce a read for a
viewer without the grant, or for a channel the component does not own. `BlogListView` has no
absence-only case (its 403 case still requires the re-read), which is why it failed 5/5. Recorded as
measured, not as hoped.

**Restore verification.** All six temporary edits were reverted; a repo-wide search for the marker used
during falsification returns **5 hits, all inside spec doc comments** (the four new specs plus
`CoreNotificationsView.realtime.spec.tsx`), i.e. **zero in product source**. The four arrays print their
original text at their original line numbers (`L119 inboxVersion,`; `L205`/`L228`/`L252` with
`sharedVersion]`; `L124`; `L98`), jest re-runs 19/19 green (exit 0), and eslint exits 0 on all four
components (row 5 above).

## 6. One behaviour pinned, not fixed: the open panel of the bell

Writing the bell's consumer spec surfaced a **new** observation that is not in 7.16's findings: the badge
effect depends on the realtime version (`CoreNotificationBell.tsx:98`) but the **panel list** effect does
not (`:129`, deps `[open, reloadToken]`). So a `notification.created` frame arriving while the panel is
open moves the badge and announces the new count, while the visible list keeps exactly what the open-time
read returned.

* It is **pinned by a test** (bell case 4, titled `PINNED: …`) rather than left to be discovered later —
  the same idiom 7.16 §5 row 12 prescribed for `HrLeaveView` ("the smallest step: one spec asserting
  **no** read happens on a frame, so the exception is pinned rather than assumed").
* It is **not fixed here.** The one-line fix is adding `realtimeVersion` to those deps — a product change,
  and this phase's scope is tests only. It therefore needs the same explicit approval the notifications
  page required (granted in 7.16.1) before it is made.
* **Impact, stated plainly:** a header badge that is correct and a panel list that is stale until the user
  closes and reopens the panel. No permission edge, no leak, no data loss: the list is re-read on open
  and on the retry path, and the count is never the source of a row.

## 7. Live-browser evidence gaps that remain

This phase closes the **automated consumer leg only**. Nothing here produces an **E1** artifact (a live
run with a persisted verdict), so the live dimension of every one of these surfaces is untouched:

| surface | automated (E3 consumer + E4 producer) | live (E1) | what would close the live half |
| --- | --- | --- | --- |
| check-request register | consumer leg now proven; `check-request-fanout.spec.ts` proves the producer | ✗ | 7.16 §5 row 4: one harness (requester + approver + unauthorized control) |
| inventory stock | consumer leg now proven; `inventory-realtime.spec.ts` proves the producer | ✗ | 7.16 §5 row 4: one harness (holder + control), representative of the seven views |
| admin blog list | consumer leg now proven; `cms.changed` covered inside `inventory-realtime.spec.ts`; `BlogEditForm.realtime.spec.tsx` covers the edit half | ✗ | not named as its own harness in §5 |
| header bell / notifications | consumer leg now proven; row 3's producer assertion still missing | ✗ | not named as its own harness in §5 (the notifications **page** was fixed in 7.16.1, also unproven live) |
| HR attendance `clockOut` residual rule | producer rule proven (`attendance-fanout.spec.ts`) | ✗ | 7.16 §5 row 5: **one** `clockOut` step on the existing `p76` harness |

**Consequence — the same discipline 7.16.1 used:** component-level proof must not be recorded as live
acceptance. These four surfaces move from **✗ (no coverage of any class)** to **◐ (automated consumer
leg)**; they do **not** move to `LIVE ACCEPTED`. `HrLeaveView` (organization tab, 7.16 row 12) remains an
undecided product question — this phase did not touch it.

## 8. Guardrail compliance and isolation facts

| guardrail | evidence |
| --- | --- |
| No edit to `apps\api\src`, schema, migrations, database rows, runtime config or relay state | Newest `LastWriteTime` under `apps\api\src` is `2026-10-27 21:27:09` (generated Prisma clients), while this phase's activity window is `23:0x–23:59` local. The only written paths this phase are the four new spec files and this report. |
| No service restart, no browser run, no call to the shared API | Every command was `jest`, `tsc`, `eslint`, or a read-only `git`/`Get-ChildItem`/`Select-String` inspection. The provider's socket is a fake class bound to `globalThis.WebSocket` inside jsdom; no real network call is made. |
| No interference with the Phase 7.15 scheduled collection | Its schedule and its 9 events were never read, resumed, paused or run; its next run stays `2026-10-28T16:15:00Z`. No relay was activated. |
| Preserve all existing WIP; no stage/commit/push/stash/reset/checkout | HEAD is still `6ebdb4c`; `0` staged; `0` stashes; no branch operation. Untracked entries: 831 at 7.16's observation instant → **910** at phase end (the delta is prior-phase artifacts + this phase's 4 specs + this report; the 15 temporary log/JSON files this phase created at the repo root were deleted before the final count). |
| No secrets or tokens exposed | The only credential-like string in the new specs is the literal `'token'` returned by the **mocked** `@/lib/auth-api`; no real token, header or connection string appears anywhere in this report or the specs. |
| No rerun of a passing suite "just because" | The only pre-existing suites executed are the four siblings of the components this phase temporarily edited (§4, run 1), for regression after the falsification restores. |

## 9. Status summary

| surface | consumer leg before 7.16.2 | after 7.16.2 | live | notes |
| --- | --- | --- | --- | --- |
| financial check-request register (7.16 row 5) | ✗ none | ◐ 6 cases | ✗ | producer already E4-proven |
| inventory stock register (7.16 row 6) | ✗ none | ◐ 4 cases | ✗ | representative of the seven `'shared'` views |
| admin blog list (7.16 row 10) | ✗ none (list half) | ◐ 5 cases | ✗ | edit-form half was already proven |
| header bell / unread badge (7.16 row 10) | ✗ none | ◐ 4 cases | ✗ | 1 case is a pinned exception (§6) |
| notifications page (`CoreNotificationsView`) | ◐ from 7.16.1 | ◐ unchanged | ✗ | source fix happened in 7.16.1; not re-tested here |
| core-plane publishers (7.16 row 7 / row 9 gap) | ✗ none | ✗ **unchanged** | n/a | §1.1 / row 3: needs an authorized API-side phase |
| audit plane (7.17) and deployment shape (7.18) | — | — | — | untouched; no conclusion offered |

**Declared:** the 7.16 §5 row-2 small-test set is complete and green; four surfaces that had no consumer
coverage of any class now have a falsified, permission-aware, duplicate-aware consumer proof.

**Not declared:** any `LIVE ACCEPTED` promotion (the count of live-accepted modules is unchanged: the
same four as 7.16 — HR attendance, HR mission, production BOM change, commerce purchase); any platform-wide
realtime acceptance; any conclusion about the audit plane, multi-instance behaviour, cross-tenant
behaviour or load; any change to the 7.16/7.8 matrices themselves (both are left byte-unchanged — this
document is the delta).

## 10. Handoff

In the order the plan already set:

1. **7.15 (scheduled)** — next run `2026-10-28T16:15:00Z`; inspect each of the 9 events and, if one is
   still `pending`, look at that one only. Nothing in this phase touched it.
2. **Row 3 of the 7.16 §5 plan** — the two publisher assertions in §1.1 of this report. They need a phase
   that is allowed to edit `apps/api/src` (or an explicit exemption). They are the last automated gap in
   the notification/announcement consumer story.
3. **Row 4 / row 5** — the live harnesses (check-request, inventory, and the one `clockOut` step on the
   existing `p76` harness). These are the only remaining path to `LIVE ACCEPTED` for the surfaces above.
4. **The pinned bell gap** (§6) — a one-line product decision, whenever it is authorized.
5. **Then 7.17** (durable audit-consumer path, designed to bound both message loss and retry storms) and
   **7.18** (single- vs multi-instance deployment shape, then real performance/distribution limits).

**Stop condition met:** the explicitly listed small-test plan is complete for everything this phase is
allowed to touch. No tests were added for unrelated modules, and no part of the 7.16 reconciliation was
repeated.

