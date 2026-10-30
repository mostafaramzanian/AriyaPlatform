# STAGING VALIDATION REPORT — 2026-10-19

Evidence gathered against the REAL deployed stack — not CI. Every finding cites
the command that produced it.

## 1. Environment identified

Docker (all `Up 24 hours`, `healthy`):

| Container | Port | Role |
|---|---|---|
| `aria-erp-nginx` | 80 | edge |
| `aria-erp-web` | 3000 | frontend |
| `aria-erp-api` | 3001 | API — image `aria-s62-rc:20261013` (built 2026-10-13, **pre-dates the W3/W4 commerce changes**) |
| `aria-erp-postgres` | 5433 | all owner databases (aria_user/…) |
| `aria-erp-rabbitmq` | 5672/15672 | broker — `RABBITMQ_URL=amqp://aria:***@rabbitmq:5672` is set on the API |
| `aria-erp-redis`, `aria-erp-minio`, `aria-erp-mailpit` | — | supporting |
| `aria-erp-e2e-dbproxy` | 5544 | socat → `postgres:5432` **which resolves to `aria-erp-postgres` inside `erp_aria-network` (verified via network aliases)** — i.e. the E2E suite and the deployed stack share ONE postgres |

`new-api` (image `calciumion/new-api:latest`, 2026-09-06) on :3002 is an
unrelated older deployment — NOT a second instance of this codebase.

**Consequence:** no true staging isolation exists — e2e tenants
(`tenant-test-1`, `tenant-b-chge2e-*`) write into the same databases the
deployed stack serves. A dedicated staging environment (or at least a
separate postgres container) is required for a meaningful validation run.

## 2. Migration state — verified on the real database

`docker exec aria-erp-postgres psql -U aria_user -d commerce_db -c "SELECT … FROM _prisma_migrations"`:

```
20261024120000_refund_compensation_unique_link | 2026-10-19 16:39:26 | applied_steps_count=1
20261023120000_multi_partial_refund            | 2026-10-19 15:52:52 | applied_steps_count=1
```

All 24 commerce migrations applied; `prisma migrate deploy` (run by the e2e
global setup against localhost:5544 → this same server) reports
"No pending migrations" for every owner (core 63, cms 1, observability 1,
correspondence 1, hr 13, commerce 24, production 4, financial 3, inventory 1).

Environment `ariya-dev-postgres` (dev stack, :15433): `commerce_db` has NOT
received `20261023*`/`20261024*` — dev database is behind; its drift is
outside this phase (dev env, not staging).

## 3. Legacy-data integrity checks on commerce_db (staging postgres)

```
-- duplicate compensation links under the new partial unique index
SELECT … HAVING count(*)>1                                    → 0 rows
-- compensations must be negative
SELECT count(*) FROM "PaymentRecord" WHERE reverses_payment_id IS NOT NULL AND amount >= 0 → 0
-- compensation/original cross-document links
SELECT … p1.purchase_document_id IS DISTINCT FROM p2.purchase_document_id → 0 rows
-- linked transitions / compensations present
linked_transitions = 0, compensations = 13
```

Constraint `ReturnLifecycleTransition_tenant_id_refund_compensation_key`
present in `\d` output. No pre-existing violations — the unique index was
applied onto clean data (migration contains no DELETE/UPDATE; verified
file contents).

## 4. REAL operational finding — poison outbox loop (FIXED in source)

The deployed API is hot-looping on 20 `production_db."AuditOutbox"` rows:

```
attempts = 2817 each, created_at = 2026-10-07, next_at ≈ now
err: P2003 AuditLog_userId_fkey — audit events for e2e tenants whose
     userIds do not exist in core_db."User"
```

The relays retry `rejected` (deterministic platform refusal) with linear
backoff capped at 5 minutes — forever, since no park/dead-letter existed.

**Fix applied in source (this phase):** all four relays
(`commerce`, `financial`, `hr`, `production` `*-audit-outbox-relay.service.ts`)
now park a row rejected ≥100 times to a once-a-day retry
(`REJECTED_PARK_AFTER_ATTEMPTS = 100`, `REJECTED_PARK_MS = 86_400_000`), keep
the row, and emit `relay.rejected.parked` at ERROR. Transient exceptions keep
the 5-minute backoff. Specs updated + 2 new park tests (production + hr).

**Open:** the 20 existing poisoned rows (e2e tenants polluting the shared DB)
remain until either the missing users exist or the rows are parked by the
new code / removed by an operator. Data cleanup decision = ops.

## 5. Health / readiness

`GET http://localhost:3001/api/v1/health` → `200 {"status":"ok","version":"1.0.0"}`
No readiness/liveness sub-paths on the deployed RC (`/api/v1/health/ready` → 404).
Readiness probing exists in source (`readiness.evaluator.ts`) but the deployed
image predates it — **the RC must be rebuilt before readiness validation can
run on staging.**

## 6. What was NOT run (and why)

| Item | Status | Reason |
|---|---|---|
| G2 commerce flows on staging (purchase→receive→return→refund) | NOT RUN | deployed image is RC 2026-10-13 — it does not contain the W3/W4 endpoints being validated; exercising old code proves nothing |
| G3 two API instances on shared DB+broker | NOT RUN | requires building+deploying the current image twice — a deployment action; infra (rabbitmq+postgres) is present and reachable |
| G4 backup/restore drill | NOT RUN | no org backup procedure identified; `pg_dump` is possible but restore target = same shared server — needs an ops decision |
| Broker publish path | PARTIAL | `RABBITMQ_URL` configured on API; no commerce domain event publishes to it were verified (no broker-using commerce code path exists to exercise) |

## 7. Deployment prerequisite

To make G2–G5 runnable: `docker build` the current source into a new image,
point a **separate** staging postgres + the existing rabbitmq at it, run
`prisma migrate deploy` per owner, then execute the scenario matrix. The e2e
dbproxy sharing the staging postgres must be unwound first — e2e tenants are
already polluting staging data (§1, §4).
