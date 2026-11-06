# PHASE SEARCH-CORRESPONDENCE-3A — Production Module Integration & Commit Closeout

**Status: COMPLETE** for the phase's delivery criterion — the committed production `CorrespondenceModule`
now registers `correspondence.letter` through the platform's real source mechanism, and that fact is
verifiable **by reading the commit** rather than the developer's working tree.

Two residual reds remain and are reported precisely in §9/§12. Both are **pre-existing at `aa9e9f6`**
and both are caused by a *different, still-uncommitted, platform-wide feature* (the centralized Trash),
which this phase was explicitly forbidden to commit.

---

## 1. Headline

The attachment-filename / body-text / metadata Search capability for Correspondence was already
implemented and measured. What it lacked was **delivery integration**: the adapter existed as a file no
production module named, so in a real deployment its constructor never ran, `port.register(this)` was
never called, and `GET /search` could not return a letter at all.

That gap is closed by one focused follow-up commit which contains:

| What | File |
| --- | --- |
| Platform seam import (`SEARCH_SOURCE_PORT`, and nothing from `src/search/**`) | `correspondence.module.ts` |
| `LetterSearchSourceService` as a **provider exactly once**, deliberately not exported | `correspondence.module.ts` |
| Optional injection (`@Optional()`) so a composition without the index still boots | `correspondence.service.ts` |
| The two lifecycle helpers (`refreshLetterProjection`, `discardLetterProjection`) | `correspondence.service.ts` |
| Projection push after create / edit / status transition / send | `correspondence.service.ts` |
| Projection withdrawal after the authoritative delete | `correspondence.service.ts` |
| The **shared access predicate** (`correspondence-visibility.ts`) instead of a second copy | `correspondence.service.ts` |
| A Nest-graph registration test (9 assertions) | `letter-search-source-registration.spec.ts` |
| This report | `docs/reports/PHASE-SEARCH-CORRESPONDENCE-3A-MODULE-INTEGRATION.md` |

The attachment half of the lifecycle was **already committed** in `aa9e9f6`
(`correspondence-attachment.service.ts` injects the source optionally and refreshes on upload / withdraws
on detach) — it could not work either, for the same reason: no module constructed the adapter.

## 2. Previous implementation commit

Verified before any edit, with no assumption carried over from the previous report:

```
git branch --show-current     -> ui-redesign
git rev-parse HEAD            -> aa9e9f69a53f684e1400cf2dce81f848d1d2cd9c
git log --oneline -1          -> aa9e9f6 feat(search): index authorized attachment file names for letters
git show --stat aa9e9f6       -> 16 files changed, 6968 insertions(+), 7 deletions(-)
```

* `aa9e9f6` exists, is reachable from `ui-redesign`, and **was HEAD** when the phase began.
* It contains the passage identity, the filename helper, the body-text extractor, the adapter and its
  spec, the backfill CLI, the reconcile script, the visibility module, the attachment-service hooks, the
  46-case E2E suite and the §19 report.
* It was **not** amended, rebased, reset or rewritten. It remains an ancestor of the new commit with the
  same tree and the same message.
* The index was empty at the start (`git diff --cached --stat` printed nothing), so no pre-existing
  staged work had to be preserved or un-staged.

## 3. Root integration gap

Three links were missing, all of them in two files that also carried unrelated work:

1. **No provider.** `correspondence.module.ts` listed neither `LetterSearchSourceService` nor
   `PlatformSearchSourceModule`. Registration in this platform is a *constructor side effect*
   (`this.handle = port.register(this)` inside `LetterSearchSourceService`), so an unlisted provider
   means an unregistered source — silently, because both the attachment service and `CorrespondenceService`
   inject it with `@Optional()`. That is exactly the failure mode `@Optional()` buys: no crash, no index.
2. **No lifecycle.** `correspondence.service.ts` never pushed a projection after create / edit /
   transition / send, and never withdrew one after a delete.
3. **Two copies of the access rule.** `aa9e9f6` added the pure `correspondence-visibility.ts` that the
   adapter authorizes with, but `CorrespondenceService` still carried its own inline copy of the same
   predicate — the drift the design exists to prevent, and the one failure an index makes invisible.

## 4. Final production module graph

