# Phase 7.16.3 — the bell's open panel now follows the live channel (one defect, one fix)

**Date:** 2026-10-28 (phase window `00:07:20`–`00:1x` local; the 7.16.2 report was written minutes earlier)
**Workspace:** `E:\Ariya-Dev\` · **Branch:** `ui-redesign` (unchanged) · **Baseline commit:** `6ebdb4c`
**Input:** the finding Phase 7.16.2 pinned by test and deliberately did not fix —
`docs/reports/PHASE-7.16.2-REALTIME-CONSUMER-TEST-CLOSURE.md` §6.

---

## 0. What was wrong, and what this phase did

Exact defect (7.16.2 §6): in `CoreNotificationBell`, the **badge** effect depended on the `notifications`
realtime version but the **panel list** effect did not, so a `notification.created` frame arriving while
the panel was open moved the count and left the visible list at whatever the open-time read returned. The
user could see a badge of 5 over a list that still showed the row from before.

This phase:

* **Fixed it** with a two-hunk frontend change — `realtimeVersion` is now a dependency of the list effect
  (`CoreNotificationBell.tsx:137`), so one frame re-reads both halves of the bell through the same
  authorized endpoints and the open panel repaints in place (§2).
* **Inverted the pinned test into positive assertions** and added two more, so the old gap cannot return
  silently: the bell's realtime spec went from 4 cases (one of them a pinned exception) to **6 cases, 0
  pinned** (§3).
* **Falsified the fix**: removing the new dependency makes exactly the three refresh cases fail (§5).
* **Proved isolation before editing**, with a process-and-artifact snapshot rather than an argument alone
  (§6).
* **Touched nothing else** — no API source, no schema, no database row, no relay, no service start, no
  change to the Phase 7.15 schedule, no change to the 7.16/7.8 acceptance matrices (§7).

Deliverable: this file. Test-only/component-only evidence; **no `LIVE ACCEPTED` status changed** (§8).

---

## 1. The finding was re-confirmed against the source before any edit

The plan allowed the patch **only if the source still matched the pinned finding**. It did, exactly:

| fact 7.16.2 recorded | re-read this phase at `00:07` | verdict |
| --- | --- | --- |
| badge effect carries the version dep at `:98` | `}, [refreshCount, realtimeVersion]);` at `:98` | matches |
| list effect does **not**, deps `[open, reloadToken]` at `:129` | `}, [open, reloadToken]);` at `:129` | matches |
| the fix is "adding `realtimeVersion` to those deps" | same | applied |

`realtimeVersion` was already in scope (`CoreNotificationBell.tsx:89`,
`useRealtimeVersion('notifications')`) — the fix adds a dependency, **not** a hook, a subscription or a
state setter, which is what keeps it inside this phase's "smallest frontend-only change" budget.

Headroom check done before editing, because the same file could not be patched blindly:
`git diff --stat` shows this file as **24 insertions / 3 deletions vs `6ebdb4c`**, but only **2 of those
8 hunks are this phase's** (§2). The rest is **pre-existing uncommitted WIP that this phase preserved**
(`HEAD` has no `useRealtimeVersion` import at all — it is a `release:` commit from 2026-10-13, so every
realtime hunk in the working tree predates this phase). One consequence worth knowing: an external
"snapshot PRE SESSION 7.16.2" copy was referenced by 7.16.2, but that path is **not reachable from this
session** (`C:\Users\Administrator\Desktop\…` does not exist for this user), so the pre-edit state is
evidenced by the recorded reads above and by `HEAD` rather than by that copy.

---

## 2. The exact source change

File: `apps\web\src\components\core\CoreNotificationBell.tsx` (tracked; it was already `M` before this
phase — see §1).

**Hunk A — the dependency (the entire behavioural change, one word):**

```diff
@@ -120 +137 @@ export function CoreNotificationBell() {
-  }, [open, reloadToken]);
+  }, [open, reloadToken, realtimeVersion]);
```

**Hunk B — the comment that explains hunk A and the flag decision (8 lines, comment only):**

```diff
@@ -92,0 +102,8 @@ export function CoreNotificationBell() {
+  //
+  // Phase 7.16.3: `realtimeVersion` is a dependency too, so a
+  // `notification.created` frame re-reads the list of an ALREADY-OPEN panel and
+  // swaps the rows in place. The frame-driven re-run deliberately does NOT
+  // re-arm `isLoading`: that would flash a spinner over rows the user is
+  // reading, and re-arming from an effect body is what
+  // `react-hooks/set-state-in-effect` forbids. The settle callback below swaps
+  // the rows when the authorized read lands.
```

**This phase's footprint, measured with `-U0`.** Two hunks, `+9 / -1` lines. The other six hunks in
`git diff` are pre-existing WIP: the `useRealtimeVersion` import (`+1` at `:22`), `seenCount` state (`+6`
at `:50`), `const realtimeVersion` (`+2` at `:89`), the **badge** deps line (`-1/+1` at `:98`),
`setSeenCount` (`+1` at `:203`), and the bell shake class (`-1/+3` at `:213`). `24 = 9 + 15` and
`3 = 1 + 2` reconcile exactly, so nothing outside hunks A and B was written by this phase.

**Why a dependency, and not "re-arm the read":** the alternative (calling the panel's `reload()` from an
effect when the version changes) would set `isLoading`/`error` **synchronously inside an effect body**,
which the repo's configured `react-hooks/set-state-in-effect` rule forbids — the file says as much about
its own design at `:62-64` ("Re-arms loading/cleared in the panel-open handler and the retry button (same
commit as the token bump), so the panel effect needs no in-effect setter resets"). A dependency bump is
the idiom this codebase already uses for exactly this job: `BlogListView.tsx:124`
(`[view, currentCursor, reloadToken, sharedVersion]`), `CoreAnnouncements.tsx:190`,
`CoreDashboardWidgets.tsx`, and `CoreNotificationsView` after 7.16.1.

**Behaviour the change has, by construction:**

| aspect | before | after |
| --- | --- | --- |
| frame while the panel is **closed** | nothing visible | unchanged: the effect returns early (`if (!open) return;`), so no wasted read |
| frame while the panel is **open** | badge moved, list stale | one re-read of `listNotifications({ limit: 8 })`, rows swap in place |
| spinner on the refresh | n/a | **none** — `isLoading` is not re-armed, so the panel never flashes its loading block over rows the user is reading |
| query arguments | `{ limit: 8 }` | identical — asserted by `toHaveBeenLastCalledWith({ limit: 8 })` |
| permissions | every read authorized server-side | identical — the frame still carries a hint only and the refresh goes back through the same `GET /notifications`, so 403 stays 403 (case 6) |
| unread count | one authorized count read per fact | identical — the badge effect is untouched by hunk A |
| dedupe | provider replay key bumps the version once | identical for the badge, and now inherited by the list: one bump ⇒ one list read (case 5) |
| open/close, Escape, outside-click, mark-read, mark-all, empty/error/loading surfaces | — | untouched; their effects and handlers were not edited |

**Explicitly not added**, per the plan: no polling (the existing 60 s `POLL_INTERVAL_MS` is untouched), no
second socket, no new publisher or event, no `router.refresh()`, no `location.reload()`, no new endpoint,
no new query parameter, no new UI.

**One boundary recorded, not fixed (deliberate):** if a frame arrives while the panel is showing an
**error** (the open-time read 403'd or the network dropped), the effect now re-reads, but the settle
callback does not clear `error` — the error card with its retry button stays until the user retries or
reopens the panel. Clearing it from an effect body is exactly the synchronous in-effect setter the lint
rule forbids, and the existing retry path is the sanctioned way to re-arm. The impact is bounded and
one-directional: a **sticky error surface**, never a stale wrong list. Case 6 asserts this current
behaviour, so a later phase has a fixed point to change if the product wants an auto-clearing error.

---

## 3. The test change: the pinned case became three positive cases

File: `apps\web\src\components\core\__tests__\CoreNotificationBell.realtime.spec.tsx`
(256 → **309 lines**; untracked/new in 7.16.2, extended here).

7.16.2's case 4 was titled *"PINNED: an open panel refreshes the badge but keeps the list read at open
time"* and asserted the **absence** of a second list read. That assertion is now false by construction, so
it had to change — leaving it would have been a test that locks in the bug. It was replaced by three cases
that assert the fixed behaviour, and the case that proves the correct channel was extended to cover the
list side too:

| # | case (as printed by jest `--verbose`) | what it pins now |
| --- | --- | --- |
| 1 | re-reads the count endpoint and repaints the badge the frame only hinted at | unchanged (badge leg, count takes no argument) |
| 2 | ignores events that target other channels — correct-channel proof | **extended**: the panel is now opened first, so the check covers *both* effects — a foreign frame moves neither the count nor the open list |
| 3 | dedupes a replayed frame — a new notification is a new fact | unchanged (badge leg of the provider replay key) |
| 4 | **refreshes the OPEN panel list on a real frame — badge and list stay consistent** | **the fix**: exactly one extra list read, same query (`{ limit: 8 }`), the frame's row painted, the open-time row kept, badge 5 and two rows on screen at once |
| 5 | **refreshes the open list exactly once per fact — replayed frames stay deduped** | the list side of the provider replay key: a duplicate delivery ⇒ **one** read; a different `id` ⇒ another single read |
| 6 | **keeps the forbidden surface when the refresh read is denied — a frame can never render a row** | permissions survive the new path: a 403 on the refresh read shows the panel's retry and paints **no** row the frame named |

Coverage required by the phase plan, and where it now lives:

| required property | case |
| --- | --- |
| an open panel refreshes its list when `notification.created` arrives | 4 |
| count and list remain consistent | 4 (badge `5` + 2 rows, incl. the frame's row) |
| unrelated channels do not cause a read | 2 (count **and** list) |
| duplicate delivery produces no redundant read | 3 (count) and 5 (list) |
| existing permission handling intact | 6 (refresh path) + the sibling spec's session/403 cases (`skips the count request entirely when there is no local session`, `shows a panel-local error with a retry when the list fails`) |

Nothing was removed: cases 1–3 keep their original intents, and no other spec file was touched.

---

## 4. Commands run, and their exit codes

All from `apps\web` with the hoisted binaries (`npx` is blocked on this host). `<R>` =
`src/components/core/__tests__/CoreNotificationBell.realtime.spec.tsx`, `<S>` =
`src/components/core/__tests__/CoreNotificationBell.spec.tsx` (the directly related existing spec).

| # | command | exit | result |
| --- | --- | --- | --- |
| 1 | `node ../../node_modules/jest/bin/jest.js <R> <S> --ci --verbose` | **0** | Suites 2/2, **Tests 24/24** (6 realtime + 18 sibling); the six realtime titles printed as expected |
| 2 | `node ../../node_modules/typescript/bin/tsc --noEmit` | **0** | 0 bytes of output |
| 3 | `node ../../node_modules/eslint/bin/eslint.js src/components/core/CoreNotificationBell.tsx <R>` | **0** | 0 bytes of output (so `react-hooks/*` is satisfied with the new dep) |
| 4 | falsification: `jest <R> --ci --verbose` with hunk A reverted | **1** | **Tests 3 failed / 3 passed / 6 total** (§5) |
| 5 | after restoring hunk A: `jest <R> <S> --ci` | **0** | Suites 2/2, **Tests 24/24** |
| 6 | after restoring hunk A: `tsc --noEmit` | **0** | 0 bytes |
| 7 | after restoring hunk A: `eslint <the two files>` | **0** | 0 bytes |
| 8 | `pm2 list --no-color` (read-only status query) | 0 | `ariya-api` pid 15568 `↺ 30` online (unchanged); `ariya-docker-watch` `↺ 0`; `ariya-web` `↺ 1`; `watching: disabled` on all three |

**No other suite was run.** This phase did **not** re-run 7.16.2's eight-suite set, did not run the full
web suite, and did not run any API, e2e, harness or browser test. The only pre-existing spec executed is
the one directly coupled to the file that changed.

---

## 5. Falsification: without hunk A the new cases fail, and only those

Method: hunk A was reverted in place (`}, [open, reloadToken]);`), the reverted line was **printed from
the file** to prove the state was live before the run, then `<R>` was run alone; afterwards the line was
restored with the same tool. Nothing else was touched between the three states.

| case | falsified state | expected if the assertion measures the fix |
| --- | --- | --- |
| 4 `refreshes the OPEN panel list on a real frame` | **FAILED** — `expect(received).toBe(expected)`, `Expected: 2`, `Received: 1` | fails: only one list read (the open-time one) |
| 5 `refreshes the open list exactly once per fact` | **FAILED** — same shape (`Expected: 2`, `Received: 1`) | fails: the replay produced no second read |
| 6 `keeps the forbidden surface when the refresh read is denied` | **FAILED** — same shape (`Expected: 2`, `Received: 1`) | fails: the 403 mock was never reached, so no error surface |
| 1 badge re-read | passed | must pass: it is driven by the badge dep (`:98`), untouched by hunk A |
| 2 correct-channel proof | passed | **must** pass: it asserts an absence, so removing a dependency cannot make it fail — a failure here would mean the case is not measuring what it claims |
| 3 badge dedupe | passed | must pass: badge leg, untouched by hunk A |

Totals: suite exit **1**, `Tests: 3 failed, 3 passed, 6 total`. Every failure is the list-read count of the
case that claims to prove the refresh, which is the strongest available evidence that the new assertions
would catch a regression of exactly the 7.16.2 defect (not an incidental failure of the harness).

Restore: line `:137` prints `}, [open, reloadToken, realtimeVersion]);` again; the pair re-runs at
**24/24 exit 0**; `tsc` and `eslint` re-run at **exit 0** with no output; `git diff -U0` reproduces exactly
the same two phase hunks (`+9 / -1`) with no stray falsification text left anywhere in the product source.

---

## 6. Isolation evidence — verified before editing, then measured again after

The phase plan required this check *before* the first edit and required a stop if isolation could not be
confirmed. It was confirmed twice over: structurally, and then by measurement across the actual edit.

**Structural (source of truth, read this phase):**

* `apps/api/tsconfig.json` → `"rootDir": "./src"`, `"include": ["src/**/*"]` (and
  `tsconfig.build.json` excludes the same set). The API project is rooted at `apps/api/src`, so
  `nest start --watch` watches that tree. A path under `apps/web/src` is **outside the API
  compilation/watch surface**.
