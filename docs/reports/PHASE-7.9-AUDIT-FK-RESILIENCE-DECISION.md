# Phase 7.9 - AuditOutbox FK resilience: the decision, and what was actually changed

**Date:** 2026-10-27 | **Repo:** `E:\Ariya-Dev` | **Branch:** `ui-redesign`
**Status of the requested fallback: NOT IMPLEMENTED - stopped deliberately, on the phase's own stop-condition.** Product source is unchanged. What was implemented instead is on the **harness** side only (§5), because the harness fixtures are the actual producer of the residue and that fix needs no contract change.
**Environment of every measurement below:** dev only - `ariya-dev-postgres` inside the `ariya-dev-*` compose set, read-only SQL. No production container (`aria-erp-*`), no `E:\ERP`, no `publish-work`, no backup and no PM2 output was read or touched. Nothing was staged, committed, pushed, stashed or reset; the pre-existing `M PROCUREMENT-FINAL-VALIDATION.md` WIP is exactly as it was found.

## 1. Verdict, and why this is the honest one

The phase asked for a narrow `AuditLog_userId_fkey` fallback that retries with `userId: null`, **but only** if the existing contract can still preserve the original actor, and it named its own exit: *"If the existing data contract cannot preserve the original actor identity adequately, stop before implementing the fallback and document the specific limitation and smallest safe alternative for review."* That condition is met, on four independent grounds (§2):

1. `actorId` is the **only** actor field on the wire - there is no metadata or payload field to move the identity into (`audit.contract.ts:92-116`).
2. The table has **no** free metadata column a writer may use: `AuditLog` has none, and the one dormant JSON column (`changes`) is excluded from the read projection **by contract** ("*Any future need for one of them is a contract decision, not a flag*", `audit.contract.ts:171-175`).
3. Nulling `userId` does not merely relax an FK - it **changes the event's identity**, because the idempotency digest is computed over `actorId` and `storedSubject` maps `actorId: row.userId` (`platform-audit.service.ts:367`). A null-actor row therefore turns a later legitimate re-delivery of the same `auditId` into a **`conflict`** (`:127-133`, `classify`) - a false operator alarm - instead of the `duplicate` that at-least-once delivery is supposed to earn.
4. The "retry with a nulled actor" behaviour is **already explicitly forbidden by a passing test that records the decision**, with its rationale in place: "`the actor foreign key (P2003) - the contract, not a suppression (P1)`" (`platform-audit.service.spec.ts:456-524`), asserting `create` is called **exactly once** (`:491`), that nothing is half-written (`:492`), and that a repaired FK replays the SAME event verbatim (`:495-524`). Implementing the fallback would mean **deleting a documented contract test** - i.e. a contract change, not a bug fix.

Implementing it anyway would have produced a green-looking trail that says "a machine context did this" for human acts (`:464`), while destroying the very identity the trail exists to preserve - and it would have silently broken the dedup contract. So the fallback stops here, and what an approved fix must look like is written down instead (§4, §8).

## 2. The blocker, from the source

### 2.1 `actorId` is the only actor field on the wire

`AuditEventInput` (`apps\api\src\platform\audit\audit.contract.ts:92-116`) is a closed shape: `auditId`, `tenantId`, `requestId`, `correlationId`, `actorId`, `action`, `resource`, `resourceId`, `occurredAt`, `success`, `reason`, `ip`, `userAgent`, `sessionId`, `durationMs`, `changedFields`, `oldValue`, `newValue`. There is no `actorEmail`, no `actorSnapshot`, no `metadata`. `:100-101` declares the semantics of the one field that exists: "*The Core identity that acted; null for a machine context.*" A nulled human act is therefore not a *degraded* record of that act - it is a **false** one.

### 2.2 The table has no free metadata column

`apps\api\prisma\core\schema.prisma` `model AuditLog`: `id, auditId, requestId, tenantId, correlationId, userId, ipAddress, userAgent, sessionId, action, resourceType, resourceId, oldValue, newValue, changedFields, success, reason, durationMs, changes, createdAt`. The platform writer fills exactly the ones it knows (`platform-audit.service.ts:101-121`) and never writes `changes` at all - a repository-wide search finds `changes` only in the generated client types, never in a writer. So `changes` is a dormant legacy column, and the read half of this same contract lists it among the fields "*absent by construction*" from `AuditReadItem`. Stuffing `actorId` into it would be inventing a contract, and the row would still be unreadable through the port that is the only sanctioned read path.

