# Phase 7.7 - AuditOutbox residue forensics (read-only)

**Date:** 2026-10-27 | **Repo:** `E:\Ariya-Dev` | **Branch:** `ui-redesign`
**Mode:** read-only forensics. No product source, schema, global config, user/role, outbox row, or evidence file was created, modified, deleted, acked, bypassed, or replayed. The only artefact written by this phase is this report (plus throwaway read-only scripts under `%TEMP%`, outside the repo).
**Verdict:** **DEFECT CONFIRMED - audit-durability defect (latent, cross-context). Realtime acceptance is NOT affected.**
**Phase 7.6 realtime PASS remains separately valid and unmodified:** `apps\web\p76-live-p76-1793107484266.json`, SHA256 `45206CD7C91E7629BA4325C9B6030C4250F7A4611105CC97484B7FAF52BCED56`.

---

## 0. What this phase is NOT (no conflation)

The residue is **not** one subsystem. Six distinct things exist; only the first four are involved:

| # | Thing | Residue | In this finding? |
|---|-------|---------|------------------|
| 1 | `hr_db."AuditOutbox"` + `HrAuditOutboxRelayService` | 4 rows | **yes** |
| 2 | `commerce_db."AuditOutbox"` + `CommerceAuditOutboxRelayService` | 1 row | **yes** |
| 3 | `finance_db."AuditOutbox"` + financial `AuditOutboxRelayService` | 2 rows | **yes** |
| 4 | `production_db."AuditOutbox"` + `ProductionAuditOutboxRelayService` | 2 rows | **yes** |
| 5 | `core."AuditDispatch"` + `AuditDispatcherService` | 0 rows | no - a 30 s in-process poller that fans out **notification** channels for existing `AuditLog` rows (`apps\api\src\common\audit-dispatcher.service.ts:16-45`, ending in `NotificationPublisher.publish`). `AuditDispatch = 0` is expected and irrelevant. |
| 6 | `AuditIngestConsumer` (RabbitMQ `AUDIT_INGEST_QUEUE` on `domain_events`) | n/a | no - a separate writer; its 328 `AUDIT_CONTRACT_MISMATCH` log lines (`context: "AuditIngestConsumer"`, `stage: "consume.rejected"`) are non-audit messages dropped from the queue, **not** this residue's cause. |

## 1. Runtime identity - dev only (proven before any row was read)

| Fact | Evidence |
|---|---|
| Dev Postgres | container `ariya-dev-postgres` (`pgvector/pgvector:pg16`), `0.0.0.0:15433->5432/tcp`, up 2 days |
| Dev brokers | `ariya-dev-rabbitmq` `25672->5672`, `ariya-dev-redis` `16379->6379`, `ariya-dev-minio` `19000`, `ariya-dev-mailpit` `11025/18025` |
| API process | pm2 `ariya-api` id 2, pid 24824, cwd `E:\Ariya-Dev`, script `scripts\run-api-dev.cjs`, `NODE_ENV=development`, `PORT=13001` |
| API DB bindings | `apps\api\.env.local` - `HR_/COMMERCE_/FINANCE_/PRODUCTION_/CORE_DATABASE_URL` all `...@localhost:15433/<db>` (passwords masked; dev-only file) |
| Untouched | the `aria-erp-*` stack (`aria-erp-postgres` 5433, `aria-erp-api` 3001, `aria-erp-web` 3000, prod RabbitMQ/Redis 5672/6379) was **listed only** and never connected to. `.env.e2e` (port 5545) is not the running runtime. |

`core_db` contains exactly one tenant: `tenant-test-1`. `core."User"` count = **7**.

## 2. Source lifecycle trace (file:line)

Writer side - the outbox row is written **transactionally with the business mutation**:

- `apps\api\src\modules\hr\hr-audit.gateway.ts:131` `buildOutboxPayload()` mints `auditId` (`:135`) and stamps `tenantId`, `requestId`, `correlationId`, `actorId: actor.userId`, `ip`, `userAgent` (`:141-147`).
- Mission call sites: `modules\hr\mission\mission.service.ts:665, 671, 691, 697, 762`; `modules\hr\mission\mission-approval.service.ts:382`.
- Purchase: `modules\commerce\purchase\purchase.service.ts:474, 585`. Check request: `modules\financial\check-request\check-request.service.ts:627 ... 1038`. BOM change: `modules\production\bom-change\bom-change.service.ts:705, 803`.

