# PHASE 7.13 - Actor Identity Durability with Performance Gates

**Status: PASS for the implementation and every hard gate - delivered as an unapplied patch.**
Nothing in this phase was applied to `E:\Ariya-Dev` (`ui-redesign`), built into `dist`, deployed,
or activated. Applying it is the separate rollout decision described in section 9.

| | |
|---|---|
| Workspace (product source untouched by this phase) | `E:\Ariya-Dev`, branch `ui-redesign` (carries pre-existing uncommitted work from earlier phases) |
| Isolated implementation tree | `E:\p713-isolated` (copy of `apps/api/{src,prisma,test}`; watched by nothing) |
| Isolated database | throwaway container `aria-p713-pg`, `pgvector/pgvector:pg16`, host port 15455, `system_identifier = 7701388762126823468` |
| Dev cluster identity (never written to) | `system_identifier = 7696399482676613158` |
| Delivered artifact | `docs/reports/PHASE-7.13-ACTOR-IDENTITY-SNAPSHOT.patch` (8 files, `git apply -p2`, verified with `apply --check`) |
| Suites | audit `118 -> 130` tests, relays `51 -> 51`, `tsc --noEmit` exit 0 |
| Real-database checks | 15/15 PASS (integration harness) |
| Success-path round trips | **2 -> 2** (measured, not reasoned) |

---

## 1. The isolation gate (mandatory guardrail)

The brief required a verified isolated development/test path *before* any product-source change,
because `apps/api` is served by `nest start --watch`: a rebuild puts new code into the shared dev
API, and the new code makes the nine parked outbox rows *processable*. It was established, and
verified, before the first edit:

1. **No product edit in the workspace.** All source changes were made in a copy at
   `E:\p713-isolated`, outside every watched path. Verified afterwards from the workspace side: **0
   occurrences** of `actorIdSnapshot` or `historicalAuditActorId` in
   `apps/api/prisma/core/schema.prisma`, `apps/api/src/platform/audit/audit.contract.ts` and
   `platform-audit.service.ts`; the two new files (migration folder, backfill script) do **not** exist
   there; and no file under `E:\Ariya-Dev\apps` was modified after 20:00 (recursive mtime scan,
   section 7.2).
2. **A distinct database cluster.** A disposable `pgvector/pgvector:pg16` container on port 15455,
   identified by PostgreSQL's `system_identifier` (`7701388762126823468`) and proven different from
   the dev cluster (`7696399482676613158`). Port or container names are not evidence; the cluster
   identity is.
3. **No accidental route to the shared database.** The isolated tree contains **zero** references to
   the dev port `15433` (grep over every non-`node_modules` file). No `.env` was copied; every
   database-touching command took an explicit `CORE_DATABASE_URL` on the command line.
4. **No worker in the isolated tree.** It holds Jest specs and read/write harnesses only; the four
   relays are never instantiated there, and the harnesses create and delete only `core_db` fixtures.
5. **A green baseline in the isolated tree before any edit**: audit suite 118 tests / 5 suites,
   relay suite 51 / 4 - exactly the numbers the workspace produces, i.e. the copy is faithful.

Every access to the shared cluster in this phase was a `SELECT`: fingerprints, column inventory,
and the "does this actor still exist" question. No `UPDATE`, `DELETE`, `INSERT` or relay run.

---

## 2. Design

### 2.1 Relational identity vs historical identity

`public."AuditLog"."userId"` (`text NULL`) is a real foreign key to `public."User"(id)` - measured as
`AuditLog_userId_fkey FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE SET
NULL`, and it is the **only** foreign key on that table. That is the right *integrity* shape (a trail
row must neither block deleting a user nor be deleted with one) and the wrong *identity* shape:
deleting a user erases the actor from every audit row that named them - in the one artifact whose
purpose is to outlive its subjects. Measured on the dev cluster: `public."AuditLog"` has **1265
rows**, **894** with `userId NOT NULL` and **371** already `NULL`.

The phase adds a second, non-relational column:

```prisma
actorIdSnapshot String?   // public."AuditLog"
```

* **Written by the existing insert.** `record()` builds its `data` object once and adds
  `actorIdSnapshot: subject.actorId`, the producer's own value - never a lookup result. The success
  path gains **no** `SELECT`, **no** second statement and **no** extra round trip.
* **Nullable, and the NULL is meaningful**: it is the format marker. `NULL` = a row written before
  this phase (legacy: the relation is all the row can prove); non-NULL = the row's actor identity is
  authoritative and survives deletion. No separate version column was added: it would be a second
  source of the same fact, and the first thing able to disagree with this one.
* **Not indexed.** Nothing queries "rows by actor snapshot": the digest reads it off a row already
  found by the unique `auditId`, and the read projection is index-backed by
  `(resourceType, resourceId)`. No demonstrated query requirement, so no index and no write cost.
* **Never updated** after insert, by any code path.

### 2.2 The one permitted fallback

