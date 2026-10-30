# PHASE 7.20J — PRE-WINDOW PREFLIGHT AND G-1 WINDOW REQUEST (HR LEAVE ONLY)

**This document is a request, not a result.** The HR Leave fix was **not applied**, the API watcher was **not
stopped**, and no service was **restarted**. The change set in §2 is reviewed, measured and *ready*; it stays
unapplied until the authorisation §5 asks for is recorded.

| | |
|---|---|
| Phase | 7.20J — stage 1 of 2 (`preflight`); stage 2 (`window`) awaits authorisation |
| Repository | `E:\Ariya-Dev` · branch `ui-redesign` · HEAD `6ebdb4c` · working tree preserved as found (1011 `git status --porcelain` entries) |
| Clock of this preflight | `2026-10-28T15:19:05Z` → `15:22:12Z` (host local `+03:30`), Development only |
| Scope | HR Leave approval contract **only** — `F-720F-1`, the request 7.20G §3.7 / 7.20I §5 called `G-1` |
| Authorisation state | **GRANTED** by the owner in session at `2026-10-28T15:28Z` — **A1 + A2-a + A3**, R1 and the seed explicitly refused. See **§9**. Before that moment nothing was recorded, which is why the preflight stopped where it did |
| Therefore | the preflight stopped before the first API source edit; **§9 records the authorisation that then opened the window** |
| 7.15 | **`PENDING BY SCHEDULE`** — `nextRunAt` epoch `1793204100000` = `2026-10-28T16:15:00.000Z`, **53 minutes after this document's last clock**. Untouched: not triggered, not cancelled, not rescheduled, not disabled, prompt unedited. §6 |
| What was written | this file only. Every database statement was a `SELECT` under `BEGIN READ ONLY`; the only HTTP calls were `GET /api/v1/health` and `GET /api/v1/ready` |

---

## 1. Baseline, measured read-only (what the window must compare against)

### 1.1 Runtime identity