### 2.3 Nulling `userId` changes the event's identity

The write path is `userId: subject.actorId ?? undefined` (`:107`); the digest subject is built by `storedSubject`, which maps the column back with `actorId: row.userId` (`:367`), and the comment above it says why the mapping lives in one place: "*so the two renderings of one event cannot drift apart*". `record`'s idempotency is a digest comparison of the arriving event against the stored row (`:46-54`, `:127-133`). Consequences of a null-actor insert, both mechanical:

- the stored row's digest differs from every future delivery of that same logical event, so the honest verdict `duplicate` becomes unreachable for that `auditId` - each redelivery is reported as `conflict` and logged as an operator alarm;
- the durable record claims a machine context for a human act, permanently, with the real `actorId` surviving only in the outbox row - which the relay **deletes** the moment the write succeeds (`hr-audit-outbox-relay.service.ts:133-139`). The identity would be destroyed by the fix.

### 2.4 The decision already exists in the suite

`platform-audit.service.spec.ts:456-464` is that decision, written down: an `actorId` no `User` row backs "*is therefore a CONTRACT VIOLATION by the producer, and this writer's answer to it is a rejection the caller can observe, not a row with the actor silently nulled (that would fabricate a machine context for a human act) and never a throw*". The two tests that follow pin it: rejection with exactly one `create` call and no null retry (`:466-493`), and verbatim replay once a legitimate actor exists (`:495-524`). §6 records these passing in this phase's own run.

### 2.5 Therefore

The phase's own stop-condition applies. Product source is unchanged; the specific limitation and the smallest safe alternatives are §8. Everything the phase asked for that does **not** require the contract change was still delivered: the FK matching logic is verified and written down (§4), and the residue's *cause* is fixed at its source (§5).

## 3. Requirement by requirement: what the phase asked, and what happened

| # | requirement (phase 7.9 §2-§6) | status | evidence |
|---|---|---|---|
| 1 | Re-read the writer, the model, the payload, the relay's retry/park behaviour; confirm the available fields before deciding | **DONE** | §2.1-§2.3, `hr-audit-outbox-relay.service.ts:42-57, 126-178, 216-251` |
| 2 | Narrow fallback: unchanged write first, then **one** retry with `userId: null` **only** for `AuditLog_userId_fkey`; nothing else caught; no swallow | **BLOCKED - not written** | §2: the fallback cannot preserve the actor (2.1/2.2), would falsify the record (2.3) and would invert the dedup verdict (2.3); an existing passing test forbids it (2.4) |
| 2c | "Preserve the original actor identifier in an existing supported immutable metadata/payload field **if one is already available**" | **NO SUCH FIELD** | `audit.contract.ts:92-116` (wire), `schema.prisma` `AuditLog` (table), `audit.contract.ts:171-175` (read projection: `changes` absent by contract) |
| 3 | If the contract cannot preserve the actor: stop, leave product source unchanged, document limitation + smallest safe alternative | **APPLIED** | this document; product source untouched (§6) |
| 4 | Regression tests: valid actor (1 write, no fallback) / missing actor (exactly 1 null retry) / other FK (no fallback) / non-FK (no fallback) / fallback fails (observable) / repeated invocation (no duplicate) | **BLOCKED with #2**, except the three that already exist | existing and passing: valid-actor single write (`spec:380-385`), missing-actor rejection with **no** null retry (`spec:466-493`), replay/dedup idempotency (`spec:388-420`, `spec:495-524`) - all in the 62/62 run of §6. The four fallback-specific cases cannot exist while the fallback does not |
| 5 | Relay test: a persisted fallback record is acknowledged, not rescheduled forever | **BLOCKED with #2**; the ack path itself is already covered and green | `hr-audit-outbox-relay.service.ts:133-139` (delete on `recorded`/`duplicate`), `hr-audit-outbox-relay.spec.ts` - PASS in §6 |
| 6 | Harness hygiene: assert/wait for the run's own outbox context to be empty before deleting temporary users; never delete unrelated rows; no unrelated refactoring | **DONE** | §5: three harnesses, guard added at the teardown boundary only |

## 4. The FK matching logic, verified (for the approved fix)

