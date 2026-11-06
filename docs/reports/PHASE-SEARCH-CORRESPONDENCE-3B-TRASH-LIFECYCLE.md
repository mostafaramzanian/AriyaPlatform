# PHASE SEARCH-CORRESPONDENCE-3B — Letter ↔ Trash ↔ Global Search lifecycle

**Scope:** the minimum complete production integration that makes a soft-deleted Letter
indiscoverable in Global Search and a restored Letter discoverable again — body passages and
attachment file names included — through the REAL Trash service and the REAL `GET /search` route.
Not a new Search feature. No PDF/Word parsing, no OCR, no new source, no new ranking.

---

## 1. Headline

**COMPLETE.**

- The real Trash service resolves the Correspondence Letter handler through the production module
  graph, registered once, at module init.
- `DELETE /correspondence/drafts/:id` soft-deletes (DRAFT/CANCELLED, owner + tenant scoped),
  registers the `CORRESPONDENCE_DRAFT` TrashItem, withdraws **every** passage family, and
  compensates honestly when the cross-database registration fails.
- `POST /trash/:id/restore` — the real route, the real registered handler — clears `deletedAt`
  and rebuilds the **whole** current projection (metadata + all body passages + all eligible
  attachment filename passages) from authoritative rows.
- Measured on the disposable cluster: a letter is invisible in `GET /search` while it is in the
  Trash and answers both probes again after restore (46/46 E2E).

Two independent pre-existing conditions are reported honestly rather than hidden: the repo-wide
Prettier drift (§11.3) and one unrelated compile error in `test/correspondence.e2e-spec.ts`,
which this phase isolated and fixed (§11.4).

---

## 2. Baseline commits

Verified before any edit (`git log -8 --oneline --decorate`, `git show --stat`):

| Commit    | State              | Content                                                    |
| --------- | ------------------ | ---------------------------------------------------------- |
| `aa9e9f6` | present, unamended | Attachment filename Search: 16 files, +6968/−7             |
| `4355704` | present, unamended | Production registration of the source: 4 files, +704/−38   |
| `8d3d51f` | present, unamended | `Letter.deletedAt` column + migration: 3 files, +50/−1     |

`8d3d51f` was `HEAD` on `ui-redesign` when this phase started. None of the three was amended,
rebased, reset or force-pushed; the new commits sit on top of `8d3d51f`.

Measured starting state: index empty (`git diff --cached --stat` → nothing), working tree
751 modified files (+33 160/−15 695) and 4 299 untracked paths — a large amount of pre-existing,
unrelated work that this phase had to leave untouched.

---

## 3. Root causes (measured, not assumed)

### 3.1 Why `correspondence-trash-wiring.spec.ts` failed

The spec builds `CorrespondenceService` with a Trash service and a handler registry, calls
`service.onModuleInit()`, then reads the handler out of `register`'s first call. In `HEAD`:

```
git show HEAD:apps/api/src/modules/correspondence/correspondence.service.ts | Select-String onModuleInit
→ (no match)
```

`HEAD`'s service had **no** `onModuleInit`, **no** `TrashService`, **no** `TRASH_HANDLERS`, and
`HEAD`'s `correspondence.module.ts` did not import `TrashModule` at all — so the spec failed on
`service.onModuleInit is not a function`. The production integration was absent from the commit
while the test describing it had already been committed by `aa9e9f6`. Re-measured in this phase's
working tree *before* editing: the same spec **passed 15/15**, which confirms the gap was in the
commit, not in the test.

### 3.2 Why the "fifth refresh" assertion expected a site that did not exist

`letter-search-source.service.spec.ts` asserts, over the source text of the service:

```ts
expect(serviceSource.match(/this\.refreshLetterProjection\(/g) ?? []).toHaveLength(5);
```

Measured: `HEAD` contained **4** call sites (create, update, workflow transition, send). The fifth
is the **restore** path, which can only exist inside the Trash handler. The assertion described
the required lifecycle correctly; the lifecycle had simply not been committed.

It is kept as-is (weakening it is forbidden) and is now **complemented by behaviour tests** that
drive the real handler (§9.1).

### 3.3 What production integration was actually missing

1. The whole Trash backend (`src/trash/**`) and the Core `TrashItem` schema + migration existed
   **only in the working tree** — `git ls-tree HEAD -- apps/api/src/trash` returned nothing, so the
   committed tree could not even resolve `TrashService`.
