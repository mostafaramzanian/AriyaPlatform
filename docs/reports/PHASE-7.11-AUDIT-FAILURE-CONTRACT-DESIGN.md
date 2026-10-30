# PHASE 7.11 — AUDIT FAILURE CONTRACT DESIGN

**A design document, not an implementation.** Nothing in this phase was built, migrated, backfilled,
replayed, staged, committed or pushed.

| Fact | Value | How it was established |
|---|---|---|
| Repository | `E:\Ariya-Dev` | ground-truth path (the `.NET` shell's relative paths resolve to a C: worktree copy — every command in this phase used the absolute path) |
| Branch / commit | `ui-redesign` @ `6ebdb4cab95fe757caa791705449156e3ca13481` ("2026-10-20 21:46:54 +0330") | `git rev-parse HEAD`, `git log -1` |
| Working tree | 0 staged paths; the tree already carried unrelated modifications from earlier phases before this phase began | `git status --porcelain`, `git diff --cached --name-only` |
| Database | container `ariya-dev-postgres`, role `aria_user`, databases `core_db`, `hr_db`, `commerce_db`, `production_db`, `finance_db` | `docker inspect` env, then `psql` |
| Broker | container `ariya-dev-rabbitmq` | `rabbitmqctl list_queues` |
| Measurement instant | `2026-10-27T19:08:17+03:30` (= `15:38Z`) | `Get-Date -Format o` |
| Files changed by this phase | this document only (`docs/reports/PHASE-7.11-AUDIT-FAILURE-CONTRACT-DESIGN.md`, untracked) | §13 |

---

## CONTENTS

- §0 — Verdict in one page
- §1 — Scope, question, and the guardrails this phase held itself to
- §2 — Evidence base: what is *measured*, and what is merely *inferred*
- §3 — Who owns which state: the three planes, and why "parked" ≠ "terminal"
- §4 — Option 1 — a narrow, typed rejection contract (no schema change)
- §5 — Option 2 — durable actor identity (schema change)
- §6 — Option 3 — a durable quarantine (new persistence / broker topology)
- §7 — Three-option comparison, on the eight axes this phase was asked to judge
- §8 — Recommendation: staged, interim containment separated from the true durability fix
- §9 — Proposed acceptance tests
- §10 — Migration, rollout, and compatibility notes
- §11 — The nine historical records: what each option does to them
- §12 — Where this design could be wrong, and the questions it leaves open
- §13 — Confirmation of no change
- Annex A — Verbatim measured outputs

---

## §0 — VERDICT IN ONE PAGE

**The failure is not one bug; it is two different failures arriving as one word.** A
`PrismaClientKnownRequestError` **P2003** on `AuditLog_userId_fkey` (measured, `hr.e2e-spec.ts:1749-1752`)
and a transient `P1001`/`P2024` database outage both become `{ status: 'rejected', code:
'AUDIT_WRITE_FAILED' }` at `platform-audit.service.ts:140-145`. Everything downstream — four relays, one
queue consumer, one operator runbook — sees that single word.

Three findings decided the recommendation, and each of them is a fact in this repository rather than a
preference:

1. **The discriminator exists inside the provider and is thrown away there.** The catch block at
   `platform-audit.service.ts:124-146` already has `err` in hand, including `err.code` and
   `err.meta.field_name`. It inspects `err.code === 'P2002'` for the race case (`:127`) and then discards
   the error. A one-branch narrowing at that exact point recovers the constraint name with **no schema
   change, no new column and no new dependency**.
2. **Not all consumers are equally lossy, so the new code cannot be added naively.** The ingest consumer
   ends with `result.code === 'AUDIT_WRITE_FAILED' ? 'retry' : 'dropped'`
   (`audit-ingest.consumer.ts:215`), and `'dropped'` becomes `channel.ack(message)` (`:166-167`). Adding a
   member to the union without touching `:215` would therefore convert a *retrying* event into a
   *deleted* one — the single worst outcome available to an audit trail. **This is the trap this phase
   exists to name.**
3. **The relays already own a visible, non-hot-looping state, and it needs no new machinery.** `conflict`
   is parked on the first attempt via `reschedule(row, true, true)` (`hr-audit-outbox-relay.service.ts:142-157`),
   which writes `nextAt = now + 86_400_000` (`:49-50`, `:232-236`) and keeps the row. The actor-`FK`
   failure is *more* deterministic than a conflict — the same row will produce the same P2003 forever —
   and today it is not parked until attempt 100 (`:49`, `:225`).

**Recommendation (staged, §8):**

| Stage | Content | Migration? | Why this order |
|---|---|---|---|
| **S0 — containment, no code** | Operator runbook only: a row visible in `AuditOutbox` is *retained*, not *recorded*; the reason for a parked row lives only in the log line keyed by `outboxId`. Do **not** delete, ack or "clean up" any of the nine. | none | stops the residue from being mistaken for a solved problem or silently purged |
| **S1 — true fix, first half** | **Option 1**: `AUDIT_ACTOR_UNRESOLVED` (narrow P2003 match) + a shared disposition helper + first-attempt parking in all four relays + a loss-free consumer default. | none | cheap, reversible, no schema, and it makes the class *observable and bounded* instead of a 5-minute loop |
| **S2 — true fix, second half** | **Option 2**: actor identity stops being a foreign key (identity is a historical fact, not a referential claim). | one core migration | removes the failure class and repairs the retroactive `onDelete: SetNull` identity loss measured in §2.4 |
| **S3 — optional ops depth** | **Option 3**, relay-reason column (or a quarantine table) and only then broker-side DLX. | one | needed for machine-readable "why parked" and for a safe producer rollout; not needed to stop the current bleeding |

**What this phase refuses to claim.** Option 1 alone does **not** make the event durable *as an audit
record*: the event stays durable as an *outbox row*. "Retained" and "recorded" are different words and §3
keeps them apart. Conversely, Option 2 does not merely preserve durability — it *deletes the failure
mode*, which is why it, and not Option 1, is the "true audit-durability fix" the phase prompt asks to
separate from "interim containment".

---

## §1 — SCOPE, QUESTION, AND GUARDRAILS

### 1.1 The question this design answers

> When an audit event reaches the platform port and the database refuses the write because the acting
> user no longer exists, how do we make that *particular* failure distinguishable from a transient
> persistence failure, keep the original event durable, and avoid falsifying audit identity — with the
> smallest safe architecture?

The phase asked for three named options compared, one staged recommendation, acceptance tests, rollout
notes, and an explicit statement about the nine existing records. It asked for **no implementation**.
This document is therefore a decision record plus a specification precise enough to implement without
re-deriving anything.

### 1.2 What "smallest safe" was taken to mean

Four constraints, applied in this order whenever two options tied:

1. **No loss.** An audit event may not be `ack`ed, deleted or overwritten unless a copy is durably
   recorded somewhere else. Loss ranks below every other consideration.
2. **No falsification.** The trail may not claim a different actor, action, resource or success flag in
   order to make a write succeed. Rewriting `actorId` to `null`, or to some surviving user's id, would
   satisfy the foreign key and destroy the record.
3. **Reversibility.** A change reversible by `git revert` + redeploy outranks one that needs a second
   migration to undo.
4. **Smallest surface.** Prefer a change in the file that already holds the information over a new table,
   a new service, or new broker topology.

### 1.3 Guardrails held during this phase

| Guardrail | Held? | Evidence |
|---|---|---|
| No product source edited | yes | §13 — the only new path is this document |
| No schema or migration edited | yes | `git status --porcelain`: nothing under `apps/api/prisma/**` from this phase |
| No database row created, updated or deleted | yes | every statement in §2 and Annex A is a `SELECT` |
| No replay, backfill or cleanup | yes | none attempted, none scheduled |
| Production services untouched | yes | `E:\ERP` never opened; only `ariya-dev-postgres` (read-only queries) and `ariya-dev-rabbitmq` (`list_queues`, `list_exchanges`) were contacted |
| The nine records left exactly as found | yes | §11 records them with the exact query, and compares against Phase 7.10's measurement (HR `sum(attempts)` 168 → **186**). The only deltas are the relay's own scheduled retries — no row was added, deleted or edited |

---

## §2 — EVIDENCE BASE

### 2.1 The write path — every fact is a line in a file

| # | Fact | Source |
|---|---|---|
| E1 | The rejection vocabulary is a **closed 9-member union**, documented as *"each member is a DIFFERENT operator action"* | `apps/api/src/platform/audit/audit.contract.ts:59-76` |
| E2 | The result carries `code?: AuditRejectionCode` **only on `rejected`** | `audit.contract.ts:136-138` |
| E3 | The port token and wire constants live in the same file | `audit.contract.ts:41` (`platform.audit.ingest`), `:546-548` (`auditRoutingKey`) |
| E4 | The write is `prisma.auditLog.create`, with `userId: subject.actorId ?? undefined` — **the actor id is written straight into the FK column** | `platform-audit.service.ts:101-121`, the column at `:107` |
| E5 | The only structural discrimination in the catch block is the `P2002` race re-read | `platform-audit.service.ts:127-133` |
| E6 | Everything else is logged with the **raw error** and collapsed into one code | `platform-audit.service.ts:135-145` |
| E7 | The read projection is a 9-column whitelist, so a **new** `AuditLog` column is invisible until the read contract names it | `platform-audit.service.ts:383-401` (`SAFE_AUDIT_SELECT`), shape `:404-414` |
| E8 | `AuditLog` declares `user User? @relation(fields: [userId], references: [id], onDelete: SetNull)` plus `@@index([userId])`; `User` carries the back-relation `auditLogs AuditLog[]` | `apps/api/prisma/core/schema.prisma` (`model AuditLog`), back-relation at `:327` |
| E9 | The service **never throws** — a rejection is returned so the caller can log it | `platform-audit.service.ts:140-146` |

E5 and E6 are the whole problem in two lines: the code that *knows* the constraint name (`err`) is the
same code that replaces it with `AUDIT_WRITE_FAILED`.

### 2.2 Four relays, four copies of one decision

Each module drains its own `AuditOutbox` and calls the **same** port. The files are near-clones, which is
a cost multiplier for any change to rejection handling: it must land four times or the planes diverge.

| Plane | File | Lines | `record()` call | `rejected` branch | `reschedule()` park logic |
|---|---|---|---|---|---|
| HR | `modules/hr/hr-audit-outbox-relay.service.ts` | 252 | `:131` | `:160-170` | `:217-245` |
| Commerce | `modules/commerce/commerce-audit-outbox-relay.service.ts` | 256 | `:131` | `:160-170` | `:218-234` |
| Production | `modules/production/production-audit-outbox-relay.service.ts` | 257 | `:132` | `:161-171` | `:219-235` |
| Financial | `modules/financial/audit-outbox-relay.service.ts` | 284 | `:157` | `:194-203` | `:250-270` |

Shared semantics, read in HR and confirmed present in all four by line-offset inspection:

| Event | Relay behaviour | Source |
|---|---|---|
| `recorded` / `duplicate` | delete the outbox row | `hr-…:133-139` |
| `conflict` | log `relay.conflict`, then **park immediately** (`parkNow`): 24 h retry, row kept | `hr-…:142-157`, constant `:50` |
| invalid payload | log `relay.payload.parked`, park immediately | `hr-…:122-129` |
| `rejected` (**any** code) | log `relay.rejected`, `reschedule(row, true)` = *deterministic, but parked only at attempt 100* | `hr-…:160-170`, `:49`, `:225` |
| transport throw | log, `reschedule(row)` = backoff only | `hr-…:171-177` |
| backoff step | `min(300_000, nextAttempt × 60_000)` — **linear, capped at 5 min** | `hr-…:233-236`; the financial relay computes the same formula at `:265-267` although its doc comment at `:36` claims exponential |
| park state | `nextAt = now + 86_400_000`; `attempts` keeps counting, so a parked row stays inspectable | `hr-…:49-50`, `:232-242` |

Two consequences the options must be judged against:

- **`rejected` is *already* treated as deterministic** (`reschedule(row, true)`). The code only gates
  *when* parking happens. The actor-FK class is therefore known-deterministic today; it is simply not
  *named*.
- **`conflict` already proves the "park on the first attempt" mechanism works.** The actor-FK case needs
  no new state machine — the same call with the same argument, decided by a narrower predicate.

### 2.3 The queue consumer — the lossy edge, measured

| # | Fact | Source |
|---|---|---|
| E10 | The consumer declares the exchange and queue **without any `arguments`**, then binds `audit.#` and sets a prefetch bound | `platform/audit/audit-ingest.consumer.ts:151-158` — `assertExchange(AUDIT_EXCHANGE, 'topic', { durable: true })`, `assertQueue(AUDIT_INGEST_QUEUE, { durable: true })` |
| E11 | `retry` → `nack(message, false, true)`; **everything else → `ack(message)`** | `audit-ingest.consumer.ts:164-176` |
| E12 | An unparseable body and a contract-invalid envelope are **dropped** (acked away) | `:188-208` |
| E13 | The rejection disposition is a two-way ternary, and only `AUDIT_WRITE_FAILED` survives it | `:212-216` |

E10 is confirmed on the live broker rather than assumed:

```
platform.audit.ingest      durable=true  messages=0  arguments=[]
platform.revocation.ingest durable=true  messages=0  arguments=[]
domain_events              type=topic    durable=true
```

`arguments=[]` means **no `x-dead-letter-exchange`, no `x-dead-letter-routing-key`, and therefore no
`x-death` header to count redeliveries against.** A repository-wide search for `x-dead-letter`, `x-death`,
`deadLetter` or `DLQ` finds no source occurrence at all; the only mention in the whole tree is
`PRODUCTION_READINESS_REPORT.md:202-204` — *"Expected: DLQ configured for failed messages / Status: ⚠️
NEEDS VERIFICATION"*.

Finally, **nothing publishes to this binding today**: `auditRoutingKey` appears only at its definition
(`audit.contract.ts:546`) and in specs, and `AUDIT_INGEST_QUEUE` appears only in the contract, the consumer
and their specs — the closure report states the same (`PHASE_51-HR-ARCH-3B_CLOSURE.md:317-318`: *"the ingest
queue is bound and idle"*). The consumer path is therefore **a future risk, not a present one**, which is
exactly why it must be fixed *before* the producer ships rather than after.

### 2.4 The database today — measured, read-only

`core_db`:

| Measure | Value |
|---|---|
| `"User"` rows | **7** |
| `"AuditLog"` rows | **1265** |
| `"AuditLog"` rows with `"userId" IS NULL` | **371** |
| `"AuditLog"` rows with `"tenantId" IS NOT NULL` | **561** |
| `"AuditLog"` rows with `"changes" IS NOT NULL` | **0** |
| Tenanted rows with no actor (`userId IS NULL AND tenantId IS NOT NULL`) | **127**, from `2026-10-26 10:50:21.849` to `2026-10-27 12:35:59.235` |

The seven user ids (verbatim, for the comparison in §11): `super-admin-user`, `approver-user-1`,
`a3f1982f-7126-408c-a69f-fd6c1da7298d`, `cf1fd493-c749-4722-9b9a-eaa731a4def2`,
`68b4968c-e7d3-4b89-a7df-e7f56ffe8942`, `4a257bf5-87e7-4a84-a878-5627798d3105`,
`1e30dd04-8333-42a0-b8d2-c3f4412c6269`.

Two readings of that table matter for Option 2:

- **`changes` is dormant** — 0 non-null rows and no source reference. It is not a "free place to put the
  actor": it is not in `SAFE_AUDIT_SELECT` (`E7`), so anything written there would be unreadable by
  contract, and its meaning would then have to be invented retroactively for rows that never carried it.
- **127 tenanted rows already have no actor**, and `onDelete: SetNull` (`E8`) is the reason such rows *can*
  appear — a deletion rewrites the actor of *already-recorded history*. That is the same root cause as the
  write refusal, seen from the read side.

`AuditOutbox` (structure is identical in `hr_db`, `commerce_db`, `production_db`, `finance_db`; read from
`\d "AuditOutbox"`):

| Column | Type | Notes |
|---|---|---|
| `id` | (PK) | row identity — this is the `outboxId` in every relay log line |
| `tenant_id` | `text` not null | |
| `audit_id` | `varchar(64)` not null | unique per tenant: `(tenant_id, audit_id)` |
| `payload` | `jsonb` not null | **the event itself, including `actorId`** |
| `attempts` | `int` not null default 0 | |
| `next_at` | `timestamptz` not null default now | both the retry horizon **and** the single-flight claim lease |
| `created_at` | `timestamptz` not null default now | |

**There is no `status`, `reason`, `lastError`, `parked`, `deadLettered` or `resolvedAt` column.** A parked
row says *that* it is parked (in `attempts`/`next_at` and by its log line) but never *why*; the "why" exists
only in the log, keyed by `outbox_id`. This single fact constrains all three options.

### 2.5 What an operator actually sees — the log, verbatim

`logs/api-out-2.log`: **688** lines contain `AuditLog_userId_fkey`; **693** contain `stage:"relay.rejected"`.
The last pair, at `time: 1793115609161` (= `2026-10-27T15:40:09Z`), `pid: 17008`:

```json
{"level":50,"context":"PlatformAuditService",
 "err":{"type":"PrismaClientKnownRequestError",
        "message":"Invalid `this.prisma.auditLog.create()` invocation … Foreign key constraint violated: `AuditLog_userId_fkey (index)`",
        "name":"PrismaClientKnownRequestError","code":"P2003","clientVersion":"5.22.0",
        "meta":{"modelName":"AuditLog","field_name":"AuditLog_userId_fkey (index)"}},
 "auditId":"a010eca3-b701-4f74-a61b-5f18cb3fcc13","tenantId":"tenant-test-1",
 "msg":"Failed to persist a platform audit event"}
```

```json
{"level":40,"context":"HrAuditOutboxRelayService",
 "auditId":"a010eca3-b701-4f74-a61b-5f18cb3fcc13","outboxId":"d008148b-e328-4186-b9b1-ed26481d4f0d",
 "status":"rejected","code":"AUDIT_WRITE_FAILED","stage":"relay.rejected",
 "msg":"HR audit outbox relay was rejected by the platform — rescheduling"}
```

Three readings, all of them load-bearing:

1. **The discriminator is in the log and nowhere else.** `err.code:"P2003"` and
   `err.meta.field_name:"AuditLog_userId_fkey (index)"` are present in line 1 — so an operator *can*
   distinguish this failure… by reading an `err` object nested inside a log line.
2. **The two lines are joined only by `auditId`.** They use the **same key name, `code`, with two different
   vocabularies** (`P2003` vs `AUDIT_WRITE_FAILED`), in two objects, two lines, two contexts. Any alert or
   dashboard keyed on `code` sees one stable value and cannot separate this case from an outage.
3. **Nothing persists it.** The surviving row (`outboxId d008148b…`) records `attempts` and `next_at` only
   (§2.4). Once the log rotates, the reason for that parked row is gone while the row itself remains —
   permanently unexplained.

### 2.6 The Prisma refusal shapes — measured in this repository, not assumed

| Shape | Measured structure | Source |
|---|---|---|
| Foreign-key refusal | `P2003`, `meta.modelName`, `meta.field_name` naming the constraint as `'<name> (index)'` — *"the PostgreSQL constraint name is IN the payload, so the assertions below point at the EXACT constraint rather than at 'some kind of database error'"* | `apps/api/test/hr.e2e-spec.ts:1749-1752` |
| CHECK refusal | `PrismaClientUnknownRequestError` with **`code: undefined`** — *"'No code' is therefore NOT 'no refusal'"* | `hr.e2e-spec.ts:1753-1758` |
| Capture helper | `refusalFrom()` reads `code`, `meta.modelName`, `meta.field_name`, `message` | `hr.e2e-spec.ts:1764-1786` |
| Deployed occurrence | `PrismaClientKnownRequestError` **P2003 — `AuditLog_userId_fkey (index)`** | `docs/reports/PROCUREMENT-FINAL-VALIDATION.md:2670-2674` |
| Deployed park behaviour | 8 poison rows logged `relay.rejected`, then `relay.rejected.parked` at `attempts: 100`; the *older* artifact showed **500** `AUDIT_WRITE_FAILED` lines and **zero** park lines (a hot loop) | `PROCUREMENT-FINAL-VALIDATION.md:936`, `:1946-1948` |
| Known limitation, already recorded | *"`AUDIT_WRITE_FAILED` is treated as deterministic on the strength of this FK case. If a genuinely transient audit-write outage ever lands on a row already at the attempt ceiling, that row waits a day instead of retrying sooner."* | `PROCUREMENT-FINAL-VALIDATION.md:975-977` |

That last row is the defect this phase is asked to design away: the *existing* contract already admits it
cannot tell the two failures apart.

**Matching precedent exists in this codebase, in both styles, so Option 1 invents nothing:**

| Style | Site | Why it matters |
|---|---|---|
| `instanceof Prisma.PrismaClientKnownRequestError && code === 'P2002'` | `quotation.repository.ts:46-47`, `return-history.repository.ts:17-18`, `supplier.repository.ts:40-41`, `support.service.ts:966-968` | the ordinary way to read a Prisma code |
| Structural duck-typing, **deliberately** | `organization.service.ts:183-187` — *"A STRUCTURAL CHECK ON PURPOSE. `instanceof ...` would require importing the generated HR client here, and §6d keeps that import in exactly one file"* | the platform audit service already uses this style at `:127` |
| Structural **and reads `meta`** | `commercial-configuration.repository.ts:123-126` plus `isCodeCollision(error.meta)` | precedent for matching on `meta`, not only on `code` |
| A **constructed** Prisma error in a unit test | `surveys.service.spec.ts:708-713` (`new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test', ... })`) | precedent for the provider test in §9, with no database |

### 2.7 Supported versus unknown

| Claim | Status |
|---|---|
| All non-`P2002` write failures collapse to one code | **Supported** — `platform-audit.service.ts:124-145` |
| The FK constraint name is recoverable inside that catch block | **Supported** — `err.meta.field_name` in the measured log line (§2.5) and in `hr.e2e-spec.ts:1749-1752` |
| A relay can park on the first attempt with no new machinery | **Supported** — `conflict` does exactly that (`hr-…:142-157`) |
| The consumer would `ack` (delete) a new code today | **Supported** — `audit-ingest.consumer.ts:212-216` and `:164-168` |
| No dead-letter path exists anywhere | **Supported** — live `arguments=[]` plus zero source references (§2.3) |
| The outbox cannot state *why* a row is parked | **Supported** — `\d "AuditOutbox"` (§2.4) |
| Nine outbox rows fail this way, across four planes | **Supported** — §2.4 and §11 |
| Every one of those nine actors is gone from `core_db."User"` | **Supported** — §11 compares the nine ids against the seven |
| The nine are dev-only synthetic residue, not production | **Supported for this host** — all nine belong to harness tenants and were produced by harness runs (`PROCUREMENT-FINAL-VALIDATION.md:2670-2674`); **no production instance was inspected in this phase** |
| Prisma 5.22.0 always populates `meta.field_name` in the same `'<name> (index)'` form for every FK | **Inferred** — one constraint name, one client version; §9 pins it with a test, §10 makes the match tolerant of the `(index)` suffix only |
| A quarantined event could be replayed without re-deriving identity | **Unknown** — no quarantine exists to inspect (§6) |
| Whether any production deployment holds rows at the attempt ceiling | **Unknown** — out of scope; `PROCUREMENT-FINAL-VALIDATION.md:937` records a *staging* measurement of 20 rows at 2,941–2,958 attempts |

---

## §3 — WHO OWNS WHICH STATE: THREE PLANES, AND WHY "PARKED" ≠ "TERMINAL"

The event has three possible routes to `core_db."AuditLog"`, and each route stores a *different* amount
of state. The phase prompt explicitly warns against assuming a relay's parked state and a consumer's
terminal state are equivalent. They are not, and the difference is the whole safety argument.

### 3.1 The four states an event can be in

| State | Durable copy of the event? | Row in `AuditLog`? | How it is observed |
|---|---|---|---|
| **in-flight** | broker message only (not durable against an `ack`) | no | queue depth; `prefetch` window |
| **lost** | **none** | no | nowhere — only the log line |
| **retained** | yes — `AuditOutbox.payload` | no | `SELECT … FROM "AuditOutbox"`; `attempts`, `next_at` |
| **recorded** | yes, then the outbox row is deleted | yes | the trail itself |

"Retained" is exactly the state the phase prompt calls *durably retained but not persisted*. It is a real,
inspectable state today (nine rows are in it, §11). "Lost" is a real state today too, but only on the
consumer path, and only if a future producer exists (§2.3).

### 3.2 Plane A — the in-process port (`AUDIT_PORT`)

| Property | Value |
|---|---|
| Writer | `PlatformAuditService.record` (`platform-audit.service.ts:101`) |
| Durable copy on failure | **none of its own** — the caller's transaction has already committed |
| Who keeps the copy | the caller: an `AuditOutbox` row (planes B and C), or nobody |
| States reachable | `recorded`, `duplicate`, `conflict`, `rejected` (`audit.contract.ts` result union) |
| On failure | returns `rejected` + one of two codes today (`:140-145`); **never throws** (E9) |
| Owner of the retry decision | the caller — *not* this service |

Plane A is the only place where the constraint name is visible (E5, §2.5). It is also the only place that
must not guess: it cannot know whether the caller can retry.

### 3.3 Plane B — the outbox relay (four instances of one design)

| Property | Value |
|---|---|
| Writer | `HrAuditOutboxRelayService` and its three siblings (§2.2) |
| Durable copy | **the outbox row**, written in the same transaction as the business mutation |
| States reachable | `recorded`/`duplicate` → row **deleted**; `conflict` → **parked now**; `rejected` → backoff, **parked at attempt 100**; invalid payload → **parked now**; transport throw → backoff |
| What "parked" means, precisely | `next_at = now + 24 h`, row kept forever, `attempts` still increments once per daily poll |
| Is it terminal? | **No.** It is a *slow retry* with a permanent, visible record. Nothing is deleted, so a data fix (or an Option 2 migration) can still deliver it |
| How an operator sees it | SQL on the row (`attempts`, `next_at`), plus the log line keyed by `outbox_id` |
| How an operator sees **why** | log only — there is no reason column (§2.4) |

So "parked" is a **retention** state, not an end state. That is why the nine rows still exist and can still
be delivered by a future change.

### 3.4 Plane C — the queue consumer

| Property | Value |
|---|---|
| Writer | `AuditIngestConsumer` on `platform.audit.ingest` |
| Durable copy | **the broker message, and only while unacked** |
| States reachable | `recorded`/`duplicate`/`conflict` → `ack`; `rejected` with `AUDIT_WRITE_FAILED` → `nack(false, true)`; **any other `rejected` code → `ack`** |
| What "acknowledged" means, precisely | the message is **deleted from the broker**. There is no dead-letter exchange (§2.3), so there is no copy anywhere |
| Is it terminal? | **Yes — terminally destructive.** Unlike a parked outbox row, an acked event cannot be recovered by any later fix |
| Owner of the retry decision | the consumer, and it has exactly two options: requeue or destroy |

**The equivalence the prompt warns against, stated plainly:**

> A relay's parked row and a consumer's `ack` are both "the platform stopped retrying", and they are
> opposites in every other respect: one guarantees a durable copy and a visible record, the other
> guarantees neither.

This asymmetry is why §8 orders the work as it does: the same new code must be *safe by default* on plane
C, where "forgetting to handle it" means deletion.

---

## §4 — OPTION 1: A NARROW, TYPED REJECTION CONTRACT (no schema change)

### 4.1 The change in one sentence

Teach the port to name the *one* deterministic database refusal it can already recognise
(`P2003` on `AuditLog_userId_fkey`), and teach each of the four consumers of the port what that name means
— park on the first attempt, never `ack`.

### 4.2 Four edits, and the exact predicates

**(a) The contract — one new member and one disposition table** (`audit.contract.ts:67-76`):

```ts
export type AuditRejectionCode =
  | 'AUDIT_ENVELOPE_INVALID'
  | ...
  | 'AUDIT_WRITE_FAILED'
  // The event is ACCEPTABLE; the platform could not prove its actor exists.
  // NOT a producer omission (that would be `*_MISSING`) and NOT a malformed id
  // (that would be `*_INVALID`): the actor id is present and well-formed, and the
  // REFERENT is gone. Recorded so the trail is never rewritten to fit the FK.
  | 'AUDIT_ACTOR_UNRESOLVED';
```

plus one exported pure function, so four relays cannot drift apart:

```ts
/** What a caller that CAN retry should do with a rejection. */
export type AuditRejectionDisposition = 'transient' | 'deterministic';

export function auditRejectionDisposition(code: AuditRejectionCode): AuditRejectionDisposition;
// 'AUDIT_ACTOR_UNRESOLVED' -> 'deterministic'   (the same row will fail identically forever)
// 'AUDIT_WRITE_FAILED'     -> 'transient'      (could be an outage; keep the existing backoff)
// every envelope/contract code -> 'deterministic' (unchanged behaviour: they already park at 100)
```

**Naming is deliberate.** The vocabulary's own doc comment says each member is a different *operator
action* (`E1`). `_MISSING`/`_INVALID` already mean "the producer sent nothing/nonsense"; this member means
"the producer sent a well-formed actor id that no longer exists". Reading it as a producer bug would be
wrong, and the name must not invite that reading.

**(b) The provider — the narrow match** (`platform-audit.service.ts:124-146`). The existing `P2002` branch
is untouched; a second, equally structural branch is added between it and the log:

```ts
const ACTOR_CONSTRAINT = 'AuditLog_userId_fkey';

function actorUnresolved(err: unknown): boolean {
  const e = err as { code?: string; meta?: { field_name?: string } };
  if (e?.code !== 'P2003') return false;
  const field = e.meta?.field_name;
  if (typeof field !== 'string') return false;
  // Prisma reports the PostgreSQL constraint as '<name> (index)'. Compare the NAME,
  // not a substring: a future `AuditLog_tenantId_fkey` must NOT match, and the
  // message text is never consulted (the codebase's own rule: by CODE, never by
  // message — `organization.service.ts:183-184`).
  return field === ACTOR_CONSTRAINT || field === `${ACTOR_CONSTRAINT} (index)`;
}
```

and one line in the returned object:

```ts
code: actorUnresolved(err) ? 'AUDIT_ACTOR_UNRESOLVED' : 'AUDIT_WRITE_FAILED',
```

The `logger.error` at `:135-138` stays exactly as it is — it is the only place the raw error (and therefore
the constraint text) survives for an operator (§2.5).

**(c) The four relays — park on the first attempt.** Each `relayOne` currently does
`reschedule(row, true)` in the `rejected` branch (`hr-…:170`). The change is one predicate and one argument:

```ts
const disposition = result.code ? auditRejectionDisposition(result.code) : 'deterministic';
await this.reschedule(row, true, disposition === 'deterministic');
```

No new state, no new column, no new log stage: `reschedule` already computes `parkNow || deterministicRejection`
(`hr-…:232`) and already writes `nextAt = now + 86_400_000` (`:233-236`).

**(d) The consumer — the loss-free default** (`audit-ingest.consumer.ts:212-216`). The current ternary
destroys anything that is not `AUDIT_WRITE_FAILED` (`E13`). It must be inverted so that *unknown* codes are
safe:

```ts
if (result.status === 'rejected') {
  // `ack` DELETES the broker's only copy of a platform audit event, and no
  // dead-letter exchange exists (queue arguments: [], §2.3). So the default for
  // ANY rejection must be requeue. Dropping is not available until a durable
  // quarantine exists (PHASE-7.11 §6/§8-S3), and the codes are still distinct in
  // the log line below.
  this.logger.error({ code: result.code, stage: 'consume.rejected.write' }, '...');
  return 'retry';
}
```

### 4.3 Why the match belongs in the provider and not in the relays

The relays receive `AuditRecordStatus` and an optional code (`E2`) and have **no access to the error**. Only
plane A sees `err.code` and `err.meta` (§3.2). Reconstructing a classification downstream would mean either
re-reading `AuditLog`/`User` per retry (a new query per attempt, and a race) or parsing log text. Both are
strictly worse than reading the value that is already in hand at `:124`.

### 4.4 The phase's five questions, answered for Option 1

| Question | Answer |
|---|---|
| Does the event stay durable? | **As a retained row, yes** — `AuditOutbox.payload` is untouched and the row is never deleted (§3.3). **As an audit record, no**: nothing is written to `AuditLog`. Option 1 buys *classification*, not *recording*. |
| Is actor identity preserved? | **Yes, trivially** — nothing is rewritten. The actor id stays in `payload.actorId`, and the trail simply has no row for it yet. |
| Can the relay retain the row "in a visible, non-retrying state" on the first attempt? | **Visible, yes; literally non-retrying, no — and that is the right design.** `parkNow` sets `next_at = now + 24 h` and keeps the row (§4.2c). The daily retry is a feature: after §8-S2 (or after an operator restores the actor) the event still delivers by itself, with no manual replay. A genuinely non-retrying state needs a status column, which is Option 3. |
| What happens to a transient outage? | **Unchanged, by construction.** `P1001`/`P2024`/timeouts keep `AUDIT_WRITE_FAILED` → `'transient'` → the existing 5-minute-capped backoff → no park. This is the half of the defect recorded at `PROCUREMENT-FINAL-VALIDATION.md:975-977` that Option 1 repairs without touching the transient path. |
| What is the operator's new signal? | A stable, machine-readable `code: 'AUDIT_ACTOR_UNRESOLVED'` on the `relay.rejected` line and in the provider's result, distinguishable from `AUDIT_WRITE_FAILED` **without reading a nested `err`** (§2.5, readings 1-2). |

### 4.5 Two ways to widen the vocabulary — and which one is smaller

| Variant | Shape | Cost | Verdict |
|---|---|---|---|
| **1a — extend the existing union** | add `'AUDIT_ACTOR_UNRESOLVED'` to `AuditRejectionCode`; `AuditRecordResult.code` unchanged in type | The union's doc comment ("why a value was not accepted") becomes slightly untrue for two members — but it already is, for `AUDIT_WRITE_FAILED` | **Recommended** |
| 1b — split the vocabulary | new `AuditWriteFailureCode` (`AUDIT_WRITE_FAILED`, `AUDIT_ACTOR_UNRESOLVED`); `AuditRecordResult.code: AuditRejectionCode \| AuditWriteFailureCode`; move `AUDIT_WRITE_FAILED` out | Touches every comparison site of an existing, working code; widens the *result* type that callers switch on; two disposition functions | Not now — documented as the tidier end state if a third write-failure code ever appears |

The deciding argument for 1a is the size of the diff on *working* code: 1b changes the meaning of an existing
member for four relays, one consumer and three specs; 1a adds a name and leaves every existing comparison
valid and true.

### 4.6 Contract-impact analysis — measured, not assumed

| Impact | Finding |
|---|---|
| Who references `AuditRejectionCode`? | **3 declarations** (`audit.contract.ts:67`, `:138`, `:404`) **+ 1 doc-comment cross-reference** (`search-source.contract.ts:176`); everything else is historical prose (`PHASE_51-HR-ARCH-3B_CLOSURE.md:44`, `:173`, `PHASE-C6-AUDIT-READ-TIMELINE-CONTRACT.md:88`) | 
| Is there an exhaustive `switch … default: never` over the union? | **No.** No such construct exists in the tree, so adding a member cannot fail a build |
| Does `audit.contract.spec.ts` assert exhaustiveness? | **No.** It asserts eight codes individually and mentions `AUDIT_WRITE_FAILED` **zero** times (measured). The "every code is reachable from `validateAuditEvent`" claim in `PHASE_51-HR-ARCH-3B_CLOSURE.md:173` is narrative, and is already false for `AUDIT_WRITE_FAILED`; the new member inherits the same status and §9 replaces the narrative with two explicit tests |
| Does `AuditValidation` widen? | Formally yes (`audit.contract.ts:403-404` reuses the union), behaviourally no: `validateAuditEvent` cannot return a write-failure code, and §9 pins that |
| Wire format | **Unchanged.** `PLATFORM_AUDIT_CONTRACT = 'platform.audit@v1'` (`audit.contract.ts`), the envelope, the exchange, the binding and the digest are untouched. A code is a *result*, never a field of an event |
| Read contract | Unchanged. `SAFE_AUDIT_SELECT` and the DTO do not carry rejection codes |
| Schema / migration | **None** |
| Digest / dedup | **Unaffected** — no field of the event changes, so `auditEventDigest` is identical and a redelivery still classifies as `duplicate` |

### 4.7 What Option 1 does **not** fix, stated plainly

1. **It does not record the event.** Nine rows would remain nine rows. A reviewer who reads "Option 1 fixes
   the audit-failure contract" and concludes the events are now in the trail has been misled; §8-S2 is the
   stage that changes that.
2. **It does not repair existing falsification.** The 127 rows whose actor was erased by
   `onDelete: SetNull` (§2.4) stay erased; nothing can restore an identity that was overwritten.
3. **It does not make a poison message safe on plane C.** Requeueing is loss-free but unbounded: with no
   backoff on `nack(false, true)`, a deterministic failure redelivers immediately. That is acceptable while
   the queue is idle and *not* acceptable once a producer exists — a coupling recorded in §10.3.
4. **It does not survive a deleted constraint name.** If `AuditLog_userId_fkey` is renamed or dropped (as
   §8-S2 proposes), the matcher's positive branch becomes dead code. That is intended: after S2 the code
   should never fire for a genuine deletion, and if it fires the cause is a malformed actor id or a
   producer fault — which is exactly when an alarm is wanted. §10.2 makes that transition explicit.

---

## §5 — OPTION 2: DURABLE ACTOR IDENTITY (a schema change)

### 5.1 The principle the current schema violates

`AuditLog` currently asserts two things about its actor, and both are wrong for a trail (`E8`):

| Current behaviour | What it means | Why it is wrong |
|---|---|---|
| `userId` is a **foreign key** | at write time, the actor must exist *right now* | an audit fact is about the past. A user deleted between the act and the relay's next tick makes a *true* fact unwritable |
| the FK is `onDelete: SetNull` | at delete time, the actor of *already-recorded* rows is **overwritten with NULL** | the trail silently rewrites history. 127 tenanted rows already look like this (§2.4), and they are indistinguishable from genuine machine-context events |

One schema decision therefore produces both symptoms this phase was asked to separate: the **write failure**
(Option 1's subject) and the **identity erasure** (this option's subject). Option 1 can only ever name the
first; only Option 2 removes it.

### 5.2 The recommended shape (2a): actor identity is stored, not referenced

```prisma
model AuditLog {
  // ...
  /// WHO ACTED, AS A RECORDED FACT. Deliberately NOT a foreign key: the referent may be
  /// deleted (or deleted later), and an audit row must never be refused, nor rewritten,
  /// because of a change to another table. See PHASE-7.11 §5.
  userId        String?
  // ...
  @@index([userId])          // kept: reads and the "who did this" query still use it
}
```

and, on `User` (`:327`), the back-relation `auditLogs AuditLog[]` is removed with it.

| Aspect | Detail |
|---|---|
| Migration | `ALTER TABLE "AuditLog" DROP CONSTRAINT "AuditLog_userId_fkey";` — a **catalog-only** change: no table rewrite, no data movement, no lock beyond the `ACCESS EXCLUSIVE` needed to swap the catalog entry, seconds on a 1,265-row table and on any realistic one |
| Prisma | the `user User? @relation(...)` field and the `auditLogs AuditLog[]` back-relation must both be deleted, or `prisma migrate diff` will re-create the constraint |
| Column, type, index | **unchanged** (`userId String?`, `@@index([userId])`) — which is why the read path needs no change at all (`E7`: `SAFE_AUDIT_SELECT` keeps selecting `userId`) |
| Write path | **unchanged** (`E4`) — the actor id is still written to `userId`; the insert simply can no longer be refused |
| Read path / DTO / exports | **unchanged** — `userId` → `actorId` mapping, tenant scoping and the 9-column whitelist are untouched |
| Digest / dedup | **unchanged**, provided the new identity is not added to `AuditDigestSubject` (see §5.4) |
| Rollback | `ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;` — but it can only succeed while every non-null `userId` still has a referent, i.e. **it may be impossible to roll back after the first orphan is recorded.** This is the option's real cost and must be stated in the migration note (§10.4) |

### 5.3 The alternative (2b): a second, immutable snapshot column — and why it is not smaller

| Aspect | Detail |
|---|---|
| Shape | keep the FK on `userId` **and** add `actorRef String?` holding the id forever |
| Does it stop the 500-class failure? | **No** — the FK still fires whenever `userId` names a deleted user. Either the write path stops populating `userId` (then `userId` becomes vestigial and `NULL` starts meaning two different things), or the failure remains |
| Does it stop the erasure? | yes, for `actorRef` — but `userId` is *still* nulled by `SetNull`, so the two columns disagree after any deletion |
| Read contract | must change: readers need a fallback rule (`actorRef ?? userId`) and a decision about what a `NULL` pair means |
| Verdict | 2b is 2a **plus** a second identity concept, a read-contract decision, and an ambiguity that outlives the migration. It only wins if the team wants to keep FK integrity for *future* rows while accepting historical orphans — a policy question, not an architecture one. Recorded here so the choice is deliberate. |

The one variant worth naming as rejected outright: **nulling or substituting the actor to satisfy the FK**
(e.g. writing `null`, or mapping to a surviving service user). It would make the insert succeed while making
the trail assert something false — "no one did this" or "X did this" — and the 127 already-null tenanted rows
are the standing proof that such a value cannot be told apart from a machine-context event afterwards
(§2.4). That is the "falsify audit identity" outcome the phase forbids.

### 5.4 Identity is *storage*; it is not *event identity*

The digest decides whether a redelivery is a `duplicate` or a `conflict`. The rule that keeps Option 2
compatible with the events already on the wire:

> The digest must cover exactly what the **producer supplied** and the trail can **prove**. A column that
> merely *stores* the actor for later reading is not part of it.

Consequences, stated as decisions rather than as opinions:

| Block | Decision | Effect |
|---|---|---|
| Before S2 | digest unchanged | a redelivery of an event recorded before S2 still classifies as `duplicate` |
| 2a (no new column) | nothing to decide | **zero** compatibility risk: no event field, no digest input, no read field changes |
| 2b (`actorRef` added) | `actorRef` must **not** join the digest | if it did, every pre-change redelivery would become a `conflict`, and each one would park an outbox row forever — a self-inflicted residue |

### 5.5 Compatibility and rollout risk

| Risk | Assessment | Mitigation |
|---|---|---|
| The database no longer guarantees the actor existed | **Real, and accepted deliberately.** A producer bug could now write an arbitrary string | Option 1's `AUDIT_ACTOR_UNRESOLVED` becomes the *detector*: with the FK gone it fires only for malformed ids, which is exactly the alarm wanted. **This is why S1 must ship before S2, not after** |
| Any code depends on the relation? | **Measured: no.** The only `include: { user: true }` uses in the tree are `auth.service.ts:671` (`emailVerification`) and `role.service.ts:236` (`userRole`) — nothing joins `AuditLog` to `User` | none needed |
| Read contract churn | **None for 2a** (`E7` selects `userId`, which survives) | — |
| Mixed-version window | An old instance would still compute the same result; the schema change is invisible to readers | deploy normally |
| Irreversibility | after the first orphan row, re-adding the FK fails until every orphan is deleted or backfilled — and backfilling would mean **inventing actors**, which this phase forbids | record in the migration note (§10.4); take a `pg_dump` of `"AuditLog"` before the migration |
| Tenant isolation | unaffected — `tenantId` scoping is in the `WHERE`, not the FK | — |
| Data loss | **none** — no column is dropped, no row is touched | — |

### 5.6 What Option 2 does not fix

1. **The rows already erased.** The 127 tenanted null-actor rows (§2.4) cannot be repaired: the identity was
   overwritten and no copy exists anywhere (§2.5 reading 3 — the log never recorded which actor it nulled).
   Option 2 stops *future* erasure only. This is a data-loss fact, not a design gap, and it must be written
   into the rollout notes rather than discovered later.
2. **The missing "why" for a parked row.** A retention reason is Option 3's job (§6).
3. **Transient-outage classification.** Unrelated — `AUDIT_WRITE_FAILED` handling stays as it is.
4. **The queue consumer's lossy default.** Unrelated; Option 1(d) owns it.

---

## §6 — OPTION 3: A DURABLE QUARANTINE (new persistence and/or broker topology)

### 6.1 What "quarantine" would have to mean to earn the name

Four properties, all of them necessary; three of them are absent today:

| Property | Today | Evidence |
|---|---|---|
| a copy that survives both the outbox row and the broker message | **planes A/B: yes** (outbox row); **plane C: no** | §3.3, §3.4 |
| a machine-readable **reason** attached to the copy | **no** — `attempts`/`next_at` only | §2.4 (`\d "AuditOutbox"`), §2.5 reading 3 |
| a **resolution path** (deliver / fix / discard) that records who decided | **no** — an operator can only `UPDATE`/`DELETE` the row by hand | no code, no table, no runbook in the tree |
| **visibility in one place** across four planes | **no** — four databases, four queries, joined only by a log file | §2.2, §2.4 |

And the phase's own question can be restated in these terms: *"how do operators distinguish durably retained
but not persisted"* is asking for properties 2 and 4 — which is why the answer cannot be "read the log".

The prior phase already declined this state model deliberately:
`PROCUREMENT-FINAL-VALIDATION.md:323` (*"It is **not** a terminal quarantine … a parked row is still
retried"*) and `:331` (*"Engineering recommendation: **do not add a quarantine state model now.** `next_at =
+24 h` plus a daily retry is enough"*). This phase does not overturn that decision for the *relay* planes; it
adds one condition the earlier decision did not have to weigh — plane C, where there is no row to park
(`PHASE-7.10-AUDIT-ACTOR-FK-CLASSIFICATION.md:357-358`).

### 6.2 Three implementations, costed

| Variant | What it is | Migration | New code | Covers | Weakness |
|---|---|---|---|---|---|
| **3a — a reason column per outbox** | add `parked_reason varchar`, `parked_at timestamptz` (nullable) to `AuditOutbox` in **four** databases | 4 migrations (hr, commerce, production, financial) | 4 relays write the reason on park | planes B only | four copies of the same DDL; plane C still unprotected; the reason vocabulary now lives in four places |
| **3b — one core-side quarantine ledger** | a table in `core_db` (`AuditQuarantine`: `audit_id` PK, `tenant_id`, `payload` jsonb, `reason` code, `attempts`, `first_seen_at`, `last_seen_at`, `source_plane`) written by any plane that gives up | 1 migration (core) | 4 relays **and** the consumer | **all planes**, one inventory, one query | a second copy of the event (payload duplication, and a retention policy decision); discarding a quarantined row is itself an auditable act, so the resolution step needs its own audit record — a recursion to design, not to improvise |
| **3c — broker dead-letter exchange** | declare `x-dead-letter-exchange`/`x-dead-letter-routing-key` on `platform.audit.ingest`, add a `platform.audit.quarantine` queue and a drainer, bound redeliveries by `x-death` count | none | consumer setup + a new consumer + runbook | plane C only | **the existing durable queue must be deleted and re-created** — RabbitMQ refuses an `assertQueue` whose arguments differ from the declared ones (`PRECONDITION_FAILED`) — a message-loss window. Measured today: `arguments=[]`, `messages=0`, so the window is empty *now* (§2.3) and will not be once a producer exists |

### 6.3 The dependency that decides Option 3's place in the queue

> **You cannot record a reason you cannot compute.**

Without Option 1, a quarantine column would store `AUDIT_WRITE_FAILED` — the same word the log already
carries, promoted to a column. It would make the *state* first-class without making the *cause* first-class:
an operator would still have to open the log to learn that the actor is gone. Option 3 is therefore strictly
downstream of Option 1's classification, and it earns its migration only once there is a vocabulary worth
persisting.

### 6.4 Verdict on Option 3

- **Not stage 1, not stage 2.** It adds persistence and operations without removing the failure or recording
  the event; Option 1 is cheaper and Option 2 is more decisive.
- **The minimum useful slice is 3b's `reason` half** — a *single* durable, queryable statement of why a row is
  being retained. For the relay planes, 3a would be enough and is smaller; the reason 3b is preferred in §8-S3
  is that the same vocabulary then covers plane C, which has no row to park and no place to write anything.
- **3c is a prerequisite for the producer, not for today.** With the queue idle and empty, a DLX buys nothing;
  once anything publishes on `audit.#`, an ack-without-copy is a permanent loss and a requeue-without-bound is
  a hot loop. That trade-off is Option 1(d)'s documented debt (§4.7 item 3) and is closed only here.

---

## §7 — THREE-OPTION COMPARISON

Columns are the options. **O2a** means Option 2 variant 2a (drop the FK, keep the column) and **O3** means
Option 3 variant 3b (core ledger) unless stated. The *status quo* column is included because two of the four
are identical on several axes and the differences must not be lost in prose.

### 7.1 Durability, identity, and failure semantics

| Axis | Status quo | Option 1 (typed code) | Option 2a (identity, no FK) | Option 3b (quarantine ledger) |
|---|---|---|---|---|
| **Audit durability** — is the *event* kept? | yes on planes A/B (outbox row), never on plane C (ack) | **yes on planes A/B**, still no on plane C today — but plane C no longer destroys it (requeue becomes the default) | **yes, and it becomes a row in `AuditLog`**: the write stops being refusable for a real user | yes, in a third place (`AuditQuarantine.payload`) — the event is kept *even after the outbox row is gone* |
| **Is the event *recorded*?** | only when it succeeds | **no** — classification only | **yes** for every future actor case | **no** — a quarantine row is explicitly *not* the trail |
| **Actor identity** | destroyed in two ways: write refused, and history overwritten by `SetNull` (127 rows) | untouched (nothing rewritten) but nothing repaired either | **preserved by construction**, and no deletion can overwrite it afterwards | untouched (payload retains the id; the trail still has no row) |
| **Transient DB outage** | collapses into the same code as the FK case; if the row is at the ceiling it waits a day (`PFV:975-977`) | **separated**: stays `AUDIT_WRITE_FAILED` → backoff, never parked early | unchanged (outages are orthogonal) | a quarantine written *during* an outage would be wrong — the ledger must never be written for a transient cause (design constraint on 3b) |
| **How the FK case is recognised** | not at all in code; only by a human reading `err.meta.field_name` in a log line | `P2003` + exact constraint name in the provider, one place | it cannot occur | via Option 1's code (3b has no independent detection) |
| **Falsification risk** | the tempting fix (nulling the actor) is one line away and is what `SetNull` already does | none | none — the id is kept verbatim | none |
| **Cost of getting it wrong** | silent identity loss + a 5-minute loop for hours | a mis-matched predicate → no behaviour change (fails safe to today's code) | losing DB-level integrity if the alarm (Option 1) is not in place first | a second copy of the event that can drift from the trail |

### 7.2 Mechanics: retry, park, ack, schema, rollout, residue

| Axis | Status quo | Option 1 | Option 2a | Option 3b |
|---|---|---|---|---|
| **Relay retry/park** | `rejected` → linear backoff (cap 5 min) → park at attempt 100; row kept | `AUDIT_ACTOR_UNRESOLVED` → **park on the first attempt** (24 h), row kept, `attempts` still counted; `AUDIT_WRITE_FAILED` → unchanged | no rejection to park; the next poll after deploy **records** the row and deletes it | unchanged from Option 1, plus the reason becomes queryable |
| **Consumer ACK/drop** | `AUDIT_WRITE_FAILED` → requeue; **every other code → ack = permanent loss** | **default inverted**: any rejection requeues (loss-free), code visible in the log; hot-loop risk documented (§4.7-3, closed by 3c) | unchanged (the FK case disappears) | the consumer can finally **ack safely** after writing a quarantine row — a non-lossy terminal state |
| **Schema / migration** | — | **none** | 1 core migration, catalog-only (`DROP CONSTRAINT`) + schema/relation edit on two models | 1 core migration (new table) + retention policy |
| **Contract impact** | — | +1 union member, +1 pure helper, 4 relay predicates, 1 consumer branch | **none** on the wire; **none** on the read contract for 2a | +1 internal table; no wire change; +1 resolution procedure (which is itself auditable) |
| **Compatibility / rollout risk** | — | **lowest**: no schema, no wire change, digest untouched; mixed-version window only shifts *when* a row parks | **highest of the four**: irreversible after the first orphan; must not ship before Option 1's alarm; needs a pre-migration dump | medium: a new table is additive, but it must be written by five call sites and never for transient causes |
| **Historical residue (the nine)** | 4 climbing + 5 parked at 100; nobody can say why from the data | **they transition**: parked at their current `attempts` with a 24 h horizon, and the *cause* becomes machine-readable | **they get recorded** and their outbox rows are deleted — the residue disappears, and 9 rows enter the trail | they stay in the outbox *and* gain a ledger row with a reason; two sources of truth to reconcile |
| **Answers "retained vs recorded"?** | only by reading logs | **verbally** (code + `attempts`/`next_at`), still not in the data | **moot** — the distinction disappears for this class | **yes, as data** — which is precisely why it is not the cheap stage |

### 7.3 The one-line summary

| Option | Buys | Costs | Is it the "true durability fix"? |
|---|---|---|---|
| **1** | classification, bounded retries, no loss on either path, zero migration | 4 relays touched; the event still is not recorded | **No** — it is *containment that also repairs observability* |
| **2** | the event is recorded; the failure class and the retroactive erasure both disappear | one irreversible migration; integrity now enforced by an alarm | **Yes** |
| **3** | a durable, queryable "why", across all planes | new persistence, a resolution workflow, a second copy | **No** — it makes the *state* first-class, not the record |

---

## §8 — RECOMMENDATION: A STAGED PATH

The four stages separate **interim containment** (nothing to unlearn later) from the **true durability fix**
(the failure and the erasure both stop). Each stage has entry and exit criteria so a later phase cannot
quietly merge two of them.

### 8.1 The stages

| Stage | Content | Entry criterion | Exit criterion | Migration |
|---|---|---|---|---|
| **S0 — contain** | operator runbook + the *rule* that a retained row is not a recorded row | now | the runbook exists and is used instead of ad-hoc SQL | none |
| **S1 — classify** | Option 1 (a-d): `AUDIT_ACTOR_UNRESOLVED`, disposition helper, four relay predicates, loss-free consumer default | S0 | all of §9's S1 tests pass; a real actor-FK failure park on its first attempt in one plane, with the new code in the log | **none** |
| **S2 — record** | Option 2a: drop the FK, remove both relations, keep the column and index | S1 has been deployed to every plane for at least one release, **and** a written decision exists for the historical residue (§8.6) | a real event for a deleted actor lands in `AuditLog` with its actor id intact, and a deleted user no longer nulls history | one, irreversible |
| **S3 — explain** | Option 3b's reason ledger (and 3c's DLX **only** when a producer exists) | a second write-failure code appears, or the queue gains a producer, or an operator needs "why" without the log | a parked row can be explained by a query alone | one |

**Why S1 precedes S2 rather than the reverse.** S2 removes the database's guarantee that an actor existed.
Something must replace that guarantee with an *observable* one, and that something is S1's code. Shipping S2
alone converts a loud failure into a silent one.

**Why S2 is not optional.** S1 leaves every future event of this class unrecorded, and leaves `SetNull`
free to keep overwriting identity. A trail that refuses to record a true fact, and rewrites the ones it has,
is not repaired by better error codes.

### 8.2 S0 — interim containment, with no code at all

Performed by an operator, with the tools that already exist. **Read-only unless a decision is recorded.**

**Inventory — "what is retained and not recorded", across all four planes:**

```sql
-- run once per plane database (hr_db, commerce_db, production_db, finance_db)
SELECT 'hr_db' AS plane, audit_id, attempts, next_at, created_at,
       payload->>'actorId'   AS actor_id,
       payload->>'resource'  AS resource,
       payload->>'action'    AS action
FROM "AuditOutbox"
ORDER BY attempts DESC, next_at;
```

**Cause — "why is this row retained", today, only from the log:**

```powershell
Select-String -Path .\logs\api-out-*.log -Pattern '<outboxId>' |
  Select-Object -Last 20
# then, on the PlatformAuditService line, read err.code and err.meta.field_name
```

**The four rules of S0:**

1. **Never delete an outbox row to "clean up".** It is the only copy of the event (§3.1).
2. **Never rewrite `payload->>'actorId'`.** That is the falsification this phase exists to prevent (§5.3).
3. **Never re-create or revive a deleted user** to make a row deliverable. It invents an actor and changes the
   meaning of every other row that user appears in.
4. **Never `ack` a message on `platform.audit.ingest`** to clear a stuck consumer — there is no dead-letter
   exchange (§2.3), so an `ack` is a deletion.

S0 buys time honestly: it prevents the three destructive "fixes" while S1 is being written.

### 8.3 S1 — the exact scope (implementation plan, not an implementation)

| File | Change |
|---|---|
| `apps/api/src/platform/audit/audit.contract.ts` | +1 union member, +`AuditRejectionDisposition` type, +`auditRejectionDisposition()`; doc comment amended to say that two members are *write* outcomes (the vocabulary's own honesty rule, `E1`) |
| `apps/api/src/platform/audit/platform-audit.service.ts` | an `actorUnresolved(err)` predicate next to the existing `P2002` check; one ternary in the returned `code`; **the log line is untouched** |
| `modules/{hr,commerce,production,financial}/…audit-outbox-relay.service.ts` | one predicate + one argument in the `rejected` branch of `relayOne` (§4.2c) |
| `apps/api/src/platform/audit/audit-ingest.consumer.ts` | the `rejected` branch becomes requeue-by-default with the code logged (§4.2d) |
| Specs | `audit.contract.spec.ts`, `platform-audit.service.spec.ts`, all four relay specs, `audit-ingest.consumer.spec.ts` — the tests in §9 |

**Explicitly out of scope for S1**, so a reviewer can hold the line: no `schema.prisma` edit, no migration, no
`SAFE_AUDIT_SELECT` change, no digest change, no DTO or web change, no queue re-declaration, no new table, and
no touching of any outbox row.

### 8.4 S2 — the migration and its two preconditions

```
apps/api/prisma/core/schema.prisma
  model AuditLog { … user User? @relation(…) }      ->  deleted
  model User     { … auditLogs AuditLog[] }         ->  deleted   (core schema :327)
apps/api/prisma/core/migrations/<ts>_audit_actor_is_a_fact/migration.sql
  ALTER TABLE "AuditLog" DROP CONSTRAINT "AuditLog_userId_fkey";
```

Preconditions, both mandatory:

1. **S1 is live on every plane.** Without the alarm, an invalid actor id becomes invisible (§5.5).
2. **A written decision exists for the historical residue** (§8.6), because S2's deployment is both the moment
   the nine rows become *recordable* and the moment their outbox rows are deleted by the relays themselves.

Verification after deploy, in one query — the property being bought:

```sql
-- the erasure test: with the constraint gone, deleting a user must leave history intact
SELECT "userId" FROM "AuditLog" WHERE "userId" = '<test-user-id>';   -- must NOT become NULL on delete
```

### 8.5 S3 — what would justify it

Only one of these, and preferably after it is *observed* rather than predicted:

- a **producer** appears on `audit.#` (the ARCH-3B E9 plan), which makes plane C's hot-loop debt real → **3c**;
- a **third** write-failure code appears, which makes a reason vocabulary worth persisting → **3b**;
- an operator needed "why" and the log had already rotated → **3b**, with 3a as the smaller relay-only variant.

### 8.6 The nine historical records — the mandatory statement

Measured state (the full table is in §11):

| Plane | Rows | `attempts` | `next_at` | Actor present in `core_db."User"`? |
|---|---|---|---|---|
| HR | 4 (`hr.mission` approve/submit) | 39–67, **climbing** (+1 every 5 min while at the cap) | same day | **no** |
| Commerce | 1 (`commerce.purchase_document` submit) | 100 (parked) | next day | **no** |
| Production | 2 (`production.bom.change` submit) | 100 (parked) | next day | **no** |
| Financial | 2 (`financial.check-request` approve/submit) | 100 (parked) | next day | **no** |

**Would a proposed contract make them transition on the next relay poll?** Precisely, per option:

| Change | Do the nine transition? | What exactly changes |
|---|---|---|
| **Option 1, provider only** (no relay edit) | **No** | nothing but the `code` value in the log line; the four HR rows keep climbing to 100 at the 5-minute cap |
| **Option 1 with the relay predicate (= S1 as specified)** | **Yes** | on the next poll the four HR rows are parked at their *current* `attempts` with `next_at = now + 24 h`; the five parked rows are re-parked at their next due time. `attempts` is not reset, no payload is read or written, no row is deleted |
| **Option 2a (= S2)** | **Yes — and this is the consequential one** | each row is **written into `AuditLog`** on its next poll, and its outbox row is **deleted by the relay** (`hr-…:133-139`). Nine events enter the trail; the residue disappears |
| **Option 3b (= S3)** | yes, additionally | a ledger row appears for each while the outbox row remains — two sources of truth until resolved |

**Deployment effect of S1, stated for the operator:** a burst of up to four `relay.rejected` lines carrying
`code: "AUDIT_ACTOR_UNRESOLVED"` followed by `relay.rejected.parked`, then silence from those rows until the
next day. No data change beyond `attempts`/`next_at`. That is the *only* visible effect of S1 on existing data.

**Deployment effect of S2, stated for the approver:** the nine rows **will be delivered** on the first poll
after the migration, because the constraint that refuses them no longer exists. Nobody is asked again at that
moment, so the decision must be recorded *before* the deploy.

**The reviewed recovery decision that is required — and is not made by this document.** Exactly one of these,
written down, signed by the owner of the trail:

| Choice | Meaning | Cost |
|---|---|---|
| **(a) Let S2 deliver them** | these are true records of acts by then-existing users; they become ordinary history | the trail gains 9 synthetic dev rows; on a production equivalent the same behaviour would be *correct* |
| **(b) Purge the nine, with the decision recorded** | the residue is dev-only evidence, not history | a deliberate deletion of the last copy of 9 events; must be recorded as a decision, never performed as "cleanup" |
| **(c) Keep them parked, with a documented reason** | the status quo, made explicit | the residue stays indefinitely and must be re-decided at S2 |

This document recommends **(a) as the default for a production equivalent, and (c) for this dev host until S2
is approved** — because (b) is irreversible, and because a dev-host purge should not set the precedent that is
then applied to real history. **No choice is executed here** (§13).

### 8.7 Fixes that are tempting, cheap, and wrong

| Tempting fix | Why it must be refused |
|---|---|
| write `userId: null` when the actor is missing | makes a true fact record "no human acted" — indistinguishable from a machine event (127 rows already look like this, §2.4) |
| map the missing actor onto a surviving super-admin / service user | attributes an act to someone who did not do it |
| revive or re-create the deleted user | invents an actor and rewrites the meaning of every row that id appears in |
| `UPDATE "AuditOutbox" SET payload = jsonb_set(payload, '{actorId}', null)` | same as the first row, plus it destroys the only copy |
| `DELETE` the nine rows / `ack` the messages to clear the noise | destroys the only copy of 9 events (§3.1) |
| raise `REJECTED_PARK_AFTER_ATTEMPTS` | lengthens the loop; the row still never records |
| treat **all** `rejected` as transient and never park | re-creates the 500-lines/zero-parks hot loop seen in the older artifact (`PFV:1946-1948`) |
| widen `AUDIT_WRITE_FAILED` to mean "retry forever" | re-creates the exact ambiguity this phase exists to remove (`PFV:975-977`) |
| declare a DLX today | buys nothing while the queue is idle and empty, and requires deleting the durable queue to change its arguments (§6.2, 3c) |

---

## §9 — PROPOSED ACCEPTANCE TESTS

Each test states the property it pins, the tier it runs at, and what it would have caught. Named after the
spec file they extend, so implementation is mechanical. **No test below needs a live broker**, and only the
S2 group needs a database.

### 9.1 `audit.contract.spec.ts` — the vocabulary is closed *and* honest

| Test | Pins | Catches |
|---|---|---|
| `every rejection code has exactly one disposition` | the full table of §4.2a: 9 existing codes + `AUDIT_ACTOR_UNRESOLVED`; `AUDIT_WRITE_FAILED` → `transient`, `AUDIT_ACTOR_UNRESOLVED` → `deterministic`, envelope/contract codes → `deterministic` | a later member added without a disposition — TypeScript's `Record<AuditRejectionCode, …>` makes it a **compile** error, and the test makes the *values* explicit |
| `write-failure codes are not produced by validateAuditEvent` | `validateAuditEvent` never returns `AUDIT_WRITE_FAILED` or `AUDIT_ACTOR_UNRESOLVED` (assert over the existing fixture set) | the widening of `AuditValidation` (§4.6) becoming a behavioural lie |
| `the two vocabularies in the log are distinguishable` | the provider's result code for an actor-FK error differs from the generic write failure | a re-collapse in a later refactor |

### 9.2 `platform-audit.service.spec.ts` — the predicate, case by case

Constructed errors, following the precedent at `surveys.service.spec.ts:708-713`; no database.

| Test | Input | Expected |
|---|---|---|
| `classifies the actor FK refusal` | `P2003`, `meta.field_name = 'AuditLog_userId_fkey (index)'` | `{ status:'rejected', code:'AUDIT_ACTOR_UNRESOLVED' }` |
| `classifies the constraint name without the index suffix` | `P2003`, `meta.field_name = 'AuditLog_userId_fkey'` | `AUDIT_ACTOR_UNRESOLVED` (Prisma's suffix is a rendering detail, §2.7) |
| **`does not classify a DIFFERENT constraint`** | `P2003`, `meta.field_name = 'AuditLog_tenantId_fkey (index)'` | `AUDIT_WRITE_FAILED` — **the narrowness test; the one that stops this becoming a catch-all** |
| `fails safe when meta is absent` | `P2003` with no `meta` / non-string `field_name` | `AUDIT_WRITE_FAILED` |
| `keeps a transient failure transient` | `P2024` (pool timeout), and a bare `Error('ECONNRESET')` | `AUDIT_WRITE_FAILED` — the half that must **not** change |
| `still logs the raw error for an actor refusal` | actor case | `Logger.prototype.error` called with an object containing `err` (the only surviving copy of the constraint text — §2.5) |
| existing `P2002` race tests | unchanged | `duplicate` / `conflict` — must keep passing untouched |

### 9.3 the four relay specs — first-attempt parking, per plane

Identical test names in all four specs, because the four files are clones (§2.2); a reviewer can diff them.

| Test | Pins |
|---|---|
| `parks an actor-unresolved rejection on the FIRST attempt` | `auditPort.record` → `{status:'rejected', code:'AUDIT_ACTOR_UNRESOLVED'}`, row at `attempts: 1`; expect `auditOutbox.updateMany` called with `nextAt ≈ now + 86_400_000` — **not** the 60 s backoff, and **no** dependence on attempt 100 |
| `keeps a transient write failure on the backoff ladder` | `AUDIT_WRITE_FAILED` at `attempts: 1` → `nextAt ≈ now + 60_000`; extends the existing test (`hr-audit-outbox-relay.spec.ts:244-270`) |
| `never deletes a row it could not record` | for every `rejected` code: `auditOutbox.delete` **not** called |
| `still deletes on recorded / duplicate` | the existing success path is untouched (`hr-…:133-139`) |
| `still parks a conflict immediately` | unchanged from `:142-157` |

### 9.4 `audit-ingest.consumer.spec.ts` — nothing is destroyed by default

The single most important new test, because this is the edge where a mistake means deletion (§3.4).

| Test | Pins |
|---|---|
| `requeues an actor-unresolved rejection` | `record` → `{status:'rejected', code:'AUDIT_ACTOR_UNRESOLVED'}` → `consume()` returns `'retry'`, so the caller (`:166`) calls `nack(message, false, true)` — **not** `ack` |
| `requeues an UNKNOWN rejection code` | cast an arbitrary future code into `code` → `'retry'`. **This is the property that makes the contract safe to extend later**: a new code can never become an `ack` by omission |
| `keeps retrying a transient write failure` | existing behaviour, unchanged |
| `acks only a recorded, duplicate or conflict outcome` | `:212-218` is asserted for the success statuses |
| `still drops a non-JSON body and an invalid envelope` | unchanged (`:188-208`) — dropping *those* is correct because no event exists to lose |

### 9.5 S2 group — database-backed, dev-only, and the digest fence

These are the only tests that need a real database; they belong in the e2e project that already talks to
`ariya-dev-postgres`, not in a unit spec.

| Test | Pins |
|---|---|
| `records an event whose actor does not exist` | after the FK is dropped: `record()` → `recorded`, `auditLogId` set, and `SELECT "userId" FROM "AuditLog" WHERE id = …` returns the id verbatim |
| `deleting a user does not rewrite history` | record an event for user X, delete X, then assert the row's `"userId"` is **still X** — the exact regression that produced the 127 null-actor rows (§2.4) |
| `the read contract is unchanged` | `SAFE_AUDIT_SELECT` still returns `userId → actorId`, and a new column (should one ever be added) is still **not** exposed (`E7`) |
| **`a pre-change event redelivered after S2 is still a duplicate`** | the digest fence (§5.4): store a payload, replay it with the same `auditId` after the schema change → `duplicate`, **never** `conflict`. This is the test that would fail if someone later adds identity to the digest |

### 9.6 Acceptance status carried forward — conservatively

Nothing in this phase changes any prior acceptance result, and the following are **not** re-asserted as
passing on the strength of this document:

| Prior result | Status in this document | Note |
|---|---|---|
| **Phase 7.8 realtime acceptance matrix** | **unchanged and not extended.** No row of that matrix was re-run, re-measured or upgraded here; this design adds no realtime surface, touches no gateway, no event name and no client contract | the matrix stays exactly as conservative as 7.8 left it |
| **Phase 7.6 Attendance LIVE E2E — PASS** | **preserved as a separate PASS**, untouched by this phase | audit-failure classification cannot alter an attendance end-to-end result; nothing here was measured against it |
| **Phase 7.9 / 7.10 conclusions** | carried forward as the evidence base they are: the `P2003`-vs-transient collapse, the nine records, and the consumer's lossy edge | this document adds the *design*; it does not claim those phases' measurement was wrong |

The one **correction** this phase makes to an earlier document is narrow and evidence-backed: the narrative
in `PHASE_51-HR-ARCH-3B_CLOSURE.md:173` that *"every `AuditRejectionCode` is reachable from
`validateAuditEvent`"* is not what the spec asserts, and is already false for `AUDIT_WRITE_FAILED` (§4.6).
§9.1 replaces the narrative with two explicit tests.

### 9.7 How these would be run (real script names, from `apps/api/package.json`)

| Tier | Command |
|---|---|
| S1 unit specs | `npm test -- src/platform/audit` (from `apps/api`) |
| the four relay specs | `npm test -- src/modules/hr/hr-audit-outbox-relay.spec.ts` (and the commerce/production/financial equivalents) |
| S2 database-backed specs | `npm run test:e2e -- test/<new>.e2e-spec.ts` — the existing `jest-e2e.json` project, which already targets `ariya-dev-postgres` |
| applying the S2 migration | `npm run prisma:migrate:core` (`prisma migrate deploy --schema=prisma/core/schema.prisma`) — **not** `db:migrate`, which fans out to nine owners |

---

## §10 — MIGRATION, ROLLOUT, AND COMPATIBILITY NOTES

### 10.1 S1 — no migration, but three rollout details that are easy to miss

| Detail | Note |
|---|---|
| Rolling deploy, mixed instances | an **old** instance still returns `AUDIT_WRITE_FAILED` for the same row and keeps the 5-minute backoff; a **new** instance parks it for 24 h. Until every instance is new, a row may bounce between the two horizons. It is not lost either way, and the row is visible in SQL throughout — but a reviewer must not read the first 24 h of park lines as "the fix is incomplete" |
| Log vocabulary change | `relay.rejected` keeps its `stage` name and gains a new possible `code`. Any alert that greps for `AUDIT_WRITE_FAILED` **by string** will stop counting actor-FK failures. That is the intent — but the alert must be re-pointed at the new code **in the same change**, or the failure becomes quieter than before. This is the one place where S1 could *reduce* observability if shipped carelessly |
| Consumer default | the requeue-by-default branch makes a deterministic failure loop without backoff. Acceptable while `platform.audit.ingest` is idle and empty (measured, §2.3) and **must** be paired with a bound before a producer ships (§10.3) |

### 10.2 The intended death of the new code (do not skip this note)

After S2 drops `"AuditLog_userId_fkey"`, the matcher's positive branch can no longer be reached by a genuine
deletion. Two consequences, both intended:

1. `AUDIT_ACTOR_UNRESOLVED` becomes an **integrity alarm**, not a routine outcome: it can now only mean a
   malformed actor id (a producer fault) or a re-introduced constraint.
2. The §9.2 predicate tests keep passing (they use constructed errors), so the code is not dead weight — but the
   *operational* meaning flips. The rollout note must say so, or a future reader will treat the code as
   evidence that S2 did not work.

### 10.3 The one hard gate for any future producer

Before anything publishes on `audit.#`, **either** a delivery bound / dead-letter path exists (S3-3c) **or**
the producer keeps its own durable row until the ingest is confirmed. Otherwise S1's requeue-by-default turns a
deterministic failure into an unbounded hot loop, and a future "fix" that re-introduces `ack` would restore
silent loss. This is a stated prerequisite of the ARCH-3B E9 producer, not a suggestion.

### 10.4 S2 — the migration note that must accompany the change

```
-- core_db. Catalog-only: no rewrite, no data movement.
ALTER TABLE "AuditLog" DROP CONSTRAINT "AuditLog_userId_fkey";
```

| Item | Requirement |
|---|---|
| Pre-migration evidence | `pg_dump --table '"AuditLog"'` of `core_db`, retained with the change record, because the rollback below may be impossible |
| Rollback | `ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;` — succeeds **only** while every non-null `"userId"` still has a referent. After the first orphan it fails, and making it succeed would require inventing or deleting actors |
| Prisma drift | the schema edit (both models) and the migration must land together, or `prisma migrate diff` will propose re-adding the constraint |
| Read contract | no change, no DTO change, no web change — verified by the third §9.5 test |
| The historical residue | the nine rows deliver on the first poll after deploy (§8.6); the decision must precede the deploy |
| Ordering vs S1 | S1 first. Non-negotiable (§8.1) |

---

## §11 — THE NINE HISTORICAL RECORDS

Measured `2026-10-27T19:08+03:30` (= `15:38Z`), read-only, one query per plane database:

```sql
SELECT audit_id, attempts, next_at,
       payload->>'actorId' AS actor_id,
       payload->>'resource' AS resource,
       payload->>'action'   AS action,
       created_at
FROM "AuditOutbox"
ORDER BY attempts DESC, audit_id;
```

| Plane | `audit_id` | `attempts` | `next_at` (UTC) | `actorId` | resource / action | `created_at` (UTC) |
|---|---|---|---|---|---|---|
| `hr_db` | `cee13ddc-a27c-431c-bbbc-efadaa903d57` | **67** | 2026-10-27 15:43:59 | `fe446738-fc86-4dcb-afe7-00f3a4a7f87e` | `hr.mission` / `approve` | 2026-10-27 10:17:44 |
| `hr_db` | `a010eca3-b701-4f74-a61b-5f18cb3fcc13` | **40** | 2026-10-27 15:40:08 | `ac63b312-9b3d-4181-80f2-f92634f9976d` | `hr.mission` / `approve` | 2026-10-27 12:29:07 |
| `hr_db` | `fe0af971-7eab-45f2-8a8a-57d48dd9c031` | **40** | 2026-10-27 15:39:48 | `93aa1e43-ec45-4d85-bc06-2fd2c9a133c2` | `hr.mission` / `submit` | 2026-10-27 12:29:00 |
| `hr_db` | `e33410d7-2e3f-4c03-a8fc-c111517ed7f5` | **39** | 2026-10-27 15:41:48 | `75ea9c74-3205-40bf-a5b5-b6eeda8fce68` | `hr.mission` / `approve` | 2026-10-27 12:36:01 |
| `commerce_db` | `c81dfa2c-12de-4154-a15c-f1df0c5e6ea2` | **100** | 2026-10-28 05:26:30 | `afd75341-0e95-431b-812f-21cf56089f8b` | `commerce.purchase_document` / `submit` | 2026-10-26 21:19:41 |
| `production_db` | `5632115a-429d-410f-aadb-a5d669eec011` | **100** | 2026-10-28 14:33:47 | `f6877743-ca89-4a13-b599-4be789cd8671` | `production.bom.change` / `submit` | 2026-10-27 06:27:01 |
| `production_db` | `bd62be19-3578-49a7-8c3f-96d694d66b1d` | **100** | 2026-10-28 14:31:36 | `d3c1c183-27e7-4076-9d76-d2979df7bfdc` | `production.bom.change` / `submit` | 2026-10-27 06:24:04 |
| `finance_db` | `37b00194-807c-448d-bc00-15023e7afdda` | **100** | 2026-10-28 04:39:43 | `0dbad125-ab3a-40eb-bec1-77e41b58725f` | `financial.check-request` / `approve` | 2026-10-26 20:33:19 |
| `finance_db` | `6b941e2e-e7f5-4c89-baba-4e0a073af158` | **100** | 2026-10-28 04:39:43 | `f7c1a0ed-5a86-4016-b2df-305a9ff3f4b1` | `financial.check-request` / `submit` | 2026-10-26 20:33:18 |

### 11.1 What the table proves, line by line

| Observation | Evidence |
|---|---|
| **The residue is exactly 4 + 1 + 2 + 2**, unchanged in composition since Phase 7.10 | this table vs `PHASE-7.10-AUDIT-ACTOR-FK-CLASSIFICATION.md:331` |
| **The HR four are still climbing** | Phase 7.10 measured HR `sum(attempts) = 168` (`:299`); this table sums to **186** — **+18** in the interval, each at the 5-minute cap |
| **The other five are parked at the ceiling, not at a random number** | `attempts = 100` exactly = `REJECTED_PARK_AFTER_ATTEMPTS` (`hr-…:49`), and each `next_at` is ~24 h after its last attempt |
| **None of the nine actors exists** | the nine `actorId` values appear nowhere among the seven `"User"` ids of §2.4 |
| **Every row belongs to a test tenant** | the log line for `a010eca3…` carries `"tenantId":"tenant-test-1"` (§2.5) |
| **The payloads are intact** | `payload->>'actorId'`, `resource` and `action` all read back normally — the events are fully recoverable |
| **The origin is a harness run, not a user** | the events are `hr.mission`, `commerce.purchase_document`, `production.bom.change`, `financial.check-request` operations executed by an e2e run whose tenant users were torn down afterwards (`PROCUREMENT-FINAL-VALIDATION.md:2670-2674`) |

### 11.2 What each stage would do to this table

| Stage | Effect on these nine rows |
|---|---|
| **S0** (now) | nothing. They stay exactly as listed |
| **S1** | the four HR rows park at their current `attempts` with `next_at = now + 24 h`; the five parked rows re-park at their next due time. Their future log lines carry `code: "AUDIT_ACTOR_UNRESOLVED"` |
| **S2** | all nine are written to `AuditLog`, and the relays delete their outbox rows — after which this table is empty and the trail has nine more rows |
| **S3** | a ledger row per event, alongside the outbox row |

**No cell of this table was changed by this phase** (§13). It is a before-state a reviewer can re-run at any
time with the query printed above.

---

## §12 — WHERE THIS DESIGN COULD BE WRONG

Stated so it can be attacked, rather than discovered later.

| # | Assumption | How it could be wrong | How it is contained |
|---|---|---|---|
| 1 | the constraint is named `AuditLog_userId_fkey` in every environment | a hand-written migration could name it differently | the matcher is exact-name; a mismatch degrades to today's behaviour (no improvement, but no false positive either) and §9.2's narrowness test documents the shape |
| 2 | `meta.field_name` carries the `(index)` suffix only sometimes | Prisma 5.22.0 does it; a later client might not | the matcher accepts both forms; a *third* form fails safe to `AUDIT_WRITE_FAILED` |
| 3 | dropping the FK is safe for every reader | a future feature could join `AuditLog → User` for a display name | measured: no such join exists today (§5.5); a future one must treat a missing user as normal — which is the *correct* behaviour anyway |
| 4 | the nine are dev-only | a production instance could hold the same shape | this phase inspected only the dev host (§2.7); a production check is a separate, read-only task |
| 5 | `AUDIT_ACTOR_UNRESOLVED` can never be produced by validation | a later refactor reuses the union for validation codes | §9.1's second test pins it |
| 6 | daily re-parking is harmless | it increments `attempts` forever, so a parked row's counter stops being a severity signal | acceptable: `next_at` and the code carry the meaning; resetting a counter is Option 3's business |
| 7 | S1's requeue-by-default is safe because the queue is idle | a producer could ship first | §10.3 makes the ordering an explicit gate |
| 8 | the intervention is complete once S1 ships | S1 only *classifies*; a reader could mistake it for a fix | §4.7 and §7.3 say so in three places, and §8.1 makes S2 a separate stage with its own entry criterion |

**Open questions this document deliberately does not answer** — each needs an owner decision, not more
engineering:

1. For a **production** instance's retained rows, deliver after S2 or purge with a recorded decision?
   (§8.6 — recommended: deliver.)
2. Should `AuditLog.userId` be renamed once it is no longer a foreign key, to make its new meaning obvious? A
   rename is a wider migration for no durability gain — recommended: keep the column, document the meaning in
   the schema comment.
3. Should the trail expose an explicit "the actor no longer exists" signal to readers rather than leaving them
   to resolve an unknown id? Out of scope: it changes the read contract, which this phase leaves untouched
   (`E7`).

---

## §13 — CONFIRMATION OF NO CHANGE

**Nothing was implemented, and no product state was mutated.**

| Item | Status |
|---|---|
| Product source files | **not edited** — no file under `apps/api/src/**` or `apps/web/**` was written by this phase |
| Prisma schemas | **not edited** — `apps/api/prisma/**` untouched (the working tree's pre-existing modifications there are from earlier phases and are unchanged by this document) |
| Migrations | **none written, none applied** |
| Database rows | **none created, updated or deleted** — every statement executed was a `SELECT`; the nine `AuditOutbox` rows are exactly as measured in §11 |
| Replay / backfill / cleanup | **none attempted, none scheduled** |
| Broker | only `rabbitmqctl list_queues` / `list_exchanges` (read-only); no queue declared, deleted, purged or published to |
| Git | **nothing staged** (`git diff --cached` empty), nothing committed, nothing pushed, nothing stashed |
| Production services / `E:\ERP` | **not touched** |
| Containers | only `ariya-dev-postgres` (read-only queries) and `ariya-dev-rabbitmq` (read-only listing); no service was restarted or stopped |
| The only artifact of this phase | `docs/reports/PHASE-7.11-AUDIT-FAILURE-CONTRACT-DESIGN.md` (new, untracked) |

The four stages of §8 are a **recommendation**. None of them was started.

---

## ANNEX A — VERBATIM MEASURED OUTPUTS

Everything below was produced in this phase, read-only, on the dev host. Reproduce with the same commands.

### A.1 Environment

```
$ git rev-parse HEAD
6ebdb4cab95fe757caa791705449156e3ca13481
$ git log -1 --date=iso --format='%ad'
2026-10-20 21:46:54 +0330
$ git rev-parse --abbrev-ref HEAD
ui-redesign
$ Get-Date -Format o
2026-10-27T19:08:17.5652582+03:30
$ git status --porcelain | Measure-Object   # many pre-existing entries; nothing staged
STAGED: 0
$ docker inspect ariya-dev-postgres --format '{{range .Config.Env}}{{println .}}{{end}}' | Select-String POSTGRES
POSTGRES_USER=aria_user
POSTGRES_PASSWORD=aria_dev_local
POSTGRES_DB=aria_erp
```

The role is **`aria_user`**, not `postgres` (`FATAL: role "postgres" does not exist` was the first attempt's
error). Recorded because a later reader will otherwise copy a command that cannot work.

### A.2 `core_db` counts

```
auditlog_changes_notnull|0
auditlog_null_userId|371
auditlog_rows|1265
auditlog_tenanted|561
nullactor_tenanted|127
users|7
nullactor_tenanted_min|2026-10-26 10:50:21.849
nullactor_tenanted_max|2026-10-27 12:35:59.235
user|super-admin-user
user|approver-user-1
user|a3f1982f-7126-408c-a69f-fd6c1da7298d
user|cf1fd493-c749-4722-9b9a-eaa731a4def2
user|68b4968c-e7d3-4b89-a7df-e7f56ffe8942
user|4a257bf5-87e7-4a84-a878-5627798d3105
user|1e30dd04-8333-42a0-b8d2-c3f4412c6269
```

### A.3 `AuditOutbox` structure (identical in all four plane databases)

```
tenant_id | text                        | not null |
audit_id  | character varying(64)       | not null |
payload   | jsonb                       | not null |
attempts  | integer                     | not null | 0
next_at   | timestamp(6) with time zone | not null | CURRENT_TIMESTAMP
created_at| timestamp(6) with time zone | not null | CURRENT_TIMESTAMP
Indexes:
    "AuditOutbox_pkey" PRIMARY KEY, btree (id)
    "HrAuditOutbox_tenant_auditId_key" UNIQUE, btree (tenant_id, audit_id)
    "HrAuditOutbox_tenant_createdAt_idx" btree (tenant_id, created_at)
    "HrAuditOutbox_tenant_nextAt_idx" btree (tenant_id, next_at)
```

No `status`, no `reason`, no `last_error`, no `parked_at`, no `dead_lettered_at`.

### A.4 The nine rows

See §11 — the table there is the verbatim query result, one database at a time.

### A.5 Broker topology

```
name                        durable  messages  arguments
platform.audit.ingest       true     0         []
platform.revocation.ingest  true     0         []
platform.revocation.ingest.MOSTAFA-17008-sx78dz  false  0  [{"x-expires",120000}]

domain_events               topic    durable=true
```

`arguments=[]` on the audit queue is the measured proof that no dead-letter path exists (§2.3, §6.2-3c).

### A.6 The log pair

See §2.5. `logs/api-out-2.log`: 688 lines matching `AuditLog_userId_fkey`, 693 matching `stage:"relay.rejected"`;
the quoted pair is the last of each, at `time: 1793115609161`, `pid: 17008`.

### A.7 The source facts

Every `file:line` reference in §2.1-§2.6 was read from the working tree at the commit in A.1, with:

```powershell
Select-String -Path 'apps\api\src\...' -Pattern '<the fact>' | ForEach-Object { "$($_.LineNumber): $($_.Line.Trim())" }
```

Ranged `read_files` calls were unreliable on this host (they returned "outdated" content for unchanged files),
so line numbers in this document come from the numbered reads and from `Select-String` line numbers — both of
which agree with each other wherever a fact was checked twice.