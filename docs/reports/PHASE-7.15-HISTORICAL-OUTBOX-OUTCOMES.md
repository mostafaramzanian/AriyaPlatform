# PHASE 7.15 — HISTORICAL OUTBOX OUTCOME COLLECTION (Development)

**Scope:** determine the final outcome of the nine historical outbox events after the PHASE 7.14
controlled rollout, on the Development workspace (`E:\Ariya-Dev`, branch `ui-redesign`) against the
verified Development cluster (`ariya-dev-postgres`, published on **15433**). This is a bounded,
**read-only** observation phase: no product code was touched, no service was restarted, no test suite
and no migration was re-run, and **no row was created, modified, deleted, acknowledged, replayed or
rescheduled**.

**Status: COLLECTED — 9 of 9 `SUCCESS` (section 12).** The scheduled collection run reported at
**2026-10-28 16:16:05Z – 16:17:55Z**: every one of the nine has exactly **one** durable
`core_db."AuditLog"` row carrying `userId = NULL` and an `actorIdSnapshot` byte-equal to its own outbox
payload's `actorId`, all four tenant outboxes are at **0** rows, and the relay logged exactly one
`record.actor.unlinked` per event with **no** rejection, conflict, unresolved-actor or retry line after
it. 0 pending, 0 failed. Two timing facts belong with that result and are disclosed in section 12.6: the
nine were actually recorded at **2026-10-27 23:25:44Z** — *before* their original `next_at` — because
PHASE 7.15A advanced **only** `next_at` of these nine rows with explicit operator authorization; and the
scheduled due instants of 2026-10-28 04:39:43–16:07:00Z therefore passed with the outbox already empty
and no relay line at all, which is the expected consequence rather than a missed observation.

This file records two states in order. Sections 2–8 are the **pre-flight** of 2026-10-27 18:21:57Z, when
all nine were correctly `PENDING BY SCHEDULE`; that finding is **superseded, not contradicted**, by the
collection of sections 11–12. The actor-identity defect is now **closed at the data level** for these
nine historical events (section 12.8), on measurements taken 17 h after they were written.

---

## 0. Guardrails, as executed

| guardrail | how it was honoured |
|---|---|
| work only in `E:\Ariya-Dev` on `ui-redesign` | every read above is a `docs/reports`-scoped write or a query against 15433 |
| never access `E:\ERP` / Production / unrelated databases | only `ariya-dev-postgres` (15433) was queried; the `aria-erp-*` stack is on its own compose network |
| preserve all WIP, no staging/commit/push/stash/reset/checkout | no `git` state-changing command was issued in this phase |
| do not manipulate the nine | read-only `SELECT`s only; no `UPDATE`, `DELETE`, `RETURNING`, `FOR UPDATE` or trigger |
| do not create probe events or users | no `INSERT` of any kind |
| do not restart or reconfigure any service | pm2 read via `describe` only; the API was not stopped or restarted |
| read-only queries on the verified cluster | `psql -X -A -t -c` / piped SQL files with `ON_ERROR_STOP=1` |
| never expose secrets or tokens | no connection string, password or token appears in this report |
| do not change the 7.8 acceptance matrix | untouched (section 9) |

---

## 1. Verified observation context

**Clock — read from both sides, because due-ness is decided by the host, not by Postgres.**
The relay services build their cut-off with `const now = new Date()` and query
`where: { nextAt: { lte: now } }` (`apps/api/src/modules/*/*-audit-outbox-relay.service.ts`, and the
same shape in `apps/api/src/common/audit-dispatcher.service.ts`). So the authority for "is it due" is
the **API host clock**; the database's `now()` is what this report uses to record the instant
independently. Measured: host `2026-10-27 18:23:13Z` vs database `2026-10-27 18:23:14.111Z` in
commands issued about one second apart — **no material skew**, and both agree the observation window
is 2026-10-27 18:21:26Z → 18:23:14Z.

| item | value | source |
|---|---|---|
| observation instant (used for `due_in` below) | **2026-10-27 18:21:57Z** (21:51:57 local, Iran Standard Time) | derived from `min(next_at) - due_in` |
| database server | `core_db` via `ariya-dev-postgres`, PostgreSQL **16.15** (Debian), data dir `/var/lib/postgresql/data`, server tz **Etc/UTC**, started 2026-10-25 08:16:27Z | server-side `current_database()`, `current_setting(...)`, `pg_postmaster_start_time()` |
| container / port | `pgvector/pgvector:pg16`, `0.0.0.0:15433->5432/tcp` (the only publisher of 15433) | `docker ps` |
| databases in scope | `core_db`, `hr_db`, `commerce_db`, `production_db`, `finance_db` | the four tenants holding the nine + Core holding the trail |
| dev API | pm2 app `ariya-api` → `E:\Ariya-Dev\scripts\run-api-dev.cjs`, cwd `E:\Ariya-Dev` | `pm2 describe ariya-api` |
| dev API state at observation | **online**, `restarts = 30` (unchanged since 7.14), `unstable restarts = 0`, uptime 25 m, port **13001** reachable | `pm2 describe`; TCP probe |
| relay cadence (the "reasonable opportunity to run") | poll every **10 s**, batch 50, optimistic claim with a **30 s** lease; a cold start also drains immediately | relay sources |
| workspace | `E:\Ariya-Dev`, branch `ui-redesign`, HEAD `6ebdb4cab95fe757caa791705449156e3ca13481` (unchanged since 7.14) | `git rev-parse` |

**Why the relay must be the only owner.** Each of the four relays is an `OnModuleInit` loop inside the
API process (7.14 §3.2), and the API is the single process holding port 13001, so "did the events get
processed" is answered by whether the nine rows are still in their tenant outboxes — not by any
schedule of this phase.

## 2. The pre-flight gate: at 18:21:57Z every one of the nine was still in the future

Measured against the database's own clock at the observation instant, all nine rows are **not due**,
and `due_now = 0` in all four tenant databases. Nothing here is inferred from an outbox count: each
row was read individually, with the identity data the relay would see in its payload.

