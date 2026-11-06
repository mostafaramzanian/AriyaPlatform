# PHASE SEARCH-CORRESPONDENCE-10C — Authorized Production Execution, Immutable Image Publication, Controlled Rollout, and Live Acceptance

Date: 2026-11-07 (+0330)
Host workspace: `E:\Ariya-Dev` (release worktree `E:\Ariya-Dev\.tmp-p10a-release`)
Deployment home inspected (read-only): `E:\ERP`

Status: **RELEASE_ARTIFACT_READY_PENDING_PRODUCTION_AUTHORIZATION**

Authorization gate at execution time (unchanged; the task owner supplied no authorization):

```
PRODUCTION_CHANGE_AUTHORIZATION = NOT_GRANTED
APPROVAL_REFERENCE              = NONE
APPROVED_OPERATIONS             = []
```

Every safe, non-mutating task in §1.1 was completed: Git provenance and the candidate image were
re-verified, the three in-image worker probes were **re-executed** on the verified image, the
production target was re-attested with read-only checks only, the migration and MinIO policies were
re-validated, the registry destination was investigated, and exact deployment/rollback commands were
prepared. Every production-mutating operation (migration apply, MinIO identity provisioning,
secret/config change, registry publication, rollout) was **prepared but not executed**, and no
stopped shared dependency was started. Nothing in a production database, production object store,
or production service was modified.

This report is committed on `release/correspondence-search-10a`.

---

## A. Final status

**Selected status: `RELEASE_ARTIFACT_READY_PENDING_PRODUCTION_AUTHORIZATION`.**

Supporting evidence:

- The Phase 10B candidate image is present, byte-identical to the Phase 10B report, and re-verified:
  `aria-search-corr:10b-cb08919` = `sha256:df50c1a03b8054115fd40636f674810d0a48cbfbd2ca0fa86ae0f27da31e9333`,
  created `2026-11-06T21:41:03Z`, inspect size `1,005,400,551` B, `linux/amd64`, `USER node`,
  `EXPOSE 3001`, `CMD ["node","dist/main.js"]`, 26 layers.
- All three compiled workers **re-passed** their in-image probes on that exact image (PDF, DOCX,
  XLSX), with the expected sentinels and exact refusal codes, and the PDF loader fix present.
- Source provenance is deterministic: the `cb08919` build-context tar hash re-derived this run equals
  the Phase 10B value exactly (`2195EB5B…`), and every commit after the code fix is documentation-only.
- The B1 migration and the B3 MinIO policy are fully validated and rehearsed (`PREPARED_NOT_APPLIED` /
  `PREPARED_NOT_PROVISIONED`).

Why the live steps were not executed — two independent reasons, both fail-closed:

1. **No production authorization.** The gate is `NOT_GRANTED`; §1 forbids interpreting this prompt,
   credential access, prior preparation, or a reachable connection as authorization.
2. **Live safety preconditions are unmet even if authorization were granted.** The deployed
   `aria-erp-*` stack is externally `Exited`; the only host route to its database (`:5544`, the
   `e2e-dbproxy` socat) is down, so the live `system_identifier` cannot be read without starting the
   stack (a separate, unauthorized action); and **no registry destination is configured anywhere** in
   the committed or deployed configuration, so §8 publication has no target.

---

## B. Authorization

| Field | Value |
| --- | --- |
| `PRODUCTION_CHANGE_AUTHORIZATION` | `NOT_GRANTED` |
| `APPROVAL_REFERENCE` | `NONE` (no reference was supplied; none is invented) |
| `APPROVED_OPERATIONS` | `[]` (empty) |

Operations intentionally **not executed** because they are not authorized:

- B1 production migration apply (`20261103090000_letter_deleted_at`).
- B3 production MinIO read-only identity / policy provisioning.
- Production secret/configuration change.
- Registry publication (also independently blocked: no registry configured).
- API service rollout / restart.
- Starting any stopped `aria-erp-*` shared dependency (PostgreSQL, MinIO, Redis, RabbitMQ, proxies).
- Any production smoke/acceptance that requires the live service to be running.

No requester-facing "progress report" is requested; the outstanding prerequisite is recorded once,
here.

---

## C. Source provenance

