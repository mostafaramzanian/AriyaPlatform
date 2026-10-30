# PHASE 7.10 — EXACT ACTOR-FK FAILURE CLASSIFICATION (OPTION A)

**Workspace:** `E:\Ariya-Dev`  **Branch:** `ui-redesign`
**Scope:** Option A only — classify the exact `AuditLog_userId_fkey` refusal as non-retryable on the
FIRST attempt, in the relay and (only if the same failure path is proven) in the ingest consumer.
Option B (preserve actor identity across user deletion) is explicitly OUT of this phase.

---

## 0. VERDICT FIRST

| Step | Required by the phase | Outcome |
|---|---|---|
| 1 | Verify both paths against the same exact failure path | **DONE** — the evidence is in §2 and it changes the shape of the problem |
| 2 | Implement the narrow classification | **BLOCKED** — not implementable at the relay or the consumer without changing the audit contract. §3 names the blocker and the three independent obstacles |
| 3 | Focused regression tests | **PARTIAL, as required by the stop rule** — one test ADDED that pins the transient path the naive classification would have broken (§4). The tests that require the classification cannot exist while the classification does not |
| 4 | Validation + this report | **DONE** — §5 records exact commands and exit codes |

**The one-sentence finding.** `AuditLog_userId_fkey` is not visible to the relay or to the consumer
at all. `PlatformAuditService.record()` catches the raw Prisma error and returns a result whose code
is `AUDIT_WRITE_FAILED` for EVERY write failure other than a `P2002` duplicate
(`platform-audit.service.ts:124-146`); `AuditRejectionCode` is a closed union with no member for the
actor FK (`audit.contract.ts:67-76`). "Match `P2003` plus `meta.field_name`" therefore cannot be done
at the layer the phase names, and doing it at the layer that CAN see it is a contract change, which
this phase forbids. Per the phase's own stop rule, the blocker is documented instead of a new
disposition mechanism being invented.

**What is explicitly NOT claimed.** No platform-wide realtime acceptance. The Phase 7.8 acceptance
matrix is unchanged and stays conservative. Phase 7.6 Attendance remains its own verified LIVE E2E
PASS. Nothing in this report widens either.

---

## 1. SCOPE AND GUARDRAILS OBSERVED

* Work was confined to `E:\Ariya-Dev`, branch `ui-redesign` (verified: `git rev-parse --abbrev-ref
  HEAD` → `ui-redesign`). `E:\ERP`, production services/containers, `publish-work`, backups and
  production PM2 outputs were never touched.
* **Files changed: exactly one, and it is a test file** — `hr-audit-outbox-relay.spec.ts` (§4).
  `hr-audit-outbox-relay.service.ts`, `audit-ingest.consumer.ts`, `platform-audit.service.ts` and
  `audit.contract.ts` are **unmodified**, each verified `git status --porcelain` clean.
* No schema, migration, contract or actor-identity change. No user, credential, role, permission or
  global configuration created. No staging, commit, push, stash, reset or checkout.
* No secret or token was read or written. Every database access was a read-only `SELECT`; the SQL was
  shipped into the container on **stdin** (`... | docker exec -i ariya-dev-postgres psql -U aria_user
  -d <db> -tAf -`), never via `-c` with a quoted identifier, so no false "does not exist" reading could
  be mistaken for an empty result. The only Docker interactions were `docker ps`,
  `docker inspect <container> --format …` and that `psql` form, plus `\l` for database discovery.
* The nine outbox records were **NOT** deleted, acknowledged, updated, replayed or parked by this
  phase (§7). Their movement observed in this session is the pre-existing dev API's own relay, not a
  run started here: the only test runs in this phase are mocked unit suites (no DB, no broker).
