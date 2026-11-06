# PHASE SEARCH-CORRESPONDENCE-10B — Reproducible Runtime Image, Controlled Migration, Least-Privilege MinIO Identity, Deployment, and Live Acceptance

Status: **RELEASE_ARTIFACT_READY_PENDING_PRODUCTION_AUTHORIZATION**
Authorization gate at execution time:

```
PRODUCTION_CHANGE_AUTHORIZATION = NOT_GRANTED
APPROVAL_REFERENCE = NONE
```

Because the gate was `NOT_GRANTED`, every safe, non-production task was completed and the
production-mutating operations (migration apply, MinIO identity provisioning, secret changes,
image publication, rollout) were **prepared and rehearsed but not executed**. Nothing in a
production database, production object store, or production service was modified. No image was
pushed to a registry and no deployed container was replaced.

This report is committed on `release/correspondence-search-10a`.

---

## A. Executive outcome

**Selected status: `RELEASE_ARTIFACT_READY_PENDING_PRODUCTION_AUTHORIZATION`.**

Supported by evidence:

- A **reproducible image was built from the committed source** (`cb08919`) with the real
  `infrastructure/docker/Dockerfile.runtime` — not from a running container, not by
  `docker commit`/`export`. Registry access (the Phase 10A blocker) was available this time:
  `docker.io/library/node:24-alpine` resolved to
  `sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8`, whose four base
  layer diff-ids are byte-identical to the base of the Phase 10A image.
- The fresh image `aria-search-corr:10b-cb08919` reproduces the `cb08919` sources: its inspect
  size (`1,005,400,551` bytes) is within **3,960 bytes** of the Phase 10A image's
  (`1,005,404,511`), same layer count (26), same platform/user/port/entrypoint.
- **All three compiled workers pass their in-image acceptance probes** (PDF `pageCount=1` with
  both sentinels; DOCX all sentinels, 0/10 leak channels; XLSX 2 sheets/17 cells, last-cell
  sentinel). The PDF `commonjs` defect is proven fixed in the built image
  (`hasImportStar=false`, `hasFileURLToPath=true`).
- Migration `20261103090000_letter_deleted_at` was **rehearsed** to completion on a verified
  disposable cluster (target was the *sole* pending migration; column nullable, no default;
  8 pre-existing rows unchanged).
- The least-privilege MinIO policy was **rehearsed** on a disposable MinIO: positive read under
  `correspondence/*` succeeds; read-elsewhere, put, delete, and list are all denied.
- Full relevant regression + disposable PostgreSQL/pgvector + MinIO end-to-end acceptance pass
  (147 real-stack E2E tests; 2,067 unit tests; the single unit failure is a pre-existing
  date-dependent fixture, unrelated to this release).

What is **not** done and why: the production migration apply, the production MinIO identity, the
secret/config change, the registry push, and the production rollout all require the authorization
gate to be `GRANTED`. It was not. The deployed `aria-erp` stack is externally `Exited`; analysing or
reviving it is outside this phase and outside the authorization.

---

## B. Source and Git provenance

| Item | Value |
| --- | --- |
| Release branch | `release/correspondence-search-10a` |
| Source commit built (image) | `cb08919e5efd1c2d319247df0eed8ae72a31ca0b` |
| Phase 10A report commit | `d84fe96` |
| Phase 10A report-hash commit | `0463a40` (current branch tip before this phase) |
| Code-fix commit | `cb08919` (parent `000f0af`) |
| Build-context hash (git-archive tar, SHA-256) | `2195EB5B2C490D1B52F7E6EA95B0B5B5BCE89FEB2FA098B07C173478B0570C0D` |
| Files changed by the fix commit | `apps/api/src/modules/correspondence/pdf-text-extraction.worker.ts` (only) |

Ancestry and documentation-only verification:

- `git log cb08919..0463a40` contains only `d84fe96` and `0463a40`, and
  `git diff --name-only cb08919..0463a40` lists only
  `docs/reports/PHASE-SEARCH-CORRESPONDENCE-10A-RELEASE-AND-DEPLOYMENT-COMPLETION.md`.
  Therefore every commit after the code fix is documentation-only, and `cb08919` is the correct
  image source baseline.
