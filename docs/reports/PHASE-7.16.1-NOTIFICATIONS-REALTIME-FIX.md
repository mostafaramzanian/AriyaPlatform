# Phase 7.16.1 — Notifications Realtime Fix (`notification.created` → Notification Center page)

**Date:** 2026-10-27
**Status:** COMPLETE — the single concrete realtime UI defect from Phase 7.16 is fixed and proven end-to-end.
**Backend / DB / relay / outbox changes:** NONE. The defect was a missing client subscription to an event that already existed.

---

## 1. Verdict

`CoreNotificationsView.tsx` — the Notification Center page that the `notification.created`
toast deep-links to — never subscribed to the realtime channel that event already bumps. The
page therefore showed a toast for a new notification while its own list and header count stayed
stale until a manual navigation or reload.

Fix: the page now declares the existing `notifications` channel through the established
`useRealtimeVersion` idiom and carries `version` as a dependency of its two existing read
effects, so a frame re-reads the **same** authorized query (same cursor, same filter) and
repaints. No polling, no second socket, no `location.reload()`, no backend change.

---

## 2. Scope guardrails honoured

| Guardrail | Result |
| --- | --- |
| Do not touch the Phase 7.15 schedule (`sched_80d2c221-…`, next run `2026-10-28T16:15:00Z`) | No schedule operation of any kind was performed this phase (no create/update/pause/run). |
| Phase 7.17 stays gated | Not started; nothing here unblocks it. |
| No live browser test against shared Development | No Playwright/e2e run, no `apps/web/phase49e-validate.mjs` run, no dev server started. |
| No API/DB/relay/outbox change | No file under `apps/api/` was edited. Write targets this phase were exactly two paths, both under `apps/web/src/components/core/`. |
| Commands used | `jest`, `tsc --noEmit`, `eslint`, `git`, `Get-ChildItem`/`Select-String`/`Get-Content` only. None starts a server, runs a migration, regenerates Prisma clients, or starts an outbox relay loop. |

Working-tree note: this worktree already carried unrelated modifications from earlier phases
(265 paths in `git status`). The two Phase 7.16.1 write targets are recorded in §8.

---

## 3. The defect, as evidence

Baseline `grep` over `apps/web/src/components/core/CoreNotificationsView.tsx`:
**zero** occurrences of `useRealtimeVersion` / `RealtimeProvider` / any socket subscription.

Meanwhile the producing side was already complete:

* `apps/api/src/notifications/notification.service.ts:254-264` — after the row is committed:
  `this.registry?.publishToUsers([user.id], 'notification.created', { id, type, title, sourceType, sourceId, createdAt })`.
  Audience is the **single recipient**, and the source comment is explicit: *"the event is a hint,
  Postgres is the truth"*, *"tenant isolation and the read edge cannot leak"*.
* `apps/web/src/components/providers/RealtimeProvider.tsx:57` — `'notification.created': ['notifications', 'inbox']`.
* `apps/web/src/components/providers/RealtimeProvider.tsx:183-184` — the toast for that event
  deep-links to `/admin/notifications`, i.e. to the page that never refreshed.

So the toast navigated the user into a page that could not show the notification it had just
announced. That is the whole defect: one missing consumer subscription.

---

## 4. The change (exactly four hunks, one file)

`apps/web/src/components/core/CoreNotificationsView.tsx`:

1. **Line 21 — import the existing hook**
   `import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';`
   (placed after `./CoreStates`, the same position used by `CoreNotificationBell.tsx`.)

2. **Lines 75-84 — declare the subscription** (channel name taken from the provider map,
   not invented):
   ```tsx
   /**
    * Live invalidation. `notification.created` is published to THIS user alone
    * (`apps/api/src/notifications/notification.service.ts`), and the provider maps
    * it to the `notifications` channel. Carrying the version in both read effects
    * below re-reads the SAME page and the SAME filter through the same authorized
    * endpoints — the unread count moves with the list, so a row that just arrived
    * can never sit under a stale count. The frame is a HINT only and never carries
    * the record, so it can never render a row the caller may not read.
    */
   const realtimeVersion = useRealtimeVersion('notifications');
   ```

3. **Line 104 — unread-count effect** `}, [refreshCount, reloadToken, realtimeVersion]);`

4. **Line 134 — list effect** `}, [currentCursor, filter, reloadToken, realtimeVersion]);`

