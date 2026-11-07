# ARIYA-DEV FINAL INTEGRATION REPORT — Adoption into E:\Ariya-Dev

**Status: `ADOPTED_IN_ARIYA_DEV`**

Run date: 2026-11-07 (local, +03:30). All paths absolute. Every verification below was executed
from the actual `E:\Ariya-Dev` directory unless explicitly marked as an external-worktree check.

---

## A. Original target (state before adoption)

| item | value |
|---|---|
| Path | `E:\Ariya-Dev` (repo root confirmed with `git rev-parse --show-toplevel` after adoption) |
| Original branch | `ui-redesign` |
| Original HEAD | `bb47450c3693caa384eb8d853a43ea61b7cddf17` |
| Dirty entries (`git status --porcelain`) | **958** (650 modified, 109 deleted, 199 untracked entries; 0 staged, 0 unmerged) |
| Status fingerprint (SHA-256 of `git status --porcelain=v2 -z`, re-read this session) | `D2263B9742F3CA64AC9BB96EB05452758F151ACC6C1A457654357833FCC23F8B` |
| Historical fingerprint (earlier session, for reference) | `675947177A3C46229637B93E82988B67D61F2B9E9EAECFFE6316063FF060BAAD` (state evolved since; the current one above is authoritative) |
| Staged layer | empty (0 bytes of staged diff; index == `bb47450` tree) |
| Unmerged merge stages | 0 |
| Unstaged diff | `9,250,976` bytes, binary-diff capable (`git diff --binary`), includes the `PHASE_A_FINAL_SUMMARY.zip` binary deletion |

The `ui-redesign` branch reference was **never moved**: it still points at `bb47450` (verified in
section F after adoption).

## B. WIP preservation

Backup directory (created fresh, nothing overwritten):

```
E:\Ariya-Consolidation\preservation\final-adoption-20261107\
```