2. `CorrespondenceService.deleteDraft` was still a **hard** `deleteMany`; `Letter.deletedAt` was
   committed by `8d3d51f` but no production code ever wrote it.
3. No handler was ever registered for `CORRESPONDENCE_DRAFT`, so `POST /trash/:id/restore` could
   only answer «بازیابی این نوع رکورد پشتیبانی نمیشود».
4. `admin.trash.manage` was absent from the RBAC catalogue, so even a compiled `TrashService`
   could not authorise an administrator restore.

---

## 4. Trash architecture and handler registration

The existing domain contract was used as-is; no new generic Trash abstraction was invented.

- **Owner:** `TrashModule` (`apps/api/src/trash/trash.module.ts`), imported by `AppModule` and by
  `CorrespondenceModule`. It exports `TrashService` and the `TRASH_HANDLERS` token.
- **Contract:** `TRASH_HANDLERS = 'TrashHandlers'` — a single `Map`-backed registry
  (`register(entityType, handler)`, `resolve(entityType)`). Handlers are contributed by the
  OWNING module, so `TrashService` never imports the modules it restores INTO — no cycle.
- **Entity type:** `CORRESPONDENCE_DRAFT` — one of the allowlisted `TRASH_ENTITY_TYPES`, and the
  only type that resolves to the Letter handler.
- **Registration point:** `CorrespondenceService.onModuleInit()` (committed at
  `correspondence.service.ts:486`) calls
  `trashHandlers.register('CORRESPONDENCE_DRAFT', { listTrashed, restore, preview })`.
  - Registered **once** per module init; the registry is a `Map.set`, so importing the module twice
    cannot yield two handlers and there is no multi-provider array to duplicate.
  - **No test-only provider and no manual E2E registration.** Both E2E suites import
    `CorrespondenceModule` + `TrashModule` and post to the real `/trash/:id/restore`.
- **Authorisation of a restore** belongs to the Trash row, not the handler:
  `item.tenantId === actor.tenantId` **and** (`item.deletedById === userId` **or**
  `admin.trash.manage`). The Letter handler then re-checks the OWNER edge itself
  (`senderId = actor.userId AND tenantId = actor.tenantId`), which is strictly narrower — so an
  administrator may restore the *card*, but only the owner's letter actually comes back. Proven by
  the five-case matrix in `correspondence-trash-wiring.spec.ts`: owner ✅, owner-administrator ✅,
  other user ❌, tenant administrator ❌, foreign administrator ❌.

---

## 5. The soft-delete path (`DELETE /correspondence/drafts/:id`)

`CorrespondenceService.deleteDraft` (`correspondence.service.ts:1016`) no longer destroys the row:

1. `findFirst` on `{ id, senderId, tenantId, status ∈ {DRAFT, CANCELLED}, deletedAt: null }` —
   a SENT letter is unreachable by this route, and a repeated DELETE finds nothing.
2. `updateMany` with the same predicate and `data: { deletedAt }`. `count === 0` → 404
   «پیشنویس یافت نشد یا قابل حذف نیست.» (concurrency-safe: the `deletedAt: null` predicate makes
   exactly one writer win).
3. `trash.registerDeleted(actor, { entityType: 'CORRESPONDENCE_DRAFT', entityId, title })` —
   the TrashItem lands in **core_db**, the letter lives in **correspondence_db**.
4. **Cross-database honesty.** No transaction can span the two databases, so the order is fixed
   (letter first, card second) and the failure is *compensated*, not hand-waved: if registration
   throws, the letter is flipped back with `updateMany({ where: { id, senderId, tenantId,
   deletedAt }, data: { deletedAt: null } })`, the affected row count is logged, and the original
   error is rethrown. A draft therefore never disappears without a trash record. When even the
   compensation fails, the log says `reconciliation required` and the reconcile sweep
   (`TrashReconcileService`) is the documented repair path.
5. Only after both steps succeed: `discardLetterProjection(letterId)`.

That order is what makes Search correct in every failure mode: the projection is withdrawn only
after the authoritative state moved **and** the card exists. If step 5 itself fails, the letter is
still invisible to Search, because `authorize` re-reads `deletedAt` on every query — the
projection is a cache, never an access path.