| # | database | `audit_id` | `attempts` | `next_at` (UTC) | `due_in` at 18:21:57Z | due (local, +03:30) |
|---|---|---|---|---|---|---|
| 1 | `finance_db` | `6b941e2e-e7f5-4c89-baba-4e0a073af158` | 100 | 2026-10-28 04:39:43.127 | 10:17:46 | 2026-10-28 **08:09:43** |
| 2 | `finance_db` | `37b00194-807c-448d-bc00-15023e7afdda` | 100 | 2026-10-28 04:39:43.141 | 10:17:46 | 2026-10-28 **08:09:43** |
| 3 | `commerce_db` | `c81dfa2c-12de-4154-a15c-f1df0c5e6ea2` | 100 | 2026-10-28 05:26:30.167 | 11:04:33 | 2026-10-28 **08:56:30** |
| 4 | `production_db` | `bd62be19-3578-49a7-8c3f-96d694d66b1d` | 100 | 2026-10-28 14:31:36.979 | 20:09:39 | 2026-10-28 **18:01:36** |
| 5 | `production_db` | `5632115a-429d-410f-aadb-a5d669eec011` | 100 | 2026-10-28 14:33:47.022 | 20:11:49 | 2026-10-28 **18:03:47** |
| 6 | `hr_db` | `cee13ddc-a27c-431c-bbbc-efadaa903d57` | 72 | 2026-10-28 16:04:13.746 | 21:42:16 | 2026-10-28 **19:34:13** |
| 7 | `hr_db` | `fe0af971-7eab-45f2-8a8a-57d48dd9c031` | 46 | 2026-10-28 16:05:15.299 | 21:43:17 | 2026-10-28 **19:35:15** |
| 8 | `hr_db` | `a010eca3-b701-4f74-a61b-5f18cb3fcc13` | 46 | 2026-10-28 16:05:15.448 | 21:43:17 | 2026-10-28 **19:35:15** |
| 9 | `hr_db` | `e33410d7-2e3f-4c03-a8fc-c111517ed7f5` | 45 | 2026-10-28 16:07:00.443 | 21:45:02 | 2026-10-28 **19:37:00** |

**Status per event at the pre-flight instant: `PENDING BY SCHEDULE` (9 of 9)** — superseded, per event, by
section 11 and section 12. Two independent facts made it a state of the
schedule and not of the code: every `next_at` was byte-identical to the value PHASE 7.14 recorded, and
every `attempts` counter was **unchanged** (100/100/100/100/100/72/46/46/45). An `attempts` increment
is written by the claim itself, so an unchanged counter proved the relay had not even *claimed* these
rows since the rollout — no pass, no retry, no failure.

**Consequence for the collection run:** a single complete observation is only possible **after
2026-10-28 16:07:00Z (19:37:00 local)** — the last due time of the nine — plus one poll interval. The
timestamp used for the follow-up is therefore **2026-10-28 16:15Z (19:45 local)** — now committed as the
scheduled one-time run recorded in section 8. Observing earlier can only ever fill in a prefix of the
table (the first three by 05:30Z) and must not be reported as a complete outcome.

---

## 3. Per-event identity: what each event must produce, and what would falsify it

The `actor_id` below is read from each row's own payload (`payload->>'actorId'`) — the identity the
event will carry into the trail. All nine actors are still absent from `core_db."User"`
(`nine_actors_present = 0`, section 4), so at collection time each event is expected to take the
fallback path that PHASE 7.14 proved live: `P2003` on `AuditLog_userId_fkey` → one insert with
`userId = NULL` and `actorIdSnapshot = <actor_id>` → `stage: 'record.actor.unlinked'` → outbox row
deleted.

| # | resource / action | resource_id | `actor_id` (payload) | expected trail row | falsifier to look for |
|---|---|---|---|---|---|
| 1 | `financial.check-request` / submit | `564ec09c-c005-43d1-9252-e06a406eed4f` | `f7c1a0ed-5a86-4016-b2df-305a9ff3f4b1` | `userId=NULL`, snapshot `f7c1a0ed…` | row kept with `attempts>100`; or `userId` set to a **different** actor; or two trail rows |
| 2 | `financial.check-request` / approve | `564ec09c-c005-43d1-9252-e06a406eed4f` | `0dbad125-ab3a-40eb-bec1-77e41b58725f` | `userId=NULL`, snapshot `0dbad125…` | as above |
| 3 | `commerce.purchase_document` / submit | `8e8198cb-cf44-48b3-be73-2d6894668e97` | `afd75341-0e95-431b-812f-21cf56089f8b` | `userId=NULL`, snapshot `afd75341…` | as above |
| 4 | `production.bom.change` / submit | `429c7dc3-edc8-4db7-96a3-17a5dc7a9a2b` | `d3c1c183-27e7-4076-9d76-d2979df7bfdc` | `userId=NULL`, snapshot `d3c1c183…` | as above |
| 5 | `production.bom.change` / submit | `76777513-b1d9-4d44-aed7-b610dcffa917` | `f6877743-ca89-4a13-b599-4be789cd8671` | `userId=NULL`, snapshot `f6877743…` | as above |
| 6 | `hr.mission` / approve | `f2fa1a3c-0b6b-4f8b-9e36-4160e55eb7e0` | `fe446738-fc86-4dcb-afe7-00f3a4a7f87e` | `userId=NULL`, snapshot `fe446738…` | as above (also one of the four 7.12 HR rows) |
| 7 | `hr.mission` / submit | `3a5d85bb-9313-43cb-a98d-b30717269b1d` | `93aa1e43-ec45-4d85-bc06-2fd2c9a133c2` | `userId=NULL`, snapshot `93aa1e43…` | as above (7.12 HR row) |
| 8 | `hr.mission` / approve | `3a5d85bb-9313-43cb-a98d-b30717269b1d` | `ac63b312-9b3d-4181-80f2-f92634f9976d` | `userId=NULL`, snapshot `ac63b312…` | as above (7.12 HR row) |
| 9 | `hr.mission` / approve | `81faf844-5c01-4930-83c0-cedad7846bd8` | `75ea9c74-3205-40bf-a5b5-b6eeda8fce68` | `userId=NULL`, snapshot `75ea9c74…` | as above (7.12 HR row) |