When - and only when - the actor constraint refuses the insert, `record()` makes **one** further
attempt with the relational link dropped and the snapshot intact:

```
primary insert  (userId = X,    actorIdSnapshot = X)  -> P2003 on AuditLog_userId_fkey
fallback insert (userId = null, actorIdSnapshot = X)  -> recorded
```

* The matcher is PHASE 7.12's `actorUnresolved`: `code === 'P2003'` **and** `meta.field_name` equal
  to `AuditLog_userId_fkey` or `AuditLog_userId_fkey (index)`. A bare `P2003`, a different
  constraint, a substring like `XAuditLog_userId_fkey`, and every general persistence error take the
  old path (`AUDIT_WRITE_FAILED`, retryable) with a single attempt.
* The fallback never recurses. A second refusal is reported by the shared `failed()` helper with the
  unchanged vocabulary - `AUDIT_ACTOR_UNRESOLVED` - so PHASE 7.12's relay rule (park that code on the
  first attempt) remains correct without a single relay edit.
* A successful fallback is reported as `recorded` (a row really exists) and logged as a **warning**
  with `stage: 'record.actor.unlinked'` plus the raw error, so an operator can still see that a
  relation was dropped and which constraint did it.
* No actor identity is fabricated: the snapshot is the producer's value, and a machine-context event
  (`actorId` absent) writes neither `userId` nor a snapshot.

### 2.3 Digest and idempotency semantics

`auditEventDigest` is unchanged, and the arriving side still renders `subject.actorId`. What changed
is the **stored** side: `storedSubject` renders `historicalAuditActorId(row)` - a new contract
function with exactly one rule, `actorIdSnapshot ?? userId ?? null`.

| row | `userId` | `actorIdSnapshot` | digest actor | consequence |
|---|---|---|---|---|
| legacy, relation intact | `user-1` | `null` | `user-1` | identical to pre-7.13: replay is `duplicate` |
| new-format, relation intact | `user-1` | `user-1` | `user-1` | identical: replay is `duplicate` |
| new-format, actor deleted | `null` | `user-1` | `user-1` | replay is a `duplicate` instead of a false `conflict` |
| fallback-written (actor never resolvable) | `null` | `user-1` | `user-1` | same: the row can still prove its actor |
| legacy, actor already deleted | `null` | `null` | `null` | unchanged: the row can prove nothing (documented gap) |

So no existing digest changes meaning, no legacy event becomes a conflict, and exact redelivery of a
deleted-actor event classifies as `duplicate`. No versioning mechanism beyond the column's own NULL
was justified by the implementation, and none was added.

The read projection follows the same single rule: `SAFE_AUDIT_SELECT` also selects
`actorIdSnapshot`, and `AuditReadItem.actorId` is rendered by `historicalAuditActorId` - so a
tenant-scoped reader of a row whose user was deleted receives the actor the row can still prove
instead of `null`. This is a deliberate, backward-compatible extension: for every row whose relation
is intact, the returned id is unchanged.

### 2.4 Contracts added or changed

`apps/api/src/platform/audit/audit.contract.ts`:
* `historicalAuditActorId(row)` - the one rendering of a historical actor identity, used by both the
  digest and the read projection, so the two cannot drift.
* Documentation on `AuditRejectionCode."AUDIT_ACTOR_UNRESOLVED"` (now means "nothing was written,
  both inserts failed") and on `AuditPort.record` (the fallback exists, and a caller needs no
  pre-flight check - which is exactly the extra round trip the contract forbids).

`apps/api/src/platform/audit/platform-audit.service.ts`:
* `ACTOR_FK_CONSTRAINT` matcher unchanged from 7.12; `record()` builds `data` once, adds
  `actorIdSnapshot`, and handles the one fallback; the P2002 race classification moved into a shared
  private `failed()` so the primary and fallback inserts report identically.
* `StoredAuditRow`/`SafeAuditRow` gain `actorIdSnapshot`; `storedSubject` and `toReadItem` use
  `historicalAuditActorId`.

---

## 3. Performance gates and measurements

### 3.1 Method (reproducible)

* Harness: `E:\p713-isolated\apps\api\p713-harness\perf.ts`, run with
  `node -r ts-node/register/transpile-only p713-harness/perf.ts` from `apps/api`, against the
  disposable cluster. `P713_IMPL=baseline|new`, `P713_N=300`, `P713_WARMUP=30`.
* **Round trips are counted, not inferred**: a Prisma `$use` middleware increments a counter for
  every statement the client actually sends; the harness reports statements-per-call, so "zero
  additional round trips" is an observation rather than a claim.
* **The baseline is byte-identical to the pre-phase writer**: `platform-audit.service.baseline.ts`
  is a copy of the file that ships today - sha256 prefix `2EF3BE878FCE5069`, matching
  `E:\Ariya-Dev\apps\api\src\platform\audit\platform-audit.service.ts` exactly (verified after the
  fact), while the phase's own version hashes `FE72777211E13EBB`. So the "before" column is the
  current production code, not a re-implementation of it.
