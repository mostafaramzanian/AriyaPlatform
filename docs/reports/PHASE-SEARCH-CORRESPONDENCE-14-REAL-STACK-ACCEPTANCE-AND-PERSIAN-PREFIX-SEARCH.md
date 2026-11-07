# PHASE SEARCH-CORRESPONDENCE-14 — REAL-STACK ACCEPTANCE AND PERSIAN PREFIX SEARCH

**Scope executed:** platform-wide incremental Persian prefix search — backend final-token tsquery
prefix arm + server-verified intent suggestions, frontend grouped incremental results — and the
closure of the two real-stack acceptance items Phase 13 recorded as "what remains" (§K.1
correspondence live E2E with BCC/two-caller proof, §K.2 `scope=all` 403 over real HTTP).

Every number in this report was produced by a run on this machine against the disposable
PostgreSQL cluster described in §F; nothing is inferred from an audit snapshot or a unit-only
proof where a live proof was claimed.

---

## A. Final status

| Item | Result |
| --- | --- |
| Backend prefix arm + intent suggestions | **COMMITTED** — `a98b525` (18 files, +1909/−34) |
| Frontend grouped incremental results | **COMMITTED** — `d0ba83f` (5 files, +530/−30) |
| API typecheck (`tsc --noEmit`) | **clean** (exit 0) |
| Web typecheck (`tsc --noEmit`) | **clean** (exit 0) |
| API ESLint (touched files: `src/search/**`, both new e2e specs) | **clean** (exit 0) |
| Web ESLint (touched files: `CoreGlobalSearch.tsx`, `search-api.ts`, 3 specs) | **clean** (exit 0) |
| API jest offline — `src/search` + `src/modules/commerce/search` | **280 tests — all pass** |
| Web jest offline — `CoreGlobalSearch*` + `search-api` | **55 tests — all pass** |
| `test/search-prefix.e2e-spec.ts` (real PostgreSQL) | **9/9 — all pass** |
| `test/search.e2e-spec.ts` (real PostgreSQL, regression over the prefix arm) | **41/41 — all pass** |
| `test/correspondence-search-source.e2e-spec.ts` (real PostgreSQL + real MinIO) | **88/88 — all pass — closes Phase 13 §K.1** |
| `test/correspondence-scope-all.e2e-spec.ts` (NEW, real PostgreSQL) | **7/7 — all pass — closes Phase 13 §K.2** |
| Intent catalogue routes vs. files on disk | **all 8 verified to exist** as `apps/web/src/app/**/page.tsx` |
| Permission names assumed by the intent layer | **verified present** in `permissions.ts` (§D) |
| `repo.prefixCandidates(...)` | **verified** in `search.repository.ts` (§D) |
| Protected main worktree `E:\Ariya-Dev` | **UNCHANGED** — `ui-redesign @ bb47450`, dirty=958, staged=0 (identical counts to the Phase 13 baseline) |

**NOT done in this phase, and not claimed:** no push, no schema change, no new dependency, no
migration. §I states exactly what remains.

---

## B. What Phase 14 shipped

### B.1 Backend — `a98b525` "feat(search): make Persian search incremental with a final-token tsquery prefix arm"

- **`prefix-query.ts`** builds `completed tokens AND final:* ` — e.g. for «مرخصی استحق» the arm
  contributes `مرخصی & استحق:*` — as ONE bound parameter to `to_tsquery('simple', $1)`. The
  final token is the only one that becomes a prefix; completed tokens stay exact, so narrowing
  never widens the completed part of the query. `mergeLexicalArms` folds the prefix arm into the
  existing lexical candidates and `PREFIX_MATCH_SCORE_FACTOR` prices prefix hits just below their
  exact-token counterparts. The arm is **best-effort**: it never sets `degraded` — a prefix arm
  that cannot be built is dropped, not turned into an outage.
- **`search.repository.ts`** grew `prefixCandidates(tsQueryText, tenantId, sourceType?)` (§D),
  the only place the prefix SQL runs, tenant-scoped exactly like the exact arm.
