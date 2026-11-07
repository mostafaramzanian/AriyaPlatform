# ARIYA-DEV CONSOLIDATION REPORT

**Date:** 2026-11-07 · **Operation:** discover all local Ariya versions, recover latest work, consolidate into a branch based on `E:\Ariya-Dev` · **Final status (§G): `CONSOLIDATED_BRANCH_READY_FOR_TARGET_ADOPTION`**

---

## A. Target identity

| Field | Value |
| --- | --- |
| Target path | `E:\Ariya-Dev` |
| Canonical Git root | `E:\Ariya-Dev` (`.git` directory; `git-dir == git-common-dir`) |
| Branch at start | `ui-redesign` |
| Starting HEAD | `bb47450c3693caa384eb8d853a43ea61b7cddf17` (2026-11-06 21:50 +0330, `docs(correspondence): record the phase-10 commit hashes`) |
| Object format | SHA-1, `repositoryformatversion=0` |
| Worktree status before | **Dirty — 958 porcelain entries** (0 staged, 759 unstaged, 199 untracked collapsed; **4325 paths** with `-uall`), tracked diff `751 files, +34036/−15569` |
| Status fingerprint (SHA-256 of `-uall` porcelain) | before `A661866939E73D55…`, after `A661866939E73D55…` — **IDENTICAL** |
| Tracked-diff fingerprint (SHA-256 of `git diff --binary`) | `E8029046D6E613ED…` |
| Worktree status after | **Unchanged** — target directory never written; `ui-redesign` still at `bb47450` |

## B. Discovered versions (every source has a disposition)

**17 pre-existing registered worktrees of shared repo `E:\Ariya-Dev` + 1 created by this run, plus 1 independent clone and 2 archival stores:**