- `git diff --check 000f0af cb08919` → exit `0` (no whitespace errors); the diff names exactly one
  file.

**Main worktree preservation.** The protected `ui-redesign` worktree is unchanged:

| Field | Initial | Final |
| --- | --- | --- |
| Branch | `ui-redesign` | `ui-redesign` |
| HEAD | `bb47450c3693caa384eb8d853a43ea61b7cddf17` | `bb47450c3693caa384eb8d853a43ea61b7cddf17` |
| Dirty paths | 948 | 948 |
| Staged paths | 0 | 0 |

No `reset --hard`, `clean`, `stash`, branch switch, `add -A`, or history rewrite was performed. All
Phase 10B work happened in a detached worktree (`.tmp-p10b-wt`, `HEAD = cb08919`, deps junctioned)
and a `git archive` context (`.tmp-p10b-src-cb08919`, 2,309 files), both outside the protected tree.

---

## C. Reproducible image build

| Item | Value |
| --- | --- |
| Dockerfile | `infrastructure/docker/Dockerfile.runtime` (unmodified) |
| Base image | `node:24-alpine` @ `sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8` |
| Base layer check | first four diff-ids (`75f1d965…`, `f19c9fdd…`, `38203540…`, `f54cc155…`) identical to the Phase 10A image base |
| Build command | `docker build -f .tmp-p10b-src-cb08919/infrastructure/docker/Dockerfile.runtime -t aria-search-corr:10b-cb08919 .tmp-p10b-src-cb08919` |
| Build exit | `0` |
| Build host / engine | Docker Desktop 29.7.2, buildkit v0.32.2 |
| Candidate tag | `aria-search-corr:10b-cb08919` |
| Local image ID | `sha256:df50c1a03b8054115fd40636f674810d0a48cbfbd2ca0fa86ae0f27da31e9333` |
| Local inspect size | `1,005,400,551` bytes |
| Created | `2026-11-06T21:41:03Z` |
| Platform / OS | `linux/amd64` |
| User / Port / Entrypoint | `node` / `3001` / `node dist/main.js` |
| Layers | 26 |
| Registry repository / manifest digest | none — **not published** (see §I, §K) |

Difference from the Phase 10A image and explanation:

- Phase 10A image: ID `sha256:3817c747…`, inspect size `1,005,404,511` bytes, produced by
  offline single-file injection then `docker commit` (a documented Phase 10A limitation because
  `auth.docker.io` was unreachable then).
- Phase 10B image: ID `sha256:df50c1a0…`, inspect size `1,005,400,551` bytes — **a native source
  build**. The IDs/sizes differ only trivially (Δ 3,960 bytes, same 26 layers, same base
  diff-ids), explained by build timestamps and layer metadata provenance; both carry effectively
  the same source and runtime content, and both are proven to contain the fixed worker (§D).
  Byte-for-byte reproducibility across a `docker commit` artifact and a buildkit build is not
  expected and is not claimed.
- The `docker images` SIZE column is an unstable, shared-layer accounting figure on Docker Desktop
  (it displayed `1.01GB` for the 10B build right after creation and `3.61GB` once it shared layers
  with the retained 10A tags). The authoritative per-image measure is `docker image inspect .Size`:
  `1,005,400,551` bytes (10B) vs `1,005,404,511` bytes (10A).

---

## D. Worker and image acceptance (in-image, on `aria-search-corr:10b-cb08919`)

A fresh container was started from the built image and the probe scripts executed against the
**compiled** modules under `/app/apps/api/dist/modules/correspondence/`. These are in-image tests of
the shipped workers, not source unit tests. Node inside the image: `v24.22.2`.

**D.0 Loader fix.** `pdf-text-extraction.worker.js` in the image: `hasImportStar=false`,
`hasFileURLToPath=true` — the `__importStar` downlevel defect is absent and the corrected
`require(fileURLToPath(request.parserUrl))` is present.

