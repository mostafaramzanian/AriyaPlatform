# PHASE 7.20J — HR LEAVE FIX, TESTS, AND THE HONEST STATUS OF ACCEPTANCE

Repository `E:\Ariya-Dev` · branch `ui-redesign` · HEAD `6ebdb4c` (working tree preserved as found)
Window: `2026-10-28T15:29Z` → `15:47Z` (Development only, host local `+03:30`); closing verification re-run at `15:54Z` (§9)
Authorisation: **A1 + A2-a + A3**, recorded at `15:28Z` in
`docs/reports/PHASE-7.20J-PREFLIGHT-AND-G-1-WINDOW-REQUEST.md` §9.

| Question | Answer |
|---|---|
| Is the DTO corrected, minimally? | **Yes** — one `@IsOptional()` on `ApproveLeaveRequestDto`, nothing else in the class tree |
| Do the targeted tests pin it? | **Yes — 23/23 pass** across 2 suites (T1–T4); T6 corrected at source (T5/T6 not executed, by decision A2-a) |
| Type-check and lint? | `tsc --noEmit -p apps/api/tsconfig.json` **exit 0**; `eslint` on the four paths **exit 0** |
| Was the API stopped and restarted correctly? | **Yes** — stopped and verified down, then restarted through PM2, new pids, `/api/v1/health` 200, `/api/v1/ready` 200 with `blocking: []` |
| Was one real manager approval accepted through the UI? | **NO — `NOT EXECUTED`.** The owner's instruction at `15:45Z` was explicit: send no request and change no record; audit the logs instead. §5 records exactly what the audit established and what is still unproven |
| Did anything write a grant, a user or a permission? | **No.** `RolePermission` 98 and the role census are unchanged (§7); no seed, no migration |

> **The defect is fixed and its mechanism is proven at the layer that produced the 422.** What is *not* proven —
> and is not claimed anywhere in this report — is that a manager can now press the queue's button and see it work.
> That one act remains `NOT EXECUTED`.

---

## 1. The window, as it actually ran

| `UTC` | act | evidence |
|---|---|---|
| `15:28:46` | baseline re-taken **immediately before the stop** | `ariya-api` pid `24296` (restarts 32), watcher `27668`, listener `13001` owned by `2508`, `/api/v1/health` 200, `/api/v1/ready` 200, porcelain 1012, HEAD `6ebdb4c` |
| `15:29:0x` | **stopped** the watcher: `pm2 stop ariya-api` | pm2 status `stopped`, pid `0` |
| `15:29:1x` | **verified down before editing** | pids `24296`, `27668`, `2508` all absent from `Win32_Process`; nothing listening on `13001`; an HTTP call to it timed out |
| `15:29:3x` → `15:37` | the §2 edits applied with the watcher **stopped** | the four files below; hashes of the three pre-existing files changed exactly once each |
| `15:37:42` | **T1–T4 run** | `Test Suites: 2 passed, 2 total` / `Tests: 23 passed, 23 total` / 8.8 s |
| `15:38` → `15:39` | `tsc --noEmit` (exit 0), `eslint` (exit 0), prettier content diffing | §3 |
| `15:40:11` | **restarted** through PM2: `pm2 restart ariya-api` | the tool's 30 s limit cut the *observation*, not the command; the restart happened |
| `15:41:34` | `/api/v1/health` 200 from the **new** process | `{"status":"ok","timestamp":"2026-10-28T15:41:34.229Z"}` |
| `15:41:44` | `/api/v1/ready` 200, `"blocking":[]`, every required database `ok` | full body quoted in §4 |
| `15:45` | the owner's decision: **no request, no record changed**; audit only | this report's §5 |
| `15:46:50` | after-state re-read: `hr_db` unchanged | step `f92ff8f5…` still `ACTIVE`, census identical (§5.4) |

The window was **open for ~11 minutes of downtime** (stop → listener back), of which ~8 were the deliberate edit and
test phase and the rest the Nest CLI's own full build (`nest start --watch` recompiles from scratch on start).

---

## 2. What changed — four files, no more

```
 apps/api/src/modules/hr/dto/leave-approval.dto.ts        | 10 ++-     ← the fix
 apps/api/src/modules/hr/dto/leave-approval.dto.spec.ts   | new, 106 lines ← T1–T3 (pure)
 apps/api/src/modules/hr/leave/leave-approval.service.spec.ts | 99 ++++++++  ← T4 (pure)
 apps/api/test/hr.e2e-spec.ts                            | 71 ++++-----  ← T6 corrected at source
```