* `scripts/run-api-dev.cjs` → `const cwd = path.resolve(__dirname, '../apps/api')` (`:12`) is the cwd it
  spawns `nest.js start --watch` with (`:99-100`). Its only repo-wide side effects
  (`npm run prisma:generate` at `:64`, the `src/generated` → `dist/generated` sync at `:82-83`) run **once
  per wrapper invocation, before Nest boots** — and nothing this phase started that wrapper.
* `scripts/run-web-dev.cjs` → `cwd = apps/web`; `next dev -p 13000`. A web edit is seen by the web dev
  server (its own compile boundary) and by nothing else.
* `pm2 list` shows `watching: disabled` on `ariya-api`, `ariya-web` and `ariya-docker-watch` — there is no
  pm2-level file watcher that could fire on any edit.

**Measured across the edit (the decisive part).** Snapshot at `00:07:20` (before), at `00:09:29` (72 s
after the `00:08:17` edit), and again at `00:10:40` (after the falsification cycle had come and gone):

| probe | before | after |
| --- | --- | --- |
| API process `apps/api/dist/main` | pid **18180**, started 23:37:39 | **identical** |
| `nest.js start --watch` process | pid 26876, started 21:27:10 | **identical** |
| newest file under `apps/api/dist` | 21:27:47 (`token-permission-source.js`) | **identical** — no rebuild |
| file count under `apps/api/dist` | 2899 | **2899** |
| newest file under `apps/api/src` | 21:27:09 | **21:27:09** |
| pm2 `ariya-api` | pid 15568, restarts **30** | **identical** |

