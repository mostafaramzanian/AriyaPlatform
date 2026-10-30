# PHASE 7.15A — ACCELERATED PROCESSING OF THE NINE HISTORICAL OUTBOX EVENTS (Development)

**Scope:** the user explicitly authorised advancing the scheduled processing time (`next_at`, and nothing
else) of the exact nine historical outbox rows identified in PHASE 7.15 so that the already-deployed
PHASE 7.13 actor-identity fix could be validated against them tonight, followed by bounded read-only
verification of the outcome. Workspace `E:\Ariya-Dev`, branch `ui-redesign`, HEAD
`6ebdb4cab95fe757caa791705449156e3ca13481`; verified Development cluster `ariya-dev-postgres`
(published on **15433**). No service was restarted, no relay was invoked or replayed, no schema,
migration, source file, role or Production object was touched.

**Status: COMPLETE — 9 of 9 events `AUDIT PERSISTED`.** Every one of the nine has a durable, verified
`core_db."AuditLog"` row carrying `userId = NULL` and an `actorIdSnapshot` byte-equal to its own outbox
payload's `actorId`; all four tenant outboxes are at **0** rows. The actor-identity defect that
PHASES 7.10–7.14 closed at the *path* level is now closed at the **data** level for these nine historical
events. The one thing this phase could **not** measure is the exact microsecond value written into
`next_at` (section 3.3) — disclosed, with the reason and a tight bound.

---

## 0. Guardrails, as executed

| guardrail | how it was honoured |
|---|---|
| only `next_at` may change | every statement was `UPDATE "AuditOutbox" SET next_at = …`; no other column appears in any `SET` list (section 3.1) |
| never touch the original event time | `created_at` was a **precondition**, never a target: it appears in no `SET` list |
| never touch `auditId`, `payload`, `actorId`, `attempts`, tenant, resource, action | all of them were **preconditions** of the conditional update, and the resulting audit rows reproduce them (sections 3.1, 5) |
| no delete / acknowledgement / manual replay | no `DELETE`, no `UPDATE … attempts`, no call into the relay or its `relay()`/`relayOne()` methods |
| no broad predicate ("all parked rows") | each of the nine rows was targeted by its **full** `id` + full `audit_id` + `attempts` + original `next_at` + `tenant_id` + payload `actorId` |
| no service restart or reconfiguration | pm2 `ariya-api` pid **15568**, `restarts = 30`, uptime 5 h — identical before and after (section 8) |
| no schema / migration / role / Production change | no DDL, no new `_prisma_migrations` row, no `aria-erp-*` container touched; only `ariya-dev-postgres` (15433) was queried |
| no Git state change | `git` was read-only; HEAD unchanged, 0 staged, 0 stashes (section 8) |
| bounded, read-only verification | `SELECT`-only reads plus three bounded aggregates; intervention stopped after the first (and only) relay pass |
| never expose secrets | no connection string, password or token appears in this report; SQL was piped as files, never inline |
| never delete or rewrite the 7.14 probe row | probe `0714ae00-0000-4000-8000-0000000a0001` still present exactly once, still the only pre-existing snapshot row |

## 1. Verified environment and observation window

### 1.1 Database identity — proven, not assumed

| item | value | how it was proven |
|---|---|---|
| cluster under test | `7696399482676613158` | `SELECT system_identifier FROM pg_control_system()` in all five databases |
| the **other** cluster on this host | `7680696431275933734` | same query inside `aria-erp-postgres`; a **different** identifier, so a name collision cannot masquerade as the Dev cluster |
| port → container | `0.0.0.0:15433->5432/tcp`, sole publisher of 15433 | `docker ps` / `docker port`: only `ariya-dev-postgres` advertises 15433 |
| connection target used by the API | `localhost:15433/<db>` for the Core, CMS, Correspondence, HR, Commerce, Production, Finance, Observability and Inventory URLs | `apps/api/.env`, parsed with credentials masked |
| **relay proof** | connections held from client `172.22.0.1/32` in `commerce_db`, `finance_db`, `hr_db`, `production_db`, `core_db` | `pg_stat_activity` on the Dev cluster |
| databases in scope | `finance_db`, `commerce_db`, `production_db`, `hr_db` (rows) + `core_db` (trail) | outbox presence read per database |
| databases **without** an `AuditOutbox` | `cms_db`, `correspondence_db`, `inventory_db`, `observability_db`, `commerce_shadow_db` | `to_regclass('public."AuditOutbox"')` NULL — no relay can write rows there |
| server version / timezone | PostgreSQL **16.15** (Debian), `Etc/UTC`, started 2026-10-25 08:16:27Z | `current_setting`, `pg_postmaster_start_time()` |

### 1.2 The relay is alive, and it is the only writer — measured, not assumed

The four relays poll on a 10 s `setInterval`, so a live poll leaves a moving fingerprint on the pool's
`state_change`. Two samples, 10 s apart, on all four tenant databases:

| database | conns | max(`state_change`) sample 1 | max(`state_change`) sample 2 | delta |
|---|---|---|---|---|
| `finance_db` | 1 | 2026-10-27 23:25:04.024529+00 | 2026-10-27 23:25:14.040465+00 | **+10.016 s** |
| `commerce_db` | 1 | 23:25:04.024461+00 | 23:25:14.040468+00 | **+10.016 s** |
| `production_db` | 1 | 23:25:04.024462+00 | 23:25:14.040468+00 | **+10.016 s** |
| `hr_db` | 2 | 23:25:04.024461+00 | 23:25:14.040468+00 | **+10.016 s** |

