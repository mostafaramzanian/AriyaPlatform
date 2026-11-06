# PHASE SEARCH-CORRESPONDENCE-10 — Deployment Compatibility Remediation and Production Readiness

Status: **`PARTIALLY_RESOLVED`**

| Blocker | Required outcome | This phase's status |
| --- | --- | --- |
| B1 | Reviewed, reversible, deployment-compatible schema migration | **`B1 — PREPARED`** (rehearsed end-to-end; the deployed application awaits authorization) |
| B2 | Verified release image containing the required implementation | **`B2 — BLOCKED`** (no committed revision is buildable; see §D.4) |
| B3 | Dedicated least-privilege identity and verified read-only attachment access | **`B3 — PREPARED`** (Phase-9 premise corrected; policy + procedure prepared; the identity awaits authorization) |
| B4 | Unambiguous, verified application connection path | **`B4 — RESOLVED`** (both paths independently verified; no production change required) |

Every statement below is labelled by how it was established: **measured** (read from the running
target), **executed** (a command ran and its exit code is recorded), **inspected** (source or
configuration read), or **NOT VERIFIED**.

---

## A. Executive result

**Overall status: `PARTIALLY_RESOLVED`.**

- **B4 is RESOLVED** and needed no production change: the application already reaches the correct
  cluster by Docker service name, and the operator path `127.0.0.1:5544` reaches the same cluster —
  both verified by cluster identity, not by TCP success. The trap is `127.0.0.1:5433`, which is **not**
  this deployment.
- **B1 is PREPARED**: the exact migration is additive, the deployed database was dumped and the dump
  verified, a disposable PostgreSQL 16 cluster was built from that dump, and the migration was applied
  there with the repository's own runner. It has **not** been applied to the deployed database — that
  operation is authorization-gated.
- **B2 is BLOCKED on a genuine technical prerequisite, not on authorization.** No revision committed
  to this repository produces a buildable runtime that registers correspondence search: `nest build` at
  HEAD fails with 5 type errors, and HEAD's own descriptor validator would refuse the committed
  source's descriptor even if it transpiled. The state that compiles is the dirty working tree, which
  also carries unrelated unfinished work. See §D.4.
- **B3 is PREPARED**, and the Phase-9 premise is **corrected**: the deployed MinIO credential *does*
  authenticate, and the running API process holds exactly that credential. Nothing about attachment
  reads is broken today. What is genuinely missing is least privilege — the application uses the MinIO
  **root** identity. Creating a dedicated identity is authorization-gated.

**Actual deployed changes made by this phase: none.** Nothing was deployed, migrated, restarted,
reconfigured or rotated. Every production-impacting step below is prepared and awaiting explicit
authorization, and each is listed with its exact target, expected impact, validation command, failure
behaviour and rollback.

**Historical backfill was NOT run.** `npm run search:backfill:correspondence` was not executed in any
mode — not even `--dry-run` — and the reconciliation script was not executed either. No `SearchDocument`
row was written, updated or deleted. Phase 9's corpus measurements were reused as established facts.

---

## B. Starting repository state

Measured at the start of this phase:

| Fact | Value |
| --- | --- |
| Branch | `ui-redesign` |
| Starting HEAD | `81ea7c0c51e5e207904ff13915864f9eef4074a1` |
| Dirty paths at start | `948` (this phase's own new files make it `949`; the 948 are untouched) |
| Staged paths at start | `0` |

Relevant completed phase commits (unchanged by this phase):

```
81ea7c0 docs(correspondence): finalize the phase-9 report provenance
e25c494 docs(correspondence): record the phase-9 report commit hash
86056a4 docs(correspondence): record the phase-9 deployed-corpus read-only assessment
a512291 docs(correspondence): record the phase-8A commit hash
0e84447 fix(correspondence): make the phase-8 XLSX macro probe unique (PHASE SEARCH-CORRESPONDENCE-8A)
9bc2bcd docs(correspondence): record the phase-8 XLSX extraction evidence
0d7bc5f feat(correspondence): index authorized XLSX cell text (PHASE SEARCH-CORRESPONDENCE-8)
```

**The working tree is mid-feature and must not be released from.** `git status` at the start of this
phase showed 225 modified files under `apps/api/src` and a new, unrelated, in-progress feature
(`apps/api/src/login-surface/`), plus the platform search-source half of the correspondence search
work and an entire HR search-source family as **untracked** files:

```
 M apps/api/src/app.module.ts                      (adds LoginSurfaceModule — unrelated to this phase)
 M apps/api/src/platform/search-source/search-source.contract.ts
 M apps/api/src/platform/search-source/search-source.service.ts
 M apps/api/src/platform/search-source/platform-search-source.module.ts
 M apps/api/src/modules/correspondence/correspondence-signature.service.ts
?? apps/api/src/platform/search-source/result-identity.ts
?? apps/api/src/modules/hr/attendance/attendance-search-source.service.ts   (+3 more per HR module)
?? apps/api/prisma/correspondence/migrations/20261102090000_letter_signature_reusable/
```

This matters twice: it is why the release candidate was built from a **pristine export of HEAD**
(§D.2), and it is why B2 is blocked (§D.4).

**Deployment topology (measured, not assumed).** The running stack is *not* this repository's
directory:

| Fact | Measured value |
| --- | --- |
| Compose project | `erp` |
| Compose files actually used | `E:\ERP\docker-compose.yml`, `E:\erp-backups\secrets-s2-20261012\compose.jwt-rotation.override.yml`, `E:\erp-backups\secrets-s7-prod-20261013\compose.s7-prod.override.yml` |
| Deployment working directory | `E:\ERP` — a **separate git clone**, branch `master`, HEAD `edaa744` |
| Deployed API image | `aria-s62-rc:20261013` (`sha256:b142980c644d…`), container `aria-erp-api` |
| Deployed database | `aria-erp-postgres`, `pgvector/pgvector:pg16`, `system_identifier 7680696431275933734` |
| Deployed object store | `aria-erp-minio`, bucket `aria-erp` |

`E:\ERP\apps\api\src\modules\correspondence` contains **no** search file, and
`E:\ERP\apps\api\prisma\correspondence\migrations` contains **only** the baseline migration — so the
deployed *tree* could not build the feature either, independently of the image.

---

## C. B1 — Correspondence schema compatibility

Status: **`B1 — PREPARED`**. Not applied to the deployed database.

### C.1 The exact migration

The repository's committed migration set for this datasource is:

| Migration | Size | Committed? |
| --- | --- | --- |
| `20260915120000_correspondence_baseline` | 15,330 bytes | yes |
| `20261103090000_letter_deleted_at` | 120 bytes | yes (`8d3d51f`) |

`apps/api/prisma/correspondence/migrations/20261103090000_letter_deleted_at/migration.sql` is, in
full:

```sql
-- Phase 4: soft delete on DRAFT letters (centralized Trash).
ALTER TABLE "Letter" ADD COLUMN "deletedAt" TIMESTAMP(3);
```

This identifier was **verified from the repository**, not carried over from the Phase-9 report.

### C.2 Additive audit (inspected)

| Question | Answer | Evidence |
| --- | --- | --- |
| Additive only? | yes — one `ADD COLUMN`, no `ALTER TYPE`, no `UPDATE`, no `TRUNCATE` | the 120-byte file, read in full |
| Drops or rewrites existing rows? | no — `ADD COLUMN` without `DEFAULT` and without `NOT NULL` does not rewrite the table on PostgreSQL 16 | measured post-state, §C.4 |
| Existing rows valid with `NULL`? | yes — all 8 deployed letters end up `NULL`, the "not in trash" value the search predicate reads | §C.4 |
| Indexes/constraints unaffected? | yes — 9 `Letter` indexes and 1 foreign key before and after | §C.4 |
| Safe for the deployed version? | yes — the target is PostgreSQL 16.15 and the statement is the plainest form of `ADD COLUMN` | measured |
| Consistent with `schema.prisma`? | yes — `deletedAt DateTime?` at `apps/api/prisma/correspondence/schema.prisma:217` | inspected |
| Consistent with search + trash lifecycle? | yes — `deletedAt` is the column named by the search predicate and written by the trash withdrawal path | inspected |

### C.3 Backup (executed)

Taken before any rehearsal, from the deployed cluster through its container socket:

```
docker exec aria-erp-postgres pg_dump -U aria_user -d correspondence_db \
  --format=custom --file=/tmp/p10-corr.dump
docker cp aria-erp-postgres:/tmp/p10-corr.dump E:\erp-backups\correspondence_db-pre-p10-<ts>.dump
docker exec aria-erp-postgres pg_dump -U aria_user -d correspondence_db \
  --format=plain --file=/tmp/p10-corr.sql
```

| Check | Result |
| --- | --- |
| `pg_dump` exit code (both formats) | `0` |
| File | `E:\erp-backups\correspondence_db-pre-p10-20261106-213032.dump` |
| Size | `35,132` bytes (non-empty) |
| Completion marker | `-- PostgreSQL database dump complete` present in the plain dump |

### C.4 Rehearsal (executed) — a disposable PostgreSQL 16 cluster

A dedicated, disposable environment was created. It is **not** the deployed cluster, **not** the
development database, and **not** an E2E database:

```
docker network create p10-rehearsal-net
docker run -d --name aria-p10-rehearsal-pg --network p10-rehearsal-net \
  -e POSTGRES_USER=aria_user -e POSTGRES_PASSWORD=aria_password -e POSTGRES_DB=correspondence_db \
  -v aria-p10-rehearsal-data:/var/lib/postgresql/data pgvector/pgvector:pg16
```

| Step | Result |
| --- | --- |
| Cluster identity | PostgreSQL **16.15**, `system_identifier 7705120125704732716` — a **different cluster** from the deployed `7680696431275933734` |
| Restore of the dump | `pg_restore --no-owner --no-privileges` → **exit 0**, no errors |
| Pre-migration equivalence to live | **identical on all 16 measured dimensions** (table below) |

| Dimension | Rehearsal (restored) | Live deployed |
| --- | --- | --- |
| `letters` / `draft` / `sent` | 8 / 6 / 2 | 8 / 6 / 2 |
| `distinct_tenants` / rows per tenant | 2 / `4,4` | 2 / `4,4` |
| `attachments` / `attachment_rows_with_key` | 1 / 1 | 1 / 1 |
| `archive_rows` / `archive_folders` | 1 / 2 | 1 / 2 |
| `ledger_rows` / rollback rows | 1 / 0 | 1 / 0 |
| `letter_col_count` / `letter_index_count` / `fk_count_on_letter` | 23 / 9 / 1 | 23 / 9 / 1 |
| `deletedat_column_present` | 0 | 0 |
| `letter_created_span` | `2026-09-12 18:50:39.279 .. 2026-09-14 11:36:22.62` | identical |
| public tables | 11 | 11, same names |

The migration was then applied **with the repository's own runner, against the HEAD-pinned migration
folder** (a pristine export, so the folder holds exactly the two committed migrations):

```
CORRESPONDENCE_DATABASE_URL=postgresql://…@127.0.0.1:15544/correspondence_db \
node node_modules/prisma/build/index.js migrate deploy \
  --schema=<HEAD-export>/apps/api/prisma/correspondence/schema.prisma
```

| Check | Result |
| --- | --- |
| Migrations found / applied | `2 found` → **applied exactly one**: `20261103090000_letter_deleted_at` |
| Exit code | `0` |
| Column after | `deletedAt` / `timestamp without time zone` / **`is_nullable = YES`** / default `(none)` |
| Rows after | `8`; `deletedAt IS NULL` = **8**; `deletedAt IS NOT NULL` = **0** |
| Ledger after | **2** applied; tail = `20261103090000_letter_deleted_at`; `0` unfinished rows |
| Untouched by the migration | indexes **9**, foreign keys **1**, columns **23 → 24**, tenants `4,4`, statuses `6/2`, attachments 1, archive 1/2 |
| Second run (retry safety) | `No pending migrations to apply.` — exit `0` |
| `migrate status` | `Database schema is up to date!` — exit `0` |

**The deployed database was not written to during the rehearsal.** Measured immediately after, and
again after every later step: the live ledger still holds **1** row, and the live `Letter` table still
has **0** columns named `deletedAt`.

**One migration was deliberately excluded.** The working tree also holds an **untracked** migration,
`20261102090000_letter_signature_reusable` (a `DROP INDEX IF EXISTS "Letter_signatureId_key"`), which
belongs to an in-progress, uncommitted feature (its service-layer counterpart
`correspondence-signature.service.ts` is modified but uncommitted). It is **not** part of this phase's
deployment set, because it is not required by the committed schema or code, and because
`prisma migrate deploy` would have applied it silently had the rehearsal used the working tree's
schema folder. The rehearsal used the HEAD-pinned folder for exactly that reason.

Correction to Phase 9's wording, verified here: the deployed database **does** still have the unique
index `Letter_signatureId_key` (`letter_signatureid_unique_index = 1`), so that migration is *not* a
no-op on this database. Excluding it is therefore a real decision, not a formality.

### C.5 Deployment migration readiness (prepared; authorization required)

| Item | Value |
| --- | --- |
| Exact target | database `correspondence_db` in container `aria-erp-postgres` (`system_identifier 7680696431275933734`), on the *deployed* cluster only |
| Exact proposed change | apply the single migration `20261103090000_letter_deleted_at` |
| Exact command | `CORRESPONDENCE_DATABASE_URL=postgresql://aria_user:***@127.0.0.1:5544/correspondence_db node node_modules/prisma/build/index.js migrate deploy --schema=apps/api/prisma/correspondence/schema.prisma`, run from a **pristine HEAD export**, never from the dirty working tree |
| Does it touch `core_db`? | no — the schema's only datasource is `env("CORRESPONDENCE_DATABASE_URL")`; `migrate deploy` cannot reach another database |
| Seed? | never invoked (`db:seed` is a separate script and refuses `NODE_ENV=production`) |
| Unrelated migrations? | none — the HEAD-pinned folder holds 2 migrations, 1 applied, 1 pending |
| Connection target unambiguous? | yes — `127.0.0.1:5544` is verified by identity (§F); `5433` must not be used |
| Expected impact | sub-second; `ACCESS EXCLUSIVE` on `Letter` for one `ADD COLUMN`; no row rewrite |
| Validation after | `information_schema.columns` → exactly one `deletedAt` row, `timestamp without time zone`, `is_nullable = YES`; `_prisma_migrations` → 2 finished rows |
| Failure behaviour | the statement is transactional; on failure the column is absent and the ledger is unchanged. `ADD COLUMN` cannot half-apply |
| Reversible? | **yes, and the reverse is not `DROP COLUMN`.** Rollback = restore `E:\erp-backups\correspondence_db-pre-p10-20261106-213032.dump`, or leave the nullable column in place, because the deployed runtime is unaffected by it (§G) and the image rollout can still be deferred. Dropping `deletedAt` casually is **not** an approved rollback |
| Compatibility during the window | safe in both directions — the old runtime selects explicit columns and never reads `deletedAt`; the new runtime **requires** the column, hence **migration first, image second** |
| Authorization required | **yes** — the phase's boundary covers "applying a migration to the deployed `correspondence_db`". Not obtained |

---

## D. B2 — Runtime image

Status: **`B2 — BLOCKED`**. The blocker is technical and is *not* an authorization gap.

### D.1 Dependency and module wiring audit (inspected)

| Required component | Where it lives | Present in the committed tree? |
| --- | --- | --- |
| `correspondence.letter` source registration | `apps/api/src/modules/correspondence/correspondence.module.ts` (`providers: [ … LetterSearchSourceService … ]`, `imports: [ … PlatformSearchSourceModule … ]`) | yes (committed) |
| Source key + descriptor | `letter-search-source.service.ts` (`CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY = 'correspondence.letter'`) | yes (committed) |
| Attachment metadata + content projection | `letter-search-source.service.ts`, `letter-search-passages.ts` | yes (committed) |
| TXT/CSV extraction | `attachment-text-extraction.ts` (BOM sniffing, binary sniffing, decode) | yes (committed) |
| PDF worker | `pdf-text-extraction.ts` + `pdf-text-extraction.worker.ts` | yes (committed) |
| DOCX worker | `docx-text-extraction.ts` + `docx-text-extraction.worker.ts` | yes (committed) |
| XLSX worker | `xlsx-text-extraction.ts` + `xlsx-text-extraction.worker.ts` | yes (committed) |
| Storage read integration | `IStorageProvider.readObject` → `MinioProvider.readObject` → `client.getObject` | yes (committed) |
| Correspondence datasource | `CORRESPONDENCE_DATABASE_URL`, `apps/api/prisma/correspondence` | yes (committed) |
| Trash withdrawal/restore integration | `correspondence-trash-wiring.spec.ts` + the module's trash import | yes (committed) |
| **Platform descriptor/validator support** | `platform/search-source/search-source.contract.ts` + `search-source.service.ts` | **NO — uncommitted (` M`)** |

Worker paths are resolved as `<dist>/…/*.worker.js` with a `<file>.ts` fallback that exists only in a
test run (`pdf-text-extraction.ts:320`, `docx-text-extraction.ts:123`, `xlsx-text-extraction.ts:133`).
`Dockerfile.runtime` copies `apps/api/dist` wholesale, so a compiled build carries all three workers.

### D.2 Build attempt (executed) — from a pristine HEAD export

Built from `git archive HEAD` (never from the dirty tree, so no unrelated in-progress feature can leak
into the artifact), with the release lineage's Dockerfile:

| Item | Value |
| --- | --- |
| Build context | `E:\erp-backups\p10-release-src-20261106-213032` (2,298 files, `git archive HEAD`) |
| Build commit | `81ea7c0c51e5e207904ff13915864f9eef4074a1` |
| Dockerfile | `infrastructure/docker/Dockerfile.runtime` (the deployed image's own lineage: `CMD ["node","dist/main.js"]`, `WORKDIR /app/apps/api`, `USER node` — all three match the running container) |
| Proposed tag | `aria-s62-rc:20261106-p10` (unique; the deployed `:20261013` was not overwritten) |
| **Result** | **FAILED — exit 1 at `RUN npm run build --workspace=apps/api`** |

The failure is 5 `TS2353` errors in the committed correspondence source:

```
src/modules/correspondence/letter-search-source.service.ts:166:5  TS2353  'identifierFormats' does not exist in type 'SearchSourceDescriptor'
src/modules/correspondence/letter-search-source.service.ts:353:11 TS2353  'aggregateEntityId' does not exist in type 'SearchSourceAuthorizedEntry'
src/modules/correspondence/letter-search-source.service.ts:385:11 TS2353  'aggregateEntityId' does not exist in type 'SearchSourceAuthorizedEntry'
src/modules/correspondence/letter-search-source.service.ts:420:11 TS2353  'aggregateEntityId' does not exist in type 'SearchSourceAuthorizedEntry'
src/modules/correspondence/letter-search-source.service.ts:435:9  TS2353  'aggregateEntityId' does not exist in type 'SearchSourceAuthorizedEntry'
Found 5 error(s).
```

### D.3 Verification that was still possible, and what was not

A failed build means **no candidate image exists**, so image-level verification cannot be performed by
definition. The two questions the phase asks about the image were nevertheless answered from other
artifacts:

**(a) What the deployed image actually contains (measured, not inferred).** Running the deployed image
with a read-only `ls`/`find` shows the correspondence feature is absent from *both* the module tree and
the compiled output:

| Probe inside `aria-s62-rc:20261013` | Result |
| --- | --- |
| `ls /app/apps/api/dist/modules/correspondence/` filtered to `search|worker|extraction` | **`(none)`** |
| `correspondence.module.js` | present (5,788 bytes, `Oct 13 12:07`) — the module exists, the *feature* does not |
| `ls /app/apps/api/prisma/correspondence/migrations` | **baseline only** (`20260915120000_correspondence_baseline`, `migration_lock.toml`) |
| `find /app/apps/api/dist -name "*worker*"` | **no output** — no worker asset anywhere |
| `ls /app/apps/api/prisma/seed.ts` | `No such file or directory` (matches `docs/DEPLOYMENT.md`) |
| `find /app/apps/api/dist -type f \| wc -l` | 2,512 |

**(b) Worker packaging and spawnability (executed against a compiled `dist/`).** Because the packaging
question is about compiled artifacts rather than about this particular build, it was verified directly
on a compiled tree produced by the repository's own build:

```
ARTIFACT xlsx-text-extraction.worker.js -> 2923 bytes
ARTIFACT pdf-text-extraction.worker.js  -> 7833 bytes
ARTIFACT docx-text-extraction.worker.js -> 3278 bytes
TS_FILES_IN_COMPILED_DIR 0          <-- no .ts fallback exists, so the COMPILED worker was used
XLSX_BYTES 6473
EXTRACT_VALID_XLSX {"extracted":true,"text":"Sheet1\nAR-1405-00042 | تعداد | 1250000\nدفتر مرکزی","worksheetCount":1,"cellsRead":4,"sharedStringsRead":3,"textChars":49}
EXTRACT_WRONG_MIME {"extracted":false,"failure":"xlsx_type_conflict"}
EXTRACT_OLE_XLS   {"extracted":false,"failure":"xlsx_ole_container"}
EXTRACT_NOT_ZIP   {"extracted":false,"failure":"xlsx_signature_missing"}
exit=0 seconds=1
```

A real workbook was parsed by a spawned `node:worker_threads` worker that can only have been the
compiled one, and the three refusal paths answered exactly as specified. **Worker packaging is
sound** — the image does not need to be rebuilt to fix it.

**NOT VERIFIED (and unverifiable without a buildable commit):** the candidate image's digest, its
in-image module graph, in-container startup, and its absence of developer-local absolute paths.

### D.4 The blocker, stated precisely

`B2` cannot be closed by building harder, and this is the finding that Phase 9 could not see from the
outside:

1. **The committed tree does not compile.** `nest build` at HEAD fails with the 5 errors in §D.2. The
   correspondence search source is committed; the platform contract it depends on is not.
2. **Compiling would not be enough either.** HEAD's
   `validateSearchSourceDescriptor` accepts only
   `['key','ownerModuleId','weightClass','routeTemplate']` and rejects anything else with
   `SOURCE_KEY_INVALID` (`search-source.contract.ts`, committed). The committed correspondence source
   declares a 5th field, `identifierFormats`, at registration time. So at HEAD the source could not
   register even if the type error were silenced — the feature is non-functional *by construction* at
   the committed revision, not merely behind a type gate.
3. **The state that does work is uncommitted.** `tsc --noEmit -p apps/api/tsconfig.build.json` in the
   working tree exits **0** (23.1 s). The code that makes the feature compile and register is the
   uncommitted platform half (`search-source.contract.ts`, `search-source.service.ts`,
   `platform-search-source.module.ts`, `result-identity.ts`), which is simultaneously the contract the
   untracked HR search sources depend on.
4. **Consequence for B2's required outcome.** A "verified release image containing the required
   implementation" requires a *committed* revision that builds. No such revision exists today. Building
   from the working tree instead would ship, in the same image: `LoginSurfaceModule` registered in
   `app.module.ts`, 225 modified API files, and a half-landed signature-reuse feature — precisely what
   §1's scope forbids.

**Exact required action (owner decision, not an operational authorization):** land the platform
search-source half of the correspondence search work as a reviewed commit (contract + service +
module + `result-identity.ts`, together with the correspondence-source consumer that needs them),
confining unrelated work (`login-surface`, the HR search sources, signature reuse) to its own change —
then this phase's build is a 4-minute re-run of §D.2 and the image verification in §D.3 becomes
possible. This is the same class of gap Phase 9 hit with the untracked signature migration: work that
exists only on one workstation.

### D.4.1 Build/rollback record (prepared)

| Item | Value |
| --- | --- |
| Previous (deployed) image | `aria-s62-rc:20261013`, `sha256:b142980c644d23c12b4e134a33d06397d62df2afba7ecbc50543dcffb7899ff7`, container `aria-erp-api` |
| Candidate image | **none** — the build failed, so nothing is proposed for rollout |
| Rollback | not applicable yet; when a candidate exists, rollback = re-create `aria-erp-api` from the unchanged `:20261013` tag. That image remains present and its runtime is compatible with the new schema (§G), so a rollback after the migration is safe |

### D.5 Deployment compatibility (audited)

| Question | Answer | Basis |
| --- | --- | --- |
| Which image runs now? | `aria-s62-rc:20261013`, container `aria-erp-api` | measured |
| Rolling replacement or single-container restart? | single container; the compose file declares one `api` service and the deployed stack runs exactly one | measured |
| Can multiple instances run during rollout? | not without a second compose service; the deployed contract is one instance | inspected |
| Can the **old** runtime coexist with the **new** schema? | **yes** — Prisma selects explicit columns; an extra nullable `deletedAt` is invisible to code that never names it | inspected + rehearsal |
| Can the **new** runtime coexist with the **old** schema? | **no** — the search predicate and the trash withdrawal path name `deletedAt`, and the deployed database had no such column (`ERROR: column "deletedAt" does not exist`) | Phase 9, re-measured here |
| Must rollout be migration-first or application-first? | **migration first**, then image | follows from the two rows above |
| Does application startup require the new column? | no — the column is read on demand, so a boot does not fail on it; queries do | inspected |

| Runtime | Old schema (no `deletedAt`) | New schema (`deletedAt` present) |
| --- | --- | --- |
| **Current deployed runtime** (`:20261013`) | Verified: this is today's state; the image carries no correspondence search code at all, so the feature is absent rather than broken | Verified compatible: additive nullable column, not referenced by this runtime — which is why a rollback after migration is safe |
| **New candidate runtime** | Not applicable — no candidate can be built from any committed revision (§D.4), so this cell is **NOT VERIFIED** and must not be assumed | Expected compatible by inspection (the schema matches the migration's own folder), but **NOT VERIFIED** because no image exists to test |

**Ordering implication.** The migration may be applied before the image anyway, because the deployed
runtime is indifferent to it. That decoupling is deliberate: it lets the schema move forward in its own
reversible step, and a failed image rollout never leaves the database stranded.

---

## E. B3 — MinIO

Status: **`B3 — PREPARED`**, with the Phase-9 premise corrected.

### E.1 What Phase 9 reported, and what is actually true (measured)

Phase 9 recorded "deployed MinIO credentials return `AccessDenied`". That measurement was real, but its
**cause** was misattributed: the rejected credential was `minioadmin`, a *compose-file literal* rather
than the credential the deployment uses. Measured now, without printing any secret:

| Probe | Result |
| --- | --- |
| `minioadmin:minioadmin` against the deployed server | `mc: <ERROR> … The Access Key Id you provided does not exist in our records.` |
| The credential in the container's mounted `/run/secrets/MINIO_ROOT_{USER,PASSWORD}` | **authenticates**: `mc ls` lists `aria-erp/` and `aria-media/` |
| The **running API process's own** `MINIO_ACCESS_KEY` | SHA-256 **identical** to the mounted secret file (`d1548dbeb6c0f1eb…`); `MINIO_ACCESS_KEY=minioadmin` → **NO**, `MINIO_SECRET_KEY=minioadmin` → **NO** |
| Why the compose literal is still visible in `docker inspect` | the deployed override replaces the command with a shell that `export`s `MINIO_ACCESS_KEY="$(cat /run/secrets/MINIO_ROOT_USER)"` before `exec node dist/main.js`; the env snapshot shows the literal, the process shows the real value |
| Storage health | `/minio/health/live` → `200` |

**Attachment reads are therefore not broken in the deployed environment.** The application holds the
correct credential and uses it. What is genuinely wrong is **authority**: that credential is the MinIO
**root** identity, so the whole application — not only correspondence — holds object-store authority it
does not need.

### E.2 The storage contract actually required (inspected)

| Operation | Provider method | S3 call | Needed by correspondence search/extraction? | Needed by the app's write paths? |
| --- | --- | --- | --- | --- |
| bounded object read | `readObject` | `getObject` | **yes** (`letter-search-source.service.ts`, `attachment-text-extraction.ts`) | no |
| presigned download URL | `getUrl` | `presignedGetObject` (signed locally; the browser's GET is authorised against the *identity's* policy) | no | yes |
| upload | `upload` | `putObject` **+ `bucketExists`/`makeBucket`** via `ensureBucket` | no | yes |
| delete | `delete` | `removeObject` | no | yes |

Two consequences, both deliberate:

1. The search/extraction path needs **`s3:GetObject` only** — no listing, no bucket metadata, no
   administration, no write, no delete. `MinioProvider` never calls `statObject` or `listObjects`, and
   `bucketExists` lives inside `upload()` rather than in the read path.
2. Replacing the **application's** identity with a scoped one is a different change: it must keep
   `putObject`, `removeObject` and the bucket-existence check working, it touches credentials shared
   with announcements, CMS media and signatures, and it therefore falls under "do not silently rotate
   or replace credentials currently used by unrelated services". It is recommended and prepared as a
   follow-up, and **not** performed here.

### E.3 Least-privilege policy (prepared)

Committed as `infrastructure/minio/policies/correspondence-search-readonly.json`:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "CorrespondenceAttachmentReadOnly",
      "Effect": "Allow",
      "Action": ["s3:GetObject"],
      "Resource": ["arn:aws:s3:::aria-erp/correspondence/*"]
    }
  ]
}
```

Scope rationale, measured against the deployment: the bucket is `aria-erp`; every correspondence
attachment and signature key lives under `correspondence/`
(`correspondence/<tenantId>/<attachmentId>/<safeFileName>` and
`correspondence/signatures/<userId>/<signatureId>/<safeFileName>`), and a recursive listing of that
prefix returns **17** objects. No other bucket and no other prefix is granted. No `s3:ListBucket` is
granted, because the read path never lists — if a future change needs it, the policy must be widened
deliberately rather than pre-widened "just in case".

### E.4 Provisioning (prepared; authorization required — NOT executed)

```
mc admin user add    <alias> correspondence-search-reader <secret-from-the-approved-secret-store>
mc admin policy create <alias> correspondence-search-readonly ./infrastructure/minio/policies/correspondence-search-readonly.json
mc admin policy attach <alias> correspondence-search-readonly --user correspondence-search-reader
```

Secret handling: the secret is generated by, stored in and read from the deployment's approved secret
mechanism (`E:\erp-backups\secrets-*`, mounted as compose `secrets:`). It must never enter a shell
history, a report, a test, a `.env.example`, or a chat message, and it must not be printed even for
verification — every check below uses exit codes and error text only.

| Item | Value |
| --- | --- |
| Exact target | the deployed MinIO server behind container `aria-erp-minio` (internal endpoint `minio:9000`, bucket `aria-erp`) |
| Exact proposed change | create **one** IAM user, **one** policy, **one** attachment; no existing credential or policy is modified |
| Expected impact | none on running services — nothing consumes the new identity until an operator (or a later, separately authorised configuration step) uses it |
| Validation | with the new credential only: `mc stat` on the 63-byte `correspondence/…/p50-attach-test.txt` succeeds; `mc cp` is refused; `mc rm` is refused; `mc ls` of `aria-media` is refused; `mc admin user list` is refused |
| Failure behaviour | a refused verification aborts the change; detaching the policy leaves the application untouched |
| Reversible? | yes — `mc admin policy detach` then `mc admin user remove`; nothing else references the identity |
| Authorization required | **yes** — "changing deployed MinIO users, policies, or credentials" |

### E.5 Verification performed today (executed, against the deployed object store)

| Check | Result |
| --- | --- |
| The credential from the mounted secret files can read | **pass** — `aria-erp` and `aria-media` listed; `exit 0` |
| The live correspondence attachment is readable and identifiable | **pass** — `mc stat` → `p50-attach-test.txt`, `63 B`, `Content-Type: text/plain`; byte count read = `63` |
| A missing object is refused rather than silently empty | **pass** — `Object does not exist` |
| Does a dedicated read-only identity exist yet? | **no** — `mc admin user list` shows no service identities; only MinIO's built-in policies (`readonly`, `readwrite`, `writeonly`, `consoleAdmin`, `diagnostics`) exist |
| The dedicated identity's positive/negative capability checks | **NOT VERIFIED** — the identity cannot exist without the authorization above |
| Secret disclosure | **none** — credentials were read only *inside* the container from the mounted files; every comparison in this report is a SHA-256 digest or a boolean "is it the literal" test |

## F. B4 — PostgreSQL connection path

Status: **`B4 — RESOLVED`**. No production change was needed: the ambiguity was diagnosed, the correct
path was identified, and both required endpoints were verified by cluster identity.

### F.1 The collision, explained (measured)

`docker-compose.yml` publishes postgres on the loopback as `127.0.0.1:5433:5432`, and
`docs/DEPLOYMENT.md` describes postgres as "host `:5433`". On this host that is **not** where a
connection lands:

| Evidence | Value |
| --- | --- |
| `netstat -ano` / `Get-NetTCPConnection -LocalPort 5433` | `0.0.0.0:5433` and `[::]:5433` are **LISTENING twice**: PID **8812** *and* PID **10444** |
| PID 8812 | `C:\Program Files\PostgreSQL\15\bin\postgres.exe` — a **native Windows PostgreSQL service** (`postgresql-x64-15`, Running/Automatic) |
| PID 10444 | `com.docker.backend` — Docker Desktop's port proxy for the compose publication |
| Native cluster configuration | `C:\Program Files\PostgreSQL\15\data\postgresql.conf` → `listen_addresses = '*'`, **`port = 5433`** |
| What a host connection actually reaches | `psql -h 127.0.0.1 -p 5433 -U aria_user -d correspondence_db` → **`FATAL: role "aria_user" does not exist`** |
| Identity of that server | `psql -h 127.0.0.1 -p 5433 -U postgres -d postgres` → **`PostgreSQL 15.18, compiled by Visual C++ build 1944`** — different major version, different build, different cluster |
| What the compose publication claims | `docker port aria-erp-postgres` → `5432/tcp -> 0.0.0.0:5433`, `5432/tcp -> [::]:5433` |

Two processes own sockets on the same port, so which one accepts a given connection is not
deterministic — and in practice the **native PostgreSQL 15** answers. Consequences: Phase 9's host-side
`PrismaClientInitializationError` on port `5433` was **not** a statement about the deployed database;
and any operator script pointed at `5433` is talking to an unrelated cluster.

**No service was stopped, killed, reconfigured or restarted to remove the ambiguity.** The native
PostgreSQL 15 service was left exactly as found, and no Docker port binding was altered.

### F.2 Canonical application endpoint (verified from inside the application's network)

```
docker run --rm --network erp_aria-network pgvector/pgvector:pg16 \
  psql -h postgres -p 5432 -U aria_user -d correspondence_db -At -c "select …"