The fix, in full:

```diff
-import { IsString, MaxLength, MinLength } from 'class-validator';
+import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

 export class ApproveLeaveRequestDto {
+  // `@IsOptional()` IS THE DECORATOR THAT MAKES THE `?` TRUE (Phase 7.20J, F-720F-1). The type said
+  // "optional" and the validator never reads types: with the three checks below running against
+  // `undefined`, the global `ValidationPipe` answered the manager queue's OWN `{}` with
+  // `422 VALIDATION_FAILED ... reason must be a string`, so the product's own approve button could
+  // never complete. `@IsOptional()` skips every other validator on this property when the value is
+  // `undefined` or `null` — exactly what the contract above already promised — while the trim, the
+  // bounds and the non-string refusal stay in force for a reason that IS sent.
+  @IsOptional()
   @TrimmedReason()
   @IsString()
   @MinLength(1)
   @MaxLength(MAX_LEAVE_DECISION_REASON_LENGTH)
   reason?: string;
 }
```

`RejectLeaveRequestDto` is untouched (`@MinLength(1)` remains: a refusal states why). `TrimmedReason` is untouched.
No guard, no route, no permission, no schema, no migration, no client file, no seed — and R1/R2 were not touched.

**T6, corrected at source.** `apps/api/test/hr.e2e-spec.ts` §12.7 asserted the pre-Phase-54-E world in six places;
all six now assert measured truth (`LeaveRequestStatus` has four members; `approved_at`/`rejected_at` exist while
`approver_id`/`decided_at`/`decided_by`/`rejection_reason` still do not; both routes exist and the `viewerA` actor is
refused **403**, which is itself proof the route exists because a path with no handler is answered by the router
before any guard runs; `hr.leave.approve` is seeded; the family counts 5). The block's real subject — *the trail
records acts, not writes* — is untouched, and the file's own §12 summary paragraph was corrected with it.

---

## 3. The tests and the checks — what ran, and what each one actually proves

### 3.1 T1–T4, executed (`15:37:42Z`)

```
PASS src/modules/hr/dto/leave-approval.dto.spec.ts (6.378 s)
PASS src/modules/hr/leave/leave-approval.service.spec.ts
Test Suites: 2 passed, 2 total
Tests:       23 passed, 23 total
```

23 = 6 in the new DTO spec (T1–T3) + 17 in the service spec (12 pre-existing read-contract tests, unchanged and
still green, plus **5 new** write-path tests = T4).

| # | test | what it proves |
|---|---|---|
| T1 | `accepts the empty body the manager queue's own approve button sends` | `{}` produces **no** validation error and leaves `reason === undefined`. **This is the test that used to fail**, at the same layer (`plainToInstance` + `validate` with `whitelist`/`forbidNonWhitelisted`) the global `ValidationPipe` uses |
| T1′ | an explicit `null` is accepted | `@IsOptional()` skips it, and the service maps it to `NULL` |
| T2 | `carries a stated reason, trimmed, and states the bound from both sides` | 500 accepted, 501 refused, `'  …  '` trimmed — the bounds survived the fix |
| T2′ | non-strings (`42`, `true`, `['a']`, `{note:'a'}`) are refused | the fix is not a relaxation of *type* |
| T2″ | undeclared fields (`actorId`, `stepId`, `stepOrder`, `status`, `decision`, `requestStatus`) are refused | `@IsOptional()` did not make the DTO an open object |
| T3 | `requires a non-blank reason to reject` (`{}`, `''`, `'   '`, 501, non-string refused; a stated reason accepted) | the mandatory path was **not** loosened |
| T4 | five service-level tests | `approve(actor, id)` → `recordDecision({ decision: 'APPROVED', decisionReason: null })` **and** `buildOutboxPayload({ reason: null })`; whitespace-only approval → `null`; a stated note trimmed; **a blank rejection is refused before any write** (`recordDecision`/`buildOutboxPayload`/`record` all uncalled); a stated rejection carries its reason |

### 3.2 T5 and T6 — corrected, **NOT EXECUTED** (decision A2-a)