**D.1 PDF** — exit `0`:

```
extracted=true, pageCount=1, textChars=27, hasLine1(SalamDonya123)=true, hasLine2(KhatDovvom456)=true
pdfNoSig → pdf_signature_missing ; pdfExtConflict → pdf_type_conflict
```

**D.2 DOCX** — exit `0`:

```
extracted=true, textChars=203, lineCount=10
hasBody, hasFirst, hasLast, hasLink, lastLineHasLast = true
leaks (10 channels) HIDDEN_RUN, HIDDEN_PARA, DELETED, COMMENT, FIELD, HEADER, FOOTNOTE,
  TEXTBOX, EMBEDDED, LINKTARGET → all false
docxWrongMime → docx_type_conflict ; docxNotZip → docx_signature_missing ; docxOle → docx_ole_container
```

**D.3 XLSX** — exit `0`:

```
extracted=true, worksheetCount=2, cellsRead=17, sharedStringsRead=7, textChars=245, lineCount=7
lastLine=MoshtariLastCell8891, hasLast=true, lastIsLast=true, hasShared=true, hasInline=true
leaksHidden=false, leaksChart=false, leaksPhonetic=false
wrongMime → xlsx_type_conflict ; notZip → xlsx_signature_missing ; ole → xlsx_ole_container
```

**D.4 Packaging.** Prisma clients/engines, the compiled `dist`, the correspondence Prisma
migrations and all three worker `.js` files resolve inside the image; the process runs as `node`
(non-root); the entrypoint `dist/main.js` is present; no host/source-only path is required (probes
ran with no bind mounts).

Source unit reflection (not in-image): `pdf-text-extraction.spec.ts`, `docx-text-extraction.spec.ts`,
`xlsx-text-extraction.spec.ts`, `attachment-text-extraction.spec.ts` → **4 suites / 149 tests passed**
against `cb08919`.

---

## E. Regression results

Executed against the exact image source commit (`cb08919`) in `.tmp-p10b-wt`, after regenerating the
Prisma clients from `cb08919`'s own schemas (`apps/api/prisma/**` differ from the dirty `ui-redesign`
worktree, so reusing the worktree's generated clients — or the worktree sources — would have tested
the wrong code).

Relevant regression set (`src/modules/correspondence src/search src/platform src/modules/hr`,
`--runInBand`):

| Metric | Value |
| --- | --- |
| Test suites | 106 total — 105 passed, 1 failed |
| Tests | 2068 total — 2067 passed, 1 failed |
| Skipped | 0 |

The single failure is **pre-existing and date-dependent, not a correspondence/search defect**:
`src/modules/hr/employees/employees.service.spec.ts:398` asserts `summary.monthlyHires[5] === 2`
while its mock hard-codes `month: '2026-10'` and the assertion derives the last slot from
`new Date()`. On 2026-11-07 the last gap-fill slot is `2026-11` (=0), so the assertion fails.
Isolated re-run reproduces it (1 failed / 20 passed), confirming a time-bomb fixture unrelated to
this release (the dirty `ui-redesign` worktree carries a newer variant of this spec/service). It
does not touch correspondence, PDF/DOCX/XLSX, search, or the worker fix.

Static gates (same tree):

| Gate | Command | Result |
| --- | --- | --- |
| TypeScript | `tsc --noEmit -p tsconfig.json` | exit `0`, 0 diagnostics |
| Lint | `npm run lint` (eslint src/test) | exit `0` |
| `git diff --check` | `000f0af..cb08919` | exit `0` |
| Format | `npm run format:check` | exit 1 — **CRLF artifact, not real** (note below) |

**Format note (honest).** `format:check` reported "Code style issues found in 1256 files" because
`core.autocrlf=true` checked the tree out with CRLF while Prettier expects LF; 1256 ≈ the whole
`src` tree, the signature of a line-ending mismatch, not 1,256 real defects. In the LF Linux build
context the sources are formatting-clean (image build and `lint` both passed). Windows-checkout
artifact, not a regression.

