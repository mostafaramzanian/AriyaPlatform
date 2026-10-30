# PHASE 7.17B-PREP — EXECUTION PLAN FOR THE AUDIT-CONSUMER IMPLEMENTATION

**Scope:** turn the owner-signed design of `PHASE-7.17A-AUDIT-CONSUMER-DECISION-CLOSURE.md` (§17, register
A1–A5) into a run-ready plan — the exact file set, a byte-exact WIP baseline, the 18-group test run sheet and
the stop/restart checklist — **without changing product source and without activating any runtime**. Workspace
`E:\Ariya-Dev`, branch `ui-redesign`, HEAD `6ebdb4cab95fe757caa791705449156e3ca13481`.

**Status: PREPARATION COMPLETE — the execution gate stays CLOSED.** The separately scheduled PHASE 7.15
collection has **not** run (`PENDING`, §1), so no file under `apps/api/src` was edited, no queue or binding was
touched, no service was started, stopped or reconfigured, and no test was executed. The plan below is ready to
execute the moment the gate opens; **nothing in it was executed by this phase**.

## Guardrails, as executed

| guardrail | how it was honoured |
| --- | --- |
| work only in `E:\Ariya-Dev` on `ui-redesign` | every read and the one write are inside this workspace; `E:\ERP`, Production services/containers/backups, `publish-work` and production PM2 output were never accessed |
| preserve all WIP; no stage/commit/push/stash/reset/checkout | no git state-changing command was issued; `git status`/`diff`/`rev-parse` only (§9) |
| do not edit `apps/api/src` or `apps/web/src` | no write of any kind under either tree; the only new file is the deliverable in `docs/reports` (§9) |
| do not change schema, migrations, env files, queues, bindings, broker policies or runtime configuration | none were created, deleted or altered; broker data was not queried at all (0 broker calls) |
| do not start/stop/restart/reconfigure API, watcher, relay, consumer, broker or workers | **no mutating command was issued.** `pm2 jlist` was read once (read-only, fields filtered) and Windows' listener table was sampled; both are observations |
| do not publish, replay, drain, acknowledge or mutate any historical Audit event | no message was published, consumed, acked, nacked, replayed or drained; no `rabbitmqctl` command was run |
| do not modify the nine, the 7.14 probe, the 7.19 demonstration records or retained comments | no database statement of any kind was issued in this phase (0 `psql` invocations) |
| do not interfere with the scheduled 7.15 automation | the schedule was **read** through the scheduler's list operation and not triggered, rescheduled, paused, resumed, edited or cancelled |
| never include tokens, credentials, passwords, cookies or auth headers in artifacts | no `.env`/`.env.local` was read or copied; no connection string, token or header appears in this report or in the baseline archive (§3) |

---

## §0 — What this phase is, and what it is not

It is the **preparation** the owner asked for: the implementation file set, the byte baseline that protects the
existing WIP, a non-speculative run sheet, and the sequencing that keeps a live Development runtime out of the
blast radius. It deliberately repeats **no** forensic work already recorded in 7.7–7.14 and re-measures only what
a plan must own (file bytes, hashes, line endings, compile-program membership, command surface).

It is **not** implementation. Two claims are therefore absent on purpose and must not be read into this
document:

- **the Audit Consumer is still defective** — the code still `nack`s unbounded (`audit-ingest.consumer.ts:166`,
  `:173`) and still destroys `AUDIT_ACTOR_UNRESOLVED` (`:215`). Nothing here fixes it;
- **7.15's result is still unknown** — §1 records `PENDING` and nothing in this plan depends on an inference
  from the accelerated run (§1.3).

## §1 — Step 1: the 7.15 schedule, read without touching it

### 1.1 The scheduler's own answer

| field | value | meaning |
| --- | --- | --- |
| schedule id | `sched_80d2c221-1b6d-4da0-8f44-83a3fb59487a` | the one-time read-only 7.15 outcome collection |
| name | `PHASE 7.15 follow-up - historical outbox outcome collection (read-only)` | as created |
| `enabled` | `true` | untouched by this phase |
| `nextRunAt` | **2026-10-28T16:15:00Z** | still in the future: observed 2026-10-28 06:57:31Z, i.e. **≈ 9.3 h** ahead |
| run mode / workspace | `act`, workspace `C:\Users\ramza\.cline\schedules` | the collection writes its outcome into the repository report, not here |
| completed result | **none available** | the scheduler lists no finished run for it |
| state, as this phase records it | **`PENDING`** | per the brief's instruction for an uncompleted run |

Not done, and stated as an explicit negative: the schedule was **not** triggered, rescheduled, paused, resumed,
edited or cancelled, and no run was launched by hand.

### 1.2 The report it will write, read at the same instant

`docs/reports/PHASE-7.15-HISTORICAL-OUTBOX-OUTCOMES.md` (283 lines) still carries, at line 10:

> `**Status: PRE-FLIGHT VERIFIED — OUTCOMES PENDING BY SCHEDULE for all nine events (section 3).**`

and at line 79 `**Status per event: `PENDING BY SCHEDULE` (9 of 9).**`, with the outcome table in its section 11
still empty (rows 265–273: "not yet due"). So the two independent instruments agree: **the 7.15 collection has
not reported**, and 7.17 §10-1 remains open.

### 1.3 The distinction the brief insists on, restated

`docs/reports/PHASE-7.15A-ACCELERATED-OUTBOX-OUTCOMES.md` (492 lines) reads at line 11 —
`**Status: COMPLETE — 9 of 9 events `AUDIT PERSISTED`.**` — and that is a **different** piece of evidence: 7.15A
was an owner-authorised acceleration of the nine rows' `next_at`, not the scheduled collection. This phase
therefore records `PENDING` for 7.15 and **infers nothing** from 7.15A: the nine's durable rows are 7.15A's
finding, the *scheduled* confirmation is still owed, and the gate stays closed until it is recorded.

---

## §2 — Step 2: the exact implementation file set (three files, no fourth)

Taken from 7.17A §8's first table and §10's ten steps, mapped onto the signed register (§17.1). Paths are
repository-relative; line anchors are the **current** working-tree lines, measured today.

### 2.1 The set