The phase's rule - *"Do not treat every Prisma `P2003` as this condition"* - is not a style preference in this codebase; it is required, because a **different** `P2003` is already handled elsewhere:

- `apps\api\src\platform\entitlement\module-feature.service.ts:446-448` catches `P2003` and calls it "*the tenant foreign key*" - another FK refusal that must keep its own behaviour.
- `apps\api\test\hr.e2e-spec.ts:1749-1751` **measures** the shape of a foreign-key refusal in this stack: it "*arrives as `P2003`, with `meta.modelName` and a `meta.field_name` naming the constraint as `'<name> (index)'`*", and the assertion two lines later pins the exact name (`constraint` === `'Attendance_tenant_employee_fkey (index)'`, `:1806-1809`).

So the only correct predicate is the **constraint identity**, never the code alone:

```ts
// Pseudo-contract for the approved fix - NOT WRITTEN to product source in this phase.
const isAuditActorFk =
  (err as { code?: string })?.code === 'P2003' &&
  ((err as { meta?: { field_name?: string } })?.meta?.field_name ?? '').includes('AuditLog_userId_fkey');
```

Two further facts a fix must respect: the writer today inspects **no** `meta` at all - its only special case is `P2002` (`platform-audit.service.ts:127`) - and the constraint name is only available through that untyped `meta`, so any implementation needs a narrow structural cast, not `any`.

## 5. What was implemented: the harness outbox drain guard (requirement 6)

**Why on the harness side.** The nine residues were produced by runs that deleted their own synthetic actors at teardown while those actors' events were still queued (Phase 7.7 §6). The product-side rejection is *correct*; the defect is that a run deletes an actor whose event has not been delivered yet. That is fixable where it happens, with no contract, schema or FK change.

**The change** (three harnesses, guard at the teardown boundary only):

| harness | guard | called | behaviour when rows are still pending |
|---|---|---|---|
| `apps\web\production-bom-change-live-e2e.mjs` | `:100-158` (doc `:101`, consts `:119-120`, `outboxPayloadOf` `:123`, `pendingEventsOfActors` `:136`, `waitForOwnOutboxDrain` `:146`) | `:1170` | users **kept**, `report.usersSkipped` + `report.outboxPending` recorded (`:1171-1177`); the unchanged delete loop runs only in the `else` |
| `apps\web\phase73-purchase-live-e2e.mjs` | `:131-189` (consts `:150-151`, helpers `:154/167/177`) | `:1271` | users **kept** and recorded (`:1272-1277`); the pre-existing `deleteMany` block now runs under `else if` |
| `apps\web\phase74-mission-live-e2e.mjs` | `:266-325` (consts `:286-287`, helpers `:290/303/313`) | `:1760` | users **kept**, `deleted.userRole`/`deleted.user` report `skipped: N undelivered outbox row(s)` (`:1763-1764`), `result.usersSkipped` (`:1765-1769`) |

`apps\web\p76-attendance-realtime-live-e2e.mjs` needs no guard: it deletes no users (its audit path is the synchronous `HrAuditGateway`, and it counts the queue rather than touching it). `hr-realtime-live-e2e.mjs` (7.1) deletes no users either.

**Semantics.** Wait (bounded: 60 s default, 5 s poll, overridable via `P79_OUTBOX_DRAIN_TIMEOUT_MS` / `P79_OUTBOX_DRAIN_POLL_MS`) for the run's **own** pending events to leave the context's `AuditOutbox`. "Still present" means "not accepted yet", because the relay **deletes** a row on a `recorded`/`duplicate` verdict (`hr-audit-outbox-relay.service.ts:133-139`) - the same semantics the commerce harness already documents at its own cleanup header. If rows remain, the users are **kept and reported**: a surviving user can still have its event delivered later, a deleted one cannot.

**Why the predicate is `payload.actorId`.** It is the exact dependency the FK creates, and it is run-local by construction (actor ids are unique per run), so an earlier run's stuck rows can never block a later one - a tenant/timestamp window would have had precisely that flaw, and the HR harness already counts residue that way (`phase74:1748-1753`). The key exists in every stuck row, measured: all nine carry `payload->>'actorId'` (§9). The happy path is behaviour-identical to before: when the queue drains, the guard's only effect is one extra `findMany`. It also cannot flip a verdict: `result.ok` is computed from the step failures *before* cleanup runs (`phase73:2011-2016`, cleanup in `finally` at `:2020-2024`).