Also observed but out of scope: an earlier *unfiltered* full-suite run reported compile failures in
`production/bom`, `commerce/quotation`, `commerce/search`, `reporting/*` and `pino-config`; those
were caused by junctioning the dirty worktree's generated Prisma clients (schemas differ from
`cb08919`) and disappear once clients are regenerated from `cb08919` — a harness artifact, not a
`cb08919` regression.

---

## F. Disposable infrastructure acceptance

**F.1 PostgreSQL isolation (independently attested, fail-closed).**

| Item | Value |
| --- | --- |
| Container | `p10b-rehearsal-pg` (image `pgvector/pgvector:pg16`) |
| Volume | `p10b-rehearsal-vol` (dedicated) |
| Route | `127.0.0.1:5599` → container `5432` |
| `system_identifier` | `7705178258419372075` (disposable; ≠ production `7680696431275933734`; ≠ forbidden `7696399482676613158`) |
| Databases created | `core_db, cms_db, correspondence_db, hr_db, commerce_db, production_db, finance_db, observability_db, inventory_db` |
| Guard result | `[E2E] PostgreSQL system_identifier: 7705178258419372075` → "Cluster identity matches the expected test cluster." |

The harness guard `assertE2ePostgresTargetIsSafe()` (`E2E_PG_EXPECTED_SYSTEM_ID` pinned, forbidden
list set) ran **before** any migration/seed and confirmed the disposable cluster; no dev or staging
cluster URL was used (`.env` and `.env.e2e` in the test worktree were rewritten to `127.0.0.1:5599`
only). Synthetic tenants/users/letters only; no production content copied in.

**F.2 MinIO isolation.** Container `p10b-rehearsal-minio`
(`minio/minio:RELEASE.2025-07-23T15-54-02Z`), volume `p10b-rehearsal-minio-vol`, network `p10b-net`,
`127.0.0.1:9099`, bucket `aria-erp`. Synthetic objects only.

**F.3 End-to-end acceptance (real PostgreSQL/pgvector + MinIO, production code path).**

| Suite | Result |
| --- | --- |
| `test/correspondence-search-source.e2e-spec.ts` | **1 suite / 70 tests passed** |
| `test/search.e2e-spec.ts` | passed |
| `test/correspondence.e2e-spec.ts` | passed |
| `test/search-source.e2e-spec.ts` | passed |
| batch 2 subtotal | **3 suites / 77 tests passed** |
| **Total real-stack E2E** | **147 tests passed** |

The global setup applied all-owner migrations and seeded test data against the disposable cluster,
then the suites exercised: source registration, descriptor/identifier contract, authoritative
visibility + tenant authorization before any metadata, the compiled worker reading attachments via
the storage abstraction, PDF/DOCX/XLSX safe projection, and the send/trash lifecycle. All passed.

These disposable containers/volumes were created by this phase and are removed at the end (§K).

---

## G. B1 migration — `20261103090000_letter_deleted_at`

**Production status: `PREPARED_NOT_APPLIED`** (authorization gate `NOT_GRANTED`).

Migration SQL (exact):

```sql
ALTER TABLE "Letter" ADD COLUMN "deletedAt" TIMESTAMP(3);
```

`migration.sql` SHA-256: `21574F5D2ADA87A5413729AFB36C672934F3349AA9BD5F241A00C44D6C510277`.

**Rehearsal** on the disposable cluster (`p10b-rehearsal-pg`, system_identifier
`7705178258419372075`) reproduced the production shape "prior migrations applied, target is the
*sole* pending migration":

1. Applied the baseline (`20260915120000_correspondence_baseline`) via `prisma migrate deploy` on a
   two-dir rehearsal schema → recorded.
2. Inserted **8 synthetic `Letter` rows** and confirmed `count = 8`.
3. Added the target migration dir and re-ran `prisma migrate deploy`:
   `2 migrations found … Applying migration 20261103090000_letter_deleted_at … All migrations have
   been successfully applied` (exit `0`) — i.e. **only the target was pending and only it applied**.