| # | file | intended change (what, not how) | approved decision it implements | directly affected existing test file(s) | watch risk | channel / queue / consumer impact |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `apps/api/src/platform/audit/audit.contract.ts` (699 lines, 33 643 B) | add `AUDIT_RETRY_QUEUE = 'platform.audit.retry'`, `AUDIT_RETAINED_QUEUE = 'platform.audit.retained'`, `AUDIT_ATTEMPT_HEADER = 'x-audit-attempts'`, the disposition header name, `AUDIT_MAX_ATTEMPTS = 100`, `AUDIT_MAX_BACKOFF_MS = 300_000`, `auditRetryDelayMs(n)`; extend the comment beside `auditRejectionDisposition()` (`:113-120`) so it states it answers *"is a retry likely to succeed?"* and **not** keep-vs-destroy (7.17A §10 step 1) | **A2a** (the bound) + **A2b/A3** (the two queue names the mechanism needs) | `audit.contract.spec.ts` (already WIP-modified, +119 lines) — §11 mandates **no** new case there, so the existing cases are the fence | **HIGH** — inside the compile program: a save rebuilds `dist` and restarts the API child, i.e. every edit is a deployment (7.17A §17.3) | declares **names only**. No queue is created by this file; no exchange and no binding is touched |
| 2 | `apps/api/src/platform/audit/audit-ingest.consumer.ts` (220 lines, 10 433 B) | (a) two `assertQueue` calls in `setup` — retry queue durable with `x-dead-letter-exchange: ''` + `x-dead-letter-routing-key: AUDIT_INGEST_QUEUE`, retained queue durable with no arguments, **and the ingest declaration left argument-free**; (b) a second channel used only for publishing, created with `json` **unset**; (c) the ack-layer disposition branch of 7.17A §4.3 — defer → publish → await confirmation → `ack`; at the cap → publish to retained → await confirmation → `ack`; unconfirmed publish → `nack(message, false, true)`; (d) the attempt-counter read from the header (absent / non-numeric / negative ⇒ 0); (e) the new stages `consume.deferred` and `consume.retained`; (f) `onModuleDestroy()` extended to close the publish channel too | **A2a, A2b, A3, A4** (3b/3c stay deferred, so the DLX lands on the retry queue only) | `audit-ingest.consumer.spec.ts` — §11 cases 7–17 plus the re-pointed expectations (§4.3); the four relay specs must stay untouched and green | **HIGH** — this file **is** the live ack policy; a half-written save would immediately govern `platform.audit.ingest` | **new**: the consumer becomes a publisher, but only to `platform.audit.retry` / `platform.audit.retained` — never to `domain_events`; `platform.audit.ingest` keeps its binding and gains **no** second consumer |
| 3 | `apps/api/src/platform/audit/audit-ingest.consumer.spec.ts` (456 lines, 20 343 B) | the §11 cases (7–17 new cases inside the existing `describe('the ack policy: what the broker is told (§13/§14)')` block at `:249`; case 15 extends the wiring block at `:201`) plus the expectation re-pointing in §4.3 | **A2a, A2b, A3** (the falsifiable form of files 1–2) | itself; it imports the contract, so the new constants must exist before it compiles | **LOW, and not relied upon** — `apps/api/tsconfig.json` excludes `**/*spec.ts` from the compilation program, so a spec-only edit is expected **not** to trigger a rebuild; the plan does not depend on that (§2.3) | none — a spec declares nothing |

**No fourth file.** `platform-audit.service.ts`, `platform-audit.module.ts`, the four relay services, the four
`AuditOutbox` schemas, every `prisma/**` schema and migration, `notifications/notification.publisher.ts` (reused
only for `resolveRabbitMqUrl`) and `observability/**` are **fences** for 7.17B for the reasons 7.17A §8's second
table already records: the defect is in the ack policy, not in the write path.

### 2.2 The change surfaces, named concretely