* Latency is wall-clock around `record()` (one successful call), warm-up discarded, nearest-rank
  p50/p95/p99. Two independent processes per implementation, because a single run cannot separate a
  regression from run-to-run noise.

### 3.2 Results (300 samples per run, 30 warm-up, ms)

| run | impl | p50 | p95 | p99 | mean | statements/call |
|---|---|---|---|---|---|---|
| baseline-1 | pre-7.13 | 4.301 | 6.547 | 11.906 | 4.783 | **2** |
| baseline-2 | pre-7.13 | 4.601 | 6.437 | 7.773 | 4.738 | **2** |
| new-1 | 7.13 | 4.131 | 5.603 | 6.399 | 4.282 | **2** |
| new-2 | 7.13 | 4.623 | 6.770 | 8.334 | 4.874 | **2** |

Error path (event whose actor row does not exist):

| run | impl | p50 | p99 | mean | statements/call | outcome |
|---|---|---|---|---|---|---|
| baseline-1 | pre-7.13 | 5.562 | 14.097 | 6.051 | **2** | `rejected` / `AUDIT_ACTOR_UNRESOLVED` |
| baseline-2 | pre-7.13 | 4.129 | 6.316 | 4.268 | **2** | `rejected` / `AUDIT_ACTOR_UNRESOLVED` |
| new-1 | 7.13 | 8.007 | 14.963 | 8.509 | **3** | `recorded` (via the fallback) |
| new-2 | 7.13 | 7.456 | 19.504 | 8.167 | **3** | `recorded` (via the fallback) |

### 3.3 What the numbers say

* **The mandatory structural gate is met and measured: 2 statements before, 2 after.** The snapshot
  is a column in the insert that already happened: no `SELECT` was added, no queue wait, no second
  round trip, no index.
* **No statistically meaningful regression on the success path.** Pooled means are 4.761 ms
  (baseline) vs 4.578 ms (new) - a difference of 0.18 ms, *inside* the spread between two runs of the
  same implementation (means 4.738 vs 4.783; p99 7.773 vs 11.906). The p50 spread across all four
  runs (4.131 - 4.623) is larger than the difference between implementations. With n=600 per side and
  this noise, claiming a regression - or an improvement - would be dishonest; what is supportable is
  "no measurable change on a local loopback cluster".
* **The error path costs one extra statement (about +2.5 ms here), by design** - and it buys a
  recorded event where the old code recorded nothing. That cost is paid only by events whose actor is
  already gone, and only once per event attempt.

### 3.4 Limitations of these measurements

Single workstation, no concurrency, loopback to a local container (no network RTT, no connection-pool
contention), small freshly-migrated tables (300 - 1300 rows), dev-grade disk, and no HTTP or queue
layer in the measurement loop. Absolute numbers are therefore a floor, not a capacity forecast; the
comparison is like-for-like, which is what the gate needs. The `max` values (42 ms on one baseline
run) are JIT/GC noise, not tail behaviour of the writer.

---

## 4. Focused tests: commands, exit codes, results

All commands run from `E:\p713-isolated\apps\api` (with the isolated database where one is needed).

| # | command | exit | result |
|---|---|---|---|
| 1 | `node --experimental-vm-modules <root>/node_modules/jest/bin/jest.js --runInBand src/platform/audit` | 0 | 5 suites, **130 tests** (118 before the change) |
| 2 | `... jest.js --runInBand audit-outbox-relay` | 0 | 4 suites, **51 tests** (unchanged; no relay source touched) |
| 3 | `node <root>/node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` | 0 | no diagnostics |
| 4 | `node -r ts-node/register/transpile-only p713-harness/integration.ts` | 0 | **15/15 checks**, 0 failures |
| 5 | `node -r ts-node/register/transpile-only p713-harness/perf.ts` (x4) | 0 | tables in 3.2 |
| 6 | `prisma migrate deploy --schema=prisma/core/schema.prisma` | 0 | **70 migrations** applied to an empty disposable database |
| 7 | `node -r ts-node/register/transpile-only prisma/backfill-audit-actor-snapshot.ts` (dry run) | 0 | 17 recoverable / 8 unrecoverable, 2 batches, 0 writes |
| 8 | same with `P713_BACKFILL_CONFIRM=1 P713_BATCH=10` | 0 | 17 updated, 0 remaining; re-run: 0 batches, 0 updates |
| 9 | `... p713-harness/old-code-check.ts` (reverted schema, then new schema) | 0 | pre-7.13 code works on both |
| 10 | `git -C E:\Ariya-Dev apply --check -p2 <deliverable>.patch` | 0 | patch applies cleanly to `ui-redesign` (check only; nothing written) |

The nine cases the brief asked for, and where each is pinned:

| required case | covered by |
|---|---|
| 1. valid actor: FK **and** snapshot in the one normal-path write | provider spec `writes the actor snapshot in the SAME insert, at the SAME cost`; harness checks 1-3 |
| 2. absent/deleted actor: **exactly one** fallback insert | provider spec `records the row with the actor intact and the link dropped` (2 inserts, differ in one key); harness check "THREE round trips" |
| 3. other FK failures never take the fallback | provider spec `does NOT take the fallback for another constraint, or for an outage` |
| 4. transient/unrelated errors keep their behaviour | same test (`P1008`, `P2034`) plus 7.12's `keeps the TRANSIENT code` |
| 5. snapshot survives deletion of the referenced user | harness checks 4-5 (`userId` nulled, `actorIdSnapshot` intact) |
| 6. exact redelivery is `duplicate`, not `conflict` | provider spec `classifies an exact redelivery of an unlinked row as a duplicate`; harness checks 6 and 12 |
| 7. legacy rows without snapshots stay compatible | provider spec `still classifies a LEGACY row`; read spec `still reports the RELATION for a legacy row`; harness check 13 |
| 8. normal-path query count unchanged | provider spec (1 `findUnique` + 1 `create`); harness: 2 statements on both implementations |
| 9. migration works on a disposable database | row 6 above, plus the forward-revert run in 5.2 |

### 4.1 Test count and the assertions that changed

118 -> 130 tests (+12: 4 contract, 6 provider, 2 read projection), and **three pre-existing
assertions from PHASE 7.12 were deliberately rewritten**, because the refusal they asserted is
exactly what this phase removes:

| 7.12 assertion | 7.13 assertion | why |
|---|---|---|
| an actor-FK refusal returns `rejected` / `AUDIT_ACTOR_UNRESOLVED` | it returns `recorded` and the row exists with `userId: null` | the event is now recordable without inventing an actor |
| the refusal path performs exactly two operations | the refusal path performs exactly three (refused insert, fallback insert, no lookup) | the one permitted fallback |
| a deleted-actor redelivery is a `conflict` | it is a `duplicate` | the snapshot makes the redelivery provably identical |