One non-failure variant, carried forward from 7.14 §9 and not to be misread as a regression: if an
actor id is **re-created** in Core before its event becomes due, that event takes the normal path —
`userId` is set, and `userId = actorIdSnapshot` is then correct behaviour.

## 4. Core trail: "before" state, with the probe isolated arithmetically

| measurement | value | reading |
|---|---|---|
| trail rows | **1266** | 1265 pre-write + the disclosed 7.14 probe row |
| rows with `actorIdSnapshot NOT NULL` | **1** | exactly the probe row; none of the nine has been recorded |
| rows with `userId IS NULL` | **372** | 371 unrecoverable legacy rows + the probe row |
| the nine in the trail (`nine_in_trail`) | **0** | no historical event has produced a durable row yet |
| the nine actors present in `"User"` | **0** | all nine must still take the fallback path |
| probe row present | **1** | verified, not deleted (section 6) |
| `actorIdSnapshot` column | `text`, nullable | the 7.14 migration is in place |
| newest applied migration | `20261027204500_audit_log_actor_id_snapshot` @ 2026-10-27 17:48:47Z | the rollout migration, unchanged |

**The isolation proof.** The trail digest including the probe row is
`b87d4db4063660ef9aa3f785c5c00b84` (1266 rows) — it *differs* from the 7.14 pre-write baseline
`f0d24d8662757063d50ba9aaa06fd3f3`, which would be alarming if the difference were unaccounted for.
It is fully accounted for: re-computing the same digest over the trail **excluding** the single probe
`auditId` returns **1265 rows / `f0d24d8662757063d50ba9aaa06fd3f3`** — byte-identical to the pre-write
baseline. So the probe row is the *only* difference in the entire Core trail, and nothing else moved
between PHASE 7.14's baseline and this observation. The two digests together are the 7.15 "before"
state: `1266 / b87d4db4…` (all rows) and `1265 / f0d24d86…` (all rows minus the probe).

## 5. Tenant outboxes: "before" state, byte-identical to the 7.14 baseline

| database | outbox rows | outbox fingerprint | nine rows | nine fingerprint | `due_now` | vs 7.14 baseline |
|---|---|---|---|---|---|---|
| `hr_db` | 4 | `e9bd6603865cd7d692c6b05fd81d027b` | 4 | `4c1650d0f69f0bea35f7c1d6e26d35a3` | 0 | **identical** |
| `commerce_db` | 1 | `a55d755c8df98e09890f802274c5f035` | 1 | `508cc00ddfc56e86efc9648049172240` | 0 | **identical** |
| `production_db` | 2 | `d8c9d36f0b7c22a6fc1655056b11aae6` | 2 | `f4ab3f9192ec4f3455b35c6344fae23d` | 0 | **identical** |
| `finance_db` | 2 | `346808c285d528752f1aba7dc186afae` | 2 | `1485b85296bd9a974f8e0652b4fa552c` | 0 | **identical** |

Nine rows in total (2 finance + 1 commerce + 2 production + 4 hr), each with its own fingerprint
unchanged. A relay pass would have changed `attempts` and `next_at` on any row it touched, so these
digests are a second, independent proof that no processing occurred — not merely that no row was
deleted.

## 6. The append-only probe row, verified and left alone

The 7.14 probe (`auditId 0714ae00-0000-4000-8000-0000000a0001`, tenant `p714-probe-tenant`,
`resourceType p714.rollout.probe`) is **present exactly once** and was **not** deleted, acknowledged
or rewritten in this phase: it is the one row with a snapshot (section 4), it is excluded from the
retained-baseline digest only as an arithmetic step, and its tenant is a non-existent one so no real
tenant's scoped read can surface it. It is disclosed in 7.14 §10 and remains part of the trail.

## 7. What the collection run must check per event (and what counts as failure)

A reduced outbox count alone is **not** proof of success. For each of the nine, the collection run
will require all of the following, and will classify the event only on their joint result:

1. **Durable row exists:** exactly **one** `core_db."AuditLog"` row for that `auditId` (`count = 1`,
   not `>= 1`). The `auditId` unique index makes a second row impossible, so `count = 1` plus a
   deleted outbox row is also the *duplicate* evidence: a redelivery cannot create a second row
   (7.14 §8.2 demonstrated exactly this at runtime).
2. **Relational link:** `userId IS NULL` (the actor is still absent from `"User"`), *or* `userId`
   equal to the payload's `actor_id` if the actor was re-created (the allowed variant, section 3).
3. **Historical identity:** `actorIdSnapshot` equals the event's payload `actorId` — the decisive
   assertion of the whole rollout; an event recorded with a *different* or `NULL` snapshot is a
   failure, not a success.
4. **Outbox row gone:** the row is absent from its tenant outbox (the relay deletes only on
   `recorded` or `duplicate`, never on failure).
5. **No parked residue:** no row remains with `attempts >= 100` and a future `next_at` for that
   `auditId`; a row still present after its due time with `attempts` incremented means the delivery
   **failed** (it is `REJECTED_PARK_AFTER_ATTEMPTS`/`REJECTED_PARK_MS` behaviour, not a delay). The
   correct response is to capture the evidence — `stage: 'relay.rejected'` / `'relay.conflict'` for
   that `auditId` — and **stop**, not delete, rewrite or replay the row.

Classification per event: **SUCCESS** (1–5 hold) · **PENDING BY SCHEDULE** (not yet due — reported,
never forced) · **RETRYABLE FAILURE** (row present, `attempts` incremented, `next_at` in the future
before the park horizon) · **UNEXPECTED FAILURE** (row present past due with a rejection/conflict
stage, or a trail row whose snapshot does not match, or a count other than 1).

The aggregate end state, if all nine succeed, is the 7.14 prediction checked as a whole: trail
**1266 → 1275**, rows with a snapshot **1 → 10**, `userId IS NULL` **372 → 381**, and all four tenant
outboxes at **0** rows. A shortfall in any of those numbers with all nine rows still present is
*not* an aggregate to be explained away — it is the localisation of which event failed.

## 8. The collection procedure (executed 2026-10-28 16:16Z — results in section 12)

Read-only, and in this order, so that the gate is re-established before anything is claimed:

```sql
-- 0. gate: is every one of the nine actually due NOW? (server clock; the relay uses the host clock,
--    which measured within ~1 s of this one)
SELECT count(*) AS due_now FROM "AuditOutbox";   -- run per tenant db
```
```sql
-- 1. per tenant db: a row that is STILL there after its due time is a failure, not a delay
SELECT audit_id, attempts, next_at, next_at - now() AS due_in, payload->>'actorId' AS actor_id
FROM "AuditOutbox" WHERE audit_id IN (/* that database's slice of the nine */) ORDER BY next_at;
```
```sql
-- 2. core_db: one row per event, with the identity that must have survived
SELECT "auditId", "userId", "actorIdSnapshot", "tenantId", "resourceType", "action", "createdAt"
FROM "AuditLog" WHERE "auditId" IN (/* the nine */) ORDER BY "createdAt";
-- 3. core_db: aggregate check + the retained-baseline digests of section 4
SELECT count(*) FROM "AuditLog";                                        -- expect 1275 if 9/9
SELECT count(*) FROM "AuditLog" WHERE "actorIdSnapshot" IS NOT NULL;    -- expect 10 if 9/9
SELECT count(*) FROM "AuditLog" WHERE "userId" IS NULL;                 -- expect 381 if 9/9
```
Then the relay's own log for the nine `auditId`s: each success is one `stage: 'record.actor.unlinked'`
line, and no `relay.rejected` / `relay.conflict` / `record.actor.unresolved` line may exist for any of
them. The outbox fingerprints of section 5 are re-taken as the "after" image.

**Scheduled execution (one pass, not several).** The collection is committed as a single one-time
scheduled run: `sched_80d2c221-1b6d-4da0-8f44-83a3fb59487a`, **2026-10-28 16:15:00Z = 19:45 local**.
One pass for all nine was chosen deliberately over several partial passes, so that no *prefix* of the
outcome table can be mistaken for a complete one. The margin over the last due time (16:07:00Z) is
8 minutes; because the relay polls every **10 seconds** — not a five-minute cadence — that is about
**48 polling cycles**, so the margin is generous rather than tight, and it also absorbs a relay
restart or a slow poll. The scheduled run carries the same guardrails as this pre-flight: read-only
`SELECT`s, no service restart, no rescheduling, no probe creation, no test, migration or backfill
re-run, and it may append to this report only.

**If the scheduled run finds an event that is due but still present in its outbox:** that is a failure
to capture, to be reported with its `attempts`, `next_at` and the matching log stage — and then the
work stops. Nothing is retried, replayed, rescheduled or deleted, and no relay is restarted to "give
it another chance"; a second attempt is only justified by a diagnosis, which is a separate phase.

## 9. What the pre-flight did **not** claim (2026-10-27 18:21:57Z)

Every bullet below is scoped to the pre-flight instant. The first two are now **superseded** by section 12;
the rest still stand, because nothing in the collection run changed them.

- Not that any of the nine has been recorded — 0 of 9 have a durable row (section 4).
- Not that the nine will succeed — the success criteria are stated as criteria (section 7), and the
  7.14 live proof (Probe A) is evidence about the *path*, not about these *payloads*.
- Not any Production or platform-wide acceptance; the PHASE 7.8 matrix is **untouched**.
- Not that the backfill has been run: it remains a **dry run** (894 recoverable / 371 unrecoverable /
  1 already done), un-applied, and the 371 unprovable rows remain a disclosed residual risk.
- Not that the watcher's unexplained rebuild trigger is resolved: it is bounded and controllable, and
  the 7.14 §13.5 experiment refuted the "docs write" hypothesis without replacing it.

## 10. Writes and artifacts of the pre-flight (2026-10-27) — the collection run's own are in section 12.10

**None to the data.** Four `SELECT`-only SQL files were executed (identity, the nine, the trail
digests, the outbox fingerprints); the only filesystem writes are this report and the SQL files under
`%TEMP%`. No service was stopped, started or reconfigured; the API remained `online` with
`restarts = 30`; no test suite, migration, backfill or relay pass was triggered; no `git`
state-changing command was issued. The nine historical rows and the probe row are exactly as PHASE
7.14 left them — proven by the two digests of section 4 and the four of section 5, not by inspection
alone.

## 11. Outcome table — filled by the collection run

Measured **2026-10-28 16:16:05Z – 16:17:55Z** (19:46–19:48 local) against `ariya-dev-postgres`
(published on 15433, `session TimeZone = Etc/UTC`). Every cell is a reading, not an inference:
`durable trail row`, `userId` and the snapshot column come from `core_db."AuditLog"` (section 12.3);
`outbox row removed` comes from the tenant's own `"AuditOutbox"`, which is now empty in all four
databases (section 12.2). The retired outbox `id` is the identity PHASE 7.15A recorded before its pass —
a deleted row cannot be re-read, so that value is *cited* there and marked as such. Trail `id` values are
**re-measured here** and are byte-identical to the ones 7.15A recorded (section 12.7).

