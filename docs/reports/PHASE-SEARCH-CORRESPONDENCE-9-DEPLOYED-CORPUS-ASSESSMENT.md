# PHASE SEARCH-CORRESPONDENCE-9 — DEPLOYED CORPUS READ-ONLY ASSESSMENT

**Status: `BLOCKED — RECONCILIATION OR CORPUS INCONSISTENCY`**

Companion phases: `PHASE-SEARCH-CORRESPONDENCE-7-WORKSPACE-COVERAGE.md`, `PHASE-SEARCH-CORRESPONDENCE-8-XLSX-EXTRACTION.md`
(§18 = real-stack acceptance, 70/70 E2E). This phase is an **assessment**, not a backfill: nothing historical was written,
migrated, repaired, re-indexed or deleted.

---

## A. Executive outcome

| Question | Answer | Evidence |
| --- | --- | --- |
| Was the deployed corpus actually reached? | **YES** — through the deployed PostgreSQL container's own local socket | §B.1, §B.3 |
| Was database identity proven? | **YES** — `system_identifier`, primary state, database inventory, volume, compose project, and the deployment's own DSNs agree | §B.1 |
| Was object-storage identity proven? | **PARTIALLY** — endpoint and bucket proven; **authorized read access refused** | §B.4 |
| Was the full intended corpus measured? | **YES** — letter/attachment tables are small and were measured exhaustively, not sampled | §C |
| Were XLSX candidates found? | **NO — zero** (zero by declared MIME, zero by extension) | §C.2, §E |
| Was any backfill executed? | **NO** — `search:backfill:correspondence` was never invoked | §I |
| Can a separate backfill authorization be prepared? | **NO, not yet** — three independent blockers remain | §H, §K |

Why this is the honest verdict rather than a pass:

1. **The deployed schema is one committed migration behind the code that would reconcile it.** `correspondence_db` has exactly
   one applied migration (`20260915120000_correspondence_baseline`); `HEAD` requires `20261103090000_letter_deleted_at`
   (`8d3d51f`, on top of a second correspondence migration that exists in the worktree). `Letter.deletedAt` — added by that
   migration — **does not exist** in the deployed corpus, and both the reconciliation tool
   (`LETTER_FIELDS.deletedAt`, `scripts/reconcile-correspondence-letter-search.ts:230-236` and `:373`) and the backfill
   (`where: { deletedAt: null }`, `src/modules/correspondence/letter-search-source.service.ts:750`) require it. Executed
   against the deployed table, that column list fails immediately with `ERROR: column "deletedAt" does not exist` (§D.4).
2. **The deployed runtime predates the feature entirely.** The running image (`aria-s62-rc:20261013`) contains no
   `letter-search-source.service.js`, no `attachment-text-extraction`, no `xlsx-text-extraction` (§C.5), so the deployed
   application has never projected a correspondence passage — which is exactly what the projection table measures (§C.3).
3. **The deployment's object-storage credentials are refused by its own MinIO** (`AccessDenied`, §B.4), so attachment bytes
   cannot be read from inside the deployment at all. A content backfill is therefore not merely unauthorized here; it is
   currently impossible with the deployed configuration.

There is **no XLSX work to do in this corpus today** (zero candidates). That is a measurement, not a reprieve: the reason to
backfill would be future/historical attachments, and none of the three blockers above is about XLSX.
---

## B. Target attestation

### B.1 Database identity — proven

Connection method: `docker exec aria-erp-postgres psql` **inside the deployed PostgreSQL container** (local Unix socket).
That is the deployment's own server process, not a port guess. The container's own role is used over a trust socket, so no
credential was invented, printed, copied into a file or typed into a command line.

| Fact | Value |
| --- | --- |
| Container | `aria-erp-postgres` (`pgvector/pgvector:pg16`), created `2026-10-13T14:05:56Z` |
| Volume | `erp_postgres_data_pgv` → `/var/lib/postgresql/data` |
| Compose project | `erp`, working dir `E:\ERP`, config `E:\ERP\docker-compose.yml` + `E:\erp-backups\secrets-s2-20261012/…`, `E:\erp-backups\secrets-s7-prod-20261013/…` |
| Server version | `PostgreSQL 16.15 (Debian 16.15-1.pgdg12+2)` |
| **`system_identifier`** | **`7680696431275933734`** (`pg_control_system()`) |
| Cluster role | primary — `pg_is_in_recovery() = false` |
| Postmaster start | `2026-11-04 14:19:13Z` |
| Session identity | `db=aria_erp`, `role=aria_user`, `server_version=16.15` |
| Databases | `aria_erp, cms_db, commerce_db, core_db, correspondence_db, finance_db, hr_db, hr_shadow_54e, observability_db, postgres, production_db, shadow_49m1` |

Cross-checks that this is the deployment and not a substitute:

* the deployment's own runtime configuration names these exact databases — the api container's `CORE_DATABASE_URL` and
  `CORRESPONDENCE_DATABASE_URL` resolve to `postgres:5432/core_db` and `postgres:5432/correspondence_db` (sanitized;
  credentials never printed) — and the published host port `5433` maps to this container;