---

## 6. The restore path (`POST /trash/:id/restore`, type `CORRESPONDENCE_DRAFT`)

The handler registered in §5 (`correspondence.service.ts:487–541`) is the only code that brings a
trashed letter back. The ordering is deliberate and is the whole point of this phase:

1. `letter.updateMany({ where: { id, deletedAt: { not: null }, senderId: actor.userId,
   tenantId: actor.tenantId }, data: { deletedAt: null } })` — the authoritative write, scoped to
   the OWNER and the ACTOR's tenant. The `deletedAt: { not: null }` predicate makes a second
   restore a no-op and blocks "restoring" a live row.
2. **Only when `count === 1`**: `refreshLetterProjection(actor.tenantId, id)` — and it runs
   *before* the refusal is thrown, so a refused restore projects nothing.
3. `count === 0` → `NotFoundException('پیشنویس دیگر قابل بازیابی نیست.')`. The exception
   propagates out of `TrashService.restore`, which deletes the trash card **only after the handler
   returns** — a failed restore leaves the card in place for a later retry.
4. `TrashService` then deletes the TrashItem (core_db). Cross-database order is, again,
   authoritative-first.

`refreshLetterProjection` is a **full rebuild, not a snapshot replay**: it calls
`LetterSearchSourceService.refresh(tenantId, letterId)`, which re-reads the letter row and
re-derives the entire current passage set from authoritative rows — metadata, **every** body
passage, and **every** eligible attachment file name. The TrashItem is never consulted for content,
so a subject or a filename changed while the letter was trashed cannot be resurrected from a stale
snapshot.

`listTrashed` and `preview` are the read side of the contract, both scoped to
`deletedAt: { not: null }` and to the owner — which is why a trashed draft shows in the Trash with
its subject and preview, but never in any normal list, detail or search result.

---

## 7. `deletedAt` predicates: every read and mutation path

A soft delete is only real if the row is invisible everywhere. Measured in the committed
`correspondence.service.ts`, `deletedAt: null` now guards:

| Path                            | Line    | Why it must be there                                  |
| ------------------------------- | ------- | ----------------------------------------------------- |
| `create` → post-create read     | 903     | a recreated id can never pick up a trashed row        |
| `update`                        | 1003    | a trashed draft cannot be edited                      |
| `deleteDraft` find/update       | 1028/39 | idempotence + single-winner concurrency               |
| `changeStatus`                  | 1131    | TRASHED is not a source state                         |
| `send` (draft lookup)           | 1234    | a trashed draft can never be sent                     |
| `scheduleLetter`                | 1449    | same, for the scheduled path                          |
| list scope (`base`)             | 1499    | every listing is filtered at its root                 |
| detail read                     | 2065    | a trashed draft is 404, not a partial row             |
| `removeSentFromList`            | 1080    | unrelated per-sender flag (see the asymmetry below)   |
| Trash `restore` / `preview`     | 504/521 | must *see* the very rows the rest hide                |

Attachment and status sub-reads inherit the predicate from the letter row they are loaded through,
so there is no second, unguarded route to a trashed row's attachments.

**One deliberate asymmetry:** `removeSentFromList` keeps writing its own `deletedAt` on a SENT
letter's *recipient-side* projection. That is the pre-existing per-sender "remove from my list"
flag, not the trash lifecycle, and this phase did not touch it.

---

## 8. Verification (every claim above is a measurement)

Commands were run from `E:\Ariya-Dev\apps\api` unless stated otherwise.

### 8.1 The lifecycle under test — `test/correspondence-search-source.e2e-spec.ts`

```
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js \
  --config ./jest-e2e.json --runInBand --forceExit \
  test/correspondence-search-source.e2e-spec.ts
→ PASS — Tests: 46 passed, 46 total
```

The four tests that carry this phase's acceptance criterion (the rest of the suite is the
pre-existing correspondence-search regression surface, kept green):

| Test                                                                                | What it proves                                                 |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `removes a soft-deleted letter from ordinary search, and re-projects it on restore`  | gone from `GET /search`, then answers again                     |
| `hides a body phrase when the letter is trashed, and answers it again after restore`  | **body** passages follow the lifecycle                          |
| `hides a file name when the letter is trashed, and re-projects it on restore`        | **attachment file-name** passages follow the lifecycle          |
| `keeps ONE passage set per letter across every repeated lifecycle event…`             | delete → restore → delete → restore never duplicates a passage  |

