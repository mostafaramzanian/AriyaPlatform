# Phase 7.17A — Audit Consumer: closure of the four open decisions

**Status: DECISION CLOSURE ONLY. Nothing was implemented, activated, migrated, restarted or written.**

| item | value |
| --- | --- |
| workspace | `E:\Ariya-Dev`, branch `ui-redesign`, HEAD `6ebdb4cab95fe757caa791705449156e3ca13481` |
| subject under decision | the `platform.audit@v1` ingest consumer (`apps/api/src/platform/audit/audit-ingest.consumer.ts`) |
| inputs closed | the four MISSING DECISIONs recorded in `PHASE-7.17-AUDIT-CONSUMER-IMPLEMENTATION-READINESS.md` §9 lines 185-188 |
| product source | **not touched** (no file under `apps/api/src` was written by this phase; the pre-existing uncommitted modifications there are an earlier phase's, documented in §15.1) |
| runtime | **not touched** (no `pm2` start/stop/restart, no `docker` state change, no `/admin/observability` call) |
| data | **not touched** — three read-only `SELECT` batches, shown in §1.3 and §15 with their timestamps |
| scheduled 7.15 collection | **left PENDING and untouched** (`sched_80d2c221-1b6d-4da0-8f44-83a3fb59487a`, `nextRunAt 2026-10-28T16:15:00Z`, §15) |
| guards held | staged files = 0; no `git` state-changing command; no migration; no test-data write |

## §0 — What this document is, and what it is not

| this document is | this document is not |
| --- | --- |
| a closure of the four decisions 7.17 §9 left open, one per §3-§6, each with alternatives, evidence, risk, latency/resource and compatibility analysis | an implementation of 7.17 — no line of product source changed |
| the design the 7.17 implementation should follow, written so a reviewer can falsify it against the code | a claim that the Audit Consumer defect is fixed. **It is not fixed**: today's consumer still destroys `AUDIT_ACTOR_UNRESOLVED` and still nacks unbounded (`:166`, `:173`, `:215`) |
| a register of which decisions still need an owner signature (§14) | a substitute for the owner's signature |
| an analysis grounded in the files as they exist, quoted by line | a re-derivation of prior forensics; §1.2 lists what was reused instead |

Two findings in this document go **beyond** the four decisions recorded, and they are labelled as such
because a reviewer must see them before approving an implementation:

1. **D2 is not a numbers-only decision.** Bounding attempts at all requires deciding *where an attempt
   counter can live*, and only three mechanisms exist (§4.2). One of them requires re-declaring the
   existing durable ingest queue, which RabbitMQ refuses (`PRECONDITION_FAILED`) unless the queue is
   deleted and re-created — a message-loss window. This document refuses that mechanism and recommends
   the one that leaves the ingest queue's declaration byte-identical.
2. **D3's terminal artifact is load-bearing for D2.** "Bounded retry" is unimplementable without a
   terminal disposition (§4.5), so the cheapest artifact from the approved plan (§2.2-2 of the readiness
   note) is not optional decoration — it is the end state the bound implies. 7.11's S3 tiers (3b/3c)
   stay deferred exactly as they were.

## §1 — Reference base

### 1.1 Read this phase (source, at these lines)

| file | lines | what was taken from it |
| --- | --- | --- |
| `apps/api/src/platform/audit/audit-ingest.consumer.ts` | 32-80, 81-100, 130-220 | the decode rule (`:62`), `AUDIT_MAX_IN_FLIGHT = 10` (`:79`), `start()` (`:132`), the single channel with its documented publish-side option (`:146-150`), the topology (`:152-154`), prefetch (`:158`), consume (`:160`), and the three disposition exits: `nack(message,false,true)` (`:166`, `:173`), `result.code === 'AUDIT_WRITE_FAILED' ? 'retry' : 'dropped'` (`:215`), `'dropped'` (`:195`, `:207`) |
| `apps/api/src/platform/audit/audit.contract.ts` | 38, 41, 51, 54, 73-100, 105-122, 131-143, 199-201 | the exchange/queue/binding names and the vocabulary: `auditRejectionDisposition()` (`:121-122`, defaulting to `deterministic`), `AUDIT_WRITE_FAILED` (`:82`) as the single `transient` code, `AUDIT_ACTOR_UNRESOLVED` (`:100`) |
| `apps/api/src/platform/audit/platform-audit.service.ts` | 76, 121, 142-155, 181-222, 231-267, 379, 396 | the 7.13 fallback insert, `actorIdSnapshot`, and that `failed()` is the *one* rejection path |
| `apps/api/src/platform/audit/audit-ingest.consumer.spec.ts` | 86, 175-249, 249-441 | the harness (`fakeChannel`, `startWithBroker()`), the broker-wiring assertions (`:202-227`), and every ack-policy case (`:257-441`) that must stay green or be deliberately re-pointed |
| `apps/api/src/modules/hr/hr-audit-outbox-relay.service.ts` | 29-32, 44, 50-51, 176-178, 230-243 | the platform's existing bounded-retry language: `MAX_BACKOFF_MS = 300_000`, `REJECTED_PARK_AFTER_ATTEMPTS = 100`, `Math.min(MAX_BACKOFF_MS, nextAttempt * 60_000)` |
| `apps/api/src/observability/observability-health.service.ts` | 8-29, 38, 82-84, 96-141 | the metrics surface: `MetricSample` (`:38`), `metrics(): MetricSample[]` (`:127`), and the names `observability_queue_depth/_capacity/_rows_enqueued_total/_rows_dropped_total` (`:137-141`) |
| `apps/api/src/observability/observability.controller.ts` | 86-96 | `GET /admin/observability/health` and `GET /admin/observability/metrics` (`:93-96`) |
| `apps/api/prisma/core/schema.prisma` | 577-605, 622 | `AuditLog` (`:577`), `userId String?` (`:587`), `actorIdSnapshot String?` (`:605`), `onDelete: SetNull` (`:622`) |
| `apps/api/prisma/{hr,commerce,production,financial}/schema.prisma` | — | `model AuditOutbox` lives in the four tenant schemas (`hr:2157`, `commerce:2291`, `production:647`, `financial:571`), not in Core |
| `node_modules/amqp-connection-manager/dist/esm/ChannelWrapper.js` (v5.0.0) | 111-120, 209, 228, 251-254, 381-398 | `publish()` returns a promise that resolves **only when the message has been sent** (`:111-120`); `_confirm` defaults to **true** (`:228`), so the channel is a *confirm* channel (`:251`); and `_getEncodedMessage()` with `json: true` executes `Buffer.from(JSON.stringify(content))` (`:383-384`), while a `Buffer` is passed through untouched only when `json` is **not** set (`:387-389`) |

### 1.2 Reused, not re-derived

The 7.10-7.15 forensics stand as written and were not repeated: the broker topology as measured
(`domain_events` topic + `platform.audit.ingest` durable, **`arguments = []`**, plus the sibling
`platform.revocation.ingest`) from 7.11 A.5; the intended-death contract from 7.11 §6 and the S1/S2/S3
tiering from 7.11 §8; the 7.13 actor-snapshot fallback; the 7.15A accelerated-outbox outcome (the nine
delivered, the four outboxes left at 0 rows, trail 1267 → 1276); and 7.18A's realtime/observability
readiness. Where this document needs a *current* number it measured one (§1.3) rather than quoting a
stale one.

### 1.3 Measured this phase (read-only, one instant)

Commands: `docker exec -i ariya-dev-postgres psql -U aria_user -d <db> -v ON_ERROR_STOP=1 --no-psqlrc`
with `SELECT`-only SQL piped from `%TEMP%\aria-717a-core.sql` and `%TEMP%\aria-717a-outbox.sql`
(one `count(*)`, one `GROUP BY "auditId"`, and one `count(*)` per tenant `AuditOutbox`; no `RETURNING`,
no `FOR UPDATE`, no write of any kind).

| measurement | value | wall clock (UTC) |
| --- | --- | --- |
| `core_db` → `count(*) FROM "AuditLog"` | **1389** | 2026-10-28 06:19:21.193 |
| `core_db` → rows with `actorIdSnapshot IS NOT NULL` | **42** | same instant |
| `core_db` → rows with `userId IS NULL` | **386** | same instant |
| `core_db` → the nine historical `auditId`s present in the trail | **9 of 9, with 1 row each** (`GROUP BY "auditId"` returned 9 rows) | same instant |
| `core_db` → the 7.14 probe row `0714ae00-0000-4000-8000-0000000a0001` | **present (1)** | same instant |
| `hr_db` / `commerce_db` / `production_db` / `finance_db` → `count(*) FROM "AuditOutbox"` | **0 / 0 / 0 / 0** | 2026-10-28 06:19-06:20 |

These figures are deliberately **not** presented as a freeze-frame continuation of 7.15A's close-out:
ordinary product traffic has appended rows since then (1276 → 1389), which is expected and is not this
phase's doing. What they decide is the single thing decision 1 needs — **the four outboxes are empty and
the nine are each in the trail exactly once.**

## §2 — The four decisions, as recorded (verbatim from 7.17 §9, lines 185-188)

| # | open decision (quoted) | who must decide (quoted) | why 7.17 could not (quoted) |
| --- | --- | --- | --- |
| D1 | "**The historical residue decision** for S2: (a) let S2 deliver the nine, or (c) keep them parked with a documented reason (7.11 §8.6, recommended for this dev host)" | "the user/owner, before any S2 deploy" | "7.18A §8.2-4 forbids this phase from making it, and the 7.15 collection the decision should follow is still **PENDING**" |
| D2 | "**The retry bound and the backoff ceiling** for the consumer" | "the phase that implements 7.17" | "the approved material fixes the relay's values (100 attempts / 5 minutes) but does not state the consumer's; copying the relay's is a *proposal* here, not a decision already taken" |
| D3 | "**The terminal artifact**: a durable queue with no consumer (cheapest), a ledger table (3b), or a broker DLX (3c)" | "the phase that implements 7.17, and only if a trigger is observed" | "7.11 §8.5 requires an *observed* trigger before S3 in any form" |
| D4 | "Whether the consumer should also emit a **counter/metric** for retained events" | "the observability owner" | "no counter exists today, and adding one is a smaller, separate change" |

Two notes on the quoted text, because they change what "closing" a decision means:

- D1's premise is the 7.15 collection being PENDING. It is still PENDING (§15), but the *decision it was
  waiting on* has moved anyway, because 7.15A delivered the nine at the data level (§1.3). §3 therefore
  closes D1 on measured state, not on the scheduler.
- D3 offers a tiered list, and its "only if a trigger is observed" clause governs the S3 *tiers* (3b/3c).
  The first tier — a durable queue with no consumer — is already part of the approved plan (§2.2-2) and is
  required by D2's bound (§4.5). §5 therefore adopts tier one and keeps 3b/3c deferred, unchanged.

## §3 — D1: the historical residue decision

### 3.1 The decision, restated as a question about *now*

The question 7.11 §8.6 framed was: at an S2 deploy that drops `AuditLog_userId_fkey`, do the nine
parked events (a) get delivered as ordinary history, or (c) stay parked with a documented reason?
7.15A removed the substrate of that question: all nine were driven through the relay and are in the trail
(it measured `AUDIT PERSISTED` 9/9, outbox rows gone, trail 1267 → 1276). This phase re-measured the two
facts the question depends on (§1.3):

- `hr_db`, `commerce_db`, `production_db`, `finance_db`: **0 rows each** in `AuditOutbox`.
- The nine `auditId`s in `core_db."AuditLog"`: **present, exactly one row each.**

So the residue is **empty**. There is nothing parked to keep and nothing left to deliver.

### 3.2 Alternatives

| option | what it would mean today | verdict |
| --- | --- | --- |
| (a) let S2 deliver the nine | S2's deploy would drive nine relay passes for rows that no longer exist | **vacuous** — the nine are already delivered and the outboxes are empty; S2 would deliver nothing |
| (b) some third option (re-drive, re-queue or re-key them) | would write to the trail for events that are already recorded once, and would touch historical data 7.17 is forbidden to touch | **refused** — no benefit, real risk (duplicate/conflict rows, or worse, an accidental rewrite of history) |
| (c) keep them parked with a documented reason | there is nothing parked; "keeping" is a no-op | **subsumed** — the outcome (c) protects is already the fact on the ground |
| (c′) record the measured closure, and re-derive S2's justification before scheduling it | state in writing that no pre-S2 residue exists, that the nine are never rewritten or deleted, and that S2's remaining benefit is re-derived *before* a phase is staffed for it | **recommended** |

### 3.3 Evidence

| claim | evidence |
| --- | --- |
| the nine are durable history exactly once | §1.3: 9 of 9 present, `1` row per `auditId` |
| nothing was rewritten or deleted | §1.3: the 7.14 probe row is still present; the append-only trail gained rows only by ordinary traffic; this phase ran `SELECT` only |
| the four outboxes hold no residue | §1.3: 0 / 0 / 0 / 0 |
| the nine entered the trail without dropping an FK | 7.15A: they were delivered through the relay's normal path, with `actorIdSnapshot` from the payload actor; `platform-audit.service.ts:181-222` is the 7.13 fallback that made an actor-less event recordable |
| S2's original justification has narrowed | `audit.contract.ts:100` + its comment block: after 7.13, `AUDIT_ACTOR_UNRESOLVED` means "**nothing was written**" (both inserts failed), not "the actor was deleted"; the actor-deleted case is now *recorded* with `userId = NULL` + `actorIdSnapshot` |

### 3.4 Risk, latency/resource, compatibility

| dimension | analysis |
| --- | --- |
| risk of (c′) | **none to the data** — it is a written statement plus an added precondition on S2. The one real risk is the opposite of the one 7.11 feared: a future S2 phase staffed on the *old* justification ("otherwise these nine are never recorded") would be doing schema work for a reason that 7.13+7.15A already satisfied. That is a **planning** risk, and it is closed by making the re-derivation an explicit precondition (§14 A4) |
| latency / resource | zero — no code, no queue, no job, no query in the product path. Deciding (c′) costs nothing to operate |
| compatibility | no wire, topology, schema or API consequence. It does interact with S2 as *sequencing*: S2 changes `onDelete: SetNull` (`core/schema.prisma:622`) and is therefore a schema stage; 7.17 §7 row 6 already forbids folding it into a code change, and this closure keeps that separation intact |
| what would have to be true for (a) to be right | at least one of the nine absent from the trail, or a non-empty outbox. Both falsified in §1.3 |

### 3.5 Recommendation — D1

> **D1 = (c′).** Close the historical-residue question as **"no residue exists"**: the nine are durable
> history, each exactly once; the four outboxes are empty; the nine must never be rewritten, deleted or
> re-driven; and **S2's justification must be re-derived before any S2 phase is scheduled** (7.13's
> fallback insert and snapshot column have consumed most of the original argument).

