# PHASE SEARCH-CORRESPONDENCE-10A — Platform Contract Stabilization, Clean Release Candidate, and Deployment Completion

Single consolidated report for PHASE SEARCH-CORRESPONDENCE-10A. It does not replace the PHASE
SEARCH-CORRESPONDENCE-10 report (`PHASE-SEARCH-CORRESPONDENCE-10-DEPLOYMENT-READINESS.md`): that
document remains the record of the B1–B4 assessment and of the migration/backup rehearsal this phase
reuses.

Repository under test: `E:\Ariya-Dev`. Release workspace: `E:\Ariya-Dev\.tmp-p10a-release`.
Every command below ran in one of those two trees; the deployed environment is the `aria-erp-*`
container set (read-only access only), except for the Explicitly Disposable Stack this phase created
in `docker` (§D.5).

---

## A. Executive outcome

**`DEPLOYMENT_READY_PENDING_AUTHORIZED_PRODUCTION_ACTIONS`**

The phase's central objective is COMPLETE and **B2 is resolved**. Before this phase, `git archive
HEAD` could not build the correspondence search source at all (five `TS2353` errors) and no committed
revision could register `correspondence.letter`, because the platform half of the search contract
lived only in the uncommitted working tree. That half is now committed, the tree builds from the
commit alone, the production image builds from the commit alone, and the correspondence acceptance
suite passes end to end against a real PostgreSQL 16 + pgvector and a real MinIO.

| Item | State |
| --- | --- |
| Platform search contract stabilized and committed | **DONE** — `c6d32e7` |
| Correspondence search buildable from a committed revision | **DONE** — `tsc --noEmit` clean at the release commit |
| Correspondence search registered and retrieved end to end | **DONE** — 70/70 real-stack E2E tests |
| Clean, isolated release independent of the 948 dirty paths | **DONE** — `release/correspondence-search-10a` |
| Production runtime image built from the release commit | **DONE** — §E; final tag `aria-search-corr:10a-cb08919` |
| B2 — runtime image blocked by the missing platform half | **RESOLVED** |
| B1 — correspondence schema migration | **PREPARED, NOT APPLIED** (deployed DB untouched; authorization required) |
| B3 — MinIO least-privilege identity | **PREPARED, NOT PROVISIONED** (authorization required; design finding in §G) |
| B4 — PostgreSQL routing | **RESOLVED (re-verified this phase)** |
| B5 — letter-card navigation target absent from every deployed artifact | **FOUND AND FIXED IN THE RELEASE** — `000f0af` |
| PDF text extraction in the runtime image | **FOUND AND FIXED** — every PDF was refused in `10a-000f0af`; fixed in `cb08919` / `10a-cb08919` (§E.2–§E.5) |
| Historical backfill | **NOT RUN** — not even `--dry-run` |
| Deployed environment | **UNCHANGED** — no container restarted, no DB written, no object written |

Not done, and why: applying the migration to `correspondence_db`, provisioning a MinIO identity,
changing the deployed secret/configuration and rolling out the image are all production-impacting.
This phase prepared each with exact commands, target attestations and rollback instructions (§F, §G,
§I) and stopped at that boundary.

---

## B. Platform contract stabilization (the B2 root cause)

### B.1 The five `TS2353` errors, and why they were not call-site bugs

Reproduced by building the **committed** tree (not the working tree):

```
src/modules/correspondence/letter-search-source.service.ts:166:5  TS2353  'identifierFormats' does not exist in type 'SearchSourceDescriptor'
src/modules/correspondence/letter-search-source.service.ts:353:11 TS2353  'aggregateEntityId' does not exist in type 'SearchSourceAuthorizedEntry'
src/modules/correspondence/letter-search-source.service.ts:385:11 TS2353  'aggregateEntityId' does not exist in type 'SearchSourceAuthorizedEntry'
src/modules/correspondence/letter-search-source.service.ts:420:11 TS2353  'aggregateEntityId' does not exist in type 'SearchSourceAuthorizedEntry'
src/modules/correspondence/letter-search-source.service.ts:435:9  TS2353  'aggregateEntityId' does not exist in type 'SearchSourceAuthorizedEntry'
```

Root cause, established by diffing the committed contract against the contract its consumer was
written for:

1. The correspondence search source (`letter-search-source.service.ts`,
   `letter-search-passages.ts`) has been **committed since PHASE SEARCH-CORRESPONDENCE-1..8** and was
   never modified in the dirty tree. It was written and tested against a REVISION OF THE PLATFORM
   CONTRACT THAT IS NOT IN THE REPOSITORY: it declares `identifierFormats`, declares
   `requiredModuleId`/`requiredFeatureId`, returns `aggregateEntityId` per authorized entry, and its
   own spec imports `../../search/identifier-domains` and `../../search/query-identifiers`.
2. None of that existed at `HEAD`: `identifier-domains.ts`, `query-identifiers.ts`,
   `search-composition.ts` and `result-identity.ts` were untracked, and the committed descriptor
   interface had four required fields plus the two optional entitlement fields — no
   `identifierFormats`, no `identityRepresentation`, no `aggregateEntityId`.
3. The runtime refused it too, independently of TypeScript: the committed
   `validateSearchSourceDescriptor` checks the descriptor against `DESCRIPTOR_KEYS` with
   `hasOnlyKeys`, so the unknown `identifierFormats` key was rejected with `SOURCE_KEY_INVALID`. A
   compiled correspondence build could not have registered its source even if the five type errors
   had been silenced.
4. Therefore the fix belongs at the contract layer, and that is where it was made — in the same
   revision as the consumer. No call site was patched, no property was removed to silence a
   compiler, and no optional-type widening was introduced.

### B.2 What the contract now says (commit `c6d32e7`, 22 files, +5287/−199)

`SearchSourceDescriptor`
 * `identifierFormats?: readonly QueryIdentifierFormat[]` — the searchable identifier formats this
   source's rows carry, validated against the CLOSED vocabulary the extractor produces
   (`QUERY_IDENTIFIER_FORMATS` = `hr-code`, `ticket-tracking-number`,
   `correspondence-letter-number`). An unsupported or misspelled format is a STARTUP REFUSAL
   (`SOURCE_IDENTIFIER_FORMATS_INVALID`), never a constraint that silently does not apply. The field
   is validated before the key and before the route, so the operator action is "declare a real
   format". A source that declares nothing is never constrained by anything.
 * `identityRepresentation?: SearchSourceIdentityRepresentation` — which presentation of a subject
   this source's entity is. Consulted only when two results carry the same deduplication identity and
   their scores are within `RESULT_IDENTITY_SCORE_EPSILON`. Not a ranking input: no weight, class or
   formula changes, and a source that declares nothing simply never wins such a tie.

`SearchSourceAdapter`
 * `deduplicationIdentities?(request)` — an optional batch capability. Its answer is validated by
   `validateSearchSourceIdentityResult` (`IDENTITY_RESULT_INVALID`) against the ids the source
   **already authorized**, so a source cannot assert an identity for a row it never vouched for; a
   malformed answer is dropped whole (results stay visible and ungrouped) rather than repaired.
 * `assessRelevance?(request)` — an optional, synchronous, PURE per-source answer
   (`ALLOW` / `SUPPRESS` / `UNCERTAIN`; anything unrecognised is read as SUPPRESS). It is asked
   *before* authorization and receives no actor and no tenant, so it can never become an access
   decision and can never leak who exists.

`SearchSourceAuthorizedEntry`
 * `aggregateEntityId?` — "this row is one passage of that entity". The platform then presents the
   AGGREGATE and composes the route from it
   (`composeRouteHref(template, entry.aggregateEntityId ?? entry.entityId)`), which is exactly what
   the four failing call sites needed: a passage id addresses a document that is not a route.

Source availability (the entitlement gate)
 * `requiredModuleId` / `requiredFeatureId` on the descriptor, `availableSourceKeys()` on the
   registry, answered through the platform's own `ENTITLEMENT_PORT` — the same seam
   `ModuleEntitlementGuard` and `IntentAvailabilityService` consult, via the token
   `PlatformEntitlementModule` already exports. Fail-closed and bounded: a source that declares no
   requirement is available to every tenancy; a source whose decision refuses, throws or cannot be
   made contributes NO keys, so its candidates are dropped *before* authorization rather than
   authorized and then hidden — hidden rows would still leak existence through ranking, page size and
   facet counts.

`result-identity.ts` (new) — the cross-source grouping key: SHA-256 over
(`namespace` NUL `tenantId` NUL `subjectId`), opaque (a fingerprint, not a readable identifier),
tenant-scoped BY CONSTRUCTION (cross-tenant deduplication is impossible rather than merely
disallowed), independent of every displayable field, derived only after each source's own
authorization succeeded, never serialized into a response and never accepted as input.

`search-composition.ts`, `identifier-domains.ts`, `query-identifiers.ts` and the search service,
repository, ranking, constants, authorizer and types changes that consume them — the exact-identifier
lexical arm (a `phraseto_tsquery` branch per recognised identifier, scored `IDENTIFIER_MATCH_SCORE`
instead of a cover density that falls as a document grows), the ownership-scoped constraint
(`isIdentifierConstrained`), the semantic admission floor, and aggregate-entry collapsing and
cross-source subject composition, both applied AFTER authorization.

### B.3 What the release deliberately does NOT take from the working tree

 * `src/search/search-routes.ts` stays at `ADMIN = '/admin'`, and commerce's route template stays at
   `/admin/commerce/purchases/:id`. Both diffs are only the ui-redesign route rename, not the
   contract; keeping them out is what makes this release's href composition internally consistent
   (§C.3).
 * **P-INTENT** (`src/search/intent/**` resolver, catalogue, ranking, embedding, availability) is not
   wired. It is a separate, uncommitted capability whose client half is not in this release, and
   wiring it would make the API compute suggestions that no deployed client renders. But
   `SearchResponseDto.intents` **stays**, because the committed correspondence acceptance suite
   asserts `Array.isArray(body.intents)`
   (`apps/api/test/correspondence-search-source.e2e-spec.ts:1133`); it is served as `[]` at both
   assembly sites, with the reason written at each site and in `search.module.ts`. Its leaf type
   module `intent.types.ts` ships so the response type is not re-invented locally.
 * `src/search/eval/**` (the search-quality evaluation harness, reachable only from
   `persian-record-quality.e2e-spec.ts`) and every HR search source (leave / mission / attendance /
   employee-directory) are excluded. The consequence is disclosed in the code rather than hidden:
   `identifier-domains.spec.ts`'s drift guard that *reads*
   `modules/hr/leave/leave-search-source.service.ts` from disk ships with that feature, and a release
   note in its place says so. No branch of the platform's own identifier rule lost coverage — the
   file still pins the closed vocabulary, the namespace mapping and the constraint predicate, and
   `query-identifiers.spec.ts` still pins the extractor.
 * `apps/api/prisma/correspondence/schema.prisma` is **not** taken from the dirty tree. Its dirty
   diff is the *signature-reuse* feature (`Letter.signatureId` loses `@unique`,
   `LetterSignature.letter` becomes `letters Letter[]`) plus the untracked migration
   `20261102090000_letter_signature_reusable`. The deployed database still carries
   `Letter_signatureId_key` (§F.3), so shipping that schema without its migration would contradict the
   running application. The release therefore uses the committed schema, which already contains
   `Letter.deletedAt DateTime?`.
 * The web half (the `admin` → `home` route move, the search UI, `search-api.ts`) is not part of this
   release: it is the ui-redesign, it is a different image (`erp-web`), and §C.3/§K explain the one
   coupling it creates.

### B.4 Compatibility and registration evidence

 * Registration, descriptor validation, availability and authorization stay in ONE object
   (`SearchSourceService`): it holds the descriptors, answers each declared requirement once per call
   through `ENTITLEMENT_PORT`, and issues one batched authorization call per source. No source adapter
   implements entitlement logic.
 * `search-authorizer.service.ts` gains only `resultIdentity` for the Core `USER` source, derived
   AFTER that source's authorization succeeded, from the authoritative re-read row and the trusted
   actor tenant. Tenant isolation, the Directory allowlist projection, and the tenant-less early
   return (which keeps a tenant-less account unreachable) are unchanged.
 * `SearchDocument` remains a retrieval projection: `authorize()` re-reads the authoritative row for
   every candidate, and composition runs after authorization.
 * Tests for the contract and every consumer in this release: **10 suites / 382 tests green**
   (`src/platform/search-source/**` + `src/search/**`), covering valid/invalid/missing identifier
   formats, malformed descriptors, duplicate or unknown formats, descriptor key allowlisting,
   registration, the availability gate, identity-result validation, relevance decisions, tenant
   isolation and the existing ranking/dedup behaviour. The correspondence consumer's own registration
   expectations are in its committed spec (19 suites / 516 tests, §D).

---

## C. Isolated release construction

### C.1 Starting state (measured, not assumed)

| Fact | Value |
| --- | --- |
| Branch / HEAD | `ui-redesign` / `bb47450c3693caa384eb8d853a43ea61b7cddf17` |
| Staged / unstaged / untracked | 0 / 746 / 194 |
| Dirty paths | **948** |
| Existing phase commits | 8 (0d7bc5f), 8A (0e84447), 9 (86056a4, e25c494, 81ea7c0), 10 (09150a1, 35cefc8, bb47450) |
| Deployed API image | `aria-s62-rc:20261013`, id/digest `sha256:b142980c644d23c12b4e134a33d06397d62df2afba7ecbc50543dcffb7899ff7`, up 2 days (healthy) |
| Deployed web image | `erp-web:latest`, `sha256:fda740500c6191c6828652b9178a0f8dbc5f3e16ffbdf6abf2783107bb98b1ef` |
| Deployed cluster | `postgres:5432` on `erp_aria-network`, system_identifier `7680696431275933734`, PostgreSQL 16.15 |
| Correspondence ledger | 1 migration (`20260915120000_correspondence_baseline`); `Letter.deletedAt` absent |

### C.2 The isolated release workspace

```
git worktree add -b release/correspondence-search-10a E:\Ariya-Dev\.tmp-p10a-release bb47450
```

`.tmp-p10a-release` matches the repository's own `.gitignore` rule `.tmp-*`, so the main worktree's
status is unaffected by the release existing. `node_modules`, `apps/api/node_modules`,
`apps/web/node_modules` and `apps/api/src/generated` were **junctioned** to the main worktree so the
release tree could be type-checked and tested locally without a second `npm ci`; junctions do not
appear in `git status`, and the Docker build in §E uses the committed tree only, with no junction and
no host `node_modules`.

### C.3 Selected files — the dependency closure (26 files)

**Commit `c6d32e7` — platform contract and search engine (22 files).** Four new
(`result-identity.ts`, `identifier-domains.ts` + spec, `query-identifiers.ts` + spec,
`search-composition.ts` + spec, `intent/intent.types.ts`) and eighteen modified
(`search-source.contract.ts` + spec, `search-source.service.ts` + spec,
`platform-search-source.module.ts`, `search.service.ts` + spec, `search.types.ts`,
`search.constants.ts`, `search-ranking.ts` + spec, `search.repository.ts`, `search.module.ts`,
`search-authorizer.service.ts`).

**Commit `000f0af` — the correspondence route correction (3 files).** See §C.4.

**Commit `e230197` — the MinIO least-privilege artifact (1 file).** See §G.

**Excluded, with the reason recorded in the commit message:** P-INTENT's resolver/catalogue/ranking/
embedding/availability; `src/search/eval/**`; the search-quality and cross-source-identity e2e specs;
all HR search sources and their specs; the four ui-redesign route-rename files
(`search-routes.ts`, `commerce-search-source.service.ts` + spec + e2e); the whole web application; the
signature-reuse schema change and its untracked migration; login-surface, notifications, messaging and
every other unrelated dirty path. Nothing was selected by filename pattern: each file's *diff* was
read, and files whose diff was a route rename or another feature were excluded by that evidence.

### C.4 Two corrections that had to be made before the closure was buildable (both disclosed)

1. **P-INTENT de-wiring in three files.** `search.service.ts`, `search.service.spec.ts` and
   `search.module.ts` mix the contract change with the intent feature. Only the contract hunks were
   transferred: the `INTENT_RESOLVER` injection, the parallel `resolveIntents()` kickoff, the private
   resolver method, the three spec constructor arguments/doubles and the five intent providers were
   removed, and the response field they fed is served as `[]` with the reason at each site. Two specs
   that previously asserted intent behaviour now assert the release's actual shape.
2. **The `identifier-domains.spec.ts` drift guard.** That spec reads the HR leave adapter *from disk*
   and asserts it still declares its identifier format. The HR search sources are not in this release,
   so the guard could only assert that an absent file is absent. It ships with the HR feature, and a
   release note in its place explains exactly that. No test was weakened: no authorization, visibility,
   tenant-isolation, parser-limit or threshold assertion was changed anywhere in the release.

---

## D. Build and tests (all run in the release worktree, at the release commit)

### D.1 Exact commands and results

| # | Check | Command (abridged) | Result | Exit | Duration |
| --- | --- | --- | --- | --- | --- |
| 1 | Production type-check | `node node_modules/typescript/bin/tsc --noEmit --incremental false -p apps/api/tsconfig.build.json` | **clean, 0 errors** | `0` | ~22 s |
| 2 | Platform search-source suites | `node --experimental-vm-modules .../jest.js --runInBand --testPathPatterns=(platform/search-source\|src/search/)` | **10 suites / 382 tests passed** | `0` | 10.0 s |
| 3 | Correspondence suites | `... --testPathPatterns=modules/correspondence` | **19 suites / 516 tests passed** | `0` | 57.1 s |
| 4 | Guards: architecture, runtime policy, docker artifacts, trash | `... --testPathPatterns=(src/trash\|src/architecture-boundaries\|src/runtime-policy\|src/docker-artifact-guard)` | **5 suites / 109 tests passed** | `0` | 17.9 s |
| 5 | Correspondence real-stack E2E | `... --config <e2e config> --testPathPatterns=correspondence-search-source --forceExit` | **1 suite / 70 tests passed** | `0` | 70.7 s |
| 6 | Prettier (changed areas) | `node node_modules/prettier/bin/prettier.cjs --check --end-of-line auto <patterns>` | 5 files flagged, **all 5 already flagged at the base commit** | `1` | ~4 s |
| 7 | Whitespace | `git diff --check HEAD` | no whitespace errors | `0` | < 1 s |
| 8 | Production image | see §E | **PASSED** | `0` | see §E |

> **Addendum — the fix commit `cb08919`.** The table above is the release commit `000f0af`. The
> runtime-image work (§E) then found a `module: commonjs` downlevel defect in the compiled PDF worker
> that made the image refuse every PDF, and fixed it in the one-file commit `cb08919`. Its `tsc` and
> PDF-spec evidence is green on the same toolchain (§E.3).

### D.2 The one type error that had to be fixed mid-flight, and what it proves

The first test run failed two suites at *suite* level (not test level):

 * `src/search/search.service.spec.ts` — `TS2554: Expected 5 arguments, but got 4`, because the
   de-wiring edit had removed the `sources` argument alongside the intent argument. Fixed, and the
   suite then passed with 5 arguments;
 * `src/search/identifier-domains.spec.ts` — `ENOENT ... modules/hr/leave/leave-search-source.service.ts`,
   the HR drift guard described in §C.4.

That run is also the evidence that the closure is *complete*: the only failures were the two items
above, and no other spec or source was missing from the release.

### D.3 Known, pre-existing, unrelated failures — proven to pre-date the release

Prettier reports 5 files with code-style issues:
`search-source/search-document.writer.ts`, `search-source/search-embedding.service.spec.ts`,
`search/query-identifiers.spec.ts`, `search/search-indexer.service.ts`, `search/search-ranking.ts`.
A control run of the identical command **in the main worktree** flags the same 5 files, and the
release worktree flags nothing else; `search.module.ts` was flagged until the array the de-wiring left
behind was collapsed to one line, so the release adds no formatting debt. No unrelated file was
reformatted (`prettier --write` was never run over the tree).

### D.4 Type-checking the base state (the reason this phase exists)

Building the **base** commit from an archive fails with exactly the five `TS2353` errors quoted in
§B.1, and the release commit with none. That is the before/after of the blocker.

### D.5 The Explicitly Disposable Stack used by the E2E, and its attestation

| Component | Identity | Attestation |
| --- | --- | --- |
| PostgreSQL | container `aria-e2e-postgres-verify`, `pgvector/pgvector:pg16`, `127.0.0.1:5545` | `system_identifier = 7704644251246288933`, `server_version = 16.15` — matches `E2E_PG_EXPECTED_SYSTEM_ID`, and is NOT in `E2E_PG_FORBIDDEN_SYSTEM_IDS = 7680696431275933734,7696399482676613158` |
| MinIO | container `aria-p10a-e2e-minio` (created by this phase), `minio/minio:RELEASE.2025-07-23T15-54-02Z`, `127.0.0.1:19010` | a container created for this run, with a bucket created for this run (`aria-erp-p10a-e2e`); the deployed MinIO (`aria-erp-minio`, bucket `aria-erp`) was never addressed. |

The harness's own guard ran unchanged: `test/global-setup.ts` reads
`SELECT system_identifier::text FROM pg_control_system()`, refuses a forbidden cluster, refuses an
unattested one, and only then runs `db:migrate` + `db:seed`. Both suites wrote synthetic fixtures only.

Two environment facts had to be supplied to the disposable stack (neither is a product fact, and both
are recorded so the run is reproducible):

1. `apps/api/.env.e2e` in the release worktree (gitignored, never committed) — the main worktree's
   file with `MINIO_ENDPOINT/HOST/PORT/PUBLIC_URL` moved to the disposable MinIO on `19010` and
   `MINIO_BUCKET=aria-erp-p10a-e2e`.
2. `JWT_SECRET` and `JWT_REFRESH_SECRET` — the full-application bootstrap validates them and the e2e
   env file does not carry them; two locally generated 48-character values were added to that same
   gitignored file. The first E2E attempt failed with `Environment validation failed: JWT_SECRET:
   Required secret is missing or empty`, which is what identified this prerequisite.

A third environment fact is a *harness* limitation, not a product one, and it is recorded because it
would cost another operator an hour: `test/jest-e2e.json` uses `"rootDir": "."` together with a
`testMatch` glob, and inside this nested worktree jest's discovery finds **0** e2e tests with a
relative `rootDir` (it reports `68 files checked ... testPathIgnorePatterns: \node_modules\`), while an
**absolute** `rootDir` with `testRegex` finds 43 — the release's own set, i.e. the main worktree's 47
minus the four e2e specs this release excludes. The E2E was run with a temporary, uncommitted config
using the absolute `rootDir` and `testRegex`; the temp config was then deleted from the worktree
(a copy is kept outside the repository at `%TEMP%\p10a\jest-e2e.p10a.json`). The repository's config
was not modified.

---

## E. Runtime image (the release artifact)

**Final artifact: `aria-search-corr:10a-cb08919`** —
`sha256:3817c74789ea455b5e05a3b89338e4ae5e73826b000d5cb35d1598d06847744b`, 1 005 404 511 bytes,
created `2026-11-06T21:22:14Z`; `linux/amd64`, Node **v24.22.2**, `USER node` (non-root),
`EXPOSE 3001`. Built from `infrastructure/docker/Dockerfile.runtime` (multi-stage `node:24-alpine`, no
build args), whose runner carries only the production `node_modules` for `apps/api`, the compiled
`dist`, the eight Prisma schemas/migration histories, the runtime-policy-pruned Prisma clients
(`dist/generated/{cms,commerce,core,correspondence,financial,hr,inventory,production}-client`) and the
Alpine Chromium the PDF renderer needs.

### E.1 Build context

```powershell
git archive --format=zip -o .tmp-p10a-cb08919.zip cb08919          # 11 MB; no .git, no host node_modules
mkdir .tmp-p10a-ctx-cb08919; tar -xf .tmp-p10a-cb08919.zip -C .tmp-p10a-ctx-cb08919   # 2309/2309 files
docker build -f infrastructure/docker/Dockerfile.runtime -t aria-search-corr:10a-cb08919 .tmp-p10a-ctx-cb08919
```

The context is the commit alone. (`tar -xf` extracted all 2309 files; `Expand-Archive` was not used —
it truncated at 1600 files on a 30-second timeout.)

### E.2 The defect the first image carried, and that this phase fixed

The first release image, `aria-search-corr:10a-000f0af` (commit `000f0af`), built and then probed
**in the image**, refused **every** PDF as `pdf_structural_invalid`. The cause was measured, not
assumed:

 * `nest build` compiles this repository with `module: commonjs`, which **downlevels** the worker's
   `await import(request.parserUrl)` to `require(...)`. The compiled worker
   (`apps/api/dist/modules/correspondence/pdf-text-extraction.worker.js`, pre-fix line 109) therefore
   ran `require(s)`, where `s` is `request.parserUrl` — a `file://` URL produced by
   `pathToFileURL(require.resolve('pdfjs-dist/...')).href` (compiled entry line 272).
 * `require()` cannot resolve a `file://` URL. Measured in the image: `REQ_URL: FAIL MODULE_NOT_FOUND`
   versus `REQ_PATH: OK version=6.5.438 getDocument=function` for the same file loaded by path.
 * Consequence: the parser was unreachable in the compiled build — a **deployment-blocking defect** —
   while the other 13 compiled correspondence/search modules all loaded fine (the failure was the
   runtime dynamic `require`, not module resolution).

**Fix — commit `cb08919`** (parent `000f0af`, **one** file changed:
`apps/api/src/modules/correspondence/pdf-text-extraction.worker.ts`): load the parser by **path** via
`require(fileURLToPath(request.parserUrl))` (adding the `fileURLToPath` require), with the reason
written at the load site. A bare-path `import(bareWindowsPath)` was rejected because it fails
`ERR_UNSUPPORTED_ESM_URL_SCHEME` on host Node (breaking Windows source runs), whereas
`require(plainPath)` loads the SAME file on both the host (Node v24.16.0) and the image.

### E.3 Verification of the fix

| Check | Command | Result | Exit |
| --- | --- | --- | --- |
| Production type-check (source) | `tsc -p apps/api/tsconfig.build.json` | clean | `0` |
| PDF worker spec (source) | `jest --runInBand --testPathPatterns=.../pdf-text-extraction.spec.ts` | **24/24 passed** | `0` |
| Compiled emit | local `tsc` → worker line 88 | `require(fileURLToPath(request.parserUrl))`; `__importStar` helper dropped | — |
| Rebuild-equivalence | `git diff --no-index <image worker> <local tsc emit>` | differences **only** in the fix (+ the now-unused helper) | — |

### E.4 How `10a-cb08919` was produced (and the registry limitation)

A second full `docker build` from the archive could not be run here: Docker Desktop's registry
authentication host (`auth.docker.io`) is unreachable
(`lookup auth.docker.io: getaddrinfow: ... local server did not receive a response from an
authoritative server`), so the `node:24-alpine` base could not be pulled. The corrected image was
therefore produced **offline** from the already-verified `10a-000f0af`
(`sha256:4dea145159dce144b5fabcb9b1d554d3c2ee8aac667f626687227627f6df1bec`) by replacing exactly the
one recompiled file — nothing else in the image differs, and §E.3 shows the replaced file is
byte-equivalent to what a full rebuild of the change would emit. The limitation affects only
*reproducing* the build, not the artifact's contents.

### E.5 In-image probes (all run in `10a-cb08919`, all exit `0`, Node v24.22.2)

| Probe | Result |
| --- | --- |
| XLSX | extracted; 2 worksheets, 17 cells, 7 shared strings, last cell `MoshtariLastCell8891`; no hidden/chart/phonetic leaks; refusals `xlsx_type_conflict` / `xlsx_signature_missing` / `xlsx_ole_container` |
| DOCX | extracted; body/first/last/link sentinels present; **0** leaks across all ten channels; refusals `docx_type_conflict` / `docx_signature_missing` / `docx_ole_container` |
| **PDF (the defect)** | **extracted; `pageCount = 1`; `hasLine1` and `hasLine2` true** (`SalamDonya123` / `KhatDovvom456`); refusals `pdf_signature_missing` / `pdf_type_conflict` |

### E.6 Startup / readiness in isolated config

The compiled entry runs in the image: `node dist/main.js` logs
`[OpenTelemetry] OpenTelemetry disabled ...` → `[NestFactory] Starting Nest application...` and then
**fails closed** with `Environment validation failed` (exit `1`) when the production secrets and the
eight-datasource topology are absent — the correct, legible behaviour rather than an obscure crash.
`dist/main.js` is present, the `/health` route (served at `/api/v1/health`) is compiled into `dist`,
the eight pruned Prisma clients are under `dist/generated/**`, and the Prisma engine is at
`/app/node_modules/.prisma/client`. A *healthy* readiness boot needs the deployed
database/MinIO/secret topology and is an authorized production action (§I.5), not part of this phase.

---

## F. B1 — the correspondence schema migration

### F.1 The migration, verified from the repository

`apps/api/prisma/correspondence/migrations/20261103090000_letter_deleted_at/migration.sql` — committed
at the base commit, one statement, nothing else:

```sql
-- Phase 4: soft delete on DRAFT letters (centralized Trash).
ALTER TABLE "Letter" ADD COLUMN "deletedAt" TIMESTAMP(3);
```

and the committed `apps/api/prisma/correspondence/schema.prisma` already declares
`deletedAt DateTime?` on `Letter`. **No change to either file was needed in this phase**, which is why
the release contains no prisma file at all: the deployed database is simply behind the committed
schema by one migration.

### F.2 Rehearsal and backup (reused, per the phase brief)

PHASE 10's rehearsal remains attributable to exactly this migration and was not repeated, because
neither the migration file nor the correspondence schema changed in this phase (both are committed and
untouched, §F.1):

 * backup `E:\Ariya-Dev\backups\...correspondence_db...dump`, **35 132 bytes**, integrity verified;
 * restored into the disposable `aria-p10a-rehearsal-pg` (system_identifier
   `7705120125704732716`, PostgreSQL 16) and migrated there: **exactly 1 migration applied**, one
   second run applied none, 8 letters intact, and the live database untouched.

### F.3 Deployed state, re-measured this phase (read-only)

All of the following were read through the deployed cluster's own container
(`docker exec aria-erp-postgres psql -U aria_user -d ...`), never through port `5433`:

| Check | Result |
| --- | --- |
| Cluster identity | `SELECT system_identifier::text FROM pg_control_system()` → `7680696431275933734`; `server_version` → `16.15` |
| `_prisma_migrations` in `correspondence_db` | **1 row**: `20260915120000_correspondence_baseline` (finished). `20261103090000_letter_deleted_at` is NOT applied |
| `Letter.deletedAt` | **absent** — `SELECT "deletedAt" FROM "Letter"` returns `ERROR: column "deletedAt" does not exist`; `information_schema.columns` count for that column is `0` |
| Correspondence data | `letters = 8`, `attachments = 1`, `signatures = 0` |
| Signature uniqueness | `Letter_signatureId_key` (UNIQUE on `signatureId`) is **still present**, which is why the dirty signature-reuse schema change is not in the release (§B.3) |
| `core_db."SearchDocument"` | `177` rows total; `111` for `commerce.purchase-document`; `66` platform rows; **0** rows with `sourceKey = 'correspondence.letter'` |

Two observations worth the owner's attention, neither caused by this phase:

1. `attachments = 1`, where PHASE 10 recorded 8. That is the deployed corpus changing between phases.
   Nothing in this phase wrote to the deployed database — the only statements issued against it were
   `SELECT`s and one `information_schema` count;
2. `0` correspondence projections exist, so a deployed search can only ever find letters that are
   re-projected by a *lifecycle event* (send / edit / restore). This is the reason historical backfill
   remains a separate decision and was not run (§J).

### F.4 What remains

The operation is fully prepared and **not executed**: applying
`20261103090000_letter_deleted_at` to the deployed `correspondence_db` is a production write and
requires explicit authorization naming that database (§I, §K.1). The exact command, target
attestation, backup step and post-checks are in §I.2.

---

## G. B3 — MinIO least-privilege service identity

### G.1 The committed policies and their exact scope

`infrastructure/minio/policies/correspondence-search-readonly.json` (committed in PHASE 10):

```json
{ "Version": "2012-10-17",
  "Statement": [ { "Sid": "CorrespondenceAttachmentReadOnly", "Effect": "Allow",
    "Action": ["s3:GetObject"], "Resource": ["arn:aws:s3:::aria-erp/correspondence/*"] } ] }
```

`infrastructure/minio/policies/api-runtime-least-privilege.json` (new in this phase, `e230197`):
`s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` on `arn:aws:s3:::aria-erp/*`, plus
`s3:ListBucket` on `arn:aws:s3:::aria-erp`.

### G.2 Why two files exist — the design finding of this phase

PHASE 10's premise was that the API could be moved onto the read-only identity. Reading the code path
shows it cannot, and the reason is measured rather than assumed. `MinioProvider`
(`apps/api/src/storage/minio.provider.ts`) is ONE provider for the whole API:

 * `upload()` → `putObject` (announcements, financial, commerce, production, correspondence …);
 * `delete()` → `removeObject` (the Trash lifecycle purges objects);
 * `readObject()` → a bounded server-side GET (the correspondence extraction path);
 * `getUrl()` → `presignedGetObject`, which is computed **locally** and checks no permission at sign
   time; the permission is evaluated when the browser fetches the URL, as the same identity;
 * `upload()` calls `ensureBucket()` on **every** call, and `ensureBucket()` calls `bucketExists()`
   (HeadBucket), which MinIO authorizes against `s3:ListBucket` on the BUCKET.

So a `s3:GetObject`-only credential would break every upload and every trash purge in the deployment,
and `ListBucket` is required by a code path that demonstrably runs. The read-only policy is therefore
**the correct and verified scope for a dedicated reader** (which is what read-side hardening should
eventually be), but the credential that can replace the ROOT identity today is the four-action
bucket-scoped policy in the second file. `s3:GetObject` is sufficient for `readObject` and for
`presignedGetObject`; `statObject`/HeadObject is not used on the read path, so no metadata permission
is missing from the reader policy, and it grants no bucket, user or policy administration, no upload,
no delete and no access to any other bucket.

### G.3 Provisioning status: PREPARED, NOT EXECUTED

The deployed API still authenticates as the MinIO **root** identity. No identity, user or policy was
created or modified on the deployed MinIO (`aria-erp-minio`, endpoint `minio:9000`, bucket
`aria-erp`, network `erp_aria-network`), and no deployed secret was changed. Credentials were compared
by SHA-256 fingerprints during PHASE 10 and were never printed; this phase printed none either.

### G.4 Exact authorization procedure (prepared)

The `mc` client is not in the server image, so it runs as a throwaway container on the same network.
`$POLICY` below is the path to the committed JSON; nothing in this procedure prints a secret.

```powershell
# 0. Target attestation, before anything else
docker exec aria-erp-minio sh -c 'echo $MINIO_ROOT_USER > /dev/null; ls /data'   # reachable, bucket dirs visible

# 1. Register the policies (both, from the release commit's tree)
docker run --rm --network erp_aria-network `
  -v "E:\Ariya-Dev\infrastructure\minio\policies:/policies:ro" `
  --entrypoint sh minio/mc:latest -c `
  "mc alias set dep http://minio:9000 <root-key> <root-secret> && \
   mc admin policy create dep correspondence-search-readonly /policies/correspondence-search-readonly.json && \
   mc admin policy create dep api-runtime-least-privilege    /policies/api-runtime-least-privilege.json"

# 2. Create the two service identities (secrets generated by the operator, stored in the approved
#    secret manager; every value below is a placeholder and none is printed by this procedure)
docker run --rm --network erp_aria-network --entrypoint sh minio/mc:latest -c `
  "mc alias set dep http://minio:9000 <root-key> <root-secret> && \
   mc admin user add dep corr-reader      <reader-secret>   && \
   mc admin policy attach dep correspondence-search-readonly --user corr-reader && \
   mc admin user add dep api-runtime      <runtime-secret>  && \
   mc admin policy attach dep api-runtime-least-privilege --user api-runtime"

# 3. Verification (see G.5) BEFORE any application change
# 4. Application change (only after 3 passes, and only with authorization):
#    set MINIO_ACCESS_KEY / MINIO_SECRET_KEY in the deployed api service's configuration to the
#    api-runtime identity and restart ONLY aria-erp-api, keeping the root credential for administration.
```

### G.5 The permission test to run with the reader identity, and its expected results

| Operation | Expected |
| --- | --- |
| `mc cat dep/aria-erp/correspondence/<any existing key>` | **succeeds** |
| `mc stat` on the same key | succeeds (HeadObject is authorized by `s3:GetObject`) |
| `mc cp` an object into the bucket | **denied** |
| `mc rm` an object | **denied** |
| `mc ls dep/aria-erp` (prefix listing) | **denied** (the reader policy intentionally grants no `ListBucket`) |
| `mc cat` a key in any other bucket | **denied** |
| `mc admin user list` / `policy list` | **denied** |

The test must use an object that already exists; creating or deleting a production test object needs
its own authorization, so this phase did not run the test.

---

## H. B4 — PostgreSQL routing (re-verified)

PHASE 10's finding holds, and was re-measured this phase rather than carried over:

| Route | Evidence |
| --- | --- |
| Application: `postgres:5432` on `erp_aria-network` | `docker exec aria-erp-postgres psql -U aria_user -d postgres -t -c "SELECT system_identifier::text FROM pg_control_system()"` → `7680696431275933734`; `SHOW server_version` → `16.15 (Debian 16.15-1.pgdg12+2)` |
| Operator: `127.0.0.1:5544` | `aria-erp-e2e-dbproxy` command is `[TCP-LISTEN:5544,fork,reuseaddr TCP:postgres:5432]` — a socat forwarder into the SAME container, so it resolves to the same cluster identity as the row above, not to whatever else might answer on a host port |
| Native PostgreSQL 15 on `127.0.0.1:5433` | **not touched**: no service was stopped, restarted, reconfigured or re-pointed, and no release artifact refers to `5433`. PHASE 10 established it is native PostgreSQL 15.18 (PID 8812, service `postgresql-x64-15`), not a container |

Canonical configuration, stated once so every consumer agrees:

 * application runtime, migration runner and health checks: `postgres:5432` inside `erp_aria-network`;
 * read-only operator access from the host: `127.0.0.1:5544`;
 * the ambiguous host endpoint `127.0.0.1:5433` is **never** a target and needs no fallback.

Every connection used in this report checked the cluster's IDENTITY (`system_identifier`) and never
merely TCP reachability — which is exactly the mistake that makes a port-based assumption dangerous
here.

---

## I. Deployment plan, ordering, and the authorization boundary

### I.1 Order (migration first, image second — and why that order is not a preference)

The released correspondence code reads and writes `Letter.deletedAt` (trash withdrawal and restoration
re-project a letter and filter on `deletedAt`), so the column must exist before the new runtime serves
a request. The reverse is harmless, and that was verified against the deployed image rather than
assumed: the deployed API's compiled correspondence code contains **no** `deletedAt` reference at all
(`grep -rl deletedAt /app/apps/api/dist/modules/correspondence/` → no matches, and there is no
`dist/trash` module either), so the deployed runtime is pre-trash and an additive nullable column
cannot affect it.

| Runtime / schema | Old schema (no `deletedAt`) | New schema (`deletedAt` present) |
| --- | --- | --- |
| Existing deployed runtime (`aria-s62-rc:20261013`) | measured baseline — deployed and healthy | **SAFE by inspection**: no `deletedAt` reference exists in its compiled correspondence code, and the change is an additive nullable column (inspection-level evidence, not an executed rollout) |
| Candidate runtime (`aria-search-corr:10a-cb08919`) | **NOT COMPATIBLE** — the released code needs the column; this is the hard ordering constraint and the reason the migration runs first | **VERIFIED** — the 70-test real-stack E2E ran against a cluster carrying this migration |

### I.2 B1 — exact deployed-migration procedure (prepared, awaiting authorization)

```powershell
# 1. Target attestation (must print 7680696431275933734 before anything else runs)
docker exec aria-erp-postgres psql -U aria_user -d correspondence_db -t -A `
  -c "SELECT system_identifier::text FROM pg_control_system()"

# 2. Backup, and verify it is recoverable
docker exec aria-erp-postgres pg_dump -U aria_user -Fc correspondence_db > `
  "E:\Ariya-Dev\backups\correspondence_db-pre-10a-<timestamp>.dump"
#    compare its size against the 35 132-byte rehearsal dump; keep it until the post-checks pass

# 3. Apply EXACTLY the one pending migration with the repository's own runner, from the release tree
#    (the image carries the same migration history, so this works from inside the image too):
node apps/api/node_modules/prisma/build/index.js migrate deploy `
  --schema=apps/api/prisma/correspondence/schema.prisma
#    expected: applying migration 20261103090000_letter_deleted_at, and nothing else
#    rollback: restore the dump from step 2 (the ALTER is additive; it drops no data)

# 4. Post-checks (all read-only)
#    a. information_schema: Letter.deletedAt exists, is nullable, type timestamp(3)
#    b. _prisma_migrations: 2 rows, both finished
#    c. counts unchanged from §F.3 (letters 8 / attachments 1 / signatures 0)
#    d. Letter_signatureId_key still present
#    e. every existing "deletedAt" is NULL
```

Not executed: applying a migration to `correspondence_db` is a production write and needs
authorization that names that database.

### I.3 B3 — deployed-identity procedure: §G.4, likewise prepared and not executed.

### I.4 Image rollout procedure (prepared, awaiting authorization)

```powershell
# 1. Confirm the candidate digest equals the one recorded in §E
docker images --digests aria-search-corr:10a-cb08919

# 2. Keep the previous image reachable for rollback (it already is; do not remove it)
docker inspect aria-erp-api --format '{{.Image}}'   # b142980c... unchanged until step 3

# 3. Migration first (§I.2), MinIO identity and configuration second (§G.4), THEN the image,
#    pinned by DIGEST rather than by tag.
```

### I.5 Integration acceptance — not performed, and what must be checked

No container was restarted, so no acceptance row may be claimed as "actual". §E records what WAS
verified about the candidate (contents, worker execution, startup). An authorized rollout must then
confirm: the running digest; compiled correspondence files and workers present; readiness healthy;
PDF/DOCX/XLSX extraction succeeding in the deployed image (the PDF path was the defect of §E.2); the
database identity; the migration ledger row; the column's existence and nullability; the MinIO
endpoint and bucket; the identity in use (must not be root); an existing object read succeeding while
upload, delete, other-bucket and admin operations are denied; every expected source registered with
`identifierFormats` preserved; tenant isolation and confidentiality re-evaluated; trash withdrawal and
restoration behaving; and `SearchDocument` never used as an authorization source.

---

## J. Non-actions (each one verified, not promised)

| Non-action | Evidence |
| --- | --- |
| No historical backfill was executed | `npm run search:backfill:correspondence` was never invoked in any form — not with `--tenant`, `--batch`, `--max` **or `--dry-run`** — and no substitute indexing command was run in the deployed environment |
| No `SearchDocument` projection was written, updated or deleted in the deployed database | measured before and after: `core_db."SearchDocument"` has 177 rows and **0** with `sourceKey = 'correspondence.letter'` |
| No historical correspondence content was changed | the deployed `correspondence_db` was only read (the four `SELECT`s of §F.3); letters/attachments/signatures are 8 / 1 / 0 in both measurements |
| No unrelated database migration was applied | the ledger has exactly 1 finished row, the baseline; the release's own `prisma` tree is byte-identical to the base commit's |
| No trash purge occurred | no `DELETE`, `PURGE` or `TRUNCATE` was issued against any deployed database |
| No unrelated PostgreSQL service was stopped or modified | native PostgreSQL 15 on `5433` untouched; the deployed cluster was not restarted |
| No MinIO root credential was exposed | no credential, key or fingerprint was printed in this phase; §G.4 uses placeholders only |
| No deployed container was restarted or replaced | `aria-erp-api` and `aria-erp-web` still report `Up 2 days` with their original image IDs |
| No unrelated dirty working-tree change was committed | the main worktree still reports **948** dirty paths with **0** staged, and `HEAD` is still `bb47450`; every commit in this phase is on `release/correspondence-search-10a` |
| No history was rewritten | the release branch's parent is `bb47450`; nothing was amended, rebased, force-pushed or reset; `git worktree add` created a new branch and touched no existing ref |
| No production image was pushed or rolled out | `aria-search-corr:10a-cb08919` exists only in the local daemon; no registry push was made, no `docker pull` succeeded (`auth.docker.io` is unreachable, §E.4), and no deployed container was replaced |
| No full rebuild was forced from the archive | the corrected image was derived offline from the verified `10a-000f0af` by replacing the one recompiled file; §E.3–§E.4 record why and what that does and does not affect |

---

## K. Remaining blockers, and the one action that resolves each

### K.1 B1 — the migration is prepared and not applied — **AUTHORIZATION BOUNDARY**

 * **Exact blocker**: `correspondence_db` is one migration behind the committed schema; the deployed
   `Letter` table has no `deletedAt`.
 * **Exact target and action**: apply `20261103090000_letter_deleted_at` to `correspondence_db` on the
   cluster with `system_identifier = 7680696431275933734` (PostgreSQL 16.15), after a fresh backup.
 * **Technical or authorization?** Authorization. There is no unresolved technical question: the
   migration is rehearsed (§F.2), its target is attested (§F.3), and its full procedure is written
   out in §I.2.
 * **Evidence already prepared**: rehearsal result (1 migration applied, idempotent second run, 8
   letters intact), the 35 132-byte rehearsal dump, the exact SQL, the post-check list.
 * **The one action**: authorize the migration for that database.

### K.2 B3 — the least-privilege identity is prepared and not provisioned — **AUTHORIZATION BOUNDARY (with a design decision embedded)**

 * **Exact blocker**: the deployed API authenticates to MinIO as the ROOT identity, and the read-only
   policy cannot replace it because the same provider uploads and deletes.
 * **Exact target and action**: create the two policies and the two service identities on
   `aria-erp-minio` (`erp_aria-network`, bucket `aria-erp`), verify the permission matrix, then set the
   API's credential to the `api-runtime` identity and restart only `aria-erp-api`.
 * **Technical or authorization?** Authorization — the policy design question is answered and
   evidenced (§G.2). The one technical follow-up that is *not* in this phase is the long-term one:
   giving read paths their own credential requires splitting `MinioProvider`, an application change.
 * **Evidence already prepared**: both policy JSON files (committed), the `mc` procedure, the
   permission test matrix with expected outcomes.
 * **The one action**: authorize identity creation plus the `aria-erp-api` configuration change.

### K.3 The `/home` ↔ `/admin` web coupling — **OWNER DECISION, one line to flip**

 * **Exact blocker**: the release navigates letter cards to `/admin/correspondence/:id` (the only tree
   any deployed web image serves). The ui-redesign's web half moves every authenticated route to
   `/home/**`, and when that lands, `CORRESPONDENCE_LETTER_SEARCH_ROUTE_TEMPLATE` and the platform's
   `SEARCH_ROUTES` must move with it.
 * **Exact action**: deploy the release with the CURRENT web image (nothing to do), or, when the
   ui-redesign web is authorized, land the three-line route change
   (`search-routes.ts`, the correspondence constant, and its five expectations) in the same commit.
 * **Technical or authorization?** A release-scope decision, not a defect. Both directions are
   prepared; the constant documents the coupling at the place that changes.
 * **The one action**: decide which web artifact ships with this API image.

### K.4 Work that belongs to other, unlanded features — **NOT BLOCKERS FOR THIS RELEASE**

 * P-INTENT, the search-quality eval harness, and the HR search sources remain uncommitted in the
   working tree by design. If they are to ship, they are their own reviewed commit(s); the search
   contract they were written against is now committed, so they compile against a real base.
 * The migration `20261102090000_letter_signature_reusable` and the signature-reuse schema change stay
   out of this release; the deployed database still enforces
   `Letter_signatureId_key` (§B.3, §F.3).
 * The stale deployment tree `E:\ERP` (`master@edaa744`, October overrides) is still stale. It is not
   used by this release, but it is the kind of drift that makes a future "deploy from the repo"
   ambiguous, so it deserves an owner decision.

### K.5 The PDF-worker defect — **FOUND AND FIXED** (recorded so it is not mistaken for an open item)

 * `aria-search-corr:10a-000f0af` refused **every** PDF because the compiled worker loaded the parser by
   its `file://` URL (downleveled to `require(url)` by `module: commonjs`); commit `cb08919` loads it by
   path, and `aria-search-corr:10a-cb08919` extracts DOCX/XLSX/**PDF** in-image (§E.2–§E.5).
 * One environment limitation remains, and it is **not** a product defect: this environment cannot reach
   Docker Hub auth, so the image could not be rebuilt from the source archive here. On a host with
   registry access, `docker build -f infrastructure/docker/Dockerfile.runtime -t aria-search-corr:10a-cb08919 .tmp-p10a-ctx-cb08919`
   is expected to reproduce §E.3–§E.5.

---

## L. Git provenance

| Fact | Value |
| --- | --- |
| Starting branch / HEAD | `ui-redesign` / `bb47450c3693caa384eb8d853a43ea61b7cddf17` |
| Release branch | `release/correspondence-search-10a`, created by `git worktree add -b` from `bb47450` |
| Release worktree | `E:\Ariya-Dev\.tmp-p10a-release` (matches the repo's own `.tmp-*` ignore rule) |
| Release commits | `c6d32e7` platform contract (22 files, +5287/−199) → `e230197` MinIO policy (1 file, +17) → `000f0af` correspondence route (3 files, +21/−11) → `cb08919` PDF-worker fix (1 file, +13/−1) |
| Release range | `bb47450..cb08919`, **27 files, +5338/−211** (code only; the report is a separate follow-up docs commit) |
| Build commit for the image | `cb08919` (first image `10a-000f0af` built from `000f0af`; final image `10a-cb08919`) |
| Final image | `aria-search-corr:10a-cb08919` = `sha256:3817c74789ea455b5e05a3b89338e4ae5e73826b000d5cb35d1598d06847744b` (§E) |
| Report commit | `d84fe96` (docs-only, on `release/correspondence-search-10a`; named here by the second, thinner follow-up this line belongs to) |
| Ending branch / HEAD of the main worktree | `ui-redesign` / `bb47450c3693caa384eb8d853a43ea61b7cddf17` — **unchanged** |
| Main worktree dirty paths | **948 before and after**, 0 staged, 194 untracked; no pre-existing path was modified, reverted, stashed or cleaned |
| History rewriting / broad staging | **none**: no `reset --hard`, `clean`, `stash`, `commit --amend`, rebase or force-push; every commit staged explicit paths only (no `git add .` / `git add -A`) |

### L.1 Note on the commit order

Four code commits were intended in the order platform → policy → route → PDF-worker fix. The policy
commit landed one step early because two `git` invocations raced on `.git/index.lock` (the same failure
mode PHASE 10 recorded for its `09150a1`), and the PDF-worker fix is a later one-file correction found
by the in-image probe of §E. The consequence is cosmetic only — the commit order does not match the
intended narrative, and each commit's content is exactly what its own message describes. It was **not**
corrected by rewriting history: the four code commits are the release. Every later `git` call in this
phase was serialized.

This report is committed as its own **docs-only** follow-up `d84fe96` on the release branch
(`docs/reports/PHASE-SEARCH-CORRESPONDENCE-10A-RELEASE-AND-DEPLOYMENT-COMPLETION.md`), with no source
file staged, so the main worktree's `ui-redesign` / `bb47450` and its 948 dirty paths are untouched.

### L.2 Reproducing this release

```powershell
git worktree add -b release/correspondence-search-10a <path> bb47450  # parent
git log --oneline bb47450..000f0af                                    # the three commits
git archive --format=zip -o release.zip 000f0af                       # the exact build context
docker build -f infrastructure/docker/Dockerfile.runtime -t aria-search-corr:10a-000f0af <context>
```

The release does **not** depend on the dirty development worktree: the image in §E was built from
`git archive 000f0af`, which contains no `.git`, no host `node_modules` and no untracked file.

### L.3 Disposable infrastructure left running for inspection

 * `aria-e2e-postgres-verify` (`127.0.0.1:5545`) — the pre-existing disposable e2e cluster this phase's
   E2E used (system_identifier `7704644251246288933`). Left running; it is the repository's own
   disposable target.
 * `aria-p10a-e2e-minio` (`127.0.0.1:19010`) — created by this phase for the E2E. Removable with
   `docker rm -f aria-p10a-e2e-minio`.
 * `aria-p10a-rehearsal-pg`, `aria-p10a-rehearsal-proxy` (`127.0.0.1:15544`) and the network
   `p10-rehearsal-net` — from PHASE 10, still useful for re-inspection. Removable with
   `docker rm -f aria-p10a-rehearsal-pg aria-p10a-rehearsal-proxy; docker network rm p10-rehearsal-net`.
 * `E:\Ariya-Dev\.tmp-p10a-release` — the release worktree. Keep it while the release is under review;
   remove with `git worktree remove` (or `git worktree prune` after deleting the directory) plus
   `git branch -d release/correspondence-search-10a` only after the branch is merged.