That is one poll tick per 10 s per database, established **before** the write — so "the relay will see
it" was a measurement, not a hope.

### 1.3 Clock

| reading | host (UTC) | database (UTC) | skew |
|---|---|---|---|
| before the write | 2026-10-27 23:25:37.905Z | ≈ 2026-10-27 23:25:38.1Z — the transaction's own `CURRENT_TIMESTAMP`, ≥ the host reading plus the measured 0.153–0.207 s `docker exec` overhead | < 0.5 s |
| mid-phase | 2026-10-27 23:27:40.954Z | 2026-10-27 23:27:41.101Z | +0.15 s |
| window close | 2026-10-27 23:29:13.684Z | 2026-10-27 23:29:14.128Z | +0.44 s |

The relay decides due-ness with the **host** clock (`const now = new Date()`, then
`where: { nextAt: { lte: now } }`); the database's `now()` is used here only to record instants
independently. No material skew, so an `next_at` in the past is in the past for both clocks.

### 1.4 The scheduled PHASE 7.15 collection is untouched

Schedule `sched_80d2c221-1b6d-4da0-8f44-83a3fb59487a` — *"PHASE 7.15 follow-up — historical outbox
outcome collection (read-only)"* — is still `enabled: true`, still a one-time run, `nextRunAt`
2026-10-28 16:15:00Z, and its `updatedAt` (2026-10-27 17:48:45Z) predates this phase: it was neither
edited, paused, resumed nor run, and no duplicate schedule was created. It will now find the nine
already collected and will report them so; that is a consequence of this phase, not a change to it.

## 2. Pre-flight: the target set, re-read from the database (not from the report)

### 2.1 Every one of the nine was re-read, whole and un-abbreviated

All four tables contain **exactly** the nine historical rows (finance 2, commerce 1, production 2, hr 4)
and nothing else, so the whole table is shown rather than a filtered slice:

| # | database | row `id` (full) | `audit_id` (full) | `attempts` | `next_at` (UTC, original) | payload `actorId` | tenant | `payload->>'resource'` / `action` | payload `resourceId` |
|---|---|---|---|---|---|---|---|---|---|
| 1 | `finance_db` | `16d4cc10-d085-4465-80c1-6c999c3cb206` | `6b941e2e-e7f5-4c89-baba-4e0a073af158` | 100 | 2026-10-28 04:39:43.127 | `f7c1a0ed-5a86-4016-b2df-305a9ff3f4b1` | `tenant-test-1` | `financial.check-request` / `submit` | `564ec09c-c005-43d1-9252-e06a406eed4f` |
| 2 | `finance_db` | `73b6cd43-8694-451d-9d65-9614b8964821` | `37b00194-807c-448d-bc00-15023e7afdda` | 100 | 2026-10-28 04:39:43.141 | `0dbad125-ab3a-40eb-bec1-77e41b58725f` | `tenant-test-1` | `financial.check-request` / `approve` | `564ec09c-c005-43d1-9252-e06a406eed4f` |
| 3 | `commerce_db` | `7ee9ffd0-a011-44c9-a1fa-5111d923c3ee` | `c81dfa2c-12de-4154-a15c-f1df0c5e6ea2` | 100 | 2026-10-28 05:26:30.167 | `afd75341-0e95-431b-812f-21cf56089f8b` | `tenant-test-1` | `commerce.purchase_document` / `submit` | `8e8198cb-cf44-48b3-be73-2d6894668e97` |
| 4 | `production_db` | `b5906666-dbf0-4685-95cf-9a72cd4863fb` | `bd62be19-3578-49a7-8c3f-96d694d66b1d` | 100 | 2026-10-28 14:31:36.979 | `d3c1c183-27e7-4076-9d76-d2979df7bfdc` | `tenant-test-1` | `production.bom.change` / `submit` | `429c7dc3-edc8-4db7-96a3-17a5dc7a9a2b` |
| 5 | `production_db` | `4fd86f0b-6f6f-4716-9dea-aed013a7bbfc` | `5632115a-429d-410f-aadb-a5d669eec011` | 100 | 2026-10-28 14:33:47.022 | `f6877743-ca89-4a13-b599-4be789cd8671` | `tenant-test-1` | `production.bom.change` / `submit` | `76777513-b1d9-4d44-aed7-b610dcffa917` |
| 6 | `hr_db` | `6aabdfca-089d-4506-88b0-5817545ccb37` | `cee13ddc-a27c-431c-bbbc-efadaa903d57` | 72 | 2026-10-28 16:04:13.746 | `fe446738-fc86-4dcb-afe7-00f3a4a7f87e` | `tenant-test-1` | `hr.mission` / `approve` | `f2fa1a3c-0b6b-4f8b-9e36-4160e55eb7e0` |
| 7 | `hr_db` | `e8cc2d31-6118-487f-83e1-15e877ee3143` | `fe0af971-7eab-45f2-8a8a-57d48dd9c031` | 46 | 2026-10-28 16:05:15.299 | `93aa1e43-ec45-4d85-bc06-2fd2c9a133c2` | `tenant-test-1` | `hr.mission` / `submit` | `3a5d85bb-9313-43cb-a98d-b30717269b1d` |
| 8 | `hr_db` | `d008148b-e328-4186-b9b1-ed26481d4f0d` | `a010eca3-b701-4f74-a61b-5f18cb3fcc13` | 46 | 2026-10-28 16:05:15.448 | `ac63b312-9b3d-4181-80f2-f92634f9976d` | `tenant-test-1` | `hr.mission` / `approve` | `3a5d85bb-9313-43cb-a98d-b30717269b1d` |
| 9 | `hr_db` | `0d00bc9c-288a-4f35-b849-7e447cc92354` | `e33410d7-2e3f-4c03-a8fc-c111517ed7f5` | 45 | 2026-10-28 16:07:00.443 | `75ea9c74-3205-40bf-a5b5-b6eeda8fce68` | `tenant-test-1` | `hr.mission` / `approve` | `81faf844-5c01-4930-83c0-cedad7846bd8` |