**One pre-existing observation, stated plainly rather than smoothed over.** The API child process
(`dist/main`, pid 18180) was spawned at **23:37:39**, i.e. inside the 7.16.2 window and *before this
phase's first edit*, while no file under `apps/api/dist` has been written since 21:27:47 and pm2's
`ariya-api` restart counter stayed at 30. So the Nest process respawned **without a compile output
change**, and this phase did not attempt to explain it (three candidates exist — a watcher-triggered
respawn after a no-op compile, a child-exit respawn, or a side effect of the wrapper's one-time
`prisma:generate` step; 7.14 §13.5 already records this class as bounded-but-unattributed). What this
phase proves is narrower and sufficient: **its own edit did not reproduce it** — a web-file write at
00:08:17 changed no API artifact and no process across two observation points, and pm2's counters never
moved.

**And the correct watcher did react:** `apps/web/.next` retains a compile write after the edit, i.e. the
running `next dev` recompiled the changed module. That is the intended consumer of a frontend change and
is the web dev server's own compile — not a service start or restart issued by this phase, and it does not
reach the API (see the table above).

---

## 7. What was not touched, verified rather than asserted

| boundary | evidence |
| --- | --- |
| `apps/api/src` (and with it schema, migrations, seeds, fixtures) | newest file in the tree is 21:27:09 — 41 minutes **before** this phase began; nothing under `apps/api` was written at all (§6 table) |
| The database | no command this phase could reach it: the run list is `jest`, `tsc --noEmit`, `eslint`, `git diff/status/log/show`, `Get-ChildItem/Get-Content/Select-String/Get-Item/Get-CimInstance`, `pm2 list`, and the file-edit tool. No `psql`, no `prisma`, no `docker exec`, no HTTP call to the API or to a socket, no browser, no migration/seed task |
| The relay / outbox path | the API process that owns the relay loop was never restarted or signalled (`dist/main` pid 18180 before and after); no event was published, replayed, retried or collected; no relay toggle was touched |
| The Phase 7.15 scheduled collection | untouched: the schedule was not read, paused, resumed, run or inspected, and no outbox row was touched. The isolation rests on the two hard facts above (no API write, no API restart) rather than on an inspection of the schedule itself |
| Services | nothing was started or restarted by this phase: `ariya-api` pid 15568 `↺ 30`, `ariya-docker-watch` pid 25560 `↺ 0`, `ariya-web` pid 21156 `↺ 1` — all unchanged. The only runtime reaction anywhere was the already-running `next dev` recompiling the changed module (write under `apps/web/.next` at 00:10:47), which is that server's normal job |
| Version control | `HEAD` is still `6ebdb4c`; `0` staged; `0` stashes; branch `ui-redesign` unchanged; no stage/commit/push/stash/reset/checkout was issued. Untracked entries: **910** at this phase's start (7.16.2's closing count) and **910** after the source + spec work — the delta of this phase is exactly this report, which makes it 911 |
| Pre-existing WIP | preserved, not normalised: the six uncommitted hunks already in `CoreNotificationBell.tsx` (import, `seenCount`, the badge dep, `setSeenCount`, the shake class) are intact, and this phase's edit sits alongside them (§2) |
| Repetition avoided | 7.16's reconciliation was not repeated, the 7.16.2 eight-suite set was not re-run, and no test outside the bell's own pair was executed |