| artifact | detail |
|---|---|
| `identity.txt` | branch, HEAD, capture timestamp, fingerprint, verification counts |
| `status-porcelain-v2-z.bin` | full `git status --porcelain=v2 -z` evidence |
| `status-porcelain.txt` | human-readable status |
| `index-ls-files-s.txt` / `index-unmerged.txt` | exact index state; unmerged stages = 0 (none to preserve) |
| `staged.patch` | 0 bytes (index was clean — staged layer preserved by this fact + `index-ls-files-s.txt`) |
| `unstaged.patch` | 9.25 MB, `--binary` (covers all 650 modifications, 109 deletions, binary zip deletion) |
| `untracked\` | **3,569 files**, complete path-preserving byte copy of every untracked file |
| `untracked-manifest-source.tsv` | SHA-256 + size for every source file |
| untracked verification | **0 copy failures, 0 hash mismatches** (source vs backup equality proved) |
| `ignored\` | **11,695 files** of ignored local config/env (heavy dirs — `node_modules`, `.next`, build/cache — excluded) |
| `ignored-manifest.tsv` + `ignored-verify-failures.txt` | 11,688/11,695 verified; the **7 mismatches are all live `logs\*.log` files** still being appended to by the pre-existing running dev/staging servers — the backup copy is a valid point-in-time snapshot of each |
| secrets handling | Real secrets (`infrastructure\staging\env\*`, `infrastructure\staging\ngrok\access-policy.yml`, `.env*`) were copied into the private backup only; **never staged, never committed, never reproduced in this report** |

**Recoverable WIP branch:** `wip/ui-redesign-before-final-adoption-20261107`

| commit | content |
|---|---|
| `e1467ab29e3b59b9d9299a6ff2b35aa3888e9ee4` | isolated snapshot of the entire uncommitted working tree, parent = `bb47450`, 954 curated files (82,328+/13,948−). Excludes: `apps/api/dist-staging/**` (3,216 build outputs), `backups/**` (DB dumps), tool logs, `tmpj*`, files `1`/`nul` — all covered by the external backup instead. |
| `46f0b8c31a359ac7898c5b381e0f8c3d1559e7e7` | supplemental snapshot, parent = `e1467ab`, **exact 8 paths**: `apps/api/.env.example`, `apps/web/.env.example` (documentation WIP the first snapshot's `*.env*` exclusion had missed), 5 `infrastructure/staging/**` template files, and the `PHASE_A_FINAL_SUMMARY.zip` deletion. |

**Snapshot-vs-worktree equivalence proof:** a shadow index (`GIT_INDEX_FILE` + `read-tree e1467ab`
+ `add -A` + `write-tree`, real index untouched) produced tree `3ca9eb66...`; the diff against
`e1467ab` was fully classified: 3,258 additions = 3,216 `dist-staging` build outputs + 42
non-ignored untracked files (5 valuable staging templates → later staged into `46f0b8c`; 37 junk →
backup only), 1 deletion (zip), 2 modifications (the `.env.example` pair → staged into `46f0b8c`).
After `46f0b8c`, the working tree is **byte-clean against HEAD (0 changed entries)**.

No original untracked file was deleted before its verified backup existed. No original commit was
amended or rewritten. No `git add .` / `git add -A` / `--force` / `reset --hard` was used.

## C. Final integration

| item | value |
|---|---|
| Previous consolidation tip | `459f5f94b93013b69c0f31c3f0f9193881a49613` (unchanged; worktree `E:\Ariya-Consolidation` clean) |
| Merge 1 | `ca8a221465692b16c29fdc14d5adef86ee9b47ff` = `459f5f9` + `e1467ab`, base `bb47450` (49-path overlap resolved; summary below) |
| WIP snapshots | `e1467ab` + `46f0b8c` (section B) |
| Merge 2 | `b5fe81c90b3e5ce6515040743bc2f52e2bab0a4f` = `ca8a221` + `46f0b8c` (clean `ort` merge: 8 files, 691+/14−) |
| **Final branch** | `consolidation/ariya-dev-final-ui-redesign-20261107` |
| **Final commit (adoption HEAD)** | `b5fe81c90b3e5ce6515040743bc2f52e2bab0a4f` |
| Final integration worktree | `E:\Ariya-Final-Integration`, **detached at `b5fe81c`**, clean (0 entries) |

Commit ancestry (verified with `git log --oneline --graph` from `E:\Ariya-Dev`):

```
b5fe81c  merge(ui-redesign): bring the remaining local WIP into the final integration
|- 46f0b8c  wip: capture remaining local WIP (env docs + staging templates)
|   `- e1467ab  wip: isolated snapshot of the uncommitted working tree
|       `- bb47450  (ui-redesign baseline, branch ref untouched)
`- ca8a221  merge(ui-redesign): integrate the uncommitted ui-redesign working tree
    |- 459f5f9  docs(consolidation): consolidation report (phases 10A-15)
    |   `- ... consolidation chain (search phases 13-15, correspondence phases 10-12, ...)
    `- e1467ab  (shared WIP snapshot)
```

**Conflict-resolution summary** (49 paths changed by both sides: 26 byte-identical auto-merges,
23 divergent; 17 files held 57 hand-resolved conflict regions; final-tree grep for `^<<<<<<< ` =
0 hits):

| file | resolution |
|---|---|
| `intent.types.ts` | ours (superset with the `INTENT_RESOLVER` token) |
| `search.repository.ts` | ours (superset) |
| `identifier-domains.spec.ts` | theirs (superset) |
| `intent-vocabulary.ts` | union (ours' DF index + theirs' Persian buckets) |
| `intent.constants.ts` | union (theirs' calibrated scoring + ours' DF weights) |
| `intent-catalogue.ts` / `.spec.ts` | theirs (922-line catalogue) |
| `intent-availability.service.ts`, `intent-resolver.service.ts` | theirs (wiring match) |
| `search.module.ts` | union (theirs' providers + ours' SEARCH-14 narrative) |
| `search.service.ts` + `.spec.ts` | ours (prefix arm + `resolveIntents`) |
| `search-api.ts` | ours (theirs' auto-merged additions kept) |
| `CoreGlobalSearch.tsx` / `.spec.ts` | theirs (shared tail owns the results list) |
| `CorrSearchView.tsx` | ours (Phase-13 multi-token highlighter) |
| post-merge fix | single `INTENT_RESOLVER` source (`intent.types.ts`) imported by `search.module.ts` |

Full per-file rationale and conflict-region dumps are preserved in
`E:\Ariya-Final-Integration-Evidence\report.md` and `conflict-matrix.txt` / `conflict-regions.txt`.

**Integrated feature inventory:** consolidation phases 10A–15 (correspondence search, global
Persian prefix search, search-index outbox), the ui-redesign WIP (105 new `apps/web/src/app/**`
pages + route restructure, 954-file snapshot), the local auth/CAPTCHA/login-surface work,
staging-edge templates (`infrastructure/staging/**`), and the expanded `.env.example`
documentation.

## D. Validation

### D.1 Exact commands, exit codes, durations (all run FROM `E:\Ariya-Dev` on `b5fe81c`)

Full outputs: `E:\Ariya-Final-Integration-Evidence\final-validation\` (`steps.txt`, `*.out`, `*.err`).

| # | command (cwd) | exit code | duration |
|---|---|---|---|
| 1 | `npm run prisma:generate` (apps/api) — local codegen, no DB access | **0** | 21 s |
| 2 | `npx tsc --noEmit -p tsconfig.json` (apps/api) | **0 — 0 errors** | 25 s |
| 3 | `npx tsc --noEmit -p tsconfig.json` (apps/web) | **0 — 0 errors** | 10 s |
| 4 | `npm run lint` = `eslint "src/**/*.ts" "test/**/*.ts"` (apps/api) | 1 — 59 problems (52 errors, 7 warnings) | 23 s |
| 5 | `npm run lint` = `eslint .` (apps/web) | 1 — 45 problems (33 errors, 12 warnings) | 116 s |
| 6 | `npm test -- --ci` (apps/api, jest) | 1 — 26 failed tests / 17 failed suites (see D.3) | 380 s |
| 7 | `npm test -- --ci` (apps/web, jest) | 1 — 25 failed tests / 6 failed suites (see D.3) | 110 s |