| # | database | `audit_id` | durable trail row | `userId` | `actorIdSnapshot` matches payload | outbox row removed | classification |
|---|---|---|---|---|---|---|---|
| 1 | `finance_db` | `6b941e2e-e7f5-4c89-baba-4e0a073af158` | **yes** — 1 row, `0fbb4b1d-dffc-4fc0-8be3-f32a405bf6f8` @ 2026-10-27 23:25:44.131Z | `NULL` | **yes** — `f7c1a0ed-5a86-4016-b2df-305a9ff3f4b1` | yes — outbox 0 rows (was `16d4cc10-…`) | **SUCCESS** |
| 2 | `finance_db` | `37b00194-807c-448d-bc00-15023e7afdda` | **yes** — 1 row, `40639718-68d6-4a0f-a837-e9bd88a96880` @ 23:25:44.164Z | `NULL` | **yes** — `0dbad125-ab3a-40eb-bec1-77e41b58725f` | yes — outbox 0 rows (was `73b6cd43-…`) | **SUCCESS** |
| 3 | `commerce_db` | `c81dfa2c-12de-4154-a15c-f1df0c5e6ea2` | **yes** — 1 row, `c6b73e43-344a-404f-83c0-709aab995414` @ 23:25:44.134Z | `NULL` | **yes** — `afd75341-0e95-431b-812f-21cf56089f8b` | yes — outbox 0 rows (was `7ee9ffd0-…`) | **SUCCESS** |
| 4 | `production_db` | `bd62be19-3578-49a7-8c3f-96d694d66b1d` | **yes** — 1 row, `719e3541-c712-401b-b3bc-c7d75448f132` @ 23:25:44.141Z | `NULL` | **yes** — `d3c1c183-27e7-4076-9d76-d2979df7bfdc` | yes — outbox 0 rows (was `b5906666-…`) | **SUCCESS** |
| 5 | `production_db` | `5632115a-429d-410f-aadb-a5d669eec011` | **yes** — 1 row, `1b85514e-cc9f-45f9-ab19-912ab436ee60` @ 23:25:44.172Z | `NULL` | **yes** — `f6877743-ca89-4a13-b599-4be789cd8671` | yes — outbox 0 rows (was `4fd86f0b-…`) | **SUCCESS** |
| 6 | `hr_db` | `cee13ddc-a27c-431c-bbbc-efadaa903d57` | **yes** — 1 row, `08f3f58f-8b38-4e88-a450-6a96fe4e6145` @ 23:25:44.139Z | `NULL` | **yes** — `fe446738-fc86-4dcb-afe7-00f3a4a7f87e` | yes — outbox 0 rows (was `6aabdfca-…`) | **SUCCESS** |
| 7 | `hr_db` | `fe0af971-7eab-45f2-8a8a-57d48dd9c031` | **yes** — 1 row, `66bb9a0b-119a-48d4-b5d8-949f115daec0` @ 23:25:44.173Z | `NULL` | **yes** — `93aa1e43-ec45-4d85-bc06-2fd2c9a133c2` | yes — outbox 0 rows (was `e8cc2d31-…`) | **SUCCESS** |
| 8 | `hr_db` | `a010eca3-b701-4f74-a61b-5f18cb3fcc13` | **yes** — 1 row, `c0d29eee-a3d6-4e07-819e-d7e81701e7ae` @ 23:25:44.194Z | `NULL` | **yes** — `ac63b312-9b3d-4181-80f2-f92634f9976d` | yes — outbox 0 rows (was `d008148b-…`) | **SUCCESS** |
| 9 | `hr_db` | `e33410d7-2e3f-4c03-a8fc-c111517ed7f5` | **yes** — 1 row, `4ece617c-da7f-4a28-b66b-d354abc095a5` @ 23:25:44.213Z | `NULL` | **yes** — `75ea9c74-3205-40bf-a5b5-b6eeda8fce68` | yes — outbox 0 rows (was `0d00bc9c-…`) | **SUCCESS** |

All timestamps in that table are 2026-10-27 (UTC). The classification is not read off the outbox count:
it is the joint result of the five criteria of section 7 — one row per `auditId` (`count = 1`, measured by
grouping), `userId` `NULL`, snapshot equal to the payload actor, outbox row gone, and no parked residue —
each of them separately evidenced in section 12.

**Summary: 9 of 9 `SUCCESS` — 0 `PENDING BY SCHEDULE`, 0 `RETRYABLE FAILURE`, 0 `UNEXPECTED FAILURE`.**
The Audit actor-identity defect was closed at the **path** level by PHASE 7.14 (patch deployed, migration
applied, fallback and duplicate verdict proved live); it is now closed at the **data** level for the nine
historical events, because each of them carries durable, re-verified evidence from section 7 rather than a
prediction (section 12.8).

## 12. Collected at 2026-10-28 16:16:05Z — the measured outcome

Read-only throughout: every statement below is a `SELECT` against `ariya-dev-postgres` on 15433, SQL
piped from files under `%TEMP%` (never inline), `ON_ERROR_STOP=1`. No `INSERT`/`UPDATE`/`DELETE`,
no `RETURNING`, no `FOR UPDATE`, no probe and no user was created, no service was stopped, started or
reconfigured, nothing was rescheduled, replayed, acknowledged or retried, and no `git` state-changing
command was issued.

### 12.1 Identity, clock and runtime of the observation

| item | value | how it was established |
|---|---|---|
| observation window | **2026-10-28 16:16:05Z → 16:17:55Z** (19:46–19:48 local) | server `now()` at each read, bracketed by the host clock |
| databases reached | `core_db`, `hr_db`, `commerce_db`, `production_db`, `finance_db` | `current_database()` in every read |
| server address seen by the session | `docker-net` in all five | `coalesce(inet_server_addr()::text,'docker-net')` — the container's own unix socket, so no TCP hop and no other host can be the target |
| session time zone | **`Etc/UTC`** | `SHOW TimeZone` — so every bare timestamp in this section is UTC, verified rather than assumed |
| clock agreement | host 2026-10-28 16:16:04Z vs database 16:16:05.141Z, read ~1 s apart | no material skew; the gate below does not depend on the difference |
| dev API | pm2 `ariya-api` **online**, `restarts = 32`, `unstable restarts = 0`, uptime 36 m | `pm2 describe` — started ≈15:40Z, i.e. **before** every due instant of the nine |
| container | `ariya-dev-postgres` up 3 days; the only publisher of 15433 | `docker ps` |
| workspace | `E:\Ariya-Dev`, branch `ui-redesign`, HEAD `6ebdb4cab95fe757caa791705449156e3ca13481`, 0 stashes | `git rev-parse` / `git stash list` |

`restarts` moved 30 → 32 since PHASE 7.15/7.15A recorded it. That is attributable to the build/watcher
activity of the intervening phases (7.16–7.20 all wrote to this workspace); this run neither caused nor
needed a restart, and the uptime started before the first due instant, so no relay opportunity was lost.

### 12.2 The gate, re-run: all nine are past due and none is still present

Every `next_at` of section 2 (2026-10-28 04:39:43.127 → 16:07:00.443) is in the past at the observation
instant — the last by **9 m 5 s**, the first by 11 h 36 m. Under section 7's stop rule a row still present
would be a failure to capture; the measurement is that **none is present**:

| database | outbox rows | `due_now` | rows of the nine still present | rows of the nine removed |
|---|---|---|---|---|
| `finance_db` | **0** | 0 | **0** | 2 of 2 |
| `commerce_db` | **0** | 0 | **0** | 1 of 1 |
| `production_db` | **0** | 0 | **0** | 2 of 2 |
| `hr_db` | **0** | 0 | **0** | 4 of 4 |

The per-database gate query of section 8 step 1 returned `(0 rows)` in all four databases, and so did the
whole-table `min(next_at)`/`max(attempts)` probe: there is no parked residue left anywhere, for the nine or
for anything else. `attempts` can no longer be read for these events — the rows are gone — so their final
attempts (100/100/100/100/100/72/46/46/45) are the values 7.15A last measured, corroborated independently
by the relay log (section 12.5), where the rejection count per event equals that number exactly.

### 12.3 The trail readback: one row per event, every preserved field intact

`SELECT "auditId","userId","actorIdSnapshot","tenantId","resourceType","resourceId","action","createdAt"`
restricted to the nine returned **9 rows**, and the `GROUP BY "auditId"` count returned **1** for each of
them (criterion 1 — not `>= 1`, so no redelivery or replay created a second row). Nothing the payload
carried was lost or rewritten:

| # | `audit_id` | `tenantId` | `resourceType` | `resourceId` | `action` | rows for that `auditId` |
|---|---|---|---|---|---|---|
| 1 | `6b941e2e-…` | `tenant-test-1` | `financial.check-request` | `564ec09c-c005-43d1-9252-e06a406eed4f` | `submit` | **1** |
| 2 | `37b00194-…` | `tenant-test-1` | `financial.check-request` | `564ec09c-c005-43d1-9252-e06a406eed4f` | `approve` | **1** |
| 3 | `c81dfa2c-…` | `tenant-test-1` | `commerce.purchase_document` | `8e8198cb-cf44-48b3-be73-2d6894668e97` | `submit` | **1** |
| 4 | `bd62be19-…` | `tenant-test-1` | `production.bom.change` | `429c7dc3-edc8-4db7-96a3-17a5dc7a9a2b` | `submit` | **1** |
| 5 | `5632115a-…` | `tenant-test-1` | `production.bom.change` | `76777513-b1d9-4d44-aed7-b610dcffa917` | `submit` | **1** |
| 6 | `cee13ddc-…` | `tenant-test-1` | `hr.mission` | `f2fa1a3c-0b6b-4f8b-9e36-4160e55eb7e0` | `approve` | **1** |
| 7 | `fe0af971-…` | `tenant-test-1` | `hr.mission` | `3a5d85bb-9313-43cb-a98d-b30717269b1d` | `submit` | **1** |
| 8 | `a010eca3-…` | `tenant-test-1` | `hr.mission` | `3a5d85bb-9313-43cb-a98d-b30717269b1d` | `approve` | **1** |
| 9 | `e33410d7-…` | `tenant-test-1` | `hr.mission` | `81faf844-5c01-4930-83c0-cedad7846bd8` | `approve` | **1** |

Each tuple matches PHASE 7.15 §3's payload column field for field (tenant / resource type / resource id /
action), and each row's `actorIdSnapshot` equals its own payload `actorId` — the decisive assertion of the
rollout (criterion 3). An explicit boolean re-check of criteria 2 and 3 for all nine returned `t`/`t` in
both columns for all nine rows, i.e. `userId IS NULL` **and** snapshot equal to the payload actor.

The nine actors are **still absent** from `core_db."User"`: the actor-id query (the nine payload actors, not
the nine `auditId`s) returned 0 rows, `nine_actors_present = 0`. So none of the nine took the allowed
"actor re-created" variant — all nine took the deleted-actor fallback, and `userId = NULL` is the correct
relational outcome rather than an omission.

### 12.4 Aggregates and digests, before → after

| measurement | PHASE 7.15 "before" (2026-10-27 18:21:57Z) | **collected** (2026-10-28 16:17Z) | reading |
|---|---|---|---|
| `AuditLog` rows | 1266 | **1480** | +214 (9 of them are the nine) |
| rows with `actorIdSnapshot NOT NULL` | 1 | **49** | 9 nine + 1 probe + 39 later activity |
| rows with `userId IS NULL` | 372 | **386** | +9 nine + 5 later activity |
| the nine in the trail | 0 | **9** | **9 of 9 recorded** |
| 7.14 probe row | 1 | **1** | preserved, untouched (section 12.7) |
| `_prisma_migrations` applied | 70 | **70** | unchanged — no migration in this run |
| digest, **all** rows | `b87d4db4063660ef9aa3f785c5c00b84` (1266) | **`2f8ecb9658210773bc5dfda43f5978cd`** (1480) | changed — 214 rows added |
| digest, **excluding** the probe | `f0d24d8662757063d50ba9aaa06fd3f3` (1265) | **`edbd8fe72eb3374cdad9d6c83218da8f`** (1479) | changed — same 214 rows |

The aggregates were re-read a second time at **2026-10-28 16:24:38Z**, eight minutes after the first read:
identical — `1480 / 49 / 386`, the nine still at `9`, and the same all-rows digest `2f8ecb96…`. The table
above is therefore a stable state, not a sample of a write still in flight.

**Why these are not the 7.14 prediction (1275 / 10 / 381), and why that is not a shortfall.** That
prediction was conditional on *nothing else writing to the trail*; 17 h and several acceptance phases
elapsed in between. PHASE 7.15A's post-write image at 23:29:14Z was **1276 / 10 / 381**, and everything
measured now is that image plus later, unrelated work:

- rows created after 2026-10-27 23:29:14Z: **204** (first 2026-10-28 02:20:11.136Z, last 12:51:35.562Z);
  of those **39** carry a snapshot and **5** have `userId` NULL;
- by resource type: `auth` 135, `security` 8, `blog` 7, `announcement` 6, `hr.mission_policy_version` 6,
  `hr.mission_option` 6, `hr.leave` 6, `ticket` 5, `hr.mission` 5, `rbac` 3, `hr.attendance` 3,
  `inventory.stock_movement` 2, `financial.check-request` 2, `production.bom` 2, and eight singletons
  (196 + 8 = **204**);