---

## 8. Status — one defect closed with component-level proof; no acceptance level moves

* **The defect 7.16.2 §6 pinned is closed.** `notification.created` now refreshes an open panel's list as
  well as its badge, with 6/6 realtime cases green (0 pinned exceptions, down from 1) and 3 of them failing
  when the dependency is removed (§5). 7.16.2's report is not rewritten; its §6 stands as the record of the
  state at that time, and this phase is the approval-plus-fix it said it needed.
* **No module is promoted to `LIVE ACCEPTED`.** Component tests are not live evidence, so HR attendance, HR
  mission, production BOM change and commerce purchase are exactly where 7.16 left them.
* **The four consumer surfaces 7.16.2 moved to ◐ keep that state.** The bell's ◐ no longer has a pinned
  exception behind it, but the ◐ itself is unchanged: proving this in a browser against a real socket has
  not been done for any consumer surface, and this phase did not attempt it.
* **Remaining gap for this defect:** the same E1-type step every other consumer surface still needs — one
  observed live refresh of an open panel. Named as the next step, not claimed as done.
* **A boundary worth knowing, not a defect:** the panel's error surface is sticky across a realtime refresh
  (§2). Changing that is a product decision and is not queued here.

---

## 9. Handoff — the order is unchanged, plus one small first step