| Layer | Value at `15:19Z` | How it was read |
|---|---|---|
| PM2 daemon | pid `7600`, up since `2026-10-26T08:55:17` local | `Win32_Process` command lines |
| `ariya-api` (PM2 app) | pid **`24296`**, `online`, up since `2026-10-28T12:31:19.169Z`, **`restart_time` 32**, `unstable_restarts` 0 | `pm2 jlist` (parsed as JSON) |
| what it runs | `E:\Ariya-Dev\scripts\run-api-dev.cjs`, `exec cwd` `E:\Ariya-Dev`, `watch & reload ✘` (the Nest CLI does its own watching) | `pm2.describe ariya-api`, `pm2.dev.config.js` |
| the watcher | NestJS CLI **pid `27668`** — `node_modules/@nestjs/cli/bin/nest.js start --watch`, started `16:01:40` local | command line |
| the process that answers | **pid `2508`** — `node --enable-source-maps E:\Ariya-Dev\apps\api\dist\main`, started `2026-10-28T18:32:55+03:30` = **`15:02:55Z`** | command line + listener owner |
| listener | **port `13001`** (pid `2508`); web dev on `13000` (pid `25876`); `3000–3002` belong to Docker's backend, not the API | `Get-NetTCPConnection` + `apps/api/.env.local` `PORT=13001` |
| health | `GET /api/v1/health` → **200** `{"status":"ok","timestamp":"2026-10-28T15:21:17.767Z","version":"1.0.0"}`; `GET /api/v1/ready` → **200**, `status:"ready"`, `coreDatabase … inventoryDatabase` all `true` at `15:21:18.072Z` | `Invoke-WebRequest` (read-only) |
| path correction for the window | `/health` and `/ready` are **404** on this build; the live paths are **`/api/v1/health`** and **`/api/v1/ready`** | measured just now |
| logs the window must read | `E:\Ariya-Dev\logs\api-out-2.log`, `api-error-2.log` (PM2's own paths, **not** the `./logs/*.log` names the config lists) | `pm2.describe` |

**One observation this preflight discloses rather than explains.** The process that answers (`2508`) started at
`15:02:56Z` — *during* the 7.20I measurement window (`15:02:09Z`) — and the log says why it was restarted:

```
[6:32:52 PM] File change detected. Starting incremental compilation…
[6:32:53 PM] Found 0 errors. Watching for file changes.
[6:32:54 PM] File change detected. Starting incremental compilation…
[6:32:55 PM] Found 0 errors. Watching for file changes.
[6:32:56 PM] File change detected. Starting incremental compilation…
{"pid":2508,…,"context":"NestFactory","msg":"Starting Nest application..."}      ← the pid serving today
{"pid":2508,…,"context":"NestApplication","msg":"Nest application successfully started"}
```

So the reload was **the watcher reacting to detected changes, three cycles in four seconds** — not a crash. And yet
**nothing under `apps/api` has a modification time after `16:02:19` local** (a full recursive sweep of `apps/api`
excluding `node_modules` puts its newest mtime there; the build outputs are all from the `12:32:19Z` startup build).
The files the watcher reacted to are therefore *outside* `apps/api` — outside this preflight's scope, and left
unexplained rather than guessed. Two consequences for the window: the dev API can rebuild itself at any moment, so
the baseline must be **re-taken immediately before the stop** (never a PID captured minutes earlier), and the stop
must be verified against the listener rather than against a remembered identity. PM2's cumulative `restart_time` is
32 with `unstable_restarts` 0.

### 1.2 What the window's diff touches, and why the watcher matters

`apps/api/tsconfig.json` includes only `src/**/*`, and there is **no `nest-cli.json`** anywhere in the repository
(checked `apps/api/.nest-cli.json` *and* `nest-cli.json`, depth 3, `node_modules` excluded). So
`nest start --watch` compiles and watches `apps/api/src/**/*` — which is why one decorator in `src/` is enough to
make the running API rebuild itself, and why the watcher must be stopped **before** the edit rather than raced
against. A spec file under `src/` (T1–T3) is inside that watch scope too; a spec under `test/` (T6) is not.

---

## 2. The change set — reviewed, measured, ready, **not applied**

Five items, all inside `apps/api`. Nothing else in the repository is touched.

### 2.1 The fix — one decorator (`apps/api/src/modules/hr/dto/leave-approval.dto.ts`)

Re-read at `15:20Z`: the file is exactly as 7.20I §5.1 recorded — line 1 is
`import { IsString, MaxLength, MinLength } from 'class-validator';` and `ApproveLeaveRequestDto` (lines 80–86)
carries `@TrimmedReason() @IsString() @MinLength(1) @MaxLength(500)` with **no** `@IsOptional()`.

```diff
-import { IsString, MaxLength, MinLength } from 'class-validator';
+import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

 export class ApproveLeaveRequestDto {
+  @IsOptional()                                   // ← the whole fix (7.20G §3.3)
   @TrimmedReason()
   @IsString()
   @MinLength(1)
   @MaxLength(MAX_LEAVE_DECISION_REASON_LENGTH)
   reason?: string;
 }
```

`RejectLeaveRequestDto` (lines 101–106) is **not** touched: "a refusal states why" is unchanged and `@MinLength(1)`
stays on it. The header comment (line 42) already states the intent — "`ApproveLeaveRequestDto.reason` is
OPTIONAL" — so the decorator completes a stated contract rather than widening it, exactly as 7.20G §3.2 concluded.
The Mission precedent (`mission-approval.dto.ts:11-33`) is the same defect, already fixed the same way.

### 2.2 T1–T3 — one new pure spec (`apps/api/src/modules/hr/dto/leave-approval.dto.spec.ts`)

**Does not exist today** (checked). It mirrors `mission-approval.dto.spec.ts` case for case, including that file's
`check()` helper — `plainToInstance` then `validate(instance, { whitelist: true, forbidNonWhitelisted: true })`,
i.e. the real pipe's behaviour, with no Nest bootstrap and **no database**:

| payload | assertion |
|---|---|
| `{}` — the manager queue's own body (`HrLeaveApprovalView.tsx:106-118`) | `failed === []`, `reason` is `undefined` |
| `{ reason: null }` | accepted — the value `normalizeReason` maps to `null` |
| `{ reason: '  موافقم  ' }` | accepted and **trimmed** to `'موافقم'` |
| exactly 500 / 501 characters | accepted / `failed === ['reason']` |
| non-strings (`42`, `true`, `['a']`, `{note:'a'}`) | `failed === ['reason']` |
| undeclared fields (`actorId`, `stepId`, `status`, `decision`) | `failed === [that field]` — `@IsOptional()` must not have made the DTO an open object |

A second `describe` pins **that the mandatory path was not loosened** (`RejectLeaveRequestDto` refuses `{}`, `''`,
`'   '`, 501 chars and a non-string, and accepts a stated reason), mirroring `mission-approval.dto.spec.ts:84-99`.

### 2.3 T4 — the service write path (`apps/api/src/modules/hr/leave/leave-approval.service.spec.ts`)

`normalizeReason` is `private static` (line 659): it trims, returns `null` when nothing is left, and throws
`ConflictException('A rejection must state a reason.')` for a blank `REJECT`. The file already builds the service
from hand-made stubs (`build()`, lines 85–125) with no Prisma fake — the right home for T4. Two ways to reach it,
in preference order:

1. **through the public write path, on the existing harness** — `approve(actor, id, undefined)` asserts that
   `approvals.recordDecision` received `decisionReason: null`; `reject(actor, id, '   ')` asserts the refusal.
   Cleaner, **but** the write path also calls `this.audit.buildOutboxPayload` (Phase B2.5) while the current
   `audit` stub has only `record`, so the harness needs a small, test-only extension whose exact size is to be
   **established in the window, not guessed here**.
2. **fallback** — reach the private static through a typed cast in the test, asserting the same two facts with no
   harness growth at all.

Either shape is pure: no connection, no migration, no seed.

### 2.4 T6 — the stale block in `apps/api/test/hr.e2e-spec.ts` (correct it; do not delete it)

The block is `it('records ACTS rather than database writes, and offers no approval act to record')`, **lines
3453–3580**. Its *premise* — "there is no approval act to record" — belongs to the pre-Phase-54-E world, and this
preflight measured **six** false assertions inside it (7.20G said three). Stating them exactly matters, because the
correction has to keep its teeth:

| line | asserts today | measured truth (`hr_db` / `core_db`, `15:21Z`) |
|---|---|---|
| 3520 | `LeaveRequestStatus` is exactly `['PENDING','CANCELLED']` | **four** members, in `enumsortorder`: `PENDING, CANCELLED, APPROVED, REJECTED` |
| 3545–3554 | `LeaveRequest` has no `approved_at` | it **exists** — the table is 15 columns: `approved_at, cancelled_at, created_at, employee_id, end_date, end_time, id, leave_type_id, reason, rejected_at, start_date, start_time, status, tenant_id, updated_at` |
| ″ | no `rejected_at` | it **exists** |
| ″ | no `approver_id`, `decided_at`, `decided_by`, `rejection_reason` | still **absent** — keep these four and sharpen their meaning: the request records **when** a decision happened, while **who** decided lives on `LeaveApprovalStepInstance`, which is where the actor and the permission are checked |
| 3561–3567 | `POST :id/approve` and `POST :id/reject` are **404** | both routes exist — `leave-requests.controller.ts:310` and `:329`, each `@HttpCode(200)` and `@Roles(Permissions.HR_LEAVE_APPROVE)`; the surviving, **stronger** assertion is the authorisation fact: an actor without `hr.leave.approve` is refused with **403**, never 404 |
| 3568 | `hr.leave.approve` is `null` in the catalogue | the row exists — `hr.leave.approve`, id **`hr-leave-approve`**, present since `2026-10-14T06:01:24Z` |
| 3571 | the `hr.leave.*` family counts **2** | **5**: `hr.leave.approve`, `hr.leave.manage`, `hr.leave.read`, `hr.leave.read.self`, `hr.leave.read.team` |

What must **not** change is the block's real subject, which is still true and still worth having: the trail records
**acts, not writes** (lines 3459–3509 stay as they are). The correction replaces only the obsolete half — with the
measured values above — and inverts the field-catalogue clause into its sharper form.

**Honest limit:** this is a *source* edit; **executing** that file is a different act, and §3 is why it may not
happen inside a window that forbids database writes.

### 2.5 Explicitly out of scope

Mission DTOs and `mission-approval.dto.spec.ts`; `leave.dto.ts` and `attendance.dto.ts` (the shared `TrimmedReason`
lives there and is not edited); RBAC DTOs, guards, constants; all of `prisma/**` (schemas, migrations, seed);
`apps/web/**`; every unrelated spec; and R1/R2 in any form.

---

## 3. The conflict this preflight found: **the e2e harness is itself a writer**

This is the finding that makes §5's decision A2 necessary, and it is the reason T5 and T6 cannot simply be "run" in
an HR-only window. Read in source, not inferred:

| what | where | why it matters here |
|---|---|---|
| `npm run db:migrate` on every e2e run | `apps/api/test/global-setup.ts:50` | the harness applies **migrations** before the first test |
| `npm run db:seed` on every e2e run | `global-setup.ts:57`, with `E2E_SEED_OPT_IN: '1'` and `E2E_SEED_ALLOWED_DBS: 'core_db,cms_db,…,observability_db'` | the harness **seeds** the Development databases |
| the seed's replay is R1's write surface | `apps/api/prisma/seed.ts:219` → `replaySeedOwnedMigrationProvisioning`, verified at `:281` | it is the **68 missing `RolePermission` rows** of 7.20H/7.20I, executed verbatim from the migrations |
| and one `User` write | `seed.ts:232-251`, `update: { passwordHash, updatedAt, tenantId }` at `:237` | the same `User` UPDATE 7.20I §3 flagged as the reason R1 must not be run casually |
| three guards, all of them honest | `seed.ts:15` (`NODE_ENV`), `:32` (`E2E_SEED_OPT_IN`), `:61`/`:70` (host + database allowlists) | **but** `E2E_SEED_ALLOWED_HOSTS` is *not* set by `global-setup.ts` — it passes through from the CI workflow's step environment. Locally the seed therefore refuses on an unset host allowlist, **unless an operator exports it** — and exporting it is exactly what would make the suite perform R1's write |

So there is a real, unstated contradiction between "run the targeted tests" and "no database migrations or direct
database writes": **running `hr-runtime.e2e-spec.ts` (T5) or `hr.e2e-spec.ts` (T6) is either impossible locally or
is R1.** That is a decision for the owner, not for this preflight, and §5 A2 puts it in three exact options.

Two smaller facts the same reading settles: `test/global-teardown.ts` deletes no table (its own comments say the
reset is "optional … can be extended"), so teardown is not the hazard — the *setup* is; and the e2e suites create
and delete their own tenants, employees and requests against the **live Development databases** (there is no
disposable database in this environment), so "an e2e run writes" is not limited to the seed line.

---

## 4. The window procedure, with this host's measured values filled in

Everything below is what the task's §4 asks for; the values are the ones measured in §1, and two host-specific traps
are called out.

**4.0 — the process manager, and how to drive it here.** The dev stack is PM2 (`pm2.dev.config.js`: `ariya-api` →
`scripts/run-api-dev.cjs` → `nest start --watch`). On this host PowerShell **refuses** the `pm2.ps1` shim
(`running scripts is disabled on this system`, measured), so every PM2 call must go through the `.cmd` shim:
`& "$env:APPDATA\npm\pm2.cmd" …` — otherwise PM2 reports a `SecurityError` that reads like a PM2 failure and is not.

| step | action | verification (the evidence, not the intent) |
|---|---|---|
| 1 | re-take the baseline **immediately before the stop** | the three pids (`ariya-api` wrapper, `nest --watch`, the `dist/main` child), listener `13001`, `GET /api/v1/health` + `/api/v1/ready`, and the `git status --porcelain` count. §1.1's numbers are from `15:19Z` and must **not** be reused: the watcher rebuilt itself mid-7.20I (§1.1) |
| 2 | stop the watcher | `pm2.cmd stop ariya-api` — one app stops the wrapper, the Nest CLI and the child together |
| 3 | **verify it actually exited** | `pm2.cmd describe ariya-api` status `stopped` **and** all three pids absent from `Win32_Process` **and** nothing listening on `13001`. If any of the three is alive: stop here and report — **never kill a PID that has not been verified** |
| 4 | apply the §2 diff | capture `git diff` for the touched files before and after, as the record. Editing `apps/api/src/**` with the watcher stopped is the entire point of step 2 |
| 5 | run the targeted tests (A2 decides which set) | pure specs only, from `apps/api`: `node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runInBand src/modules/hr/dto/leave-approval.dto.spec.ts src/modules/hr/leave/leave-approval.service.spec.ts`. Scoped type-check with `npx tsc --noEmit -p apps/api/tsconfig.json` (it covers `src/**/*` — and, being tsconfig-driven, **not** `test/`, whose e2e file needs the flag set `jest-e2e.json` inlines: `esModuleInterop`, `allowSyntheticDefaultImports`, `experimentalDecorators`, `emitDecoratorMetadata`, `moduleResolution node`, `module commonjs`, `target ES2021`). Lint the four touched paths with `eslint` directly; do not run the whole `lint` script |
| 6 | restart **only** through the process manager | `pm2.cmd restart ariya-api` |
| 7 | verify the *new* identity, not a status word | three new pids (all different from step 1), `13001` listening, `GET /api/v1/health` **200**, `GET /api/v1/ready` **200** with every check `true`, and the new pid's `"Nest application successfully started"` line in `logs/api-out-2.log`. **PM2's `online` is not evidence and is not accepted as such** |
| 8 | if it does not recover | stop, report the exact failure (`pm2.logs`, the error log, the `/ready` body if any), do not proceed to acceptance. No further kills, no restart loop |

**The window's own risk, stated plainly.** Step 4 writes under `apps/api/src`, which is why §1.2 matters: the point
of stopping first is that the edit is *not* applied by a watcher mid-flight. Rollback is a revert of the diff; the
fix itself creates no data — but the **acceptance run does**: one step decision and its audit rows in
`hr_db`/`core_db`, which a revert neither does nor should undo, because the decision was a legitimate act.

---

## 5. The three decisions this preflight cannot make for you

### A1 — the window itself (`G-1`)

> **Authorise:** stop `ariya-api` (which stops the Nest watcher and the API process), edit `apps/api/src` as §2.1–§2.3
> describe, restart it **once** through PM2, verify `/api/v1/health` + `/api/v1/ready`, at a time you name.

Nothing in the repository records this authorisation. 7.20E §4.5 states the rule this whole sequence has followed —
*"do not treat a past decision as runtime permission"* — and 7.20G §3.7 / 7.20I §5.5 only ever reached
`READY FOR G-1 REQUEST`. This document does not change that status; it **is** the request.

### A2 — which tests may run, given §3

The task asks for T1–T6 to be run and forbids database migrations and writes. **§3 shows those two cannot both hold
for T5/T6.** Pick one:

| option | what it means | consequence |
|---|---|---|
| **A2-a (recommended)** | the window runs the **pure** tests only (T1–T4: new + extended specs, scoped type-check, scoped lint, and the T6 *source* correction), and the **execution** of `hr-runtime.e2e-spec.ts` / `hr.e2e-spec.ts` waits for a window in which R1's effect is a decision rather than an accident | no database is touched by the test run; T5/T6 evidence reads `NOT EXECUTED — deferred, reason recorded` |
| **A2-b** | the window also exports `E2E_SEED_ALLOWED_HOSTS` and runs T5/T6 | that run **performs R1**: the seed replays the 68 `RolePermission` INSERTs and re-writes the bootstrap `User` (`passwordHash`, `updatedAt`, `tenantId` — `seed.ts:237`). It would make the RBAC `403`s disappear as a side effect of a test, and would make the next reconciliation uninterpretable |
| **A2-c** | stop after the pure tests, and schedule the e2e run **after** R1 is decided and its grant delta re-measured | the same outcome as A2-a on the timeline, but as an explicit later step instead of a deferral |

### A3 — the live acceptance write

> **Authorise:** the UI acceptance creates **one real decision** — a `LeaveApprovalStepInstance` row moving to
> `APPROVED` with `decision_reason IS NULL` (the first such row in this environment: today's four NULL reasons are
> all on `ACTIVE` steps, where the CHECK requires NULL — 7.20I §5.4), the `LeaveRequest`'s status, the audit rows in
> `core_db`, and one `request.status_changed` event.

No user is created and no permission is granted: the fixtures already hold an authorised manager, and 7.20F proved
the whole path live. Confirm this write is in scope — or the phase stops at "the code is fixed and the pure tests
are green", with 7.20G §3.6's live criteria recorded as unproven rather than claimed.

---

## 6. Scheduled Phase 7.15 — status only, no interaction

| | |
|---|---|
| Task | `sched_80d2c221-1b6d-4da0-8f44-83a3fb59487a`, *"PHASE 7.15 follow-up — historical outbox outcome collection (read-only)"* |
| State | `enabled: true`, `nextRunAt` epoch `1793204100000` = **`2026-10-28T16:15:00.000Z`** |
| At this document's last clock | `15:22:12Z` → **53 minutes still to run** → **`PENDING BY SCHEDULE`** |
| This phase's interaction | **none.** Not triggered (`run_now` refused as an action), not cancelled, not rescheduled, not disabled, prompt not edited, no duplicate created. Only `list` was called, which is a read |
| When its result may be read | **after** `16:15:00Z`, from its own report (`docs/reports/PHASE-7.15-HISTORICAL-OUTBOX-OUTCOMES.md`) once its scheduled run has written it. The 7.15A report is a different phase and does **not** stand in for it |

---

## 7. What this preflight did — receipts, and what it did not do

**Read (read-only).** `apps/api/src/modules/hr/dto/leave-approval.dto.ts`; `.../dto/mission-approval.dto.spec.ts`;
`.../leave/leave-approval.service.spec.ts` (head) and `leave-approval.service.ts` (`normalizeReason`);
`.../leave/leave-requests.controller.ts:296-339`; `apps/api/test/hr.e2e-spec.ts:3440-3580`;
`apps/api/test/global-setup.ts`, `global-teardown.ts`; `apps/api/prisma/seed.ts`;
`apps/api/package.json`, `tsconfig.json`, `jest-e2e.json`; `apps/api/.env.local` (**`PORT` line only**, no secret
printed); `pm2.dev.config.js`, `scripts/run-api-dev.cjs`; `docs/reports/PHASE-7.20G` (§1–§3.7) and
`PHASE-7.20I` §5.

**Measured.** `pm2 jlist` / `pm2 describe` / `Win32_Process` command lines / `Get-NetTCPConnection` (runtime
identity, §1.1); `logs/api-out-2.log` tail and its reload history; mtimes across `apps/api`;
`GET /api/v1/health` and `GET /api/v1/ready`; and four `SELECT`-only statements under `BEGIN READ ONLY`
(`LeaveRequestStatus` members, `LeaveRequest` columns, the `hr.leave.*` catalogue rows in `core_db`, the grant
census by role — `SUPER_ADMIN` 75, `ADMIN` 16, `EMPLOYEE` 7, unchanged from 7.20I).

**Wrote:** **this file, and nothing else.** No API source edit, no test edit, no `pm2 stop`/`restart`/`reload`, no
migration, no seed, no direct database write, no credential/role/permission change, no git stage/commit/push/stash/
reset/checkout, no `.env` change, no generated-client sync. The 7.15 schedule is untouched.

**Not established here (and not claimed).** Whether the fixed DTO makes the queue's button work end to end (that is
the window's acceptance, §4 step 8); whether `hr.e2e-spec.ts` passes after the §2.4 correction (unexecuted by
design — §3); the cause of the out-of-scope file changes that made the watcher rebuild at `15:02:52Z` (§1.1); and
everything belonging to R1 and R2, which stay exactly where 7.20I left them.