**Evidence that it works.** Its logic was validated offline against **the patched bytes themselves** - the validator slices the guard out of the harness and drives it with a mock Prisma client (§6): 13/13 checks, exit 0, including "drained queue -> users deleted as before", "undelivered own event -> rows returned, users kept", "foreign actor -> ignored without waiting", and "null / malformed / absent payload -> skipped without throwing". It has **not** been run against live services (this phase ran no live harness), and this document does not claim otherwise.

## 6. Commands run, exit codes, results

| command | exit | result |
|---|---|---|
| `node --check` on the three patched harnesses | 0 / 0 / 0 | syntax clean |
| `node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runInBand src/platform/audit/platform-audit.service.spec.ts src/modules/hr/hr-audit-outbox-relay.spec.ts src/modules/hr/hr-audit-durability.spec.ts` (from `apps\api`) | **0** | `Test Suites: 3 passed, 3 total` / `Tests: 62 passed, 62 total` - the product baseline is untouched, and the P2003 contract tests of §2.4 pass as written |
| `node %TEMP%\p79-guard-check.mjs` | **0** | `ALL CHECKS PASSED` (13 checks, source sliced from the patched harness) |
| read-only SQL in `ariya-dev-postgres` (`psql -f` of SQL shipped into the container) | - | outbox counts per context: hr 4 / commerce 1 / production 2 / finance 2 = **9**; per-row detail; `select count(*) from core."User"` = **7**, matching users among the nine actors = **0** |

Two environment notes, both recorded rather than worked around: `npm` is unusable from this shell (`npm.ps1 cannot be loaded because running scripts is disabled`), so jest was invoked through `node` exactly as `apps\api\package.json` does; and `psql -c '... "AuditOutbox" ...'` reaches the server as an unquoted `auditoutbox` - the false negative Phase 7.7 documented - so every query in this phase was shipped into the container as a file (`/tmp/p79*.sql`) and run with `-f`, via stdin so PowerShell cannot re-quote it. Also measured while doing so: **all four** context outboxes use snake_case columns (`audit_id`, `next_at`), while the Prisma model fields are `auditId`/`nextAt` - which is what the harnesses already use.

## 7. Behaviour today, unchanged (what a fix must not break)

| case | behaviour now | source | test |
|---|---|---|---|
| valid actor | one `create`, verdict `recorded`; a replay of the same event is `duplicate`, a replay with different content is `conflict` (nothing is ever updated) | `platform-audit.service.ts:101-123`, `:46-54` | `spec:380-420` |
| actor row missing (this FK) | **one** `create`, verdict `rejected` / `AUDIT_WRITE_FAILED`, logged with `{ auditId, tenantId }` + the raw error, never thrown; **no** null retry | `platform-audit.service.ts:124-146`; `spec:466-493` | `spec:466-493` |
| a different FK violation | same rejection path as above (no distinction is drawn today; a fix must keep other FKs unchanged) | `platform-audit.service.ts:124-146` | covered by the non-FK case below |
| non-FK persistence failure | same rejection, `AUDIT_WRITE_FAILED`, logged; never a throw | `platform-audit.service.ts:135-145` | `spec:422-453` |
| fallback | **does not exist** (this phase added none) | - | - |

Downstream, from the relay's own source: `recorded`/`duplicate` -> row deleted; `conflict` -> parked immediately (once-a-day retry, row kept, alarm logged); `rejected` -> rescheduled with linear backoff capped at 5 min, and parked at attempt **100** (`REJECTED_PARK_AFTER_ATTEMPTS`) for `REJECTED_PARK_MS` = 24 h (`hr-audit-outbox-relay.service.ts:42-57, 131-170, 216-251`). The consumer on the RabbitMQ side classifies the same code as **retry**, not drop (`audit-ingest.consumer.ts:215`) - a second classification site, relevant to any decision in §8.

## 8. Smallest safe alternatives, ranked - each needs your decision