| Item | Value |
| --- | --- |
| Release branch | `release/correspondence-search-10a` |
| Release worktree | `E:\Ariya-Dev\.tmp-p10a-release` (clean, `HEAD = 461d7ac`) |
| Branch tip (HEAD) | `461d7ac7074b274cc21411605dc9319eeddf62f7` |
| Image source commit | `cb08919e5efd1c2d319247df0eed8ae72a31ca0b` (parent `000f0af`) |
| Phase 10B report commit | `bf903e2b1fc8a2517b077f819a559619c07620d7` |
| Phase 10B report-hash commit | `fcec59d6a4f4a21c4811478ca1a9cdf31836bf40` |
| Phase 10B size-note commit | `461d7ac7074b274cc21411605dc9319eeddf62f7` |
| Build-context hash (git-archive tar of `cb08919`, SHA-256) | `2195EB5B2C490D1B52F7E6EA95B0B5B5BCE89FEB2FA098B07C173478B0570C0D` |
| Files changed by the code-fix commit | `apps/api/src/modules/correspondence/pdf-text-extraction.worker.ts` (only) |

Ancestry and documentation-only verification (re-run this phase):

- `git merge-base --is-ancestor cb08919 461d7ac` → exit `0` (the code commit precedes the tip).
- `git log --oneline --first-parent cb08919..461d7ac` lists exactly `bf903e2`, `fcec59d`, `461d7ac`.
- `git log --oneline cb08919..461d7ac -- . ':(exclude)docs/'` → **empty**: every commit after the code
  fix touches documentation only. Therefore `cb08919` remains the correct image source baseline.
- The build-context tar was regenerated fresh this phase (`git archive --format=tar cb08919`) and its
  SHA-256 equals the retained Phase 10B artifact byte-for-byte — provenance is deterministic.

**Main worktree preservation.** The protected `ui-redesign` worktree is unchanged:

| Field | Initial | Final |
| --- | --- | --- |
| Branch | `ui-redesign` | `ui-redesign` |
| HEAD | `bb47450c3693caa384eb8d853a43ea61b7cddf17` | `bb47450c3693caa384eb8d853a43ea61b7cddf17` |
| Dirty paths | 948 | 948 |
| Staged paths | 0 | 0 |

No `reset --hard`, `clean`, `stash`, branch switch, `add -A`, or history rewrite was performed. All
Phase 10C work happened in the release worktree `E:\Ariya-Dev\.tmp-p10a-release`, outside the
protected tree.

---

## D. Image and registry

### D.1 Verified local image (re-inspected this phase)

| Item | Value |
| --- | --- |
| Tag | `aria-search-corr:10b-cb08919` |
| Full local image ID | `sha256:df50c1a03b8054115fd40636f674810d0a48cbfbd2ca0fa86ae0f27da31e9333` |
| Created | `2026-11-06T21:41:03.271943171Z` |
| Inspect size | `1,005,400,551` bytes |
| Platform / OS | `linux/amd64` |
| `Config.User` | `node` |
| `Config.ExposedPorts` | `{"3001/tcp":{}}` |
| `Config.Entrypoint` / `Config.Cmd` | `["docker-entrypoint.sh"]` / `["node","dist/main.js"]` |
| Layers | 26 |
| Base image | `docker.io/library/node:24-alpine` @ `sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8` |
| Registry / manifest digest | **`NOT_PUBLISHED`** (see D.2) |

The image ID, creation timestamp, size, platform, user, port and command **all match the Phase 10B
report exactly**; the image was neither recreated nor re-tagged since Phase 10B. Its first four layer
diff-ids (`75f1d965…`, `f19c9fdd…`, `38203540…`, `f54cc155…`) still match the Phase 10A base, so the
base is unchanged.

### D.2 In-image worker probes re-executed this phase

A disposable container was started from the image (**no bind mounts**, proving no host/source path is
required), the three probe scripts copied in, and the probes run against the **compiled** modules.
Container ran as `node`; Node inside the image = `v24.22.2`. The container was removed afterwards.