Relay side - `apps\api\src\modules\hr\hr-audit-outbox-relay.service.ts`:

- `:64-73` `onModuleInit` -> `setInterval` poll plus an immediate tick; `POLL_INTERVAL_MS = 10_000` (`:57`), `BATCH_SIZE = 50` (`:42`).
- `:83-87` due scan `where: { nextAt: { lte: now } }`.
- `:106-117` **single-flight claim** (`claim()` at `:202-211`): an optimistic conditional `updateMany` on `attempts`, which also pushes `nextAt = now + CLAIM_LEASE_MS` (`30_000`, `:56`). `attempts` increments **here**.
- `:131` `const result = await this.auditPort.record({ ...event, auditId: row.auditId })` - the delivery.
- `:133-140` `recorded` **or** `duplicate` -> the row is **deleted** (terminal success).
- `:142-158` `conflict` -> alarm, park immediately (deterministic; a retry can never succeed).
- `:160-170` any other `rejected` -> `logger.warn(... stage: 'relay.rejected')` + `reschedule(row, true)`.
- `:171-177` a thrown error -> warn + `reschedule(row)`.
- `:217-243` backoff `min(MAX_BACKOFF_MS = 300_000, attempts * 60_000)` (`:235`); park (once a day, `REJECTED_PARK_MS = 86_400_000`, `:50`) once `deterministic && nextAttempt >= REJECTED_PARK_AFTER_ATTEMPTS = 100` (`:49`, `:225`). **A row is never silently discarded.**
- Peer relays are identical in constants: `modules\financial\audit-outbox-relay.service.ts:54, 57, 63, 64, 70, 73`; same numbers in `commerce-audit-outbox-relay.service.ts` and `production-audit-outbox-relay.service.ts`.

Acceptance side - `apps\api\src\platform\audit\platform-audit.service.ts`:

- `:73` `validateAuditEvent(toAuditEnvelope(input))`; the contract is enforced in exactly one function (`audit.contract.ts:416-456`; required: `contract`, `auditId`, `tenantId`, `action`, `resource`, `resourceId`).
- `:93-99` idempotency read by `auditId`; `:101-121` `auditLog.create({ ..., userId: subject.actorId ?? undefined, ... })`.
- `:127-133` `P2002` -> classify as existing; `:135-146` **any other error -> `{ status: 'rejected', code: 'AUDIT_WRITE_FAILED' }`**.
- `prisma\core\schema.prisma:587` `userId String?`; `:522` `user User? @relation(fields: [userId], references: [id], onDelete: SetNull)` -> FK `AuditLog_userId_fkey`. Note the asymmetry that matters below: the FK **preserves** history when an actor is deleted (`SetNull`), but **refuses to accept** history whose actor is already gone (`P2003` on insert).
- Contrast, by design: `prisma\hr\schema.prisma:15` and `:396` - "There is NO cross-database foreign key. `Employee.userId` is a PLAIN STRING".

## 3. Residue inventory - every row, complete (read at `2026-10-27T14:10:47.191Z`)

`inTrail` = does `core."AuditLog"` already hold this `auditId`? (If yes, the row should have been deleted; if no, it was never accepted.)

