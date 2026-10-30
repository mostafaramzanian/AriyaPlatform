# Phase 7.17 — Audit Consumer: implementation readiness (prepared, not implemented)

**Workspace** `E:\Ariya-Dev\` · **branch** `ui-redesign` (HEAD `6ebdb4c`) · **Environment** Development ·
**Prepared by** Phase 7.20C, Workstream C2 · **Nothing in this document is implemented, and no file under
`apps/api/src`, no schema, no migration, no relay configuration and no runtime was touched to write it.**

## §0 — What this document is, and what it is not

| is | is not |
| --- | --- |
| A readiness note that turns the **already-approved** design (`PHASE-7.11-AUDIT-FAILURE-CONTRACT-DESIGN.md` §8/§9, `PHASE-7.12-AUDIT-S1-IMPLEMENTATION.md`) and the plan 7.18A §8 derived from it into an executable checklist | A new design. Where the approved material does not decide something, this note says **MISSING DECISION** and names it (§9) |
| A **static, source-referenced** description of what the consumer and the four relays do today (line numbers below are from this checkout, read in this phase) | A test result. **No jest, no e2e, no live harness and no migration ran in Phase 7.20C.** Every "current behaviour" statement is read from source |
| A scoping statement for the change, its tests, its rollout and its rollback | An authorisation to make the change. 7.18A §8.5-2 requires a phase explicitly allowed to edit `apps/api/src`; Phase 7.20C is not one |

## §1 — Current behaviour, from the source

### 1.1 The consumer — `apps/api/src/platform/audit/audit-ingest.consumer.ts`

| aspect | what the code does today | where |
| --- | --- | --- |
| Transport | `amqp-connection-manager` against `RABBITMQ_URL`; a durable topic exchange, one durable queue, one binding pattern; unconfigured broker → a warning and **no ingest at all** | `:145-154`, `:138-143` |
| Back-pressure | `channel.prefetch(AUDIT_MAX_IN_FLIGHT)` bounds unacknowledged events in the process | `:156-158` |
| Decode | `json: true` is **publish-side only**; the delivery body is a `Buffer` and `decodeAuditDelivery` decodes it once, explicitly. Unparseable bytes are **poison** → `dropped` | `:32-70`, `:186-196` |
| Validation | `validateAuditEvent` — the same validator the in-process writer uses, so "the tenant is required" is one rule, not two | `:198-208` |
| Write | `this.audit.record(event)` — one call, and the result drives the disposition | `:210` |
| **Disposition (the lossy edge)** | `rejected` → **`retry` only when `code === 'AUDIT_WRITE_FAILED'`**; every other rejection code is `dropped` | `:212-216` |
| Broker policy | `retry` → `channel.nack(message, false, true)`; every other action → `channel.ack(message)`; an unexpected throw → `nack(..., requeue=true)` | `:164-175` |
| Retry shape | An immediate requeue **in place**: no delay, no attempt counter, no cap — the requeued message returns to the head of the same queue as fast as the broker can redeliver it | `:166` |

**The two consequences the design was written to remove, restated precisely:**

1. **Rejection is destruction.** A deterministic platform refusal that is *not* `AUDIT_WRITE_FAILED`
   (`AUDIT_ACTOR_UNRESOLVED` is the one the platform actually produces today —
   `platform-audit.service.ts:264-267`) is `ack`ed and never retried, while the sending relay keeps its
   row parked precisely because its own contract calls that refusal deterministic
   (`audit.contract.ts:131-143`, `hr-audit-outbox-relay.service.ts:50-51`). The event therefore exists on
   one side and is gone on the other, with no operator-visible difference between "dropped on purpose"
   and "never arrived".
2. **Retry is a hot loop with no bound.** `AUDIT_WRITE_FAILED` is requeued immediately and indefinitely.
   A database outage longer than a few seconds turns every in-flight event into a spinning head of
   queue, and the only observable is one log line per attempt.

### 1.2 The contract — `apps/api/src/platform/audit/audit.contract.ts`

| fact | where |
| --- | --- |
| A closed code vocabulary that names two *write outcomes* (`AUDIT_WRITE_FAILED`, `AUDIT_ACTOR_UNRESOLVED`) next to the envelope codes | `:74-100` |
| `AUDIT_WRITE_FAILED` is the single deliberate **transient** code | `:118-122` |
| The disposition predicates the relays already use (`auditRejectionDisposition`, `auditRejectionParksOnFirstAttempt`), whose only `deterministic` member so far is `AUDIT_ACTOR_UNRESOLVED` | `:131-143` |

### 1.3 The write path — `apps/api/src/platform/audit/platform-audit.service.ts`

| outcome | when | where |
| --- | --- | --- |
| `recorded` | the insert succeeded, or the identity fallback produced a row | `:121-181`, `:185-220` |
| `rejected` with `AUDIT_ACTOR_UNRESOLVED` / `AUDIT_WRITE_FAILED` | an actor that cannot be resolved vs. a write that failed for an environmental reason | `:242-267` |
| `duplicate` | the same `auditId` already exists with the same content digest | `:379` |
| `conflict` | the same `auditId` exists with a **different** digest | `:396` |
| Every row carries `actorIdSnapshot` | so a historical event's actor survives the referenced user's disappearance | `:74`, `:155` |

### 1.4 The four relays — `modules/{hr,commerce,production,financial}/*-audit-outbox-relay.service.ts`

| fact | where |
| --- | --- |
| Contributory behaviour, for contrast with the consumer: failures increment `attempts`, reschedule `nextAt` with linear backoff capped at 5 minutes, and a deterministic rejection is **parked to a once-a-day retry after `REJECTED_PARK_AFTER_ATTEMPTS = 100`** — the row is never silently discarded | `hr:29-32`, `:45-52` |
| Phase 7.12's narrowing: `AUDIT_ACTOR_UNRESOLVED` parks on the **first** attempt (`parkOnFirstAttempt`), so a historical identity gap does not burn 100 attempts | `hr:172-178` |
| The claim is an optimistic single-flight lease written into `nextAt`, so two relay instances cannot process one row | `hr:197-213` |
| Invalid payload → parked and kept for inspection, never deleted | `hr:121-126` |

**Read together, §1.1 and §1.4 state the change's whole justification:** the relay side already treats a
deterministic rejection as "keep it, retry slowly, never lose it", while the consumer side treats the
same rejection as "discard it". Phase 7.17 exists to make the consumer's disposition as
non-destructive as the relay's — and to bound its retries, which the relay already bounds and the
consumer does not.

## §2 — The change, in the order the approved plan puts it

### 2.1 The one change that justifies the phase (7.18A §8.2-1, from 7.11 §4.2d)

**Make the consumer's `rejected` branch requeue-by-default, with the code logged.** Concretely, in
`audit-ingest.consumer.ts:212-216`, the disposition stops being "`AUDIT_WRITE_FAILED` retries, everything
else is destroyed" and becomes "the event is never destroyed on a rejection the platform might later be
able to resolve". The `AUDIT_WRITE_FAILED` special case remains the code that *may* take the immediate
retry path.

**Why this is not "retry everything forever".** A requeue that is not bounded is the second defect in
§1.1-2, so the disposition change and the retry bound (§3) are one piece of work, not two: the reason
the current code destroys rejections is that it has no place to put them.

### 2.2 The durable path for permanently unresolvable events (7.18A §8.2-2, from 7.11 §8.5)

The approved plan is explicit that **S3 is not justified yet**, and it names the three *observed*
triggers that would justify it: a producer on `audit.#`; a third write-failure code; an operator needing
"why" after the log rotated. None of those three is observed by Phase 7.20C, so this note does **not**
put a dead-letter exchange, a new ledger table or a relay reason column into 7.17. What it does require
is the *cheapest* durable answer that removes the destruction:

1. **A bounded attempt count carried by the message** (`x-death` / a header, or the broker's own
   redelivery count) and, once the bound is reached, a **terminal disposition that keeps the message**
   rather than acking it away;
2. the terminal artifact being a **queue, not a log line** — the least-code variant consistent with
   "durable" is a second durable queue on the same exchange with no consumer, so the event survives and
   an operator can inspect it later without any schema change;
3. the **reason** (the rejection code) preserved with the message, so the log line is a convenience
   rather than the only record.

If, and only if, a trigger is observed, the escalation order the approved plan fixes is
**3a relay-only reason column → 3b ledger → 3c broker DLX**, and 3c is knowingly expensive: it requires
deleting and re-creating the durable queue, which is a message-loss window.


## §3 — Bounded retries, backoff and operational visibility

| requirement | what 7.17 should implement | how it is verified without a broker |
| --- | --- | --- |
| Bounded retries | an attempt counter per message (broker `x-death` header or an explicit header), with the terminal disposition of §2.2 at the bound | `consume()` is public and broker-free (`:181-185`), so the counter's effect is unit-testable by calling it twice with the same envelope and header |
| Backoff | a delay before redelivery instead of `nack(..., requeue=true)` in place. The cheapest bounded mechanism is a **retry queue with a per-message TTL** that dead-letters back to the ingest queue, because it needs no new process and no scheduler | the topology is asserted in the channel `setup` callback; a unit test asserts the declared queue/TTL arguments, and the delay itself is a broker property, not application logic |
| Backoff ceiling and attempt cap | the same shape the relays already use (linear, capped at 5 minutes, `REJECTED_PARK_AFTER_ATTEMPTS = 100` — `hr:29-32`, `:45-52`) so one platform has one retry language | the constants are asserted next to the relay's, in the same test file, so a change to one is a visible change to the pair |
| Operational visibility | one structured log line per transition with `{ code, attempt, disposition, auditId }`, and **no secrets or payload bodies**; the existing `stage` vocabulary (`consume.rejected`, `consume.unexpected`) is extended, never renamed | the spec asserts the emitted log object for each transition |
| Head-of-queue protection | the prefetch bound already exists (`:156-158`); with attempts bounded, a poison-but-valid event can no longer hold the head indefinitely | a unit test drives an always-rejecting envelope to its terminal disposition and asserts the third call is the last one attempted |

## §4 — Idempotency and audit-history preservation

| property | how it holds today | what 7.17 must not break |
| --- | --- | --- |
| Duplicate delivery | `record()` returns `duplicate` when the `auditId` already exists with the same digest (`platform-audit.service.ts:379`) | A requeue policy makes duplicate delivery *more likely*, not less: the `duplicate` and `conflict` dispositions must keep acking immediately, exactly as now |
| Conflict (same id, different content) | returns `conflict` (`:396`) and is never treated as a retryable write failure | must stay non-retryable in the consumer's new branch |
| Immutability | the trail is append-only; nothing in the write path updates an existing row | no new `UPDATE`/`DELETE` on `AuditLog` may appear in the consumer; the change is in the *ack policy*, not the write |
| Historical residue | untouched: the nine events and the 7.14 probe row are outside the consumer's reach | the change must not query, reschedule, replay, acknowledge or delete any historical event; 7.15A already delivered the nine at the data level, and only the 7.15 collection speaks for them |

## §5 — Behaviour when the actor identity is absent or unlinked

The platform already answers this question, and the answer is the design 7.17 must respect rather than
re-invent:

1. `record()` writes the row with `userId = NULL` **and** `actorIdSnapshot` = the payload's actor
   (`platform-audit.service.ts:74`, `:155`, `:185-220`). An event whose actor no longer exists is
   therefore **recordable, not rejectable** — which is why the historical nine were closed by 7.15A.
2. `AUDIT_ACTOR_UNRESOLVED` is produced only when the actor cannot even be snapshotted
   (`:242-267`). It is the code the relays park on the first attempt (7.12) and the one the consumer
   currently **destroys** — the single most concrete reason this phase exists.
3. Therefore the consumer's new default must treat `AUDIT_ACTOR_UNRESOLVED` as **keep, bounded-retry, then
   retain** — not as a poison envelope. Poison is bytes that are not JSON, or an envelope that fails
   `validateAuditEvent`; those remain `dropped` and acked.

## §6 — Tests the phase must carry

| # | required test | tier and shape | passes today? |
| --- | --- | --- | --- |
| 1 | **Transient failure** → the event is retried, with backoff | unit: `audit-ingest.consumer.spec.ts`, `record()` stubbed to return `AUDIT_WRITE_FAILED`; assert `retry` and the attempt counter | partially — the retry exists, the bound does not |
| 2 | **Permanent failure** → the event is NOT destroyed: it ends in the durable terminal artifact | unit: `record()` stubbed to return `AUDIT_ACTOR_UNRESOLVED`; assert the terminal disposition is not `dropped` | **no — this is the change** |
| 3 | **Restart recovery** → an event that was in flight when the process died is still ingestable and does not produce a second trail row | unit + e2e: the broker-free `consume(envelope)` called after a simulated restart; plus the existing e2e project if a database-backed case is added | partially — dedupe exists; the restart case is not asserted |
| 4 | **Duplicate delivery** → `duplicate` and acked once, exactly one row | unit: same envelope twice, assert one `recorded` + one `duplicate`, and one row in the fake store | yes (existing contract tests cover `duplicate`; the consumer-level assertion is the addition) |
| 5 | **Eventual success** → after the transient window closes, the retried event records exactly once | unit: fail N times then succeed; assert one row and one `recorded` | partially |
| 6 | **Nothing is destroyed by default** | unit: a rejection code that is *new* to the vocabulary must not be dropped silently | **no — this is the invariant the change introduces** |
| 7 | The four relay regressions stay green | unit: the existing relay specs, unchanged | yes (7.12 §4 recorded it green; **Phase 7.20C did not re-run them**) |


## §7 — Migration and schema implications

| question | answer |
| --- | --- |
| Does the disposition change need a migration? | **No.** The ack policy, the retry bound and the terminal artifact are runtime topology and code, not schema |
| Does the terminal artifact need a table? | **No, at the cheapest variant** (§2.2-2): a durable queue with no consumer needs no DDL. A ledger table would be S3-3b and is explicitly deferred |
| Does anything need a new column on `AuditOutbox`? | Not for this change. S3-3a (a relay reason column) is the escalation if an operator needs "why" after the log rotates — and it is a *relay* change, not a consumer change |
| Is `AuditLog` touched at all? | No. The change sits upstream of the write: it decides whether a message is acked, nacked or retained |
| S2 (dropping `AuditLog_userId_fkey`) | **Deliberately excluded.** 7.18A §8.2-3 forbids folding it in; putting a schema stage behind a code change is the exact pattern the approved plan refuses |
| The migration command, if a later S2 phase runs | `npm run prisma:migrate:core` (owner-specific), **never** the fan-out |

## §8 — Rollout and rollback

| step | action | evidence that it worked |
| --- | --- | --- |
| R0 — preconditions | §10 checked and recorded; the S1 regression suite run green **in the phase that makes the change** (7.18A §8.5-3) | that suite's own output, quoted with its exit code |
| R1 — unit tier first | land the consumer change with tests 1, 2, 4, 5 and 6 green; the relay specs untouched | `npm test -- src/platform/audit` exit 0, and the four relay specs exit 0 |
| R2 — the broker topology (retry queue with TTL, terminal queue) | a configuration change inside the consumer's `setup` callback; it is idempotent (`assertQueue`), so it can land before or after the code | a startup log line naming the declared queues, plus `rabbitmqctl list_queues name arguments` on the Development broker |
| R3 — observe on the Development host | one normal event must still record exactly once end to end; one `AUDIT_ACTOR_UNRESOLVED` must now be retained instead of destroyed | the trail row for the normal event; the retained message visible in the terminal queue |
| R4 — rollback | revert the consumer file and restart the API process. The retry/terminal queues are inert without the code: nothing consumes them, and leaving them declared loses nothing | after rollback, a normal event still records once and the queue contents remain inspectable |
| Rollback bound | the rollback is **code-only** and needs no data repair, because nothing in the change writes to a table | stated as the reason the change is safe to attempt |

## §9 — What is not decided (MISSING DECISION, not invention)

| # | open decision | who must decide | why this phase cannot |
| --- | --- | --- | --- |
| 1 | **The historical residue decision** for S2: (a) let S2 deliver the nine, or (c) keep them parked with a documented reason (7.11 §8.6, recommended for this dev host) | the user/owner, before any S2 deploy | 7.18A §8.2-4 forbids this phase from making it, and the 7.15 collection the decision should follow is still **PENDING** |
| 2 | **The retry bound and the backoff ceiling** for the consumer | the phase that implements 7.17 | the approved material fixes the relay's values (100 attempts / 5 minutes) but does not state the consumer's; copying the relay's is a *proposal* here, not a decision already taken |
| 3 | **The terminal artifact**: a durable queue with no consumer (cheapest), a ledger table (3b), or a broker DLX (3c) | the phase that implements 7.17, and only if a trigger is observed | 7.11 §8.5 requires an *observed* trigger before S3 in any form |
| 4 | Whether the consumer should also emit a **counter/metric** for retained events | the observability owner | no counter exists today, and adding one is a smaller, separate change |


## §10 — Prerequisites, and the one thing Phase 7.20C can state about them

| # | prerequisite (7.18A §8.5) | state as of this document |
| --- | --- | --- |
| 1 | the 7.15 outcome collection must have reported | **PENDING** — the one-time schedule `sched_80d2c221-…` is still enabled with `nextRunAt 2026-10-28T16:15:00Z`, which was **in the future** at every observation instant of Phase 7.20C. The nine are *data-level* complete through **7.15A**, which is a different run and does not satisfy this prerequisite (`docs/evidence/phase-7.20c/schedule-status.json`) |
| 2 | a phase authorised to edit `apps/api/src` | **NOT MET by 7.20C** — this phase is read-only for product source under its own brief |
| 3 | the three S1 regressions green before the change | **NOT RE-RUN** by 7.20C; 7.12 §4 recorded them green, and nothing here re-verifies that |

**Consequence, stated plainly:** Phase 7.17 is *ready to be started* — the design, the code locations,
the tests, the rollout and the rollback are all identified above — and its first prerequisite is still
open by design. Nothing in Phase 7.20C moves that prerequisite, and nothing in this document should be
read as having executed any part of 7.17.

## §11 — Proof that normal successful delivery is unaffected

| claim | why it holds | how 7.17 must prove it |
| --- | --- | --- |
| A successful write still records exactly once | the disposition change is downstream of `record()`: the `recorded` branch returns the status unchanged and its ack path is untouched | the `recorded` unit case (§6 test 5) plus one live normal event on the Development host (R3) |
| Duplicate delivery still collapses to one row | `record()`'s `duplicate` branch is not part of the changed expression | §6 test 4 |
| Throughput does not regress on the success path | success performs the same single `record()` call and the same single `ack`; the retry queue is only reached on a failure | §6 test 5, asserted as "no extra broker interaction on success" |
| No audit history is rewritten | nothing in the change touches `AuditLog`; the append-only invariant is unchanged | a diff review of the change against this note, and the absence of any new `UPDATE`/`DELETE` on `AuditLog` in it |

## §12 — One-line summary

**The consumer destroys exactly the rejections the relays keep, and its only retry is an unbounded
immediate requeue; Phase 7.17 changes the disposition to requeue-by-default with the code logged, bounds
the retries with backoff and a durable terminal artifact, and must refuse the eight shortcuts 7.11 §8.7
names — while its first prerequisite, the 7.15 collection, is still PENDING.**