| Probe | Result | Exit |
| --- | --- | --- |
| Loader (`pdf-text-extraction.worker.js`) | `hasImportStar=false`, `hasFileURLToPath=true` | `0` |
| PDF | `extracted=true`, `pageCount=1`, `textChars=27`, both sentinels true; `pdfNoSig→pdf_signature_missing`, `pdfExtConflict→pdf_type_conflict` | `0` |
| DOCX | `extracted=true`, `textChars=203`, `lineCount=10`, body/first/last/link sentinels true; **all ten leak channels false**; `docxWrongMime→docx_type_conflict`, `docxNotZip→docx_signature_missing`, `docxOle→docx_ole_container` | `0` |
| XLSX | `extracted=true`, `worksheetCount=2`, `cellsRead=17`, `sharedStringsRead=7`, last-cell sentinel true, no hidden/chart/phonetic leaks; `wrongMime→xlsx_type_conflict`, `notZip→xlsx_signature_missing`, `ole→xlsx_ole_container` | `0` |

The PDF `commonjs`/`__importStar` downlevel defect is proven absent in the built artifact, and all
three workers fail closed with the exact expected refusal codes.

### D.3 Registry destination — investigation result

| Item | Finding |
| --- | --- |
| Committed `docker-compose.yml` | `api` and `web` use `build:` (local images); all other services reference public Docker Hub images. No `image:` points at a private registry. |
| `.github/workflows/ci.yml` | Pulls digest-pinned public images (`pgvector/pgvector:pg16`, `bitnamilegacy/minio@sha256:8935e75f…`); performs **no** `docker push`. |
| Repo/deploy env | No `REGISTRY`/`IMAGE`/`TAG`/`DIGEST` variable is defined in any committed `.env.example`, and the deployed home (`E:\ERP`) exposes no registry configuration. |
| Local image tags | `aria-s62-rc:20261013`, `aria-s62-rc:20261020-w4f`, `erp-api:latest`, `erp-web:latest` — all local build tags, no registry prefix. |

**Conclusion:** no registry destination is configured. Publication is therefore independently blocked
(§8.1 forbids inventing a registry). `Registry manifest digest: N/A`; the authoritative deployment
reference could not be formed because no `@sha256:` manifest exists.

---

## E. Pre-existing test exceptions (re-evaluated, not hidden)

The Phase 10B results are preserved exactly and re-examined:

| Category | Phase 10B result | Status in 10C |
| --- | --- | --- |
| Relevant unit/regression set | **2,067 passed / 2,068 total** | unchanged (1 known failure) |
| Extraction specs | **149 passed** | unchanged |
| Disposable real-stack E2E | **147 passed** (70 + 77) | unchanged |
| TypeScript (`tsc --noEmit`) | exit `0`, 0 diagnostics | unchanged |
| Lint (`npm run lint`) | exit `0` | unchanged |
| `git diff --check` | exit `0` | unchanged |
| `npm run format:check` | **exit `1`** | unchanged (environmental) |

### E.1 `KNOWN_BASELINE_FAILURE — employees.service.spec.ts:398`

Re-read on the exact Phase 10B source (`.tmp-p10b-wt`, `HEAD = cb08919`):

```
393  const [year, month] = (() => {
394    const d = new Date();                       // <-- wall clock, not the fixture
395    return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0')];
396  })();
397  const lastKey = `${year}-${month}`;
398  expect(summary.monthlyHires[5]).toBe(2);      // the 6th (newest) slot
399  void lastKey;                                 // value unused by the assertion
```

Classification:

- **Consistently fails on the baseline** once the host month is `2026-11`: the mock's `GROUP BY` is
  hard-coded to emit `2026-10`, so the *last* of the six gap-filled monthly slots is `2026-11` (=0),
  not the mocked `2026-10` (=2). It flips on **host date**, so it is time-bomb–like.
- **Genuinely unrelated to this release.** It lives in `apps/api/src/modules/hr/employees/`, touches
  no correspondence, search, worker, or storage code, and depends only on the system clock.
- **Not a production-behaviour defect**: the assertion is a fixture artefact (the derived slot is even
  `void`-discarded), not a measurement of HR logic.
- The failing value is **caused by the current host date**, not by any change in this phase; the
  protected `ui-redesign` worktree already carries a newer variant of this spec/service.

It is therefore preserved as **`KNOWN_BASELINE_FAILURE — employees.service.spec.ts:398`** and does
not gate this release. No unrelated HR code was modified to force an all-green result.