- rows created **after** the recording burst that carry one of the nine `auditId`s: **0**.

The arithmetic closes exactly: **1276 + 204 = 1480**, **10 + 39 = 49**, **381 + 5 = 386**. The 39 later
snapshot rows are new events that took the same unlinked-actor path during the acceptance work — incidental
evidence that the patched path is the *normal* behaviour now, not a one-off.

**Outbox after-image** (fingerprints are the identical concatenation expressions of section 5, so they are
directly comparable; `md5` of an empty `string_agg` is `NULL`, i.e. "no rows left to hash", recorded as
`NULL` rather than as a digest):

| database | before: rows / fingerprint | after: rows / fingerprint | nine rows before → after |
|---|---|---|---|
| `hr_db` | 4 / `e9bd6603865cd7d692c6b05fd81d027b` | **0 / `NULL`** | 4 → **0** |
| `commerce_db` | 1 / `a55d755c8df98e09890f802274c5f035` | **0 / `NULL`** | 1 → **0** |
| `production_db` | 2 / `d8c9d36f0b7c22a6fc1655056b11aae6` | **0 / `NULL`** | 2 → **0** |
| `finance_db` | 2 / `346808c285d528752f1aba7dc186afae` | **0 / `NULL`** | 2 → **0** |

### 12.5 The relay's own log, for the nine `auditId`s

`E:\Ariya-Dev\logs\api-out-2.log` (the pm2 stdout of the running `ariya-api`) was scanned for the nine
`auditId`s: **1427** lines match, and every one of them falls into exactly three shapes — the pre-patch
`relay.rejected` records (each with its companion `P2003` line that carries no stage), and the single
`record.actor.unlinked` success record per event. There is no fourth shape: no `relay.conflict`, no
`record.actor.unresolved`, no `record.duplicate`.

| # | `audit_id` | `record.actor.unlinked` at (UTC) | `auditLogId` carried by the line | pre-patch `relay.rejected` lines | lines of any kind after 23:26:00Z |
|---|---|---|---|---|---|
| 1 | `6b941e2e-…` | 2026-10-27 **23:25:44.139** | `0fbb4b1d-…` | 100 | **0** |
| 2 | `37b00194-…` | 2026-10-27 **23:25:44.171** | `40639718-…` | 100 | **0** |
| 3 | `c81dfa2c-…` | 2026-10-27 **23:25:44.142** | `c6b73e43-…` | 100 | **0** |
| 4 | `bd62be19-…` | 2026-10-27 **23:25:44.144** | `719e3541-…` | 100 | **0** |
| 5 | `5632115a-…` | 2026-10-27 **23:25:44.174** | `1b85514e-…` | 100 | **0** |
| 6 | `cee13ddc-…` | 2026-10-27 **23:25:44.143** | `08f3f58f-…` | 72 | **0** |
| 7 | `fe0af971-…` | 2026-10-27 **23:25:44.176** | `66bb9a0b-…` | 46 | **0** |
| 8 | `a010eca3-…` | 2026-10-27 **23:25:44.195** | `c0d29eee-…` | 46 | **0** |
| 9 | `e33410d7-…` | 2026-10-27 **23:25:44.214** | `4ece617c-…` | 45 | **0** |

The rejection counts reproduce the parked `attempts` values exactly (100/100/100/100/100/72/46/46/45), which
is why those final counters are still known after the rows were deleted. The success record is a single
line that joins three identifiers — the event, the trail row that was actually written, and the actor —
followed by the stage and the message (stack elided, unmodified otherwise):

```json
{"level":40,"time":1793143544139,"pid":18180,"context":"PlatformAuditService",
 "err":{"type":"PrismaClientKnownRequestError","code":"P2003",
        "message":"... AuditLog_userId_fkey (index) ... platform-audit.service.ts:179:46 ..."},
 "auditId":"6b941e2e-e7f5-4c89-baba-4e0a073af158",
 "auditLogId":"0fbb4b1d-dffc-4fc0-8be3-f32a405bf6f8",
 "actorId":"f7c1a0ed-5a86-4016-b2df-305a9ff3f4b1",
 "stage":"record.actor.unlinked",
 "msg":"Audit actor is no longer resolvable - recorded with the actor snapshot and no relational link"}
```

The `auditLogId` on that line is the `id` of the row read back from `core_db` in section 11, and the
`actorId` is the payload actor — so the log and the database corroborate each other rather than one being
inferred from the other. Note the frame `platform-audit.service.ts:179:46`: it is the **patched** call site,
whereas every pre-patch rejection line names `:101:46`. The fallback that produced these nine rows is
therefore the deployed PHASE 7.13 code, not an older build.

**The zero column is the important one.** Not one line mentioning any of the nine exists after
2026-10-27 23:26:00Z, which covers every scheduled due instant (04:39:43Z → 16:07:00Z on 2026-10-28). The
relay did not retry, reject, conflict or re-record anything at those instants, because there was nothing
left to claim.

### 12.6 Timing disclosure: when the nine were actually recorded, and why it differs from section 2

Section 2 parked the nine at 2026-10-28 04:39:43Z – 16:07:00Z and this file committed to a single
collection run after 16:15Z. The measurement says the recording happened **2026-10-27 23:25:44Z** — between
5 h 14 m and 16 h 41 m *before* each original `next_at`. The cause is documented and authorized, not
inferred: **PHASE 7.15A** advanced the `next_at` of exactly these nine rows by
`next_at = CURRENT_TIMESTAMP - INTERVAL '30 seconds'`, under a full-conjunction precondition on `id`,
`audit_id`, `attempts`, the original `next_at`, `tenant_id` and the payload `actorId` (its §3.1), with
explicit operator authorization to accelerate the schedule. The relay's ordinary due scan then claimed
them on its next poll, 4 s later.

Three consequences for reading this report:

1. the outcome cells of section 11 are the **final** state, and they are the same values whichever instant
   the claim happened at — the acceleration changed *when*, never *what*;
2. the scheduled instants were not skipped or suppressed: they simply arrived with the outbox empty, and
   section 12.5's zero column is the evidence that nothing re-fired;