**Against the PHASE 7.15 baseline: byte-identical.** Every `attempts` value equals the set 7.14 wrote and
7.15 re-measured (100/100/100/100/100/72/46/46/45) and every `next_at` equals 7.15's value to the
microsecond, so the hand-off between the two phases is verified rather than assumed. `due_now = 0` in all
four databases; the earliest row was still 5 h 14 m from its schedule.

### 2.2 Trigger audit — nothing else *could* have moved

`SELECT tgname, pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid = '"AuditOutbox"'::regclass AND NOT
tgisinternal` returns **0 rows** in all four tenant databases (and 0 on `core_db."AuditLog"`). The update
therefore cannot have side-effects: `UPDATE … SET next_at` is the only write the database performs.

### 2.3 The eligibility predicate, re-read from source — parked rows are NOT excluded

| relay | poll predicate | claim predicate | parked (`attempts = 100`) eligible? |
|---|---|---|---|
| Financial | `findMany({ where: { nextAt: { lte: now } } })` — `audit-outbox-relay.service.ts:109` | `updateMany({ where: { id, attempts: row.attempts, nextAt: { lte: now } } })` — `:237` | **yes** |
| Commerce | same — `commerce-audit-outbox-relay.service.ts:84` | same — `:205` | **yes** |
| HR | same — `hr-audit-outbox-relay.service.ts:84` | same — `:205` | **yes** |
| Production | same — `production-audit-outbox-relay.service.ts:85` | same — `:206` | **yes** |

No `attempts` filter exists on the read, so the five rows sitting at `attempts = 100` are discovered by an
ordinary due scan exactly like the four at 72/46/46/45. The park
(`REJECTED_PARK_AFTER_ATTEMPTS = 100`, `REJECTED_PARK_MS = 86_400_000`) is encoded purely as a **future
`next_at`** — the outbox has no `status` column — and the claim requires `attempts === row.attempts`, i.e.
the value the relay itself just read, which this phase never altered.

### 2.4 The one deviation from the reviewed evidence, identified and bounded

`core_db."AuditLog"` held **1267** rows at pre-flight against the **1266** PHASE 7.15 recorded. One row was
added in between, and it is neither one of the nine nor the probe:

| field | value |
|---|---|
| `auditId` | `581b9156-dd46-41c0-b439-c7363aed098a` |
| `createdAt` | 2026-10-27 20:50:13.955 — 1 h 28 m **after** 7.15's observation instant |
| `userId` / `actorIdSnapshot` | `super-admin-user` / `NULL` |
| `tenantId` / `resourceType` / `action` | `NULL` / `auth` / `login` |

It is an ordinary administrator login on the synchronous audit path. Three independent counts confirm it
touches nothing this phase acts on: `nine_in_trail = 0`, `rows_with_snapshot = 1` (still only the probe)
and `userId IS NULL = 372` (the login row carries a real user, so it does not inflate the unlinked count).
**Judgement recorded:** the stop-rule exists to catch a change to a *premise* of the operation — a target
row moved, a trigger appeared, the predicate changed, the wrong cluster was reached. None of that
happened: every premise was re-verified from the live database rather than inherited from 7.15 (sections
1–2.3), so the phase proceeded and records the delta here instead of claiming the environment was frozen.
Section 6.2 quantifies it in the digest pair.

## 3. The mutation — 9 rows, 4 independent transactions, one column

### 3.1 The exact statement, and why it could not have touched anything else

Every one of the nine rows was advanced by one statement of this shape (the finance pair is shown; the
commerce, production and hr files are identical except for the values):

```sql
BEGIN;
DO $$
DECLARE n int; total int := 0;
BEGIN
  UPDATE "AuditOutbox"
     SET next_at = CURRENT_TIMESTAMP - INTERVAL '30 seconds'
   WHERE id        = '16d4cc10-d085-4465-80c1-6c999c3cb206'
     AND audit_id  = '6b941e2e-e7f5-4c89-baba-4e0a073af158'
     AND attempts  = 100
     AND next_at   = TIMESTAMPTZ '2026-10-28 04:39:43.127+00'
     AND tenant_id = 'tenant-test-1'
     AND payload->>'actorId' = 'f7c1a0ed-5a86-4016-b2df-305a9ff3f4b1';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION '7.15A ABORT finance row 1 (6b941e2e): affected %, expected 1', n; END IF;
  total := total + n;
  -- ... the second finance row, with its own exact six-field precondition ...
  RAISE NOTICE '7.15A finance_db TRANSACTION GUARD PASSED: % of 2 rows advanced', total;
END $$;
COMMIT;
```

Four properties, each of them checkable in the text itself:

1. the `SET` list contains **one** column — `next_at`; there is no other assignment anywhere;
2. the predicate is a full conjunction, so a row is touched only if `id`, `audit_id`, `attempts`, the
   *original* `next_at`, `tenant_id` **and** the payload's `actorId` all still match the 7.15 baseline; a
   single drifted field would have matched nothing, `n` would have been 0 and the guard would have aborted
   the transaction outside the "all nine" claim;
3. `RAISE EXCEPTION` inside the `DO` block aborts the whole database transaction, and psql ran with
   `ON_ERROR_STOP=1`, so a mismatch could not have been followed by the `COMMIT`;