Why the count effect is included rather than the list alone: they are the two reads that render
the same fact. New notification arrives → the list gains an unread row *and* the header count must
move with it; otherwise the page contradicts itself (new unread row under an unchanged
"N خوانده‌نشده"). The header count also re-syncs after reading an item on another device. Cost is
one extra `GET /notifications/unread-count` per event, on an endpoint the page already calls — no
polling was added.

Everything else is untouched: query parameters, cursor stack/pagination, the state filter, the
render-phase filter reset, auth, loading/error/forbidden states, mark-read and mark-all.

---

## 5. Why nothing else was needed (existing contracts relied upon)

| Requirement | Existing mechanism reused | New code |
| --- | --- | --- |
| Refresh visible data on a relevant event | `useRealtimeVersion('notifications')` → effect dep bumps → same authorized read | 4 hunks |
| No full page reload / no navigation | In-place refetch; the page component is never remounted | none |
| No polling | Version-bump on frame only | none |
| No duplicate fetch on replayed frames | Provider replay-key window (`notification.created:<id>`, 60 s) suppresses the second bump, so the version never changes twice | none |
| No data leak past permissions | The frame carries a hint only; every read goes back through the authorized REST endpoint (403 stays 403) | none |
| Correct channel (not a blanket subscription) | `RealtimeProvider` event→channel map (`:57`) | none |

Idiom parity verified against the codebase before editing: `BlogListView.tsx:124`
(`[view, currentCursor, reloadToken, sharedVersion]`), `CoreAnnouncements.tsx:190`,
`CoreDashboardWidgets.tsx`. The React 19 in-effect-setter rule (`react-hooks/set-state-in-effect`)
is respected — the fix adds a dependency, not a setter, so no effect-body setState was introduced.

---

## 6. Isolation verdict — a web edit cannot restart the API or disturb Phase 7.15

Confirmed from source, after the fact and unambiguously:

* `apps/api/tsconfig.json` → `"rootDir": "./src"`, `"include": ["src/**/*"]`. The API project is
  rooted at `apps/api/src`, so `nest start --watch` watches that tree. A path under `apps/web/src`
  is structurally outside the API compilation/watch surface — a frontend edit cannot trigger an
  API rebuild or restart.
* `scripts/run-api-dev.cjs` → `cwd = apps/api`; it spawns `nest start --watch`. Its only
  repo-wide side effects (`npm run prisma:generate`, then `src/generated` → `dist/generated` sync)
  run **once per wrapper invocation, before Nest boots** — they require something to *start* the
  wrapper. Nothing this phase started it.
* `scripts/run-web-dev.cjs` → `cwd = apps/web`; `next dev -p 13000`. A web edit is seen by the web
  dev server (its own compile boundary) and by nothing else.

Conclusion: **no blocker.** The Phase 7.15 schedule and the outbox/relay path were never in the
blast radius of this change, and no command run this phase could have reached them.

---

## 7. Tests

New file (278 lines): `apps/web/src/components/core/__tests__/CoreNotificationsView.realtime.spec.tsx`
— the real page mounted inside the real `RealtimeProvider`, driven by a fake socket, mirroring
`CoreAnnouncements.realtime.spec.tsx` and reusing the existing spec's mock shape (only the four
client calls are mocked; every pure helper stays real).

| # | Case | Proves |
| --- | --- | --- |
| 1 | re-reads the same page, renders the new row — no reload, no remount, no navigation | the acceptance criterion, plus the header count moving with the list, plus `router.refresh()` never called |
| 2 | ignores events that target other channels — correct-channel proof | `announcement.published` / `cms.changed` cause **zero** reads: the page is on `notifications`, not on every frame |
| 3 | a replayed frame is deduped by the provider and causes no second read | exactly +1 read for two identical frames (no wasted fetch) |
| 4 | re-reads the CURRENT page window instead of resetting to page one | last call carries `{cursor: 'n1', limit: 20}` after paging forward |
| 5 | keeps the active state filter and re-reads through it | last call carries `state: 'unread'`; the tab is still `aria-pressed=true` |
| 6 | a 403 keeps the forbidden surface — a frame can never render a row | it re-reads through the same authorized endpoint, stays forbidden, renders 0 rows |

Assertion-precision note: the provider renders a toast carrying the **same** event title, so
list-content assertions are scoped with `within(screen.getByTestId('notifications-list'))`. This
is deliberate and commented in the spec — an unscoped text query would match the toast.