- **T5** (the e2e that would post `{}` to a live API) is **not written and not run**. The only place it could live is
  an e2e suite, and that harness runs `db:migrate` + `db:seed` on start-up (`test/global-setup.ts:50,57`) — i.e. it
  would perform R1's write. Preflight §3 is the analysis; A2-a is the decision.
- **T6** was corrected **at source** only. The file was not executed, and nothing here claims it passes; each new
  assertion traces to a measurement this phase took (preflight §2.4).

### 3.3 Type-check, lint, formatting

| check | command (scoped) | result |
|---|---|---|
| type-check | `node ../../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` (from `apps/api`) | **exit 0**, no output — covers `src/**/*`, so the DTO and both specs |
| type-check of the e2e file, which is outside that project | `tsc --noEmit` with exactly the flags `jest-e2e.json` inlines | 20 errors, **all pre-existing and none on the corrected lines**; the one in this file is line **138** (`Prisma.UserCreateInput`), an artefact of standalone resolution against `node_modules/.prisma/client` instead of the project's generated client |
| lint | `eslint` on the four paths | **exit 0**, no output |
| formatting | prettier **content** comparison against `apps/api/.prettierrc` (which does not pin `endOfLine`, so the default is `lf`) | `leave-approval.dto.ts` **clean**; the new spec **clean** and `--check` on it alone exits **0**; `hr.e2e-spec.ts` **clean**; `leave-approval.service.spec.ts` differs at **lines 109–111 only** — a pre-existing wrap of `listByIdentityUserId` five lines *above* this phase's insert (its HEAD blob formats clean, so the wrap is working-tree WIP, not this change) |

`prettier --check` is not a usable gate in this repository as it stands, and the phase measured why rather than
asserting it: untouched `mission-approval.dto.ts` (LF) **passes** while untouched `leave.dto.ts` (CRLF) **fails**,
because the working tree carries mixed line endings. That condition predates this phase, and the files touched here
kept whatever endings they already had.

---

## 4. Runtime — before and after

| | before (`15:28:46Z`) | after (`15:41:44Z`) |
|---|---|---|
| `ariya-api` (PM2) | pid `24296`, `restarts` 32 | pid **`26880`** |
| Nest watcher | pid `27668` | pid **`8448`** |
| API process / listener | pid `2508` on `13001` | pid **`9712`** on `13001` |
| `/api/v1/health` | 200 `{"status":"ok"}` | 200 `{"status":"ok","timestamp":"2026-10-28T15:41:34.229Z","version":"1.0.0"}` |
| `/api/v1/ready` | 200, all checks true | 200, `"blocking":[]`; `coreDatabase … inventoryDatabase` all `ok`; `redis`/`rabbitmq`/`storage` `ok`; `tokenRevocationFeed` `not-configured` (optional, pre-existing) |
| new process's own log line | — | `{"pid":9712,…"context":"Bootstrap","msg":"Application is running on: http://localhost:13001"}` |

The browser session reconnected by itself within seconds (`POST /api/v1/auth/refresh` and the usual
`notifications/unread-count` poll appear against pid `9712`), which is the practical proof the restart did not
invalidate the live session.

Two environment facts the procedure had to absorb, both measured here: `/health` and `/ready` **404** (the live paths
are `/api/v1/health` and `/api/v1/ready`), and the `pm2.ps1` shim is blocked by the host's execution policy, so PM2
must be driven as `pm2.cmd`.

---

## 5. Live acceptance — **`NOT EXECUTED`**, and precisely why

### 5.1 The instruction, and what it forbids this report from claiming

At `15:45Z` the owner chose the path for acceptance: **inspect the manager's current browser session by reading logs
and network evidence only; send no request and change no record** — because it is still to be established whether the
UI really calls the approve endpoint with an empty `{}`, and because, if the existing evidence does not answer that
**conclusively**, the result is `NOT EXECUTED`, not `PASS`.

So this phase sent **no** approve request. What follows is an audit of what was already recorded, plus proof that
nothing was written while the window was open.

### 5.2 What the existing record proves about the UI's payload — established *before* the fix

