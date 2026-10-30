# PHASE 7.12 — S1 AUDIT FAILURE DISPOSITION: IMPLEMENTATION RECORD

**Phase:** 7.12 — implement stage **S1** of the design recorded in PHASE-7.11 (§4, §8.3)
**Repository:** `E:\Ariya-Dev` · branch `ui-redesign` · HEAD `6ebdb4cab95fe757caa791705449156e3ca13481`
**Measured:** 2026-10-27, 19:30–19:50 local (UTC+03:30; the dev database's `now()` was `16:19Z`)
**Scope:** code only. **No schema change. No migration. No FK change. No replay. Nothing staged, committed or pushed.**

---

## §0 — VERDICT

**The relay portion of S1 is implemented and validated. The consumer portion is BLOCKED, and S1 is therefore
NOT complete.** This is the second of the three statuses the phase brief allows, and it is reported as such
rather than rounded up:

| Status | Applies? | Meaning |
|---|---|---|
| S1 fully implemented and validated | **no** | plane C (the queue consumer) still has no loss-free, bounded disposition for this failure, and none can be built from what the platform already has (§3) |
| **Relay portion implemented, consumer portion blocked** | **yes** | the exact actor-FK refusal is now named at the source, and all four planes that retry it (A/B, the outbox relays) park it on the first attempt instead of churning |
| Implementation blocked before safe code changes | no | the provider predicate and the four relay changes are independently safe and are covered by tests |

**One guardrail deviation must be read before anything else (full record in §5.3).** The dev API runs under
`nest start --watch`, so editing `apps/api/src` recompiles and **restarts it automatically**. This phase
edited source files, the watcher therefore rebuilt and restarted between 19:31 and 19:47, and the four HR
historical rows transitioned to the 24 h park at 19:34–19:37 — the exact effect §5 of the brief said not to
activate. No restart command was issued by this phase; the activation came from the environment. It is
measured, quoted and **not** reverted (§5.4 explains why reverting would be a second unauthorised write).

### 0.1 The change in one table

| Plane | Who retries today | Before 7.12 | After 7.12 |
|---|---|---|---|
| A/B — four domain outbox relays | `reschedule(row, true)` | actor-FK refusal is indistinguishable from an outage: 5-minute linear step to attempt 100, then a daily park | **parked on the FIRST attempt** (24 h), row and payload kept, `AUDIT_WRITE_FAILED` unchanged |
| C — `platform.audit.ingest` consumer | `result.code === 'AUDIT_WRITE_FAILED' ? 'retry' : 'dropped'` | the actor-FK refusal arrived as `AUDIT_WRITE_FAILED` → `nack(requeue=true)`: loss-free but an unbounded immediate hot loop | **unchanged by this phase**: the new code now lands in the `dropped` branch → `ack` → the event is destroyed. See §3 — this is the blocker, and it is unreachable today only because no producer exists |
| in-process best-effort callers (four gateways) | read `result.code` for a log line only | logs `AUDIT_WRITE_FAILED` | logs `AUDIT_ACTOR_UNRESOLVED`; behaviour identical (`hr-audit.gateway.ts:99-111` branches on `status`, never on `code`) |

### 0.2 What changed, by file

| File | Δ | What |
|---|---|---|
| `apps/api/src/platform/audit/audit.contract.ts` | +62 / −1 | one union member `AUDIT_ACTOR_UNRESOLVED`; `AuditRejectionDisposition`; `auditRejectionDisposition()`; `auditRejectionParksOnFirstAttempt()`; the vocabulary doc comment now says two members are *write* outcomes |
| `apps/api/src/platform/audit/platform-audit.service.ts` | +39 / −1 | `ACTOR_FK_CONSTRAINT`, `actorUnresolved(err)`, and one ternary in the returned `code`. **The `logger.error` line is untouched** |
| `apps/api/src/modules/{hr,commerce,production,financial}/…audit-outbox-relay.service.ts` | +9 / −1 each | one import + `parkOnFirstAttempt` in the `rejected` branch (4 × identical, by design) |
| `apps/api/src/platform/audit/audit.contract.spec.ts` | +82 | 4 tests: the disposition table, the "only the actor code" rule, the guard, and "validation cannot produce a write code" |
| `apps/api/src/platform/audit/platform-audit.service.spec.ts` | +89 | 5 tests: both Prisma spellings, the four non-matches, a transient code, the raw error kept in the log, and "nothing written / no actor rewritten" |
| `apps/api/src/modules/{hr,commerce,production,financial}/…relay.spec.ts` | +19 … +56 | 1 test each: the matching failure parks on attempt 1, the row is kept, the actor travels verbatim |
| **NOT changed:** `apps/api/src/platform/audit/audit-ingest.consumer.ts` | 0 | deliberately untouched; `git status` shows it unmodified against HEAD (§3.3) |
| **NOT changed:** any `schema.prisma`, any migration, `SAFE_AUDIT_SELECT`, any DTO, any web file, any alert config | 0 | S1 has no schema and no wire change |

---

## §1 — STEP 1: THE FAILURE IS NAMED WHERE THE PRISMA ERROR STILL EXISTS

### 1.1 The predicate, verbatim

`apps/api/src/platform/audit/platform-audit.service.ts:18-52` (module scope, above the class):

```ts
const ACTOR_FK_CONSTRAINT = 'AuditLog_userId_fkey';

function actorUnresolved(err: unknown): boolean {
  const failure = err as { code?: string; meta?: { field_name?: unknown } } | null;

  if (failure?.code !== 'P2003') return false;

  const field = failure.meta?.field_name;

  if (typeof field !== 'string') return false;

  return field === ACTOR_FK_CONSTRAINT || field === `${ACTOR_FK_CONSTRAINT} (index)`;
}
```

and the only call site, `:182`:

```ts
code: actorUnresolved(err) ? 'AUDIT_ACTOR_UNRESOLVED' : 'AUDIT_WRITE_FAILED',
```

### 1.2 Why this satisfies the brief's Step 1

| Requirement | How it is met |
|---|---|
| "Match the proven specific Prisma error code **and constraint metadata**" | `P2003` **and** `meta.field_name`. A bare `P2003` returns `false` — pinned by the pre-existing test at `platform-audit.service.spec.ts:466-493`, which throws a `P2003` whose **message** names the constraint and carries **no `meta`**, and still expects `AUDIT_WRITE_FAILED` |
| "A bare `P2003` is not sufficient" | that same test, plus the new one that feeds `P2003` with `meta` absent, with another constraint (`AuditLog_tenantId_fkey (index)`), with a name that merely **contains** the actor key (`XAuditLog_userId_fkey`), and with a non-string `field_name` — all four keep `AUDIT_WRITE_FAILED` |
| both spellings Prisma reports | `'AuditLog_userId_fkey'` and `'AuditLog_userId_fkey (index)'` — the second is what PHASE 7.9/7.10 measured in `logs/api-out-2.log`, and the shape `apps/api/test/hr.e2e-spec.ts:1747-1752` records for a differently named constraint |
| "Introduce `AUDIT_ACTOR_UNRESOLVED` only through the existing audit result/contract path" | it is a member of `AuditRejectionCode` and travels in `AuditRecordResult.code`. No new field, no new status, no new DTO, no wire change (`PLATFORM_AUDIT_CONTRACT` untouched) |
| "Preserve the current actor identity" | the write is unchanged (`userId: subject.actorId ?? undefined`, `:107` of the original). No `userId: null` fallback, no fabricated actor, no suppression — and a new test asserts the `create` call still carries the actor it could not resolve |
| "Keep `AUDIT_WRITE_FAILED` for transient and unrelated persistence errors" | the default branch is untouched; a `P1008` in a new test and the pre-existing "database unavailable" test (`:422-453`) both still produce `AUDIT_WRITE_FAILED` |
| "Preserve duplicate/conflict semantics" | the `P2002`/`classify` path is untouched and its tests pass unchanged |

### 1.3 The log line is deliberately unchanged

`platform-audit.service.ts:189-192` still logs `{ err, auditId, tenantId }` at error level for every rejected
write. That is the only place the raw Prisma error — and therefore the constraint text — survives for an
operator, so "by CODE, never by message" costs nothing: the message stays *visible*, it is simply not
*load-bearing*. A new test asserts the logged `err` is the same object the fake table threw.

---

## §2 — STEP 2: THE FOUR RELAYS PARK ON THE FIRST ATTEMPT

### 2.1 Before → after, per relay

Before (`hr-audit-outbox-relay.service.ts:170` and its three twins):

```ts
      );
      await this.reschedule(row, true);        // deterministic → parks only at attempt 100
```

After (`:171-178`):

```ts
      );
      // PHASE 7.12 (PHASE-7.11 §4.2c): …
      const parkOnFirstAttempt =
        result.code !== undefined && auditRejectionParksOnFirstAttempt(result.code);
      await this.reschedule(row, true, parkOnFirstAttempt);
```

`reschedule(row, deterministic, parkNow)` already existed; its rule is
`parked = parkNow || (deterministic && nextAttempt >= 100)`, and `parked` selects `REJECTED_PARK_MS`
(86 400 000 ms) instead of `min(MAX_BACKOFF_MS, nextAttempt × 60 000)`:

| Verdict | `deterministic` | `parkNow` | Horizon |
|---|---|---|---|
| `AUDIT_ACTOR_UNRESOLVED` | `true` | **`true`** | **24 h, from attempt 1** |
| any envelope/contract code | `true` | `false` | unchanged: linear to 5 min, park at attempt 100 |
| `AUDIT_WRITE_FAILED` | `true` | `false` | unchanged: **60 s first step**, park at attempt 100 |

The same four-line edit is in `modules/commerce/commerce-audit-outbox-relay.service.ts:171-178`,
`modules/production/production-audit-outbox-relay.service.ts:172-179` and
`modules/financial/audit-outbox-relay.service.ts:203-210`.

### 2.2 One deliberate narrowing, and why

PHASE-7.11 §4.2c sketched `parkNow = disposition === 'deterministic'`. Implemented literally that would move
**every** envelope/contract rejection from attempt 100 to attempt 1 — a behaviour change this phase was not
mandated to make, and one that `hr-audit-outbox-relay.spec.ts:231-242` ("parks a deterministic rejection after
100 attempts") pins against. The brief says "first-attempt parking **for the exact actor-FK rejection**", so
the contract exposes that narrower question instead:

```ts
export function auditRejectionParksOnFirstAttempt(code: AuditRejectionCode): boolean {
  return (
    code === 'AUDIT_ACTOR_UNRESOLVED' && auditRejectionDisposition(code) === 'deterministic'
  );
}
```

The second term is a guard, not a restatement: a code the table calls `transient` can never be parked on its
first attempt, whatever the first term is later edited to say. `auditRejectionDisposition()` is therefore live
(the predicate is built on it), and one file — not five — knows which codes a retry can cure.

### 2.3 What the relay change proves, requirement by requirement

| Requirement (brief, Step 2) | Proof |
|---|---|
| not rescheduled on the normal retry/backoff loop | new test, all four relays: `attempts` becomes `1` and `nextAt − now ≥ 86 000 000 ms` (24 h), where the transient twin on the same fixture produces 60 s |
| the original event and actor identifier remain available | the row is never deleted (`delete` not called), `payload` is untouched, and the new tests assert the actor reached the writer verbatim (`actorId: 'user-1'`, `ACTOR.userId`) |
| unrelated FK failures and transient DB failures keep their behaviour | the pre-existing transient test (`:244-270`, 60 s first step) and the pre-existing 100-attempt park test both still pass **unmodified**; `FK_VIOLATION` in the commerce/production fixtures is a different code and keeps the 100-attempt park |
| parking is observable and not falsely successful | the `relay.rejected` warn line keeps its `stage` and gains the new `code`; nothing logs success; the row is not deleted |
| the record is not deleted or silently acknowledged | same as above — and this is the relay/consumer asymmetry §3 is about |

---

## §3 — STEP 3: THE CONSUMER IS BLOCKED, AND THIS IS THE EVIDENCE

### 3.1 The exact code path, unchanged

`apps/api/src/platform/audit/audit-ingest.consumer.ts:210-215`:

```ts
    const result = await this.audit.record(validation.event);

    if (result.status === 'rejected') {
      // A transient write failure is retried; a contract rejection cannot be fixed by retrying,
      // and that branch is unreachable here — the envelope was validated above.
      return result.code === 'AUDIT_WRITE_FAILED' ? 'retry' : 'dropped';
    }
```

and the broker callback, `:164-168`:

```ts
          void this.consume(message.content).then(
            (action) => {
              if (action === 'retry') channel.nack(message, false, true);
              else channel.ack(message);          // 'dropped' → ack
            },
```

So the file has exactly two dispositions: `nack(…, requeue = true)` and `ack`. With `AUDIT_ACTOR_UNRESOLVED`
added to the vocabulary, **plane C now falls into the `else` branch: the message is acknowledged and the only
copy of the event is destroyed.** Before 7.12 the same failure arrived as `AUDIT_WRITE_FAILED` and was
requeued (loss-free, but an unbounded immediate hot loop). That is a change of *kind*, produced by this phase's
provider change, and it is precisely what Step 3 forbids me to leave lying around — which is why it is the
blocker rather than a footnote.

The author's own comment ("that branch is unreachable here") was true for the eight envelope codes and is now
false for exactly one: `AUDIT_ACTOR_UNRESOLVED` is the **only** non-`AUDIT_WRITE_FAILED` rejection the writer
can return to plane C.

### 3.2 The mandatory stop condition, tested against what the platform actually has

The brief allows a consumer change only if the event can be **retained** and its subsequent delivery
**bounded or delayed** using existing supported infrastructure. Measured inventory:

| Candidate mechanism | Exists today? | Evidence | Loss-free? | Bounded? |
|---|---|---|---|---|
| `nack(requeue=false)` / `reject(requeue=false)` | the op exists, but with no dead-letter target it **discards** | `arguments` on the queue is absent (PHASE-7.11 §2.3 measured `arguments=[]`); no `x-dead-letter-exchange` anywhere in `apps/api/src` (recursive grep: the only matches are prose in `observability.writer.ts:185-186` and `token-revocation-feed.ts:33-44`) | **no** | n/a |
| dead-letter queue / retry queue with TTL | **no** | same grep; `assertQueue(AUDIT_INGEST_QUEUE, { durable: true })` at `audit-ingest.consumer.ts:153` takes no arguments, and re-declaring it is a topology change = "a new DLX", which the brief names as out of bounds | yes | yes — **but forbidden** |
| `x-delivery-limit` (quorum queues) | **no** | the queue is not declared `x-queue-type: quorum`, and changing a classic queue's type requires delete + recreate, i.e. dropping whatever is in it | yes | yes — **forbidden and destructive** |
| count redeliveries locally (`message.fields.redelivered`, `x-death`) | **no counter** | `redelivered` is a boolean; `x-death` is only added by *dead-lettering*, which is the mechanism that does not exist. A bound of "retry N times, then park" has nothing to count with | — | **unavailable** |
| leave the message unacknowledged as the retention | technically possible | AMQP keeps it in the channel's unacked set and redelivers on channel close | yes | **no** — and it consumes one of `AUDIT_MAX_IN_FLIGHT = 10` prefetch slots forever, so ten such events stop all ingest. That is a silent stall, and the codebase has already rejected this shape in writing (`observability.writer.ts:185-186`) |
| durable quarantine table in `core_db` | **no** | `prisma/core/schema.prisma` has no such model. The only retry ledger, `AuditDispatch` (`:622-631`), is keyed on **`AuditLog.id`** — it can only retry the *publication* of a row that already exists, so it cannot hold an event whose row could not be written | n/a | n/a — **would be a schema change** |
| republish to the same exchange with a delay header | **no delay support** | the broker is stock `rabbitmq:3.13-management-alpine`; `x-delay` needs the delayed-message plugin, and the consumer declares no such exchange | yes (duplicate risk) | **would be a new mechanism** |

**Conclusion: there is no existing loss-free *and* bounded disposition for this failure.** Both properties are
required by the brief, every available mechanism supplies at most one, and the mechanisms that supply both are
explicitly out of bounds. The stop condition therefore applies.

### 3.3 What was done instead: nothing in that file, and no test pretending otherwise

`apps/api/src/platform/audit/audit-ingest.consumer.ts` and its spec are **unchanged against HEAD**
(`git status --porcelain` lists neither). Two tempting moves were deliberately declined:

- **Not** mapping the new code to `'retry'`. It would preserve today's loss-free behaviour, but it is an
  uncontrolled immediate `nack(requeue=true)` loop for a *permanent* failure — the brief forbids introducing
  it, and it starves every other message on the binding (head-of-line blocking) while it spins.
- **Not** adding a consumer test that asserts `'dropped'`. It would pass, it would look like coverage, and it
  would encode the destruction of an audit event as the expected result.

### 3.4 Is plane C reachable today? No — and that is the only reason this is a blocker, not an incident

| Question | Measured answer |
|---|---|
| Who can make `record()` return `AUDIT_ACTOR_UNRESOLVED`? | only a caller reaching `record()` with an actor id that has no `User` row |
| Which callers reach it? | the four relays (in-process, §2) and the queue consumer. Nothing else branches on `code`: `hr-audit.gateway.ts:99-111` logs it, the other three gateways ignore the result |
| What traffic does `platform.audit.ingest` carry? | the binding is `audit.#`; the only publisher on that prefix today is the LEGACY `AuditService`, whose events have **no `contract` field** — they are rejected at `audit-ingest.consumer.ts:200-208` and never reach `record()` |
| Is there a `platform.audit@v1` producer? | **no.** PHASE-7.11 §2.3 measured the queue empty with `arguments=[]`, and nothing in `apps/api/src` publishes a `toAuditEnvelope(...)` result to the broker. 7.12 adds no publisher |

So the lossy branch cannot fire today. It becomes reachable the moment a `platform.audit@v1` producer ships —
already gated by PHASE-7.11 §10.3, and tightened here:

> **No producer may publish `platform.audit@v1` on `audit.#` until a bounded, loss-free plane-C disposition has
> been designed and reviewed (PHASE-7.11 §8.5's S3b/S3c class of decision). Implementing S1 does not grant that
> permission, and neither does the fact that the code path is currently idle.**

### 3.5 The honest comparison with the pre-7.12 state

| | Before 7.12 | After 7.12 (consumer unchanged) |
|---|---|---|
| event retained? | yes (requeued) | **no — `ack` destroys it** |
| delivery bounded? | no (immediate redelivery, hot loop) | n/a |
| effect on the rest of the queue | starvation (head-of-line blocking) | none |
| visible to an operator | yes, continuously, in the log | once, at `record.rejected`/`relay.rejected` level, then silence |

Neither column is "safe". This phase does not claim plane C improved; it claims plane C is **out of reach today**
and names the exact decision required before it is in reach. If that is judged too weak a position to ship the
provider change, the correct remedy is to hold Step 1 as well — not to write an `ack` and call it a quarantine.

---

## §4 — THE EVIDENCE: TESTS, TYPE CHECK, AND WHAT EACH TEST PINS

### 4.1 Commands, exit codes, results

Run from `apps/api`, jest invoked exactly as `npm test` does
(`node --experimental-vm-modules ../../node_modules/jest/bin/jest.js <pattern>`):

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `jest src/platform/audit` — **before** the new tests | 0 | `Test Suites: 5 passed, 5 total` · `Tests: 109 passed, 109 total` |
| 2 | `jest audit-outbox-relay` — **before** the new tests | 0 | `Test Suites: 4 passed, 4 total` · `Tests: 47 passed, 47 total` |
| 3 | `jest audit-outbox-relay` — **after** | 0 | `Test Suites: 4 passed, 4 total` · `Tests: 51 passed, 51 total` (**+4**, one per relay) |
| 4 | `jest src/platform/audit` — **after** | 0 | `Test Suites: 5 passed, 5 total` · `Tests: 118 passed, 118 total` (**+9**: 4 contract + 5 provider) |
| 5 | `tsc -p tsconfig.json --noEmit` (API source; that tsconfig excludes specs) | **0** | no diagnostics; `EXIT=0` captured by the wrapper (§Annex A.2) |

Rows 1–2 matter as much as 3–4: they show the pre-existing suites were green **before** the change, so the green
after it is a statement about this change rather than about the baseline.

**Not run, deliberately:** the e2e project (`jest-e2e.json`), any `prisma migrate`, `npm run build` (its
`prebuild` step deletes `src/generated`), and the whole-repository suite. The brief asks for the targeted
service/relay/consumer suites and directly impacted type checks; rows 1–5 are exactly that.

### 4.2 The nine new tests, and the property each one owns

| File | Test | Pins |
|---|---|---|
| `audit.contract.spec.ts` | "calls ONE code transient … every other code deterministic" | the disposition table over the whole vocabulary |
| | "parks on the FIRST attempt for the actor code ONLY" | `vocabulary.filter(auditRejectionParksOnFirstAttempt) === ['AUDIT_ACTOR_UNRESOLVED']` — a second early-parking code has to be added on purpose |
| | "never parks a code the table calls transient, and no envelope code either" | the guard |
| | "cannot be produced by VALIDATION" | `validateAuditEvent` never returns a write-outcome code for nine malformed inputs |
| `platform-audit.service.spec.ts` | "names the actor constraint in BOTH spellings" | `field_name` with and without ` (index)` |
| | "does NOT name a bare `P2003`, another constraint, or a name that merely CONTAINS the actor key" | the four non-matches |
| | "keeps the TRANSIENT code for a failure an outage could explain" | `P1008` still `AUDIT_WRITE_FAILED` |
| | "keeps the raw error in the log line" | the diagnosis survives the classification |
| | "writes nothing, rewrites no actor, and never reports the failed write as persisted" | `rows.size === 0`, `auditLogId === null`, `create` still received the actor |
| four relay specs | "parks … on its FIRST attempt, keeping the row it could not write" | `attempts === 1`, `nextAt ≈ +24 h`, `delete` never called, the actor delivered verbatim |

Requirement 6 of Step 4 ("existing duplicate/conflict and audit identity-contract tests remain passing") is met
by construction, not by assertion: every duplicate/conflict/identity test in the five audit suites and the four
relay suites ran in rows 3–4 with **no edit to their assertions**. The only change to a pre-existing test is a
comment (`hr-…relay.spec.ts:258-262`) recording that the discriminator that test demanded now exists.

---

## §5 — THE NINE HISTORICAL RECORDS

### 5.1 Measured state, before and after (read-only `SELECT`, no writes)

Query used for every plane (`apps/api/prisma/*/schema.prisma` maps the model to table `"AuditOutbox"`; the
columns are `audit_id`, `attempts`, `next_at`, `payload`):

```sql
SELECT id, audit_id, attempts, next_at, now() AS now_utc,
       (payload->>'actorId') AS actor_id, (payload->>'resource') AS resource
FROM "AuditOutbox" ORDER BY created_at;
```

| Plane | Row | `attempts` at 7.11 | `attempts` now | `next_at` now (UTC) | Touched by this phase? |
|---|---|---|---|---|---|
| HR | `6aabdfca-…ccb37` | 39–67, climbing | **72** | `2026-10-28 16:04:13.746` | **yes** — parked at 19:34:13 local |
| HR | `e8cc2d31-…3143` | 39–67, climbing | **46** | `2026-10-28 16:05:15.299` | **yes** — parked at 19:35:15 local |
| HR | `d008148b-…4f0d` | 39–67, climbing | **46** | `2026-10-28 16:05:15.448` | **yes** — parked at 19:35:15 local |
| HR | `0d00bc9c-…2354` | 39–67, climbing | **45** | `2026-10-28 16:07:00.443` | **yes** — parked at 19:37:00 local |
| Commerce | `7ee9ffd0-…c3ee` | 100 (parked) | 100 | `2026-10-28 05:26:30.167` | no — last attempt 08:56 local |
| Production | `b5906666-…63fb` | 100 (parked) | 100 | `2026-10-28 14:31:36.979` | no — last attempt 18:01 local |
| Production | `4fd86f0b-…7bbfc` | 100 (parked) | 100 | `2026-10-28 14:33:47.022` | no — last attempt 18:03 local |
| Financial | `16d4cc10-…b206` | 100 (parked) | 100 | `2026-10-28 04:39:43.127` | no — last attempt 08:09 local |
| Financial | `73b6cd43-…4821` | 100 (parked) | 100 | `2026-10-28 04:39:43.141` | no — last attempt 08:09 local |

All **nine rows are still present**. None was deleted, none acknowledged, none replayed, none reclassified by
hand. Each `next_at` is exactly `last attempt + 24 h`, so the table also states *when* each row last ran:
subtract a day from `next_at` and it matches the log to the millisecond (§5.3).

### 5.2 What this phase did not do to them

| Forbidden action | Done? |
|---|---|
| delete / acknowledge / manually reclassify | no — 9 rows in, 9 rows out |
| change their users, payloads, actor ids | no — `payload` untouched (the `actor_id` column above is read from it) |
| change their states, attempt counts, schedules **by hand** | no `UPDATE` was issued by this phase at all |
| replay | no |
| restart or redeploy a service that polls them | no command was issued — **but the environment did it for me: §5.3** |

### 5.3 GUARDRAIL DEVIATION — the dev watcher hot-reloaded the new code and activated it

This phase's brief says the shared dev relay "must not be restarted or allowed to process the nine historical
records during this phase". **It did.** No restart command was issued by this phase; the dev API runs under
`nest start --watch`, which recompiles and respawns `node dist/main` on **every** change under `apps/api/src` —
including spec files. Editing the source therefore *deployed* it to the dev environment. The record:

| Local time | Evidence (line numbers in `logs/api-out-2.log`) | What happened |
|---|---|---|
| 19:31:04 | `:151106` "File change detected" · `:151108` `platform-audit.service.ts:146:15 error TS2304: Cannot find name 'actorUnresolved'` · `:151113` "Found 1 error" | my two-step edit was momentarily invalid (the ternary landed 35 s before the predicate) |
| 19:31:39 | `:151115-151117` "File change detected" / "Found 0 errors" | first **successful** build of the provider change |
| 19:31:44 | `:151119` `[Nest] 22748 …` | **restart #1** |
| 19:31:59 | `:152581` `pid 24512`, `HrAuditOutboxRelayService`, `status:"rejected"`, `code:"AUDIT_ACTOR_UNRESOLVED"`, `stage:"relay.rejected"`, `outboxId 0d00bc9c…` | the new code names the real failure for a historical row. Its `next_at` became **+5 min** — the relays had not been rebuilt yet (`dist/modules/*/…relay.service.js` mtime 19:32:17) |
| 19:32:17 – 19:33:12 | dist mtimes | the four relay JS files and `platform-audit.service.js` rebuilt → **restart #2/#3** |
| 19:34:13 | `:154795` `pid 2908`, outbox `6aabdfca…` | parked: `next_at` = `2026-10-28 16:04:13.746Z` = **+24 h** |
| 19:35:15 | `:155551`, `:155554` `pid 9892` | two more rows parked, each `+24 h` |
| 19:37:00 | `:156291` `pid 4020`, outbox `0d00bc9c…` **again** | the *same* row that ran at 19:31:59 — now parked `+24 h` |
| 19:35:16 / 19:39:41 / 19:46:43 | rebuild markers; boots `pid 6684` (19:39:53) and `pid 12720` (19:47:00) | further restarts, each triggered by a source **or spec** edit |
| 19:49:18 | `SELECT …` on the four outboxes | state identical to 19:45 — nothing further ran after the rows were parked |

Two facts worth keeping from this, beyond the deviation itself:

1. **The classification is proven against the real failure**, not only against a fixture. All five live
   `relay.rejected` lines (`json-rejection-lines=5`, four distinct rows) carry
   `code:"AUDIT_ACTOR_UNRESOLVED"` from a real PostgreSQL `P2003` on a real Prisma 5.22 client — which is the
   evidence a unit test can only imitate.
2. **The 19:31:59 → 19:37:00 pair on one row demonstrates the two halves of S1 separately**, and reproduces
   PHASE-7.11 §10.1's mixed-instance note exactly: new provider + old relay = 5-minute backoff; new provider +
   new relay = 24-hour park, on the same row, 5m01s apart.

### 5.4 Why the transition was not reverted

Reverting the four HR rows to a 5-minute schedule would require an `UPDATE` of `next_at`/`attempts` on the nine
records — the precise action this phase forbids — and would put them back into the pointless retry loop the
phase exists to end. Their present state is the state S1 intends: **parked, retained, actor preserved**. If the
historical schedule must be restored, that is an operator decision (one `UPDATE … SET next_at = now()` per row
restores dispatch; nothing else about them changed), taken outside this phase.

### 5.5 The lesson for every future "implement, do not activate" phase

In this environment **`apps/api/src` is a deployment channel**. A phase that must not activate its effects has
three honest options, and the brief should name one of them: pause the `ariya-api` watcher (an explicit,
authorised stop), implement in a worktree the dev API does not watch, or accept activation and write the brief
accordingly. 7.12 took none of the three, and this record states the consequence instead of burying it.

---

## §6 — ROLLOUT WARNING (read before deploying this anywhere else)

The dev environment has already run this code (§5.3). For every other environment, the following are mandatory
and **none of them is satisfied by this phase**:

1. **Re-point the alert in the same change.** Any alert that greps `AUDIT_WRITE_FAILED` **by string** stops
   counting actor-FK failures the moment this ships. That is the intent — but if the alert is not re-pointed at
   `AUDIT_ACTOR_UNRESOLVED`, this phase makes the failure *quieter* than it was. There is no alert configuration
   in this repository (the string appears only in code, specs and reports), so this is an out-of-repo action
   that must be tracked by whoever owns the alerting.
2. **Expect a bounce during a rolling deploy.** An old instance still answers `AUDIT_WRITE_FAILED` and keeps the
   5-minute step; a new instance parks for 24 h. A row can alternate horizons until every instance is new. It is
   never lost, and §5.3 is a live sample of exactly that (§10.1 of PHASE 7.11 predicted it; the dev log now
   demonstrates it on one row 5m01s apart).
3. **Do not ship a `platform.audit@v1` producer** until plane C has a bounded disposition (§3.4).
4. **Decide what the nine rows should be.** Four of them are now parked in dev (§5.1). Production's copies of
   this residue — whatever they are — need their own decision before any backfill, replay or cleanup, and that
   decision is explicitly **not** part of S1.

After S2 (dropping `"AuditLog_userId_fkey"`, PHASE-7.11 §8.4) the new code changes *meaning*: it can no longer
be produced by a genuine deletion, so it becomes an integrity alarm for a malformed actor id or a re-introduced
constraint. Do not read its disappearance after S2 as evidence that S2 failed (PHASE-7.11 §10.2).

---

## §7 — UNRESOLVED LIMITATIONS (each one is a decision someone still owes)

| # | Limitation | Why it is not closed here | What closes it |
|---|---|---|---|
| 1 | plane C destroys the event for this failure | no existing loss-free **and** bounded mechanism (§3.2); the brief forbids inventing one | PHASE-7.11 §8.5: S3b (a reason vocabulary with durable parking) or S3c (a dead-letter path), reviewed as its own decision |
| 2 | the alert string is not re-pointed | no alerting configuration exists in the repository | an operator action, tracked outside the repo (§6.1) |
| 3 | the four HR rows already transitioned in dev | the dev watcher activated them (§5.3) | an operator decision, if the historical schedule is to be restored (§5.4) |
| 4 | `AUDIT_WRITE_FAILED` still covers every other write failure, including a `P2003` on another constraint | that is the purpose of "narrow": only the *measured* constraint is named | nothing — this is the correct residual, pinned by tests |
| 5 | the rejection union still has no exhaustive `switch`/`never` check | adding one would be a behaviour change across five files, out of scope | a future contract change; until then `audit.contract.spec.ts` carries the list and its comment says so |
| 6 | S1 does not record the nine events, and never will | S1 is a *disposition* change; making the events recordable is S2 (drop the FK), which is not authorised | PHASE-7.11 §8.4, with both of its preconditions |

---

## §8 — CONFIRMATION OF WHAT WAS **NOT** DONE

| Prohibition (brief) | Status |
|---|---|
| change schema or add a migration | **none.** No `schema.prisma` touched, no `migrations/` file added, no `prisma migrate` run |
| delete / acknowledge / update / replay / manually reclassify the nine records | **none.** The only statements issued against any database were the read-only `SELECT`s of §5.1. No `UPDATE`, `DELETE`, `INSERT` |
| change their users, payloads, actor ids, states, schedules **for testing** | **none.** Tests use in-memory doubles (`buildRelay()`/`mockFinancialPrisma()`); not one test opens a database connection |
| restart or redeploy a service that polls them | **no command issued. The environment restarted itself — §5.3, recorded, not hidden** |
| staging, commit, push, stash, reset, checkout | **none.** `git status` shows 12 modified files and this untracked report; nothing is staged |
| access `E:\ERP`, production services/containers, `publish-work`, backups, PM2 production outputs | **none.** `docker ps` was used once to separate the `ariya-dev-*` containers from the `aria-erp-*` ones; every database statement went to `ariya-dev-postgres` (dev), and no `aria-erp-*` container was entered, queried or modified. No file outside `E:\Ariya-Dev` was written except scratch files under `%TEMP%` |
| new users, credentials, roles, permissions, global configuration | **none** |
| expose secrets or tokens | **none.** No `.env` was read into this record; no token, password or connection string appears in it |
| proceed to S2, drop the FK, replay historical events | **none** |
| claim platform-wide realtime acceptance | **not claimed.** PHASE 7.8's matrix is untouched and remains authoritative |

The only artifact this phase **creates** is this file. Everything else is an edit to an existing source or spec
file, listed with line counts in §0.2.

---

## ANNEX A — VERBATIM MEASURED OUTPUT

### A.1 Jest (four runs; `exit=` is the process exit code)

```
# 1 — before the new tests
exit=0
Test Suites: 5 passed, 5 total
Tests:       109 passed, 109 total

# 2 — before the new tests
exit=0
Test Suites: 4 passed, 4 total
Tests:       47 passed, 47 total

# 3 — after
exit=0
PASS src/modules/financial/audit-outbox-relay.spec.ts
PASS src/modules/hr/hr-audit-outbox-relay.spec.ts
PASS src/modules/commerce/commerce-audit-outbox-relay.spec.ts
PASS src/modules/production/production-audit-outbox-relay.spec.ts
Test Suites: 4 passed, 4 total
Tests:       51 passed, 51 total

# 4 — after
exit=0
PASS src/platform/audit/audit.contract.spec.ts
PASS src/platform/audit/audit-read.contract.spec.ts
PASS src/platform/audit/platform-audit.service.spec.ts
PASS src/platform/audit/platform-audit-read.spec.ts
PASS src/platform/audit/audit-ingest.consumer.spec.ts
Test Suites: 5 passed, 5 total
Tests:       118 passed, 118 total
```

### A.2 Type check

```
$ tsc -p tsconfig.json --noEmit      # from apps/api, wrapper captures the code
STARTED Tue 10/27/2026 19:47:48.96
EXIT=0
```

No diagnostics were printed before `EXIT=0`, i.e. the API source tree (this tsconfig excludes `**/*spec.ts`)
type-checks clean. The specs themselves were type-checked by `ts-jest`, which reports a diagnostic as a test
failure — all nine suites passed.

### A.3 The nine records (read-only; `now_utc` = `2026-10-27 16:19:18Z`)

```
=== hr_db
 6aabdfca-089d-4506-88b0-5817545ccb37 | cee13ddc-a27c-431c-bbbc-efadaa903d57 |  72 | 2026-10-28 16:04:13.746+00 | fe446738-… | hr.mission
 e8cc2d31-6118-487f-83e1-15e877ee3143 | fe0af971-7eab-45f2-8a8a-57d48dd9c031 |  46 | 2026-10-28 16:05:15.299+00 | 93aa1e43-… | hr.mission
 d008148b-e328-4186-b9b1-ed26481d4f0d | a010eca3-b701-4f74-a61b-5f18cb3fcc13 |  46 | 2026-10-28 16:05:15.448+00 | ac63b312-… | hr.mission
 0d00bc9c-288a-4f35-b849-7e447cc92354 | e33410d7-2e3f-4c03-a8fc-c111517ed7f5 |  45 | 2026-10-28 16:07:00.443+00 | 75ea9c74-… | hr.mission
(4 rows)

=== commerce_db
 7ee9ffd0-… | c81dfa2c-… | 100 | 2026-10-28 05:26:30.167+00 | afd75341-… | commerce.purchase_document

=== production_db
 b5906666-… | bd62be19-… | 100 | 2026-10-28 14:31:36.979+00 | d3c1c183-… | production.bom.change
 4fd86f0b-… | 5632115a-… | 100 | 2026-10-28 14:33:47.022+00 | f6877743-… | production.bom.change

=== finance_db
 16d4cc10-… | 6b941e2e-… | 100 | 2026-10-28 04:39:43.127+00 | f7c1a0ed-… | financial.check-request
 73b6cd43-… | 37b00194-… | 100 | 2026-10-28 04:39:43.141+00 | 0dbad125-… | financial.check-request
```

### A.4 The live log (five `relay.rejected` lines with the new code, plus the build/restart markers)

```
# logs/api-out-2.log:151108-151117 — first build of the provider change
src/platform/audit/platform-audit.service.ts:146:15 - error TS2304: Cannot find name 'actorUnresolved'.
[7:31:04 PM] File change detected. Starting incremental compilation...
[7:31:18 PM] Found 1 error. Watching for file changes.
[7:31:39 PM] File change detected. Starting incremental compilation...
[7:31:39 PM] Found 0 errors. Watching for file changes.

# five JSON lines carrying the new code (4 distinct outbox rows; one row twice)
line 152581 | 19:31:59 | pid 24512 | HrAuditOutboxRelayService | status rejected | code AUDIT_ACTOR_UNRESOLVED
           | stage relay.rejected | auditId e33410d7-… | outboxId 0d00bc9c-…
line 154795 | 19:34:13 | pid  2908 | HrAuditOutboxRelayService | status rejected | code AUDIT_ACTOR_UNRESOLVED
           | stage relay.rejected | auditId cee13ddc-… | outboxId 6aabdfca-…
line 155551 | 19:35:15 | pid  9892 | HrAuditOutboxRelayService | status rejected | code AUDIT_ACTOR_UNRESOLVED
           | stage relay.rejected | auditId fe0af971-… | outboxId e8cc2d31-…
line 155554 | 19:35:15 | pid  9892 | HrAuditOutboxRelayService | status rejected | code AUDIT_ACTOR_UNRESOLVED
           | stage relay.rejected | auditId a010eca3-… | outboxId d008148b-…
line 156291 | 19:37:00 | pid  4020 | HrAuditOutboxRelayService | status rejected | code AUDIT_ACTOR_UNRESOLVED
           | stage relay.rejected | auditId e33410d7-… | outboxId 0d00bc9c-…     ← the 19:31:59 row, again

# restarts (each preceded by a "File change detected" at the same minute)
19:31:44  [Nest] 22748 …  19:39:53  [Nest] 6684 …  19:47:00  [Nest] 12720 …
counts over the whole file: json-rejection-lines=5   source-echo-lines=1
```

### A.5 `git status` — the twelve files, and the one file that is absent on purpose

```
 M apps/api/src/platform/audit/audit.contract.ts
 M apps/api/src/platform/audit/audit.contract.spec.ts
 M apps/api/src/platform/audit/platform-audit.service.ts
 M apps/api/src/platform/audit/platform-audit.service.spec.ts
 M apps/api/src/modules/hr/hr-audit-outbox-relay.service.ts
 M apps/api/src/modules/hr/hr-audit-outbox-relay.spec.ts
 M apps/api/src/modules/commerce/commerce-audit-outbox-relay.service.ts
 M apps/api/src/modules/commerce/commerce-audit-outbox-relay.spec.ts
 M apps/api/src/modules/production/production-audit-outbox-relay.service.ts
 M apps/api/src/modules/production/production-audit-outbox-relay.spec.ts
 M apps/api/src/modules/financial/audit-outbox-relay.service.ts
 M apps/api/src/modules/financial/audit-outbox-relay.spec.ts
?? docs/reports/PHASE-7.12-AUDIT-S1-IMPLEMENTATION.md      ← this file, untracked
```

`apps/api/src/platform/audit/audit-ingest.consumer.ts` and `…consumer.spec.ts` are **not** in that list: the
blocked plane is untouched.

---

## SIGN-OFF

- **Relay portion of S1:** implemented, 51 + 118 tests green, `tsc` clean, and observed working against the real
  failure in the dev process.
- **Consumer portion of S1:** blocked. No code, no test, no claim. The evidence is §3.2 and the gate is §3.4.
- **S1 as a stage:** **not complete** — and it cannot be called complete until plane C has a disposition that is
  both loss-free and bounded, or until a reviewed decision states that plane C will not carry this failure class.
- **One guardrail deviation:** recorded in §5.3 with timestamps, line numbers, PIDs and the measured effect on the
  four HR rows. It was caused by the dev environment's hot reload of a source edit, not by a restart command,
  and it was not reverted because reverting would be a second unauthorised write to the nine records.