4. no row is addressed by an abbreviated id, a tenant-wide slice or an `attempts`-based class — "all parked
   rows" appears nowhere.

The written value is the one the phase was authorised to choose: `CURRENT_TIMESTAMP - INTERVAL '30
seconds'` — i.e. deliberately in the **past relative to the database's own clock**, not a fixed date, so
the acceleration cannot be defeated by a clock offset.

### 3.2 Transaction outcomes, per database — all four committed

| database | rows targeted | guard result (as printed by the session) | committed | independent confirmation |
|---|---|---|---|---|
| `finance_db` | 2 | `TRANSACTION GUARD PASSED: 2 of 2 rows advanced` | **yes** | both rows were claimed and deleted by the relay ≈ 6 s later (section 4) |
| `commerce_db` | 1 | `TRANSACTION GUARD PASSED: 1 of 1 row advanced` | **yes** | the row was claimed and deleted by the relay |
| `production_db` | 2 | `TRANSACTION GUARD PASSED: 2 of 2 rows advanced` | **yes** | both rows claimed and deleted by the relay |
| `hr_db` | 4 | `TRANSACTION GUARD PASSED: 4 of 4 rows advanced` | **yes** | all four rows claimed and deleted by the relay |

Four **independent** databases, therefore four independent transactions: nothing here is claimed as atomic
across them. What is claimed is stronger and simpler — every one of the four committed, because the relay
could only have seen and removed all nine rows from committed state (an uncommitted `UPDATE` holds the row
lock and exposes nothing). Corroboration: `pg_stat_activity` contains **no** `idle in transaction` backend
on any Dev database afterwards, so no uncommitted transaction was left behind by any of the four sessions.

### 3.3 Original and new `next_at`, per row — with the one thing this phase could not measure

| # | database | `audit_id` | original `next_at` (UTC, measured) | new `next_at` (UTC, derived)\* | effect |
|---|---|---|---|---|---|
| 1 | `finance_db` | `6b941e2e-e7f5-4c89-baba-4e0a073af158` | 2026-10-28 04:39:43.127 | ≈ 2026-10-27 23:25:08.1 | advanced by **5 h 14 m 35 s** |
| 2 | `finance_db` | `37b00194-807c-448d-bc00-15023e7afdda` | 2026-10-28 04:39:43.141 | ≈ 2026-10-27 23:25:08.1 | advanced by **5 h 14 m 35 s** |
| 3 | `commerce_db` | `c81dfa2c-12de-4154-a15c-f1df0c5e6ea2` | 2026-10-28 05:26:30.167 | ≈ 2026-10-27 23:25:08.1 | advanced by **6 h 01 m 22 s** |
| 4 | `production_db` | `bd62be19-3578-49a7-8c3f-96d694d66b1d` | 2026-10-28 14:31:36.979 | ≈ 2026-10-27 23:25:08.1 | advanced by **15 h 06 m 29 s** |
| 5 | `production_db` | `5632115a-429d-410f-aadb-a5d669eec011` | 2026-10-28 14:33:47.022 | ≈ 2026-10-27 23:25:08.1 | advanced by **15 h 08 m 39 s** |
| 6 | `hr_db` | `cee13ddc-a27c-431c-bbbc-efadaa903d57` | 2026-10-28 16:04:13.746 | ≈ 2026-10-27 23:25:08.1 | advanced by **16 h 39 m 06 s** |
| 7 | `hr_db` | `fe0af971-7eab-45f2-8a8a-57d48dd9c031` | 2026-10-28 16:05:15.299 | ≈ 2026-10-27 23:25:08.1 | advanced by **16 h 40 m 07 s** |
| 8 | `hr_db` | `a010eca3-b701-4f74-a61b-5f18cb3fcc13` | 2026-10-28 16:05:15.448 | ≈ 2026-10-27 23:25:08.1 | advanced by **16 h 40 m 07 s** |
| 9 | `hr_db` | `e33410d7-2e3f-4c03-a8fc-c111517ed7f5` | 2026-10-28 16:07:00.443 | ≈ 2026-10-27 23:25:08.1 | advanced by **16 h 41 m 52 s** |

\* The new value is a derivation from the transaction's own instant, admissible range
**2026-10-27 23:25:07.6Z – 23:25:13.8Z** — the disclosure immediately below states exactly why it is not a
measured number.