`npx` is blocked on this host (PowerShell execution policy blocks `npx.ps1`), so the hoisted
binaries were invoked through `node` — the same convention the API's own `test` script uses.

| Step | Command (cwd `apps/web`) | Result |
| --- | --- | --- |
| Pre-edit baseline (spec) | `node ../../node_modules/jest/bin/jest.js src/components/core/__tests__/CoreNotificationsView.spec.tsx --ci` | PASS |
| Pre-edit baseline (lint) | `node ../../node_modules/eslint/bin/eslint.js src/components/admin/BlogListView.tsx src/components/core/CoreAnnouncements.tsx src/components/core/CoreNotificationsView.tsx src/components/core/CoreNotificationBell.tsx` | exit 1 — 2 problems, **both pre-existing** in `CoreAnnouncements.tsx` (`react-hooks/set-state-in-effect`, lines 286/378). This is baseline noise, not this change; the version-in-effects idiom used here is lint-clean. |
| Post-change (jest, both specs) | `node ../../node_modules/jest/bin/jest.js src/components/core/__tests__/CoreNotificationsView.realtime.spec.tsx src/components/core/__tests__/CoreNotificationsView.spec.tsx --ci --json` | **exit 0 — success=True, passed=21, failed=0, suites 2/2** |
| Post-change (lint, changed files) | `node ../../node_modules/eslint/bin/eslint.js src/components/core/CoreNotificationsView.tsx src/components/core/__tests__/CoreNotificationsView.realtime.spec.tsx src/components/core/__tests__/CoreNotificationsView.spec.tsx` | **exit 0** |
| Post-change (typecheck) | `node ../../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` | **exit 0** |

Canonical equivalents: `npm run test:web -- <paths>`, `npm run lint --workspace=apps/web`,
`npm run type-check --workspace=apps/web`.

All 15 pre-existing `CoreNotificationsView.spec.tsx` cases still pass, so the change did not
disturb the non-realtime behavior (loading, defaults, XSS-safety, empty state, retry, 403,
filtering, mark-read, mark-all, pagination, no `userId`/`tenantId` leakage).

---

## 8. Falsification (the test is pinned to the new subscription)

The `realtimeVersion` dep was temporarily removed from **both** effects and the new suite re-run:

* `jest exit=1 — success=False, passed=1, failed=5`
* Failures: cases 1, 3, 4, 5, 6. The single survivor is case 2 — correct, because it asserts the
  *absence* of reads and is therefore insensitive to a missing subscription.

The dep was then restored and the suite re-run green (`exit 0, passed=21, failed=0`). This rules
out a vacuous test: the assertions genuinely depend on the event-driven re-read.

---

## 9. Phase 7.16.1 write set

| Path | State |
| --- | --- |
| `apps/web/src/components/core/CoreNotificationsView.tsx` | modified (4 hunks, §4) |
| `apps/web/src/components/core/__tests__/CoreNotificationsView.realtime.spec.tsx` | new (278 lines) |
| `docs/reports/PHASE-7.16.1-NOTIFICATIONS-REALTIME-FIX.md` | new (this report) |

Confirmed by `git status --porcelain -- <the three paths>`: `M` + `??` + `??`. **No file under
`apps/api/` was edited by this phase, no Prisma schema or migration was touched, no outbox/relay
code or configuration was touched, and no environment/`docker-compose` change was made.**

Pre-existing-worktree note (so this repository's dirty state is not misattributed to Phase
7.16.1): this worktree already carried modifications from earlier phases, API files included. For
example `apps/api/src/notifications/notification.service.ts` shows as `M`, but that diff is the
earlier phase which *added* the `publishToUsers(...)` fan-out this fix consumes, and the file's
last write was `2026-10-26 17:14:08` — a full day before this phase's two writes
(`2026-10-27 23:36` / `23:38`). This phase's own edits are the four hunks in §4.

---

## 10. Residual risk and rollback

* Residual risk: two GETs per `notification.created` frame for a user sitting on
  `/admin/notifications` (list + unread count), both on endpoints the page already calls. Frames
  for a user who is not on the page cost nothing — the hook only re-renders subscribers.
* Nothing here is time-based, so there is no polling cost, no burst behavior and no timer drift.
* Rollback: revert the four hunks (delete the hook line and the `realtimeVersion` dep from lines
  104/134). The page then behaves exactly as before, which is the defect in §3 — so rollback is
  only appropriate if the realtime channel itself is suspect, not as a stability measure.