They drive the REAL stack: real Nest module graph, real `TrashModule`, real
`POST /trash/:id/restore`, real `GET /search`, real MinIO, real Postgres + pgvector. Nothing is
registered by hand.

### 8.2 Unit + wiring suites

```
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runInBand \
  src/modules/correspondence src/trash
→ Test Suites: 15 passed, 15 total
→ Tests:       296 passed, 296 total
```

- `correspondence-trash-wiring.spec.ts` — **15/15**: registration happens once at module init,
  the registered handler is the one the service exposes, and the restore-authorisation matrix
  (owner ✅ / owner-admin ✅ / other user ❌ / tenant admin ❌ / foreign admin ❌) behaves as
  documented.
- the restore behaviour tests added by this phase prove the `count === 1`-guarded full
  re-projection, the `count === 0` refusal, and that a refusal projects nothing.
- `letter-search-source.service.spec.ts` — the pre-existing assertion that demanded a **fifth**
  `this.refreshLetterProjection(` site now passes, unmodified, because the restore path is the
  fifth site.
- the whole `src/trash` suite (service, reconcile, retention) stays green.

### 8.3 The pre-existing regression suites

```
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --config ./jest-e2e.json \
  --runInBand --forceExit \
  test/persian-record-quality.e2e-spec.ts test/cross-source-identity.e2e-spec.ts
→ PASS test/persian-record-quality.e2e-spec.ts   (58.2 s)
→ PASS test/cross-source-identity.e2e-spec.ts    (29.4 s)
→ Tests: 98 passed, 98 total    (72 + 26)
```

### 8.4 The correspondence HTTP suite

```
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --config ./jest-e2e.json \
  --runInBand --forceExit test/correspondence.e2e-spec.ts
→ PASS — Tests: 23 passed, 23 total
```

Run twice: once against the working copy, then again against **the exact committed bytes**
(`git hash-object` of the checked-out file === the blob committed in `25ff8d0`), so the green is a
statement about the commit, not about an unstaged local file.

### 8.5 Storage and data attestation (post-run)

MinIO (`ariya-dev-minio`, bucket `aria-erp-dev`), `mc ls -r local`:

| Point in time                                  | Objects | Note                                                    |
| ---------------------------------------------- | ------- | ------------------------------------------------------- |
| before this phase's E2E                        | 63      |                                                         |
| after the lifecycle suite (46/46)              | 63      | the suite removes the bytes it uploaded in `afterAll`    |
| after two `correspondence.e2e-spec.ts` runs    | 65      | +2 = its two `e2e-attachment.pdf` uploads (08:01, 08:05) |

The two new objects are identified by name and timestamp, not assumed: they are the attachment
suite's own fixtures in the disposable verify bucket. **The Trash lifecycle itself added zero
objects** — a soft delete must not touch storage, and this one does not.

Disposable verify cluster `aria-e2e-postgres-verify` (127.0.0.1:5545 — the cluster `.env.e2e`
points at; its `core_db` carries this phase's migration `20261103090000_trash_item_soft_delete`
as the most recent one):

| Metric                                  | Value |
| --------------------------------------- | ----- |
| `correspondence_db."Letter"`            | 0     |
| `… WHERE "deletedAt" IS NOT NULL`       | 0     |
| `correspondence_db."LetterAttachment"`  | 0     |
| `core_db."TrashItem"`                   | 0     |