**Approval flag: D1 needs an owner signature** — it is explicitly the owner's decision (7.17 §9), and it
retires a premise of 7.11's S2 record. It needs **no** approval to *implement* anything, because it
implements nothing.

## §4 — D2: the retry bound and the backoff ceiling

### 4.1 What D2 actually asks, split in two

D2 as recorded asks for numbers ("the retry bound and the backoff ceiling"). Reading the consumer
against the code, the numbers are the *second* half of the decision, because a bound is only meaningful
if attempts can be **counted**, and today they cannot:

| what the code can know about a delivery today | evidence |
| --- | --- |
| `message.fields.redelivered` — a **boolean**, not a count | amqplib delivery fields; nothing in the consumer reads it |
| the delivered `Buffer` and its properties — *we* published nothing, so no attempt header exists | `:146-150` (publish-side only, and the comment says so), `:188` (`decodeAuditDelivery(message.content)`) |
| nothing else: the in-place `nack(message, false, true)` at `:166`/`:173` returns the message **without adding state** | `:164-175` |

So "bound the retries" is not a constant to pick; it is a mechanism to choose. §4.2 chooses it, §4.3-§4.5
then pick the numbers.

### 4.2 The mechanism constraint (the part D2's wording hides)

| mechanism | where the count lives | does it change the ingest queue's declaration? | loss window? | new process/table? | delay achievable? | usable for messages published by others? |
| --- | --- | --- | --- | --- | --- | --- |
| **M1 — DLX on the ingest queue**: declare `x-dead-letter-exchange` on `platform.audit.ingest`, `nack(requeue=false)`, let the retry queue's TTL dead-letter back | broker `x-death` header (count, delay history) | **YES** — arguments are compared on re-declaration, so the existing durable queue must be deleted and re-created; RabbitMQ raises `PRECONDITION_FAILED` otherwise | **yes, by construction**: the window between `deleteQueue` and `assertQueue` in which the binding does not exist; anything published in it is unroutable and lost | no | yes | yes |
| **M2 — consumer republishes to a retry queue** (recommended) | **our own header** `x-audit-attempts` on the message we publish | **NO** — the ingest queue keeps `{ durable: true }` with no arguments; only the *retry* queue carries the DLX that routes expired messages back | none | no | yes (per-message `expiration`) | yes; a message with no header is attempt 0 |
| **M3 — a ledger table in `core_db`**: record the failure, `ack`, re-ingest from a poller | a row (durable) | no | none | **yes** — a migration plus a second writer/poller, i.e. 7.11's S3-3b | yes (a poll interval) | yes |