| evidence | what it says |
|---|---|
| `apps/web/src/components/hr/HrLeaveApprovalView.tsx:106-118` | `decide('approve')` calls `approveLeaveRequest(leaveRequestId, {})` — **an empty object, no `reason` key**, by design ("an approval need not say why") |
| `apps/web/src/lib/hr-leave-approval-api.ts:155-215` | `reason?: string`, "omitted when `undefined` — never sent as `null`"; the call sends *at most* `reason` |
| `docs/evidence/phase-7.20f/hr-leave.json` → `uiDecisionAttempt` | a **real click** at `2026-10-28T12:48:36.632Z` on `hr-leave-approval-approve-ae8d9f5e-…`, path `/hr/leave-requests/c79b9892-…/approve`, answered **`422 VALIDATION_FAILED`** with `reason` failing `isString` **and** `minLength` **and** `maxLength` at once |

Three constraints failing simultaneously is the signature of a value that is **not a string** — an empty `''` would
fail `minLength` alone. With the two source readings, that is a conclusive, *recorded* answer to the question asked:
**the button sends `{}`**, and before this fix the server answered 422.

It is also why the same artifact records the decision succeeding *with a note* (`transition`, `decisionAccepted:
true`, `2026-10-28T12:48:37Z`): 7.20F had to supply a reason to get past the validator — which is why both `APPROVED`
steps in `hr_db` today carry one.

### 5.3 What this window adds — and what it cannot

**Adds (server side, at the layer that produced the 422):** the DTO accepts `{}` and leaves `reason` undefined (T1),
accepts `null` (T1′), keeps every bound (T2), keeps the type refusal (T2′), keeps the object closed (T2″), keeps the
rejection mandatory (T3); the service stores `NULL` rather than `''` for an absent reason (T4). 23/23 green,
type-check 0, lint 0.

**Cannot add (no request was sent):** a post-fix click. The log for the new process (`pid 9712`) contains **no**
`POST /api/v1/hr/leave-requests/<id>/approve`; the eight `/approve` occurrences under that pid are `RouterExplorer`
"Mapped {…}" lines emitted at start-up. No approval was attempted, and none was recorded.

### 5.4 The five criteria of 7.20G §3.6, one by one

| # | criterion | status | basis |
|---|---|---|---|
| 1 | press «تأیید» with no note → row leaves the queue, no `422`, success message | **`NOT EXECUTED`** | the *server's* half is proven (T1: `{}` accepted); the click itself and the row leaving the queue are not observed |
| 2 | the decided step reports `APPROVED` with `decisionReason: null` (stored `NULL`, never `''`) | **`NOT EXECUTED`** | measured before **and** after the window: `steps_total` 6, `active` 4, `approved` 2, `null_reason` 4, `empty_reason` **0**, `approved_with_null_reason` **0** — the first such row still does not exist, exactly as preflight §5.4 predicted |
| 3 | the requester's live session shows `APPROVED` without a reload, via `request.status_changed` | **`NOT EXECUTED`** | no decision was made, so there is no event to observe. The path itself was proven live by 7.20F (`runId=P720F-HR-LEAVE-20261028T124806Z`) — prior evidence, not today's |
| 4 | rejection still refuses a blank reason; the `403` semantics and self-approval refusal unchanged | **PARTIALLY PROVEN, not re-verified live** | blank-rejection refusal is proven twice — DTO (T3) and service, refused *before any write* (T4). The `403`/self-approval facts rest on the guard source (`@Roles(Permissions.HR_LEAVE_APPROVE)` on both routes, controller `:310`/`:329`) and on 7.20F's recording that the requester's own approve attempt was refused `403`; no request was made today |
| 5 | falsifiers: a `422` naming `reason`, a stored `''`, a row vanishing with no decision record | **none observed — because nothing was submitted** | the after-state is identical to the before-state; `empty_reason` is 0 |

### 5.5 The in-window "nothing happened" proof