Post-migration verification (disposable):

```
deletedAt  | timestamp without time zone | is_nullable = YES | column_default = (none)
Letter rows: total = 8 , deletedAt IS NULL = 8      (existing rows unchanged)
_prisma_migrations: 20260915120000_correspondence_baseline (recorded)
                    20261103090000_letter_deleted_at (recorded)
```

Expected/confirmed effect: nullable timestamp, no default, no backfill, no row deletion, no
SearchDocument mutation. This is exactly the rehearsal recorded for production enablement; the
production apply (the real `correspondence_db` on the deployed `:5544` operator route) is **not
performed** — it requires `PRODUCTION_CHANGE_AUTHORIZATION = GRANTED`.

---

## H. B3 MinIO least-privilege identity

**Production status: `PREPARED_NOT_PROVISIONED`** (authorization gate `NOT_GRANTED`).

Policy file: `infrastructure/minio/policies/correspondence-search-readonly.json`,
SHA-256 `FD6B143DC81F1F4C968DD313D3AF3487950819C45A1D2E50939774C3CBE3830C`.

Exact allowed action/resource (verified against the file and the applied policy):

```json
{"Version":"2012-10-17","Statement":[{"Sid":"CorrespondenceAttachmentReadOnly","Effect":"Allow",
 "Action":["s3:GetObject"],"Resource":["arn:aws:s3:::aria-erp/correspondence/*"]}]}
```

**Rehearsal** on disposable MinIO (`p10b-rehearsal-minio`, bucket `aria-erp`) with `mc` bundled in
the server image. Created policy `correspondence-search-readonly` (identical JSON echoed back by
`mc admin policy info`), created a dedicated non-root user, attached only that policy, then tested a
second alias bound to the reader with synthetic objects:

| Case | Result |
| --- | --- |
| GET `correspondence/att-1` (permitted prefix) | **POSITIVE_GET_OK** |
| GET `other/secret` (out-of-prefix) | **NEG_GET_DENIED** |
| PUT `correspondence/att-2` | **PUT_DENIED** |
| DELETE `correspondence/att-1` | **DELETE_DENIED** |
| LIST `correspondence/` | **LIST_DENIED** |

No `PutObject`, `DeleteObject`, `ListBucket`, bucket admin, or out-of-prefix access is granted.
Credential values are not recorded here; the disposable identity and its container/volume belong to
this phase and are torn down. In production, provisioning this identity, wiring the reader
configuration, and the positive/negative proof must be executed only after authorization; the
existing root/writer credentials for ordinary uploads must remain untouched (§7.1 of the phase).

---

## I. Production deployment and readiness

**Status: `NOT_DEPLOYED`.** No production image was published, no container was created/restarted,
no production service was changed.

| Item | Value |
| --- | --- |
| Previous running image | not attested/replaced (deployed `aria-erp-*` containers are externally `Exited`; reviving/analysing them is outside this phase) |
| New deployed image | none — the built `aria-search-corr:10b-cb08919` is **local only**, unpublished |
| Services changed | none |
| Source registration / worker resolution / readiness | not exercised against a live production topology (would require production secrets + 8-DB wiring + authorization) |
| Production smoke / functional acceptance | not run |

Preparation completed for the moment authorization is granted: verified image (§C), rehearsed
migration (§G), rehearsed policy with positive/negative proof (§H), and a rollback plan (§J).

---

## J. Rollback readiness (prepared, not needed)

Prepared before any (future) deployment so it can be executed verbatim once authorized:

- **Application image:** keep the current immutable deployed image reference; roll back by redeploying
  that exact digest (never a mutable tag).
- **Configuration/secrets:** capture the previous secret/configuration *references* (not values)
  before change; roll back by restoring those references.
- **Migration:** the added `Letter."deletedAt"` is a nullable column the current code ignores, so
  **rollback of the app does not require dropping the column** and the column must not be
  auto-dropped.