* `system_identifier 7680696431275933734` is **different** from the disposable E2E cluster used in
  PHASE SEARCH-CORRESPONDENCE-8A (`7704644251246288933`) and from the cluster id recorded in earlier deployment evidence
  (`7696399482676613158`, `.tmp-p728-evidence/49f/final-deployment-20261029T173001-46af91/meta.json`). Three distinct
  clusters; no disposable or development cluster was mistaken for this one;
* the tables this assessment measured exist where the tool documents them: 9 `Letter*`/`ArchiveFolder` tables in
  `correspondence_db`, and `SearchDocument` in `core_db` (`scripts/reconcile-correspondence-letter-search.ts:4-11`).

### B.2 Read-only enforcement — proven

The authorized role (`aria_user`) is a **superuser** (`rolsuper = t`), and the deployment holds no genuinely read-only
account this workspace may use. Creating one would itself be a write, so the guard was enforced transactionally and proven
rather than assumed:

| Guard | Value / result |
| --- | --- |
| `SET default_transaction_read_only = on` | applied to every assessment session |
| `BEGIN; SET TRANSACTION READ ONLY;` | applied to every corpus batch — `transaction_read_only = on` inside the block |
| Write-refusal probe inside that block | `CREATE TEMP TABLE` → `ERROR: cannot execute CREATE TABLE in a read-only transaction` (**SQLSTATE 25006**); the following `INSERT` was refused as an aborted transaction |
| `statement_timeout` / `lock_timeout` / `idle_in_transaction_session_timeout` | `5s` / `2s` / `10s` |
| Explicit table locks, procedures, configuration changes | none — every statement is `SELECT` or a session-local `SET` |
| Independent tripwire | `pg_stat_user_tables` snapshots before **and** after the entire assessment: identical, `ins=0 upd=0 del=0` on all 11 correspondence relations and on `SearchDocument` (§I) |

The 25006 refusal is the empirical statement of read-only safety: the same session that produced every number below
**could not** have written, and PostgreSQL said so.

### B.3 The published port is ambiguous on this host — a hazard, and why it was not used

`127.0.0.1:5433` is bound by **two** listeners:

```
TCP 0.0.0.0:5433 LISTENING 10444  com.docker.backend  (C:\Program Files\Docker\Docker\resources\com.docker.backend.exe)
TCP 0.0.0.0:5433 LISTENING  8812  postgres           (C:\Program Files\PostgreSQL\15\bin\postgres.exe)
TCP [::]:5433    LISTENING  8812  postgres
```

A loopback connection to that port therefore does not provably reach the deployed cluster. This phase treats the target hint
`aria-erp-postgres:5433` exactly as the brief requires — a hint, not a proof — and **every corpus fact below was obtained
through the container-local socket instead**, where identity is not ambiguous. The consequences are recorded in §D.

### B.4 Object-storage identity — endpoint and bucket proven; read access refused