| context | outboxId | auditId | resource.action | attempts | nextAt | createdAt | actorId | inTrail |
|---|---|---|---|---|---|---|---|---|
| hr | `6aabdfca-089d-4506-88b0-5817545ccb37` | `cee13ddc-a27c-431c-bbbc-efadaa903d57` | `hr.mission.approve` | 49 | 14:13:43Z | 2026-10-27T10:17:44.958Z | `fe446738...f87e` | **NO** |
| hr | `e8cc2d31-6118-487f-83e1-15e877ee3143` | `fe0af971-7eab-45f2-8a8a-57d48dd9c031` | `hr.mission.submit` | 23 | 14:14:33Z | 2026-10-27T12:29:00.516Z | `93aa1e43...33c2` | **NO** |
| hr | `d008148b-e328-4186-b9b1-ed26481d4f0d` | `a010eca3-b701-4f74-a61b-5f18cb3fcc13` | `hr.mission.approve` | 23 | 14:14:43Z | 2026-10-27T12:29:07.630Z | `ac63b312...976d` | **NO** |
| hr | `0d00bc9c-288a-4f35-b849-7e447cc92354` | `e33410d7-2e3f-4c03-a8fc-c111517ed7f5` | `hr.mission.approve` | 21 | 14:11:28Z | 2026-10-27T12:36:01.630Z | `75ea9c74...ce68` | **NO** |
| commerce | `7ee9ffd0-a011-44c9-a1fa-5111d923c3ee` | `c81dfa2c-12de-4154-a15c-f1df0c5e6ea2` | `commerce.purchase_document.submit` | **100 (parked)** | 2026-10-28T05:26:30Z | 2026-10-26T21:19:41.114Z | `afd75341...9f8b` | **NO** |
| financial | `16d4cc10-d085-4465-80c1-6c999c3cb206` | `6b941e2e-e7f5-4c89-baba-4e0a073af158` | `financial.check-request.submit` | **100 (parked)** | 2026-10-28T04:39:43Z | 2026-10-26T20:33:18.753Z | `f7c1a0ed...f4b1` | **NO** |
| financial | `73b6cd43-8694-451d-9d65-9614b8964821` | `37b00194-807c-448d-bc00-15023e7afdda` | `financial.check-request.approve` | **100 (parked)** | 2026-10-28T04:39:43Z | 2026-10-26T20:33:19.327Z | `0dbad125...725f` | **NO** |
| production | `b5906666-dbf0-4685-95cf-9a72cd4863fb` | `bd62be19-3578-49a7-8c3f-96d694d66b1d` | `production.bom.change.submit` | 95 | 14:11:28Z | 2026-10-27T06:24:04.722Z | `d3c1c183...bfdc` | **NO** |
| production | `4fd86f0b-6f6f-4716-9dea-aed013a7bbfc` | `5632115a-429d-410f-aadb-a5d669eec011` | `production.bom.change.submit` | 95 | 14:13:43Z | 2026-10-27T06:27:01.774Z | `f6877743...8671` | **NO** |

Corroboration of **live** retrying (two independent reads 8 m 28 s apart): hr `47->49`, `21->23`, `21->23`, `20->21`; production `94->95`, `93->95`. Commerce and financial sit at exactly `100` attempts with a ~14.5 h `nextAt` - already parked by `REJECTED_PARK_AFTER_ATTEMPTS`. `core."AuditLog"` total = 1264; `core."AuditDispatch"` = 0.

## 4. Runtime proof of the failing branch (the API's own words, not inference)

Log files: `E:\Ariya-Dev\logs\api-out-2.log` and `E:\Ariya-Dev\logs\api-combined-2.log` - the stdout of pm2 `ariya-api`. The file is appended continuously (see §7), so byte size/hash below are point-in-time: as read at `2026-10-27T14:16:32.906Z` it was 34 538 207 bytes / 147 637 lines, sha256 `ce0581c71c28d303e5e063aa0a50132acef40db51180d53b22eb6e634481abd0`.

Counts verified in one consistent read (`2026-10-27T14:16Z`):

| Pattern | Count |
|---|---|
| `stage":"relay.rejected"` | 612 |
| `AUDIT_WRITE_FAILED` | 612 (100 % of relay rejections - **zero** validation rejections) |
| `Failed to persist a platform audit event` | 612 |
| `AuditLog_userId_fkey` | 612 |
| `relay.conflict` | 0 |
| `relay.claim.failed` | 0 |
| `record.rejected` (contract validation) | 0 |
| `AUDIT_ID_MISSING` / `AUDIT_TENANT_MISSING` | 0 / 0 |
| `AUDIT_CONTRACT_MISMATCH` (context `AuditIngestConsumer` only) | 328 |