M1 is refused here for one reason that outweighs its elegance: **it requires the audit ingest queue to be
deleted and re-created, and no phase in this programme may own a window in which the audit trail's only
binding does not exist.** That the queue happens to be empty today (7.11 A.5; `arguments = []`) makes the
window *small*, not absent — and the window is a property of the change, not of today's traffic. M3 is
refused for 7.17 for the reason 7.11 §8.5 sets: it is S3-3b, gated on an observed trigger, and it needs a
migration. **M2 is recommended.**

### 4.3 M2, concretely — topology and disposition

Only **additions** to the consumer's `setup` (`:151-177`); the existing three calls stay byte-identical:

| object | declaration | consumer? | why |
| --- | --- | --- | --- |
| `domain_events` | `assertExchange(name, 'topic', { durable: true })` — **unchanged** (`:152`) | — | re-declaring it non-durable would be breaking; nothing here touches it |
| `platform.audit.ingest` | `assertQueue(name, { durable: true })` — **unchanged, and deliberately without arguments** (`:153`) | yes (the only one) | this is the compatibility property: no `PRECONDITION_FAILED`, no delete/re-create, therefore no loss window |
| `platform.audit.retry` | `assertQueue(name, { durable: true, arguments: { 'x-dead-letter-exchange': '', 'x-dead-letter-routing-key': AUDIT_INGEST_QUEUE } })` | **no** | messages carry a per-message `expiration`; on expiry the queue dead-letters them to the **default exchange** with routing key = the ingest queue's name, which is how the default exchange works. No binding is declared, so no unrelated traffic can enter it |
| `platform.audit.retained` | `assertQueue(name, { durable: true })` — no arguments, **not bound to `domain_events`** | **no** | the terminal artifact (D3, §5). Messages are published to it through the default exchange |

The consumer then needs a **second channel** for publishing, created from the same connection:

```
this.publishChannel = this.connection.createChannel({ setup: async () => undefined });
```

and the reason is not stylistic — it is a payload-integrity trap that would silently destroy events:

> `ChannelWrapper._getEncodedMessage()` (v5.0.0, `:381-398`) checks `this._json` **first**. On the
> existing channel (`json: true`, `:146-150`) it executes `Buffer.from(JSON.stringify(content))`.
> `JSON.stringify(Buffer)` yields `{"type":"Buffer","data":[…]}` — so republishing the delivered
> `message.content` on that channel would produce a body that is **still valid JSON**, still passes
> `decodeAuditDelivery` on redelivery, and then fails `validateAuditEvent` as `AUDIT_CONTRACT_MISMATCH`
> and is **dropped and acked** (`:198-207`). One wrong channel and every retried event is silently
> discarded. On a channel where `json` is not set, a `Buffer` is passed through untouched (`:387-389`).

Recommended disposition for **one** delivery (`consume()`'s result stays broker-free; the decision about
*how* to defer belongs to the ack layer, which is what keeps the unit tests deterministic):

| outcome of `consume()` | broker action | changed by 7.17? |
| --- | --- | --- |
| unparseable bytes (`:195`) | `ack` (drop) | no |
| `validateAuditEvent` fails (`:207`) | `ack` (drop) | no |
| `recorded` | `ack` | no |
| `duplicate` | `ack` | no |
| `conflict` | `ack` | no |
| `rejected`, code `AUDIT_WRITE_FAILED` | `publish` the **original bytes** to `platform.audit.retry` with `expiration = auditRetryDelayMs(n+1)`, `headers: { 'x-audit-attempts': n+1, 'x-audit-disposition': code }`, `persistent: true`, **await confirmation**, then `ack` | **yes** |
| `rejected`, `AUDIT_ACTOR_UNRESOLVED` | same as above (readiness §5-3: keep, bounded-retry, retain — it means "nothing was written") | **yes** |
| `rejected`, any **new / unclassified** code | same as above (readiness §6 test 6: a code new to the vocabulary must not be dropped silently) | **yes** |
| `rejected` at the cap (`n+1 ≥ AUDIT_MAX_ATTEMPTS`) | `publish` to `platform.audit.retained`, await confirmation, `ack` | **yes** |
| unexpected throw (`:169-175`) | same bounded path, not an unconditional `nack(requeue=true)` | **yes** |
| the retry/retained publish is **not confirmed** (broker gone, timeout) | `nack(message, false, true)` and **no ack** — the only in-place requeue left, and it is safe because nothing was acked | **yes** |

Two consequences that must be written into the code, not left implicit:

- **`auditRejectionDisposition()` is not the keep/destroy rule.** It answers "is a retry likely to
  succeed?" (`:121-122`, defaulting to `deterministic`). 7.17's rule is a different question — "is the
  envelope *provably* unusable?" — and the only codes that qualify are the two drop rows at the top of the
  table above. The unclassified-code row is why: a new rejection code defaults to `deterministic` and
  would therefore be *destroyed* under the current expression (`:215`).
- **the retry publish needs a per-call `timeout`.** `publish()` accepts `options.timeout`
  (`ChannelWrapper.js:119-121`). Without it, a broker that is unreachable while a connection object still
  exists leaves the promise pending, so the message stays unacked — the expensive version of the very
  bug this phase is fixing. On timeout the promise rejects and the `nack(requeue=true)` row applies.

### 4.4 The numbers (alternatives)

`n` = attempts already made, read from `x-audit-attempts` (absent ⇒ 0). Recommended constants, with the
failure each alternative buys:

| profile | cap | delay(n) | worst case before an event is terminal | what it buys / costs |
| --- | --- | --- | --- | --- |
| **recommended: relay parity** | **100** | `min(300_000, 60_000 · n)` ms | ≈ **8.2 h** (60+120+180+240+300 s for n=1..5, then 95×300 s ≈ 29 400 s) | one platform, one retry language (`hr-audit-outbox-relay.service.ts:50-51`, `:243`); the same accepted risk the relays already carry, so an operator has one behaviour to learn |
| short profile | 10 | `min(30_000, 5_000 · n)` | ≈ **4.5 min** | faster terminal state and a smaller retry queue, but a 5-minute Core outage terminalises every pending event into the retained queue — the artifact then has to be drained after an ordinary deploy |
| long profile | 1000 | `min(900_000, 60_000 · n)` | ≈ **10 days** | keeps retrying through a long outage, but the retained artifact stops being an exception log and the retry queue becomes a backlog an operator must reason about |
| no cap (status quo) | ∞ | `0` (immediate in-place requeue) | never | today's behaviour: a Core outage becomes a sustained DB/broker loop, and (readiness §3) a poison-but-valid event holds the head indefinitely |

The first attempt's delay deserves one explicit sentence, because it is the only *behavioural* cost of the
recommendation: today a transient failure is retried **immediately**; under the recommended profile an
`AUDIT_WRITE_FAILED` waits up to 60 s before its second attempt. That is accepted on evidence: the consumer
is not on any request path — "nothing waits for it" (`:76-77`) — so the added latency is invisible to users,
while what it buys is that a Core outage stops producing a continuous failing-write loop. A shorter first
step (e.g. 5 s) is one constant, and if an implementation chooses it, it must be recorded as a deliberate
divergence from relay parity.

### 4.5 Why the bound forces a terminal artifact (the D2↔D3 coupling)

A bound without a terminal disposition is not a bound — it is a slower unbounded loop: at `n ≥ cap` the
consumer must either (i) keep deferring, (ii) `ack` and **destroy** the event, or (iii) hand it to a durable
artifact that no process consumes. (ii) is the exact defect this phase exists to fix (`:215`), and (i) is
today's behaviour with extra steps. So D2's cap implies (iii), which is D3 tier one.

One RabbitMQ semantic must be stated honestly rather than discovered in production: **per-message TTL in a
classic queue is evaluated when a message reaches the head, so delays are "at least the configured
backoff", not "exactly"**. A message with `expiration = 300 s` sitting ahead of one with `expiration = 60 s`
delays the latter. The effect is bounded (all retries share one queue and one cap) and it is the reason the
retry queue must **not** declare a queue-level `x-message-ttl`, which would apply one delay to every
attempt and make the backoff curve a lie.

### 4.6 Latency and resource impact

| path | before 7.17 | after 7.17 |
| --- | --- | --- |
| success (`recorded`) | 1 `record()` + 1 `ack` | **identical** — no publish, no extra round trip, no extra DB call |
| `duplicate` / `conflict` | 1 `record()` + 1 `ack` | **identical** |
| one transient failure | immediate `nack(requeue=true)`: 0 publishes, 1 redelivery, ~0 latency, **unbounded** | 1 publish (awaited for confirmation) + 1 TTL dwell + 1 redelivery; attempt 2 arrives ≤ 60 s later |
| a 5-minute Core outage, 50 pending events | continuous redelivery at whatever rate the broker can push through prefetch 10 — 10 in-flight failing writes at all times, no backoff, retrying forever | each event attempts once per backoff step; in-flight failing writes drop to the arrival rate, not the loop rate |
| a permanently failing event | retried forever, holding a prefetch slot each time | ≈ 8.2 h to terminal, then it costs nothing (it sits in a queue no one consumes) |
| process memory | bounded by `AUDIT_MAX_IN_FLIGHT = 10` (`:79`) | unchanged; the publish path adds only the bounded retry/retained messages |
| broker storage | 0 for retries | small: one staged message per failing event per attempt, plus its dwell time; no table growth anywhere |