→ in_network_16.15 (Debian 16.15-1.pgdg12+2) | correspondence_db | aria_user | 172.19.0.7/32 | 5432 | 7680696431275933734
```

`postgres:5432` on network `erp_aria-network` reaches the deployed cluster and its `system_identifier`
matches the deployed cluster exactly (`7680696431275933734`). This is the endpoint every
`*_DATABASE_URL` in the deployment already uses; no environment change is required.

### F.3 Operator endpoint (verified from the host)

```
psql -h 127.0.0.1 -p 5544 -U aria_user -d correspondence_db -At -c "select …"
→ PostgreSQL 16.15 (Debian 16.15-1.pgdg12+2) | correspondence_db | aria_user | 5432 | 7680696431275933734
```

`127.0.0.1:5544` is the repository's own documented operator route (`e2e-dbproxy`: `socat` →
`postgres:5432`), and it is owned **only** by Docker's two publication sockets — no foreign listener
competes for it, unlike `5433`. It therefore removes the ambiguity for host-side tools without any port
change. A socket path (`docker exec aria-erp-postgres psql …`) remains the zero-port fallback and was
used for every enumeration in this report.

| Path | Endpoint | Verified destination | Use |
| --- | --- | --- | --- |
| **Application (canonical)** | `postgres:5432` on `erp_aria-network` | `7680696431275933734`, 16.15 | container-to-container, all nine datasources |
| **Operator (canonical)** | `127.0.0.1:5544` (e2e-dbproxy) | `7680696431275933734`, 16.15 | host-side tools, migrations, `psql` |
| Operator (fallback) | `docker exec aria-erp-postgres psql …` | container-local socket | anything that must be immune to host port conflicts |
| **Avoid** | `127.0.0.1:5433` | **PostgreSQL 15.18 (native) — a different cluster** | never for this deployment |
| Avoid | `127.0.0.1:5545` | an unrelated leftover container (`aria-e2e-postgres-verify`), 16.15 but not this cluster | never for this deployment |

Both canonical paths carry an explicit database name, an explicit role, a bounded connection timeout on
the application side, and no credentials embedded in source or scripts (compose interpolates them;
operator commands take them from the environment).

**NOT VERIFIED / not applicable:** TLS. Postgres traffic in this deployment is in-network plain TCP and
`docs/DEPLOYMENT.md` states TLS is terminated externally; this phase added and removed no TLS setting.

### F.4 One further deployment-drift observation (measured)

The *running* containers publish `0.0.0.0` (`aria-erp-postgres`, `aria-erp-api`, `aria-erp-minio`,
`aria-erp-e2e-dbproxy`, …), while the committed `docker-compose.yml` publishes the loopback only — the
"HS-6" loopback hardening in the working tree is newer than the running stack. This is consistent with
the rest of the picture (a stale tree, a stale image, override files from October) and it is a
rollout-time consideration, not something this phase changed.

---

## G. Cross-component compatibility

| Component | Expected version/configuration | Actual verified state | Status |
| --- | --- | --- | --- |
| Application image | a candidate digest built from a committed revision containing the feature | **no candidate exists** — the HEAD build fails (§D.2); the running image is `aria-s62-rc:20261013`, which contains no correspondence search code | **NOT VERIFIED / BLOCKED** |
| Correspondence schema | migration `20261103090000_letter_deleted_at` applied | deployed: `deletedAt` absent, ledger = baseline only (1 row). Rehearsal: applied cleanly on an identical copy | **PREPARED (not deployed)** |
| Core schema | unchanged by this phase | untouched; the correspondence schema declares no other datasource, so no DDL reached `core_db` | **UNCHANGED** |
| PostgreSQL route | canonical endpoint with verified identity | application path `postgres:5432` → identity matches; operator path `127.0.0.1:5544` → identity matches; `5433` proven to be a different cluster | **RESOLVED** |
| MinIO endpoint | deployed bucket `aria-erp`, prefix `correspondence/` | 17 objects listed; the live attachment read at 63 bytes; health `200` | **VERIFIED** |
| MinIO identity | dedicated least-privilege identity | **does not exist**; the application uses the root identity (which does work) | **PREPARED (not created)** |
| Correspondence search source | registered in the running runtime | **not registered** — the code is not in the image, and the committed platform half cannot register it | **NOT VERIFIED / BLOCKED** |
| XLSX worker | packaged and resolvable | compiled artifact present (2,923 B) and a real workbook parsed through it; **absent from the deployed image** | **VERIFIED (artifact) / NOT VERIFIED (in-image)** |
| PDF and DOCX workers | packaged and resolvable | compiled artifacts present (7,833 B / 3,278 B); **absent from the deployed image** | **VERIFIED (artifact) / NOT VERIFIED (in-image)** |
| Search projection lifecycle | pushes/withdrawals through `SEARCH_SOURCE_PORT` | 516 correspondence tests pass, including withdrawal, refresh and trash-wiring suites; **0 `correspondence.letter` rows exist today** | **VERIFIED (unit) / INACTIVE (runtime)** |
| Trash withdrawal and restore | letters leave and re-enter the index via `deletedAt` | `correspondence-trash-wiring.spec.ts`, `trash.service.spec.ts`, `trash-reconcile.service.spec.ts` pass; the column the path writes exists only in the rehearsal | **VERIFIED (unit) / NOT VERIFIED (deployed schema)** |
| Tenant and confidentiality authorization | unchanged | no authorization logic, visibility predicate, entitlement decision or confidentiality rule was modified by this phase | **UNCHANGED** |

Read together: the *code* and the *paths* are in good order, the *deployment* is not. The two cells that
block the objective — the application image and the search-source registration — trace to one cause: an
uncommitted platform half (§D.4).

---

## H. Automated verification

All commands ran locally; none wrote to a deployed database or to deployed storage. Exit codes are the
real ones.

| # | Check | Command (abridged) | Result | Exit | Duration |
| --- | --- | --- | --- | --- | --- |
| 1 | Release image build | `docker build -f infrastructure/docker/Dockerfile.runtime -t aria-s62-rc:20261106-p10 <HEAD export>` | **FAILED** — 5 × TS2353 in `letter-search-source.service.ts` | `1` | 2 m 23 s |
| 2 | Production type-check | `node node_modules/typescript/bin/tsc --noEmit --incremental false -p apps/api/tsconfig.build.json` | clean | `0` | 23.1 s |
| 3 | Correspondence unit suites | `node …/jest.js --runInBand --testPathPatterns=modules/correspondence` | **19 suites / 516 tests passed** | `0` | 42.8 s |
| 4 | Trash + search suites | `… --testPathPatterns=src/(trash\|search)/` | **15 suites / 392 tests passed** | `0` | 14.1 s |
| 5 | Platform search-source suites | `… --testPathPatterns=platform/search-source` | **3 suites / 154 tests passed** | `0` | 8.2 s |
| 6 | Migration rehearsal (apply) | `prisma migrate deploy` against the disposable cluster, HEAD-pinned schema | applied exactly 1 migration | `0` | < 1 s |
| 7 | Migration rehearsal (idempotence) | same command, second run | `No pending migrations to apply.` | `0` | < 1 s |
| 8 | Migration state | `prisma migrate status` | `Database schema is up to date!` | `0` | < 1 s |
| 9 | Deployed-schema re-verification (read-only) | `select count(*) from _prisma_migrations` / `information_schema.columns` | `1` / `0` — unchanged by this phase | `0` | < 1 s |
| 10 | Backup | `pg_dump --format=custom` and `--format=plain` | 35,132 bytes; completion marker present | `0` | < 5 s |
| 11 | Restore rehearsal | `pg_restore --no-owner --no-privileges` | no errors | `0` | < 5 s |
| 12 | Compiled-worker round trip | `node p10-worker-probe.cjs apps/api/dist` | valid workbook extracted; 3 refusal paths correct | `0` | 1 s |
| 13 | Deployed-image content probe | `docker run --rm --entrypoint sh aria-s62-rc:20261013 …` | no search/worker/extraction assets | `0` | < 5 s |
| 14 | MinIO credential probes (non-disclosing) | `mc ls` with the mounted secret, then with `minioadmin` | mounted secret works; `minioadmin` refused | `0` | < 5 s |
| 15 | Connection-path probes | `psql` against 5433, 5544 and the in-network service name | 5433 = PG 15.18 (other cluster); 5544 = 16.15 (deployed) | `0` / `2` | < 5 s |
| 16 | Formatting | `node node_modules/prettier/bin/prettier.cjs --check infrastructure/minio/policies/correspondence-search-readonly.json` | `All matched files use Prettier code style!` | `0` | < 1 s |
| 17 | Whitespace hygiene | `git diff --check` | **pre-existing** hits only, in `apps/api/.env.example`, `apps/api/prisma/core/schema.prisma` and `docs/reports/PHASE-7.25-*` (part of the 948 dirty paths, deliberately untouched); the two files added by this phase contain none | `0` | < 1 s |
| 18 | ESLint on changed files | — | **not applicable**: this phase changed no TypeScript source (one report and one JSON policy) | — | — |

Regression baseline: checks 2–5 are green *in the working tree*. The type failure of check 1 exists at
the starting HEAD and was **not** introduced or amended by this phase — it is documented in §D.2–§D.4
rather than worked around. No test was weakened, skipped or deleted, and the E2E suite was not run
against deployed infrastructure.

---

## I. Remaining blockers

### I.1 [B2] The platform search-source half is uncommitted — *the* blocker

- **What is missing.** `platform/search-source/search-source.contract.ts`, `search-source.service.ts`,
  `platform-search-source.module.ts` and `result-identity.ts` exist only as working-tree modifications
  and one untracked file. Without them the committed correspondence source neither compiles nor
  registers (§D.4).
- **Why it matters.** No committed revision can produce a runtime containing correspondence search, so
  B2's required outcome ("a verified release image") is unreachable, and every downstream step
  (rollout, in-image verification, a bounded integration check) is blocked behind it.
- **Exact required action.** Land that platform half as a reviewed commit together with the
  correspondence-source consumer that depends on it, keeping unrelated work (`login-surface`, the HR
  search sources, signature reuse) in their own changes. Then re-run the 4-minute build of §D.2 and the
  image verification of §D.3.
- **Who must authorize.** The repository owner / tech lead — this is a commit-scope decision, not an
  operational credential.
- **Evidence that will prove completion.** `docker build` exit `0` for the chosen commit; the image's
  `dist/modules/correspondence/` containing the search/extraction modules and all three `.worker.js`
  files; `prisma/correspondence/migrations` containing the two committed migrations; and an in-image
  startup/readiness check.

### I.2 [B1] Applying the migration to the deployed `correspondence_db`

- **What is missing.** Authorization only. The migration, the backup, the rehearsal, the exact command,
  the validation and the rollback are all in place (§C.5).
- **Why it matters.** The new runtime's search predicate and trash withdrawal read `deletedAt`; without
  the column they fail (`column "deletedAt" does not exist`), so a newly built image could not index
  letters.
- **Exact required action.** Apply the single migration to the deployed `correspondence_db` via
  `migrate deploy` against the HEAD-pinned schema (command in §C.5), then validate with the two SQL
  probes in that row.
- **Who must authorize.** The operator who owns the deployed environment.
- **Evidence that will prove completion.** Deployed `information_schema.columns` returns exactly one
  `deletedAt`, `timestamp without time zone`, `is_nullable = YES`, and `_prisma_migrations` holds 2
  finished rows — measured on the deployed cluster, not on the rehearsal.

### I.3 [B3] Creating the least-privilege MinIO identity

- **What is missing.** Authorization to create an IAM user and attach the prepared policy (§E.4). Note
  the corrected premise: this is a *hardening* action, not a repair of a broken read path.
- **Why it matters.** Today the whole application runs with the object store's **root** identity, so any
  compromise of the API holds full authority over `aria-erp` and `aria-media`; and the correspondence
  extraction/reconciliation paths in particular have no reason to hold write or delete authority.
- **Exact required action.** Create the user, create the policy from
  `infrastructure/minio/policies/correspondence-search-readonly.json`, attach it, then run the
  positive/negative verification list in §E.4.
- **Who must authorize.** The operator who owns the deployed MinIO, plus the secret-storage owner for
  the new secret.
- **Evidence that will prove completion.** With the new credential only: `mc stat` succeeds on a known
  correspondence object, while upload, delete, cross-bucket listing and administrative calls are each
  refused. Separately (a follow-up change, not this phase): the application's own identity replaced by
  a scoped policy that keeps its write paths working.

### I.4 Deployment source-of-truth drift (found while doing B2; needs a rollout-time decision)

- **What is missing.** The deployed stack's compose project lives in `E:\ERP` — a separate clone at
  `master`/`edaa744` whose correspondence module has no search files, whose `prisma/correspondence`
  holds only the baseline migration, and which is composed with two October override files that pin
  `image: aria-s62-rc:20261013` and the `E:\erp-backups\secrets-*` secret paths.
- **Why it matters.** Even with a correct image tag, a `docker compose up` from that directory would
  rebuild from a tree that cannot express the feature, and it would re-introduce the `0.0.0.0` port
  publications the committed compose file has since tightened.
- **Exact required action.** Decide the release path deliberately: either refresh `E:\ERP` from the
  release commit and pin the new image tag in the override, or build the image elsewhere and change
  only the override's `image:` line. Either way the override files must be treated as part of the
  release artifact and reviewed.
- **Who must authorize.** The release owner.
- **Evidence that will prove completion.** `docker inspect aria-erp-api` reports the new digest; the
  compose project's config files are the intended ones; the running containers' published ports match
  the committed compose contract.

### I.5 Pre-existing repository inconsistency to fix in the same commit as I.1

`deletedAt`'s migration is committed, but the *schema-vs-migrations* consistency of the correspondence
project is not self-evident: the working tree's untracked `20261102090000_letter_signature_reusable`
migration exists precisely because `schema.prisma` no longer declares `signatureId` unique, while the
deployed database still carries `Letter_signatureId_key`. Whichever way I.1 is resolved, the
signature-reuse migration and its service change should land together, or the invariance test that
`prisma migrate deploy` cannot see — "the migration folder reproduces the declared schema" — will stay
broken.

---

## J. Non-actions

Each statement below is backed by an execution artefact from this phase, not by intent.

| Non-action | Evidence |
| --- | --- |
| **No historical backfill.** `search:backfill:correspondence` was not run — not even `--dry-run`. | the script appears in no command in this phase; only the build, `tsc`, jest, `pg_dump`/`pg_restore`, `prisma migrate deploy/status`, `psql`, `mc` and `docker inspect/run` were invoked |
| **No `SearchDocument` projection writes.** | no write path was executed: the only database mutations of the phase happened inside the disposable rehearsal cluster; the deployed `_prisma_migrations` still holds 1 row and `SearchDocument` was never written to (this phase did not query or touch `core_db` at all) |
| **No historical correspondence content changes.** | the deployed `Letter` table still has **0** `deletedAt` columns and 8 rows; no `INSERT`/`UPDATE`/`DELETE` was issued against any deployed table |
| **No unrelated database migrations.** | `migrate deploy` ran only against the disposable cluster, with a schema whose only datasource is `correspondence_db`, and applied exactly one migration |
| **No trash purge.** | no trash endpoint, service or script was invoked; the only trash-related commands were jest suites |
| **No attachment object deletion (or upload).** | the object-store commands were `ls`, `stat`, a byte-count read that never printed content, `user list` and `policy list`; no `mc cp`, `mc mv`, `mc rm`, `mc rb`, `mc admin user add`, `mc admin policy attach` was executed |
| **No credential disclosure.** | credentials were read only inside containers from their mounted files; every comparison is a SHA-256 digest or an `is-it-the-literal` boolean; the two secrets never appeared in this report, in a command line, or in a log |
| **No unauthorized production deployment.** | no image was built (the build failed), no container was created, recreated, restarted or stopped, no compose command was run against the `erp` project, no image tag was overwritten |
| **No unrelated database or container modification.** | the deployed containers were only inspected and `exec`'d into for reads; the native PostgreSQL 15 service was left running and untouched; new containers created by this phase are exclusively the disposable rehearsal cluster, its socat proxy, and short-lived `docker run --rm` probes on a dedicated network |
| **No Git history rewriting, stashing, cleaning or broad staging.** | per §K |
| **No change to search ranking, thresholds, embedding behaviour, visibility or confidentiality rules.** | no TypeScript source file was modified by this phase; `git status` gained exactly the two new paths named in §K |
| **No XLSX-specific operational work.** | zero XLSX candidates were measured in Phase 9 and none were re-measured; the only XLSX activity was the packaging probe, which proves the worker artifact the image must carry |

---

## K. Git and worktree

| Fact | Value |
| --- | --- |
| Starting HEAD | `81ea7c0c51e5e207904ff13915864f9eef4074a1` (`ui-redesign`) |
| Ending HEAD | `35cefc89cd2a5f505f8bac4bfe2b9e3d67a12357` (+ the hash-record commit below) |
| Pre-existing dirty paths at start | `948` |
| Dirty paths after this phase's commits | **`948`** — the pre-existing set is byte-for-byte preserved; this phase's files are now committed rather than dirty |
| Staged paths at start / during work | `0` / never more than the one file being committed |

**Commits made by this phase (each staged by exact path; the third records these two hashes in this
file and cannot name its own hash by construction):**

```
35cefc8  docs(correspondence): record the phase-10 deployment-readiness report (PHASE SEARCH-CORRESPONDENCE-10)
         docs/reports/PHASE-SEARCH-CORRESPONDENCE-10-DEPLOYMENT-READINESS.md   (+789)