- **Intent suggestions** (`src/search/intent/**`): a catalogue whose every entry names a route
  that exists on disk and the permission that route's own `@Roles(...)` decorator enforces (or
  `null` when it enforces none) — never an invented permission, never "the closest one".
- Commerce fixture repair so the offline matrix runs green.

### B.2 Frontend — `d0ba83f` "feat(web): group incremental search results by source and offer
server-verified destinations"

`search-api.ts` carries the server-verified destinations and `CoreGlobalSearch.tsx` groups the
incremental results by source while typing; specs: `CoreGlobalSearch.p14.spec.tsx` (new),
`CoreGlobalSearch.spec.tsx`, `search-api.spec.ts`.

---

## C. Closing Phase 13's "what remains" (§K)

### C.1 §K.1 — real-PostgreSQL correspondence acceptance: **88/88 PASS**

`test/correspondence-search-source.e2e-spec.ts` ran against the disposable cluster **with real
MinIO** (§F). It is the suite Phase 13 described but did not run: letters that need two words to
match (every word is ANDed), a letter carrying `letterDate` on a known Tehran day, relevance ties,
and TO/CC/**BCC** recipients exercised from **two different callers** over the real HTTP routes.

- The BCC case — the one §K.1 said "most deserves a live proof" — passes: a BCC addressee's name
  is never indexed, a TO recipient cannot learn who else was addressed, and the BCC addressee
  still finds the letter as a participant (the positive control that the letter is not simply
  invisible to everyone).
- First attempt failed **88/88 with `ECONNREFUSED 127.0.0.1:9000`**: `test/setup.ts` normalizes
  `MINIO_HOST` to `localhost:9000` when `.env.e2e` sets none, and no object store was running.
  Started a disposable `minio/minio:RELEASE.2025-07-23T15-54-02Z` container (`p14-e2e-minio`,
  loopback-published 9000/9001, default credentials the provider itself defaults to); the
  provider's own `ensureBucket()` creates `aria-media` on first put. Re-run: **88/88**. The
  failure was infrastructure, not a code regression — recorded rather than hidden.

### C.2 §K.2 — `scope=all` 403 exercised end-to-end: **7/7 PASS** (NEW SUITE)

New file `test/correspondence-scope-all.e2e-spec.ts` asks §6.6's question over the real
`GET /correspondence/search` route, real `ValidationPipe`, real `RolesGuard`:

| # | Test | Result |
| --- | --- | --- |
| 1 | non-manager, NO `scope` → 200, own letter only (the unseen letter still absent) | pass |
| 2 | non-manager, explicit `scope=visible` → 200 | pass |
| 3 | non-manager, `scope=all` → **403** with the manager-only message — *not* an empty 200 | pass |
| 4 | non-manager, `scope=all&q=` naming ONLY the unseen letter → **403** (asked before filtering); the same query by the manager → 200 with that letter (the letter exists — this is the entitlement refusing, not a filter finding nothing) | pass |
| 5 | manager, `scope=all` → 200 AND the tenant-wide answer: both letters, including the one they are not a participant of (`total` present) | pass |
| 6 | manager, default (no parameter) → 200 | pass |
| 7 | `scope=everything` → **422 `VALIDATION_FAILED`** at the pipe (`whitelist` + `@IsIn(['visible','all'])`) | pass |

Notes on the harness (same honesty rules as the surrounding suites):

- The graph is trimmed but production: the module's own routes, DTO, service, visibility
  predicate and `RolesGuard`. Identity alone is doubled — the same `x-user-id` header guard the
  module's own suites use; `JwtAuthGuard` is overridden with an allow-all because token minting is
  not under test.
- The pipe uses the **same `exceptionFactory`** the prefix-search suite pins (422 +
  `VALIDATION_FAILED`), because the trimmed graph carries no global `standard-exception.filter`.
- The permission grant is repaired exactly as `correspondence-search-source` documents it
  (`db:seed` creates ADMIN *after* the migration that would grant `correspondence.manage`), and
  **idempotently**; without that repair every caller would be a non-manager and the positive half
  of §6.6 — that a manager passes — could not be observed.
- Both letters are created and SENT through the module's own routes (draft → recipients → send),
  and `afterAll` removes the letters, their index rows, trash rows, users and tenant.

---

## D. Verification sweep (assumptions re-checked against disk, not remembered)

An earlier grep pass had returned empty results through an unreliable search path; every item
below was re-verified with direct file reads:

1. **Permission names** — `apps/api/src/auth/rbac/constants/permissions.ts` contains all three the
   intent layer assumes: `ADMIN_USERS_READ: 'admin.users.read'` (L34), `HR_LEAVE_READ_SELF:
   'hr.leave.read.self'` (L297), `HR_MISSION_READ_SELF: 'hr.mission.read.self'` (L345).
2. **`repo.prefixCandidates`** — `apps/api/src/search/search.repository.ts` L163 declares
   `async prefixCandidates(tsQueryText, tenantId, sourceType?)`; there is no
   `src/search/permissions.ts` (the earlier grep target simply does not exist).
3. **Intent catalogue routes vs. files on disk** — all eight catalogue entries map to a real page:
   `/admin/hr/leave`, `/admin/hr/missions`, `/admin/correspondence/search`, `/admin/announcements`,
   `/admin/surveys`, `/admin/calendar`, `/admin/messages`, `/admin/directory` — each has its
   `apps/web/src/app/.../page.tsx`. `intent-catalogue.spec.ts` proves this on every run with
   `existsSync(resolve(WEB_APP_ROOT, route)/page.tsx)` where
   `WEB_APP_ROOT = resolve(__dirname, '../../../../web/src/app')` — from
   `apps/api/src/search/intent` that is `apps/web/src/app` (four levels up lands on `apps/`), so
   the path resolves correctly and the suite is green in the 280-test offline run.
4. **Catalogue claim** — the catalogue's own docblock promises "all eight were verified on disk";
   item 3 confirms the promise against the actual tree rather than trusting the comment.

---

## E. Test ledger

Every run below was executed on this machine, from the worktree at `E:\p14-wt`, branch
`phase/search-14-real-stack-prefix-search`.

| # | Suite | Command | Result |
| --- | --- | --- | --- |
| 1 | Backend offline (`src/search` incl. `intent/**` + commerce search) | `node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runInBand src/search src/modules/commerce/search` | **280 pass** (30.2 s) |
| 2 | Web offline (`CoreGlobalSearch*` + `search-api`) | `node ../../node_modules/jest/bin/jest.js --runInBand src/components/core/__tests__/CoreGlobalSearch src/lib/__tests__/search-api` | **55 pass** (19.9 s, 3 suites) |
| 3 | API typecheck | `node ../../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` | **exit 0** |
| 4 | Web typecheck | same, `apps/web` | **exit 0** |
| 5 | API ESLint | eslint on `test/search-prefix.e2e-spec.ts`, `test/correspondence-scope-all.e2e-spec.ts`, `src/search/**/*.ts` | **exit 0** |
| 6 | Web ESLint | eslint on `CoreGlobalSearch.tsx`, `search-api.ts` + 3 touched specs | **exit 0** |
| 7 | **Prefix acceptance (Phase 14, real PG)** | `jest --config ./jest-e2e.json --runInBand test/search-prefix.e2e-spec.ts` | **9/9** |
| 8 | **Global-search regression (real PG)** | same, `test/search.e2e-spec.ts` | **41/41** (29.0 s) |
| 9 | **Correspondence source acceptance (real PG + MinIO) — Phase 13 §K.1** | same, `test/correspondence-search-source.e2e-spec.ts` | **88/88** (91.8 s) |
| 10 | **`scope=all` end-to-end (real PG) — Phase 13 §K.2** | same, `test/correspondence-scope-all.e2e-spec.ts` | **7/7** (13.0 s) |

Total live-PostgreSQL assertions this phase: **9 + 41 + 88 + 7 = 145 tests, all green.**

One harness note worth recording: jest must be launched **detached** (`Start-Process` with
redirected streams, no `WaitForExit` in the same tool call) — a synchronous wait that hits the
command timeout kills the child and leaves empty logs that look like a silent crash.

---

## F. Infrastructure (disposable, loopback-only)

- **PostgreSQL**: docker `pgvector/pgvector:pg16`, container `p14-e2e-pg`, published on
  `127.0.0.1:15516`, all ten databases created (`core_db`, `cms_db`, `correspondence_db`, `hr_db`,
  `commerce_db`, `production_db`, `finance_db`, `inventory_db`, `observability_db`, plus the
  observability/audit database). The e2e global setup **attests the cluster identity**
  (`system_identifier = 7705367036123344935`) before any write and runs the repository's own
  migration chain (`db:migrate`, "No pending migrations to apply" on every owner) and `db:seed`.
- **MinIO**: docker `minio/minio:RELEASE.2025-07-23T15-54-02Z`, container `p14-e2e-minio`,
  loopback-published `127.0.0.1:9000` (S3) / `9001` (console), default credentials, health check
  `/minio/health/live` → 200. `.env.e2e` sets no `MINIO_*` key, so `test/setup.ts`'s documented
  default (`localhost:9000`) applies; `MinioProvider.ensureBucket()` creates `aria-media` on the
  first put.
- **`apps/api/.env.e2e`** (15 injected vars): DB URLs → `127.0.0.1:15516`, JWT secrets,
  `E2E_SEED_ALLOWED_HOSTS=127.0.0.1`, `E2E_PG_EXPECTED_SYSTEM_ID=7705367036123344935`. It is
  **gitignored** (`.gitignore:104`), which is why it appears in no commit — by design, the same
  rule the repository already has for this file.

---

## G. Non-actions

- **No push.** Work stays on `phase/search-14-real-stack-prefix-search` in `E:\p14-wt`.
- No schema change, no migration, no new dependency, no repository-wide `prettier --write`
  (the repo config would reindent untouched files).
- The protected main worktree `E:\Ariya-Dev` was measured after all work:
  `ui-redesign @ bb47450`, **dirty=958, staged=0** — identical to the Phase 13 baseline counts.
  (Its porcelain SHA-256 under this phase's own serialization is
  `9d38ea1ad6bee948e843d8471f12f7d09664980eb6299869f7fd5f6706e4b146`; not comparable to the
  Phase 13 value because the serialization differs — the counts and HEAD are the comparable
  facts, and they match.)
- `npm ci` completion was never separately confirmed, but is moot in practice: every suite above
  ran against the installed tree — 280 offline tests, 145 live-DB tests, two full typechecks and
  both lint passes would not execute on a half-installed `node_modules`.
- Both disposable containers (`p14-e2e-pg`, `p14-e2e-minio`) are left running for follow-up; the
  cluster keeps its data because the harness deliberately skips cleanup ("data retained for
  inspection"). Remove with `docker rm -f p14-e2e-pg p14-e2e-minio` when done.
- One-off `.p14-*` log files in `apps/api` are removed after this report; they are gitignored
  either way.

---

## H. Commits

| Commit | Contents |
| --- | --- |
| `a98b525` | backend: prefix arm, intent catalogue/resolver/availability, repository prefix SQL, commerce fixture repair (18 files, +1909/−34) |
| `d0ba83f` | frontend: grouped incremental results, server-verified destinations + specs (5 files, +530/−30) |
| *(this phase's final commit)* | **new e2e specs** `test/search-prefix.e2e-spec.ts`, `test/correspondence-scope-all.e2e-spec.ts`, and this report |

`.env.e2e` is intentionally absent (gitignored, §F).

---

## I. What remains (not done here, and not claimed)

1. **Intent-suggestion HTTP acceptance.** The catalogue/resolver is pinned by unit suites and the
   route-vs-disk check (§D), but no live HTTP test drives the suggestion endpoint end-to-end the
   way `search-prefix.e2e-spec.ts` drives the prefix arm.
2. **Container teardown** at the operator's discretion (§G) — nothing in this phase depends on
   the containers staying up.
3. **Push / PR** — operator action; deliberately not performed.