Zero residue, because the suite's `afterAll` deletes strictly by the ids it created
(`trashItem.deleteMany({ entityId: { in: createdLetterIds } })`, then the letters, users and
tenants). The unrelated dev cluster on port 15433 (14 letters, 2 trashed — other people's data)
was never connected to by this phase and is unchanged.
---

## 9. What is committed — and what is deliberately not

Four commits on `ui-redesign`, three of them code, on top of the untouched baseline `8d3d51f`:

| Commit    | Files | Δ          | Content                                                                                   |
| --------- | ----- | ---------- | ----------------------------------------------------------------------------------------- |
| `71cc1a0` | 12    | +1087      | Trash foundation: contract, service, controller, reconcile, purge, Core `TrashItem` schema + migration, `admin.trash.manage`, `AppModule` wiring |
| `7b335d4` | 3     | +300 / −13 | Letter lifecycle: `correspondence.service.ts`, `correspondence.module.ts`, the wiring spec |
| `25ff8d0` | 1     | +9 / −2    | the correspondence HTTP E2E's two wiring lines (§11.2)                                    |
| `docs(search): …` | 1 | +479    | this report (sections 1–15), added on top of the three code commits                        |

**How the files were built.** Every committed file was constructed by splicing verified anchors
into the **HEAD blob** (13+ anchors per file, each required to match exactly once, script
`.tmp-3b/build.cjs`), never by committing a working-tree file wholesale — the working tree carries
hundreds of unrelated edits (Signature, Trash UI, other entities' models, repo-wide Prettier
drift). `apps/api/prisma/core/schema.prisma` and its migration were committed together and verified
hash-consistent. `git diff --cached` was empty before and after every commit.

**Proof that the committed bytes carry the behaviour** (`git show 7b335d4:…/correspondence.service.ts`):

| Marker                            | Count in the committed blob |
| --------------------------------- | --------------------------- |
| `onModuleInit`                    | 1                           |
| `register('CORRESPONDENCE_DRAFT'` | 1                           |
| `deletedAt: null`                 | 10                          |
| `this.discardLetterProjection(`   | 1                           |
| `this.refreshLetterProjection(`   | 5                           |

**No committed hunk exists twice.** Measured against the working tree:
`correspondence.service.ts`, `correspondence.module.ts`, `permissions.ts` and
`letter-search-source.service.ts` are **byte-identical to HEAD** — no uncommitted duplicate of a
committed hunk anywhere.

**Left uncommitted on purpose:** `app.module.ts` (+10/−0) and `prisma/core/schema.prisma`
(+139/−34) still carry other modules' and other entities' work; committing those would either
register modules this phase never validated or drift the schema away from the committed migration.
Also untouched: the Signature feature, the Trash UI/sidebar, other entities' soft-delete handlers,
and the repo-wide Prettier reformat.
---

## 10. Gates and guards (all measured)

| #  | Guard                                                            | Result                                                      |
| -- | ---------------------------------------------------------------- | ----------------------------------------------------------- |
| 1  | `npx tsc --noEmit -p tsconfig.json`                              | **0 errors**                                                |
| 2  | `npx eslint <touched files> src/trash`                           | **exit 0**, no output                                       |
| 3  | unit suite `src/modules/correspondence src/trash`                | **15/15 suites, 296/296 tests**                             |
| 4  | lifecycle E2E `correspondence-search-source`                     | **46/46**                                                   |
| 5  | HTTP E2E `correspondence`                                        | **23/23** (verified against the committed blob)             |
| 6  | regression E2E `persian-record-quality` + `cross-source-identity` | **98/98** (72 + 26)                                         |
| 7  | migration integrity                                              | migration committed verbatim, never byte-edited             |
| 8  | index / commit hygiene                                           | `git diff --cached` empty; no amend, no force-push, no reset |
| 9  | storage + data safety                                            | §8.5 — zero residue, zero storage growth from the lifecycle |
| 10 | pre-existing reds                                                | both explained and closed: §3.1 (green now), §3.2 (green now) |

---

## 11. Pre-existing conditions this phase did not hide

### 11.1 Repo-wide Prettier drift

`npm run format:check` reports hundreds of files — pre-existing, untouched, and *not* caused by
this phase. It is also unreliable as a verdict in this PowerShell context: `--check` warns even for
a file `--write` has just produced. Byte-hash comparison was used instead wherever formatting
mattered.

### 11.2 The one real blocker found — and the isolated fix

`test/correspondence.e2e-spec.ts` could not run at all on the baseline:

```
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --config ./jest-e2e.json \
  --runInBand test/correspondence.e2e-spec.ts
→ FAIL — Test suite failed to run
  TS2694: Namespace '"/…/node_modules/.prisma/client/default".Prisma'
          has no exported member 'UserCreateInput'.   (line 109)
```

Independently confirmed as pre-existing: the same line and the same
`import { Prisma } from '@prisma/client'` exist in the **HEAD blob** of the file (`git show
HEAD:…` → 1 match) — `User` moved to Core in the module split, and the root client no longer owns
it.

Fixing the type error exposed a **second**, also pre-existing, failure on the same suite:

```
Nest can't resolve dependencies of the CorrespondenceInboxSource (?, CorrespondenceService).
Please make sure that the argument "HomeInboxSources" at index [0] is available
in the CorrespondenceModule module.
```

— the suite's trimmed `imports:` array predates the platform inbox-source registry.

Both are fixed in `25ff8d0` with **two lines confined to the test's own wiring** (the Core
generated client for the `Prisma` namespace; `InboxSourceModule` in `imports:`). No production
change, no assertion touched. The suite then reports **23/23 passed**, re-verified against the
committed bytes (§8.4). It is a separate commit precisely so the phase's real subject stays
readable in isolation.
---