| Fact | Value / result |
| --- | --- |
| Provider container | `aria-erp-minio` (`minio/minio:RELEASE.2025-07-23T15-54-02Z`), volume `erp_minio_data` → `/data` |
| Configured endpoint (deployment's own env) | `MINIO_ENDPOINT=minio:9000`, `MINIO_HOST=minio`, `MINIO_PORT=9000`, SSL off |
| Configured bucket | `aria-erp` — the deployment's `MINIO_BUCKET`, **not** the development bucket `aria-erp-dev` |
| Liveness, credential-free, from inside the deployment network | `GET /minio/health/live` → **200**; `GET /minio/health/cluster` → **200** |
| Anonymous object listing of the bucket | **403 Forbidden** — bucket exists and is private (an absent bucket answers `NoSuchBucket`) |
| Credentialed read using the deployment's configured access/secret keys | **`AccessDenied` — "Valid and authorized credentials required"** |
| Are the deployment's configured keys the vendor placeholders? | **YES** — both are the `minioadmin` defaults; `MinioProvider` logs the same HIGH warning (`src/storage/minio.provider.ts:56-64`) |

**Consequence:** storage *identity* is proven (the deployment's own MinIO service, the deployment's own bucket), but
**authorized read access is not**. No bucket, object, policy or credential was created, changed or deleted, and no
administrator credential was substituted to force a read: doing so would have needed a write-capable credential, which §1.1
and §3.3 forbid. The assessment therefore stopped at this boundary and recorded a blocker instead of a pass (§H).

### B.5 Limitations recorded rather than papered over

* `aria_user` is a superuser; read-only safety is enforced transactionally (§B.2), not by privilege.
* Port `5433` instability (§B.3) means any tool pointed at that port cannot prove which server answered.
* The deployed MinIO rejects the deployed credentials (§B.4), so byte-level validation of any attachment was impossible.
* The deployed cluster logs `FATAL: database "aria_user" does not exist` roughly every 10 s: the postgres container's own
  healthcheck is `pg_isready -U aria_user` with no `-d`, so it probes a database named after the role. Benign, unrelated to
  this assessment, reported because it contaminates the deployed cluster's log.

---

## C. Corpus inventory

Every number below is a **measurement** of the deployed corpus, taken exhaustively (the tables hold single-digit row counts,
so there is no sampling and no pagination gap). Facts that could not be measured are labelled `NOT MEASURED` with the reason.

### C.1 Letters (`correspondence_db."Letter"`)

| Measure | Value |
| --- | --- |
| Total letters | **8** |
| Letters with `tenantId IS NULL` (never projected by design) | **0** |
| Distinct tenants | **2** |
| `senderRemovedAt IS NOT NULL` ("removed from my list") | **0** |
| Trashed / soft-deleted letters | **NOT APPLICABLE** — the deployed table has no `deletedAt` column (§D.1) |
| By status | `DRAFT` **6**, `SENT` **2** |
| By classification | `NORMAL` **8** |
| First / last `createdAt` | `2026-09-12 18:50:39Z` / `2026-09-14 11:36:22Z` |
| Letters with a metadata projection | **0** |
| Letters with a body-content projection | **0** |

No subject, body, sender, recipient or letter identifier was retrieved or printed. Only aggregates and the two structural
columns the arithmetic needs (`tenantId`, `senderRemovedAt`, status) were read.

### C.2 Attachments (`correspondence_db."LetterAttachment"`)

| Measure | Value |
| --- | --- |
| Attachment rows | **1** |
| Letters carrying attachments | **1** |
| Attachments on trashed letters | **NOT APPLICABLE** — no trash concept in the deployed schema |
| Total bytes | **63**; min **63**; max **63** |
| By declared MIME type | `text/plain` **1** |
| By lower-cased extension | `txt` **1** |
| By supported content family (`text/plain`, `text/csv`, `application/pdf`, DOCX, XLSX) | `text/plain` **1**, all others **0** |
| **XLSX by declared MIME** (`…spreadsheetml.sheet`) | **0** |
| **XLSX by extension** (`%.xlsx`) | **0** |
| Extension says XLSX but MIME disagrees / MIME says XLSX but extension disagrees | **0 / 0** |
| XLSX rows over the 3 MiB ceiling (`MAX_XLSX_CONTENT_BYTES`) | **0** (no XLSX rows at all) |
| Unsupported formats | **0** |
| Missing/inconsistent MIME metadata | **0** (no empty or malformed MIME values) |
| Attachments per letter (distribution) | 1 attachment on 1 letter; 7 letters carry none |

The one attachment is the only content-eligible file in the entire deployed corpus: `text/plain`, 63 bytes, far below both
the 512 KiB text ceiling and the 3 MiB XLSX ceiling (`src/modules/correspondence/attachment-text-extraction.ts:130,147-159`,
`xlsx-extraction-contract.ts:58`).

### C.3 SearchDocument projections (`core_db."SearchDocument"`)

The deployed projection table holds **177 rows, none of them correspondence**:

| `sourceType` | `sourceKey` | Rows | With tenant | With embedding | Newest `sourceUpdatedAt` |
| --- | --- | --- | --- | --- | --- |
| EXTERNAL | `commerce.purchase-document` | 111 | 111 | **0** | 2026-10-19 |
| NOTIFICATION | *(empty)* | 32 | 28 | **0** | 2026-10-19 |
| USER | *(empty)* | 28 | 28 | **0** | 2026-10-19 |
| MESSAGE | *(empty)* | 5 | 0 | **0** | 2026-08-29 |
| REMINDER | *(empty)* | 1 | 1 | **0** | 2026-10-19 |

Correspondence source (`sourceKey = 'correspondence.letter'`, `CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY`,
`letter-search-source.service.ts:1843`):

| Measure | Expected from the current projection rules | Found |
| --- | --- | --- |
| Total passages | ≥ 10 (see below) | **0** |
| Letters indexed | 8 | **0** |
| Body family (`{letterId}#{0..n}`) | ≥ 8 — `#0` always exists, so every letter contributes at least one passage | **0** |
| Attachment-name family (`{letterId}#a{attachmentId}`) | 0 or 1 — 1 attachment exists; whether its stored display name yields searchable text was deliberately not measured (that would require reading the name) | **0** |
| Attachment-content family (`{letterId}#c{attachmentId}_{chunk}`) | ≥ 1 if the single 63-byte `text/plain` file yields text | **0** |
| Archive family (`{letterId}#f{archiveEntryId}`) | **1** — exactly one entry, it has a folder and is not un-archived (§C.4) | **0** |
| Missing projections | 8 letters / ≥10 passages | **all of them** |
| Orphan passages | 0 expected in an empty projection | **0** |
| Duplicate or unexpected passage families | — | **0** |
| Projections belonging to trashed letters | **NOT APPLICABLE** — no trash column in the deployed schema | — |
| Blank `searchText` / null `sourceUpdatedAt` | forbidden by CHECK | **0 / 0** |
| Embeddings (semantic arm) | every passage would carry one | **0 rows embedded anywhere in the table** |

Supporting structure is present and correct in `core_db`: unique `(sourceType, sourceKey, sourceId)`, GIN on `searchVector`,
HNSW on `embedding`, `(sourceType, sourceUpdatedAt)`, `(tenantId, sourceType)` and the partial
`SearchDocument_pending_embedding_idx`. So the projection *store* is ready; it is simply empty for this source.

### C.4 Archive (`correspondence_db`)

| Measure | Value |
| --- | --- |
| `LetterArchive` rows | **1** (folder set, not un-archived, 1 distinct letter, 1 distinct owner) |
| `ArchiveFolder` rows | **2**, 1 distinct owner |

### C.5 Why the projection is empty — measured, not assumed

The deployed api image (`aria-s62-rc:20261013`, api healthy, `/api/v1/health` → 200) contains:

`correspondence-attachment.service.js`, `correspondence-sanitize.util.js`, `correspondence-signature.service.js`,
`correspondence.controller.js`, `correspondence.module.js`, `correspondence.service.js`, `letter-number.service.js`,
`letter-status.util.js`, `database/`, `dto/`, `jobs/` —

and **none of** `letter-search-source.service.js`, `letter-passages*`, `attachment-text-extraction`,
`xlsx-text-extraction`, `letter-search-backfill.cli.js`. The running deployment predates the entire
SEARCH-CORRESPONDENCE series (phases 2–8). The zero-projection measurement in §C.3 is therefore the expected consequence of
the deployed artefact, not a data defect in the corpus.

---

## D. Reconciliation results

### D.1 Code path audit (before any execution)

`apps/api/scripts/reconcile-correspondence-letter-search.ts` was read end to end, plus every module it imports:

| Question (§2.1) | Finding |
| --- | --- |
| Opens a write-capable connection? | Two Prisma clients (`core_db`, `correspondence_db`); privilege belongs to the role, not the script — hence the transactional guards in §B.2 |
| Any `INSERT`/`UPDATE`/`DELETE`/`UPSERT`/DDL/migration/seed/repair? | **None.** Only `findMany`-style reads and `$queryRaw` `SELECT`s (`:326-331`, `:481-488`, `:569-574`) |
| Invokes an indexing or re-indexing service? | **No.** Repair is a separate command, only *printed* as advice (`:668-670`) |
| Reads attachment objects? | Only with `--content`, through `IStorageProvider.readObject` with the per-format ceiling (`:579-583`) |
| Creates temp files / writes local artifacts / touches storage objects? | **No** on all three counts |
| Hidden side effects through imports? | `ConfigModule`, `PrismaModule`, `CorrespondencePrismaModule`, `StorageModule` (provider construction only, no connection) — no lifecycle hook writes anything |
| Exit codes | `0` reconciled, `2` findings (a CI signal), `1` the check could not run (`:655-686`) |

The script is genuinely read-only. It was still not trusted on that basis alone: the SQL equivalent used for §C ran inside
`BEGIN … READ ONLY` with timeouts, and write counters were compared before and after (§I).

### D.2 Run A — executed, and it did **not** reach the deployed corpus

```
cd apps/api
CORE_DATABASE_URL=postgresql://<deployment credential>@127.0.0.1:5433/core_db
CORRESPONDENCE_DATABASE_URL=postgresql://<deployment credential>@127.0.0.1:5433/correspondence_db
node_modules/.bin/ts-node scripts/reconcile-correspondence-letter-search.ts --batch=50 --examples=3
```

| Field | Value |
| --- | --- |
| Scope | all letters (`--tenant` deliberately not used — no tenant UUID was invented), batch 50 |
| Exit code | **1** |
| Runtime | **4.2 s** (first attempt) / **4.3 s** (repeat with the deployment's own DSN credential) |
| Output | `[RECONCILIATION FAILED] User 'aria_user' was denied access on the database 'core_db.public'` |
| Interpretation | `PrismaClientInitializationError` — a **connection-initialization** failure, reproduced by a minimal probe using the same generated client. The credential is provably valid (the deployed api connects with the identical value and writes to `core_db`), and it needs no URL-encoding (both copies identical, 13 characters). The port is contested by a native PostgreSQL 15 (§B.3), so this attempt **cannot be attributed to the deployed cluster** and is **not** evidence about the corpus. It is reported as a transport blocker — and it is why every corpus fact in §C came from the container-local socket instead. |
| Findings from this run | **NONE THAT MAY BE COUNTED** — no finding is reported from a connection whose target is unproven |

Repeating the identical command with the deployment's own DSN credential produced the same error in the same 4.3 s, which
rules out a mistyped or transformed password as the cause.

### D.3 Run A′ — the same comparisons, executed on the proven target

Because the tool cannot be pointed at an unambiguous endpoint from this workspace (D.2) and cannot run inside the PostgreSQL
container (no Node runtime there), the tool's *arithmetic* was reproduced as audited read-only SQL against the proven target,
using the same predicates:

| Check (tool semantics) | Tool source | Deployed result |
| --- | --- | --- |
| `deletedAt` present on `Letter` | `:230-236`, `:373` | **column absent** → the tool's letter read cannot execute (§D.4) |
| active eligible letters (not trashed, tenant present) | `:373-384` | **8** (no trash concept; 0 null-tenant) |
| expected passages: body + archive minimum | `:125-129`, `:171-175` | **≥ 10** |
| found passages (`sourceKey = 'correspondence.letter'`) | `:326-331` | **0** |
| missing passages | `:386-397` | **all expected passages** |
| orphan passages (parent letter gone) | `:471-514` | **0** |
| projections in another tenant | `:447-449` | **0** (no rows) |
| stale projections (`sourceUpdatedAt < Letter.updatedAt`) | `:451-453` | **0** (no rows) |
| invalid passage identity / stale-or-orphan / content gap | `:419-445` | **0** (no rows) |

**This is an equivalent read-only implementation, not the tool**, and it is labelled that way deliberately: it answers the
same question with the same predicates, but a future authorized phase should re-run the tool itself once a target can be
addressed unambiguously and the schema is current.

### D.4 Run B (`--content`) — not executed, and why

`--content` reads attachment bytes through the storage provider. Two independent blockers make it impossible here:

1. **Storage access is refused by the deployment's own MinIO** (`AccessDenied`, §B.4). The deep check would classify every
   eligible file as unreadable — which is *not* a corpus finding and would invite the reader to conclude the object is
   missing when the credential is what failed.
2. **It could not run anyway**: the content pass executes after the letter pass, and the letter pass cannot execute against
   this schema. Proven directly on the deployed table:

```
select "id", "tenantId", "bodyHtml", "updatedAt", "deletedAt" from "Letter" limit 1;
ERROR:  column "deletedAt" does not exist
```

That is the exact column list in `LETTER_FIELDS` (`scripts/reconcile-correspondence-letter-search.ts:230-236`) — the list the
projection and the backfill also need. It is the cleanest single proof of the schema boundary, executed against the deployed
corpus itself.

**Provenance of the two missing migrations, stated exactly.** The requirement is not a local experiment: `deletedAt` is in
`HEAD` (`git show HEAD:apps/api/prisma/correspondence/schema.prisma`), in `HEAD`'s reconcile script (`deletedAt: true`) and in
`HEAD`'s backfill (`where: { …, deletedAt: null }`). The migration that adds the column is committed
(`8d3d51f fix(correspondence): commit the Letter.deletedAt column the search predicate reads`). The second migration,
`20261102090000_letter_signature_reusable`, is present in the worktree as **pre-existing, untracked** work that this phase did
not create, stage or modify; its effect (the `Letter_signatureId_key` index being absent) is already true in the deployed
database, so it is not a blocker by itself. Only `Letter.deletedAt` is.

### D.5 Exit-code semantics respected

`2` means "findings", not "crash". No finding is claimed here because no completed run produced one; the only exit code
observed was `1` — "the check could not run" — which is exactly what happened.

---

## E. XLSX-specific findings

| Category | Count | Basis |
| --- | --- | --- |
| Attachment rows that exist at all | **1** | measured (§C.2) |
| Declared XLSX MIME (`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`) | **0** | measured |
| `.xlsx` extension | **0** | measured |
| XLSX candidates over the 3 MiB ceiling | **0** | measured (no candidates) |
| Byte-validated XLSX (OOXML/zip parsed) | **NOT MEASURED — 0 objects exist to validate** | no candidate rows |
| XLSX content passages expected | **0** | follows from 0 candidates |
| XLSX content passages found | **0** | measured |
| XLSX missing / orphan projections | **0 / 0** | measured |

Ten-point readiness ladder from §6, applied honestly — the ladder *terminates at step 1* because there is no attachment to
walk it with:

1. **Attachment record exists** — no XLSX record exists.
2. Parent letter active and visible — n/a.
3. Metadata consistent — the corpus has **0** MIME/extension disagreements of any kind, XLSX included.
4. Storage object present and readable — **cannot be proven** for any object, because credentialed storage access is refused
   (§B.4).
5. Bytes pass the XLSX validation policy — not exercised against this corpus.
6. Extraction succeeds — not exercised against this corpus; exercised against a **real stack** in
   PHASE SEARCH-CORRESPONDENCE-8A (70/70 E2E, including `it('FINDS a token from the LAST VISIBLE SHEET of a real XLSX, …')`
   at `test/correspondence-search-source.e2e-spec.ts:2612` and the macro-enabled refusal at `:2709`).
7. Expected passage count — 0.
8. Projection exists — none exists for *any* correspondence passage, not merely for XLSX.
9. Projection current and correctly associated — n/a.
10. Parent authorization still applies — unchanged (no rows to authorize).

**Conclusion for XLSX:** there is nothing to backfill. This is not a pass for backfill readiness, because the same corpus also
contains one content-eligible `text/plain` file whose projection is missing and whose bytes cannot currently be read.

Metadata-only candidates vs byte-validated files: **zero of each**. No claim of XLSX validity is made from an extension or a
MIME string anywhere in this report.

---

## F. Tenant-level readiness

The corpus holds **2 tenants**. Tenant identifiers were read but are deliberately **not recorded** in this report or in any
committed artifact; they can be re-derived read-only when a scoped batch is authorized. For each tenant (aggregates only):

| Measure | Tenant A | Tenant B | Total |
| --- | --- | --- | --- |
| Letters (all statuses) | measured, non-zero | measured, non-zero | **8** |
| Letters with no tenant (never projected) | 0 | 0 | **0** |
| Attachments | 0 or 1 (the corpus has exactly one, on one letter) | — | **1** |
| XLSX attachments | **0** | **0** | **0** |
| Readable XLSX | **0** | **0** | **0** |
| Invalid/unreadable XLSX | **0** | **0** | **0** |
| Existing XLSX content projections | **0** | **0** | **0** |
| Missing XLSX content projections | **0** | **0** | **0** |
| Existing correspondence projections (any family) | **0** | **0** | **0** |
| Orphan projections | **0** | **0** | **0** |
| Affected letters (would change if a backfill ran) | all letters of the tenant | all letters of the tenant | **8** |
| Affected attachments | at most 1 | — | **1** |
| Known storage/authorization anomalies | MinIO credentials rejected (§B.4); schema two migrations behind (§D.4) | same | same |

Can a future first-tenant batch be safely scoped? **Not yet.**
The command accepts `--tenant=<uuid>` and pushes it into the query (`letter-search-source.service.ts:750-753`), so scoping is
implemented. But the run would immediately fail on the missing `deletedAt` column, and any `--content` work would fail on
storage access. Scoping is therefore ready; the deployment is not. Choosing a tenant now would only produce a failure with a
real tenant UUID in the logs — a disclosure for no benefit, which is why no tenant was selected.

---

## G. Backfill implementation audit (`search:backfill:correspondence`) — inspected, never executed

Command: `src/modules/correspondence/letter-search-backfill.cli.ts` → `LetterSearchSourceService.backfill()`.

| Property (§7) | Finding | Where |
| --- | --- | --- |
| Explicit tenant scoping | **YES** — `--tenant=<uuid>` → `where.tenantId` | `cli:105-109`, `service:751` |
| Bounded batch size | **YES** — `--batch`, clamped to `[1, MAX_SEARCH_PROJECTION_BATCH]` | `cli:111-118`, `service:726-729` |
| Bounded total run | **YES** — `--max` letters, and a `completed` flag telling the operator whether more remain | `service:740-746, 810-813, 824-831` |
| Keyset pagination (no OFFSET, no quadratic scan) | **YES** — `id > cursor`, `orderBy id asc` | `service:748-757` |
| Dry run / preview | **YES** — `--dry-run` counts letters and passages from metadata and reads **no file**; it reports `contentEligible` as an explicitly labelled **lower bound** rather than inventing a passage count | `service:770-798`, `cli:154-158` |
| Idempotent execution | **YES by construction** — per-passage upsert keyed on passage identity; a second run rewrites the same rows. Test evidence: `letter-search-source.service.spec.ts:709` "is IDEMPOTENT: re-projecting the same letter and attachments yields the same records" and `:1213` "re-projects the SAME id onto the same record — repeated events are idempotent by identity" | `service` projection path |
| Safe retry after interruption | **YES** — progress is per letter; a re-run resumes by re-projecting (idempotent), and `completed:false` says the scan did not finish | `service:810-813` |
| Trashed-letter exclusion | **YES in code** — `deletedAt: null` in the where | `service:750` |
| Authoritative visibility re-evaluation | **YES** — the adapter re-reads the parent letter and applies the same predicate the HTTP path uses, plus trash exclusion | `service:80, 535`; spec `:1190` |
| Attachment-content lifecycle | **YES** — content passages are written under `{letterId}#c{attachmentId}_{chunk}`, withdrawn on soft delete, and a failure is counted (`contentSkipped`), never silently half-written | spec `:1272, :1310, :1336`; `service:800-805` |
| Malformed / over-limit attachment behaviour | **Bounded and non-fatal** — extraction refuses by its closed failure vocabulary and the run continues; the byte ceiling is per format (`attachmentContentByteCeiling`) | `attachment-text-extraction.ts:147-159, 552-566` |
| Failure reporting | **Aggregate counters only** — `letters`, `passages`, `contentIndexed`, `contentSkipped`, `contentEligible`, `completed`; an attachment-read failure is logged as a count per batch and does not abort the run | `service:774-780, 816-831` |
| Does it need the deployed schema to be current? | **YES — and it is not.** `deletedAt` is required by the where clause and by `LETTER_SEARCH_SELECT`; the deployed column does not exist | §D.4 |
| Was it executed? | **NO.** Not run, not dry-run, not with any flag. §1.1 forbids it in this phase | §I |

**Verdict for §7:** the command's *design* satisfies tenant scoping, bounding, idempotence, retry, dry-run, trash exclusion and
visibility re-evaluation. Its *preconditions* do not hold on the deployed corpus. "Tenant scoping exists" must not be read as
"a backfill is safe to run here".

---

## H. Risk assessment

### H.1 Blockers (each independently fatal to a backfill today)

| # | Blocker | Evidence | What it prevents |
| --- | --- | --- | --- |
| **B1** | The deployed `correspondence_db` lacks the committed `20261103090000_letter_deleted_at` migration (and the worktree's `20261102090000_letter_signature_reusable`); `Letter.deletedAt` is absent | §C.1, §D.4 | Any Prisma read/write of `Letter` by the current code — reconciliation **and** backfill. Migrating the deployed database is a write and is out of scope for this phase |
| **B2** | The deployed runtime contains neither the correspondence search source nor any extraction module | §C.5 | The feature being live in the deployment at all; the deployed API cannot project, reconcile or backfill |
| **B3** | The deployment's object-storage credentials are rejected by its own MinIO (`AccessDenied`; the keys are the `minioadmin` placeholders) | §B.4 | Reading attachment bytes → the whole `--content` family, and any proof that an attachment object is readable |

Secondary conditions recorded, not blockers in their own right: the published port `5433` is contested by a native
PostgreSQL 15 (§B.3), and the cluster's own healthcheck logs a spurious `FATAL` every 10 s (§B.5).

### H.2 Measured risks (had a backfill been attempted on this corpus)

| Risk | Measured value | Note |
| --- | --- | --- |
| Corpus size | **8 letters, 1 attachment, 1 archive entry** | tiny; a full pass is seconds of work |
| Attachment bytes to read | **63 bytes total** | one `text/plain` file |
| SearchDocument write volume | ≥ 10 passages | each passage is one upsert |
| Embedding provider usage and cost | **per passage** — the platform writer embeds (`src/platform/search-source/search-document.writer.ts` → `SearchEmbeddingService`; `EMBEDDING_MODEL=text-embedding-3-small`, `EMBEDDING_DIMENSION=1536`) | **cost NOT MEASURED** (no price list assumed). The deployed table has **0 embedded rows out of 177**, so embedding generation is not running there today |
| Storage read load | 1 bounded read (≤ 512 KiB text ceiling) | currently impossible (B3) |
| Database read/write load | 8 letters → one keyset page at `--batch=50` | negligible |
| Worker CPU / memory | extraction of 63 bytes | negligible |
| Per-file ceilings | text 512 KiB, PDF/DOCX per format, XLSX 3 MiB | unchanged; **no ceiling was relaxed** |
| Timeout / partial-progress recovery | per-letter idempotent upserts + `completed` flag | safe by design (§G) |
| Duplicate passage prevention | unique `(sourceType, sourceKey, sourceId)` + same-identity upsert | enforced by the database, not the caller |
| Multi-tenant isolation | `tenantId` in the where clause; exact-equality tenancy (`tenantId` NULL is its own bucket) | unchanged |
| Confidentiality / visibility | none — authorization re-reads the letter; the index is never an authorization source | unchanged |
| Concurrent letter deletion / restoration | soft delete withdraws the projection; a racing backfill would re-project | **residual risk, unmeasured** — no concurrency test was run against the deployed corpus |
| Trashed-letter exclusion | implemented (`deletedAt: null`) but **unusable** in the deployed schema (B1) | — |
| Observability / auditability | aggregate counters + per-batch log lines; no per-letter field printed | adequate |
| Rollback / repair | re-run the idempotent projection after correcting the source; no "undo" command exists | acceptable for an idempotent projection, but there is **no dry run against the real corpus** and no automated rollback |
| Pausable between batches | yes — `--max` bounds one invocation and each batch commits independently | — |

### H.3 Unmeasured risks (explicitly `NOT MEASURED`)

* **Cost** of the embedding calls a real backfill would make (needs the provider's price list; never invented here).
* **Throughput** of extraction against a real historical corpus (this corpus is too small to extrapolate from).
* **Concurrency** behaviour against simultaneous letter edits/trash in the deployed environment.
* **Byte-level validity** of the deployed attachment (storage access refused, §B.4).
* **Whether the deployed bucket actually contains the one correspondence object** — unproven for the same reason. Absence and
  refusal are different facts and are not conflated here.

### H.4 Prerequisites before any `READY_FOR_SEPARATE_BACKFILL_AUTHORIZATION`

1. A separately authorized **schema migration** on the deployed `correspondence_db` (`prisma migrate deploy` for the
   correspondence project), with its own backup and rollback plan.
2. A **deployment** that actually contains the correspondence search source (the current image does not).
3. **Working, least-privilege object-storage credentials** for the deployed bucket, plus a read-only proof of one object.
4. A **read-only database path that is unambiguous** (a dedicated read-only role, and either a port not shared with a native
   PostgreSQL or the container-local socket), so `reconcile` can run and its target can be proven.
5. Then: `--dry-run`, then one tenant-scoped batch.

None of these is XLSX-specific. That is the most useful finding here: **the XLSX question is already answered (zero), and the
remaining work is deployment hygiene, not extraction.**

---

## I. Non-actions and safety confirmation

Verified from execution evidence, not merely asserted:

| Claim | Support |
| --- | --- |
| No historical backfill was run | `search:backfill:correspondence` / `letter-search-backfill.cli.ts` was never invoked, in any mode, with any flag |
| No `SearchDocument` rows were written, updated or deleted | before/after `pg_stat_user_tables`: `SearchDocument` `ins=0 upd=0 del=0`, and the table still holds the same 177 non-correspondence rows |
| No database migration or seed was run | `_prisma_migrations` in `correspondence_db` still holds exactly `20260915120000_correspondence_baseline`; no `migrate`, `db push` or seed command was executed |
| No deployed attachment object was modified or deleted | the only storage calls were `bucketExists`, `listObjectsV2`, read-class metadata calls and health GETs; nothing was uploaded, copied or removed, and no bucket or policy was touched |
| No production source behaviour was changed | `git status` shows no modification under `apps/api/src` or `apps/api/scripts` attributable to this phase (§J) |
| No development or E2E database was substituted | every corpus fact came from `docker exec aria-erp-postgres`; nothing was read from `ariya-dev-postgres:15433`, `aria-e2e-postgres-verify:5545` or any disposable cluster |
| No credential was printed | only sanitized shapes were reported (`//<credentials-redacted>@…`); secret values stayed in process variables or inside their container and were never written to a file, a log or this report |
| No letter, attachment, workbook or personal content was retrieved | every statement selected aggregates; `bodyHtml` was never selected, and no file name, storage key or tenant UUID appears in this report |
| No destructive git operation was used | no `reset --hard`, `clean`, `stash`, `checkout --` or `restore` was executed |
| No repository file was added other than this report | §J |

One caveat stated plainly: `pg_stat_user_tables` counters were already zero before the assessment (the cluster restarted on
2026-11-04 and these relations have had no activity since), and `n_live_tup` is stale. A write during this phase would still
have incremented `n_tup_ins/upd/del`, so zero deltas are meaningful; they are not, however, a substitute for the 25006
refusal, which is the stronger guarantee.

Local-only evidence artifacts (kept outside the repository, never committed, containing no credentials):
`%TEMP%\p9-identity.sql`, `p9-readonly-probe.sql`, `p9-tables.sql`, `p9-schema.sql`, `p9-drift.sql`, `p9-drift2.sql`,
`p9-priv.sql`, `p9-deletedat.sql`, `p9-inv-letter.sql`, `p9-inv-projection.sql`, `p9-write-counter.sql`, `p9-probe.js`,
`p9-storage-probe.js`, and the outputs `p9-runA*.txt`, `p9-probe-out*.txt`, `p9-storage.txt`, `p9-pglog.txt`.

---

## J. Git and worktree

| Item | Value |
| --- | --- |
| Branch | `ui-redesign` |
| Starting HEAD | `a51229116893eb1593485c88ef7d305f3a82e697` (`docs(correspondence): record the phase-8A commit hash`) |
| Ending HEAD | two report-only commits on top of `a512291`: `86056a4` (this report) and `e25c494` (its hash record), plus the final provenance commit that carries this line — `git log -1` is authoritative for the closing HEAD |
| Files changed by this phase | **only** `docs/reports/PHASE-SEARCH-CORRESPONDENCE-9-DEPLOYED-CORPUS-ASSESSMENT.md` |
| Pre-existing dirty work | **preserved untouched** — the worktree carried 948 pre-existing modified/untracked paths before this phase and carries the same set afterwards; nothing of it was staged, reverted, reformatted or cleaned |
| Staging discipline | the report was staged by exact path only (`git add -- <report>`), after verifying the staged set was exactly one file; no `git add .`, no `git add -A` |
| Report-only commit | `86056a4 docs(correspondence): record the phase-9 deployed-corpus read-only assessment` — 1 file changed, +547. Committed because the repository's established convention is that every phase report is committed; nothing else was staged |

---

## K. What must happen next (for the owner of the next phase)

1. **Decide the deployment, not the extraction.** The XLSX work is finished and accepted (phase 8, real-stack 70/70). The
   deployed corpus has zero XLSX files; nothing about XLSX blocks anything.
2. **Schedule a separately authorized migration phase** for `correspondence_db` on the deployed cluster — at minimum the
   committed `20261103090000_letter_deleted_at` (and the worktree's `20261102090000_letter_signature_reusable` if it is kept) —
   with a pre-migration backup. Until that lands, neither `reconcile` nor `backfill` can execute a single letter query; this is
   proven, not predicted (§D.4).
3. **Ship a deployment that contains the correspondence search source** (§C.5). Projection is done by the application and by
   the backfill; neither exists in the running image.
4. **Fix the deployment's storage credentials** away from the `minioadmin` placeholders and issue a least-privilege,
   read-only credential for verification (§B.4).
5. **Provide an unambiguous read-only database path** — a dedicated role and a port not shared with a native PostgreSQL — so
   the tool can be run and its target proven rather than inferred (§B.3).
6. **Then, and only then**, request backfill authorization: `--dry-run` first, then one tenant-scoped batch, then a full
   `reconcile` with `--content` that must exit `0`.

When those hold, the phase-9 evidence becomes the baseline against which the first real run can be compared: **8 letters,
1 attachment, 0 correspondence passages — expected ≥ 10 after the first batch.**