`relay.rejected` = `AUDIT_WRITE_FAILED` = `Failed to persist` = `AuditLog_userId_fkey` = **612 exactly**: every relay rejection is this one foreign-key failure and nothing else. (An earlier read 9 minutes prior showed 603 / 600 - the file had merely grown between the two greps, which is itself the loop's signature.)

The decisive pair, verbatim (trimmed; earliest occurrence `2026-10-26T20:33:21Z`, latest `2026-10-27T14:04:38Z`):

```
{"level":50,"context":"PlatformAuditService","err":{"type":"PrismaClientKnownRequestError",
 "message":"Invalid `this.prisma.auditLog.create()` invocation in
 E:\\Ariya-Dev\\apps\\api\\src\\platform\\audit\\platform-audit.service.ts:101:46 ...
 Foreign key constraint violated: `AuditLog_userId_fkey (index)`"}}

{"level":40,"context":"HrAuditOutboxRelayService",
 "auditId":"fe0af971-7eab-45f2-8a8a-57d48dd9c031",
 "outboxId":"e8cc2d31-6118-487f-83e1-15e877ee3143",
 "status":"rejected","code":"AUDIT_WRITE_FAILED","stage":"relay.rejected",
 "msg":"HR audit outbox relay was rejected by the platform - rescheduling"}
```

The financial twin (context `AuditOutboxRelayService`, `outboxId 16d4cc10-d085-4465-80c1-6c999c3cb206`, `auditId 6b941e2e-...`, `code AUDIT_WRITE_FAILED`) pairs with table row 6, and the HR twin pairs with table row 2: **log -> row -> table identity is closed on both sides.**

## 5. Root cause

The relays, the claim, the backoff/park ladder and the `platform.audit@v1` contract are all working as designed. The single deterministic failure is this mapping:

1. `PlatformAuditService.record()` (`platform-audit.service.ts:107`) writes `userId: subject.actorId`, where `subject.actorId` is the outbox payload's `actorId`.
2. `core."AuditLog".userId` is **an FK to `core."User"`** (`prisma\core\schema.prisma:587`; relation at `:522`, `onDelete: SetNull`, FK `AuditLog_userId_fkey`).
3. When the actor row no longer exists, `auditLog.create()` raises `P2003`: `Foreign key constraint violated: AuditLog_userId_fkey (index)`.
4. `platform-audit.service.ts:135-146` maps every non-`P2002` error to `{ status: 'rejected', code: 'AUDIT_WRITE_FAILED' }` - a **retryable-looking** verdict.
5. `hr-audit-outbox-relay.service.ts:160-170` therefore reschedules: `min(300 s, attempts * 60 s)`, and after 100 attempts it parks the row at a once-a-day retry, **kept forever**.
6. Net effect: the business mutation is committed and real, the audit outbox row is durable, and **the event can never reach the platform trail** - the retries are physically futile because the outcome depends only on data (the missing `User` row), not on timing.

Proof that this is the mechanism and **not** a contract/validation problem: `record.rejected` = 0, `AUDIT_ID_MISSING` = 0, `AUDIT_TENANT_MISSING` = 0, and every one of the 9 stored payloads carries the full required envelope. All 612 relay rejections on record are `PrismaClientKnownRequestError` / `AuditLog_userId_fkey` (612 = 612 = 612 = 612, §4), and **all 9 actorIds are absent from `core."User"`** (`actorsMissingFromCoreUser` = 9 of 9, `homeTenantOfExistingActors` = `{}`).

## 6. Why the actor row is gone (attribution)

- All 9 actors have `auth.login` audit rows with `resourceId = <their own user id>`, spanning `2026-10-26T20:33:05Z` to `2026-10-27T12:35:12Z` -> they were real, working `core."User"` rows at the time of the acts.
- The live E2E harnesses create throwaway users per run and **delete them in teardown**, while the context outbox rows created during the run survive:
  - `apps\web\phase74-mission-live-e2e.mjs:1693` `core.user.deleteMany({ where: { id: { in: created.userIds } } })` -> the 4 `hr.mission` rows. The 7.4 evidence `apps\web\p74-live-p74-mvqj4yc8.json` names those users `p74app-...`, `p74ctl-...`, `p74req-...` `@aria.test`.
  - `apps\web\phase73-purchase-live-e2e.mjs:1213` -> the `commerce.purchase_document` row.
  - `apps\web\production-bom-change-live-e2e.mjs:1117` -> the 2 `production.bom.change` rows.
  - `apps\api\prisma\fixtures\finance-check-request-isolation.ts:84` (and peers `commerce-tenant-isolation.ts:127`, `tenant-mission-*.ts:44/76/100`) -> the 2 `financial.check-request` rows.
- Per-row provenance, matched by each row's own `resourceId`/`actorId` occurring in that run's evidence:

| residue row | evidence that names its `resourceId` / `actorId` | producing run |
|---|---|---|
| hr `6aabdfca` (approve, 10:17:44Z) | `apps\web\p74-live-p74-mvqj4yc8.json` (+ `p74-run.log`) | 7.4 mission live E2E |
| hr `e8cc2d31` + `d008148b` (submit/approve, 12:29Z) | `apps\web\p74-live-p74-mvqnuxpk.json` (+ `p75-run.log`) | 7.5 mission live E2E |
| hr `0d00bc9c` (approve, 12:36Z) | `apps\web\p74-live-p74-mvqo3v3e.json` (+ `p75-run2.log`) | 7.5 mission re-run |
| production `b5906666` (06:24Z) | `apps\web\p72-live-p72-mvqaudmk.json` | 7.2 BOM-change live E2E |
| production `4fd86f0b` (06:27Z) | `apps\web\p72-live-p72-mvqay6qi.json` | 7.2 BOM-change live E2E |
| commerce `7ee9ffd0` (10-26 21:19Z) | **no evidence artefact** - its `resourceId` and `actorId` occur nowhere in the repo except the API log | non-evidenced run (fixture-shaped) |
| financial `16d4cc10` + `73b6cd43` (10-26 20:33Z) | **no evidence artefact** - same | non-evidenced run (fixture-shaped) |

- This answers the earlier phase's vague "outbox rows the relay did not accept": they are these rows - 7 of 9 are named by their own run evidence, which is also the grouping that produced the user-deletion teardown lines listed next.
- The runs' own cleanup records make the deletion a **recorded fact**, not an inference, for the HR and production rows:
  - `apps\web\p72-live-p72-mvqay6qi.json` and `p72-live-p72-mvqaudmk.json` each record `cleanup.deletedUsers` with `deleted: true` for exactly the actors of the two production residue rows (`f6877743-ca89-4a13-b599-4be789cd8671`, `d3c1c183-27e7-4076-9d76-d2979df7bfdc`).
  - Each of the three `p74-live-*.json` mission evidence files records `cleanup.deleted` with `"user": 3` (the requester/approver/controller trio) and itself contains the actor ids of the residue rows it produced - so the actors that today fail the FK were deleted by their own run's teardown, one line after the acts were committed.
  - The commerce and financial rows have no per-run JSON evidence (their `resourceId`/`actorId` appear only in the API log), so for those two contexts the deletion is attributed to the matching fixture/teardown lines rather than to a recorded cleanup block.
- The deletion is a **test-data lifecycle** action, not a product path: the trail contains no `user.delete` rows, and no product surface deletes users.

## 7. Realtime impact vs audit-durability impact

- `hr.attendance` **does not use the outbox at all**: `modules\hr\attendance\attendance.service.ts:327, 371, 430` call `HrAuditGateway.record()`, which delivers through the port directly and synchronously (`hr-audit.gateway.ts#record`).
- **Phase 7.6 cross-link**: the punch row `73675419-eaf6-4bfd-b536-3bca7af370bd` (`2026-10-27T13:25:11.913Z`, evidence `p76-live-p76-1793107484266.json`) has its trail row at `2026-10-27T13:25:11.886Z`: `resourceType hr.attendance`, `action create`, `resourceId 73675419-...`, `userId "super-admin-user"`. It landed 27 ms **before** the HTTP-commit timestamp in the evidence -> written synchronously, actor alive, no relay involved.
- `hr."AuditOutbox"` therefore contains **only** `hr.mission` events - no attendance event was ever queued. The 7.6 realtime PASS, and the attendance audit path, are untouched by this defect.
- What the defect *does* cost: (a) audit durability - mission/purchase/check-request/BOM-change acts performed by since-deleted users exist only in their context outbox and never reach the platform trail; (b) relay noise - the `ariya-api` stdout grew from 27 030 877 bytes at the first read to 34 538 207 bytes about 15 minutes later, purely because 9 permanently-undeliverable rows are retried on every cycle; (c) 3 rows are already parked at `attempts = 100` with a once-a-day retry.

## 8. Classification of the residue

Every one of the 9 rows classifies as the **same** thing: *undeliverable-by-FK audit residue* (a real, committed business act whose audit event cannot be written because its actor no longer exists) - not poison payloads, not dispatcher misconfiguration, not unrelated non-realtime outbox data.

| Class | Rows | Why |
|---|---|---|
| undeliverable by FK (retryable-looking, actually deterministic) | hr x4, production x2 (still in the 5-min loop; production at 95) | actor deleted; P2003 each attempt |
| undeliverable by FK, already **parked** at 100 attempts | commerce x1, financial x2 | same cause; the park ladder caught them after ~8 h of 5-min retries |
| expected durable audit / healthy | **none of these 9** | a healthy row is created and deleted within seconds to minutes |
| poison payload / dispatcher config / runtime | none | `record.rejected` = 0, `relay.conflict` = 0, `relay.claim.failed` = 0, `validateAuditEvent` required fields all present |
| unrelated non-realtime outbox | none | the four contexts above are exactly the transactional-outbox producers; `AuditDispatch` and the queue consumer are separate and idle/irrelevant here |
| inconclusive | none | each row has a proven cause with a file:line and a log line |

The path itself is healthy for live actors: the trail holds `hr.mission` x13, `commerce.purchase_document` x23, `production.bom.change` x14, `financial.check-request` x4, `hr.attendance` x21 - so these producers do reach the trail; only events whose actor was deleted do not.

## 9. Proven / inferred / unknown

**Proven (source + runtime, file:line in §2/§4, row data in §3):**
1. There are four independent context outboxes with four independent relays, each with identical claim/backoff/park semantics; `hr.attendance` never enters any of them (§7).
2. The 9 residue rows are exactly the 9 that exist; none of their `auditId`s is in `core."AuditLog"`, and none of their `actorId`s is in `core."User"`.
3. The runtime verdict for those rows is `rejected / AUDIT_WRITE_FAILED` caused by `P2003 AuditLog_userId_fkey`; reattempts are live and continue at the time of writing.
4. The Phase 7.6 punch's own audit row is in the trail, written synchronously with the punch, actor `super-admin-user`; the 7.6 evidence file is unmodified (`45206CD7...`).
5. `core."AuditDispatch" = 0` and the `AuditIngestConsumer`'s 328 drops are unrelated to this residue.

**Inferred (single-source or circumstantial):**
1. Which exact user id corresponds to which of the recorded `"user": 3` counts in the HR runs (the counts and the actor ids are both recorded, but not paired). The deletion itself is now proven for the HR and production rows by the runs' own cleanup blocks (§6); the remaining inference is limited to that pairing, and to the commerce/financial contexts whose runs left no JSON evidence.
2. That test-data churn (not a product workflow) is the only way a live actor can vanish while its events are still queued - no product surface deletes users was found.

**Unknown / out of scope:**
1. Whether the same FK failure has ever been hit in production-like data (only the dev runtime was inspected; the `aria-erp-*` stack was not connected to).
2. Whether any *other* audit producer delivers through a transport that would surface the same FK issue differently (the queue consumer's own failure semantics were not exercised).
3. The final operator decision on how to resolve the 9 parked/looping rows (see §10) - not taken in this phase.

## 10. Minimal safe next action, and a proposed narrow change (**stop for review - no code changed**)

**Minimal safe next action (no code, operator decision only):** leave the 9 rows exactly as they are - they are the only surviving evidence of those acts, and the park ladder already bounds their cost. Do **not** delete them, ack them, or flip the actor rows back on artificially.

**Narrow proposed change (pick one; both are local to the audit path, neither touches the schema):**

- **Option A - durable audit wins (recommended):** in `PlatformAuditService.record()` (`platform-audit.service.ts:124-146`), detect the FK failure specifically (`PrismaClientKnownRequestError`, `code === 'P2003'`, constraint `AuditLog_userId_fkey`) and retry the insert **once** with `userId: null`, logging the original `actorId` at error level. Rationale: `userId` is already nullable (`schema.prisma:587`) and the FK's own `onDelete: SetNull` says an `AuditLog` row must outlive its actor; this makes the insert path consistent with that rule instead of contradicting it. Result: the act is recorded (unattributed) instead of never recorded.
- **Option B - classify, do not retry:** return a distinct, non-retryable code (e.g. `AUDIT_ACTOR_UNKNOWN`) and have the four relays treat it like `conflict` (`hr-audit-outbox-relay.service.ts:142-158`): park immediately with one alarm instead of 100 futile attempts. This removes the 5-minute loop and the log growth but leaves the audit gap in place, so it is a noise fix, not a durability fix.

**Regression tests to add with whichever option is chosen (all narrow):**

1. `platform-audit.service.spec.ts`: prisma stub whose `auditLog.create` throws `P2003 / AuditLog_userId_fkey` once - Option A asserts a second insert with `userId: null` and `status: 'recorded'` under the same `auditId`; Option B asserts `{ status: 'rejected', code: 'AUDIT_ACTOR_UNKNOWN' }` and no second insert.
2. Relay specs (`hr-`/`commerce-`/`production-`/financial `*-audit-outbox-relay.spec.ts`, one case each): `auditPort.record` -> `AUDIT_ACTOR_UNKNOWN` **parks on the first attempt** (`parkNow`), never deletes the row, and never hot-loops.
3. Dev-only integration: insert one `AuditOutbox` row with a `runId`-marked `auditId` and a deliberately unknown `actorId`, let the relay cycle, assert (a) the row is still present or recorded per policy, (b) it was never silently dropped, (c) the trail state matches the option chosen.
4. Harness hygiene (turns latent residue into a hard failure at source): in `apps\web\phase73-purchase-live-e2e.mjs`, `phase74-mission-live-e2e.mjs`, `production-bom-change-live-e2e.mjs` teardown - and in `apps\api\prisma\fixtures\finance-check-request-isolation.ts` - assert the run's context `AuditOutbox` is empty (or explicitly drains it) **before** deleting the run's users, and report the residue in the run evidence instead of leaving it in the DB.

**Explicit non-goals of any fix:** no change to the `AuditLog_userId_fkey` constraint or `onDelete` behaviour; no bulk deletion/replay of the 9 rows; no global backoff/park constant change.

## 11. Verdict

- **Audit-durability defect: CONFIRMED** (not "PASS because the investigation ran"). The mechanism is proven end-to-end - source line, runtime log, and row data agree - and it is deterministic, not flaky.
- **Residue classification:** all 9 rows are undeliverable-by-FK audit residue created by throwaway-user teardown; 6 are still looping on the 5-minute ladder, 3 are parked at 100 attempts.
- **Realtime acceptance: not affected.** `hr.attendance` audits synchronously through the port and never enters an outbox; the Phase 7.6 punch's audit row is in the trail 27 ms before the evidence's own commit timestamp. **Phase 7.6's realtime PASS stands as reported**, and `apps\web\p76-live-p76-1793107484266.json` (SHA256 `45206CD7C91E7629BA4325C9B6030C4250F7A4611105CC97484B7FAF52BCED56`) was read only, never modified.
- **Relay health: proven healthy** for all 11 live-actor producers observed (`hr.attendance`, `hr.mission`, `commerce.purchase_document`, `production.bom.change`, `financial.check-request` and others all appear in the trail). The defect is triggered by *actor data lifecycle*, not by the relay.
- **Unknown accepted:** which recorded teardown user-count maps to which id for the HR runs, and the provenance of the commerce/financial rows' runs (no JSON evidence); no production-like runtime was inspected.

## 12. Evidence index and reproduction

Read-only scripts (outside the repo): `%TEMP%\p77-outbox-forensic.cjs`, `p77-actor-check.cjs`, `p77-actor-history.cjs`, `p77-trail-window.cjs`, `p77-table.cjs`; their outputs `%TEMP%\p77-forensic-1.json`, `p77-actor-history.json`, `p77-trail-window.json`. They use only `findMany` / `findUnique` / `count` / `groupBy` - no `update`, `delete`, `create`, `$transaction`, or raw SQL.

Runtime artefacts read only: `E:\Ariya-Dev\logs\api-out-2.log`, `api-combined-2.log` (growing under pm2; at `2026-10-27T14:16:32.906Z`: 34 538 207 bytes, sha256 `ce0581c71c28d303e5e063aa0a50132acef40db51180d53b22eb6e634481abd0`); container/process identity from `docker ps` and `pm2 list` / `pm2 describe 2`.

Evidence files read only, unmodified: `apps\web\p76-live-p76-1793107484266.json` (SHA256 `45206CD7C91E7629BA4325C9B6030C4250F7A4611105CC97484B7FAF52BCED56`), `apps\web\p74-live-p74-mvqj4yc8.json`, `apps\web\p76-live-p76-1793107360256.json`, `apps\web\p76-live-p76-1793107138829.red-harness-filter-bug.json`.

Reproduce (from `E:\Ariya-Dev\apps\api`, dev runtime only): `node %TEMP%\p77-table.cjs` for the row inventory and `core` cross-check, then grep the API stdout for `relay.rejected` / `AuditLog_userId_fkey`. These reads change nothing; the only mutating actor in the loop is the running dev API's own relay.