**Disclosure — the original column is a measurement, the new column is a derivation.** The original values
are the exact values read out of the database during the pre-flight (and are byte-identical to 7.15's).
The new values are `CURRENT_TIMESTAMP - INTERVAL '30 seconds'` evaluated at each transaction's own start
instant, which is bounded — not guessed — as follows: the host clock immediately before the four sessions
was **2026-10-27 23:25:37.905Z**; `docker exec` round trip measured **153–207 ms** (three runs), so no
transaction began before **23:25:38.06Z**; and the first durable audit row of the batch was written at
**23:25:44.131Z**, so every transaction had committed before then. That places each new `next_at`
inside **23:25:07.6Z ≤ new next_at ≤ 23:25:13.8Z**, best estimate **23:25:08.1Z**.

Why the exact microseconds were not captured: the relay removed all nine rows **≈ 6 s** after commit
(section 4) — before this phase's own post-commit read — and the server records no statement log
(`log_statement = none`, `logging_collector = off`, `log_min_duration_statement = -1`), so no independent
copy of the written value exists anywhere. The value's *function* is nevertheless fully proven: it was in
the past for the relay's clock, and the relay acted on it within one poll. No second write was attempted
to "measure" it, because that would have been a second unauthorised mutation.

### 3.4 Confirmation that only `next_at` was changed

| field | evidence of invariance |
|---|---|
| `next_at` | **the only column in the `SET` list** (section 3.1) and the only field whose value changed |
| `id`, `audit_id` | preconditions of the update, and the relay dispatched each row under **its own** `auditId` (section 5) |
| `tenant_id` | precondition `= 'tenant-test-1'`; the resulting audit rows carry `tenantId = tenant-test-1` |
| `payload` (any key) | precondition on `payload->>'actorId'`; and the relay forwards `row.payload` verbatim, so the audit rows reproducing `resource`/`action`/`resourceId`/`actorId` exactly (section 5) are a downstream proof that the payload was unaltered |
| `attempts` | appears in **no** `SET` list; it was a precondition (`= 100 / 72 / 46 / 46 / 45`) and the relay's claim requires the value it read. Honest limit: because the success path deleted the rows, no post-update reading of `attempts` survives — its invariance rests on the statement text and the precondition, not on a measurement |
| `created_at` | appears in **no** `SET` list, so no statement assigned to it; unlike `payload`, it has no relay-side consequence, so the pre-flight read is also its last measurement — the same honest limit as `attempts` |

The relay's own behaviour is the second half of the argument: `recorded` → `delete` is the **only** path
that removes a row, and a row deleted by the claim or by a phase-side statement is impossible — this phase
issued no `DELETE`.

## 4. Relay processing — the existing loop, untouched

Nothing was restarted, invoked, replayed or re-triggered. The nine rows became due and the **already
running** relays discovered them on their next ordinary poll:

| fact | value |
|---|---|
| service state during the whole phase | pm2 `ariya-api` **online**, pid 15568, `restarts = 30` (same before and after), uptime 5 h |
| manual invocation of a relay | none — `relay()`, `relayOne()`, `claim()` were never called from outside the process |
| poll cadence / batch / claim lease | 10 s / 50 / 30 s (source constants), proven live before the write (section 1.2) |
| write committed (derived) | ≈ 2026-10-27 23:25:38.1Z (section 3.3) |
| first event dispatched | 2026-10-27 23:25:44.131Z |
| last event dispatched | 2026-10-27 23:25:44.214Z |
| end-to-end latency | **≈ 6.0 s**, i.e. inside the very next poll tick |
| observation window | 2026-10-27 23:25:38Z → **23:29:14Z** (3 m 36 s), entirely read-only after the write; re-confirmed unchanged at **23:36:35Z** (11 m after the write) |
| rows re-modified to force progress | **none** — no second acceleration, no second attempt, no retry |
| tenant outboxes at window close | **0 rows in all four**, `due_now = 0`, `attempts >= 100` = 0 |
| Core trail at window close | **1276** rows, stable from 23:25:44 to 23:29:14 |

Snapshot of the outbox state at the close of the window, read once per database:

```
finance_db      total=0 due_now=0 attempts_ge_100=0
commerce_db     total=0 due_now=0 attempts_ge_100=0
production_db   total=0 due_now=0 attempts_ge_100=0
hr_db           total=0 due_now=0 attempts_ge_100=0
```

Corroborating the committed deletes at the table level: `pg_stat_user_tables` for `AuditOutbox` reports
`n_live_tup = 0` in all four databases, with `n_tup_ins = n_tup_del` per database (5/5, 8/8, 4/4, 10/10) —
every row ever inserted into these four outboxes, historical and today's, has been consumed by a relay
outcome, and none is stranded.

## 5. Outcome per event — 9 of 9 `AUDIT PERSISTED`

Each row was verified individually against the five criteria PHASE 7.15 section 7 fixed in advance: exactly one
durable row, `userId` NULL (or the actor, if re-created), `actorIdSnapshot` equal to the payload's
`actorId`, outbox row gone, no parked residue.

| # | database | `audit_id` | `auditLogId` (durable row) | `userId` | `actorIdSnapshot` = payload `actorId`? | tenant / resource / action preserved? | outbox row | duplicate rows | dispatched at (UTC) | final status |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `finance_db` | `6b941e2e-e7f5-4c89-baba-4e0a073af158` | `0fbb4b1d-dffc-4fc0-8be3-f32a405bf6f8` | `NULL` | **yes** — `f7c1a0ed-5a86-4016-b2df-305a9ff3f4b1` | yes — `tenant-test-1` / `financial.check-request` / `submit` | **gone** | 1 (not ≥ 1) | 23:25:44.139 | **AUDIT PERSISTED** |
| 2 | `finance_db` | `37b00194-807c-448d-bc00-15023e7afdda` | `40639718-68d6-4a0f-a837-e9bd88a96880` | `NULL` | **yes** — `0dbad125-ab3a-40eb-bec1-77e41b58725f` | yes — `tenant-test-1` / `financial.check-request` / `approve` | **gone** | 1 | 23:25:44.171 | **AUDIT PERSISTED** |
| 3 | `commerce_db` | `c81dfa2c-12de-4154-a15c-f1df0c5e6ea2` | `c6b73e43-344a-404f-83c0-709aab995414` | `NULL` | **yes** — `afd75341-0e95-431b-812f-21cf56089f8b` | yes — `tenant-test-1` / `commerce.purchase_document` / `submit` | **gone** | 1 | 23:25:44.142 | **AUDIT PERSISTED** |
| 4 | `production_db` | `bd62be19-3578-49a7-8c3f-96d694d66b1d` | `719e3541-c712-401b-b3bc-c7d75448f132` | `NULL` | **yes** — `d3c1c183-27e7-4076-9d76-d2979df7bfdc` | yes — `tenant-test-1` / `production.bom.change` / `submit` | **gone** | 1 | 23:25:44.144 | **AUDIT PERSISTED** |
| 5 | `production_db` | `5632115a-429d-410f-aadb-a5d669eec011` | `1b85514e-cc9f-45f9-ab19-912ab436ee60` | `NULL` | **yes** — `f6877743-ca89-4a13-b599-4be789cd8671` | yes — `tenant-test-1` / `production.bom.change` / `submit` | **gone** | 1 | 23:25:44.174 | **AUDIT PERSISTED** |
| 6 | `hr_db` | `cee13ddc-a27c-431c-bbbc-efadaa903d57` | `08f3f58f-8b38-4e88-a450-6a96fe4e6145` | `NULL` | **yes** — `fe446738-fc86-4dcb-afe7-00f3a4a7f87e` | yes — `tenant-test-1` / `hr.mission` / `approve` | **gone** | 1 | 23:25:44.143 | **AUDIT PERSISTED** |
| 7 | `hr_db` | `fe0af971-7eab-45f2-8a8a-57d48dd9c031` | `66bb9a0b-119a-48d4-b5d8-949f115daec0` | `NULL` | **yes** — `93aa1e43-ec45-4d85-bc06-2fd2c9a133c2` | yes — `tenant-test-1` / `hr.mission` / `submit` | **gone** | 1 | 23:25:44.176 | **AUDIT PERSISTED** |
| 8 | `hr_db` | `a010eca3-b701-4f74-a61b-5f18cb3fcc13` | `c0d29eee-a3d6-4e07-819e-d7e81701e7ae` | `NULL` | **yes** — `ac63b312-9b3d-4181-80f2-f92634f9976d` | yes — `tenant-test-1` / `hr.mission` / `approve` | **gone** | 1 | 23:25:44.195 | **AUDIT PERSISTED** |
| 9 | `hr_db` | `e33410d7-2e3f-4c03-a8fc-c111517ed7f5` | `4ece617c-da7f-4a28-b66b-d354abc095a5` | `NULL` | **yes** — `75ea9c74-3205-40bf-a5b5-b6eeda8fce68` | yes — `tenant-test-1` / `hr.mission` / `approve` | **gone** | 1 | 23:25:44.214 | **AUDIT PERSISTED** |

**Summary: 9 of 9 `AUDIT PERSISTED`, 0 `PENDING`, 0 `FAILED/INCONCLUSIVE`.** The `duplicate rows` column is
the idempotency assertion: `count(*) = 1` per `auditId` (not `>= 1`), read by grouping the trail on
`auditId` — so the duplicate-delivery path produced **no** second row anywhere. Each `auditLogId` above is
independently corroborated by the relay's own log line for that event (section 7).

## 6. Aggregate after-image, against the PHASE 7.14 prediction

### 6.1 The counts

| measurement | 7.14 pre-write baseline | PHASE 7.15 (18:21:57Z) | **7.15A pre-write** (23:22:03Z) | **7.15A post-write** (23:29:14Z) | 7.15's predicted end state |
|---|---|---|---|---|---|
| `AuditLog` rows | 1265 (+1 probe) = 1266 | 1266 | 1267 | **1276** | 1275 |
| rows with `actorIdSnapshot` NOT NULL | 1 (probe) | 1 | 1 | **10** | **10** ✅ |
| rows with `userId IS NULL` | 372 | 372 | 372 | **381** | **381** ✅ |
| the nine in the trail | 0 | 0 | 0 | **9** | 9 ✅ (delta) |
| 7.14 probe row | 1 | 1 | 1 | **1** | preserved ✅ |
| `finance_db` outbox | — | 2 | 2 | **0** | 0 ✅ |
| `commerce_db` outbox | — | 1 | 1 | **0** | 0 ✅ |
| `production_db` outbox | — | 2 | 2 | **0** | 0 ✅ |
| `hr_db` outbox | — | 4 | 4 | **0** | 0 ✅ |

The two absolute figures that could have gone wrong and did not: **snapshot rows 1 → 10** and **`userId IS
NULL` 372 → 381** — each exactly `+9`, each an independent confirmation that all nine wrote the
unlinked-but-snapshotted shape. The trail total is **1276** rather than 7.15's predicted 1275 because of
the single unrelated `auth/login` row identified in section 2.4: the **delta** is exactly `+9` either way.

### 6.2 Digests (same expression as PHASE 7.14/7.15, so they are comparable)

| state | rows excluding the probe | digest | all rows | digest |
|---|---|---|---|---|
| 7.14 pre-write baseline | 1265 | `f0d24d8662757063d50ba9aaa06fd3f3` | — | — |
| PHASE 7.15 observation | 1265 | `f0d24d8662757063d50ba9aaa06fd3f3` | 1266 | `b87d4db4063660ef9aa3f785c5c00b84` |
| **7.15A pre-write** | 1266 | `85b265fc6ad52dbe063afe77c92d4004` | 1267 | `fd8cc1b877f152a7dc9d8cd29c5eb12b` |
| **7.15A post-write** | 1275 | `ffbc8f39b893a30027c8028adf6c9d55` | 1276 | `ec74371baa6914a4b5a81890193c3c6a` |

The pre-write pair differs from 7.15's by exactly the one login row (section 2.4) — that is the whole
difference, and it is the same in both columns, which is how a single unrelated row is distinguishable from
a partial write. The post-write pair differs from the pre-write pair by exactly the nine events.

## 7. The relay's own log — the expected actor-unlinked success path, 9 times

Evidence file: the bytes appended to `E:\Ariya-Dev\logs\api-combined-2.log` after its pre-write length
(38,379,280 bytes) were captured to `%TEMP%\aria-715a\715a-log-window.txt` (**28,765** bytes, log pid
**18180** — the child process that owns port 13001 and holds the four tenant pools, spawned by the
pm2-managed wrapper pid 15568).

| pattern | count | reading |
|---|---|---|
| `"level":40` (warn) | **9** | one per event, all of them the designed fallback |
| `"level":50`/`60` (error/fatal) | **0** | no error at all was logged by the API |
| `stage":"record.actor.unlinked` | **9** | the 7.13/7.14 success path |
| `AuditLog_userId_fkey` (`P2003`) | **9** | the refused *primary* insert that triggers the single fallback |
| `relay.rejected` | **0** | no deterministic rejection |
| `relay.conflict` | **0** | no identity collision |
| `relay.rejected.parked` / `relay.payload.parked` / `relay.claim.failed` | **0** | nothing was parked, nothing failed to claim |
| `Error reading … audit outbox` | **0** | the poll itself never failed |

Per event, the log binds the row to its `auditId`, its `auditLogId`, its actor and **its own relay**
(the file name in the Prisma stack):

| # | at (UTC) | `audit_id` | `auditLogId` | `actorId` | relay that dispatched it |
|---|---|---|---|---|---|
| 1 | 23:25:44.139 | `6b941e2e-…-4e0a073af158` | `0fbb4b1d-…-f32a405bf6f8` | `f7c1a0ed-…` | `modules/financial/audit-outbox-relay.service.ts` |
| 2 | 23:25:44.171 | `37b00194-…-15023e7afdda` | `40639718-…-e9bd88a96880` | `0dbad125-…` | `modules/financial/audit-outbox-relay.service.ts` |
| 3 | 23:25:44.142 | `c81dfa2c-…-f1df0c5e6ea2` | `c6b73e43-…-709aab995414` | `afd75341-…` | `modules/commerce/commerce-audit-outbox-relay.service.ts` |
| 4 | 23:25:44.144 | `bd62be19-…-96d694d66b1d` | `719e3541-…-c7d75448f132` | `d3c1c183-…` | `modules/production/production-audit-outbox-relay.service.ts` |
| 5 | 23:25:44.174 | `5632115a-…-a5d669eec011` | `1b85514e-…-912ab436ee60` | `f6877743-…` | `modules/production/production-audit-outbox-relay.service.ts` |
| 6 | 23:25:44.143 | `cee13ddc-…-efadaa903d57` | `08f3f58f-…-6a96fe4e6145` | `fe446738-…` | `modules/hr/hr-audit-outbox-relay.service.ts` |
| 7 | 23:25:44.176 | `fe0af971-…-57d48dd9c031` | `66bb9a0b-…-949f115daec0` | `93aa1e43-…` | `modules/hr/hr-audit-outbox-relay.service.ts` |
| 8 | 23:25:44.195 | `a010eca3-…-5f18cb3fcc13` | `c0d29eee-…-d7e81701e7ae` | `ac63b312-…` | `modules/hr/hr-audit-outbox-relay.service.ts` |
| 9 | 23:25:44.214 | `e33410d7-…-c111517ed7f5` | `4ece617c-…-d354abc095a5` | `75ea9c74-…` | `modules/hr/hr-audit-outbox-relay.service.ts` |

**Why the warn is a success, not a failure.** In `platform-audit.service.ts` the primary insert at line 179
is deliberately attempted **with** the relational `userId`; when PostgreSQL answers with the actor
constraint's own name, the single permitted fallback re-inserts the same row with `userId` dropped and
`actorIdSnapshot` intact, then logs `stage: 'record.actor.unlinked'` and returns `status: 'recorded'`
(lines 200–220). That is precisely the sequence in the log — one `P2003` on `AuditLog_userId_fkey`, one
fallback, `recorded` — and it is the same live signature PHASE 7.14 §8.1 recorded for its single probe.
Nine such warnings and **zero** level-50 entries means every one of the nine took the intended path.

## 8. What this phase did *not* do — with the check behind each line

| confirmation | evidence |
|---|---|
| no service was restarted or reconfigured | pm2 `ariya-api` **online**, pid **15568**, `restarts = 30`, uptime 5 h — identical readings before and after; `ariya-web` untouched (pid 21156, `restarts = 1`, 25 h) |
| no relay was invoked, replayed or triggered | the phase issued SQL and `SELECT`s only; `relay()`, `relayOne()`, `claim()`, `reschedule()` were never called from outside the process, and nothing in the phase can reach pm2 or HTTP |
| no manual replay, acknowledgement or deletion | **no `DELETE` statement was issued at all**; the nine outbox rows were removed by the relay's `recorded` path, proven by the nine `record.actor.unlinked` log lines and the nine durable rows that path produces |
| no schema, migration, role or permission change | no DDL of any kind; `_prisma_migrations` newest row is still `20261027204500_audit_log_actor_id_snapshot` @ 2026-10-27 17:48:47Z |
| no Production access | only `ariya-dev-postgres` (system identifier `7696399482676613158`) was queried; the ERP cluster was touched once, **read-only**, to read its system identifier and prove it is a *different* cluster |
| no Git state change | HEAD `6ebdb4cab95fe757caa791705449156e3ca13481`, branch `ui-redesign`, **0 staged, 0 stashes**; porcelain count unchanged by everything except this report file |
| no test suite, migration or backfill re-run | none was invoked; the 7.14 dry-run backfill (894 recoverable / 371 unrecoverable) remains un-applied and untouched |
| the 7.14 probe row preserved | still present exactly once, still the only row that had a snapshot before this phase, never deleted, acknowledged or rewritten |
| no artifacts left in the repository | every SQL file and log extract of this phase lives under `%TEMP%\aria-715a\` (section 10); the repository gains exactly one file — this report |

## 9. Limits and what this phase does **not** claim

1. **The new `next_at` microseconds were not captured** (section 3.3): the relay deleted the rows ≈ 6 s after
   commit and the server logs no statements. The value is recorded as the exact expression
   `CURRENT_TIMESTAMP - INTERVAL '30 seconds'` with a measured bound, not as a fabricated timestamp.
2. **`attempts` and `created_at` have no post-write reading** either — the same deletion is the cause. Their
   invariance rests on the statement text (they appear in no `SET` list) and on their role as preconditions,
   not on a measurement.
3. **This is not an atomic operation across four databases** and is not described as one: four independent
   databases cannot share a transaction, and the phase reported them separately (section 3.2).
4. **The acceleration is not the fix.** Changing `next_at` only moved the schedule; what is verified here is
   that the deployed 7.13 code, running unchanged, wrote all nine rows correctly when they finally became due.
5. **No platform-wide or Production acceptance is implied.** The PHASE 7.8 matrix and the ERP/Production
   stack were not exercised, and no broad suite was re-run.
6. **The unrelated trail growth is not evidence about the defect**: the one added `auth/login` row
   (section 2.4) is ordinary Dev usage arriving through a different code path.
7. **Nothing was done about the 371 unrecoverable historical rows**, the un-applied backfill, or the
   watcher's rebuild trigger — all outside this phase's authorisation.
8. **No second intervention is authorised or performed**: if any of the nine had still been pending at the
   close of the window, this report would have stopped at the evidence; none was.

## 10. Writes and artifacts of this phase

**To the data — the only writes:**

- 9 × `UPDATE "AuditOutbox" SET next_at = CURRENT_TIMESTAMP - INTERVAL '30 seconds'`, one statement per
  row, each with its own six-field precondition, grouped as **4 transactions** (finance 2, commerce 1,
  production 2, hr 4), each guarded and each committed. Nothing else was written: no `INSERT`, no `DELETE`,
  no `UPDATE` of any other column, no DDL, no Core write made by this phase (the nine trail rows are the
  relay's, not this phase's).

**To the filesystem — the repository gains one file:**

- `docs/reports/PHASE-7.15A-ACCELERATED-OUTBOX-OUTCOMES.md` (this report).

**Outside the repository (raw evidence, kept for audit):** `%TEMP%\aria-715a\` —

| file | what it holds |
|---|---|
| `715a-preflight-tenant.sql` / `715a-preflight-core.sql` | the read-only pre-flight (identity, columns, triggers, the nine, the trail before-state, the actor lookup) |
| `715a-trail-delta.sql` | the identification of the one unrelated trail row (section 2.4) |
| `715a-other-dbs.sql`, `715a-other-dbs2.sql` | the "which databases even have an outbox" check |
| `715a-pgss.sql` | the (negative) `pg_stat_statements` liveness probe — recorded so no one repeats it |
| `715a-advance-finance.sql`, `715a-advance-commerce.sql`, `715a-advance-production.sql`, `715a-advance-hr.sql` | the four authorised transactions, verbatim — the durable record of what was executed |
| `715a-verify-tenant.sql`, `715a-verify-core.sql` | the post-write verification (outbox state, per-event durable evidence) |
| `715a-log-appended.txt`, `715a-log-window.txt` | the relay log bytes appended between the pre-write offset and the close of the window |

No service was stopped, started or reconfigured; the API remained `online` with `restarts = 30` throughout;
no test suite, migration, backfill or relay pass was triggered; no `git` state-changing command was issued.

## 11. Conclusion

**The nine historical events are resolved, individually and durably.** Each of the nine original `auditId`
values now has exactly one `core_db."AuditLog"` row, written with `userId = NULL` and an `actorIdSnapshot`
byte-identical to the actor in its own outbox payload, carrying the original tenant, resource and action;
each of the nine outbox rows is gone; all four tenant outboxes are empty; and the relay logged the intended
`record.actor.unlinked` outcome nine times with zero rejections, zero conflicts, zero parks and zero errors.

| criterion (PHASE 7.15 section 7) | result |
|---|---|
| exactly one durable row per `auditId` | 9/9 |
| `userId IS NULL` (actor still absent from `"User"`) | 9/9 |
| `actorIdSnapshot` equals the payload `actorId` | 9/9 |
| outbox row removed by the relay's success path | 9/9 |
| no parked residue / no conflict / no rejection | 9/9 |
| tenant, resource and action preserved | 9/9 |
| duplicate delivery created no second row | 9/9 |
| aggregate: snapshot rows 1 → 10, unlinked 372 → 381, outboxes 4/1/2/2 → 0 | exact |

**The actor-identity defect is therefore closed at the data level for the nine historical events** — the
same conclusion PHASE 7.15 deferred because it could not observe the outcomes before its schedule. The
acceleration itself proved nothing on its own, as the phase's success criterion insisted: the evidence is
the nine durable rows and the log path that produced them.

The scheduled PHASE 7.15 collection remains enabled and unchanged, and no follow-on work was started: no
publisher assertions, no live harness, no outbox backfill, no schema or source change, and nothing in
Production. Any further work — including filling PHASE 7.15's own section 11 table from this evidence —
requires an explicit new authorisation.