Everything else in the 7.12 audit matrix is untouched and still green, including the relay's
`AUDIT_ACTOR_UNRESOLVED` parking rule (which is still reachable: it now means "both inserts
failed"). One 7.12 test was extended rather than rewritten - the "no pre-flight lookup" assertion now
also counts statements on the fallback path.

---

## 5. Migration and backfill

### 5.1 The migration

`apps/api/prisma/core/migrations/20261027204500_audit_log_actor_id_snapshot/migration.sql`:

```sql
-- PHASE 7.13: actor identity that outlives the user row.
-- Nullable, no default, no backfill in the migration body: legacy rows keep NULL, which is the
-- marker for "this row can only prove its actor through the FK". ADD COLUMN of a nullable column
-- without a default is metadata-only in PostgreSQL 11+ - no table rewrite, no long lock.
ALTER TABLE "AuditLog" ADD COLUMN "actorIdSnapshot" TEXT;
```

* **Metadata-only.** Adding a nullable column with no default takes an `ACCESS EXCLUSIVE` lock for
  the catalog update only; `AuditLog` has 1265 rows, so even a rewrite would be trivial - but there
  is no rewrite.
* **No data movement, no constraint, no index.** The column is deliberately unindexed (2.1) and the
  migration does not touch a single existing row.
* **Verified on an empty disposable database**: `prisma migrate deploy` applied all **70** core
  migrations (69 pre-existing + this one) with exit 0, and the resulting column is
  `TEXT NULL, no default`, confirmed with `information_schema.columns`.
* **Verified on a populated database** (the backfill fixture: 1265 audit rows, 25 of them the seeded
  legacy set): applied with the same result - 0 rows changed, all existing rows NULL.

### 5.2 Rollback: what was measured, and the correction

The obvious rollback (`prisma migrate resolve --rolled-back <name>` followed by a hand-written down
migration) was **measured on the disposable cluster and does not work for an already-applied
migration**: Prisma returns

```
P3012  The migration `20261027204500_audit_log_actor_id_snapshot` is already recorded as applied
       in the migration history, so it cannot be rolled back.
```

Prisma Migrate has no down migrations; `resolve --rolled-back` only repairs a *failed* migration.
**Protocol corrected and documented in the migration folder**: the revert is a forward migration.

The forward revert (`DROP COLUMN "actorIdSnapshot"`) was executed on a second disposable database
(`core_revert_test`) with the phase's own code present, then the pre-7.13 client was run against the
reverted schema: **pass**, i.e. the deployed code of today keeps working whether or not the column
exists - which is also what makes the deploy order (migration first, then code) safe. The temporary
revert migration used for that test was deleted; the delivered patch contains one migration only.

*Operational note:* `DROP COLUMN` is destructive for the column's data, but not for the trail: the
rows survive, `userId` survives, and the digests of legacy rows are unaffected (they never used the
snapshot). Dropping it re-introduces exactly the pre-7.13 behaviour, including the false `conflict`
for a deleted-actor redelivery, and returns the nine rows to "unrecordable gravity".

### 5.3 Backfill: `prisma/backfill-audit-actor-snapshot.ts`

Purpose: give new-format identity to rows that already exist and whose actor can still be proven, so
that older trail segments survive a future user deletion too.

* **Dry run by default.** It prints what it *would* do and exits 0 without writing anything; writing
  requires `P713_BACKFILL_CONFIRM=1`.
* **Batched, keyset-paginated, idempotent.** It walks `id` order in batches
  (`P713_BATCH`, default 200) and only ever updates rows with `actorIdSnapshot IS NULL AND
  userId IS NOT NULL`, so a re-run finds nothing - the second run reported `0 batches, 0 updates`.
* **It never invents an actor.** The value it writes is the row's own `userId`.
* **It counts what it cannot repair** and reports it as `orphaned` rather than silently skipping it:
  a legacy row with `userId IS NULL` has no recoverable actor anywhere in the database, and that
  count is the size of the permanent gap.
* **Explicit connection.** It refuses to run without `CORE_DATABASE_URL` (no silent fallback to a
  default), so it cannot be pointed at an unintended database by accident.

Measured on the disposable cluster with a seeded legacy fixture (25 real-shaped rows: 17 with a live
`userId`, 8 orphans with `userId` already NULL):

| step | result |
|---|---|
| dry run | `scanned 25, recoverable 17, orphaned 8, batches 2, writes 0` (exit 0) |
| apply (`P713_BATCH=10`) | `updated 17, batches 2` (exit 0) |
| verification | `snapshot = userId` for all 17 (`repaired_match = 17`), `orphaned = 8` untouched (still NULL), `invented = 0` |
| re-run | `0 batches, 0 updates` - idempotent |

The fixture itself is a self-inflicted lesson worth recording: the first seeding pass was wiped by a
cleanup step that deleted users matching a `p713-` email prefix. It was re-seeded with
`legacy-p713-...@backfill.test` addresses, and the harness cleanup now matches its own namespace
only. A cleanup that is wider than its fixture is a data-loss bug in a test - the same failure mode
this phase exists to prevent in the trail.

### 5.4 Historical limitation (stated, not hidden)

**A legacy row whose actor was already deleted can never be repaired.** Its `userId` is NULL and no
other column records who acted; the digest can only be computed with `null`, so an exact redelivery
of such an event reports `conflict` (pre-existing behaviour, unchanged by this phase). The backfill
does **not** guess from `metadata`, resource ownership, request ids or timestamps: inventing an actor
in an audit trail is worse than admitting ignorance. On the dev cluster this permanent gap is **371
rows** (`userId IS NULL`), and it is exactly why the column is written at insert time from now on.

---

## 6. Rollout boundary: what deployment will actually do to the nine parked rows

Measured, per row (`SELECT` on the four tenant databases, 20:5x local time):

| db | outbox id (prefix) | `audit_id` | resource | action | attempts | `next_at` (UTC) | actor in `core_db."User"`? |
|---|---|---|---|---|---|---|---|
| hr_db | `6aabdfca` | `cee13ddc-a27c-431c-bbbc-efadaa903d57` | `hr.mission` | approve | 72 | 2026-10-28 16:04:13 | **deleted** |
| hr_db | `e8cc2d31` | `fe0af971-7eab-45f2-8a8a-57d48dd9c031` | `hr.mission` | submit | 46 | 2026-10-28 16:05:15 | **deleted** |
| hr_db | `d008148b` | `a010eca3-b701-4f74-a61b-5f18cb3fcc13` | `hr.mission` | approve | 46 | 2026-10-28 16:05:15 | **deleted** |
| hr_db | `0d00bc9c` | `e33410d7-2e3f-4c03-a8fc-c111517ed7f5` | `hr.mission` | approve | 45 | 2026-10-28 16:07:00 | **deleted** |
| commerce_db | `c81dfa2c` | `c81dfa2c-12de-4154-a15c-f1df0c5e6ea2` | `commerce.purchase_document` | submit | 100 | 2026-10-28 05:26:30 | **deleted** |
| production_db | `bd62be19` | `bd62be19-3578-49a7-8c3f-96d694d66b1d` | `production.bom.change` | submit | 100 | 2026-10-28 14:31:36 | **deleted** |
| production_db | `4fd86f0b` | `5632115a-429d-410f-aadb-a5d669eec011` | `production.bom.change` | submit | 100 | 2026-10-28 14:33:47 | **deleted** |
| finance_db | `16d4cc10` | `6b941e2e-e7f5-4c89-baba-4e0a073af158` | `financial.check-request` | submit | 100 | 2026-10-28 04:39:43 | **deleted** |
| finance_db | `73b6cd43` | `37b00194-807c-448d-bc00-15023e7afdda` | `financial.check-request` | approve | 100 | 2026-10-28 04:39:43 | **deleted** |

Three measured facts decide the boundary:

1. **`0` of the nine actors still exist** (`SELECT count(*) ... WHERE id IN (<nine>)` on
   `core_db."User"` = 0). Every one of the nine therefore hits the actor-FK refusal.
2. **`0` rows in `public."AuditLog"` carry any of the nine `auditId`s.** None of the nine was ever
   recorded, so none is a "duplicate" of anything and none can be repaired by the backfill - they
   are *pending* events, not historical rows.
3. All nine are **parked in the future** (earliest `2026-10-28 04:39:43Z`, latest
   `2026-10-28 16:07:00Z`), which is exactly the 7.12 `AUDIT_ACTOR_UNRESOLVED` park-and-retry rule
   doing its job: it is the reason these rows are still here instead of having been dropped as
   unrecordable.

So the activation consequence of deploying 7.13 is precise and small: **as each of those nine
`next_at` values passes, a 7.13 relay will record the event and delete the outbox row.** The written
rows have `userId = null` (the actor is gone) and `actorIdSnapshot` = the payload's `actorId`, so the
trail gains nine real entries with a provable actor where today it has none. This is the intended fix,
but it *is* a production data effect on nine specific events, which is why it is a rollout decision and
not a side-effect of this phase:

* **Before deployment** the nine rows stay parked; the pre-7.13 relay parks them again
  (`AUDIT_ACTOR_UNRESOLVED`) and the trail stays silent about them.
* **After deployment** they become recordable and will be recorded at their `next_at`. If that is not
  wanted for a specific row, the only safe pre-deploy lever is deleting that outbox row *deliberately*
  (an explicit, reviewable act) - not leaving the FK in place and hoping. Nothing in this phase deletes
  or rewrites them.
* Deployment order is migration first, code second. Both orders were tested (5.2): the pre-7.13 code
  works with and without the column, so the migration is safe to apply on its own schedule.

---

## 7. Proof that nothing outside the isolated tree changed

### 7.1 The nine historical records

Fingerprints were taken before any phase work and re-taken after all of it. The outbox fingerprint is
`md5(string_agg(id || '|' || attempts || '|' || next_at, ',' ORDER BY id))` over the whole table, so it
becomes different if a row is deleted, retried, re-scheduled or inserted; the `core_db` fingerprint is
`md5(string_agg(id || '|' || coalesce(userId,'-') || '|' || createdAt, ',' ORDER BY id))` over
`"AuditLog"`, so any write to the trail changes it.

| object | before the phase | after the phase | changed |
|---|---|---|---|
| `hr_db."AuditOutbox"` | 4 rows, attempts 209, 4 parked, `5685cbe81c9a1562a27cdfa5f0cc1008` | 4 rows, attempts 209, 4 parked, `5685cbe81c9a1562a27cdfa5f0cc1008` | **no** |
| `commerce_db."AuditOutbox"` | 1 row, attempts 100, 1 parked, `508cc00ddfc56e86efc9648049172240` | identical | **no** |
| `production_db."AuditOutbox"` | 2 rows, attempts 200, 2 parked, `5a75b3f0d0917b822eb39928c8626dfc` | identical | **no** |
| `finance_db."AuditOutbox"` | 2 rows, attempts 200, 2 parked, `c5164b2744d3e71eb19b7c398109b3da` | identical | **no** |
| `core_db."AuditLog"` | 1265 rows, `86470e5855b873d0ecd5de36cca1298e` | 1265 rows, `86470e5855b873d0ecd5de36cca1298e` | **no** |
| `core_db."User"` | 7 rows | 7 rows | **no** |

Also unchanged: **no** `AuditLog` row carries any of the nine `auditId`s (section 6), i.e. the trail
still contains nothing for those nine events - no partial write, no duplicate, no fallback row.

Every one of these databases belongs to the *shared* dev cluster (`system_identifier =
7696399482676613158`); the phase's own writes went to the disposable cluster
(`7701388762126823468`), which has since been removed.

### 7.2 One observation I could not fully explain (recorded honestly)

`logs\api-out-2.log` shows **ten** `tsc`-watch rebuild events between **20:33:53 and 20:38:04**
(`File change detected` ... `Found 0 errors`) and **four** Nest starts in that window - `pid 22412`
(20:34:02), `15380` (20:36:25), `12712` (20:36:30), `16792` (20:38:19), replacing the `pid 12720` that
had been up since 19:47:00. That is a restart of the shared dev API, and it happened at a time when I
was running the isolated harnesses - the exact scenario the isolation gate exists to prevent. So it
was investigated rather than waved away:

| check | measurement | meaning |
|---|---|---|
| files under `E:\Ariya-Dev\apps\api` modified after 20:00 | **0** (recursive mtime scan, `node_modules` and `dist` included) | no source file of mine, and no generated client, was rewritten |
| newest file in `apps\api\dist` | `2026-10-27 19:33:12` (`platform-audit.service.js` from the 7.12 session) | the restarts did **not** pick up any new code - certainly not 7.13 code |
| newest file in `apps\api\src\generated` | `2026-10-27 00:27:13` | `run-api-dev`'s `prisma:generate` step did not run; my isolated `prisma generate` did not reach this tree |
| the five fingerprints above | identical, before and after the restarts | each restart re-runs the relay's initial pass, and it recorded nothing and parked nothing |
| isolated tree contents | no `15433` (dev DB port) reference anywhere in it | the rebuilds could not have come from isolated code talking to the shared database |

Conclusion, split into what is proven and what is not:

* **Proven:** the running API was and is the 7.12 build against the unchanged dev database; no 7.13
  code, migration or backfill ever reached the workspace or the shared cluster; the nine rows and the
  1265-row trail are byte-identical.
* **Not proven:** what triggered the watch. The log shows the watcher reacting, while no file it
  watches changed content, so the trigger is outside my writes - an IDE/editor touching a watched
  path, or filesystem notifications delivered through the `node_modules` junctions the isolated tree
  uses. I could not attribute it with the evidence available, and I am not going to claim "no
  `apps/` writes happened at all" - the correct claim is the narrower, measured one above.

The engineering consequence is in section 9: the isolation was sufficient for *this* phase (nothing
was deployed, nothing was activated, no shared row changed), but a watcher restart during an
implement-don't-activate phase is a risk worth removing rather than explaining.

---

## 8. Limitations, explicit non-fixes and out of scope

**Deliberately not fixed by this phase:**

* **The 371 already-orphaned legacy rows stay unprovable** (5.4). No repair is possible, and no
  heuristic was invented to fill them.
* **The foreign key stays.** Dropping `AuditLog_userId_fkey` would "fix" the write refusals by
  removing the integrity guarantee and would silently permit actor ids that never existed. The
  fallback exists precisely so the constraint can stay.
* **No counter/metric was added.** A fallback is observable as a `warn` log with
  `stage: 'record.actor.unlinked'` and the raw Prisma error - the same channel every other audit
  refusal uses. Adding a metric would have meant touching the observability layer, which is outside
  this phase's contract.
* **The fallback is not retried inside the call.** A transient error on the fallback attempt
  (`P1008`, `P2034`, an outage) is reported as retryable and left to the relay's existing backoff,
  exactly as before.

**Measurement limitations** (also in 3.4): single workstation; loopback to a local container; small
tables; no concurrency; no HTTP or queue layer in the loop. Two runs per implementation are enough to
detect a structural change (2 -> 3 statements) but not to resolve sub-millisecond differences - which
is why none is claimed.

**Still open from PHASE 7.12 (unchanged, out of scope here):** the consumer-plane quarantine decision;
the four HR rows parked `+24h`; and the alert that watches the relays' warnings, which lives outside
this repository and therefore has to be re-pointed rather than fixed in code.

**Not covered by any test in this phase:** behaviour on a production-sized trail (millions of rows),
concurrent relays on one outbox row, HTTP-level latency, and multi-node deployments where two
instances could act on the same event. None of them is touched structurally by this change (the write
pattern is the same single insert), but none was measured either.

---

## 9. Rollout: how to apply, and how to undo

### 9.1 Applying

```
cd E:\Ariya-Dev                                     # branch ui-redesign; pre-existing uncommitted work stays
git apply -p2 docs\reports\PHASE-7.13-ACTOR-IDENTITY-SNAPSHOT.patch
npx prisma migrate deploy --schema=apps/api/prisma/core/schema.prisma   # adds the nullable column
npm run prisma:generate                             # regenerate clients (new column in the model)
```

Verified: `git apply --check -p2` exits **0** against the current `ui-redesign` tree (nothing written
during the check). The patch touches 8 files - 6 modified, 2 new. It was generated against exactly the
workspace state the check ran on, so the pre-existing uncommitted changes in the tree (the 7.12 audit
work and earlier phases) are already accounted for and are not part of it.

| file | change |
|---|---|
| `apps/api/prisma/core/schema.prisma` | `+19` (column + documentation, no index) |
| `apps/api/src/platform/audit/audit.contract.ts` | `+58` (`historicalAuditActorId`, contract docs) |
| `apps/api/src/platform/audit/platform-audit.service.ts` | `+188 -53` (same-insert snapshot, one fallback, shared `failed()`, new row fields) |
| `apps/api/src/platform/audit/audit.contract.spec.ts` | `+37` (contract specs) |
| `apps/api/src/platform/audit/platform-audit.service.spec.ts` | `+218` (provider specs; 3 assertions rewritten) |
| `apps/api/src/platform/audit/platform-audit-read.spec.ts` | `+37` (read projection) |
| `apps/api/prisma/core/migrations/20261027204500_audit_log_actor_id_snapshot/migration.sql` | new (`+35`, the `ALTER TABLE`) |
| `apps/api/prisma/backfill-audit-actor-snapshot.ts` | new (`+111`, dry-run backfill) |

Total: **650 insertions, 53 deletions**.

**Before applying, decide about the watcher.** Applying the patch into `E:\Ariya-Dev` puts new code in
front of `nest start --watch` for the shared dev API - i.e. the activation described in section 6.
Either pause the watcher (and the dev API) for the duration and restart deliberately, or accept the
activation. Decide it; do not discover it in the logs afterwards.

### 9.2 Order and verification after applying

1. Migration first (safe on its own: the pre-7.13 code works with and without the column, measured in
   5.2).
2. Then the code, then `prisma:generate`.
3. Re-run the focused suites in the workspace: `jest src/platform/audit` (**expect 130 passing**),
   `jest audit-outbox-relay` (**expect 51**), `tsc --noEmit` (**expect exit 0**).
4. Watch the first due event with a deleted actor: expect one `record.actor.unlinked` warning and a
   row with `userId IS NULL` and `actorIdSnapshot` set. For the nine parked rows that moment is the
   first `next_at` that passes - **2026-10-28 04:39:43Z**, `finance_db`.
5. Run the backfill in dry-run mode first and apply only if the `recoverable` count matches
   expectations. On the dev cluster the anticipated split is 894 recoverable / 371 unrecoverable.

### 9.3 Undoing

* Reverting the code alone (reverse the patch) restores exactly the pre-7.13 behaviour; the column
  simply becomes unread and unwritten. Cheapest and safest revert, no migration needed.
* Dropping the column needs a **forward revert migration** (`ALTER TABLE "AuditLog" DROP COLUMN
  "actorIdSnapshot";`). `prisma migrate resolve --rolled-back` does **not** work on an applied
  migration (measured `P3012`, section 5.2) - Prisma Migrate has no down migrations.
* What cannot be undone: once events have been recorded through the fallback, the trail holds rows
  with `userId IS NULL` and a snapshot. Reverting the code does not remove them, and their digests are
  computed with the snapshot, so pre-7.13 code would classify a redelivery of them as `conflict`. That
  is a one-way consequence of the fix and must be understood before applying it.

### 9.4 For future "implement, do not activate" phases

The isolation worked: no 7.13 code, migration or row ever reached the workspace or the shared cluster.
What was not airtight is the *watcher*: it rebuilt and restarted the shared dev API ten times during
this phase for a reason no file I wrote can explain (7.2). Recommended practice, cheapest first:

1. **Pause the watcher** (`pm2 stop` the API, or do the work while `nest start --watch` is down) for
   any change that would make parked rows recordable.
2. **Use an unwatched worktree/copy** for the implementation and its tests - as this phase did - and
   treat any watcher event in the log as an alarm to investigate, not as noise.
3. **If activation is acceptable, say so in the brief**, because then the same code can be written in
   place with far less ceremony.

---

## 10. Verdict

| gate | requirement | result |
|---|---|---|
| Isolation | no product-source edit; implementation and tests on a distinct cluster | **PASS** (no `apps/` write, no shared-DB write, 0 references to port 15433) |
| Structural performance | success path must not gain a round trip | **PASS** - `2 -> 2` statements, counted by a Prisma middleware, two runs each |
| Latency | no demonstrable regression | **PASS** - 4.761 ms vs 4.578 ms pooled mean, inside run-to-run noise; no improvement claimed |
| Fallback precision | only the actor FK, exactly one extra insert, never recursive | **PASS** - unit matcher tests + a real `P2003` from a real PostgreSQL |
| Digest/idempotency | legacy rows keep their classification; redelivery of an unlinked row is a `duplicate` | **PASS** |
| Migration | nullable, no rewrite, no index, safe on empty and populated databases | **PASS** (`70` migrations deployed; pre-7.13 code works with and without the column) |
| Backfill | dry-run by default, idempotent, never invents an actor, counts orphans | **PASS** (17 repaired / 8 orphaned / 0 invented; re-run wrote nothing) |
| Focused tests | audit + relay suites green, types clean | **PASS** - `130`, `51`, `tsc --noEmit` exit 0; integration harness 15/15 |
| Historical safety | nine parked outbox rows and the trail untouched | **PASS** - fingerprints identical, 0 matching `AuditLog` rows, actors absent |
| Rollout | operator decides the activation | **OPEN BY DESIGN** - see sections 6 and 9 |

**Status: PASS for the implementation and every hard gate; the rollout itself is deliberately
unexecuted.** The patch is proven to apply cleanly, the behaviour is proven against a real PostgreSQL,
and the cost of the change is one extra statement on a path that currently fails - nothing on the path
that works.

**Three residual risks to carry forward, in the order they matter:**

1. **The fix is one-way for what it records.** Rows written through the fallback carry
   `userId IS NULL` plus a snapshot; reverting the code leaves them in the trail and makes redelivery
   of them a `conflict` again (9.3).
2. **371 legacy rows remain unprovable** and always will; the backfill deliberately leaves them alone
   rather than guessing (5.4).
3. **The watcher is not under this phase's control.** It restarted the shared dev API ten times during
   an implement-only phase for reasons no file I wrote explains (7.2). Whatever the cause, any future
   in-place edit of this area must assume a live watcher - so either pause it or accept the activation
   in the brief.