The cost is therefore **concentrated on the failure path, which is where the platform is currently
unguarded**, and it is zero on the success path — which is the requirement §11 of the readiness note sets.

### 4.7 Compatibility implications

| surface | impact |
| --- | --- |
| wire format | none: the republished body is the **same byte sequence** (raw `Buffer`, never re-serialized), and the added `headers` are metadata. A consumer of `platform.audit@v1` sees no change |
| broker topology | additive only. The ingest queue's declaration is byte-identical, so **no `PRECONDITION_FAILED` and no delete/re-create on an existing deployment** — this is the whole reason M1 was refused |
| broker operators | two new queue names appear in `rabbitmqctl list_queues`. The retained queue is an **artifact, not a backlog**; an operator who purges it destroys audit events, so §5.4 requires a runbook before it is ever drained |
| existing channel | `json: true` stays exactly as documented at `:146-150`; the new publish channel is separate, so the existing comment remains true for the existing channel |
| unconfigured broker | unchanged: no `RABBITMQ_URL` still means a `consumer.unconfigured` warning and no queues (`:137-143`, spec `:175-186`) |
| test suite | the wiring test asserts `expect(fakeChannel.assertQueue).toHaveBeenCalledWith(AUDIT_INGEST_QUEUE, { durable: true })` (spec `:211`). Extra `assertQueue` calls do **not** falsify `toHaveBeenCalledWith`, so that test stays green as written — and §11 adds a new test that pins the ingest declaration's arg-freeness explicitly, because that property is now load-bearing |
| failures that change an existing test's expectation | exactly one: the unexpected-throw case (spec `:357-371`) currently asserts a raw `nack(requeue=true)`; under M2 it asserts a bounded deferral instead. That edit is deliberate and must be visible in review |

### 4.8 Recommendation — D2

> **D2 = mechanism M2 + relay-parity numbers.** Attempts counted in a header we own
> (`x-audit-attempts`), a durable retry queue carrying per-message `expiration` and dead-lettering back to
> `platform.audit.ingest` through the default exchange, a cap of **100** attempts and a backoff of
> `min(300_000, 60_000 · n)` ms — the shape the four relays already use — with **ack only after the
> retry/retained publish is confirmed**, and in-place `nack(requeue=true)` reserved for the case where the
> publish was *not* confirmed. The ingest queue's declaration does not change.

**Approval flags.** Two, and they are separable:

| # | what needs approval | why it is not a pure implementation detail |
| --- | --- | --- |
| A2a | the numbers (100 / 300 s / `60 s · n`) | 7.17 §9 explicitly records these as a *proposal* copied from the relay, not a taken decision. Low risk, but the owner should accept the ~8.2 h worst case and the 60 s first-step latency |
| A2b | **the mechanism — the consumer becomes a publisher** | it changes a documented property of the file ("this process publishes nothing today", `:147-149`) and adds a publish path to the most safety-sensitive class in the platform. It is also what makes a second channel and an `await` on confirmation necessary, so a reviewer must approve the shape, not just the constants |

## §5 — D3: the terminal artifact

### 5.1 The three tiers, costed against the code as it exists