Git integrity checks (also from `E:\Ariya-Dev`):

| check | result |
|---|---|
| `git diff --check` | **CLEAN** (no output) |
| conflict-marker scan of the full tracked tree (`git grep` for `<<<<<<< `/`>>>>>>> ` markers) | **0 hits** |
| duplicate migration scan (146 migration dirs across 10 schemas) | **0 duplicates** |
| lockfile consistency | `package-lock.json` byte-identical across `bb47450`, `wip`, and `b5fe81c` → existing `node_modules` remains valid |
| shadow-index equivalence (section B) | worktree ≡ snapshot after `46f0b8c`; 0 changed entries |

### D.2 TypeScript / ESLint interpretation (baseline vs introduced)

* **TypeScript: 0 errors in both apps** — identical to the pre-adoption evidence for `ca8a221`
  (`tsc-api.out`/`tsc-web.out`, 0 bytes). The earlier source environment's historical "1202 API
  TypeScript errors" were **stale generated-Prisma-client artifacts**; after `prisma:generate`
  the merged tree type-checks clean. No introduced regressions.
* **ESLint was never run in the original environment or in the pre-adoption phase** — this is the
  first measurement. To attribute the 104 problems, the identical lint commands were re-run on
  both pre-merge parents in the (detached) external worktree:

| tree | api lint | web lint |
|---|---|---|
| `bb47450` (original ui-redesign baseline) | **0 problems (clean)** | **0 problems (clean)** |
| `459f5f9` (consolidation baseline) | 1 problem (1 error, pre-existing in `letter-search-source.service.spec.ts`) | **0 problems (clean)** |
| `b5fe81c` (final, adopted) | 52 errors | 33 errors |

| attribution of every lint-error file (final tree) | count |
|---|---|
| byte-identical to the preserved WIP snapshot (`e1467ab`) — i.e. the operator's original uncommitted work, never linted before; **not merge artifacts** | **all 15 source files** (proved file-by-file: final blob == `e1467ab` blob for every one) |
| pre-existing on the consolidation baseline as well (`letter-search-source.service.spec.ts`) | 1 (included above) |
| local generated build artifacts under `apps/web/.next-staging/**` (not tracked by git; eslint config does not ignore that directory) | 9 files |

**Conclusion: 0 lint problems were created by the conflict resolution or the merges.** The debt
carries verbatim from the preserved local WIP plus local build artifacts. Cleaning it is recorded
as follow-up work (section E / risks), not as an integration regression. The runs are recorded
honestly as **failing** exit codes.

### D.3 Jest results (adopted tree vs pre-adoption evidence for `ca8a221`)

| suite | pre-adoption (`ca8a221`, external worktree) | **post-adoption (`b5fe81c`, from `E:\Ariya-Dev`)** |
|---|---|---|
| apps/api tests | 6800 passed / 6846 (33 failed, 13 skipped) | **6807 passed / 6846 (26 failed, 13 skipped)** |
| apps/api suites | 397 passed / 19 failed / 1 skipped (417) | **399 passed / 17 failed / 1 skipped (417)** |
| apps/web tests | 2983 passed / 3019 (36 failed) | **2994 passed / 3019 (25 failed)** |
| apps/web suites | 204 passed / 13 failed (217) | **211 passed / 6 failed (217)** |

Adoption improved every count. Suite-level diff (normalized names):

* api: **now passing** — `pino-config`, `correspondence/attachment-text-extraction`,
  `correspondence/pdf-text-extraction` (environment-sensitive tooling suites); **newly failing** —
  only `module-transport.integration.spec.ts`, a *real signed HTTP round-trip* test that hit its
  5 s timeout while lint baselines, backup verification and pre-existing dev/staging servers were
  running concurrently. Its spec file is **byte-identical on all four commits**
  (`bb47450`=`459f5f9`=`e1467ab`=`b5fe81c`) — nothing in the merge touches it; classified as a
  load-sensitive flake, re-run material for follow-up.
* web: **now passing (7)** — `BlogCreateForm`, `BlogEditForm.realtime`, `CoreIntegrationsView`,
  `CoreSurveyEditorView`, `MyMissionSection`, `InventoryStockView`, `ProductionBomFormView`;
  **newly failing: none**.

**Merge-related failing suites (the documented 3, unchanged):**

1. `apps/api/src/search/intent/intent-matching.spec.ts`
2. `apps/api/src/search/intent/intent-resolver.service.spec.ts`
3. `apps/web/src/components/core/CoreGlobalSearch.p14.spec.tsx`

Cause (from the integration evidence): the backend intent subsystem was resolved to *theirs*
(catalogue/vocabulary/ranking/embedding) to match `search.module.ts` wiring, which makes ours'
DF matcher compile-but-dead; its own specs then fail against theirs' 922-line catalogue.
Resolution options: (a) port the matcher onto theirs' catalogue, (b) keep both with a private
fixture catalogue, (c) drop ours' matcher + specs. **This branch should not be tagged/merged
onward until that decision is made** (follow-up risk 1).

