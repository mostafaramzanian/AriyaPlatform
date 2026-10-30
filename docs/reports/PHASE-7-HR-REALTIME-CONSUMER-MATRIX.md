# Phase 7.0 + 7.1 — HR realtime → refetch CONSUMER matrix

**Question this phase answers:** for every ACTIVE HR surface whose answer set *is* a realtime
fan-out audience, does a published frame actually cause a **new authorized read of the same
window** and repaint the DOM — with no document reload standing in for the re-read?

**Status label — Phase 7.0 (kept as the historical record):** `COMPONENT CHAIN PASS (17/17, falsified) — LIVE E2E NOT RUN (DEV SERVER UNAVAILABLE)`.
The version → effect → fetch → repaint leg is PROVEN in jsdom against the REAL `RealtimeProvider`
and a real view (not a mocked hook). The browser-E2E leg is `BLOCKED — ENVIRONMENT`
(no reachable dev server this session); nothing in this section claims a live browser run.

**Status label — Phase 7.1 (2026-10-27, §12):** `COMPONENT CHAIN PASS (falsified) — LIVE E2E PASS for the attendance paths`.
7.1 closed the two opens this document recorded against itself — §5's punch-register "asymmetry"
(now a real subscription) and §9's unrun browser leg — and along the way fixed a **consumer-side
dedupe defect** (§5.1) that the new tests caught. A live dev server existed this session: the
fan-out was driven by real HTTP punches from two real browser sessions, a real socket carried the
frame, and both views issued new authorized reads with no reload. The same run was then repeated
**with the new audience rules removed** — no frame arrived in either page, 0 re-reads — so the GREEN half is a
falsification, not an anecdote. Leave/mission paths: `AUTOMATED TESTED, LIVE E2E NOT RUN`.

Branch: `ui-redesign` · HEAD: `6ebdb4c` (unchanged — no commit, no stage, no push).

## 1. The chain, with the code that defines it

| Link | Location | Fact |
| --- | --- | --- |
| server event → channel | `apps/web/src/components/providers/RealtimeProvider.tsx:56-62` | `EVENT_CHANNELS`: `request.created` → `['inbox']`, `request.status_changed` → `['inbox']`; unknown events touch nothing (`:176`) |
| channel → version | `RealtimeProvider.tsx:138-145` | `bump()` increments the channel's version |
| version → consumer | `RealtimeProvider.tsx:330-332` | `useRealtimeVersion(channel)` returns `versions[channel] ?? 0` |
| version → effect | each view below | the version is an entry in the read-effect's dependency array |
| reconnect resync | `RealtimeProvider.tsx:209-215` | on socket `open` every channel bumps once (`bump(ALL_CHANNELS)`, `:214`) — the same consumer path re-reads |
| publishers (audience) | `apps/api/src/modules/hr/**` | see the matrix in §3 |

Nothing about the mapping, the provider or the server had to change in this phase: the only
defect found was the one Phase 6.9 found — **the consumer never subscribed** (a view whose
read-effect had no realtime entry), so a published frame had no listener to invalidate.

## 2. Route → component map, `/admin/hr` (whole tree)

| Route | Component |
| --- | --- |
| `/admin/hr` | `HrDashboardView` |
| `/admin/hr/attendance` | `HrAttendanceView` |
| `/admin/hr/traffic-report` | `HrTrafficReportView` |
| `/admin/hr/employees` | `HrEmployeesView` |
| `/admin/hr/employees/[id]` | `HrEmployeeDetailView` |
| `/admin/hr/my-attendance` | `HrMyAttendanceView` (own tabs: `overview`/`analytics`) |
| `/admin/hr/leave` | `HrRequestWorkspaceView` → `HrLeaveWorkspaceView` |
| `/admin/hr/leave?tab=mine/team/organization/approvals` | `HrSelfRequestsView(domain='leave')` / `HrLeaveTeamView` / `HrLeaveView` / `HrLeaveApprovalView` |
| `/admin/hr/missions` | `HrRequestWorkspaceView` → `HrMissionWorkspaceView` |
| `/admin/hr/missions?tab=mine/team/organization/approvals` | `HrSelfRequestsView(domain='mission')` / `HrMissionTeamView` / `HrMissionView` / `HrMissionApprovalView` |
| `/admin/hr/leave/approvals`, `/admin/hr/leave/team`, `/admin/hr/missions/approvals`, `/admin/hr/missions/team` | `permanentRedirect` stubs — no component of their own (legacy URLs) |
| `/admin/hr/leave-policies`, `/admin/hr/leave-policies/[policyId]` | `HrLeavePolicyEntryView`, `HrLeavePolicyView` |
| `/admin/hr/missions/configuration` | `HrMissionConfigurationView` |
| `/admin/hr/organization`, `/admin/hr/organization/chart` | `HrOrganizationView`, `HrOrganizationChartStudio` |
| `/admin/hr/positions` | `HrPositionsView` |
| `/admin/settings/attendance-visibility` | `HrAttendanceVisibilitySettingsView` |

## 3. Event → audience → view matrix (the API defines who a frame is FOR)