1. **Phase 7.15 scheduled collection** — next run `2026-10-28T16:15:00Z`, 9 events, only the `pending` ones
   inspected. Completely untouched by this phase (§7); web changes cannot reach it and nothing
   frontend-side was queued behind it.
2. **Row 3 of 7.16 §5** — the two API-side publisher assertions
   (`notification.service.spec.ts`, `announcement.service.spec.ts`); content already recorded in 7.16.2
   §1.1. Requires a phase authorized to edit `apps/api/src`.
3. **Rows 4/5 of 7.16 §5** — the live harnesses (check-request, inventory, one `clockOut` step on `p76`).
   Still the only route to `LIVE ACCEPTED`.
4. **New, smallest first:** when the web app is next exercised in a browser, add the single observation
   *"open the bell, publish a notification, watch the panel list change without reopening"*. That is the
   only step between this defect and observed live closure. No further bell work is queued.
5. **Then 7.17** (audit-consumer hardening), then **7.18** (single- vs multi-node target topology) —
   unchanged from the 7.16.2 handoff.

---

## 10. One-line summary

The bell's list effect gained the `notifications` realtime version it was missing
(`CoreNotificationBell.tsx:137`, +9/−1 lines incl. the comment); the pinned "the list stays stale" case
became three positive cases (6 cases, 0 pinned); 24/24 focused tests, `tsc` and `eslint` all exit 0;
removing the dependency fails exactly those three cases; and no API file, database row, relay, service or
scheduled collection was touched — verified by process-and-artifact snapshots, not by assertion.