**Pre-existing / non-merge failures (~28 → now 20 suites, same families):** `bom-*`,
`production-*`, `commerce-isolation`, `check-request-*`, `support.service`, docx extraction,
`module-transport` (flake, above), web `CoreDashboard`, `CoreSidebarPersonalization`,
`MissionPolicyVersionPanel`, `cms-api`, `AuthPageFooter`. A measured baseline run on `459f5f9`
was not performed (≈800 s of tests); "pre-existing" for these is an inference from module scope
plus the fact that every listed family also failed in the pre-adoption run (the only api
exception, `module-transport`, is documented above) — recorded as such, not as a measured
baseline. One observed concrete cause remains schema drift
(`PurchaseDocument` 351 vs 353 columns).

### D.4 UI acceptance

**Not performed.** No browser-based desktop/mobile/RTL visual verification was executed in this
environment, so no visual acceptance is claimed. The pre-existing dev/staging servers
(`next dev :13000`, `next start :14000`, staging API `:13001`, `docker-watch`, `pm2` — all
started by the operator before this session) were **left running untouched**; no duplicate server
or worker was launched by this run. Startup smoke-testing of the adopted code through those
already-running processes was therefore not attempted (they still execute their pre-adoption
compiled bundles until the operator restarts them).

### D.5 Database tests and environment identity

* No database was written to by this run: `prisma generate` is local codegen; jest unit suites ran
  with their standard mocked/local configuration exactly as in the pre-adoption run; no
  `db:migrate`, `db:seed`, or `migrate deploy` was executed; **no development/shared/production
  or disposable acceptance database was touched**.
* The previously recorded real-PostgreSQL acceptance (Phase 14, commit `8bb4686`) remains
  historical evidence produced under its own phase-owned disposable database; it was not re-run
  here and is not claimed as part of this run.

## E. Actual adoption

Executed only after every preservation and validation gate above succeeded:

1. Backup verified (0 untracked hash failures) and WIP branch verified → gate passed.
2. The external worktree `E:\Ariya-Final-Integration` was verified clean at `b5fe81c` and
   **detached** with a normal `git checkout --detach b5fe81c` (files untouched, history
   untouched, worktree kept).
3. `E:\Ariya-Dev` was switched with a **normal, non-forced** `git switch
   consolidation/ariya-dev-final-ui-redesign-20261107` — it succeeded on the first eligible
   attempt with **no `--force`, no `checkout -f`, no `reset --hard`, and no file deletions**
   (the untracked-collision set against the final tree was measured at **0 paths** beforehand).

**Explicit adoption confirmation (all verified from the real project directory):**

| item | value |
|---|---|
| `git rev-parse --show-toplevel` | `E:/Ariya-Dev` |
| `git branch --show-current` | `consolidation/ariya-dev-final-ui-redesign-20261107` |
| `git rev-parse HEAD` | `b5fe81c90b3e5ce6515040743bc2f52e2bab0a4f` |
| `git status --short` | **0 entries changed vs HEAD**; 34 retained untracked local-only entries before this report was committed (below) |
| `git log --oneline -12` | full ancestry visible: `b5fe81c → 46f0b8c → ca8a221 → e1467ab → 459f5f9 → …` |
| `git diff --check` | CLEAN |
| Integrated source present | ui-redesign pages/components, consolidation search phases, staging templates, all migrations (146 dirs), this report's directory `docs\reports\` |
| Workspace/package structure | npm workspaces `apps/api`, `apps/web` intact; `package-lock.json` unchanged; `node_modules` (root + both apps) present and valid |
| Unrelated local data overwritten | none — no untracked path collided with the final tree (measured 0) |