| | before (`15:40Z`) | after (`15:47Z`) |
|---|---|---|
| step `f92ff8f5-…` — the only step awaiting this manager (request `7e8db314-…`) | `ACTIVE`, `decision` NULL, `decision_reason` NULL, `decided_at` NULL | **identical** |
| `LeaveApprovalStepInstance` census | 6 total / 4 ACTIVE / 2 APPROVED / 4 NULL / 0 `''` / 0 approved-with-NULL | **identical** |
| `AuditLog` where `resourceType = 'hr.leave'` | `approve` 2, `create` 7 | **identical** |
| `RolePermission` (R1's surface) | 98 rows; 75 / 16 / 7 by role; 13 users | **identical** |

### 5.6 What would close criteria 1–3 — three minimal options, none taken here

1. **One click** in the open manager session: the queue row for request `7e8db314-dd9a-443c-9e5c-e61beb705534`
   (tenant-test-1, 2026-12-07 → 12-08, «DEV-720F-20261028-LEAVE-01 …», step `f92ff8f5-…`, 1 of 1) — «تأیید», no note.
   The signature that would then confirm it: `POST /api/v1/hr/leave-requests/7e8db314-…/approve` in
   `logs/api-out-2.log` with **`content-length: 2`** and status 200, and the census moving to `approved` 3 /
   `approved_with_null_reason` **1** / `empty_reason` **0**.
2. **A Network/HAR capture** of that click — the only artefact that shows the request *body* (§6).
3. **Explicit authorisation for the agent** to send the identical `{}` with the manager's own token, recorded as
   "HTTP, not a click" — it would prove the server's half end to end and would still leave the queue/UI half unproven.

Until one of the three happens the acceptance verdict is `NOT EXECUTED`, and the `403`/self-approval statements remain
*recorded prior evidence* rather than today's observation.

---

## 6. What the access log can and cannot establish (asked directly at `15:45Z`)

Measured from the log's own lines and from `apps/api/src/app.module.ts:106-109`:

| the log records | the log does **not** record |
|---|---|
| `req.id`, `method`, `url`, `query`, `params` | the request **body** — no `body`/`payload` field is emitted |
| `headers`, including `content-type`, **`content-length`**, `user-agent` (Firefox 158 on this host), `referer` (`http://localhost:13000/`), `origin` | the response **body** |
| the process `pid`, so any line can be attributed to the exact API process | anything under `authorization` — `AUTHORIZATION_REDACT_PATHS` redacts it |

Stated plainly: **reading the logs can answer *whether* the UI called the endpoint, *when*, from *which browser*, and —
via `content-length: 2` — whether the body was `{}`; it can never answer what JSON was sent.** The conclusive
body-level evidence for the pre-fix payload is therefore the browser-side artifact plus the source (§5.2), not the
---

## 7. Preserved work, what changed on disk, and what is still blocked

**Only six files carry this phase's changes**, established by a full recursive mtime sweep of the repository
(excluding `node_modules`, `.next`, `logs`, `.git`, `dist`) rather than by memory:

| file | how |
|---|---|
| `apps/api/src/modules/hr/dto/leave-approval.dto.ts` | edited — the fix |
| `apps/api/src/modules/hr/dto/leave-approval.dto.spec.ts` | **new** — T1–T3 |
| `apps/api/src/modules/hr/leave/leave-approval.service.spec.ts` | edited — T4 (+ the one stub the write path needed) |
| `apps/api/test/hr.e2e-spec.ts` | edited — T6 corrected at source |
| `docs/reports/PHASE-7.20J-PREFLIGHT-AND-G-1-WINDOW-REQUEST.md` | **new** — the window request and the recorded authorisation |
| `docs/reports/PHASE-7.20J-HR-LEAVE-FIX-AND-ACCEPTANCE.md` | **new** — this report |

Two disclosures the sweep forces, both harmless and neither a change of content:

- the restart's build **regenerated the Prisma clients** under `apps/api/src/generated/**` (`19:10:14`–`19:10:30`);
  that path is gitignored (`.gitignore:59`) and `git status` reports **0** entries there, i.e. the regenerated files
  are byte-identical to what was there;
- the raw `git status --porcelain` count moved `1011` (7.20I, `15:19Z`) → `1012` (this phase's baseline, `15:28Z`) →
  `267 modified + 749 untracked` now. Of those, exactly three are this phase's own new files; no untracked file outside
  them has a post-baseline mtime, and no tracked file outside the four above was modified.

**Git:** nothing staged, committed, pushed, stashed, reset or checked out. **Database:** every statement was a `SELECT`
under `BEGIN READ ONLY`; the four censuses in §5.5 are identical before and after, and no grant, role, permission or
user was touched — `RolePermission` is still **98** (75 / 16 / 7), the exact figure 7.20I recorded. **R1 and R2:**
untouched, and R1's four decisions (D1–D4) are still open.

### Remaining blockers after this phase

| # | blocker | state |
|---|---|---|
| 1 | live acceptance of one real approval (criteria 1–3) | **`NOT EXECUTED`** — needs one click, one HAR, or explicit HTTP authorisation (§5.6) |
| 2 | T5 (e2e `{}` against a live API) and executing the corrected T6 | **deferred by decision A2-a**, because the e2e harness seeds (i.e. performs R1) |
| 3 | R1 — the 68 missing grants, and the `User` UPDATE inside `db:seed` | **open**, awaiting D1–D4. Unchanged by this phase; the grant census proves it |
| 4 | R2 — the UUID-vs-slug contract and the non-atomic `deleteMany`→`createMany` | **open**, awaiting choice A/B/C + the §4.4 decision |
| 5 | two pre-existing repository conditions this phase measured but did **not** touch | the working-tree formatting drift at `leave-approval.service.spec.ts:109-111`, and mixed line endings that make `prettier --check` fail on untouched files |

---

## 8. Non-claims

- This phase does **not** claim the manager queue's «تأیید» button now works end to end. It claims the request the
  button sends (`{}`) is no longer refused at the validator, and that the service stores `NULL` for an absent reason.
- It does **not** claim `apps/api/test/hr.e2e-spec.ts` passes. It was corrected at source and **not run**.
- It does **not** claim the `403` semantics or the self-approval refusal were re-verified today; they rest on the guard
  source and on 7.20F's recording.
- It does **not** claim the two `APPROVED` steps already in `hr_db` came from the button — 7.20F's own artifact shows
  they carried notes, precisely because the button could not.
- It makes **no** claim about R1, R2, the 7.15 schedule's result, or anything in Production.
- It does **not** claim the regenerated Prisma clients are new content; `git` reports no change under that path.

**Verdict.** `F-720F-1` is **fixed in source and proven at the layer that produced the 422** (23/23 pure tests, scoped
type-check and lint clean, service restarted and healthy). Its **live acceptance is `NOT EXECUTED`**, by the owner's
explicit instruction at `15:45Z`, and stands as the single remaining step before the HR Leave flow can be called
usable end to end in this environment.

---

## 9. Closing verification — as found, as left

Re-taken after the acceptance decision, so the report ends on measured state rather than on intent.

| as found (`15:28:46Z`) | as left (`15:54Z`) |
|---|---|
| `ariya-api` pid `24296` (restarts 32), watcher `27668`, listener `2508` on `13001` | pid `26880`, watcher `8448`, listener `9712` — **up**, `/api/v1/health` 200, `/api/v1/ready` 200 `blocking:[]` |
| T1–T4 not yet written | **re-run at close: `Test Suites: 2 passed, 2 total` / `Tests: 23 passed, 23 total` / exit `0`** |
| `git status` 1012 porcelain entries, HEAD `6ebdb4c` | still `6ebdb4c`; the only entries this phase owns are `M` × 3 (`leave-approval.dto.ts`, `leave-approval.service.spec.ts`, `hr.e2e-spec.ts`) and `??` × 3 (the new spec, both 7.20J reports) — quoted verbatim in §7 |
| `apps/api/src/generated/**` untouched | regenerated by the restart's build, but `git` reports **0** entries there (gitignored, byte-identical) |
| `RolePermission` 98 (75 / 16 / 7), 13 users | **identical** |
| `hr_db` steps 6 / 4 ACTIVE / 2 APPROVED / 0 `''` / 0 approved-with-NULL | **identical**; step `f92ff8f5-…` still `ACTIVE`, undecided |
| 7.15 schedule `PENDING BY SCHEDULE`, `nextRunAt 2026-10-28T16:15:00Z`, enabled | **unchanged** — only `list` was called; not triggered, not cancelled, not rescheduled |
| R1 open (D1–D4), R2 open (A/B/C) | **unchanged** |

One operational fact worth keeping: running Jest through this shell needs `cmd /c "… 1>file 2>&1"`. Piping Jest's
stderr into a PowerShell pipeline raises a `NativeCommandError` and the harness reports a failure even when Jest exits
`0`; writing to a file and reading it back shows the true exit `0`. That is how the 23/23 above was confirmed.

**The window is closed.** Nothing was staged, committed, pushed, seeded, migrated, or granted; no record in any
Development database differs from its `15:28:46Z` state.