* Temporary artifacts created while measuring were removed (`tsc-710.out`, `tsc-710.err`,
  `phase710-t.txt`, and two throwaway probe files used to diff Prettier's opinion). The worktree copy
  of the repo at `C:\Users\ramza\.cline\worktrees\1f416\Ariya-Dev` was **not** modified (its copy of
  the spec file is still clean and still lacks the Phase 7.10 test).

---

## 2. STEP 1 — VERIFYING BOTH PATHS

### 2.1 One port, one implementation, one CLOSED result type

| Fact | Evidence | Class |
|---|---|---|
| The port is satisfied by ONE instance | `platform-audit.module.ts:36` — `{ provide: AUDIT_PORT, useExisting: PlatformAuditService }` (`useExisting` on purpose, so the port "cannot be satisfied by a second, divergent writer") | `[CONFIRMED]` |
| The relay and the consumer therefore share its error contract EXACTLY | `hr-audit-outbox-relay.service.ts:8-12` imports only `AUDIT_PORT`, `AuditEventInput`, `AuditPort`; `audit-ingest.consumer.ts:210` calls the same `record()` | `[CONFIRMED]` |
| A write verdict is a discriminated result | `audit.contract.ts:130` `AuditRecordStatus = 'recorded' \| 'duplicate' \| 'conflict' \| 'rejected'`; `:132-139` `AuditRecordResult { status, auditId, auditLogId, code? }` | `[CONFIRMED]` |
| The rejection set is CLOSED and has no actor-FK member | `audit.contract.ts:67-76` — nine members, ending `AUDIT_WRITE_FAILED`. Nothing distinguishes a transient outage from a constraint refusal | `[CONFIRMED]` |

### 2.2 Relay path — behaviour BEFORE and AFTER 7.10 is IDENTICAL (no code was changed)

`hr-audit-outbox-relay.service.ts`, unchanged:

| Line | Behaviour |
|---|---|
| `:80-98` | `relay()` polls `AuditOutbox` where `nextAt <= now`, `BATCH_SIZE = 50` |
| `:202-214` | `claim()` — optimistic claim on `attempts`; the lease pushes `nextAt` to now + `CLAIM_LEASE_MS` (30s) |
| `:131` | `const result = await this.auditPort.record({ ...event, auditId: row.auditId })` — **the only thing the relay is ever told** |
| `:133-140` | `recorded` / `duplicate` → row deleted (the only deletion path) |
| `:142-157` | `conflict` → `reschedule(row, true, true)` → **parked IMMEDIATELY** (24h) with an alarm |
| `:160-170` | `rejected` → `reschedule(row, true)` → `deterministic = true`, **`parkNow = false`** |
| `:171-177` | thrown error (transport/DB) → `reschedule(row)` → linear backoff |
| `:216-245` | `reschedule()`: `deterministicRejection = deterministic && nextAttempt >= REJECTED_PARK_AFTER_ATTEMPTS`; parked ⇒ `REJECTED_PARK_MS` (86 400 000), else `min(MAX_BACKOFF_MS, nextAttempt * 60_000)` |
| `:42-57` | constants: `BATCH_SIZE 50`, `MAX_BACKOFF_MS 300_000`, `REJECTED_PARK_AFTER_ATTEMPTS 100`, `REJECTED_PARK_MS 86_400_000`, `CLAIM_LEASE_MS 30_000`, `POLL_INTERVAL_MS 10_000` |

**The actor-FK event's actual fate in the relay:** attempt 1 → 60 s, attempt 2 → 120 s, … capped at
5 minutes, and only at attempt **100** is the row parked to a once-a-day retry. That is precisely the
"rescheduled until attempt 100" behaviour the phase was written to stop — and it is the behaviour
measured live on the dev database (§7).

### 2.3 Consumer path — the same conflation, and a worse terminal state

`audit-ingest.consumer.ts`, unchanged:

| Line | Behaviour |
|---|---|
| `:210` | `const result = await this.audit.record(validation.event)` — the same `record()`, the same code |
| `:212-215` | `result.status === 'rejected'` → `return result.code === 'AUDIT_WRITE_FAILED' ? 'retry' : 'dropped'` (its own comment: "a transient write failure is retried") |
| `:166` | `if (action === 'retry') channel.nack(message, false, true)` — requeue, FOREVER |
| `:173` | the same requeue on an unexpected throw |
| `:158` | `channel.prefetch(AUDIT_MAX_IN_FLIGHT)` bounds concurrency, **not** attempts |

* There is **no** attempt ceiling, **no** dead-letter exchange, **no** `x-death` inspection and **no**
  max-delivery bound in the file (a search for `x-death|redelivered|maxAttempt|dead.?letter` returns
  only prose). So the consumer does not merely retry the actor FK 100 times — it redelivers it
  indefinitely, with no backoff.
* **The consumer has no terminal state to reuse.** Its only stop is `ack`, and every code other than
  `AUDIT_WRITE_FAILED` means `'dropped'` (`:215`), i.e. `ack`. Classifying the actor FK there would
  trade an infinite retry for **silent evidence loss** — the opposite of the phase's "preserve the
  record" requirement. The relay at least keeps the row; the consumer would discard the event.
* The consumer's existing expectations already pin all of this and stay green:
  `audit-ingest.consumer.spec.ts:293` "RETRIES an environmental write failure, with requeue set"
  (`AUDIT_WRITE_FAILED` ⇒ `nackArgs() === [false, true]`); `:310` "never requeues a CONTRACT
  rejection" (`AUDIT_CONTRACT_MISMATCH` is ALREADY distinct, and must stay so); `:327` duplicate ⇒
  ack; `:342` conflict ⇒ ack; `:357` unexpected ⇒ requeue. `[CONFIRMED]`

### 2.4 Where the `P2003` + constraint-name discriminator DOES exist

| Fact | Evidence |
|---|---|
| The FK is written from the actor identity | `platform-audit.service.ts:107` — `userId: subject.actorId ?? undefined` (FK → `core_db."User"`, `onDelete: SetNull`) |
| The raw error is caught and COLLAPSED | `platform-audit.service.ts:124-146`. The only special case is `P2002` (concurrent duplicate, `:127-133`); everything else is logged at `:135-138` — that log line is the ONLY place an operator can see the constraint name — and returned as `{ status: 'rejected', code: 'AUDIT_WRITE_FAILED' }` (`:140-145`) |
| The exact-match pair is provable one layer down | `platform-audit.service.spec.ts:456` "the actor foreign key (P2003) — the contract, not a suppression (P1)"; `:470-473` asserts the real message `Foreign key constraint violated on the constraint: 'AuditLog_userId_fkey'`; `:500-505` a FK-health matrix that refuses only when `data.userId !== null` |
| The real payload's `meta.field_name` shape | `hr.e2e-spec.ts:1749-1809` measures a LIVE refusal: `P2003`, `meta.modelName`, and `meta.field_name` of the form `'<constraint> (index)'` — the suite asserts `'Attendance_tenant_employee_fkey (index)'`. Any matcher for `AuditLog_userId_fkey` must accept that exact `(index)` suffix |

### 2.5 Step-1 conclusion (the question the phase asked)

`audit-ingest.consumer.ts:215` **does** face the same code class (`AUDIT_WRITE_FAILED`) — but
**neither path can see the actor FK**. "The same exact failure path" is therefore unconfirmable at
either call site, and the two paths do not share a remedy: the relay parks and keeps, the consumer
can only ack and lose. Step 2's own instruction — "if the two paths use different error contracts,
document the difference instead of forcing one shared classifier" — is the instruction that governs.
`[CONFIRMED]`

---

## 3. STEP 2 — WHY THE NARROW CLASSIFICATION IS NOT IMPLEMENTABLE AS WRITTEN (THE BLOCKER)

Three independent obstacles. Any ONE of them is sufficient to stop; all three are present.

**Obstacle 1 — the discriminator never crosses the port.**
Step 2 says: *"Match the specific Prisma FK error using the verified combination of `P2003` and
`meta.field_name` identifying `AuditLog_userId_fkey`."* At `hr-audit-outbox-relay.service.ts:131` and
`audit-ingest.consumer.ts:210` the only value in hand is an `AuditRecordResult`. The error object, its
`code` and its `meta` are destroyed inside the callee (`platform-audit.service.ts:124-146`). There is
no `P2003` and no `field_name` in either path, so **there is nothing to match**. Implementing that
sentence literally requires editing `PlatformAuditService` or the contract — which the phase forbids:
*"Do not modify schema, migrations, the audit contract, or actor identity semantics in this phase."*

**Obstacle 2 — the existing terminal mechanism cannot carry the extra meaning.**
*"Reuse the existing terminal/non-retryable disposition mechanism"* = `reschedule(row, deterministic,
parkNow)` (`:216-245`). That mechanism works and is proven twice: the `conflict` branch (`:142-157`)
and the malformed-payload branch (`:122-129`) both pass `parkNow = true`. But `parkNow` is
unconditional for whatever the call site chooses to park. If the `rejected` branch (`:160-170`) passed
`parkNow = true` for the whole `AUDIT_WRITE_FAILED` class — the only form available without Obstacle
1's discriminator — then **a momentary Core-database outage would be parked for 24 hours** instead of
recovering on its 60-second first step. That directly violates Step 2's *"Preserve existing
retry/backoff behavior for transient database errors and unrelated failures."* Narrowness is the
requirement, and narrowness needs the discriminator.

**Obstacle 3 — the consumer has no disposition mechanism to reuse at all.**
On the consumer path the rejected-branch options are `'retry'` (nack + requeue, forever) or
`'dropped'` (ack = discard) — `audit-ingest.consumer.ts:212-215`. There is no park, no dead-letter
exchange and no attempt bound. Choosing `'dropped'` would discard an audit event, the opposite of
*"Preserve the outbox record ... Do not create an AuditLog row with a substituted or nulled actor."*

**The phase's own stop rule therefore governs.**
*"If the existing terminal-state mechanism cannot meet these requirements without weakening integrity
or changing the contract, stop and document the blocker rather than inventing a new disposition
mechanism."* That is exactly this situation: the required narrowness can only be expressed by the
audit contract itself — a new member of the closed `AuditRejectionCode` union
(`audit.contract.ts:67-76`) naming the actor-FK refusal, produced by the one layer that can see the
raw error (`platform-audit.service.ts:124-146`). That is a contract decision, and this phase excludes
it. **STOPPED. DOCUMENTED. NO NEW MECHANISM INVENTED.**

**One sub-requirement is also unmeetable, and is recorded as such rather than relocated.** Step 2 asks
to *"Confirm that the error reaches a visible, observable terminal state on the first attempt rather
than being rescheduled until attempt 100."* The nearest existing state — `deterministicRejection` at
`:225` — is deliberately gated at `REJECTED_PARK_AFTER_ATTEMPTS = 100` (`:49`). Moving that gate is
precisely what Obstacle 2 forbids without a discriminator. The requirement is **NOT MET**.

---

## 4. STEP 3 — WHAT WAS IMPLEMENTED, AND WHY ONE TEST IS THE COMPLETE DELIVERABLE

**Exact files changed: ONE, and it is a test file.**

* `apps/api/src/modules/hr/hr-audit-outbox-relay.spec.ts` — **MODIFIED** (`git status` → ` M`),
  255 → 283 lines, one test added at `:244-270` (plus its blank separator). All 283 lines are CRLF and
  there are **0 bare LF**, so the file's line-ending style is untouched.
* `hr-audit-outbox-relay.service.ts`, `audit-ingest.consumer.ts`, `platform-audit.service.ts`,
  `audit.contract.ts` — **UNMODIFIED**, each verified clean by `git status --porcelain`.

**The test** (`hr-audit-outbox-relay.spec.ts:244-270`):

```ts
it('does NOT park a rejection on its FIRST attempt — the transient path keeps its 1-minute step', async () => {
  const ctx = buildRelay();
  ctx.setRecordResult({ status: 'rejected', code: 'AUDIT_WRITE_FAILED' });
  ctx.setFindResult([makeRow()]);
  await ctx.service.relay();

  expect(ctx.deleted).toEqual([]);                 // never silently deleted
  expect(ctx.updated).toHaveLength(1);
  expect(ctx.updated[0].data.attempts).toBe(1);     // exactly one attempt consumed
  const backoffMs = (ctx.updated[0].data.nextAt as Date).getTime() - Date.now();
  expect(backoffMs).toBeGreaterThanOrEqual(55_000); // the 1x60s linear step…
  expect(backoffMs).toBeLessThanOrEqual(65_000);    // …NOT the 24h park
});
```

**Why this is the honest deliverable rather than a stand-in for the missing feature.** The only
implementation shape Option A can take today is "park on the first attempt when the code is
`AUDIT_WRITE_FAILED`" — and that shape is itself the regression named in Obstacle 2. This test is the
executable form of that counterexample: it fails the moment someone shortens the park gate to make
Option A "work" without first adding the discriminator. It guards the invariant this phase would
otherwise have broken, and it is the one Step-3 item that is both meaningful and writable today.

**Step-3 checklist, item by item (the phase asked for eight).**

| # | Required test | Status |
|---|---|---|
| 1 | Exact `P2003` + `AuditLog_userId_fkey` classified non-retryable | **NOT IMPLEMENTABLE** — blocked (§3). No test is written for behaviour that does not exist |
| 2 | Other `P2003` failures do not get this classification | **VACUOUS** — no classification was added anywhere, so no `P2003` of any kind changed behaviour. Nothing to pin |
| 3 | Non-FK/transient errors keep their previous retry behaviour | **PROVEN** — the new test (`:244-270`), with `:132` "reschedules on rejection (not silent deletion)", `:154` "reschedules on transport error", `:216` "bounds backoff at MAX_BACKOFF_MS (5 minutes)" |
| 4 | The matching failure does not loop to attempt 100 | **NOT MET** — not achievable without the discriminator; measured live as the opposite (§7: three db's rows sit at exactly 100; the four HR rows are still climbing) |
| 5 | The record is preserved in a terminal/parked state, not deleted | **PARTIAL** — the park mechanism exists and is proven (`:231` park after 100 attempts, `:179` conflict parked immediately, `:165` malformed payload parked); what does **not** exist is parking on the FIRST attempt |
| 6 | Consumer classification tested separately IF that path is changed | **N/A** — the consumer was **not** changed; its current behaviour is documented in §2.3 and already pinned by `audit-ingest.consumer.spec.ts:293`, `:310`, `:357` |
| 7 | Existing conflict/duplicate and audit-contract tests still pass | **PROVEN** — 57/57 across the three targeted suites, exit 0 (§5) |
| 8 | The 7.9 no-fallback contract remains intact | **PROVEN** — no writer was touched, nothing nulls `userId`, and the §7 snapshot shows all nine payloads still carrying their original `actorId` |

---

## 5. STEP 4 — VALIDATION (EXACT COMMANDS, EXIT CODES, RESULTS)

### 5.1 The runs

| # | Command (with cwd) | Exit | Result |
|---|---|---|---|
| 1 | `cd E:\Ariya-Dev\apps\api` then `node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runInBand src/modules/hr/hr-audit-outbox-relay.spec.ts src/platform/audit/audit-ingest.consumer.spec.ts src/platform/audit/platform-audit.service.spec.ts` | **0** | `Test Suites: 3 passed, 3 total` · `Tests: 57 passed, 57 total` · `Time: 8.925 s` (first run 7.677 s — run twice, identical counts) |
| 2 | the same file set with `-t 'does NOT park a rejection on its FIRST attempt'` | **0** | `Test Suites: 1 passed, 1 total` · `Tests: 13 skipped, 1 passed, 14 total` — and the executed line: `√ does NOT park a rejection on its FIRST attempt — the transient path keeps its 1-minute step (9 ms)`, reproduced at 7 ms on the first run |
| 3 | `cd E:\Ariya-Dev\apps\api` then `node ../../node_modules/eslint/bin/eslint.js src/modules/hr/hr-audit-outbox-relay.spec.ts` | **0** | No findings, no output |
| 4 | `cd E:\Ariya-Dev` then `node node_modules/typescript/bin/tsc -p apps/api/tsconfig.json --noEmit` (production context; `tsconfig.json` excludes `**/*spec.ts`) | **0** | No output — clean |
| 5 | `cd E:\Ariya-Dev` then `node node_modules/typescript/bin/tsc -p apps/api/tsconfig.eslint.json --noEmit` (editor/lint context; **includes** specs) | **2** | Exactly ONE error, and it is NOT in a file this phase touched: `apps/api/src/modules/reporting/presentation/report-export-presentation.spec.ts(328,5): error TS2741: Property 'openCount' is missing …`. That file is `git`-clean vs `HEAD`, so the error is pre-existing. **Zero errors in `hr-audit-outbox-relay.spec.ts`** |
| 6 | `cd E:\Ariya-Dev` then `node node_modules/prettier/bin/prettier.cjs --check apps/api/src/modules/hr/hr-audit-outbox-relay.spec.ts` | **1** | Formatting warning — **PRE-EXISTING**; proved in 5.2, and the added block is not implicated |

Suite #1 is the audit-contract evidence the phase asked for: `platform-audit.service.spec.ts` carries
the actor-FK contract tests (`:456-505`) and `audit-ingest.consumer.spec.ts` carries the ack/nack
decision tests (`:293`, `:310`, `:327`, `:342`, `:357`) — all still passing.

### 5.2 The Prettier result, and why it is not a Phase 7.10 defect

`format:check` is **not a currently-green gate** in this repository, so exit 1 here is not evidence
about the change. The measurements:

| Measurement | Exit | Reading |
|---|---|---|
| `--check` on four UNTOUCHED specs (`mission.service.spec.ts`, `platform-audit.service.spec.ts`, `audit-ingest.consumer.spec.ts`, `financial/audit-outbox-relay.spec.ts`) | 1, 1, 1, 1 | The whole spec tree fails the default (`endOfLine: lf`) check, because every source file is CRLF and `apps/api/.prettierrc` sets no `endOfLine` |
| `--check --end-of-line crlf` on three of them | `hr-audit-outbox-relay.spec.ts` 1 · `mission.service.spec.ts` 1 · `audit-ingest.consumer.spec.ts` 0 | Real CONTENT deviations exist pre-change in `mission.service.spec.ts` (untouched) — the failure is repo-wide, not introduced here |
| The exact hunks Prettier wants in the edited file: copied to a throwaway probe in the same directory, `prettier --write --end-of-line crlf`, then `git diff --no-index -U0` | — | `@@ -70 @@`, `@@ -85 @@`, `@@ -94,3 +94,9 @@`, `@@ -274,4 +280 @@` — i.e. the `buildRelay()` helper at 70-99 and the pre-existing "processes multiple rows in order" test at 274+. **No hunk falls inside the added block (244-271)** |
| `--check --end-of-line crlf` on this report and its two most recent siblings (`PHASE-7.9`, `PHASE-7.8`) | 1, 1, 1 | Markdown is inside `format:check`'s glob, but the two sibling reports — written in earlier phases, untouched here — fail identically. The docs tree is not Prettier-clean repo-wide, so this report introduces no new class of deviation |

So the one file this phase changed remains exactly as formatted as it was before the change, and the
added lines are Prettier-conformant under the repo's own config.

### 5.3 Proof that OTHER failures retain their existing behaviour

| Failure class | Mechanism (unchanged) | Evidence |
|---|---|---|
| Transient/platform rejection (`AUDIT_WRITE_FAILED`) | first attempt → 60 s, linear to 5 min cap, park only at 100 | new test `:244-270`; existing `:132` |
| Transport/thrown DB error | `reschedule(row)` → linear backoff | `:154` "reschedules on transport error" |
| Backoff ceiling | `MAX_BACKOFF_MS = 300_000` | `:216` "bounds backoff at MAX_BACKOFF_MS (5 minutes)" |
| Conflict (`DIGEST_MISMATCH`) | parked IMMEDIATELY, alarm logged, row kept | `:143`, `:179` |
| Duplicate replay | `duplicate` ⇒ deletion (idempotent success) | `:122` "deletes on duplicate delivery (idempotent)" |
| Malformed payload | parked immediately, never dispatched | `:165` |
| Lost claim | row left for the next tick, no dispatch | `:205` |
| `AUDIT_CONTRACT_MISMATCH` (consumer) | `'dropped'` ⇒ ack, never requeued | `audit-ingest.consumer.spec.ts:310` |

---

## 6. THE LIVE RESIDUE, RE-MEASURED READ-ONLY (`ariya-dev-postgres`)

Query form used (established by earlier phases — SQL shipped into the container on stdin, because
`psql -c '...'` through PowerShell lower-cases the quoted identifier and then falsely reports
`relation "auditoutbox" does not exist`, which reads exactly like a real empty result):

```
'SELECT ... FROM "AuditOutbox" ...' | docker exec -i ariya-dev-postgres psql -U aria_user -d <db> -tAf -
```

| db | rows | `attempts` per row | `next_at - now()` | state |
|---|---|---|---|---|
| `hr_db` | 4 | **34, 36, 36, 62** | 63 s, 193 s, 243 s, 253 s | **still climbing** — 5-minute cap, NOT parked |
| `commerce_db` | 1 | 100 | +51 045 s (≈14.2 h) | parked (24 h cadence) |
| `production_db` | 2 | 100, 100 | +83 882 s, +83 751 s (≈23.3 h) | parked |
| `finance_db` | 2 | 100, 100 | +48 237 s (≈13.4 h) | parked |

That is the loop the phase was written to stop, measured rather than assumed: **nine rows total, and
the four HR rows are the ones still burning retries** (`sum(attempts) = 168` for HR at the time of
measurement — the number rises while the dev relay runs). Rows in the three non-HR domains have
already crossed `REJECTED_PARK_AFTER_ATTEMPTS = 100` and are on the daily cadence. So Step-3 item 4's
"does not loop to attempt 100" is, today, **false for the HR rows** — they simply have not reached the
gate yet.

**Every one of the nine is a deterministic refusal.** The nine payload `actorId` values are

`hr_db`: `75ea9c74-3205-40bf-a5b5-b6eeda8fce68`, `ac63b312-9b3d-4181-80f2-f92634f9976d`,
`93aa1e43-ec45-4d85-bc06-2fd2c9a133c2`, `fe446738-fc86-4dcb-afe7-00f3a4a7f87e`;
`commerce_db`: `afd75341-0e95-431b-812f-21cf56089f8b`;
`production_db`: `f6877743-ca89-4a13-b599-4be789cd8671`, `d3c1c183-27e7-4076-9d76-d2979df7bfdc`;
`finance_db`: `f7c1a0ed-5a86-4016-b2df-305a9ff3f4b1`, `0dbad125-ab3a-40eb-bec1-77e41b58725f`.

`core_db` holds **7** users in total (`1e30dd04-…`, `4a257bf5-…`, `68b4968c-…`, `a3f1982f-…`,
`cf1fd493-…`, plus the non-UUID literals `approver-user-1` and `super-admin-user`). **None of the nine
actor ids appears among them**, so all nine rows fail the actor FK deterministically and will fail
again on every future attempt — precisely the class that wants a one-shot classification.

*Scope note, so a re-measurer is not misled:* a second, older stack on this machine
(`aria-erp-postgres`, the `aria-s62-rc` deployment) also carries outbox residue — 12 rows in
`commerce_db` at attempts ≈2075 and 20 rows in `production_db` at attempts ≈4872-4890, plus an empty
`hr_db.AuditOutbox`. It is unrelated to this phase's nine rows and was likewise only read.

---

## 7. THE NINE RECORDS ARE UNMUTATED BY THIS PHASE

* Every command this phase ran against a database was **read-only** — `SELECT`, `\l`, `docker ps`,
  `docker inspect`. **No `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, migration or DDL** was executed
  against any database, the dev cluster included.
* All nine rows are still present after the change, with their original `id`, `payload.actorId`,
  `attempts` and `next_at`, and the split is still exactly 4 + 1 + 2 + 2 across
  hr / commerce / production / finance — i.e. identical to the Phase 7.7/7.8/7.9 residue.
* The relay's only deletion path (`recorded` / `duplicate`, `:133-140`) is untouched: the service file
  is unmodified, and the phase's one test change does not execute against a database at all (it uses
  the spec's mocked `PrismaService`).
* Nothing nulls, substitutes or rewrites the actor: `platform-audit.service.ts:107`
  (`userId: subject.actorId ?? undefined`) is unmodified, and no writer was touched — so the 7.9
  no-fallback contract still holds in full.
* The residue is deliberately left in place. Clearing it is not part of 7.10 and was not attempted.

---

## 8. LIMITATIONS, STATED EXPLICITLY

1. **Step 2 is not implemented, at all.** There is no code path anywhere in the system that classifies
   the actor-FK refusal as non-retryable on the first attempt. This is not a partial implementation:
   no service, consumer, contract member, constant or configuration changed. The relay's `rejected`
   branch still behaves exactly as it did before this phase.
2. **Option A is unreachable without a contract change — and that is the finding, not a shortcut.**
   The minimum change that makes it reachable is one new member of the closed `AuditRejectionCode`
   union (`audit.contract.ts:67-76`), emitted by the only layer that can see the raw `P2003` +
   `meta.field_name` (`platform-audit.service.ts:124-146`, alongside the `P2002` case it already
   special-cases). With that member in place the relay needs a one-line narrowing — park immediately
   only for `result.code === <new code>` — and Step-2's "preserve transient behaviour" requirement is
   satisfied by construction rather than by hope.
3. **The consumer must not inherit the new code blindly.** Its non-retry outcome is `'dropped'` ⇒ `ack`
   ⇒ the event is discarded. A future phase must give the consumer a non-lossy terminal disposition
   (a dead-letter exchange, a delivery bound, or a parking row) **before** it is allowed to stop
   retrying. Failing to say that here would be the dangerous omission.
4. **No realtime acceptance is claimed.** This phase ran no end-to-end acceptance against a live
   cluster; the Phase 7.8 realtime acceptance matrix is **unchanged and is not extended or relaxed**
   by this report. No deployment, no staging verification and no production claim is made here.
5. **The `tsconfig.eslint.json` context has one pre-existing type error** in an unmodified spec
   (`report-export-presentation.spec.ts:328`, `TS2741 openCount`) that was present before this phase
   and is unrelated to it; it is reported rather than fixed, because fixing it is out of scope.
6. **The dev relay was running during measurement**, so `attempts` and `next_at` move between reads.
   All residue numbers in §6 are therefore a snapshot with the reading time implied, and the
   per-row `next_at` deltas (not the absolute attempts) are the robust part of the evidence.

---

## 9. ACCEPTANCE SUMMARY

| Phase 7.10 step | Outcome |
|---|---|
| Step 1 — verify both failure paths | **DONE.** One shared `AuditPort` binding (`useExisting`); both paths receive the SAME `AUDIT_WRITE_FAILED` code from a CLOSED union that cannot express the actor FK; the `P2003` + `AuditLog_userId_fkey` discriminator exists only inside `PlatformAuditService` and is discarded there (§2) |
| Step 2 — implement the narrow classification | **BLOCKED, documented, not worked around.** Three independent obstacles: the discriminator never crosses the port; the existing park switch cannot be narrowed without it (and class-wide parking would break transient recovery); the consumer has no non-lossy terminal state. The phase's own stop rule applies (§3) |
| Step 3 — tests | **ONE test added** (`hr-audit-outbox-relay.spec.ts:244-270`) that pins the invariant Option A would have broken, i.e. a first-attempt rejection is NOT parked. Items 1, 2, 4 of the eight are not satisfiable; 3, 7, 8 are proven; 5 is partial; 6 is N/A because the consumer was not changed (§4) |
| Step 4 — validation | **DONE.** 57/57 tests across the three targeted suites (exit 0); the new test proven to run (7 ms); ESLint exit 0; `tsc -p tsconfig.json` exit 0; `tsc -p tsconfig.eslint.json` exit 2 with exactly one pre-existing error in an untouched file; Prettier deviation shown to be repo-wide and pre-existing, with no hunk inside the added lines (§5) |
| Guardrails — schema / contract / actor identity / residue | **INTACT.** No schema, migration, contract or writer touched; all nine dev rows preserved byte-for-byte in their original state; no database write of any kind was performed (§7) |
| Files changed | `apps/api/src/modules/hr/hr-audit-outbox-relay.spec.ts` only (+28 lines) and this report |

**The honest bottom line.** Phase 7.10's goal cannot be achieved at the layers it names, because the
deciding fact is destroyed one layer below them. The correct next move is a contract decision — add a
distinct rejection code for the unresolved actor — taken together with a consumer-side non-lossy
terminal state. Until then the four HR `AuditOutbox` rows keep retrying on a 5-minute cadence, the
other five are parked on a daily cadence, and the one thing this phase could do safely it did: it
proved the invariant and locked it with a test.