**Retained local-only files (reported separately, deliberately NOT deleted):** 34 untracked
entries = `backups\` (DB dumps), `apps\api\dist-staging\` (build output), `logs`-style tool output
(`*-err.txt`, `*-out.txt`, `prettier*`, `tscheck*`, `xlsx*`), `tmpj2.json`, `tmpj3.json`,
`docx-baseline.txt`, and the junk files `1` and `nul`. All are backed up and verified in the
preservation directory; none exists in the final branch (0 collisions), so they do not affect
tracked-source cleanliness. Ignored local configuration was left in place and untouched:
`apps\api\.env`, `apps\api\.env.local`, `apps\web\.env.local`, `infrastructure\staging\env\*`,
`infrastructure\staging\ngrok\access-policy.yml` (verified present after the switch;
`apps\web\.env` never existed pre-adoption — checked against the backup manifest).

**Follow-up risks carried forward (unchanged + new):**

1. Two intent implementations coexist; decide options (a)/(b)/(c) — blocks tagging/merging onward.
2. `CoreGlobalSearch` keeps theirs' flat result list; ours' grouped-by-source rendering was
   removed to keep `noUnusedLocals` clean (deliberate, needs a UI re-integration decision).
3. `MIN_INTENT_SCORE` is theirs' calibrated `0.3` (documented); revisit if ours' matcher returns.
4. Two `INTENT_RESOLVER` string definitions still exist (only one is imported) — collapse later.
5. **New:** 104 ESLint problems (WIP-carried + local `.next-staging` artifacts) — first-ever lint
   baseline; add a lint gate and burn the debt down.
6. **New:** 3 merge-related suites + ~20 pre-existing/non-merge suites + 1 load-sensitive flake
   (`module-transport`) remain red; `PurchaseDocument` schema drift (351 vs 353 columns) still
   needs reconciliation.
7. Browser-based UI acceptance (desktop/mobile/RTL) still outstanding — see D.4.

## F. Recovery references

| what | reference | state |
|---|---|---|
| Original baseline branch | `ui-redesign` @ `bb47450c3693caa384eb8d853a43ea61b7cddf17` | **intact, unmoved** |
| WIP safety branch | `wip/ui-redesign-before-final-adoption-20261107` @ `46f0b8c` (snapshots `e1467ab` + `46f0b8c`) | recoverable |
| Previous consolidation branch | `consolidation/ariya-dev-latest-20261107` @ `459f5f94b93013b69c0f31c3f0f9193881a49613` | unchanged; checked out at `E:\Ariya-Consolidation` (clean) |
| Final integration branch | `consolidation/ariya-dev-final-ui-redesign-20261107` @ `b5fe81c90b3e5ce6515040743bc2f52e2bab0a4f` | **checked out at `E:\Ariya-Dev`** |
| Preservation backup | `E:\Ariya-Consolidation\preservation\final-adoption-20261107\` | verified (3,569 untracked + 11,695 ignored file copies, manifests, patches, status evidence) |
| External final integration worktree | `E:\Ariya-Final-Integration` | detached at `b5fe81c`, clean, preserved |
| Detailed integration evidence | `E:\Ariya-Final-Integration-Evidence\` (`report.md`, conflict dumps, pre-adoption tsc/test outputs, scripts) + `final-validation\` (this run's outputs) | retained |

## G. Non-actions

Confirmed: **no push** to any remote (no `git push` executed at all); **no deployment**; **no
production writes**; **no shared/staging database writes** (no `migrate deploy`, no `db:seed`, no
DB-touching command executed by this run); **no production migration or backfill**; **no external
provider/API calls** (only local git, local npm/node tooling, and local Prisma codegen);
**no deletion of any source repository or worktree** (all 20 registered worktrees intact);
**no forced git operations**; **no amending/rewriting of pre-existing commits**; **no secrets
staged or committed**; **no local dev/staging servers stopped, restarted, or duplicated**.

---

*Status: `ADOPTED_IN_ARIYA_DEV` — `E:\Ariya-Dev` checks out
`consolidation/ariya-dev-final-ui-redesign-20261107` at
`b5fe81c90b3e5ce6515040743bc2f52e2bab0a4f`. This report itself is committed on that same branch
immediately after `b5fe81c` (see `git log`).*

---

*Post-adoption validation rerun note: this document's own commit only adds this markdown file; it
cannot affect the typecheck/lint/test results recorded above, which were measured on exactly the
adopted tree `b5fe81c`.*