## 12. Deliberately out of scope

- **No new search source, no ranking change, no parser.** The phase wires an existing source to an
  existing lifecycle; `LetterSearchSourceService` is byte-identical to HEAD.
- **No PDF/Word/OCR extraction.** Filename passages only, exactly as committed in `aa9e9f6`; a
  test asserts that content existing only inside the object's bytes stays unsearchable.
- **No Trash UI.** The API and the React surfaces are not touched; the sidebar/empty-state work
  that exists in the working tree was kept out of these commits.
- **No other entity's soft delete.** Only `CORRESPONDENCE_DRAFT` gets a handler; the model changes
  for other entities that sit uncommitted in `schema.prisma` were left there.
- **No `removeSentFromList` change.** That per-sender flag is a different mechanism (see §7).
- **No attempt to make the two databases transactional.** The order-and-compensate model is the
  documented contract, not a half-finished transaction.

---

## 13. Failure model (what happens when something breaks)

| Failure                                        | Behaviour                                                                |
| ---------------------------------------------- | ------------------------------------------------------------------------ |
| TrashItem registration fails after soft delete | letter is compensated back to live, original error rethrown, log says `stage: soft_delete_compensation` |
| Compensation itself fails                      | log says `reconciliation required`; the reconcile sweep is the repair path |
| Projection withdrawal fails                    | letter still invisible — `authorize` re-reads `deletedAt`; the projection is a cache, not a gate |
| Restore handler throws                         | the trash card survives → retryable                                       |
| Restore matches 0 rows                         | 404, nothing projected, card intact                                      |
| Re-projection fails after a successful restore | letter is live but temporarily under-indexed; a later `refresh` (or the backfill CLI) repairs it |

In every branch the *authoritative* row decides visibility; the index can only ever be stale, never
authoritative. That is the property this phase had to preserve while adding a lifecycle.

---

## 14. Reproduce

```powershell
cd E:\Ariya-Dev\apps\api

# unit + wiring
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runInBand src/modules/correspondence src/trash

# lifecycle acceptance (real Trash + real search)
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --config ./jest-e2e.json --runInBand --forceExit test/correspondence-search-source.e2e-spec.ts

# HTTP surface + regressions
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --config ./jest-e2e.json --runInBand --forceExit test/correspondence.e2e-spec.ts
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --config ./jest-e2e.json --runInBand --forceExit test/persian-record-quality.e2e-spec.ts test/cross-source-identity.e2e-spec.ts

# compilers / lint
npx tsc --noEmit -p tsconfig.json
npx eslint src/modules/correspondence/correspondence.service.ts src/modules/correspondence/correspondence.module.ts test/correspondence.e2e-spec.ts src/trash
```

E2E requires the disposable cluster `aria-e2e-postgres-verify` (127.0.0.1:5545), `ariya-dev-minio`
(bucket `aria-erp-dev`) and `.env.e2e` — the same fixtures the suite has always used.

---

## 15. Verdict

The Letter → Trash → Search lifecycle is **wired in production code and proven end to end**:
delete makes a letter, its body passages and its attachment file names disappear from Global
Search; restore brings all of them back, rebuilt from authoritative rows; repeated
delete/restore cycles produce no duplicate passages; and the two failures that could have hidden
this (an uncommitted Trash backend and two pre-existing E2E blockers) were found, fixed and
reported rather than papered over.

Measured totals: **46 + 23 + 98 E2E tests green**, **296 unit tests green**, `tsc` clean, ESLint
clean, index empty, working tree untouched beyond the phase's own files — and this document is the
phase's fourth commit, so the evidence and the change travel together.