| # | Path | Type | Branch / ref | HEAD | Dirty (porcelain) | Disposition |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `E:\Ariya-Dev` | main worktree (TARGET) | `ui-redesign` | `bb47450` | 958 (759/199) | **Case B — preserved, not modified** |
| 2 | `E:\p13-wt` | linked worktree | `phase/search-13-correspondence-functional` | `791d441` | 0 | **Include** (ancestor of #4, carried by FF) |
| 3 | `E:\p14-wt` | linked worktree | `phase/search-14-real-stack-prefix-search` | `ac9cea2` | 0 | **Include** — newest committed state (FF tip) |
| 4 | `E:\p15-wt` | linked worktree | `phase/search-15-global-persian-prefix-discovery` | `ac9cea2` | 4 (2 modified + 5 new files) | **Include** — Phase 15 recovered as 3 commits; source untouched |
| 5 | `D:\aria-brand-identity` | linked worktree | `feature/aria-brand-identity` | `3562990` | 384 (377/7) | Tip contained in target; dirty set **⊆ target dirty** → preserved in place, duplicate of shared WIP |
| 6–13 | `C:\Users\ramza\.cline\worktrees\{1f416,721d6,8ec60,96668,b90e1,cdb17,f084a,f8be3}\Ariya-Dev` | linked worktrees (8) | `cline/*` | `6ebdb4c` (2026-10-20) | 1f416=30, f084a=16, rest=0 | Committed work contained in target; dirty work analyzed → **preserved, superseded/stale** (§C) |
| 14–17 | `E:\Ariya-Dev\.tmp-p10a-release`, `.tmp-p10b-wt`, `.tmp-p11-base`, `.tmp-p11-wt` | linked worktrees (4) | release/detached | `ed590e4`/`cb08919`/`97e653b` | 0 | Commits inside the phase lineage → included by FF |
| 18 | `E:\Ariya-Consolidation` | **created this run** | `consolidation/ariya-dev-latest-20261107` | see §I | clean | Integration worktree |
| 19 | `D:\1` | **independent clone** (own `.git`, remote `github.com/mostafaramzanian/AriyaPlatform`) | `ui-redesign` | `3562990` | 832 (710 tracked + untracked) | Committed work fully contained in target; 704/710 dirty files ⊆ target dirty; **6 unique dirty files = older drafts of trash/web-push work already committed in target** → preserved, excluded as stale |
| 20 | `D:\Ariya-Portable-Quarantine` | archive (no working git; `app-git` object store) | snapshot lineage | `7210217` (2026-10-31) | n/a | 360 commits; its 2 snapshot commits exist as objects in `E:\Ariya-Dev` but are unreachable from any ref; content = partial duplicate of shared WIP → preserved, excluded as stale snapshot |
| 21 | `E:\erp-backups\AriyaPlatform-mirror-20261009.git` | bare mirror | 322 refs | newest 2026-10-09 | n/a | `backup/origin-main-initial` (`8348e90`) is an **ancestor of target**; unique refs = Aug–Oct `cline/checkpoints`/stash artifacts → preserved, excluded as stale checkpoints |
| 22 | `D:\QCAndroid` | unrelated git (`QC.git`, 2023) | — | `29ba49c` | — | **Not Ariya** → excluded |

## C. Latest-work analysis

- **Graph (authoritative):** `git rev-list --left-right --count ui-redesign...<ref>`:

  | Ref | target-only | source-only | merge-base |
  | --- | --- | --- | --- |
  | `release/correspondence-search-10a` (`ed590e4`) | 0 | 11 | `bb47450` |
  | `release/correspondence-search-11` (`97e653b`) | 0 | 15 | `bb47450` |
  | `phase/search-13…` (`791d441`) | 0 | 16 | `bb47450` |
  | **`phase/search-14…` (`ac9cea2`)** | **0** | **20** | `bb47450` |
  | `feature/aria-brand-identity` (`3562990`) | 24 | 0 | `3562990` (fully contained) |
  | `cline/f8be3` (`6ebdb4c`) | 36 | 0 | `6ebdb4c` (fully contained) |

  The target branch has **zero commits the phase branches lack** → integration is a **fast-forward**: full ancestry preserved, no cherry-pick, no patch-id duplication risk.

- **Anchor verification (all present in target's object DB):** `0d20bcd` (P12 test), `97e653b` (P12 docs), `791d441` (P13), `8bb4686` (P14 test), `ac9cea2` (P14 docs), `bb47450` (target HEAD).
- **Newest committed work:** `phase/search-14-real-stack-prefix-search` @ `ac9cea2` (2026-11-07 14:52 +0330) — 20 commits covering Search-Correspondence 10A/10B/10C, 11, 12, 13 and Phase 14 (final-token tsquery prefix arm, incremental Persian search, intent layer, `scope=all` e2e acceptance, web result grouping, 7 phase reports, minio least-privilege policy).
- **Newest uncommitted work — Phase 15 in `E:\p15-wt`:** `apps/api/prisma/core/schema.prisma` (+92), `search-indexer.service.ts` (+241/−29), new core migration `20261107090000_search_index_outbox/migration.sql`, new `apps/api/src/search/outbox/` (4 files: constants, writer, relay with the `fetchRowUpdatedAt` immutable-source fix, module). Built exactly on `ac9cea2`'s tree; **all 7 paths SHA-256 identical** between source and consolidated result. Branch `phase/search-15…` still points at `ac9cea2` (Phase 15 is uncommitted by design; source left untouched).
- **Shared uncommitted WIP (target / brand / D1 / quarantine):** one large uncommitted changeset spread across copies — proven by blob equality: `docs/reports/PHASE_51-HR_READINESS_AUDIT.md` = `9c03910…` in target-dirty **and** quarantine E-snapshot; `infrastructure/nginx/conf.d/frontend.conf` = `cc8ba5b…` in target-dirty, quarantine, brand and D1. It **already lives in the target working tree** → nothing to recover elsewhere, nothing to overwrite (Case B).
- **Stale/duplicate analyses (unique-blob tests):**
  - `f084a` (Phase W1 inventory UI): dirty blobs `ce3ca83`/`884b8f7` not found in any commit — **but** target `bb47450` contains the superseding committed implementation (`async stats(actor): Promise<StockStats>` in `stock.service.ts`, `StockStats` in `stock-types.ts`, the `id: 'inventory'` nav group with 7 targets, inventory assertions in `core-nav.spec.ts`); its `inventory-api.ts` dirty blob was committed at `03c7333` → **stale drafts of already-committed work**.
  - `1f416`: `.tmp-719-*/.tmp-720a-*` probe scripts exist only there → temporary output, preserved in place; `PHASE-7.20A-EVIDENCE-RECONCILIATION.md` and `docs/evidence/` **already present in target**.
  - `D:\1`'s 6 unique dirty files: `web-push` dependency, `ADMIN_TRASH_MANAGE`, correspondence `TrashModule`/`TrashService` wiring → target `bb47450` already has `TrashModule=True`, `TrashService=True`, `ADMIN_TRASH_MANAGE=True`, `web-push=True` → **older drafts of committed work**; `next-env.d.ts` is generated output.
  - Quarantine snapshots vs target: sampled blobs identical → duplicate of shared WIP; commits unreachable from all refs.
  - Mirror: origin-main lineage is an ancestor of target; unique refs are Aug–Oct checkpoints (temporary artifacts).

## D. Consolidation decisions

**Commits integrated (fast-forward, ancestry preserved — 20 commits, `bb47450..ac9cea2`):**
`c6d32e7` → `e230197` → `000f0af` → `cb08919` → `d84fe96` → `0463a40` → `bf903e2` → `fcec59d` → `461d7ac` → `e8f304e` → `ed590e4` → `c1a7405` → `0557d7d` → `0d20bcd` → `97e653b` → `791d441` → `a98b525` → `d0ba83f` → `8bb4686` → `ac9cea2` (10A contract stabilization through Phase 14 acceptance; includes anchors `0d20bcd`, `97e653b`, `791d441`, `8bb4686`, `ac9cea2`).

**Commits created this run (Phase 15 recovery, exact files staged):**

| Commit | Message | Files |
| --- | --- | --- |
| `98fa4a6` | `feat(search): add the durable search-index outbox schema and core migration (PHASE SEARCH-15)` | `schema.prisma`, `20261107090000_search_index_outbox/migration.sql` (+133) |
| `a9bf046` | `feat(search): add the durable search-index outbox writer, background relay and module (PHASE SEARCH-15)` | 4 × `src/search/outbox/*` (+798) |
| `56f93f0` | `feat(search): wire the search indexer to the outbox relay (PHASE SEARCH-15)` | `search-indexer.service.ts` (+212/−29) |

**Patches applied:** `05-p15-tracked.patch` (18,468 B, `git apply --check` clean — tree was byte-equal to the FF result). **New files copied:** 5 (migration.sql + 4 outbox sources), SHA-256 verified identical to source.

**Conflicts:** none (fast-forward + clean patch application; no manual conflict resolution was needed).

**Migrations / ownership:** single new core migration `20261107090000_search_index_outbox`, ordered after existing latest core migration `20261103090000_trash_item_soft_delete`; no name collisions across all sources (`git ls-tree` checked); core DB owner only; no other DB owner mixed; **no migration was executed against any database** — validation was static (`prisma validate` with a dummy URL, no connection).

**Commits skipped / sources excluded (all preserved):** see §B disposition + §C analyses; every exclusion reason = *stale*, *duplicate*, *temporary/generated*, or *unrelated* — none discarded, all evidence in `E:\Ariya-Consolidation-Evidence\`.

**Features preserved but deferred:** the target's own uncommitted work (Case B), brand/D1/f084a/1f416 dirty states, quarantine snapshots, mirror checkpoints — each exported as patch/status/hash evidence and left byte-for-byte in its source location.

**Unresolved integration work:** none within the integration branch. Target adoption requires operator action (§G).

## E. Provenance

| Integrated feature/files | Origin | Origin ref/commit | Integration commit | Validation |
| --- | --- | --- | --- | --- |
| Search contract stabilization, PDF/letter route fixes, minio policy (10A–10C) | shared repo lineage | `release/correspondence-search-10a` `ed590e4` | FF (in `ac9cea2` history) | API tsc/jest baseline-equal |
| Official letter date searchable (P11) | `E:\Ariya-Dev` shared lineage | `c1a7405`/`97e653b` | FF | same |
| Correspondence P12 real-PostgreSQL acceptance | shared lineage | `0d20bcd`/`97e653b` | FF | e2e specs present |
| Correspondence semantics/relevance/BCC isolation (P13) | `E:\p13-wt` | `791d441` | FF | `CorrSearchView.p13.spec.tsx` |
| Prefix tsquery, incremental Persian search, intent layer, `scope=all` (P14) | `E:\p14-wt` | `a98b525`…`ac9cea2` | FF | API 266/266, web 73/73 |
| Phase 15 outbox schema + migration | `E:\p15-wt` (uncommitted) | working tree @ `ac9cea2` | `98fa4a6` | `prisma validate` ✓ |
| Phase 15 outbox services + relay | `E:\p15-wt` (uncommitted) | working tree | `a9bf046` | ESLint ✓, tsc ✓ |
| Phase 15 indexer wiring | `E:\p15-wt` (uncommitted) | working tree | `56f93f0` | jest 266/266 ✓ |
## F. Validation

All gates ran inside `E:\Ariya-Consolidation` (the branch tree itself). Dependencies were mounted as directory junctions (root/`apps/web` → `E:\Ariya-Dev\node_modules`; `apps/api` → `E:\p15-wt\node_modules`); gitignored `apps/api/src/generated/` (Prisma output) was copied from `E:\p15-wt` because schema bytes are identical. Baselines were run in `E:\p15-wt` for honest comparison (logs `14-*`, `15-*` in the Evidence dir).

| Gate | Command (essence) | Exit | Result | Baseline comparison |
| --- | --- | --- | --- | --- |
| Git whitespace | `git diff --check ac9cea2..HEAD` | 0 | no issues | n/a |
| API TypeScript | `tsc --noEmit` (apps/api) | 2 | **1202 errors — exactly equal to p15-wt baseline (1202)**; only `src/search` has 1 pre-existing `TS7016 class-validator` (also in baseline) | **no regression** |
| Web TypeScript | `tsc --noEmit` (apps/web) | 0 | **0 errors** | n/a |
| API tests | `jest src/search src/architecture-boundaries --runInBand` | 1 | **Suites 10/12 passed; Tests 266/266 passed**; 2 suites fail at import (`intent-resolver`, `search.service`) = **identical pre-existing baseline failures** (broken dependency install: `rxjs/operators`/ESM resolution) | **identical to baseline (10/12, 266/266)** |
| Web tests | `jest CoreGlobalSearch CorrSearchView search-api --runInBand` | 0 | **5/5 suites, 73/73 tests passed** | n/a |
| ESLint (changed code) | `eslint src/search src/architecture-boundaries.spec.ts` | 0 | clean | n/a |
| Prisma schema | `prisma validate --schema apps/api/prisma/core/schema.prisma` (dummy `CORE_DATABASE_URL`, **no DB connection**) | 0 | schema valid | n/a |
| Prettier | `prettier --check` on the 5 recovered files | 1 | flagged — **but untouched baseline files (`search.service.ts`, `prefix-query.ts`, `correspondence.service.ts`) and the source files in `E:\p15-wt` fail identically** → repo-wide pre-existing style deviation; recovered files kept byte-identical to source (no silent reformatting) | pre-existing |
| Migration conflict | `git ls-tree ac9cea2 …/core/migrations` + new name | 0 | no collision; ordering valid | n/a |
| Target fingerprint | re-hash `-uall` status | 0 | **identical to before** | n/a |

**Failures/skips:** the 2 API suites and the 1202 tsc errors are **environment/dependency pre-existing issues reproduced identically on the source worktree** — not introduced by consolidation. Phase 15 has **no dedicated unit suite**; its integration is validated by compilation, ESLint, schema validation and the full search suite. Real-PostgreSQL acceptance (P12/P14-style e2e against a disposable DB) was **not run** — prohibited against dev/shared databases in this run; Phase 15 freshness claims must not rest on unit tests alone.

## G. Target update status

# `CONSOLIDATED_BRANCH_READY_FOR_TARGET_ADOPTION`

**What is physically present in `E:\Ariya-Dev`:** exactly its original state — branch `ui-redesign` @ `bb47450`, its 958-entry dirty working tree untouched (fingerprint identical), all original worktrees untouched. The repository's Git history now additionally contains the reachable branch `consolidation/ariya-dev-latest-20261107` (tip = this report's commit; parent chain `... -> bb47450 -> ... 23 phase commits ... -> ac9cea2 -> 98fa4a6 -> a9bf046 -> 56f93f0 -> <report>`), registered external worktree `E:\Ariya-Consolidation`.

**What exists only on the integration branch:** all Phase 10A–14 commits and the 3 Phase 15 commits; `ui-redesign` at `bb47450` does not contain them.

**Exact adoption commands for the operator (run only after the existing local changes in `E:\Ariya-Dev` are committed or otherwise handled):**

```powershell
cd E:\Ariya-Dev
# Case B1 — ui-redesign still at bb47450 (fast-forward):
git merge --ff-only consolidation/ariya-dev-latest-20261107
# Case B2 — ui-redesign has moved on with your own commits (true merge):
git merge consolidation/ariya-dev-latest-20261107
```

The checked-out `E:\Ariya-Dev` working tree has **not** been updated by this run — adoption is an operator decision once the pre-existing 958-entry dirty state is handled.

## H. Preservation evidence

- **Sources not modified:** target status fingerprint before/after identical (`A661866939E73D55...`); all branch refs unchanged (`ui-redesign=bb47450`, `phase/search-13=791d441`, `phase/search-14=ac9cea2`, `phase/search-15=ac9cea2`, `feature/aria-brand-identity=3562990`); dirty counts unchanged (`p15-wt=4`, `brand=384`, `D:\1=832`, `f084a=16`, `1f416=30`). Only read-only Git commands (`status/diff/log/rev-parse/cat-file/hash-object/ls-tree/merge-base`) plus evidence export were used against sources.
- **No reset/clean/stash/checkout-restore/`add .`/amend/rewrite/force-push** was executed against any source repository or worktree (none of the forbidden commands appear against a source in this run). The only history edit is finalizing this report's own docs commit on the consolidation branch, which touches no source.
- **Dirty files preserved:** full patches exported — `01-target-tracked.patch` (4.5 MB), `04-d1-tracked.patch` (3.9 MB), `03-brand-tracked.patch` (0.9 MB), `05-p15-tracked.patch`, `06-f084a-tracked.patch`; statuses exported with `-uall`; **964 target untracked source files SHA-256-hashed** (`02-target-untracked-sha256.txt`, excluding generated `dist-staging`, DB backups and logs).
- **Active worktrees not overwritten:** no file in any source worktree was written; `E:\p15-wt` still shows its original 4 dirty paths.
- **No unrelated work deleted:** every discovered source has a section B disposition; quarantine (360 commits) and mirror (322 refs) catalogs exported (`08-...`, `09-...`).
- **No secrets copied:** `.env` files, DB dumps (`backups/*.sql`), keys and logs were excluded from integration and hashing (names only).
- **No database written:** only `prisma validate` with a dummy URL; no `migrate dev/deploy/resolve`; `ariya-dev-postgres`, `aria-erp-postgres` untouched.
- **No deployment, no push, no credential change:** no network push/pull/tag operations were performed.

## I. Final Git evidence

- **Repository / worktree:** `E:\Ariya-Dev` (the repository) hosts the registered external worktree `E:\Ariya-Consolidation`, checked out on branch `consolidation/ariya-dev-latest-20261107`.
- **Branch start (target's original tip):** `bb47450c3693caa384eb8d853a43ea61b7cddf17` (`ui-redesign`).
- **Branch tip before this report commit:** `56f93f06ffaa0846222ddf8246c0a563b5d57392`.
- **`git log --oneline bb47450..56f93f0` returns 23 commits** (oldest first):

| # | Commit | Subject |
| --- | --- | --- |
| 1 | `c6d32e7` | feat(search): stabilize the platform search-source contract (PHASE SEARCH-CORRESPONDENCE-10A) |
| 2 | `e230197` | chore(minio): record the least-privilege identity the API runtime actually needs |
| 3 | `000f0af` | fix(correspondence): target the letter route this release's own web app serves |
| 4 | `cb08919` | fix(correspondence): load the PDF parser by path so the compiled build can find it |
| 5 | `d84fe96` | docs(correspondence): record the phase-10A release, runtime image, and PDF-worker fix (PHASE SEARCH-CORRESPONDENCE-10A) |
| 6 | `0463a40` | docs(correspondence): record the phase-10A report commit hash |
| 7 | `bf903e2` | docs(correspondence): record the phase-10B reproducible build, rehearsals, and disposable-stack acceptance (PHASE SEARCH-CORRESPONDENCE-10B) |
| 8 | `fcec59d` | docs(correspondence): record the phase-10B report commit hash |
| 9 | `461d7ac` | docs(correspondence): correct the docker-images size note in the phase-10B report |
| 10 | `e8f304e` | docs(correspondence): add the Phase 10C production-deployment and live-acceptance report (PHASE SEARCH-CORRESPONDENCE-10C) |
| 11 | `ed590e4` | docs(correspondence): record the Phase 10C report commit hash |
| 12 | `c1a7405` | feat(correspondence): make the official letter date searchable (PHASE SEARCH-CORRESPONDENCE-11) |
| 13 | `0557d7d` | docs(correspondence): record the Phase 11 report commit hash (c1a7405) |
| 14 | `0d20bcd` | test(correspondence): accept the official letter date on real PostgreSQL (PHASE SEARCH-CORRESPONDENCE-12) |
| 15 | `97e653b` | docs(correspondence): record the Phase 12 commit hash (0d20bcd) |
| 16 | `791d441` | fix(correspondence): complete correspondence search semantics, relevance, BCC isolation and client contract |
| 17 | `a98b525` | feat(search): make Persian search incremental with a final-token tsquery prefix arm (PHASE SEARCH-14) |
| 18 | `d0ba83f` | feat(web): group incremental search results by source and offer server-verified destinations (PHASE SEARCH-14) |
| 19 | `8bb4686` | test(search): pin prefix search and scope=all acceptance on real PostgreSQL (PHASE SEARCH-14) |
| 20 | `ac9cea2` | docs(search): record the Phase 14 acceptance commit hash (8bb4686) |
| 21 | `98fa4a6` | feat(search): add the durable search-index outbox schema and core migration (PHASE SEARCH-15) |
| 22 | `a9bf046` | feat(search): add the durable search-index outbox writer, background relay and module (PHASE SEARCH-15) |
| 23 | `56f93f0` | feat(search): wire the search indexer to the outbox relay (PHASE SEARCH-15) |

- **This report commit:** the docs commit that adds `docs/reports/ARIYA-DEV-CONSOLIDATION-REPORT.md` on this branch (tip after `56f93f0`); message prefix `docs(consolidation):`.
- **Remote / push state:** no ref was pushed; the branch exists only in the local repository and its registered external worktree.