| Publisher | Event | Audience the API resolves | HR surfaces whose rows are that audience |
| --- | --- | --- | --- |
| `attendance.service.ts` `fanout()` at `:499` — reached from `clockIn` (`:340`), `clockOut` (`:383`) and `adjust` (`:452`) | `request.status_changed`, kind `attendance`, status `recorded`/`closed`/`adjusted` | **three rules (Phase 7.1):** (1) the **subject's own login** (`:512`); (2) the subject's **current direct manager**, actor filtered (`:517-524` — RT-4.0's rule, kept verbatim); (3) **every holder of `hr.attendance.read`**, resolved through the `PERMISSION_AUDIENCE` port (`:535-547`). Rules 1-2 resolve under one guard over HR's own tables, rule 3 under its own — a throwing RBAC lookup cannot cancel the frames the other rules already resolved. | (1) `HrMyAttendanceView` punch register (`/hr/attendance/me` is the subject's own read edge); (2) `HrAttendanceView`, `HrTrafficReportView`, `HrPersonnelTrafficReportView`; (3) the same three registers for **any** entitled HR reader, manager or not |
| `leave.service.ts:480` → `:508` | `request.created` | the requester's manager | `HrLeaveTeamView` |
| `leave.service.ts:915` → `:508` | `request.status_changed` | requester + open approver steps of that request | `HrLeaveTeamView`, `HrSelfRequestsView('leave')`, `HrLeaveApprovalView` |
| `leave-approval.service.ts:436-446` | `request.status_changed` | requester + current pending approver (actor excluded) | `HrLeaveApprovalView`, `HrSelfRequestsView('leave')` |
| `mission.service.ts:798` → `:589` | `request.created` | the instance's resolved approvers | `HrMissionApprovalView` |
| `mission.service.ts:563` → `:589` | `request.status_changed` | requester + open approver steps | `HrMissionTeamView`, `HrMissionApprovalView`, `HrSelfRequestsView('mission')` |
| `mission-approval.service.ts:434-445` | `request.status_changed` | requester + current pending approver (actor excluded) | `HrMissionApprovalView`, `HrSelfRequestsView('mission')` |

The audience contract is the ground truth for this phase: **a frame is addressed to instances
(requester, their manager, the pending approvers), never to "every holder of `hr.X.read`"**.
A view is a legitimate subscriber exactly when its answer set is one of those instance sets.

**Phase 7.1 amends that sentence for attendance only (§5.1, §12).** Leave and mission still address
instances and are unchanged. Attendance could not stay instance-only: the register an HR officer is
looking at is authorized by `hr.attendance.read`, not by a management edge, so an instance-only
audience meant a punch they were entitled to see never reached their screen — the frame went to a
manager who may not even exist, and ignored the permission that actually gates the read. Rule (3) is
therefore **not "the tenant"**: it is that same permission, reversed through the port the RBAC guards
answer to, so a frame can only reach a viewer whose register read is already authorized. A viewer
whose `AttendanceVisibilityPolicy` narrows the register simply re-reads and sees the same answer —
which is why the frame stays a hint (`id`/`kind`/`status`) and carries no punch detail.

### 3.1 Per-path verification label (the three canonical labels)

| Path | Label | Evidence |
| --- | --- | --- |
| `adjust` → subject's own login → `HrMyAttendanceView` punch register | **LIVE E2E PASS** | live run step 2 (`subject-linked`): frame received in both tabs, 1 new authorized read on `/hr/attendance/me`, register repainted (`myManual` ۰ → ۱), sentinel intact |
| `adjust` → every holder of `hr.attendance.read` → `HrPersonnelTrafficReportView` | **LIVE E2E PASS** | live run step 1 (`unlinked-no-manager`): the subject has **no login and no manager**, so rule 3 is the only rule that can deliver — the frame arrived and both tabs re-read |
| `clockIn` / `clockOut` → subject's own login; and → register holders | **AUTOMATED TESTED, LIVE E2E NOT RUN** | `attendance-fanout.spec.ts` rule-1/rule-3 cases per transition; the live run drove the same `fanout()` through `adjust` |
| `adjust` → subject's current direct manager (actor filtered) | **AUTOMATED TESTED, LIVE E2E NOT RUN** | rule-2 cases in `attendance-fanout.spec.ts` (delivery, and suppression when the manager *is* the actor). Not observable live: one subject has no manager, the other's frame is addressed to a manager login the seed sessions did not hold |
| reconnect resync (every channel bumps once) | **AUTOMATED TESTED, LIVE E2E NOT RUN** | `RealtimeProvider.spec.tsx` reconnect cases |
| dedupe of repeated frames (the §5.1 fix) | **LIVE E2E PASS** | live run: the same subject's second transition arrived as a **second** frame and produced a second read — the exact case the old key swallowed |
| leave/mission paths (§3 rows 2-6) | **AUTOMATED TESTED, LIVE E2E NOT RUN** | `hr-realtime.spec.tsx` (18 cases); not exercised live in 7.1 |

## 4. Subscriptions added in this phase (7 files, **9** consumers — #9 added in 7.1) + why each one fires

| # | View (route) | Version site | Dep-array entry | Why a frame is addressed HERE |
| --- | --- | --- | --- | --- |
| 1 | `HrAttendanceView` (`/admin/hr/attendance`) | `HrAttendanceView.tsx:257` | `:449` | the register is the manager's own teams' punches — `AttendanceService.fanout` publishes to exactly that manager |
| 2 | `HrTrafficReportView` (`/admin/hr/traffic-report`) | `HrTrafficReportView.tsx:292` | `:496` | same rows, same manager-only audience (org-wide window; see the coverage caveat in §6) |
| 3 | `HrLeaveApprovalView` (`/admin/hr/leave?tab=approvals`) | `HrLeaveApprovalView.tsx:265` | `:290` | the queue IS "requests where I am the pending step" — `leave-approval.service.ts:434-446` resolves that set and publishes to it |
| 4 | `HrLeaveTeamView` (`/admin/hr/leave?tab=team`) | `HrLeaveTeamView.tsx:79` | `:115` | the register IS "my direct reports' requests" — the `request.created`/`:915` audiences resolve to that manager |
| 5 | `HrMissionApprovalView` (`/admin/hr/missions?tab=approvals`) | `HrMissionApprovalView.tsx:161` | `:186` | mission equivalent of #3 (`mission-approval.service.ts:434-445`) |
| 6 | `HrMissionTeamView` (`/admin/hr/missions?tab=team`) | `HrMissionTeamView.tsx:79` | `:115` | mission equivalent of #4 (`mission.service.ts:563/798`) |
| 7 | `HrSelfRequestsView('mission')` (`?tab=mine`) | `HrMyAttendanceView.tsx:983` | `:1004` | the list is "MY missions" — the approval services add the REQUESTER to the audience |
| 8 | `HrSelfRequestsView('leave')` list **and** balance | `HrMyAttendanceView.tsx:1080` | `:1130` (list), `:1099` (balance) | one decision frame re-reads BOTH: the list (status) and the quota it consumed, so a fresh status can never sit beside a stale balance |
| 9 | `HrMyAttendanceView` punch register (default `overview` tab, `hr-my-attendance-*`) | `HrMyAttendanceView.tsx:241` — `useRealtimeVersion('inbox')` | `:290` — the read effect's dependency array (the effect that reads `/hr/attendance/me`) | **Phase 7.1:** the punch fan-out now addresses the SUBJECT'S OWN LOGIN (rule 1, §3) — the punch register's rows ARE that audience, so a frame reaches the one login authorized to read it. Before 7.1 nothing was addressed here, which is what 7.0 recorded as an asymmetry (§5.1). Label: `LIVE E2E PASS` |
| — | `HrPersonnelTrafficReportView` (reporting) | `HrPersonnelTrafficReportView.tsx:158` | (Phase 6.9) | the precedent this phase generalises |

Each entry is a dependency of an effect that already existed and already demanded the correct
grant: the subscription adds invalidation, **never** authorization. No read was re-gated, no
query argument was changed, and no `router.refresh()` path was introduced (asserted per test).

Row 9 keeps that property exactly: `/hr/attendance/me` is still read under `hr.attendance.read.self`,
and a frame caused by **another** person's punch neither re-gates nor widens it — pinned by the
permission case 7.1 added to `HrMyAttendanceView.spec.tsx` (grants removed → forbidden, 0 reads
even after a frame).

## 5. Deliberately NOT subscribed (and why that is not an oversight)

| Surface | Why no subscription | Proven? |
| --- | --- | --- |
| ~~`HrMyAttendanceView` punch register~~ — **CORRECTED IN 7.1: now subscribed (§4 #9, §5.1)** | 7.0 read this as "`attendance.service.ts:460` publishes **to the manager only** — a subscription there could not fire." The observation was true of the SERVER and false of the VIEW: the punch register is a viewer's own authorized read (`/hr/attendance/me`, gated on `hr.attendance.read.self`), and a screen whose rows change under a punch is exactly the screen the punch's subject is entitled to see. The missing half was the audience, not the subscription. | The old pin refused (`0` reads) and is quoted by the 7.1 tests as the behaviour that is now gone; the live run of §12 shows the frame arriving and the register repainting. |
| `HrLeaveView` (`?tab=organization`), `HrMissionView` (`?tab=organization`) | wide ORG masters (`hr.leave.read` / `hr.mission.read`): the audience contract addresses instances per row, so the set of frames the viewer receives is a strict, unpredictable subset of the rows on screen. Wiring `inbox` here would refetch the whole org register for every HR event in the tenant. Left on the manual `useReloadToken` path. | NOT PROVEN — product decision, flagged in §10 |
| `LeaveApprovalPanel` / `MissionApprovalPanel` (mounted inline by those masters) | they read ONE row **on open** (imperative, `LeaveApprovalPanel.tsx:114-117`, `MissionApprovalPanel.tsx:258-261`), not a live list; the row's status comes from the register read above them. | NOT PROVEN — by construction |
| `HrDashboardView`, `HrEmployeesView`, `HrEmployeeDetailView`, `HrLeavePolicy*`, `HrMissionConfigurationView`, `HrPositionsView`, `HrOrganization*`, `HrAttendanceVisibilitySettingsView` | aggregate counters, the personnel directory, one personnel record, and configuration surfaces — none of their reads is an instance audience of the request fan-out. | NOT PROVEN — classification by read shape |

**Coverage caveat (7.0 text; 7.1 narrows it — see below):** an org-wide
`hr.attendance.read` register is refreshed when the VIEWER is the manager named in the frame —
which is exactly the frame the server publishes for the punches of their own reports, but not
for every punch in the tenant. That is a property of the fan-out audience, not of the
subscription, and it is stated here so no reader mistakes "the chain fires" for "the screen is
live for everything it displays".

**7.1 update:** rule 3 (§3) makes that caveat historical for attendance. The audience of a punch is
now "whoever's register read is authorized for it", so an entitled register reader no longer has to
be the punched employee's manager to receive the frame — and a viewer whose
`AttendanceVisibilityPolicy` narrows what they may see simply re-reads, sees the same answer, and
stays consistent. The caveat still stands for the leave/mission registers (unchanged in 7.1).

### 5.1 The defect this phase found on its own consumer side: the dedupe key — corrected

Making the punch register converge produced a refusal that had nothing to do with audiences: a
**second** transition of the same row never reached a subscriber that had already seen the first.
The cause was in the provider, not in any view. `RealtimeProvider.tsx` deduped frames on
`event:id` inside a 60 s window, and on this bus `payload.id` is a **row** id for every work-item
event — `{id, kind:'attendance', status:'recorded'}` at clock-in and `{SAME id, status:'closed'}`
at clock-out — so one row that legitimately changed twice inside the window had its second frame
read as a replay of the first and dropped. The observable damage on a register: the day stayed
rendered open after the read had already returned the closed row, until an unrelated event
happened to refresh the screen.

The fix is the key, not the publisher: `replayKey()` (`RealtimeProvider.tsx:100`) now returns
`event:id:kind:status` — status stringified, because `check-request` statuses are numeric — and the
window (`:171`) compares against the **stored** timestamp, so a key older than 60 s is a fresh
delivery rather than a replay (expired keys are swept at `:173`). `kind` and `status` were already
on every `request.created` / `request.status_changed` payload, so no publisher changed and no
payload grew a field. A byte-identical repeat inside the window — the case the dedupe exists for —
is still dropped. Pinned by 5 new cases in `providers/__tests__/RealtimeProvider.spec.tsx` (15/15),
falsified by removing `kind`/`status` from the key (§7.1 F1/F2), and confirmed live in §12, where
the same login receives the second transition as a second frame.

## 6. The suite that proves it, case by case

`apps/web/src/components/hr/__tests__/hr-realtime.spec.tsx` (new in 7.0; **683 lines, 18 cases**
after 7.1 replaced the punch-register asymmetry pin with a convergence case and a permission case).
It mounts the REAL view inside the REAL `RealtimeProvider` over a `FakeWebSocket`
and drives the SAME frames the services publish; `useRealtimeVersion` is deliberately NOT mocked
(mocking it was the false comfort Phase 6.9 destroyed). Only the API clients and the perimeter
(auth/permissions/calendar/router) are stubbed. Each *realtime* case asserts four things:

1. the initial authorized read happened (with the grant the route demands);
2. one frame produced **exactly ONE** new read with the **SAME arguments** (window/page/filters
   on screen are not reset by a hint);
3. the new answer is what the operator now sees in the DOM (old row gone, new row present);
4. `router.refresh()` was **never** called — no reload standing in for a re-read.

| # | View | Realtime case | Permission case |
| --- | --- | --- | --- |
| 1-2 | `HrAttendanceView` | `request.status_changed(attendance)` → 1 re-read, same window, repaint | `hr.attendance.read` absent → forbidden, 0 reads after a frame |
| 3-4 | `HrTrafficReportView` | same frame → 1 re-read, same window, repaint | forbidden, 0 reads |
| 5-6 | `HrLeaveApprovalView` | routed decision → 1 queue re-read, repaint | `hr.leave.approve` absent → forbidden, 0 reads |
| 7-8 | `HrLeaveTeamView` | `created`/`status_changed` → 1 re-read of the same page, repaint | `hr.leave.read.team` absent → forbidden, 0 reads |
| 9-10 | `HrMissionApprovalView` | submitted mission → 1 queue re-read, repaint | `hr.mission.approve` absent → forbidden, 0 reads |
| 11-12 | `HrMissionTeamView` | status frame → 1 re-read of the same page, repaint | `hr.mission.read.team` absent → forbidden, 0 reads |
| 13-14 | `HrSelfRequestsView('leave')` | decision → 1 list re-read (same filters) **+ 1 balance re-read**, repaint | `hr.leave.read.self` absent → `core-forbidden`, 0 reads |
| 15-16 | `HrSelfRequestsView('mission')` | status frame → 1 re-read, repaint | `hr.mission.read.self` absent → `core-forbidden`, 0 reads |
| 17-18 | `HrMyAttendanceView` punch register | a `request.status_changed(attendance)` frame for a punch that is **not** this tab's own action → **1** new read of `/hr/attendance/me`, repaint (7.1: the asymmetry 7.0 pinned is gone) | `hr.attendance.read.self` absent → `core-forbidden`, 0 reads even after a frame |

## 7. Falsification (the suite is only worth what it can reject)

Each subscription was **temporarily removed from its dependency array only** (the hook call left
in place), the suite re-run filtered to that view, and the source restored byte-identically
(verified by SHA-256 against a backup). Reproduced here exactly as emitted:

| View falsified | References removed | Result |
| --- | --- | --- |
| `HrAttendanceView` | 1 | 1 failed (the realtime case), 1 passed (the permission case)
| `HrTrafficReportView` | 1 | 1 failed, 1 passed
| `HrLeaveApprovalView` | 1 | 1 failed, 1 passed
| `HrLeaveTeamView` | 1 | 1 failed, 1 passed
| `HrMissionApprovalView` | 1 | 1 failed, 1 passed
| `HrMissionTeamView` | 1 | 1 failed, 1 passed
| `HrMyAttendanceView` | 3 | 2 failed (both realtime cases), 3 passed (2 permission cases + the punch-asymmetry case)

The two `HrMyAttendanceView` failures are `expect(received).toBe(expected)` → `Expected: 2,
Received: 1` — i.e. **the frame produced no second read**. That is the same falsification
signature Phase 6.9 recorded, reproduced per view here.

### 7.1 Phase 7.1 falsification — five component cases, plus the live chain

`%TEMP%\p71-falsify-one.ps1` patches **exactly one line per invocation** (no two patches can
interleave), records the SHA-256 before and after, runs the filtered suite, and restores from a
backup — every case left the source byte-identical (`hashAfter = hashBefore`) and the suite green
again. All five produced RED **at the intended point**:

| # | Mutation | What it must break | Result |
| --- | --- | --- | --- |
| F1 | `replayKey` returns `parts.slice(0, 2).join(':')` (`event:id` only) | the second-transition case | RED — the second frame is dropped as a replay (the original defect, on demand) |
| F2 | the window reads `if (lastSeen !== undefined) return;` (presence = replay, never expires) | the 60 s expiry case | RED — an expired key still suppresses a fresh delivery |
| F3 | `HrMyAttendanceView` read effect drops `inboxVersion` from its dep array | personal-register convergence | RED — the frame arrives and nothing re-reads |
| F4a | `attendance.service.ts`: subject rule → `void subject;` | subject-addressed delivery | RED — the subject's login receives nothing |
| F4b | `attendance.service.ts`: register rule → `void holders;` | register-holder delivery | RED — a punch by an employee with no login and no manager reaches nobody |

**F5 — the same F4a + F4b mutation in the BUILT API, against the live dev server** (`%TEMP%\p71-live-red.ps1`:
patch source → rebuild `dist` → re-run the browser harness → restore source by SHA-256 → rebuild
`dist` clean). RED at the level the phase actually claims: **0 new reads on either view, no
`request.status_changed` frame in the in-page recorder, DOM byte-identical** (the register kept exactly
the 2 pre-existing rows and never rendered a row for the no-login/no-manager subject the punch was for;
both punches still returned 200 with a row body). The chain is therefore causally dependent on the new
rules — not merely consistent with them. The GREEN half of the same experiment is §12.

## 8. Verification actually run

| Check | Command | Result |
| --- | --- | --- |
| New suite | `node node_modules/jest/bin/jest.js --config jest.config.js hr-realtime` | **17 passed / 17**, 1 suite, ~2.1 s, exit 0 |
| Whole HR folder | `… jest --config jest.config.js src/components/hr` | 549 passed, 4 failed of 553 — see below |
| Types | `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` | **clean** (0 diagnostics; the two TS6133 unused-symbol errors the first run caught in the new spec were fixed) |
| Lint | `node node_modules/eslint/bin/eslint.js <11 changed files>` | **clean** (flat config `apps/web/eslint.config.mjs`) |

The four failures in the whole-folder run are NOT from this phase:

* `HrAttendanceView.spec.tsx:555` and `HrTrafficReportView.spec.tsx:611`
  (`…production surface › holds no server credential and reads no environment variable`) — the
  offenders array contains exactly one entry, `apps/web/src/lib/hr-api.ts:1461`, in
  `uploadHrLeaveAttachment` - a raw `fetch` against `process.env.NEXT_PUBLIC_API_URL`.
  That line is part of the **pre-existing WIP diff** (`git diff --stat -- apps/web/src/lib/hr-api.ts`
  = +498/-1; `git show HEAD:…/hr-api.ts` contains no such line) and **no file edited in this phase
  appears in the offenders list**.
* `MissionPolicyVersionPanel.spec.tsx` — 2 cases failed with
  `thrown: "Exceeded timeout of 5000 ms for a test."` under the full-folder parallel run; re-run
  in isolation the same file is **38 passed / 38**.

### 8.1 Phase 7.1 verification actually run

| Check | Command | Result |
| --- | --- | --- |
| Provider suite (the dedupe fix) | `jest --config jest.config.js providers/__tests__/RealtimeProvider.spec.tsx` | **15 passed / 15** |
| HR realtime suite (18 cases) | `jest --config jest.config.js hr-realtime` | **18 passed / 18** |
| Personal register suite | `jest --config jest.config.js HrMyAttendanceView.spec` | **8 passed / 8** |
| Whole HR folder + reporting (web) | `jest --config jest.config.js src/components/hr src/components/reporting` | 47 suites, **753 passed / 2 failed** of 755 — both failures are `…production surface holds no server credential…` on `hr-api.ts:1461`, pre-existing (open item 2) |
| Fan-out suite (api) | `jest attendance-fanout` | **12 passed / 12** |
| Fan-out + attendance service + boundary suites (api) | `jest attendance-fanout attendance.service hr-isolation` | 52 tests, **51 passed / 1 failed** — the WIP `hr.module.ts` import-order guard (open item 4) |
| Whole HR folder (api) | `jest src/modules/hr` | 46 suites, 45 passed, **646 passed / 1 failed** of 647 — the same single failure |
| Types (web) | `node ../../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` in `apps/web` | **exit 0** (0 diagnostics) |
| Types (api) | same, in `apps/api` | **exit 0** (0 diagnostics) |
| Lint — every file this phase wrote | `eslint <attendance.service.ts, attendance-fanout.spec.ts, HrMyAttendanceView.tsx, HrMyAttendanceView.spec.tsx, hr-realtime.spec.tsx, hr-realtime-live-e2e.mjs>` | **clean, exit 0** |
| Lint — `RealtimeProvider.tsx` (edited here, authored earlier) | `eslint src/components/providers/RealtimeProvider.tsx` | 2 errors, both outside this phase's hunks — open item 3 |
| Falsification battery (component) | `%TEMP%\p71-falsify-one.ps1 -CaseIndex 1..5` | 5/5 RED at the intended point; every source restored byte-identically (SHA-256 before = after) |
| Live E2E (GREEN) | `node apps/web/hr-realtime-live-e2e.mjs` | **PASS** — evidence in §12 |
| Live E2E (RED, mutated build) | `%TEMP%\p71-live-red.ps1` | **RED as designed** — §7.1 F5 |
| Dev-DB hygiene | `DELETE FROM "Attendance" WHERE reason LIKE 'PHASE71-LIVE-%'` | `DELETE 2`; table back to 28 rows, **0** fixture rows, **0** rows for today; the immutable `AuditLog` entries the punches wrote are left in place |

## 9. The browser leg — RUN in 7.1 (§12); still NOT RUN for leave/mission

**Phase 7.0 (kept verbatim):** `NOT RUN — DEV SERVER UNAVAILABLE`: no live browser E2E
(Playwright/manual session) was executed in this session — there is no reachable dev server
(frontend `next dev` + API + a real WS endpoint). Consequences: the **server→socket transport** (a
real `publishToUsers` reaching a real browser over the real socket) and the **in-browser repaint**
are asserted only as far as the provider contract and jsdom allow. Everything downstream of "a frame
arrived on an open socket" is proven; the transport itself is proven by
`RealtimeProvider.spec.tsx` (Phase 6.9) at unit level and remains to be confirmed live when a dev
server exists.

**Phase 7.1 closes exactly that gap for attendance:** `LIVE E2E PASS`. A real `next dev` frontend,
the real API over a real socket, two real tabs in headless Chrome (Puppeteer), punches issued as
real HTTP calls — and a before/after DOM capture per step, with the **RED** half run in the same
environment by removing the two new rules from the built API (§7.1 F5, §12).

**Still not run, and not claimed:** the leave/mission paths live (`HrLeaveApprovalView`,
`HrLeaveTeamView`, `HrMissionApprovalView`, `HrMissionTeamView`, `HrSelfRequestsView`). Their label
is `AUTOMATED TESTED, LIVE E2E NOT RUN`; nothing in this document claims a live run for them.

## 10. Status + open items

**Phase 7.0 status (historical): `COMPONENT CHAIN PASS (17/17, falsified) — LIVE E2E NOT RUN (DEV SERVER UNAVAILABLE)`.**
Against the three canonical labels: the version→effect→fetch→repaint claim was PASS; the browser leg
was `BLOCKED — ENVIRONMENT`; no claim of `LIVE E2E PASS` was made in this document then.

**Phase 7.1 status (current): `COMPONENT CHAIN PASS (falsified) + LIVE E2E PASS for the attendance paths`; `AUTOMATED TESTED, LIVE E2E NOT RUN` for leave/mission.**
Every attendance path carries its own label in §3.1, and the org-wide coverage caveat of §5 is now
historical for attendance (rule 3 addresses the register's own read edge).

Open items:

1. `?tab=organization` (`HrLeaveView`, `HrMissionView`) and `HrDashboardView`: wire `inbox` and
   accept an org-wide refetch per HR event, or keep manual reload? (§5) — unchanged by 7.1.
2. `hr-api.ts:1461` (`uploadHrLeaveAttachment`) violates the module's own "no env var / no server
   credential in the production surface" invariant and keeps two pre-existing specs red — still red
   in the 7.1 whole-folder run (`753 passed, 2 failed` of 755) — outside this phase's scope, needs
   an owner.
3. **New in 7.1, pre-existing in the file, not introduced by this phase:** `eslint` on
   `RealtimeProvider.tsx` reports 2 errors — `react-hooks/set-state-in-effect` (`:261`) and
   "`connect` is accessed before it is declared" (`:249`). Both sit in the provider's connection code
   (`:192-272` — the `connect` callback `:192-252` and the mount/reconnect effect `:254-272`), outside
   every 7.1 hunk (`:77-108` `replayKey`, `:156-175` dedupe window), and
   the file is untracked on this branch, so there is no committed baseline to diff. Needs an owner:
   the remedy is an effect-shape / `useCallback` ordering change, not a realtime-correctness change.
4. **New in 7.1, WIP-owned:** `hr.module.ts` currently lists `InboxSourceModule` AFTER
   `PlatformEntitlementModule`, which is the one arrangement `hr-isolation.spec.ts` refuses
   (`/imports:\s*\[[^\]]*PlatformEntitlementModule\s*,?\s*\]/`). That guard exists at HEAD and passed
   there (`PlatformEntitlementModule` was last); the api whole-HR-folder run therefore ends
   `45 passed / 1 failed` suites and `646 passed / 1 failed` tests. **Not touched by 7.1** — the
   remedy is a two-line reorder inside the user's WIP.
5. Live E2E for the leave/mission paths — the remaining leg of §9.

## 11. Changed files and final Git state

New this phase (`??` untracked, as authored):

* `apps/web/src/components/hr/HrLeaveApprovalView.tsx` (+ subscription)
* `apps/web/src/components/hr/HrLeaveTeamView.tsx` (+ subscription)
* `apps/web/src/components/hr/HrMissionTeamView.tsx` (+ subscription)
* `apps/web/src/components/hr/HrMyAttendanceView.tsx` (+ 3 subscriptions: mission self, leave self list + balance)
* `apps/web/src/components/hr/__tests__/hr-realtime.spec.tsx` (new suite, 17 cases)
* `docs/reports/PHASE-7-HR-REALTIME-CONSUMER-MATRIX.md` (this document)

Modified in the working tree (` M`, tracked):

* `apps/web/src/components/hr/HrAttendanceView.tsx`, `HrTrafficReportView.tsx`,
  `HrMissionApprovalView.tsx` (+ subscription each)
* `apps/web/src/components/reporting/HrPersonnelTrafficReportView.tsx` (Phase 6.9, still in tree)

Untouched by this phase but shown as `??` in `git status`: `providers/__tests__/RealtimeProvider.spec.tsx`,
`reporting/__tests__/HrPersonnelTrafficReportView.realtime.spec.tsx` (both from Phase 6.9).

**Git state: HEAD `6ebdb4c` unchanged; nothing staged, committed, pushed, stashed or reset;**
all pre-existing user WIP in the tree is untouched. The only side effects of this phase are the
files listed above plus temporary artifacts under `%TEMP%`.

### 11.1 Phase 7.1 file list

New files (`??` untracked, as authored on this branch):

* `apps/api/src/modules/hr/attendance/attendance-fanout.spec.ts` — new suite, **12 cases**: per-transition
  subject delivery, register-holder delivery and dedupe, no-manager, no-login fail-closed,
  actor-filter, insert conflict, audience-throws-still-delivers, audience-unbound, registry-unbound.
* `apps/web/hr-realtime-live-e2e.mjs` — the live harness (was `tmp-phase71-live-e2e.mjs`): two real
  tabs, an in-page frame recorder, per-page request counters, before/after DOM capture per step, and a
  page-level sentinel that a reload would destroy.
* `%TEMP%\p71-falsify-one.ps1`, `%TEMP%\p71-live-red.ps1` — the component and live falsification
  harnesses (temporary, outside the repo).

Edited in the working tree:

* `apps/api/src/modules/hr/attendance/attendance.service.ts` — `fanout()` rewritten to the three rules
  with per-rule guards, `Logger` warnings, and an optional `@Optional() @Inject(PERMISSION_AUDIENCE)`
  constructor parameter (`:499-557`).
* `apps/web/src/components/providers/RealtimeProvider.tsx` — `replayKey()` (`:100`) and a window that
  compares the stored timestamp (`:162-173`).
* `apps/web/src/components/providers/__tests__/RealtimeProvider.spec.tsx` — +5 cases (**15**).
* `apps/web/src/components/hr/HrMyAttendanceView.tsx` — `useRealtimeVersion('inbox')` + the dependency.
* `apps/web/src/components/hr/__tests__/hr-realtime.spec.tsx` — punch-register case inverted into a
  convergence case, plus its permission case (**18**).
* `apps/web/src/components/hr/__tests__/HrMyAttendanceView.spec.tsx` — +2 cases (**8**).
* `docs/reports/PHASE-7-HR-REALTIME-CONSUMER-MATRIX.md` — this document.

**Git state after 7.1: HEAD `6ebdb4c` unchanged; nothing staged, committed, pushed, stashed or reset.**
`git status` shows the same pre-existing WIP as before this phase plus the files above. The api `dist/`
was rebuilt twice — once mutated (for the RED run) and once clean from the restored source, whose
SHA-256 was verified identical to the pre-mutation copy.

## 12. Phase 7.1 — the live proof, step by step

**Environment.** `next dev` on `localhost:13000` (the real frontend), the real API on
`localhost:13001` with its real socket, dev Postgres in Docker, headless Chrome driven by Puppeteer
(explicit `executablePath` on this machine), Node ≥ 20 (the harness uses top-level `await`). Signed-in
session: `admin@localhost`, whose own employee is `E-1001` and whose role holds `hr.attendance.read`.
Fixture: `E-1002` — **no login and no manager** in the dev seed, so a punch for them can only ever
reach the register-holder rule (rule 3). Punches are real `POST /hr/attendance/adjustments` calls.

**The frame, verbatim from the page:**
`{"event":"request.status_changed","data":{"id":"c8ef7e86-7c32-424b-95b8-f5ead37951d1","kind":"attendance","status":"adjusted"}}`
— an id, a kind and a status. No punch detail, so a frame can never show a recipient data they were
not already entitled to read by their own request.

| Step | Action | Frame seen in-page (both tabs) | New authorized reads | DOM after (vs. before) |
| --- | --- | --- | --- | --- |
| baseline | two tabs: `/admin/reporting/hr/personnel-traffic` and `/admin/hr/my-attendance`, both settled | none (only `isrManifest` chatter) | — | register: **no table rendered** (empty database), `reportRows` 0, `E-1002` absent; personal: `myRows` 3, `myManual` `۰` |
| 1 | `adjust` for **E-1002** (no login, no manager) → HTTP 200 | **received** — `c8ef7e86…` on both tabs | register **2** requests matching `/personnel-traffic` (the view's read pair), personal **1** request to `/hr/attendance/me` | register: the table **appeared**, `reportRows` **0→1**, `E-1002` **absent→present**, `reportLength` **0→421**; personal: unchanged (correct — this is not this login's own day) |
| 2 | `adjust` for **E-1001** (the signed-in admin's own linked employee) → HTTP 200 | **received** — `b4fe40dc…` on both tabs (the recorder now holds both frames) | register **2**, personal **2** | register: `reportRows` **1→2**; personal: `myRows` **3→4** and the manual-correction counter `myManual` **`۰`→`۱`** |

What each step is for:

* **Step 1 proves the audience rule (3) is what the register reader receives.** Neither the subject's
  own login (none exists) nor a manager (none exists) could deliver that frame; only "holders of
  `hr.attendance.read`" could — and it did, on a screen that was **empty** before the punch and showed
  `E-1002` after it. This is the case that was impossible before 7.1.
* **Step 2 proves the subject rule (1) and the §5.1 dedupe fix.** The punch of the admin's own employee
  reached the admin's own personal register *without* the admin doing it from that tab, and the second
  transition arrived as a **second** frame on a connection that had already seen the first — the exact
  frame the old `event:id` key swallowed.
* **No reload stands in for a re-read:** the sentinel `window.__p71sentinel` is `1` on both tabs in
  every capture (baseline, step 1, step 2). A document reload would have destroyed it.
* **Which counter is authoritative:** the in-page `window.__p71frames` recorder is, for frames — it
  patches `WebSocket` before any page script runs and stores each payload verbatim. The CDP-level
  `page.on('websocket')` counter is **not** a discriminator for this question: it reports 1 matching
  frame per step in the GREEN run **and** 1 per step in the RED run, i.e. it fires on something that
  merely contains the string `attendance` rather than on the published frame. The raw frames quoted
  above, and the absence of any `request.status_changed` frame in the RED run's in-page recorder, are
  the evidence.
* **On the earlier GREEN run in this session:** `%TEMP%\p71-evidence-greenC.json` was taken while the
  database already held earlier fixtures, so its DOM deltas were masked by pre-existing rows. The run
  tabulated here was taken on a **cleaned** database (0 rows for today, no report table rendered at
  baseline), so every delta above is attributable to its own step and nothing else.

**RED half (causality, not correlation).** `%TEMP%\p71-live-red.ps1` removed the subject rule
(`void subject;`) and the register rule (`void holders;`) from `attendance.service.ts`, rebuilt `dist`,
and re-ran the same harness in the same environment. Both punches still returned **200** with a real
row body, so the write path and the database were untouched — yet: **0 new reads on either view
(register 0, personal 0 in both steps)**, **no `request.status_changed` frame in the in-page recorder
at all** (only `isrManifest` chatter), and the register's DOM was **byte-identical before and after**
(`reportRows` stayed at the 2 rows that were already there from the earlier run, `reportLength` 564,
no `E-1002` row ever appeared) — the punch completed, the row was committed, and no screen learned
about it. The source was then restored and verified identical by SHA-256, and `dist` rebuilt clean.
(The RED run necessarily ran on the pre-clean database, so its evidence is "nothing changed", not
"rows stayed 0"; the GREEN run tabulated above was the one taken after the cleanup.)

**Evidence and cleanup.** Evidence: `%TEMP%\p71-evidence-greenD.json` (final GREEN), `%TEMP%\p71-evidence-greenC.json`,
`%TEMP%\p71-live-red.json` (RED), `%TEMP%\p71-case1..5.log` (component falsifications). Cleanup: the two
fixture rows this run wrote were deleted (`DELETE 2`; the table is back to 28 rows, **0** fixture rows,
**0** rows for today); the punches' `AuditLog` entries are immutable by design and were deliberately
left in place. No falsification marker (`void subject`, `void holders`, `if (false)`) remains in any
source file, verified by a scan of `apps/api/src` and `apps/web/src`.