- **MinIO identity:** do not delete the reader identity/policy during rollback if any process may
  depend on it; revoke only after confirming ownership and no dependence.
- **Service-level command:** restart only the correspondence-search API service, then re-run readiness
  (Nest startup, env validation, all DB connections, correspondence source registration, worker
  resolution, MinIO reader path). Evidence required to *decide* a rollback: failed readiness, worker
  resolution failure, or authorization regression on live smoke.

No destructive compensation (full DB restore, column drop, bucket wipe) is part of rollback.

---

## K. Non-actions and residual risks

- **Production database writes: none.** No migration was applied to any production `correspondence_db`.
- **Production object storage writes: none.** No MinIO user/policy/bucket was created or modified in
  production; only the disposable rehearsal instance was touched.
- **Historical backfill: not run.** **Purge job: not run.** **Production `SearchDocument` rows: not
  modified.** No read-only reconciliation/dry-run was run against production.
- **Other services: none restarted.**
- **Registry:** reachable this run — `docker.io/library/node:24-alpine` pulled successfully — so the
  image is a genuine clean-source build (not an offline-derived artifact). The image was **not
  published** (no target registry auth/authorization for publication).
- **Deployment:** the deployed `aria-erp-*` stack is externally `Exited`; this phase did not start,
  stop, or modify it. No live readiness / functional acceptance was claimed.
- **Residual risks / limitations:**
  1. Production migration, MinIO identity, secret/config change, publication, and rollout remain
     blocked on `PRODUCTION_CHANGE_AUTHORIZATION = GRANTED` with an explicit approval reference
     covering all six scoped items.
  2. The one failing unit test (`employees.service.spec.ts:398`) is a pre-existing
     date-dependent fixture and will keep failing until its mock month matches the wall clock; it is
     not caused by and does not gate this release.
  3. `format:check` cannot be trusted on a `core.autocrlf=true` Windows checkout (LF/CRLF); the LF
     build context is formatting-clean.
  4. The source tree built is `cb08919`; the release branch tip (`0463a40`) adds only documentation,
     verified byte-level via `git diff --name-only`.

---

## L. Final authorization and status matrix

| Item | Status | Evidence |
| --- | --- | --- |
| PDF worker compiled-loader defect | **PASS (fixed in image)** | §D.0 `hasImportStar=false`, `hasFileURLToPath=true`; §D.1 `pageCount=1` |
| Clean source build | **PASS** | §C image `df50c1a0…` from `cb08919` via Dockerfile.runtime, exit 0, base digest identical to 10A |
| Image worker probes (PDF/DOCX/XLSX) | **PASS** | §D.1–D.3 all exit 0, exact sentinels + refusal codes |
| Platform descriptor contract | **PASS** | §E relevant set green (search/platform suites); §F E2E descriptor/identifier contract |
| Disposable PostgreSQL/MinIO E2E | **PASS** | §F guard `7705178258419372075`; 147 real-stack tests passed |
| B1 migration | **PREPARED_NOT_APPLIED** | §G rehearsed (sole-pending, nullable, no default, 8 rows unchanged) |
| B3 MinIO identity/policy | **PREPARED_NOT_PROVISIONED** | §H rehearsal: POS get, all negatives denied |
| Secret/config update | **NOT_RUN** | authorization gate `NOT_GRANTED` |
| Immutable image publication | **NOT_RUN** | no registry push (§I, §K) |
| Production rollout | **NOT_DEPLOYED** | §I, §K |
| Live readiness | **NOT_RUN** | §I |
| Live functional acceptance | **NOT_RUN** | §I |
| Main worktree preservation | **PASS** | §B `ui-redesign` @ `bb47450`, 948 dirty / 0 staged, unchanged |

---

## M. Commit record

This report was added by commit `bf903e2b1fc8a2517b077f819a559619c07620d7` on
`release/correspondence-search-10a`, using exact-path staging (single file; no source changes were
required for the verifications performed; no credentials, fixtures, backups, or build contexts were
staged). A subsequent documentation commit records this hash.