3. what this run therefore adds beyond 7.15A is not a second observation of the write, but **17 h of
   durability** plus an independent re-measurement of every criterion (section 12.7). It does not, and
   cannot, claim that the relay was watched claiming these rows at their original schedule — that claim
   belongs only to the accelerated instant, where it was made.

No part of the schedule was touched by this run: there was nothing left to reschedule, and the brief's
prohibition on rescheduling was honoured by doing no write at all.

### 12.7 Durability across 17 h, and the probe row left exactly as 7.14 wrote it

The decisive difference between "a row was written" and "a durable outcome" is whether the row is still the
same row later. Re-reading the trail **17 h** after the burst returns, for every one of the nine, the
`id` that PHASE 7.15A §5 recorded at 23:29:14Z — not an equivalent row, the same row:

| `audit_id` | trail `id` (7.15A §5 **and** this run) | `createdAt` (both) |
|---|---|---|
| `6b941e2e-…` | `0fbb4b1d-dffc-4fc0-8be3-f32a405bf6f8` | 2026-10-27 23:25:44.131Z |
| `37b00194-…` | `40639718-68d6-4a0f-a837-e9bd88a96880` | 23:25:44.164Z |
| `c81dfa2c-…` | `c6b73e43-344a-404f-83c0-709aab995414` | 23:25:44.134Z |
| `bd62be19-…` | `719e3541-c712-401b-b3bc-c7d75448f132` | 23:25:44.141Z |
| `5632115a-…` | `1b85514e-cc9f-45f9-ab19-912ab436ee60` | 23:25:44.172Z |
| `cee13ddc-…` | `08f3f58f-8b38-4e88-a450-6a96fe4e6145` | 23:25:44.139Z |
| `fe0af971-…` | `66bb9a0b-119a-48d4-b5d8-949f115daec0` | 23:25:44.173Z |
| `a010eca3-…` | `c0d29eee-a3d6-4e07-819e-d7e81701e7ae` | 23:25:44.194Z |
| `e33410d7-…` | `4ece617c-da7f-4a28-b66b-d354abc095a5` | 23:25:44.213Z |

Nothing rewrote them: the `auditId` values are unchanged, `createdAt` is unchanged to the millisecond, and
`count(*) = 1` per `auditId` means no second row appeared in 17 h — a redelivery could not have created one
(the unique index forbids it, and 7.14 §8.2 proved the `duplicate` verdict at runtime). The 7.14 probe row
(`0714ae00-0000-4000-8000-0000000a0001`) is **still present exactly once**, with its original
`createdAt` 2026-10-27 18:00:15.808Z: it was not deleted, acknowledged or rewritten by this run, and it
remains the disclosed artifact it was.

### 12.8 Classification and the closure verdict

| classification (section 7) | count | events |
|---|---|---|
| **SUCCESS** | **9** | all nine — rows 1–9 of section 11 |
| **PENDING BY SCHEDULE** | 0 | — (every due instant has passed: the last by 9 m at observation) |
| **RETRYABLE FAILURE** | 0 | — (no row present, so no `attempts` increment and no future `next_at`) |
| **UNEXPECTED FAILURE** | 0 | — (no `relay.rejected`, `relay.conflict` or `record.actor.unresolved` line for any of the nine) |
| still-parked residue | 0 | all four outboxes at 0 rows |

Each SUCCESS rests on the five criteria of section 7 independently, not on the reduced outbox count:
(1) exactly one durable trail row per `auditId`; (2) `userId IS NULL` (or `= actorId`, not applicable —
the actors are still absent); (3) `actorIdSnapshot` equal to the event's payload `actorId`; (4) the outbox
row gone, proven by a per-database read rather than by the aggregate; (5) no row left with a future
`next_at` anywhere. The relay log supplies a sixth, independent witness: one `record.actor.unlinked` per
event, naming the trail `id` that the database read returns.

**Verdict: the actor-identity defect is closed at the data level for these nine historical events.** Every
one of the nine has durable, independently re-verified evidence, and the closure is therefore not a claim
about the patch's *intent* but a statement about what is stored and what is logged. The scope of that
closure is exactly the nine: the 371 unprovable legacy rows remain a disclosed residual risk (the backfill
is still an un-applied dry run of 894 / 371 / 1), Production is untouched and nothing platform-wide is
inferred, and the `conflict`/transient paths remain covered only by tests, not by these events.

### 12.9 What this collection does not claim

- Not Production or `E:\ERP`: only `ariya-dev-postgres` (15433) was read, and `md5`-style evidence here is
  Development's.
- Not that the relay was observed claiming these rows at their **original** 2026-10-28 schedule — it was
  not, because PHASE 7.15A had already accelerated them (section 12.6). The scheduled instants are covered
  by the *absence* of any log line, not by a claim.
- Not that the backfill has been applied: it remains a dry run, and the 371 unrecoverable rows are still
  unprovable.
- Not an explanation of the 39 later snapshot rows beyond what was measured (their resource types, their
  timestamps and the fact that none carries one of the nine `auditId`s). They belong to the acceptance work
  of the intervening phases.
- Not any change to the PHASE 7.8 Realtime acceptance matrix, which remains **untouched**.
- Not performance evidence: no latency, throughput or round-trip measurement was taken in this run.

### 12.10 Writes and artifacts of the collection run

**None to the data.** Four `SELECT`-only SQL files were executed (`p715c-outbox.sql` against each of the
four tenant databases, `p715c-core.sql`, `p715c-core2.sql`, `p715c-core3.sql` against `core_db`) plus one
read-only PowerShell log scanner (`p715c-logscan.ps1`), all under `%TEMP%`. No `INSERT`, `UPDATE`,
`DELETE`, `RETURNING` or `FOR UPDATE` was issued; no probe event or user was created; the nine rows were
not rescheduled, replayed, acknowledged, retried or rewritten; no service was started, stopped or
reconfigured (pm2 was only inspected via `describe`); no migration, backfill or test suite was run; and no
`git` staging, commit, push, stash, reset or checkout was performed (HEAD `6ebdb4c…`, 0 stashes, and the
workspace's pre-existing 1017 dirty entries and its one pre-existing modified tracked report were left as
they were). The only filesystem write is this report, which is untracked in `git`.