**A. Make the deterministic rejection cheap instead of lossy (no schema, no FK, no contract-shape change).** Keep the port's verdict exactly as it is (identity preserved, FK intact, alarm observable) and end the futile cycling: classify the *actor-FK* rejection at the relay (park on the first attempt instead of the 100th) and align the ingest consumer so the same class is not "retry forever". Size: one predicate (§4) plus a park decision; the rejection code set is documented as closed (`docs\PHASE-C6-AUDIT-READ-TIMELINE-CONTRACT.md:88-90`), so adding a distinct code is the only part that needs an explicit contract decision - changing only the relay's threshold does not. Cost today, measured: the four HR rows are **still cycling** (§9); parking bounds them only after 100 attempts. This is Phase 7.7's Option B, and this phase's measurement strengthens it: the cycles are happening *now*, and the record keeps its actor.

**B. Carry the actor beside the FK (schema + contract change - explicitly outside this phase's guardrails).** A nullable column (e.g. `actorRef`), or a documented, read-exposed place in the existing `changes` column, holding the original `actorId` when `userId` must be nulled. This is the only variant that would genuinely "not lose the actor", and it is precisely what the guardrails forbade here ("Do not modify database schema or add migrations") and what `audit.contract.ts:171-175` calls "*a contract decision, not a flag*". It also needs a digest decision: the digest must stay stable across the nulled write, or dedup breaks as in §2.3.

**C. Product untouched (what this phase did).** The harness guard (§5) stops new residue at its source; the existing nine rows need a separate, evidence-based data decision. Nothing in the trail is falsified, no test is deleted, no constraint is weakened.

Recommendation: **A now** (it removes the cost Phase 7.7 measured without touching identity), then re-measure; **B only if** "the identity of an actor who no longer exists must stay readable" is a stated requirement. Not recommended under any option: the null-actor fallback as specified, because it buys delivery by falsifying the record (§2.3-§2.4).

## 9. The nine existing records - untouched, measured, and open

Measured read-only in this phase (only `select` was issued - nothing was deleted, acknowledged, mutated or replayed):

| context | rows | resource | attempts (this reading) | `next_at` state |
|---|---|---|---|---|
| `hr_db` | 4 | `hr.mission` | 55, 29, 29, 28 (sum 141) | 3-7 min ahead -> **still cycling at the 5-min cap** |
| `commerce_db` | 1 | `commerce.purchase_document` | 100 | 2026-10-28 -> parked |
| `production_db` | 2 | `production.bom.change` | 100, 100 | 2026-10-28 -> parked |
| `finance_db` | 2 | `financial.check-request` | 100, 100 | 2026-10-28 -> parked |

- Total **9** - exactly the population Phase 7.7 reported (it recorded 116 summed attempts for the four HR rows; this reading is 141, i.e. **+25 accrued**, consistent with continued retrying rather than parking).
- Phase 7.7 left one inference open - the exact `id` <-> count pairing in the HR runs. It is **closed for the present state** (55/29/29/28 by `audit_id`, four distinct actors, two rows sharing one `resourceId`); the earlier 116 snapshot cannot be re-derived and is not claimed.
- All **five** non-HR rows sit at exactly 100 attempts = the park threshold, so they are already on the once-a-day retry.
- `core_db."User"` holds **7** rows, and **0** of the nine payload `actorId`s are among them: every one of the nine is undeliverable as-is, which is why the fallback discussion arises at all.
- **Still unresolved:** (a) run-level provenance of the commerce/financial rows (no per-run JSON exists for those phases, as 7.7 recorded); (b) whether any *real* (non-synthetic) user's audit event was lost this way in a production run - the evidence here is dev-only and does not answer it; (c) whether these nine should be parked or kept cycling - a data decision that needs the §8 choice, not more forensics.

## 10. What this document does NOT claim

- It does **not** claim the fallback was implemented or tested - it was not written at all (§2, §3).
- It does **not** claim the harness guard was exercised against a live stack. Its logic is validated against its own patched source (§5, §6); a live run of the three harnesses remains to be done.
- It does **not** restate or widen any realtime acceptance. Phase 7.6's attendance punch remains its own separate verified **LIVE E2E PASS**, and `PHASE-7.8-REALTIME-ACCEPTANCE-MATRIX.md` remains the authoritative, deliberately conservative acceptance status. **No platform-wide realtime acceptance is declared here.**
- It does **not** claim the nine rows were repaired, replayed, acknowledged or judged - only measured.
- It does **not** claim the contract tests are wrong. They pass, and they encode the decision this phase declined to overturn: `3 suites / 62 tests`, exit 0.