---

## 8. What happens on your answer

| your answer | this phase does |
|---|---|
| **A1 = open the window** (with A2-a or A2-c) | stop → verify → apply §2.1–§2.3 (+ the §2.4 source correction) → run the pure specs, scoped type-check and lint → restart → verify `/api/v1/health` + `/api/v1/ready` and the new pids → live acceptance if A3 allows → write `docs/reports/PHASE-7.20J-HR-LEAVE-FIX-AND-ACCEPTANCE.md` with the diff, the test results, the before/after process evidence and the 7.15 status |
| **A1 = hold** | nothing is applied; this preflight stands as the review, and the change set waits |
| **A2 = b** | the window additionally exports `E2E_SEED_ALLOWED_HOSTS` and runs T5/T6 — recorded explicitly as *"this run performed R1's seed write"*, so R1's own reconciliation can never be misread afterwards |
| **A3 = no** | the fix and the pure tests still land; the five live criteria stay `NOT EXECUTED`, and the phase report says so rather than implying acceptance |

**Nothing in this document is a claim that the HR Leave defect is fixed.** It is a claim that the fix, its tests, its
runtime procedure and its side effects are known precisely enough to be authorised.





---

## 9. Authorisation — RECORDED (`2026-10-28T15:28:46Z`)

The owner's decision, taken in session at `15:28Z`, quoted as given (translated for this record; the original is
Persian):