| tier | mechanism | new file? | migration? | new writer/consumer? | loss window risk? | what "terminal" then means | verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **tier one (recommended)** | durable queue `platform.audit.retained`, no consumer, no TTL, no DLX, not bound | no (a declaration in the consumer's `setup`) | **no** (7.17 §7 row 2: "No, at the cheapest variant (§2.2-2)") | no | none | the message sits in a durable queue until an operator decides what it means. The payload and the reason header are intact; the *why* is `x-audit-disposition` on the message and the transition log line | **adopt** |
| 3b | ledger table in `core_db` (reason, attempts, next attempt), re-ingested by a poller | yes + a migration | yes (`prisma:migrate:core`) | **yes** — a second writer in the consumer path plus a poller | none | the failure is queryable in SQL, and "why" survives log rotation | **defer** (7.11 §8.5; S3's trigger is not observed) |
| 3c | broker DLX on the ingest queue (with `x-death` carrying the history) | no | no | no | **yes** — requires deleting and re-creating `platform.audit.ingest` (its arguments are compared on re-declaration) | the broker records the death path per message | **refuse for 7.17** (M1 above) |

3b is not refused because it is worse engineering — it is refused because it is a *bigger change than the
defect requires*: it needs DDL, a second write path and a poller, where tier one needs one `assertQueue`
call. 7.11's own trigger rule (an operator needing "why" after the log rotates) is what would promote 3b,
and that trigger has not been observed. 3c is refused on the loss window alone.

### 5.2 The one thing "Cost: 0 migration" does not mean

A durable queue is durable, but a **classic durable queue with no consumer is a holding pen, not an
archive**: it has no retention policy, no index, no query language, and RabbitMQ's own limits are volume
based. That is exactly why it is the *cheapest* variant and why the following are preconditions of
adopting it rather than afterthoughts:

1. **Nothing drains it in 7.17.** No consumer may be attached to it by 7.17, and any future drainer is a
   separate, reviewed change — the moment something consumes the retained queue, "terminal" stops being true.
2. **A runbook before the first drain**, owner-signed, stating who may drain it, where the drained messages
   go (an operator-readable artefact, not a delete), and that draining is itself an operational act worth
   recording. An undocumented purge of this queue destroys audit evidence, which is a worse outcome than
   the current defect.
3. **Its depth is an operator signal, not a capacity metric.** Any non-zero depth after a stable period
   means events exhausted their retries — the same meaning the relays give a parked row.
4. **No `x-max-length` in 7.17.** An overflow policy that rejects or drops would reintroduce destruction on
   the terminal path; growth is instead bounded by the attempt cap and by event volume.

### 5.3 Compatibility

| surface | impact |
| --- | --- |
| topology | one more `assertQueue` in the same `setup` callback (`:151-177`); `assertQueue` is idempotent, so the declaration can land before, with or after the code (7.17 §8 R2) |
| rollout | the queue is inert without the code: nothing consumes it, nothing publishes to it, and an empty queue named in the broker list harms nothing |
| rollback | reverting the consumer file leaves an empty queue behind; it can be left in place or deleted with `rabbitmqctl delete_queue`. If it is **not** empty, the messages in it are evidence and must be drained per the runbook, not deleted as cleanup |
| broker version/type | classic durable queue with no arguments, matching the existing `platform.audit.ingest` declaration (which is also argument-free) — no quorum-queue migration implied |

### 5.4 Recommendation — D3

> **D3 = tier one.** Adopt `platform.audit.retained` — durable, no consumer, no TTL, no arguments, not
> bound — as the terminal artifact the D2 bound requires. **Do not** attach a consumer to it in 7.17, **do
> not** give it an overflow policy, and **do not** drain it before an owner-signed runbook exists. Keep 3b
> and 3c deferred; 3c stays refused on the loss-window ground (§4.2).

**Approval flags.** The queue itself needs no owner approval: it is the cheapest tier the approved plan
already contains (§2.2-2) and needs no DDL. **The retention policy does** — specifically the runbook in
§5.2 items 1-2, because "who may discard a retained audit event" is a governance question, not an
engineering one (§14 A3).

## §6 — D4: the counter/metric for retained events

### 6.1 What exists today (measured, not assumed)

| fact | evidence |
| --- | --- |
| a metrics *surface* exists and is provider-neutral | `ObservabilityHealthService.metrics(): MetricSample[]` (`observability-health.service.ts:29`, `:127`), where `MetricSample` is `{ name, value, labels }` (`:38`) |
| it is exposed over HTTP | `GET /admin/observability/metrics` → `{ samples: this.health.metrics() }` (`observability.controller.ts:93-96`) |
| its queue numbers are **not** broker numbers | `observability_queue_depth`, `observability_queue_capacity`, `observability_rows_enqueued_total`, `observability_rows_dropped_total` (`:137-141`) all describe the **observability writer's own in-process ring buffer**, not a RabbitMQ queue. The health probe's `queueUtilization` (`:82-84`) is derived from the same writer |
| no audit counter exists | there is no counter for audit ingest, retained events, or retries anywhere in `apps/api/src` |
| no metrics framework is in the tree | no `prom-client`, no Prometheus exporter, no `/metrics` text endpoint in `apps/api/src` (search result empty) |

So D4 is accurately recorded: a counter would be new, and the *shape* it would take already exists.

### 6.2 Alternatives

| option | cost | risk | what it answers |
| --- | --- | --- | --- |
| **(i) no counter in 7.17** — the transition log line and the artifact's own depth are the signal (recommended) | zero; the log line is already required by 7.17 §3 row 4 (`{ code, attempt, disposition, auditId }`, no payload bodies) | none; the cost is that "how many events are retained?" needs a log search or `rabbitmqctl list_queues` rather than a scrape | both "is the consumer unhealthy?" (log) and "is the artifact growing?" (queue depth) |
| (ii) extend `MetricSample` with `audit_ingest_retained_total` | small but non-zero: a counter in the consumer, exposed through a service that currently knows nothing about audit | **cross-module coupling** — the observability health service would import/aggregate a platform-audit counter, which is exactly the kind of new dependency edge a small phase should not create silently; and the name must not be mistaken for `observability_queue_*` | a scrapeable "retained so far", reset by process restart (as the existing counters are) |
| (iii) derive the number from broker state (management API / `rabbitmqctl`) | zero code; operator-side only | none to the product; needs a scraper or a manual step | the artifact's current depth — the number that actually matters operationally |
| (iv) add `prom-client` / a `/metrics` endpoint | a dependency plus a new surface | refused: the tree has no metrics framework, and 7.17 has no mandate to introduce one | not needed for this decision |

### 6.3 Compatibility

- Any counter added later must be named `audit_ingest_*` and must not reuse `observability_queue_depth`,
  because a reader will otherwise conclude that audit ingest has a queue depth number when it does not.
- Counters in this service are process-local and reset on restart (`metrics()` reads the writer's
  in-process totals). A retained-event counter would inherit that property, which is acceptable because the
  *authoritative* record of retention is the broker queue itself.
- A counter is not a substitute for the runbook: an increasing `audit_ingest_retained_total` says events are
  piling up, not what to do with them (§5.2).

### 6.4 Recommendation — D4

> **D4 = option (i) for 7.17: no counter.** The transition log line (already required) plus the retained
> queue's own depth are the observability 7.17 needs; the queue is the authoritative artifact and needs no
> instrumentation to be seen. **File the counter as a separate, smaller change owned by the observability
> owner**; if it is accepted, it should increment where the retained publish is confirmed and must be named
> `audit_ingest_retained_total`.

**Approval flag.** Adding a counter is the observability owner's decision (7.17 §9 D4), and this document
does not take it — it closes it by *deferral with a specified shape* (§14 A5). No approval is needed to
leave the counter out.

## §7 — The six safety criteria, checked against the recommended design

Each row states the property, the mechanism that provides it in the design above, and the observation that
would falsify it. A criterion with no falsifier is not a criterion.

| # | criterion | how the recommended design satisfies it | falsifier (what would prove it wrong) |
| --- | --- | --- | --- |
| 1 | **never ACK an event that is not durably stored** | `ack` happens only after `record()` returned a status that is complete (`recorded`/`duplicate`/`conflict`), or after the retry/retained `publish()` **resolved** — which, on amqp-connection-manager 5.0.0, means the broker confirmed it (`_confirm` defaults true, `:228`, `:251`; `publish()`'s contract at `:111-120`). If the publish does not confirm, the code `nack(requeue=true)`s and does **not** ack | a live experiment where the broker is stopped mid-retry and the message is observed acked without a broker-side copy; or any code path that acks before awaiting the publish |
| 2 | **bounded retry — no unbounded loop, and a bounded latency claim** | `x-audit-attempts` on every deferred message + `AUDIT_MAX_ATTEMPTS = 100` + `min(300_000, 60_000·n)` delay + a terminal artifact at the cap. The count travels with the message, so it survives process restart (nothing is held in memory) | a message that can be redelivered more than 100 times; or a counter that lives in the process (a restart would restart the count) |
| 3 | **payload and actor identity preserved** | the retry/retained body is the delivered `message.content` **Buffer**, republished on a channel where `json` is not set (`:387-389`), so bytes are identical; metadata goes in `headers`, never into the body. The actor identity is untouched in the payload and is the same value `record()` snapshots into `actorIdSnapshot` (`platform-audit.service.ts:155`) | a retried event whose body differs from the delivered one; or a `{"type":"Buffer","data":[…]}` body appearing on a redelivery |
| 4 | **transient and permanent failures are told apart, and the distinction has one home** | the keep/destroy decision uses one rule ("is the envelope provably unusable?") with two qualifying cases (unparseable bytes, `validateAuditEvent` failure), both already existing at `:190-208`; every rejection code that carries no proof of uselessness is deferred. `AUDIT_ACTOR_UNRESOLVED` is *kept* — after 7.13 it means "nothing was written" (`audit.contract.ts:100`), which is environmental, not poison (readiness §5-3) | a rejection code that is dropped although the event could still be written later; or the keep/destroy rule appearing in two files with different answers |
| 5 | **idempotent under redelivery** | unchanged and not re-implemented: `record()` dedupes by `auditId` (`:379`) and classifies a same-id/different-content event as `conflict` (`:396`); both ack immediately. A retry that eventually succeeds writes exactly one row; a retry that arrives after a success is a `duplicate` | two rows for one `auditId` after a fail-then-succeed sequence; or a `conflict` entering the retry path |
| 6 | **the happy path stays cheap and untouched** | `recorded`/`duplicate`/`conflict` execute the same `record()` call and the same `ack`, with **no publish, no extra round trip, no extra DB statement**; the new code is reached only on a rejection or an unexpected throw | any extra broker interaction on the success path; a measurable throughput regression in the success case |

Two consequences of row 1 and row 2 that a reviewer should insist on, because they are where a correct
design usually goes wrong in implementation:

- the publish must be **awaited** in the ack decision, not fired-and-forgotten (`void channel.publish(...)`
  followed by `ack` would satisfy the tests and violate criterion 1 in production);
- the retry publish must carry `persistent: true`. A non-persistent staging message is still a message that
  the broker confirmed, so criterion 1 would be satisfied on paper while a broker restart silently loses
  every deferred event.

## §8 — Exact files likely to change (and the ones that must not)

| file | change | why it belongs there |
| --- | --- | --- |
| `apps/api/src/platform/audit/audit.contract.ts` | add the two queue names (`AUDIT_RETRY_QUEUE = 'platform.audit.retry'`, `AUDIT_RETAINED_QUEUE = 'platform.audit.retained'`), the attempt header name (`AUDIT_ATTEMPT_HEADER = 'x-audit-attempts'`), the disposition header name, `AUDIT_MAX_ATTEMPTS = 100`, `AUDIT_MAX_BACKOFF_MS = 300_000` and `auditRetryDelayMs(n)`; extend the comment block next to `auditRejectionDisposition()` to state that it answers "is a retry likely to succeed?" and **not** the keep/destroy question | the contract already owns the exchange, queue, binding and the retry vocabulary (`:38`, `:41`, `:51`, `:54`, `:73-143`). Putting the bound next to them makes "one platform, one retry language" a property of one file |
| `apps/api/src/platform/audit/audit-ingest.consumer.ts` | two `assertQueue` calls in `setup`; a second (publish) channel; the ack-layer branch implementing §4.3's disposition table; the attempt-counter read; the new log stages; `onModuleDestroy()` extended to close the publish channel as well | this is the only place that owns a broker interaction. `start()` is already idempotent by its own comment (`:131`) and `onModuleDestroy()` already tolerates a second call (spec `:228-237`), so adding a second channel must preserve both properties rather than introduce a new lifecycle |
| `apps/api/src/platform/audit/audit-ingest.consumer.spec.ts` | the new cases in §11, plus **one** re-pointed expectation (the unexpected-throw case at `:357-371`) | the spec is where the ack policy is falsifiable without a broker, and its own header states that every assertion is on `ack`/`nack` and their arguments |

Files that **must not** change in 7.17:

| file | reason |
| --- | --- |
| `platform-audit.service.ts` | the defect is in the ack policy, not the write path; its append-only behaviour, dedupe (`:379`) and conflict classification (`:396`) are the properties criteria 5 and 6 depend on |
| `platform-audit.module.ts` | the second channel is created from the connection the consumer already owns, so the module's wiring is unchanged |
| the four relay services and the four `AuditOutbox` schemas | 7.12 already set their policy, and touching them would put two retry languages in one change |
| `prisma/**` (any schema, any migration) | §9: no DDL is needed; S2 is explicitly excluded (7.17 §7 row 6) |
| `notifications/notification.publisher.ts` | only `resolveRabbitMqUrl` is reused (`:3`, `:135`); the notification path has its own concerns |
| `observability/**` | D4 is deferred with a specified shape (§6.4); no counter is added |
| `audit.contract.ts`'s existing vocabulary values | codes are added only if a code is genuinely missing; the existing meanings (`:73-100`) are not re-defined |

## §9 — Schema and migration requirements

| question | answer |
| --- | --- |
| does 7.17 need a Prisma migration? | **no.** The change is code plus broker topology: two queue declarations, a header, and an ack-policy branch |
| does it need a new table or column? | **no.** Not on `AuditLog` (`core/schema.prisma:577-622`), not on any tenant `AuditOutbox`, not anywhere else |
| does it write to the database at all? | only through the existing `record()` path, unchanged. The consumer gains **no** `INSERT`/`UPDATE`/`DELETE` of its own — that is the property 7.17 §4 row 3 protects |
| what would introduce a migration later? | only S3-3b (a retention/reason ledger in `core_db`), gated on an observed trigger (7.11 §8.5). If it is ever run, the command is the owner-specific `npm run prisma:migrate:core` — **never** the fan-out migration |
| what would introduce a broker change requiring a delete/re-create? | declaring a DLX on `platform.audit.ingest` (mechanism M1). **Refused** (§4.2). Stated here so that a future phase that wants it must argue against the loss window explicitly |

## §10 — Implementation checklist for the phase that carries 7.17

Preconditions (from 7.17 §10, none of which this phase can satisfy):

1. the 7.15 outcome collection has **reported** (still PENDING at §15 — and see §3 on why D1 no longer waits for it);
2. a phase authorised to edit `apps/api/src`;
3. the three S1 regressions **re-run green in the phase that makes the change** (7.18A §8.5-3; 7.12 §4 recorded them green, 7.20C did not re-run them);
4. D1 closed, and A2a/A2b approved (§14).

Then, in this order:

| # | step | done when |
| --- | --- | --- |
| 1 | contract constants, header names and delay function, plus the comment that separates "retry likely to succeed" from "provably unusable" | types compile; no behavioural change yet |
| 2 | consumer topology: the two `assertQueue` calls; the ingest declaration untouched | `rabbitmqctl list_queues name arguments` on the Dev broker shows the two new queues and `platform.audit.ingest` still argument-free |
| 3 | the publish channel (`json` unset) and its lifecycle in `start()`/`onModuleDestroy()` | a destroy-twice test still passes |
| 4 | the attempt counter read (`x-audit-attempts`, absent/garbage ⇒ 0) | §11 cases 17 |
| 5 | the disposition branch: defer → confirm → ack; cap → retained → confirm → ack; unconfirmed publish → `nack(requeue=true)` | §11 cases 7-13 |
| 6 | the log stages (`consume.deferred`, `consume.retained`; existing stages extended, never renamed) | §11 asserts the emitted objects |
| 7 | spec: new cases + re-point the unexpected-throw expectation | `npm test -- src/platform/audit` exit 0 |
| 8 | relay regressions untouched and green | the four relay specs exit 0 |
| 9 | live observation on the Dev host (7.17 §8 R3): one normal event records exactly once; one `AUDIT_ACTOR_UNRESOLVED` is retained instead of destroyed | a trail row for the normal event **and** a message visible in `platform.audit.retained`, both quoted with timestamps |
| 10 | record the evidence, including that the two new queues were declared by the consumer's `setup` and not by hand | the phase's report |

Step 9 must not be skipped: every case in §11 is a unit claim, and the only end-to-end claim available is
that a real broker holds a real retained message.

## §11 — Focused test cases and expected outcomes

All new cases extend the existing `describe('the ack policy: what the broker is told (§13/§14)')` block
(spec `:249`) and use its harness; assertions are on the broker stub's `publish`/`ack`/`nack` arguments,
per that block's stated philosophy. "existing" rows must stay green **unmodified** — they are the fence.

| # | case | setup | expected disposition | expected broker interaction | expected log |
| --- | --- | --- | --- | --- | --- |
| 1 | existing: valid event → ack | port returns `recorded` | ack | `ack` once; **no** `publish`, no `nack` | unchanged |
| 2 | existing: legacy envelope → drop+ack | no `contract` field | drop | `ack` once | `consume.rejected` |
| 3 | existing: tenant-less envelope → drop+ack | validator failure | drop | `ack` once | `consume.rejected` |
| 4 | existing: replay → ack as success | `duplicate` | ack | `ack` once, no `publish` | unchanged |
| 5 | existing: conflict → ack | `conflict` | ack | `ack` once, no `publish` | unchanged |
| 6 | existing: unparseable bytes → drop+ack | non-JSON body | drop | `ack` once | `consume.rejected` |
| 7 | **transient, attempt 0** | `rejected`/`AUDIT_WRITE_FAILED`, no header | defer | `publish('', AUDIT_RETRY_QUEUE, <same Buffer>, { expiration: '60000', headers: { 'x-audit-attempts': 1, 'x-audit-disposition': 'AUDIT_WRITE_FAILED' }, persistent: true })`, **then** `ack`; no `nack` | `consume.deferred` |
| 8 | **transient, attempt 5** | header `x-audit-attempts: 5` | defer | `expiration: '300000'` (the ceiling), header `6` | `consume.deferred` |
| 9 | **attempt 99 — the cap** | header `99` | terminal | `publish('', AUDIT_RETAINED_QUEUE, <same Buffer>, { headers: { 'x-audit-attempts': 100, … } })`, **then** `ack` | `consume.retained` |
| 10 | **`AUDIT_ACTOR_UNRESOLVED` is kept** | `rejected`/`AUDIT_ACTOR_UNRESOLVED` | defer (not dropped) | `publish` to the retry queue, then `ack` | `consume.deferred` |
| 11 | **an unclassified code is kept** (readiness §6 test 6) | `rejected` with a code outside the vocabulary | defer | `publish` to the retry queue, then `ack` | `consume.deferred` |
| 12 | **body fidelity** | the body is delivered as a `Buffer` | defer | the published `content` is a `Buffer` and `content.equals(delivered)` — guards the `json: true` re-serialization trap (§4.3) | — |
| 13 | **the publish is not confirmed** | stub `publish` rejects; second variant: rejects via `options.timeout` | retry in place | `nack(message, false, true)` and **no `ack`** | `consume.unexpected` or a dedicated stage |
| 14 | **unexpected throw is now bounded** | `record()` rejects | defer | `publish` to the retry queue + `ack` — **replaces** the current expectation at spec `:357-371` | `consume.unexpected` |
| 15 | **topology** | — | — | `assertQueue(AUDIT_RETRY_QUEUE, { durable: true, arguments: { 'x-dead-letter-exchange': '', 'x-dead-letter-routing-key': AUDIT_INGEST_QUEUE } })`, `assertQueue(AUDIT_RETAINED_QUEUE, { durable: true })`, **and** `assertQueue(AUDIT_INGEST_QUEUE, { durable: true })` — the ingest declaration still has **no arguments** | startup log naming the declared queues |
| 16 | **only the ingest queue has a consumer** | — | — | `consume` called exactly once, for `AUDIT_INGEST_QUEUE` | — |
| 17 | **attempt counting is defensive** | header absent, or `'abc'`, or negative | attempt treated as `0` | `expiration: '60000'`, header `1` | — |
| 18 | **unconfigured broker unchanged** | no `RABBITMQ_URL` | no-op | no `connect`, no `assertQueue` | `consumer.unconfigured` (existing, `:175-186`) |

The suite's *shape* matters as much as its contents: cases 1-6 and 18 are the regression fence, cases 7-17
are the new contract, and case 15 fails loudly if a later change "simplifies" the topology by moving the
DLX onto the ingest queue — the exact compatibility property §4.2 refuses to trade away.

**Expected outcomes summarised**, for a reviewer reading only this section:

- exactly one existing expectation changes (case 14), and it changes because the behaviour it asserted was
  the defect;
- no case asserts a nack except cases 13 and 18's predecessor paths, so "unbounded requeue" cannot survive
  the suite;
- the attempt count is asserted as a **number on the wire**, never as private state, which is what makes the
  bound restart-proof.

## §12 — Rollout and rollback

Reusing 7.17 §8's steps, with the M2-specific detail each one now carries:

| step | action | evidence it worked |
| --- | --- | --- |
| R0 — preconditions | §10's four items; the S1 regression suite run green **in the phase that makes the change** | that suite's output with its exit code |
| R1 — unit tier first | land contract + consumer + spec with §11 cases 7-17 green and 1-6/18 unmodified; relay specs untouched | `npm test -- src/platform/audit` exit 0, and the four relay specs exit 0 |
| R2 — the broker topology | the two `assertQueue` calls inside `setup`; idempotent, so they may land before or after the code. **No delete, no re-declare of `platform.audit.ingest`, no binding change** | a startup log naming the declared queues, plus `rabbitmqctl list_queues name arguments` showing the two new queues and the ingest queue still argument-free |
| R3 — observe on the Development host | one normal event records exactly once; one `AUDIT_ACTOR_UNRESOLVED` is retained instead of destroyed | the trail row for the normal event; the retained message visible in `platform.audit.retained` |
| R4 — rollback | revert the consumer file and restart the API process. `platform.audit.retry` holds only deferred messages and is inert without the consumer (its TTL keeps returning them to the ingest queue, where nothing defers them — the old behaviour resumes); `platform.audit.retained` may be left in place | after rollback, a normal event still records once, and both queues remain inspectable |
| rollback bound | **code-only, no data repair** — nothing in the change writes to a table | stated as the reason the change is safe to attempt |
| rollback exception | if `platform.audit.retained` is **not** empty at rollback time, its contents are audit evidence: drain per the runbook (§5.2), never delete as cleanup | the runbook's record of the drain |

## §13 — Performance impact and safety conditions

| aspect | assessment |
| --- | --- |
| success-path throughput | unchanged: same `record()`, same `ack`, no publish, no extra round trip (§4.6, §7 row 6) |
| success-path latency | unchanged — the new branch is not on the path |
| failure-path latency | attempt 2 arrives ≤ 60 s after attempt 1 (recommended profile); worst case ≈ 8.2 h to terminal |
| failure-path resource use | 1 confirmed publish + 1 TTL dwell + 1 redelivery per attempt, per event; a *reduction* in DB/broker load during an outage versus today's unbounded loop |
| memory | bounded by `AUDIT_MAX_IN_FLIGHT = 10` (`:79`) plus the publish channel's own queue, which the per-call `timeout` bounds in time (§4.3) |
| broker storage | one small staged message per failing event per attempt, plus dwell; no table growth |
| database | no new statement of any kind; the load on Core during an outage falls |
| safety condition 1 | the retry publish must be **awaited** before the ack (§7 row 1) |
| safety condition 2 | the retry publish must set `persistent: true` (§7, second bullet) |
| safety condition 3 | the publish must happen on a channel that does **not** re-encode the body (§4.3) |
| safety condition 4 | no consumer may be attached to `platform.audit.retained` in 7.17 (§5.2-1) |
| safety condition 5 | the ingest queue's declaration must remain argument-free (§4.2, §11 case 15) |

## §14 — Approval register (what still needs a signature)

| id | decision | recommendation in this document | who | needed before |
| --- | --- | --- | --- | --- |
| **A1** | D1 — historical residue | close as **(c′) "no residue exists"**, plus: S2's justification must be re-derived before any S2 phase is staffed | user/owner (7.17 §9) | any S2 deploy — **and before an S2 phase is planned** |
| **A2a** | D2 — the numbers | 100 attempts, `min(300_000, 60_000·n)` ms, first step 60 s, worst case ≈ 8.2 h | the phase that implements 7.17, with the owner accepting the latency | the 7.17 implementation is merged |
| **A2b** | D2 — the mechanism | **M2**: the consumer becomes a publisher, on a second channel with `json` unset, and acks only after confirmation | owner (it changes a documented property of the consumer) | the 7.17 implementation is started |
| **A3** | D3 — retention policy | adopt the durable `platform.audit.retained` queue (no approval needed); the **runbook** for draining it is owner-signed, and nothing drains it in 7.17 | owner | the first drain — never in 7.17 |
| **A4** | D3 — tiers 3b/3c | keep deferred; 3c (DLX on the ingest queue) stays refused on the loss-window ground | the phase that implements 7.17, on an observed trigger | a future S3 phase |
| **A5** | D4 — the counter | no counter in 7.17; if one is wanted, it is a separate change named `audit_ingest_retained_total` | observability owner | a future observability change |

Nothing in this register blocks anything else in it: A1 touches no code, A2a/A2b touch one file pair, A3
touches a runbook, A4/A5 are deferrals.

## §15 — Confirmation that nothing was changed

### 15.1 Product source, repository and runtime

| checked | value | when |
| --- | --- | --- |
| `git rev-parse HEAD` | `6ebdb4cab95fe757caa791705449156e3ca13481` (branch `ui-redesign`) | 2026-10-28 06:21-06:22 UTC |
| `git diff --cached --name-only` | **0 files staged** | same |
| files created by this phase | `docs/reports/PHASE-7.17A-AUDIT-CONSUMER-DECISION-CLOSURE.md` (this report) — **and nothing else inside the repository**. Measured as a delta: untracked files 647 → **648**, tracked/untracked-modified files **265 → 265** | same |
| files created outside the repository | `%TEMP%\aria-717a-core.sql`, `%TEMP%\aria-717a-outbox.sql` (read-only `SELECT` scripts) | same |
| `apps/api/src/**` (written by this phase) | **no writes by this phase** — no edit, no create, no delete. The newest mtime anywhere under `apps/api/src` is `generated/inventory-client/**` at 2026-10-28 07:31:18 local = **04:01:18Z**, i.e. **before this phase's first action** (06:19Z); it is a git-ignored generated artefact and this phase ran no generator, build, test or migration command | same |
| `apps/api/src/**` (pre-existing dirt, unchanged by this phase) | `git status --porcelain` reports **5** modified files under `apps/api/src/platform/audit/` (`audit.contract.ts`, `audit.contract.spec.ts`, `platform-audit.service.ts`, `platform-audit.service.spec.ts`, `platform-audit-read.spec.ts`; `git diff --stat HEAD` = +744/−42). All five carry mtime **2026-10-27 21:17:30 local = 2026-10-27 17:47:30Z**, the previous day — they are an earlier phase's uncommitted work, not this phase's | same |
| `prisma/**`, any migration | **not modified, not run** (`prisma:migrate:*` was never invoked) | same |
| `pm2` | `ariya-api` **online**, restarts **31**, uptime ≈ 2 h; `ariya-web` online (↺ 1); `ariya-docker-watch` online (↺ 0). **No `pm2` start/stop/restart/reload was issued by this phase** (7.15A recorded 30 restarts; that single increment is not attributable to this phase and nothing here caused it) | same |
| listeners | `0.0.0.0:13000` (PID 25876), `0.0.0.0:13001` (PID 24028), `0.0.0.0:15433` (PID 17232) — all **LISTENING** | same |
| docker | `ariya-dev-postgres` / `-rabbitmq` / `-redis` / `-minio` / `-mailpit` all up; **no docker state change** | same |

**Clock note, so the timestamps reconcile:** PostgreSQL was read with its own clock (UTC, §1.3),
`git`/`pm2`/`netstat` were observed at 06:21-06:22Z, and the filesystem mtimes above are Windows local
time, which on this host is **UTC+03:30** (verified: local 09:59:53 while UTC 06:29:53). The phase's first
action was the `core_db` read at 06:19:21Z = 09:49:21 local.

### 15.2 The database

The only database interaction was three batches of `SELECT`s (§1.3), executed through
`docker exec -i ariya-dev-postgres psql -U aria_user -d <db> -v ON_ERROR_STOP=1 --no-psqlrc`. No `INSERT`,
`UPDATE`, `DELETE`, `TRUNCATE`, DDL, `RETURNING`, `FOR UPDATE`, sequence advance or lock was issued. The
historical data 7.17 must not touch was verified **present**, not modified: the nine are in the trail
exactly once and the 7.14 probe row still exists (§1.3). No relay pass, backfill, migration or test suite
was triggered.

### 15.3 The scheduled 7.15 collection

| field | value | meaning |
| --- | --- | --- |
| schedule id | `sched_80d2c221-1b6d-4da0-8f44-83a3fb59487a` | the one-time read-only 7.15 outcome collection |
| `enabled` | `true` | untouched |
| `nextRunAt` | **2026-10-28T16:15:00Z** | still **in the future** — observed at 2026-10-28 06:21:53Z, i.e. ≈ 9.9 h ahead |
| state | **PENDING** | this phase neither paused, resumed, edited, re-scheduled nor ran it |

So the precondition 7.17 §10-1 depends on is **still open**, and this phase deliberately does not close it:
the 7.15 collection remains the only run that speaks for the nine.

### 15.4 The explicit confirmations the brief requires

- **No product source was edited.** No file under `apps/api/src` was written by this phase; the five
  `platform/audit` files that `git status` reports as modified are an earlier phase's uncommitted work with
  a previous day's mtime (§15.1), and this phase changed none of them.
- **No runtime was activated.** The consumer was not started, stopped, restarted or reconfigured; no
  RabbitMQ queue, binding, exchange or policy was created, deleted or altered; nothing in the audit topology
  behaves differently after this phase than before it.
- **The 7.15 schedule, the databases and the test data were not touched.**
- **The Audit Consumer is NOT fixed.** The code still nacks unbounded (`:166`, `:173`) and still destroys
  `AUDIT_ACTOR_UNRESOLVED` (`:215`). This document decides what a fix should be; it does not deliver one.

## §16 — One-line summary

**The four open decisions close as: (D1) the historical residue is empty — the nine are already durable
history exactly once, so close it as "no residue" and re-derive S2's justification before staffing it;
(D2) bound the retries with a header we own, 100 attempts and `min(5 min, 60 s·n)`, by republishing the
untouched bytes to a durable retry queue — never by declaring a DLX on the ingest queue, which would force
a delete/re-create of the audit trail's only binding; (D3) end at a durable `platform.audit.retained` queue
with no consumer, drained only under an owner-signed runbook; (D4) add no counter — the transition log line
and the artifact's own depth are enough, and a counter is a separate change owned by observability.**

---

### Provenance

- decisions closed: `docs/reports/PHASE-7.17-AUDIT-CONSUMER-IMPLEMENTATION-READINESS.md` §9 lines 185-188 (quoted verbatim in §2)
- code read: see §1.1; the ack policy under decision is `audit-ingest.consumer.ts:160-176` and `:212-216`
- measurements: §1.3 (read-only); guardrails: §15
- produced without editing product source, activating any runtime, or touching the scheduled 7.15
  collection, the databases or the test data.

---

## §17 — Gate record for 7.17B: the signed approval, the isolation evidence, and the agreed order

Recorded 2026-10-28 06:56Z, after the owner answered the gate question. This section decides nothing new; it
records one decision, the measurements that forced it, and the order the work must follow.

### 17.1 The register of §14, signed

| id | decision | the owner's answer (2026-10-28) |
| --- | --- | --- |
| **A1** | D1 — close as **(c′) "no residue exists"**; S2's justification must be re-derived before any S2 phase is staffed | **approved, and S2 is not started**: the nine are recorded exactly once, the four outboxes are empty, and the necessity of any foreign-key change must be proved separately |
| **A2a** | D2 — 100 attempts, `min(300_000, 60_000·n)` ms | **approved**, with the ≈ 8.2 h worst case accepted |
| **A2b** | D2 — **M2**: republish the untouched bytes on a second channel with `json` unset, ack only after confirmation, with a finite confirm timeout | **approved** |
| **A3** | D3 — a durable `platform.audit.retained`, **no consumer** in this phase | **approved**; the drain runbook stays owner-signed and nothing drains it in 7.17B |
| **A4** | D3 — tiers 3b/3c stay deferred; 3c (a DLX on the ingest queue) stays refused on the loss-window ground | **approved** |
| **A5** | D4 — no counter; `audit_ingest_retained_total` is a separate observability change | **approved** |

### 17.2 The order the owner fixed, and the gate that stays closed

1. the scheduled 7.15 collection runs and its outcome is recorded;
2. only then is a controlled 7.17B window opened, and the watcher and the API are **provably** stopped before the first edit;
3. A1–A5 stand as signed above, and the implementation is done against the focused tests only (§10, §11);
4. the API is restarted **deliberately, after validation** — never as a side effect of an edit.

Step 1 is **open**: schedule `sched_80d2c221-1b6d-4da0-8f44-83a3fb59487a` is `enabled` with `nextRunAt`
**2026-10-28T16:15:00Z** (≈ 9.4 h after this record) and `PHASE-7.15-HISTORICAL-OUTBOX-OUTCOMES.md` still reads
"OUTCOMES PENDING BY SCHEDULE". Nothing under `apps/api/src` is edited by this record, and no runtime was
touched: the schedule was not paused, resumed, edited, triggered or cancelled, and no `pm2` command was issued.

### 17.3 Why the gate was closed — the isolation evidence (read-only, measured)

| fact | measurement | instant |
| --- | --- | --- |
| how `ariya-api` runs | `pm_cwd = E:\Ariya-Dev`; the wrapper `scripts/run-api-dev.cjs` is `nest start --watch` (Windows) and **preloads `apps/api/.env.local`** into the process | 06:38Z |
| the running process's broker configuration | pm2's environment carries **no** `RABBITMQ_URL` and **no** `AUDIT_*` key; the URL arrives through that preload (`.env.local`, 46 characters, user `aria_dev`) — which is why "no key in the pm2 environment" is **not** evidence of an unconfigured broker | 06:38Z |
| the audit queue | `platform.audit.ingest` durable, `arguments []`, **consumers = 1**, `ack_required = true`, `prefetch_count = 10`, `messages_ready = 0`, `messages_unacknowledged = 0` | 06:44Z |
| the binding | `domain_events` (topic, durable) → `platform.audit.ingest` on `audit.#` | 06:44Z |
| the consequence | **the Audit Consumer is live on Development**, so `apps/api/src` under `E:` is a deployment channel: an edit to `audit-ingest.consumer.ts` can activate a half-written ack policy — the deviation 7.12 §5.3 recorded, and §5.5's three honest options | — |
| the blast radius at that instant | four `AuditOutbox` = 0 rows (hr / commerce / production / finance); the ingest queue 0 ready and 0 unacked; `core_db` `AuditLog` = **1389**, identical to §1.3 | 06:44Z |
| the residual producer path | `notification.publisher.ts:102` still publishes `audit.created` to `domain_events`, and the `audit.#` binding delivers it to the live consumer — so the window is small, not zero | — |

### 17.4 The S1 baseline, re-run before any change (§10-3; 7.18A §8.5-3)

| # | command, from `apps/api` | result |
| --- | --- | --- |
| 1 | `node --experimental-vm-modules ../../node_modules/jest/bin/jest.js src/platform/audit` | `Test Suites: 5 passed, 5 total` · `Tests: 130 passed, 130 total` (7.12 §4.1 recorded 118; the uncommitted 7.12/7.13 work adds 12) |
| 2 | `node --experimental-vm-modules ../../node_modules/jest/bin/jest.js audit-outbox-relay` | `Test Suites: 4 passed, 4 total` · `Tests: 51 passed, 51 total` (identical to 7.12 §4.1 row 3) |
| 3 | `node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` | no diagnostics |

The **process exit codes were not captured** (the shell available here caps a command at 30 s, so the suites ran
detached; their streams are in `%TEMP%\aria-717b-jest-audit.{out,err}`, `%TEMP%\aria-717b-jest-relay.{out,err}`
and `%TEMP%\aria-717b-tsc.out`). Zero suites failed and zero diagnostics were emitted; the formal capture belongs
to the 7.17B evidence run.

Nothing was written by them: after the suites, `core_db` `AuditLog` = **1389**, the 7.14 probe row is present (1),
the nine are **9 rows / 9 distinct auditIds** with `actorIdSnapshot` kept and `userId` NULL, and the four
outboxes are still 0 (all measured 06:44:21Z).

Disclosed anomaly: the watcher logged six `File change detected` markers between 06:38:56Z and 06:42:17Z, and an
API child process booted at **06:43:32Z** inside this record's window — while (a) no `pm2` command was issued,
(b) no file under `apps/api` was written (the newest `apps/api` mtime is `dist/**` at 04:01:58Z; the consumer and
its spec are 2026-10-14; the five pre-existing dirty files are still 2026-10-27 21:17:30), (c) `apps/api` has no
`*.tsbuildinfo` and its `tsconfig.json` is not incremental, and (d) `ariya-api` itself did not restart
(`restart_time = 31`, up since 04:00:57Z). Those markers are **unattributed**; their audit consequence is nil,
because the queue was empty and the trail count is unchanged. They are one more reason to stop the watcher
provably — not a reason to proceed.

### 17.5 What the window still has to handle (no design work left)

- **The change set is unchanged** from §4.3, §8, §10, §11 and §13: `audit.contract.ts` gains
  `AUDIT_RETRY_QUEUE`, `AUDIT_RETAINED_QUEUE`, `AUDIT_ATTEMPT_HEADER`, `AUDIT_MAX_ATTEMPTS = 100`,
  `AUDIT_MAX_BACKOFF_MS = 300_000`, `auditRetryDelayMs(n)` and the comment that separates "retry likely to
  succeed" from "provably unusable"; `audit-ingest.consumer.ts` gains the two `assertQueue` calls, the second
  publish channel (`json` unset), the disposition branch that today is the single destructive line at `:215`, the
  attempt-header read and the new log stages, while `start()`'s idempotency (spec `:188-199`) and the destroy-twice
  tolerance (spec `:228-247`) are preserved; the spec gains §11's cases, including the re-pointed unexpected-throw
  expectation (`spec:357-371`). §8's second table still lists what must not change.
- **Working-tree contamination.** `audit.contract.ts` carries **+121 uncommitted lines of 7.12/7.13 work**
  (working tree 699 lines against HEAD's 580; HEAD has no `auditRejectionDisposition`), and stage/commit/stash are
  forbidden, so 7.17B's own diff cannot be separated by git alone. The procedure: byte-copy the three files
  (`audit.contract.ts`, `audit-ingest.consumer.ts`, `audit-ingest.consumer.spec.ts`) to `%TEMP%` **before** the
  first edit, and quote diffs against that baseline.
- **Stopping the watcher is an operator action** — the owner's step 2. This record does not perform it, and 7.17B
  may not assume it.
- **R3's live observation** (§10 step 9, §12 R3) needs a broker and a restart: a separate authorization.
- **The retained queue's drain runbook** (A3) is signed before the first drain — never in 7.17B.



