09150a1  docs(correspondence): record the phase-10 deployment-readiness assessment (PHASE SEARCH-CORRESPONDENCE-10)
         infrastructure/minio/policies/correspondence-search-readonly.json      (+11)
```

**One provenance defect, disclosed rather than hidden.** The two `git` invocations were issued in
parallel and collided on `.git/index.lock`: the policy commit failed, the report commit won the lock,
and the first commit therefore landed as `09150a1` carrying the *policy file* under the *report's*
subject line. Its content is correct and its scope is minimal (`+11` lines, one new JSON file); only the
subject line is mislabelled. It was **not** corrected with `git commit --amend`, because history
rewriting is one of this phase's explicit prohibitions — a cosmetic fix is not worth breaking the rule,
so the mismatch is recorded here instead. The commit immediately below (`35cefc8`) carries the report
and is correctly labelled. A future maintainer may reasonably reword `09150a1` when the phase's own
branch is next reviewed.

**Files added by this phase (exactly two):**

```
docs/reports/PHASE-SEARCH-CORRESPONDENCE-10-DEPLOYMENT-READINESS.md   (this report)
infrastructure/minio/policies/correspondence-search-readonly.json     (prepared least-privilege policy)
```

No tracked file was modified, and no pre-existing dirty file was reverted, reformatted, staged or
committed. The only deletion performed anywhere in this phase was of throw-away files created by it —
the temporary release-source tarball (extracted in place) and container-local probe scripts.

Git discipline observed: `git reset --hard`, `git clean`, `git stash`, `git checkout --`,
`git restore`, `git add .`, `git add -A`, `git commit --amend` and history rewriting were **not** used.
Files were staged individually by exact path. `git diff --check` was run and left the pre-existing
whitespace hits in other people's dirty files untouched.

**Workspace hygiene.** All phase artefacts live outside the repository except the two files above:
backups `E:\erp-backups\correspondence_db-pre-p10-20261106-213032.dump`, build/type-check/jest logs in
`E:\erp-backups\p10-*.log`, the release export `E:\erp-backups\p10-release-src-20261106-213032`, and
probe scripts under `%TEMP%`.

### Disposition of the disposable infrastructure

| Artefact | Purpose | Disposition |
| --- | --- | --- |
| `aria-p10-rehearsal-pg` (+ volume `aria-p10-rehearsal-data`) | the migration rehearsal cluster | left running for the operator's inspection; disposable. Remove with `docker rm -f aria-p10-rehearsal-pg` and `docker volume rm aria-p10-rehearsal-data` |
| `aria-p10-rehearsal-proxy` (+ network `p10-rehearsal-net`) | host access to the rehearsal cluster on `127.0.0.1:15544` | same: disposable, and it exists on a dedicated network precisely so it touches nothing the deployment uses |

Neither artefact is referenced by the deployment, and neither shares a network, port or volume with it.