```
AppModule (src/app.module.ts)                       <-- the real composition root
  imports: CorrespondenceModule                     <-- verified present, unchanged
             |
             +-- PlatformSearchSourceModule         <-- NEW import: the SEAM only
             |     providers: SearchSourceService
             |                SearchDocumentWriter
             |                SearchEmbeddingService
             |                { provide: SEARCH_SOURCE_PORT, useExisting: SearchSourceService }
             |     exports:   SEARCH_SOURCE_PORT, SearchSourceService, SearchDocumentWriter
             |
             +-- providers: LetterSearchSourceService   <-- NEW: constructed once → port.register(this)
                             ... and NOT exported
```

* **Mechanism**: the platform's multi-provider seam. `SEARCH_SOURCE_PORT` is bound with
  `useExisting: SearchSourceService`, so the port a source registers into **is** the registry the query
  path reads. The new spec asserts that identity (`expect(port).toBe(registry)`), not just the shape.
* **Exactly once**: Nest deduplicates a module class into one instance per container, so the provider
  constructor — and therefore `register` — runs once. Proven twice: the registry itself throws
  `Search source correspondence.letter is already registered` (asserted), and a root that imports
  `CorrespondenceModule` through two different parents still yields one registration (asserted).
* **No entitlement invented**: the descriptor still declares neither `requiredModuleId` nor
  `requiredFeatureId`, matching the measured fact that the module has no gate anywhere; the new spec
  pins that and asserts `availableSourceKeys()` contains the key and `weightMultiplier()` is non-null.
* **No test-only registration anywhere.** The E2E suite imports the real `CorrespondenceModule` and
  `SearchModule` and gets the adapter with `app.get(LetterSearchSourceService)`; the only override in the
  graph is `overrideGuard(JwtAuthGuard)` (authentication, pre-existing and unrelated). Audit result in §8.

## 5. Lifecycle integration

Authoritative methods in `correspondence.service.ts` (domain service, not controllers) that now invoke
the source, each **after** the authoritative write has committed:

| Method | Call | Why the projection changes |
| --- | --- | --- |
| `createDraft` | `refreshLetterProjection(scope.tenantId, created.id)` | a new DRAFT is findable by its own sender |
| `updateDraft` | `refreshLetterProjection(scope.tenantId, letter.id)` | subject / category / recipients may have moved |
| `changeStatus` | `refreshLetterProjection(scope.tenantId, updatedLetterId)` | the status is a projected display label |
| `sendDraft` | `refreshLetterProjection(scope.tenantId, sentLetterId)` | the send mints `letterNumber`, the identifier the source claims |
| `deleteDraft` | `discardLetterProjection(letterId)` | the row is gone; its projection must not outlive it |

Already committed in `aa9e9f6` (unchanged by this phase):
`correspondence-attachment.service.ts` → `refreshLetterSearch` on link/upload and
`withdrawAttachmentSearch` on detach, both routed through the source's
`refreshAttachmentPassages` / `withdrawAttachmentPassages`.

`changeStatus` needed one structural change: it previously returned
`this.getLetterFor(scope, letter.id)` **from inside** the transaction. It now returns `letter.id`, runs
the projection refresh after the commit and renders afterwards — so a transition that rolled back is
never indexed, and no directory call happens inside a database transaction.