| # | decision | recorded value |
|---|---|---|
| **A1** | the controlled window | **GRANTED** — "open the limited change window and perform the API stop/restart **only according to the approved procedure**". §4's eight steps are that procedure, unchanged |
| **A2** | which tests | **`a`** — "run tests T1–T4, correct the T6 negative test to the real state of the permissions, and check one real manager decision in the UI". T5 and T6 are therefore corrected **at source** and **not executed** |
| **A3** | the acceptance write | **GRANTED** — one real manager decision, verified in the UI |
| — | R1 | **REFUSED** — "do not run R1 or the seed: besides the 68 grants, the seed also performs a `User UPDATE` and can rewrite the development administrator's password." This preflight agrees with that reasoning independently (§3) |
| — | the gate itself | the owner restated it — "if explicit authorisation to stop/restart the API is not yet recorded, stop before the first API edit and obtain it" — and this phase honoured exactly that: it stopped, asked, and only then opened the window |

Consequences this record fixes for the rest of the phase: `E2E_SEED_ALLOWED_HOSTS` is **not** exported and no e2e
file is executed (§3 A2-a); the acceptance run's single decision (§5 A3) is the only data this phase will create;
and the grant census must read identically before and after the window — `SUPER_ADMIN` 75, `ADMIN` 16, `EMPLOYEE` 7,
`RolePermission` 98 — because nothing in this phase writes a grant.

<!-- CONTINUE -->