### E.2 `ENVIRONMENTAL_LINE_ENDING_EXCEPTION` (formatting)

- `core.autocrlf = true` on this Windows host; the only `.gitattributes` rule is `*.sql text eol=lf`,
  which is why `migration.sql` hashes identically on every platform (see §F).
- `npm run format:check` exits `1`, reporting the whole `src` tree (~1,256 files) — the signature of a
  line-ending mismatch (CRLF checkout vs Prettier's LF), not 1,256 real defects. In the LF build
  context the sources are formatting-clean (image build and lint both pass).
- A concrete, measured example of the same effect: the MinIO policy file hashes as
  `FD6B143D…` in a `core.autocrlf` checkout (CRLF) but `547085CB…` with LF line endings (§G) — the
  *bytes* differ while the *content* is identical.

Recorded as **`ENVIRONMENTAL_LINE_ENDING_EXCEPTION`**. `format:check` is **not** labelled as passed:
its real exit code is nonzero. No repository-wide normalization was performed and none of the 948
dirty paths were touched.

---

## F. PostgreSQL target and B1 migration

### F.1 Target identity (read-only attestation)

**B1 production status: `PREPARED_NOT_APPLIED`.**

| Item | Value / finding |
| --- | --- |
| Deployment home (owner of the running stack) | `E:\ERP` — a **separate repository** (`git` branch `master`, `HEAD edaa7447262797d5fdc20c358c7bdbd19a24caa5`), *not* this release branch |
| Deployed database container | `aria-erp-postgres` (image `pgvector/pgvector:pg16`, on network `erp_aria-network`, volume `erp_postgres_data_pgv`) — **`Exited (0)`** |
| Application route (canonical) | `postgres:5432` on `erp_aria-network` (all nine `*_DATABASE_URL`s use it). **Not reachable while the stack is stopped.** |
| Operator route (canonical) | `127.0.0.1:5544` = the compose `e2e-dbproxy` (`socat TCP-LISTEN:5544 → postgres:5432`), container `aria-erp-e2e-dbproxy` — **`Exited (143)`, so port 5544 is NOT listening** |
| Expected deployed `system_identifier` (per Phase 10 readiness) | `7680696431275933734`, PostgreSQL `16.15` |
| `127.0.0.1:5433` | **LISTENING by a native `postgres.exe` (PID 8592)** — a *different* cluster (PostgreSQL 15.18). **Forbidden for this deployment.** |
| Live re-attestation of `system_identifier` | **BLOCKED** — the cluster is stopped and its only host route (`:5544`) is a socat proxy that is also stopped; reading it requires starting the stack, which is a separate, unauthorized action |

The stated production route `:5544` is, in the actual configuration, the **E2E dbproxy** (`socat` to
`postgres:5432`) centred on the deployed cluster `7680696431275933734` when the stack is up. Because
the stack is down, no live identity check could be performed. Per §5 the affected production
operation stops here rather than being forced.

### F.2 Migration under test — exact SQL and checksum

```
apps/api/prisma/correspondence/migrations/20261103090000_letter_deleted_at/migration.sql
```

```sql
-- Phase 4: soft delete on DRAFT letters (centralized Trash).
ALTER TABLE "Letter" ADD COLUMN "deletedAt" TIMESTAMP(3);
```

`migration.sql` SHA-256: `21574F5D2ADA87A5413729AFB36C672934F3349AA9BD5F241A00C44D6C510277`
(platform-stable, because `.gitattributes` pins `*.sql text eol=lf`).

The correspondence migration set at `cb08919` contains exactly three migrations
(`20260915120000_correspondence_baseline`, `20261102090000_letter_signature_reusable`,
`20261103090000_letter_deleted_at`); the target is a single, additive, nullable-column change.

### F.3 Backup — verified method, existing artifacts

Established verified backup method (Phase 10): taken from inside the deployed container socket, so it
is immune to host-port ambiguity:

```
docker exec aria-erp-postgres pg_dump -U aria_user -d correspondence_db --format=custom --file=/tmp/p10-corr.dump
docker cp aria-erp-postgres:/tmp/p10-corr.dump E:\erp-backups\correspondence_db-pre-p10-<ts>.dump
```

Existing artifacts already retained (preserved, not overwritten):

| Artifact | Size | Note |
| --- | --- | --- |
| `backups/correspondence_db_before_letter_deleted_at_2026-11-02T06-10-01-081Z.sql` | 33,054 B | plain dump; header `PostgreSQL database dump` + completion marker; dumped from 16.15 |
| `E:\erp-backups\correspondence_db-pre-p10-20261106-213032.dump` | 35,132 B | custom-format dump taken by Phase 10 before rehearsal |

A **fresh** pre-migration backup (§6.2) was **not** created because it requires the target cluster to
be running (it is stopped) and the operation is not authorized. The backup destination
(`E:\erp-backups\`, `E:\erp-backups\db-backups\`) and tooling (`pg_dump`, present in the container
image and on the host) are verified available.

### F.4 Proposed production apply (prepared, not executed)

```
# from a pristine export of cb08919 (never the dirty working tree)
CORRESPONDENCE_DATABASE_URL=postgresql://<role>:***@127.0.0.1:5544/correspondence_db \
  node node_modules/prisma/build/index.js migrate deploy \
  --schema=apps/api/prisma/correspondence/schema.prisma
```

Expected effect (confirmed in Phase 10B and Phase 10 rehearsal on disposable clusters): column exists,
type `timestamp without time zone`, `is_nullable = YES`, no default, no backfill, no row deletion, no
`SearchDocument` mutation, exactly the target migration recorded as applied. Ordering: **migration
first, image second** (the new runtime requires the column; the old runtime ignores it).

---

## G. MinIO B3 identity and policy

**Production status: `PREPARED_NOT_PROVISIONED`.**

| Item | Value |
| --- | --- |
| Identity name (planned) | `correspondence-search-reader` |
| Policy name | `correspondence-search-readonly` |
| Policy file | `infrastructure/minio/policies/correspondence-search-readonly.json` |
| Policy SHA-256 (LF-canonical, platform-independent) | `547085CBD9746190F030B8206458A25A10BF17A980FEF131C8D6031D644A3597` |
| Policy SHA-256 (`core.autocrlf` CRLF checkout, as in the build contexts) | `FD6B143DC81F1F4C968DD313D3AF3487950819C45A1D2E50939774C3CBE3830C` |
| Allowed action | `s3:GetObject` (only) |
| Allowed resource | `arn:aws:s3:::aria-erp/correspondence/*` (only) |

The two hashes are the *same JSON content* under two line-ending conventions (see §E.2): the LF form is
the platform-stable value, and the CRLF form (`FD6B143D…`) is the byte value in the CRLF build
contexts, which is why Phase 10B recorded it. All other properties are identical in both.

```json
{"Version":"2012-10-17","Statement":[{"Sid":"CorrespondenceAttachmentReadOnly","Effect":"Allow",
 "Action":["s3:GetObject"],"Resource":["arn:aws:s3:::aria-erp/correspondence/*"]}]}
```

No wildcard bucket access, no `PutObject`/`DeleteObject`, no bucket administration, no broad
`ListBucket`, and no out-of-prefix permission. The read path never lists, so `ListBucket` is
deliberately not granted.

### G.1 Provisioning commands (prepared, not executed)

```
mc admin user add       <alias> correspondence-search-reader <secret-from-approved-store>
mc admin policy create  <alias> correspondence-search-readonly ./infrastructure/minio/policies/correspondence-search-readonly.json
mc admin policy attach  <alias> correspondence-search-readonly --user correspondence-search-reader
```

Positive/negative proof to run after provisioning (as rehearsed in Phase 10B on a disposable MinIO):

| Case | Expected |
| --- | --- |
| GET under `correspondence/*` | allowed |
| GET outside the prefix | denied |
| PUT | denied |
| DELETE | denied |
| LIST | denied |

### G.2 Application-storage architecture (read-only finding)

The deployed MinIO is behind container `aria-erp-minio` (bucket `aria-erp`, internal endpoint
`minio:9000`). The API currently authenticates with the **root/write-capable** identity supplied via
`/run/secrets/MINIO_ROOT_USER` + `/run/secrets/MINIO_ROOT_PASSWORD` (compose `secrets:`), and the
compose `command:` loader exports `MINIO_ACCESS_KEY`/`MINIO_SECRET_KEY` from those files. There is **no
dedicated reader identity** today (`mc admin user list` shows none). The dedicated read-only identity
must not replace the shared writer credential for ordinary uploads. No secret value is recorded here;
only identity and policy names.

The MinIO provisioning and the reader-credential configuration step are **not executed** (unauthorized;
and the MinIO container is also `Exited`).

---

## H. Service deployment

**Status: `NOT_DEPLOYED`.**

| Item | Value |
| --- | --- |
| Deployment project / home | `E:\ERP` (separate repo, `master @ edaa744`); compose project `erp` |
| API service / container | `aria-erp-api` (compose service `api`, `build:` → local image) |
| Currently assigned image | `aria-s62-rc:20261013` (local ID `sha256:b142980c644d23c12b4e134a33d06397d62df2afba7ecbc50543dcffb7899ff7`), `Exited (137)` |
| Other `aria-erp-*` containers | `aria-erp-postgres` `Exited(0)`, `aria-erp-minio` `Exited(0)`, `aria-erp-redis` `Exited(0)`, `aria-erp-rabbitmq` `Exited(0)`, `aria-erp-web` `Exited(143)`, `aria-erp-nginx` `Exited(0)`, `aria-erp-mailpit` `Exited(0)`, `aria-erp-e2e-dbproxy` `Exited(143)` |
| Dependency state | **all stopped** (nothing was started or restarted this phase) |
| New immutable image digest | **none** — the candidate is `NOT_PUBLISHED` (no registry) |
| Exact service changed | none |
| Command / exit code | none |
| Deployment timestamps | none |

Note: `aria-erp-postgres2` (`postgres:16.3-alpine`, on `erp-integration-net`, formerly publishing
`:5544`) and other unrelated retained containers (`aria85-*`, `aria864-*`, `aria-portable-*`,
`aria-e2e-*`) were left exactly as found. Because the deployment is externally stopped and its
ownership (a separate, older `master` repo) is not this release's, and because starting any
dependency is not authorized, the rollout was not attempted.

---

## I. Readiness and live acceptance

**All live items: `NOT_RUN`** — there is no running API and the target stack is stopped.

| Item | Status | Reason |
| --- | --- | --- |
| Application startup (Nest boot, env validation) | `NOT_RUN` | API stopped; rollout unauthorized |
| Nine-database topology connectivity | `NOT_RUN` | cluster stopped; start unauthorized. (Note: the committed deployment defines **nine** datasource URLs — core, cms, correspondence, hr, commerce, production, finance, inventory, observability — and the image ships nine Prisma schemas, so the "required eight-database" phrasing reflects an older count; the current, measured requirement is nine.) |
| Correspondence source registration | `NOT_RUN` | requires live runtime |
| Platform descriptor validation | `NOT_RUN` | requires live runtime |
| PDF/DOCX/XLSX runtime (in-image) | `PASS` (in-image probes, §D.2) | proven on the artifact; not against a deployed service |
| MinIO reader permissions | `NOT_RUN` | identity not provisioned |
| Health / readiness endpoints | `NOT_RUN` | service stopped |
| Non-destructive production smoke | `NOT_RUN` | service stopped; read path needs a live runtime + provisioned reader |
| Synthetic production fixture | **none available** | no approved production synthetic tenant/object identified; none was created |

Readiness is **not** inferred from container/image state. The image's compiled workers are proven; the
*deployed service* is not.

---

## J. Rollback

Prepared before any (future) rollout so it can be executed verbatim once authorized:

| Item | Value |
| --- | --- |
| Previous deployed API image | `aria-s62-rc:20261013` (local ID `sha256:b142980c…`) |
| Previous service configuration reference | the `E:\ERP` compose service `api` as committed (`build:` → local tag) |
| Previous secret references | `/run/secrets/{JWT_*,MINIO_ROOT_*)` (references only; values untouched) |
| Service-level rollback command | re-point the `api` service to `aria-s62-rc:20261013` and restart **only** `aria-erp-api` |
| Readiness checks after rollback | Nest boot, env validation, all datasources connect, correspondence source registration, worker resolution, MinIO reader path |
| Trigger conditions | failed readiness, worker resolution failure, or an authorization regression found by live smoke |
| Migration rollback | the added `deletedAt` is a nullable column the old runtime ignores, so **application rollback does NOT drop the column**; restore from `E:\erp-backups\correspondence_db-pre-p10-20261106-213032.dump` only if a schema fault is proven |
| MinIO rollback | do not delete the reader identity/policy during an app rollback if any process may depend on it |

No rollback was executed (nothing was deployed), so no rollback success is claimed. No destructive
compensation (full DB restore, column drop, bucket wipe) is part of this plan.

---

## K. Non-actions and risks

Explicitly confirmed:

- **Production PostgreSQL writes: NONE.** No migration was applied; no row or schema was changed.
- **Production MinIO policy/identity: NONE.** No user, policy, or bucket was created or changed.
- **Secrets/configuration: NONE.** No secret reference or config value was changed.
- **Registry image publication: NONE.** `NOT_PUBLISHED`; no `docker push` was attempted.
- **Service restart: NONE.** No container was started, stopped, or restarted; all `aria-erp-*` remained
  `Exited`; unrelated retained containers were untouched.
- **Production objects/documents written: NONE.**
- **Historical backfill / purge / SearchDocument bulk update: NONE.**
- **Native PostgreSQL 15 at `:5433`: NOT TOUCHED** (it is a different, unrelated cluster).
- **Unrelated services: NONE changed.**

Residual risks / limitations:

1. Production migration, MinIO identity, secret/config change, publication, and rollout remain blocked
   on `PRODUCTION_CHANGE_AUTHORIZATION = GRANTED` with a real approval reference covering every scoped
   operation.
2. Additionally, **no registry destination is configured** anywhere; the publish step has no target
   until one is supplied.
3. The deployed stack is stopped and its ownership is a **separate, older repository** (`E:\ERP`,
   `master`); whether it is intentionally stopped or no longer the active target is undetermined, so
   it must not be revived without authorization.
4. The target `system_identifier` could not be re-attested live (cluster stopped); the expected value
   `7680696431275933734` is carried from Phase 10 and must be re-confirmed before any migration.
5. The one failing unit test (§E.1) is a pre-existing date time-bomb; it is host-date dependent and not
   a release defect. `format:check` (§E.2) fails only on the CRLF environment mismatch.

---

## L. Final status matrix

| Item | Status | Evidence |
| --- | --- | --- |
| Release source provenance | `PASS` | §C — ancestry + docs-only proof + reproducible build-context hash `2195EB5B…` |
| Phase 10B image verification | `PASS` | §D.1 — full ID `df50c1a0…`, size `1,005,400,551`, metadata match |
| Image worker probes (PDF/DOCX/XLSX) | `PASS` | §D.2 — re-executed in-image, exit 0, exact codes |
| Registry publication | `NOT_RUN` / `NOT_AUTHORIZED` | §D.3 — no registry configured |
| Immutable registry digest | `N/A` | §D.3 — nothing published |
| Fresh production backup | `NOT_RUN` | §F.3 — target stopped; existing backups retained |
| B1 migration | `PREPARED_NOT_APPLIED` | §F — SQL/checksum verified; apply unauthorized |
| B3 MinIO identity | `PREPARED_NOT_PROVISIONED` | §G — policy verified; provisioning unauthorized |
| Secret/config installation | `NOT_RUN` | §G.2 / §K |
| API rollout | `NOT_DEPLOYED` | §H |
| Nine-database readiness | `NOT_RUN` | §I — cluster stopped |
| Correspondence source registration | `NOT_RUN` | §I |
| PDF/DOCX/XLSX runtime (deployed) | `NOT_RUN` | §I (in-image artifact proven) |
| Live smoke tests | `NOT_RUN` | §I |
| Live functional acceptance | `NOT_RUN` | §I |
| Rollback readiness | `PREPARED` | §J |
| Main worktree preservation | `PASS` | §C — `ui-redesign @ bb47450`, 948 dirty / 0 staged |

---

## M. Commit record

This report is added on `release/correspondence-search-10a` with exact-path staging (a single file; no
source or configuration change was required this phase; no credentials, backups, fixtures, or build
contexts were staged).

Report commit: `e8f304ea0d7e87fe6b6ff9af91fed6a0f79cb6e4` (parent `461d7ac`). This follow-up
documentation commit records that hash; it is the branch tip.