**Idempotency and failure behaviour.** `refresh` re-reads the committed row and rewrites the letter's
passages; repeated calls converge (asserted by the E2E "keeps ONE passage set … across every repeated
lifecycle event" and "re-indexes idempotently" cases). The source is injected `@Optional()` and every
call site is written `this.letterSearch?.…`, so a composition without the platform seam still boots and
a business write can never be failed by the index. The failure mode is a **stale projection, never a
leak**: `authorize` re-reads the row under the current predicate on every search, so an index entry that
outlived its letter resolves to nothing (the E2E's stale/orphan cases measure exactly that).

**Not integrated, and why**: the Trash *restore* half. Restore is not a Correspondence method at
`aa9e9f6` — it lives in the uncommitted centralized Trash feature (`src/trash/**`, entirely untracked,
wired into eight other modules). See §9 and §12.

---

## 6. Changed and committed files

**This commit (4 files):**

| Group | File | Change |
| --- | --- | --- |
| Production module wiring | `apps/api/src/modules/correspondence/correspondence.module.ts` | `PlatformSearchSourceModule` import + `LetterSearchSourceService` provider (once, not exported) + header rationale. **23 insertions, 1 deletion** (the deletion is the missing trailing newline). |
| Search lifecycle integration | `apps/api/src/modules/correspondence/correspondence.service.ts` | optional injection, two helpers, four refresh sites, one withdrawal site, shared-predicate delegation. **90 insertions, 37 deletions** — and nothing else. |
| Integration test | `apps/api/src/modules/correspondence/letter-search-source-registration.spec.ts` | new, 9 assertions. |
| Documentation | `docs/reports/PHASE-SEARCH-CORRESPONDENCE-3A-MODULE-INTEGRATION.md` | this report. |

**How the mixed files were isolated.** `correspondence.service.ts` in the working tree differs from
`aa9e9f6` by 1,326 diff lines, of which the overwhelming majority is one thing this phase must not
commit: the centralized Trash feature (`TrashService` + `TRASH_HANDLERS` injection, `onModuleInit`, the
soft-delete rewrite of `deleteDraft`, the compensation path, the restore handler) plus a whole-file
Prettier reformat. Staging the file wholesale would have swept 600+ lines of another phase into a
Search commit.

Instead the committed bytes were **constructed** — `git show HEAD:<path>` piped through a scripted,
anchor-verified splice (`ALL ANCHORS MATCHED EXACTLY ONCE`, 13 anchors) — so that:

* every kept line is either a `HEAD` line or a Search hunk;
* the Trash feature, the Signature feature and the reformat are provably absent;
* the result was then **compiled and tested as the exact bytes to be committed** (§9).

**Deliberately left uncommitted** (unchanged, preserved in the working tree):

| File | Why it is not in this commit |
| --- | --- |
| `correspondence.service.ts` (the remaining ~180 lines) | centralized Trash: `TrashService`/`TRASH_HANDLERS`, `onModuleInit` handler registration, soft-delete rewrite + cross-database compensation, restore handler |
| `correspondence.module.ts` (the remaining `TrashModule` import) | the same feature's module dependency |
| `correspondence.controller.ts` (+13) | a Signature route (`GET letters/:letterId/signature`), unrelated |
| `dto/letter.dto.ts` (+2/−2) | Persian ZWNJ typo fixes in doc comments, unrelated |
| `correspondence-signature.service.ts` (+104), `correspondence-inbox.source.ts` (+20) | Signature work and Trash wiring, unrelated |
| `apps/api/src/trash/**` (8 files, untracked) | the whole centralized Trash platform |

## 7. Git safety

* **New commit**: `fix(search): register correspondence letter source` on `ui-redesign`, created on top
  of `aa9e9f6` (never amended, rebased, reset or force-pushed).
* **4 files**; `git diff --cached --numstat` reads
  `23/1` (module), `90/37` (service), `213/0` (spec), `376/0` (this report), and
  `git diff --cached --check` reports **no findings**.
* No `git add .`, no `git add -A`, no `git commit -am`: the two mixed files were written into the index
  as precise blobs (`git hash-object -w` + `git update-index --cacheinfo`), so the working tree was
  never the staging input and no unrelated hunk could be picked up.
* Pre-existing working-tree changes were **not** stashed, reverted or deleted. The two files that had to
  be temporarily swapped during verification were restored **byte-exactly**, verified by SHA-256 before
  and after (`961C42AA…F084DA5` for the service, `CF5AB53C…6EE4BA1` for the module).
* Nothing ignored, secret or scratch was staged: every `.tmp-3a-*` helper is gitignored.

## 8. Real production-graph verification

| Question | Answer | Evidence |
| --- | --- | --- |
| Was the real `CorrespondenceModule` imported? | **Yes** — by the E2E suite and by the new registration spec; no hand-built imitation | spec `imports: [CorrespondenceModule, InboxSourceModule, SearchModule]` |
| Discovered through the real mechanism? | **Yes** — constructor → `SEARCH_SOURCE_PORT.register()` → `SearchSourceService` | `registry.list()` contains the descriptor; `port === registry` |
| Any manual provider registration in tests? | **None.** No `providers: [LetterSearchSourceService]`, no `overrideProvider`, no direct `new LetterSearchSourceService(...)`, no test-only registry entry, no fixture that bypasses the module | audit in §9 |
| Real `GET /search` for an attachment filename | Returns the parent letter (real HTTP through the real controller, interceptor, registry and serialization) | `46 passed` |
| Real `GET /search` for a body-only phrase | Returns the parent letter; the long-body last-paragraph case still passes | `46 passed` |
| Unauthorized / other tenant / trashed / orphan | All invisible | same suite |
| One card per letter across body + attachment passages | Yes | "counts a letter that matched several passages exactly ONCE" |
| Public result carries the Letter id + detail route, never a passage or attachment id | Yes | "never serializes a passage id, or a file name its caller may not read" |

**Test-only registration audit (`§6.3`)** — searched `apps/api/src` and `apps/api/test` exhaustively:

* `overrideProvider` in the search E2E: **none**. The only override in that graph is
  `.overrideGuard(JwtAuthGuard)` — authentication, pre-existing, and unrelated to the source.
* `providers: [LetterSearchSourceService]` in any test: **none**.
* `registry.register(...)` in any test: **none**.
* `new LetterSearchSourceService(...)`: exactly one, at `letter-search-source.service.spec.ts:268` —
  that is the adapter's own unit spec, which by design drives it behind a port double. It bypasses the
  module, but it cannot make the source visible to the production graph, so it is not a discovery
  bypass; the new registration spec is what proves discovery.
* `letter-search-backfill.cli.ts` provides the adapter in its **own** Nest application context
  (`providers: [LetterSearchSourceService]`, then `app.get(...)`) — an operational entry point, not the
  application graph.

## 9. Test results

Every command below was run from `E:\Ariya-Dev\apps\api`. Because the suites import the *working tree*,
the results prove the feature; and because the two committed files were additionally swapped in
byte-for-byte (§7), the typecheck and the registration spec below prove **the commit**.

| Gate | Command | Result |
| --- | --- | --- |
| Module registration (production graph) | `node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runInBand src/modules/correspondence/letter-search-source-registration.spec.ts` | **9/9 passed** — run against the exact committed bytes |
| Correspondence unit suites (delivered working tree) | `node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runInBand src/modules/correspondence` | **13 suites / 250 tests, all passed** |
| Correspondence unit suites (committed files only) | same, with the from-`HEAD` splice swapped in | **11 suites passed, 2 failed / 233 passed, 2 failed (235)** — see below |
| Attachment + body + metadata Search E2E | `node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --config ./jest-e2e.json --runInBand test/correspondence-search-source.e2e-spec.ts` | **46/46 passed** (48.3 s) |
| Persian record-quality E2E (baseline 72) | `… --config ./jest-e2e.json --runInBand test/persian-record-quality.e2e-spec.ts` | **72/72 passed** (matches baseline) |
| Cross-source identity E2E (baseline 26) | `… --config ./jest-e2e.json --runInBand test/cross-source-identity.e2e-spec.ts` | **26/26 passed** (matches baseline) |
| Backend TypeScript | `node ../../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` | **0 errors over 2,253 files** (run with the committed bytes in place) |
| ESLint (changed files) | `node ../../node_modules/eslint/bin/eslint.js src/modules/correspondence/letter-search-source-registration.spec.ts` | **0 findings** |
| Prettier (changed files) | `node ../../node_modules/prettier/bin/prettier.cjs --check src/modules/correspondence/letter-search-source-registration.spec.ts` | **clean** |

**The two reds, stated exactly.** Running the correspondence unit suites against *only* what this
commit adds to `aa9e9f6` (i.e. with the centralized Trash absent) leaves:

1. `correspondence-trash-wiring.spec.ts` — *suite failed to run*: it calls `service.onModuleInit()`,
   which exists only in the uncommitted Trash feature. That spec was committed by `aa9e9f6` while its
   implementation was not, so it is **red at `aa9e9f6` as well**.
2. `letter-search-source.service.spec.ts` — one assertion,
   `this.refreshLetterProjection(` **expected 5, received 4**. The fifth call site is the Trash
   `restore` handler, which cannot exist without that feature. At `aa9e9f6` the same assertion received
   **0**, so this is pre-existing red too; this commit moves it from 0/5 to 4/5. Its companion
   assertion — `return letterVisibilityWhere(scope);` — **now passes**, because this commit removes the
   duplicate predicate.

Both are Trash-phase dependencies, not Search defects, and both pass in the delivered working tree
(13/13 suites, 250/250 tests). They are not silently skipped: the exact failures are named here and in
§12.

**Unrelated, untouched baseline:** `test/correspondence.e2e-spec.ts` carries the pre-existing `TS2694`
(`Prisma namespace has no exported member UserCreateInput`). It is not part of this phase, was not
modified, and is not measured by `tsc -p tsconfig.json` (that project excludes `test/**` and
`**/*spec.ts`).

## 10. Database and storage safety

**PostgreSQL (freshly attested this phase, read-only, before the first write):**

```
container         : aria-e2e-postgres-verify   (pgvector/pgvector:pg16, 127.0.0.1:5545->5432)
system_identifier : 7704644251246288933       (SELECT system_identifier FROM pg_control_system())
server_version    : 16.15
databases         : cms_db, core_db, correspondence_db, hr_db
```

* `E2E_PG_EXPECTED_SYSTEM_ID` (`7704644251246288933`) matched the live cluster **before** any test ran —
  the pin was not overwritten to make a run pass.
* The forbidden list (`E2E_PG_FORBIDDEN_SYSTEM_IDS` = `7680696431275933734, 7696399482676613158`) does
  not contain it.
* Every Core / Correspondence / HR / CMS / Commerce / Production / Finance / Inventory URL in
  `apps/api/.env.e2e` points at `localhost:5545` — the same disposable cluster.
* `ariya-dev-postgres` (:15433) and `aria-erp-postgres` (:5433) were never contacted; no credential was
  printed or committed.
* Fixture cleanup stayed scoped: the suite deletes by the ids it created (`createdTenants`,
  `createdLetterIds`, `orphanPassageIds`, `uploadedStorageKeys`). Automatic trash purge was not enabled.

**MinIO (bucket `aria-erp-dev` on `localhost:19000`):**

```
before run: 63 objects (5 under correspondence/, 58 elsewhere)
after  run: 63 objects (5 under correspondence/, 58 elsewhere)
```

The harness is **not** isolated storage — it is the shared dev MinIO named by `.env.e2e`, as it has been
since the E2E was written. What it does is bounded and verified: it uploads exactly one synthetic
ASCII-named file through `POST /correspondence/attachments`, records the storage key, and deletes that
key in `afterAll` (tolerating a missing object so teardown cannot fail). The identical before/after
listing is the evidence that the footprint is zero. No production bucket was touched and no real
document was uploaded: the fixture bytes are synthetic, the Persian names are inserted at the storage
layer, and `storageKey` is never projected into Search.

**No operational backfill was run and no production data was written.**

## 11. Deployment readiness and remaining limitations

**What this commit makes deployable.** Deploying this commit (plus `aa9e9f6`) yields an application in
which `correspondence.letter` is registered exactly once at boot, whose adapter's dependencies resolve
from the module's own import list, whose authorization is the letters' own predicate, and whose
create / edit / transition / send / delete hooks maintain the projections. `GET /search` returns
eligible letters (metadata, body, attachment filename) to an authorized actor and nothing to anyone else.

**What remains operational, not code.** Existing letters and attachments are only in the index once a
backfill has been run — this phase did not run one:

1. Deploy through the normal release process.
2. Independently verify the target database and object storage.
3. `search:backfill:correspondence -- --dry-run`, then review the expected Letter / body-passage /
   attachment-passage counts.
4. Execute bounded batches under the approved operational procedure.
5. `search:reconcile:correspondence` and investigate every divergence before declaring the existing
   set fully indexed.

**Known limitations carried forward, not introduced here.**

* The Trash *restore* hook is not committed (the Trash feature is untracked — §6, §9). Until it lands, a
  letter restored from the trash is not re-projected by the restore itself; its existing projection
  becomes visible again the moment `deletedAt` is cleared, because `authorize` re-reads the row. So the
  capability degrades to "may need a refresh", never to "cannot be found yet shows anyway".
* The centralized-Trash feature itself (soft delete, `TrashItem` cards, compensation) is out of scope and
  remains uncommitted for the whole platform, not just Correspondence.

## 12. Explicitly not claimed

* Not claimed: production deployment, production backfill, or that every existing letter/attachment is
  indexed.
* Not claimed: a fully green repository. `test/correspondence.e2e-spec.ts` still carries its pre-existing
  `TS2694`; repo-wide Prettier drift (documented by earlier phases) is unchanged and was not mass-fixed.
* Not claimed: the two Trash-dependent assertions in §9 pass at this commit — they do not, and they did
  not at `aa9e9f6` either.
* Not claimed: PDF/Word/Excel/archive parsing, OCR, a second attachment source, new permissions, new
  migrations, or any change to ranking weights, to `correspondence.letter`'s key or to the passage
  identity format. None of those were touched.

## 13. Re-run commands

```powershell
cd E:\Ariya-Dev\apps\api

# production-graph registration (fast, no DB)
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runInBand `
  src/modules/correspondence/letter-search-source-registration.spec.ts

# the module's whole unit surface
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runInBand `
  src/modules/correspondence

# attachment + body + metadata search end-to-end (needs the disposable :5545 cluster)
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --config ./jest-e2e.json --runInBand `
  test/correspondence-search-source.e2e-spec.ts

# regressions
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --config ./jest-e2e.json --runInBand `
  test/persian-record-quality.e2e-spec.ts
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --config ./jest-e2e.json --runInBand `
  test/cross-source-identity.e2e-spec.ts

# static gates
node ../../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
node ../../node_modules/eslint/bin/eslint.js src/modules/correspondence/letter-search-source-registration.spec.ts
node ../../node_modules/prettier/bin/prettier.cjs --check src/modules/correspondence/letter-search-source-registration.spec.ts
```

## 14. Final repository state

* Branch: `ui-redesign`; HEAD = this commit; parent = `aa9e9f6` (unchanged, unamended).
* This commit contains exactly four files — the module wiring (`+23/−1`), the lifecycle integration
  (`+90/−37`), the registration test (`+213`), and this report.
* It contains **no** Trash code, **no** Signature code, **no** environment file and **no** scratch file.
* Intentionally preserved, still uncommitted in the working tree: the centralized Trash feature
  (`src/trash/**` plus eight module wirings), the Correspondence Trash wiring and soft-delete rewrite,
  the Signature feature (service, controller route, DTO comment fixes), and the long-standing Prettier
  drift across the rest of the repository.
* This report deliberately quotes **no commit hash** — it is part of the commit it would describe. Read
  it with `git log --oneline -1`.

## 15. Addendum — the schema prerequisite this closeout discovered

The registration commit above makes `correspondence.letter` a real provider of the production graph. It
does **not**, on its own, make a clean checkout build — and that gap predates this phase.

**What was found (measured from the committed bytes, not assumed):**

```
schema    : Letter.deletedAt present?            false
visibility: filters deletedAt: null?             true
visibility: uses activeVisibleLetterWhere?       true
adapter   : authorizes through it?               true
```

`correspondence-visibility.ts` — committed by `aa9e9f6` — returns
`{ AND: [visibleLetterWhere(scope), { deletedAt: null }] }` typed as `Prisma.LetterWhereInput`, and
`letter-search-source.service.ts` authorizes every candidate through it. That type is produced by
`prisma:generate` from `prisma/correspondence/schema.prisma`, and the committed schema has no
`Letter.deletedAt`. A clean `npm run build` (whose `prebuild` deletes `src/generated` and regenerates it)
therefore cannot typecheck the committed visibility module. The column existed only in the working tree,
via an untracked migration — which is why every passing test in the previous phase was passing in an
environment the commit could not reproduce.

**What the second commit of this closeout adds**, and nothing more:

| File | Change |
| --- | --- |
| `apps/api/prisma/correspondence/schema.prisma` | **+3 lines**: the `Letter.deletedAt` field only. The same working-tree diff also changes `Letter.signatureId` from `@unique` to reusable and `LetterSignature.letter` to `letters Letter[]` — that is the **Signature** phase, and it is deliberately **not** staged. |
| `apps/api/prisma/correspondence/migrations/20261103090000_letter_deleted_at/migration.sql` | `ALTER TABLE "Letter" ADD COLUMN "deletedAt" TIMESTAMP(3);` — additive, nullable, backward compatible. |

**Why a migration was unavoidable here.** §11 of the brief allows one only when a concrete integration
requirement proves it. This is that case: the committed, already-merged Search authorization **reads**
this column. Without it the source cannot compile, so the deliverable "the committed application
registers and discovers `correspondence.letter`" would be true only of a developer's working tree — the
exact claim this phase exists to reject.

**What this does *not* ship.** The column is inert at this commit: no code writes it. The Trash
behaviour — soft delete in `deleteDraft`, the `TrashItem` card, the compensation path, the restore
handler — remains uncommitted with the rest of that feature, and `deleteDraft` still performs its
hard delete. So the schema change is a prerequisite, not a behaviour change.

**Deployment note.** The migration is additive and safe to apply on its own; nothing reads or writes the
column until the Trash phase lands, and no backfill is needed.