| surface | before 7.17B | after 7.17B (planned) |
| --- | --- | --- |
| exchanges | `domain_events` (topic, durable), re-declared idempotently by `setup` (`audit-ingest.consumer.ts:152`) | **unchanged** — no new exchange, and that is A4's refusal of 3c |
| queues | `platform.audit.ingest` (durable, no arguments, `:153`) | **+** `platform.audit.retry` (durable, DLX back to ingest) **+** `platform.audit.retained` (durable, no arguments, **no consumer** — A3) |
| bindings | `platform.audit.ingest` ← `domain_events` on `audit.#` (`:154`) | **unchanged**; the two new queues are reached by *publish*, not by binding, which is exactly why no delete/re-create is needed (7.17A §4.2) |
| channels | one (`json: true`, `:146-150`), used for setup and consume | two: the ingest channel unchanged, plus a publish-only channel with `json` **unset** so the delivered bytes are republished byte-for-byte (A2b) |
| `AUDIT_WRITE_FAILED` disposition | `nack(message, false, true)` — immediate, unbounded requeue (`:166`) | publish to retry with `expiration: auditRetryDelayMs(n)`, `persistent: true`, header `x-audit-attempts: n+1`, **then** `ack` |
| attempt `n ≥ 99` | unreachable — no cap exists today | publish to retained (no expiration), **then** `ack`; stage `consume.retained` (A2a's bound made terminal by A3) |
| `AUDIT_ACTOR_UNRESOLVED` | `dropped` ⇒ `ack` — **the event is destroyed** (`:215`) | kept: publish to retry, **then** `ack`; stage `consume.deferred` |
| unparseable bytes / legacy envelope / tenant-less envelope | `ack` as dropped — poison is not requeued (`:190-208`) | **unchanged** — the fence |
| retry language | relays carry 100 attempts and `min(300 s, 60 s · n)` (`hr-audit-outbox-relay.service.ts:50-51`, `:243`) | the consumer adopts the **same** curve *from the contract*, so "one platform, one retry language" is a property of one file (A2a relay parity) |
| observability | stages `consume.rejected`, `consume.unexpected`, `consumer.unconfigured` | + `consume.deferred`, `consume.retained`; existing stage names are **extended, never renamed** (7.17A §10 step 6); **no counter** — A5 is signed as "none" |
| database | the consumer performs no DML of its own (7.17A §9) | **unchanged** — still no `INSERT`/`UPDATE`/`DELETE`; the only write path remains `record()` |

### 2.3 Watch-trigger risk, measured rather than assumed

| evidence | measurement | consequence for the window |
| --- | --- | --- |
| how the API runs | pm2 `ariya-api` — pid `25264`, `status=online`, `restarts=31`, up since `2026-10-28T04:00:57Z`, `cwd=E:\Ariya-Dev`, script `scripts\run-api-dev.cjs`, pm2-level `watch=false` | the watcher lives **inside** the process tree, not in pm2's file watch: pm2's `watch=false` proves nothing about it, so `pm2 stop` is the correct stop and the proof must be independent of pm2's own flag |
| what that wrapper does | `scripts/run-api-dev.cjs`: preloads `apps/api/.env.local` (guarded `dotenv`, `override: false`), runs `prisma:generate` **once per invocation**, then spawns `node <nest cli> start --watch` with `cwd=apps/api`, `NODE_ENV=development` | every invocation of the wrapper also regenerates Prisma clients — an input to R4 (deliberate restart) and a second reason the restart is a separate, owner-gated action |
| who actually holds the API port | `:13000` LISTENING with owner pid **25876** (the nest child), while pm2 reports pid 25264 | "the API is stopped" is a claim about pid 25876 and port 13000, so the proof samples the listener, not only pm2 |
| is the compilation program defined? | **no `nest-cli.json` exists** in the workspace or the repository root (only inside `node_modules`, in unrelated packages) | `nest start --watch` runs with CLI defaults: the `tsconfig.json` sitting beside it, i.e. `apps/api/tsconfig.json` |
| what that tsconfig compiles | `include: ["src/**/*"]`, `exclude: ["node_modules","dist","test","**/*spec.ts"]` | edits to **files 1 and 2 will** rebuild and restart the API; a **spec-only** edit is outside the program and is *expected* not to — an expectation this plan explicitly refuses to rely on |
| the live consequence | `platform.audit.ingest` carries a live consumer (`consumers = 1`, 7.17A §17.3) | every save is a deployment of whatever is on disk at that instant — which is why the watcher is stopped **first**, not "once the edits are ready" |

---

## §3 — Step 3: the byte-exact WIP baseline

### 3.1 Where it is, and what is in it

Location: **`%TEMP%\aria-717b-prep-baseline`**
(`C:\Users\ramza\AppData\Local\Temp\aria-717b-prep-baseline`), created 2026-10-28 06:59:28Z. It is a **new**
directory: the earlier evidence files (`%TEMP%\aria-717a-*.sql`, `%TEMP%\aria-717b-jest-*.{out,err}`,
`aria-717b-tsc.out`, `aria-717b-core*.sql`) were **not** touched or overwritten.

| artifact | content |
| --- | --- |
| `audit.contract.ts.baseline` | byte copy of file 1 as it stands **now** (WIP included) |
| `audit-ingest.consumer.ts.baseline` | byte copy of file 2 |
| `audit-ingest.consumer.spec.ts.baseline` | byte copy of file 3 |
| `aria-717b-prep-baseline-contract.diff` | `git diff HEAD -- …/audit.contract.ts` (9 106 B) — the uncommitted WIP this baseline contains |
| `aria-717b-prep-baseline-inventory.txt` | the inventory below, plus the folder view, the runtime snapshot and the secrets note |

Inventory revision note, stated for honesty: rev 1 of the inventory double-counted the LF byte of every CRLF
pair, so its `lone_lf` values were wrong. Rev 2 re-counted single-pass; the three `.baseline` copies were never
rewritten and were re-verified against their SHA-256 at that moment. Nothing else changed between the revisions.

### 3.2 Fingerprints (no secret content: three `.ts` sources only)

| file | bytes | SHA-256 | line endings | encoding | mtime (local) | git status | `git diff HEAD` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `apps/api/src/platform/audit/audit.contract.ts` | 33 643 | `A42DD91F4114867F1112DF53C0623F101A229E6F75A2E0175022DA9739984297` | 699 CRLF, 0 lone CR, 0 lone LF | UTF-8, **no BOM** | 2026-10-27 21:17:30 | modified (` M`) | **+120 / −1** |
| `apps/api/src/platform/audit/audit-ingest.consumer.ts` | 10 433 | `D0E57894C8D7BD418D0A18124E75B92F784A858CB75F383FC3110044A598111F` | 220 CRLF, 0 lone CR, 0 lone LF | UTF-8, **no BOM** | 2026-10-14 09:26:25 | clean | empty |
| `apps/api/src/platform/audit/audit-ingest.consumer.spec.ts` | 20 343 | `BC4E1AE479851DA49CB411C60AF76473754B8AA1A3652A66D0413B9B2E99BFC3` | 456 CRLF, 0 lone CR, 0 lone LF | UTF-8, **no BOM** | 2026-10-14 09:26:25 | clean | empty |

Each copy's SHA-256 equals its source's SHA-256 (checked at creation, and again at rev 2): the baseline is
byte-exact, not a re-typed approximation.

### 3.3 The discrepancy check the brief requires

| expectation from 7.17A | measured now | verdict |
| --- | --- | --- |
| §8 names exactly three files: `audit.contract.ts`, `audit-ingest.consumer.ts`, `audit-ingest.consumer.spec.ts` | the same three paths exist and are the three in §2.1 | **no drift** |
| §17.5: `audit.contract.ts` carries "**+121 uncommitted lines**" of 7.12/7.13 work, still with a previous day's mtime | `git diff --stat HEAD` = `121 +++++…` (`1 file changed, 120 insertions(+), 1 deletion(-)`), mtime 2026-10-27 21:17:30 local | **consistent** — 121 is the changed-line count, not a second insertion count; the WIP has not moved since 7.17A |
| §15.1: the working tree's audit folder is 5 modified files, `git diff --stat HEAD` = **+744 / −42** | the same 5 files, the same `+744 / −42` | **consistent** — no WIP was added, reverted or staged between 7.17A and this phase |
| §17.5: `HEAD` has no `auditRejectionDisposition` | the identifier is absent from `HEAD`'s copy (the WIP delta is the only source of it) | **consistent** — so file 1's diff must be taken against the baseline, not against `HEAD` |
| the brief's "if the paths differ from 7.17A, stop preparation for that path" | nothing differs | **no path stopped** |

### 3.4 What is deliberately *not* in the archive

No `.env`, no `.env.local`, no `RABBITMQ_URL`, no database URL, no password, token, cookie or auth header — the
transfer surface is three source files whose only credential is a *reference* (`resolveRabbitMqUrl()` reads the
environment at runtime). `git diff` output is textual source; it was checked to be free of credential-shaped
lines before being written.

### 3.5 How the baseline is used in the window (three rules)

1. **Diff against the baseline, not against `HEAD`**, for file 1 — otherwise the 7.12/7.13 WIP appears as 7.17B's
   work and the review cannot tell the two apart. Files 2 and 3 may be diffed either way (they are clean).
2. **Recovery is a copy, not a git command.** If an edit has to be undone before the restart, restore the file
   from `%TEMP%\aria-717b-prep-baseline\<file>.baseline` — `git checkout`/`stash`/`restore` remain forbidden
   (they would destroy the WIP the baseline exists to protect).
3. **Re-verify before the first edit.** At window open, re-hash the three working-tree files and compare to §3.2.
   A mismatch means the WIP moved after this plan was written: **stop**, re-baseline, and report — do not
   "carry on with a small difference".

---

## §4 — Step 4: the 18-group run sheet (a plan, not a run)

**Nothing in this section has been executed by this phase.** The brief's Step 4 asks for a non-speculative
sheet, and that is what follows: for every group, the anchor in the current spec, the harness it needs, the
exact expectation, and the evidence to capture if it fails. All 18 groups live in **one** spec file and are
**mock-only** — no broker, no database, no disposable schema, no network. That is not a shortcut: it is the
spec's own stated philosophy (`audit-ingest.consumer.spec.ts:15-23`, `:243-247`) that the ack policy is only
deterministically falsifiable without a socket.

### 4.1 How they are run, and how the exit code survives a 30-second shell cap

| step | command (working directory `E:\Ariya-Dev\apps\api`) | why it is the right command |
| --- | --- | --- |
| focused suite | `npm test -- src/platform/audit --runInBand` | the report's own gate (7.17A §10 step 7); `jest.rootDir` is `src` and `testRegex` is `.*\.spec\.ts$`, so this path selects exactly the 5 audit suites — 130 passing as last recorded (7.17A §17.4), of which 12 are the WIP's |
| relay fence | `npm test -- audit-outbox-relay --runInBand` | 4 suites / 51 passing as last recorded; they must be **untouched and green** (7.17A §10 step 8) |
| types | `node ..\..\node_modules\typescript\bin\tsc -p tsconfig.json --noEmit` | the same compiler the watcher would run, without emitting or restarting anything |
| lint | `npx eslint src/platform/audit/audit.contract.ts src/platform/audit/audit-ingest.consumer.ts src/platform/audit/audit-ingest.consumer.spec.ts` | scoped, so a pre-existing unrelated lint state cannot masquerade as 7.17B's regression |

**Timeout and exit-code strategy.** The interactive shell truncates at ~30 s, which is why 7.17A §17.4 had to
write streams to `%TEMP%\aria-717b-jest-*.{out,err}` and could not capture the exit codes. 7.17B must close that
gap, because "the suite exited 0" is the claim R1 rests on. The pattern:

```
Start-Process -FilePath 'cmd.exe' -ArgumentList '/c',
  'npm test -- src/platform/audit --runInBand > "%TEMP%\aria-717b-jest-audit.out" 2>&1 & echo EXITCODE=%ERRORLEVEL% >> "%TEMP%\aria-717b-jest-audit.out"'
  -WorkingDirectory 'E:\Ariya-Dev\apps\api' -NoNewWindow -PassThru
```

then poll the file for the `EXITCODE=` line. Budgets: focused suite **300 s**, relay fence **180 s**, `tsc`
**120 s**, lint **90 s**; a run that exceeds its budget is reported as a hang with its last output lines, never
as a pass. New file names (`aria-717b2-*`) so the 7.17A/7.17B evidence is not overwritten.

### 4.2 The run sheet — groups 1–9

| # | group (the claim it proves) | anchor in the current spec | setup | expected | fixture | if it fails, capture |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | **regression fence**: a valid event is acked, after the port sees it unchanged | `:257-263` (existing) | `deliver(envelope())`, port returns `recorded` | `ack` once, **no** `publish`, no `nack` | mock only | `ack`/`nack`/`publish` call lists verbatim |
| 2 | **fence**: a legacy envelope (no `contract`) is dropped and acked | `:265-281` | `deliver(event())` | `ack` once, `record` never called, `consume.rejected` + `AUDIT_CONTRACT_MISMATCH` | mock only | the logged object from `errorSpy` |
| 3 | **fence**: a tenant-less envelope is dropped and acked | `:283-291` | `deliver({...event(), tenantId: ''})` | `ack` once, `record` never called | mock only | same |
| 4 | **fence**: a replay is acked as success | `:327-340` | port returns `duplicate` | `ack` once, no `publish` | mock only | same |
| 5 | **fence**: a conflict is acked | `:342-355` | port returns `conflict` | `ack` once, no `publish` | mock only | same |
| 6 | **fence**: unparseable bytes are dropped and acked (never requeued) | `:421-435`, plus the non-event number `:437-454` | `deliverRaw('{ not json at all')`, then `deliver(42)` | `ack` once, no `nack`, `consume.rejected` with `body: 'unparseable'` (first) and without it (second) | mock only | the two logged objects side by side — their *difference* is the assertion |
| 7 | **transient, attempt 0 → deferred** | new case in the `:249` block | port returns `rejected` / `AUDIT_WRITE_FAILED`; no header | `publish('', AUDIT_RETRY_QUEUE, <the same Buffer>, { expiration: '60000', headers: { 'x-audit-attempts': 1, 'x-audit-disposition': 'AUDIT_WRITE_FAILED' }, persistent: true })`, **then** `ack`; **no** `nack` | mock only | `publish.mock.calls[0]` verbatim (queue, content, options) and the `consume.deferred` object |
| 8 | **transient, attempt 5 → the ceiling** | new case | header `x-audit-attempts: 5` | `expiration: '300000'`, header `6` | mock only | the options object, and the arithmetic (`min(300 000, 60 000·6)`) |
| 9 | **attempt 99 → the cap is terminal** | new case | header `99` | `publish('', AUDIT_RETAINED_QUEUE, <same Buffer>, { headers: { 'x-audit-attempts': 100, 'x-audit-disposition': … } })` — **no** `expiration`, since the artifact is not a delay — **then** `ack`; stage `consume.retained` | mock only | the options object (the absence of `expiration` is the assertion) and the retained log object |

### 4.3 The run sheet — groups 10–18

| # | group (the claim it proves) | anchor in the current spec | setup | expected | fixture | if it fails, capture |
| --- | --- | --- | --- | --- | --- | --- |
| 10 | **`AUDIT_ACTOR_UNRESOLVED` is KEPT, not destroyed** — the defect this phase exists to fix | new case, in the `:249` block | port returns `rejected` / `AUDIT_ACTOR_UNRESOLVED` | `publish` to the **retry** queue, **then** `ack`; stage `consume.deferred`; `consume.rejected` must not appear for this delivery | mock only | the publish call, the ack, and the *absence* of the old drop log — the pair is the evidence |
| 11 | **an unclassified rejection code is kept** (readiness §6 test 6) | new case | `rejected` with a code outside the vocabulary (e.g. `AUDIT_WHAT`) | defer — the same as group 10 | mock only | the code as logged, and the publish call |
| 12 | **raw-byte fidelity on the second channel** | new case | the body is delivered as a `Buffer`; the transport is deferred | the published `content` **is** a `Buffer` and `content.equals(delivered)`; the captured options for the publish channel have **no** `json: true` | mock only | both byte lengths, the first divergent offset, and the captured publish-channel options |
| 13 | **an unconfirmed publish is NOT acked** | new case, two variants | (a) the stub's `publish` rejects; (b) `publish` rejects via `options.timeout` | `nack(message, false, true)` and **no** `ack` — the broker keeps the event | mock only | the rejection object, `ack.mock.calls` (**must** be empty), and the log stage used |
| 14 | **an unexpected throw is now bounded** — replaces the old expectation | **replaces** `:357-370` | `audit.record` rejects | defer: `publish` to the retry queue **then** `ack`; stage `consume.unexpected` retained as the alarm | mock only | the old assertion's actual values, because this is the row where the report's "one changed expectation" claim is checked (§4.4) |
| 15 | **topology** — the two new queues, and the ingest queue still argument-free | new case, extending the wiring block `:201-217` | `startWithBroker()` | `assertQueue(AUDIT_RETRY_QUEUE, { durable: true, arguments: { 'x-dead-letter-exchange': '', 'x-dead-letter-routing-key': AUDIT_INGEST_QUEUE } })`, `assertQueue(AUDIT_RETAINED_QUEUE, { durable: true })`, `assertQueue(AUDIT_INGEST_QUEUE, { durable: true })`; a startup log naming the declared queues | mock only | all three `assertQueue.mock.calls` verbatim — the third is the compatibility property 7.17A §4.2 refuses to trade away |
| 16 | **only the ingest queue has a consumer** | new case | `startWithBroker()` | `consume` called **exactly once**, with `AUDIT_INGEST_QUEUE` | mock only | `consume.mock.calls` (length and queue names) — the assertion that a retry queue cannot become a second ingest path |
| 17 | **attempt counting is defensive** | new case, three sub-cases | header absent; header `'abc'`; header `-1` | attempt treated as **0** ⇒ `expiration: '60000'`, published header `1` | mock only | the three options objects; a `NaN` or a negative leaking into `expiration` is the failure mode to show |
| 18 | **an unconfigured broker is unchanged** | `:176-186` (existing) | `RABBITMQ_URL` deleted | no `connect`, no `assertQueue`, warn `consumer.unconfigured`, process keeps running | mock only | `mockConnect.mock.calls` (must be empty) and the warn object |

Groups 1–6 and 18 are the **fence** — they must stay green **unmodified**. Groups 7–17 are the new contract, and
group 15 is the one that fails loudly if a later change "simplifies" the topology by moving the DLX onto the
ingest queue.

### 4.4 Three things in the current spec that the approved report's §11 summary does not anticipate

These are **measured** today by reading the spec, not inferred. They are not design changes: the design is
A1–A5 signed. They are corrections to a planning sentence, and 7.17B must budget for them explicitly rather than
discover them mid-window.

| id | the approved report says | what the current spec actually contains | what 7.17B must do |
| --- | --- | --- | --- |
| **P-1** | §11 preamble: "**one** existing expectation changes" (case 14, the unexpected-throw case at `:357-371`) | **two** existing assertions encode the behaviour A2b replaces: `:293-308` ("RETRIES an environmental write failure, with requeue set") asserts `ack` **not** called and `nack` once with `[false, true]` — exactly the unbounded requeue A2a/A2b remove. After 7.17B an `AUDIT_WRITE_FAILED` publishes to the retry queue **and acks**, so the suite cannot be green with that assertion unchanged | re-point `:293-308` too, and record it as a **deliberate** second change: it asserts the behaviour under repair, not a regression. This is the row that decides whether the report's "one expectation" sentence is a typo or a missed case |
| **P-2** | §11 preamble: "no case asserts a nack except cases 13 and 18's predecessor paths" | `:310-325` ("never requeues a CONTRACT rejection…") asserts `ack` once and `nack` never for a post-validation `rejected` / `AUDIT_TENANT_MISSING`. Under the new disposition that event is **kept** (published to the retry queue), so the case still **passes** while its comment ("the failure must be *drop one event and log it* rather than redeliver it forever") no longer describes the code | re-point or re-comment it in the same pass. Left alone it is a *blind* fence: green, but no longer able to detect the publish it never looks for. Its passing status alone must not be quoted as evidence either way |
| **P-3** | §10 step 3 calls for "the publish channel (`json` unset) and its lifecycle"; §11 cases 12–13 assert on a publish stub | the harness **cannot observe a second channel**: `FakeChannel` (`:58-66`) has no `publish`; `channelOptions` is a **single** variable (`:92`) that `mockCreateChannel` overwrites on every call (`:125-128`, last-wins); `startWithBroker` (`:150-154`) therefore runs `setup` for whichever channel was created last, and the wiring assertions at `:202-226` would break | extend the harness **inside the same spec file**: capture channels as a pair (separate `ingestChannelOptions` / `publishChannelOptions`, or a list), and give the publish-channel fake a `publish` mock that can resolve, reject, or reject-via-`options.timeout`. This is the "isolated test capability that does not exist yet" of §6.2 — mechanical, but it must be planned, not improvised |

### 4.5 What 7.17B does **not** run

- **no broad or historical suite** — the 5 audit suites and the 4 relay suites only (7.17A §10 steps 7–8, §12 R1);
- **no e2e suite** (`jest-e2e.json`, `test/**`): none of it exercises the ack policy, and it needs live infrastructure;
- **no broker fixture in the unit tier.** The one end-to-end claim (7.17A §10 step 9 / §12 R3) needs a **live**
  broker and a deliberately restarted API, so it is a **separate** approval gate (§7), not part of this sheet;
- **no disposable database**: the consumer performs no DML, so no schema is required. If a future implementer
  concludes a disposable DB *is* required, that is a signal the design has changed — not a testing preference.

---

## §5 — Step 5: the safe sequence for the future implementation phase

**None of this was executed.** It is the sequence 7.17B will follow, with the exact measure that closes each
step — because §17.4 of the gate record already contains one **unattributed** rebuild/boot marker (six
`File change detected` lines at 06:38:56Z–06:42:17Z and an API child boot at 06:43:32Z with no pm2 command, no
`apps/api` write and `ariya-api` itself unrestarted). "I stopped it" is therefore not an acceptable claim in
this environment; every step below names the observation that proves it.

| # | step | exact action / measure | pass condition | evidence to keep |
| --- | --- | --- | --- | --- |
| 1 | **7.15's result is recorded** | read `docs/reports/PHASE-7.15-HISTORICAL-OUTBOX-OUTCOMES.md`: the status line at the top and the section-11 outcome table | the status line no longer reads "OUTCOMES PENDING BY SCHEDULE" and each of the nine is classified (SUCCESS / PENDING BY SCHEDULE / RETRYABLE / UNEXPECTED) with durable evidence | the two quoted blocks plus the collection's own `collected at` timestamp. The scheduler's "completed" flag alone is **not** the record |
| 2 | **the intended Development process and broker are the ones being touched** | `pm2 jlist` (name / pid / cwd / script only), the `:13000` listener's owner pid, `docker ps --filter name=ariya-dev-`, and a read-only `rabbitmqctl list_queues name arguments consumers`; confirm `apps/api/.env.local` **exists** (never print it) | `ariya-api` online running `scripts\run-api-dev.cjs` from `E:\Ariya-Dev`; `:13000` owned by a node child pid; the five `ariya-dev-*` containers up; `platform.audit.ingest` durable, **argument-free**, `consumers = 1` | the filtered pm2 lines, the listener row, the queue listing (today's snapshot for comparison is in §3.1/§3.2's runtime note) |
| 3 | **stop the watcher/API — only inside the approved window** | `pm2 stop ariya-api` (the pm2 shim path used read-only earlier is `%APPDATA%\npm\pm2.cmd`) | pm2 reports `stopped` | the command, and the time it was issued |
| 4 | **prove the stop rather than trusting the reply** | sample the listener table and the pid **at least three times** over ≥ 5 s: no `:13000` LISTENING row; the former child pid (25876 as recorded today) absent from the process list while pid 25264 (pm2's) is stopped | three consecutive negative samples | the three samples with timestamps — this is the item §17.4's anomaly makes mandatory |
| 5 | **prove nothing is still rebuilding or relaying** | (a) no file under `apps/api/dist/**` newer than the stop instant; (b) `%USERPROFILE%\.pm2\logs\ariya-api-out*.log` gains **no** new `File change detected` / `Nest application successfully started` line after the stop instant; (c) the four tenant `AuditOutbox` counts are the same as in step 6 | (a)+(b)+(c) all quiet | the log excerpt from the stop instant to the first edit, and the timestamps of the newest `dist` file |
| 6 | **re-confirm the historical state before any edit** | the 7.15 §8 read-only `SELECT` set: `core_db."AuditLog"` count; the nine present exactly once with their snapshots; the 7.14 probe row present; the four tenant outboxes' row counts; `actorIdSnapshot NOT NULL` and `userId IS NULL` aggregates | identical to the **most recent authoritative record** — 7.15's collected aggregates once it has reported, otherwise 7.17A §17.4's (AuditLog 1389, the nine present, four outboxes at 0) | the queries, their output, and any delta, named as a delta rather than explained away |
| 7 | **apply only the reviewed changes** | file 1 → file 2 → file 3, one write each; **no** scratch, generated or new file under `apps/api/src`; UTF-8 **without BOM**, CRLF preserved (the baseline is 100 % CRLF: §3.2) | the three files changed, nothing else under `apps/api/src` | per-file write timestamps and the three post-write SHA-256 values |
| 8 | **run the focused verification** | §4.1's four commands, detached, with exit codes captured | focused suite exit 0, relay fence exit 0, `tsc --noEmit` exit 0, scoped lint exit 0 | the `.out` files **including** their `EXITCODE=` lines — the 7.17A run could not capture these |
| 9 | **review the diff against the byte baseline** | `git --no-pager diff --no-index -- "%TEMP%\aria-717b-prep-baseline\audit.contract.ts.baseline" "apps/api/src/platform/audit/audit.contract.ts"` (same for the other two), plus `git status --porcelain -- apps/api/src/platform/audit` | the hunks contain **only** 7.17B's intended lines; the WIP from 7.12/7.13 is untouched and still visible as its own hunks; the folder still shows exactly 5 modified files | the diff, reviewed hunk by hunk. (`--no-index` compares two paths and touches no index; exit code 1 simply means "they differ") |
| 10 | **restart deliberately — after validation, and only on the activation gate** | `<pm2.cmd> start ariya-api`, then wait for one clean boot | `:13000` LISTENING again; the broker shows `consumers = 1` on `platform.audit.ingest`, `platform.audit.retry` and `platform.audit.retained` **exist** with the arguments of group 15, and the ingest declaration is still argument-free; prefetch still 10 | the queue listing and the boot lines from `ariya-api-out.log`; the restart count (today 31) after the operation |
| 11 | **keep the two separate gates closed** | no `get`/`drain`/`purge` of any queued message; no enabling of a new producer; no replay; no migration | all three untouched | §7's gate table, countersigned by the owner |

Rules that apply to the whole sequence, restated because they are the ones an operator breaks first: the
sequence is **linear** (each step's evidence exists before the next starts); every step is counted from the
**stop instant**, not from the phase's start; and any failed check ends the window — the state is reported, not
pushed through.

---

## §6 — Step 6: unresolved items only

The brief asks for exactly four categories and nothing else. A settled choice is **not** reopened here: A1–A5 are
signed (§17.1 of the gate record) and nothing measured today contradicts them.

### 6.1 A decision that remains unsigned

**No design decision remains unsigned.** A1 (D1 closed as "no residue exists"; S2's justification to be
re-derived before S2 is staffed), A2a (100 attempts, `min(300_000, 60_000·n)` ms), A2b (M2: raw-byte second
channel, confirm-before-ACK, finite timeout), A3 (durable `platform.audit.retained`, no consumer), A4 (3b/3c
deferred, 3c refused) and A5 (no counter) are all recorded as approved.

What is **not** signed, and cannot be signed by a preparation phase, is the **window authorisation itself** — the
owner's own order (§17.2 of the gate record) makes an explicit stop-and-edit authorisation step 2 of the sequence.
That is an approval, not a design question, and §8 lists it as a prerequisite.

### 6.2 Implementation prerequisites that are missing

| id | prerequisite | state | why it blocks |
| --- | --- | --- | --- |
| **R-1** | PHASE 7.15's outcome **recorded** | **missing** — `PENDING` (§1) | 7.17 §10-1, restated in 7.17A §10 and as step 1 of the owner's order |
| **R-2** | owner authorisation to (a) edit `apps/api/src`, (b) `pm2 stop ariya-api`, (c) restart it deliberately after validation | **missing** — by design; a preparation phase may not grant it | without (b) every edit auto-deploys through the live watcher (§2.3), which is the hazard the sequence exists to remove |
| **R-3** | the spec-harness capability of **P-3** (§4.4) | **missing** — measured today: `FakeChannel` has no `publish`, `channelOptions` is a single last-wins variable | §11 groups 12, 13 and 15 are unwritable without it, and the existing wiring assertions would break |
| **R-4** | the report/spec reconciliations of **P-1**, **P-2** and **S-3** below | **missing** — one clarifying word each | they decide whether 7.17B re-points a second existing expectation and whether the retained publish is `persistent`; guessing would be inventing design |
| **R-5** | an end-to-end (R3) capability: a **live broker** plus a producer able to publish a *platform* event | **missing as an authorised capability** | 7.17A §10 step 9 makes R3 mandatory for the phase's end-to-end claim, but publishing any message is forbidden without its own approval. The residual producer path is **not** a substitute: `notifications/notification.publisher.ts:102` publishes `audit.created` **without** the `contract` field, so the consumer drops it as legacy (§17.5 of the gate record) |

Nothing else is missing: the toolchain, the suites, the baseline and the design are all present (§3.2, §4.1).

### 6.3 An isolated test capability that does not exist

Exactly one, and it is **P-3**: the ability to observe **two** channels, and to make a publish **not confirm**.
Today the mock captures one channel's options (last wins) and its fake channel cannot publish at all — so
"confirm before ACK", the property A2b exists for, is currently **untestable**. The fix lives inside the same spec
file (a channel pair, plus a `publish` stub that can resolve, reject, or reject via `options.timeout`); it needs no
broker, no schema and no new suite, which is why it is a planning item and not a design blocker.

### 6.4 Concrete inconsistencies with the approved report

| id | inconsistency | severity | resolution needed |
| --- | --- | --- | --- |
| **P-1** | §11 says "**one** existing expectation changes"; the spec contains **two** assertions of the behaviour A2a/A2b replace (`:293-308` asserts `ack` never and `nack [false,true]` for `AUDIT_WRITE_FAILED`) | low, but the review surface is two re-pointed rows, not one | an acknowledgement that the second re-pointing is the defect being repaired, not a regression to argue about |
| **P-2** | §11 says no case asserts a nack except 13 and 18's predecessor paths; `:310-325` asserts `ack` once / `nack` never, and keeps **passing** while no longer describing the code | low — a silently blind fence | re-point or re-comment it in the same pass; its green status is not evidence either way |
| **S-3** | §8 requires `persistent: true` on the retry publish; §11 case 9's retained-publish options do **not** mention `persistent` | low, but "the artifact survives a broker restart" is the point of A3, and a durable queue holding a non-persistent message loses it | one explicit word: `persistent: true` on the retained publish too (recommended, and consistent with §11's own reasoning) **or** a recorded divergence. Until then 7.17B implements case 9 **literally** and flags the gap rather than silently "improving" it |
| **S-4** | the report is **silent** on two smaller points: whether `audit.contract.spec.ts` (WIP-modified) gains assertions for the new constants, and whether the first retry step stays 60 s | none | defaults, stated so that neither becomes an assumption: **no** new cases in `audit.contract.spec.ts` (§11 mandates none) and **60 s** first step (A2a relay parity — a shorter step would be a recorded divergence, not an improvised constant) |

Checked and found **consistent**, recorded so a later reader need not re-open them: the three file paths and their
identities (§3.3); the two queue names and the DLX target of case 15; case 15's `assertQueue(AUDIT_INGEST_QUEUE,
{ durable: true })` against the existing assertion at `:211`; §11's 18 rows against §4.2–§4.3's 18 groups; A5's
"no counter" against the `observability/**` fence; and §17.5's "+121 uncommitted lines" against today's
`120 insertions(+), 1 deletion(-)`.

---

## §7 — The approval gates that stay separate

Four gates, none of which this phase opens. They are separated because they have different blast radii: an edit
inside a stopped process is recoverable, a live topology change is not.

| gate | what it authorises | forbidden until it is signed | evidence required to consider it | who signs |
| --- | --- | --- | --- | --- |
| **G-1 — the window** | editing the three files **and** `pm2 stop ariya-api` before the first write **and** one deliberate restart after validation | any write under `apps/api/src`; any stop/start/restart; any use of the byte baseline's recovery copy | §5's steps 2–9 evidence in order: the stop proof (three negative samples), the quiet-rebuild proof, the unchanged historical state, the four exit codes, the baseline diff | owner (the order in §17.2 of the gate record already makes this an owner step) |
| **G-2 — R3, the live observation** | a broker observation plus the temporary right to publish one **platform** event through an approved path, on the restarted API | "the consumer retains instead of destroying" may **not** be claimed end-to-end; only the unit tier may be claimed | one normal event recorded exactly once (its trail row) **and** one `AUDIT_ACTOR_UNRESOLVED` visible in `platform.audit.retained`, both quoted with timestamps (7.17A §10 step 9, §12 R3) | owner + broker (R3 is the one step the design already marks as needing separate authorisation) |
| **G-3 — producer activation** | expanding which modules emit `platform.audit@v1` traffic (the volume behind the consumer) | any enabling of a new producer, any backfill, any replay. Note the honest consequence of G-1: once 7.17B's code is restarted, real traffic **will** start populating `platform.audit.retry` — that is inherent to the restart the owner authorised, not an extra activation | the unit tier green (G-1's step 8) plus a stated observation window and what would make it stop | owner |
| **G-4 — draining `platform.audit.retained`** | reading/draining the retained artifact at all | any `get`, `drain`, `purge` or delete of the retained queue — **never in 7.17B**, and not before the runbook is signed (A3) | an owner-signed runbook: who drains, how an artifact is classified, where the record of a drained event goes, and what proves the drain did not lose one | owner |

Two consequences worth stating plainly, because they are the kind of thing a later reader assumes was handled:

- **7.17B's deliverable, by itself, does not close the defect end-to-end.** Without G-2 the phase can prove the ack
  policy by unit test and by static reasoning only. The 7.17B report must say so in exactly those words rather than
  implying the live behaviour was observed.
- **The retained artifact accumulates silently until G-4.** That is A3's accepted design (a durable queue nobody
  consumes), and its whole safety argument is the runbook — so the runbook is a prerequisite for *draining*, never
  an excuse for a hand-drain to "clean up".

## §8 — The exact remaining prerequisites for starting implementation

In dependency order. Each line is closed by evidence, not by intent.

| # | prerequisite | closed by | blocks |
| --- | --- | --- | --- |
| 1 | **PHASE 7.15's outcome is recorded** | the report's status line and nine classified rows (§5 step 1) | the first edit (nothing else) |
| 2 | **G-1 authorisation** — edit `apps/api/src`, stop the watcher/API, restart deliberately | the owner's word, recorded in the phase's own report | `pm2 stop`, and therefore the first edit |
| 3 | **the three-word reconciliations of §6.4** — P-1's second re-pointing, P-2's re-comment, S-3's `persistent` | an owner/implementer confirmation, or an explicit "implement literally and record the divergence" | the final shape of groups 9, 14 and the two re-pointed rows |
| 4 | **P-3 planned into the change** — the two-channel harness in the same spec file | the plan acknowledges it as part of file 3's edit (§4.4) | groups 12, 13, 15 |
| 5 | **baseline integrity re-checked at window open** — the three SHA-256 values of §3.2 re-measured | three matching hashes, or a stop | every edit (a moved WIP invalidates the diff review) |
| 6 | **the environment is proven quiet before the first edit** — the watcher stopped, the stop *proved*, the rebuild proof captured | §5 steps 3–5 evidence | the first edit |
| 7 | **R3 decided** — either G-2 is granted (with a publish path), or the 7.17B report explicitly limits its claim to the unit tier + static checks | the owner's choice, recorded | the phase's closing claim, not its start |
| 8 | **the drain runbook (G-4) is not required to start, but must be signed before any drain** | an owner-signed runbook | G-4 only |
| 9 | **evidence discipline** — exit codes captured (§4.1), diffs against the byte baseline (§3.5), the 18 groups quoted in the 7.17B report | the report's own sections | the credibility of the phase's claims |

**Ready to start** means: prerequisites 1 and 2 are satisfied and 3–6 are prepared. Nothing else is outstanding,
and the plan above needs no re-investigation to be executed.

---

## §9 — Confirmation that nothing was changed

Every value below was measured **after** the baseline and the deliverable were written.

| checked | value | note |
| --- | --- | --- |
| `git rev-parse HEAD` | `6ebdb4cab95fe757caa791705449156e3ca13481`, branch `ui-redesign` | unchanged from 7.17A §15.1 |
| `git diff --cached --name-only` | **0 files staged** | no staging command was issued |
| working tree | **914** `--porcelain` lines = **265** tracked/untracked-modified + **649** untracked | 7.17A §15.1 recorded 265 + 648 = 913; this phase **adds exactly one untracked file** (the deliverable) and modifies **no** tracked file |
| files created by this phase **inside the repository** | `docs/reports/PHASE-7.17B-PREP-EXECUTION-PLAN.md` — and nothing else | the one mandated deliverable; its integrity was verified at the end of the phase (470 lines, uniform CRLF, no BOM, no lone line endings, no mojibake, no placeholder text) |
| files created **outside** the repository | `%TEMP%\aria-717b-prep-baseline\` (3 `.baseline` copies, 1 diff, 1 inventory) and `%TEMP%\aria-717b-prep-pm2.js` (a read-only pm2 field filter) | no earlier evidence file was overwritten |
| `apps/api/src/**` written by this phase | **none** — measured as a delta: **0** files under `apps/api/src` have an mtime after 06:50:00Z; the newest is the git-ignored `generated/inventory-client/**` at **04:01:18Z**, i.e. before this phase's first command | no edit, no create, no delete, no generator, no build |
| `apps/api/src/platform/audit` | the same **5** modified files, `git diff --stat HEAD` = **+744 / −42** | identical to 7.17A §15.1 — the WIP was neither touched nor reverted |
| `prisma/**`, migrations | not modified, not run (`prisma:migrate:*` never invoked) | — |
| database | **0** statements issued: no `psql`, no `docker exec`, no `SELECT`, no DDL, no `INSERT`/`UPDATE`/`DELETE` | the nine, the 7.14 probe row, the 7.19 demonstration rows and the retained comments were not read, let alone modified |
| broker / queues / bindings | **0** commands: no `rabbitmqctl`, no publish, consume, ack, nack, drain, purge or replay | no queue, binding, exchange or policy was created, altered or deleted |
| pm2 | **no** start/stop/restart/reload/scale/delete. Two read-only `jlist` snapshots agree: `ariya-api` pid `25264`, `status=online`, `restarts=31`, up since `2026-10-28T04:00:57.839Z`; `ariya-web` pid 21156 (↺1); `ariya-docker-watch` pid 25560 (↺0) | the node `DEP0190` warning on stderr comes from the read-only helper's `shell: true`, not from pm2 |
| listeners | `:13000` pid 25876 (the API child), `:13001` pid 2648, `:15433` / `:15672` / `:5672` pid 17232 (the docker proxy) — all LISTENING | the API was up before, during and after this phase |
| the 7.15 schedule | `enabled = true`, `nextRunAt = 2026-10-28T16:15:00Z`, `updatedAt = 1793125725668` (its creation value) | not triggered, rescheduled, paused, resumed, edited or cancelled; no polling loop was run |
| `PHASE-7.15-HISTORICAL-OUTBOX-OUTCOMES.md` | still `PRE-FLIGHT VERIFIED — OUTCOMES PENDING BY SCHEDULE`, 9 of 9 pending, section 11 empty | not written to by this phase |
| secrets | none: no `.env`/`.env.local` content, no connection string, no token, cookie or header in the deliverable, the baseline or the commands | — |

**Explicit confirmation the brief asks for:** no product source, no database row, no queue, binding or exchange,
no service (API, watcher, relay, consumer, broker, worker), no schedule, and no Git staging state was changed by
this phase. The only repository change is the one file named above.

---

## §10 — One-line summary

**The plan is ready and the gate is closed: PHASE 7.15 is still `PENDING` (next run 2026-10-28T16:15:00Z), so
nothing under `apps/api/src` was edited; the implementation is exactly three files
(`audit.contract.ts`, `audit-ingest.consumer.ts`, `audit-ingest.consumer.spec.ts`) whose bytes, hashes, line
endings and git status are frozen in `%TEMP%\aria-717b-prep-baseline` (so the +120/−1 of 7.12/7.13 WIP is
protected and separable), the 18 approved test groups are mapped to exact spec anchors with the command,
timeout and failure-evidence for each, the watcher/API stop is specified as a *proved* stop (three negative
listener samples, a quiet-rebuild proof, `pm2 stop ariya-api`) rather than a trusted reply, and producer
activation and retained-queue draining remain separate owner gates — with three planning corrections recorded
(P-1: a **second** existing expectation must be re-pointed, `:293-308`; P-2: `:310-325` becomes a blind fence
and must be re-commented; P-3: the spec harness cannot yet observe two channels or a failed confirm).**

### Stop rule, honoured

Preparation stopped here. Phase 7.17B was **not** implemented, the scheduled run was **not** polled or waited
for, and the system is unchanged (§9). The next action belongs to the owner: when 7.15's outcome is recorded,
7.17B starts at §5 step 1 with prerequisites §8-1/§8-2 in hand.

---

### Provenance

- **design under implementation:** `docs/reports/PHASE-7.17A-AUDIT-CONSUMER-DECISION-CLOSURE.md` §4.3 (the
  disposition table), §8 (the file set), §9 (no migration), §10 (the ten steps), §11 (the 18 cases), §12 (R0–R4),
  §14 (the A1–A5 register), §17 (the signed gate record, the isolation evidence and the owner's order)
- **read for this plan, not re-derived:** `PHASE-7.15-HISTORICAL-OUTBOX-OUTCOMES.md` (its top status line and
  the section-11 outcome table) and `PHASE-7.15A-ACCELERATED-OUTBOX-OUTCOMES.md` (its status line, and the reason
  it is **not** 7.15's evidence). `PHASE-7.17-AUDIT-CONSUMER-IMPLEMENTATION-READINESS.md`,
  `PHASE-7.12-AUDIT-S1-IMPLEMENTATION.md` and `PHASE-7.14-CONTROLLED-ACTOR-IDENTITY-ROLLOUT.md` are cited
  **through 7.17A's own references and quotations**, deliberately not re-read: the brief's instruction was to read
  only the sections a plan needs, and 7.17A already carries the numbers this plan re-uses (relay parity
  `:50-51`/`:243`, the S1 suite counts, the isolation evidence). That is a sourcing choice, stated so a reader can
  judge it rather than assume the underlying reports were re-opened
- **source read in the working tree (read-only):** `apps/api/src/platform/audit/audit.contract.ts`,
  `audit-ingest.consumer.ts`, `audit-ingest.consumer.spec.ts`, `apps/api/package.json`,
  `apps/api/tsconfig.json`, `scripts/run-api-dev.cjs`; plus the directory checks in §2.3
- **measurements:** §1 (the scheduler's own read), §3.2 (bytes/SHA-256/line-endings/status), §9 (the delta)
- **outside the repository:** `%TEMP%\aria-717b-prep-baseline\*`, `%TEMP%\aria-717b-prep-pm2.js` (read-only,
  no secret content)
- produced **without** editing product source, activating any runtime, changing any queue, binding or policy,
  issuing any database statement, or touching the scheduled 7.15 collection, the databases or the test data.
