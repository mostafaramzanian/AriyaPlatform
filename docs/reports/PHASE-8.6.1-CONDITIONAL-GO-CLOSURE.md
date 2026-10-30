# PHASE 8.6.1 — THE FOUR RELEASE CONDITIONS, CLOSED OR NOT

**Date:** 2026-10-30
**Subject:** the four conditions PHASE 8.6 left open (C-1 … C-4), each one re-measured
**Environment:** this workstation — the dev Postgres at `127.0.0.1:15433`, the local `aria85` staging deployment (`127.0.0.1:8080` edge, `:23001` API), and two core databases created for this phase (`c1861_fresh`, `c1861_fresh2`)
**Decision:** **CONDITIONAL GO** — C-1 and C-2 are closed; C-3 and C-4 are closed in substance but not in the form their own acceptance criteria demand (nothing is committed, so there is no clean-clone run and no baseline to attribute the red web gate to). See §9.

Every claim below carries the command that produced it and the observed output. Where a gate was
**not** run, it says so; where a result was produced by the wrong tree, it says which tree.

---

## 1. The four conditions, and what each one now measures

| Condition | What 8.6 asked for | Result now |
| --- | --- | --- |
| **C-1** (R-1) | A supported way to create the first administrator: a fresh install where an operator provisions an administrator by a documented path, then logs in | **CLOSED** — built, run against two pristine databases, and a real login returns a token (§3) |
| **C-2** (R-3) | Approved legal text with `/terms` + `/privacy` published **or** the two links and the two sitemap entries removed until the text exists | **CLOSED by the second branch** — the references are gone, and a test now forbids advertising a page that does not exist (§4) |
| **C-3** (R-4) | The 17 untracked migration directories committed, and a fresh install from a clean clone reproducing the 8.6 fingerprints | **PARTIAL** — the 17 directories are staged and line-endings are now pinned, and a from-zero install is reproducible twice; nothing is committed, so no clean-clone run exists (§5) |
| **C-4** (R-9) | The full suite green, and the web and DB gates recorded against the release tree | **PARTIAL** — the suite is green and the web gates are recorded; two lint gates are red on files that are not this phase's, and the DB integration suites were not run (§6) |

### Files changed in this phase

| File | Change | Why |
| --- | --- | --- |
| `apps/api/src/platform/identity/admin-bootstrap/*.ts` | New: `admin-bootstrap.constants.ts`, `admin-bootstrap.config.ts`, `migration-provisioning.ts`, `admin-bootstrap.service.ts`, `admin-bootstrap.cli.ts`, `admin-bootstrap.spec.ts` | C-1: the mechanism, its guards, and the 24 tests that pin the refusals and the replay contract |
| `apps/api/package.json` | Added `admin:bootstrap` (runs the built CLI from `dist`) and `admin:bootstrap:dev` (ts-node) | The command the CLI header, the runbook and this report name has to exist, and it has to run the artifact the image ships |
| `apps/web/src/lib/sitemap-paths.ts` | New: the 13 indexable routes that actually exist | C-2: a sitemap is a claim about what the site publishes |
| `apps/web/src/app/sitemap.xml/route.ts` | Now serialises that list instead of its own | Two lists drift; one list cannot |
| `apps/web/src/lib/__tests__/sitemap.spec.ts` | New: 4 tests resolving every advertised path against the filesystem | The rule is enforced, not remembered |
| `apps/web/src/app/(auth)/register/page.tsx` | The `/terms` and `/privacy` links removed, consent + submit disabled, bilingual notice added | C-2: a visitor must not be asked to accept documents that are not published |
| `.gitattributes` | New: `*.sql text eol=lf` | C-3: a migration is bytes, and Prisma checksums bytes (§5.3) |
| 17 `prisma/**/migrations/*` directories | Staged (`git add`), not committed | C-3: the reproducibility defect was that they were untracked |
| `apps/api/src/platform/identity/admin-bootstrap/admin-bootstrap.spec.ts` | 24 tests, including the two that pin the replay's 0-row rule | §3.3 |

---

## 2. Method

1. **Every gate is a command with an exit code.** Long builds and suites were launched detached and
   their exit codes written to a file by a wrapper, because the first API build in this phase *failed*
   with `TS2307` and the failure was invisible in a truncated stdout (§3.2, F-1).
2. **A fresh database is created, not assumed.** Both C-1 and C-3 are answered against
   `CREATE DATABASE` + `prisma migrate deploy` from zero — never against a database that had ever been
   seeded.
3. **The artifact is run, not read.** The bootstrap was executed from `dist` (the file the image
   copies) as well as from source.
4. **A refusal is evidence.** Four guards were exercised live, because a guard that has only ever
   passed in a unit test is a guard nobody has seen refuse anything.

The temporary harness that produced the live results (`E:\Ariya-Dev\.tmp-861\c1.cjs`, the helper SQL
files, and the credential file written for the login test) is not part of the product and was removed at
the end of the phase; the gate output files it produced were kept as the raw evidence behind §6 and §8
(§10).

---

## 3. C-1 — the first administrator

### 3.1 What was built

A **privileged CLI**, not an HTTP endpoint: a first-user endpoint is a public endpoint that mints
privileged identities, and every protection it could carry (a one-time token, an IP allowlist, an
"is-empty" precondition) is a protection an attacker gets to attack. The mechanism requires the
deployment's environment and database access instead, so its trust boundary is the operator's shell.

```
npm run admin:bootstrap                       # → node dist/platform/identity/admin-bootstrap/admin-bootstrap.cli.js
ADMIN_BOOTSTRAP_CONFIRM=1 \
ADMIN_BOOTSTRAP_TENANT_CODE=… ADMIN_BOOTSTRAP_EMAIL=… \
ADMIN_BOOTSTRAP_ALLOWED_HOSTS=… ADMIN_BOOTSTRAP_ALLOWED_DBS=… \
  npm run admin:bootstrap
```

The destination is read from `CORE_DATABASE_URL` and checked against **both** allowlists before the
first write; `ADMIN_BOOTSTRAP_CONFIRM=1` is the operator saying "yes, now"; with no credential variable
at all the account is created with a random unusable secret and the operator establishes the real
credential through `POST /auth/forgot-password` → `POST /auth/reset-password`. The whole act is one
interactive transaction behind `pg_try_advisory_xact_lock`, with the audit row written inside it.

### 3.2 The refusals, measured live

Run against the real database, with the built CLI (`dist`). Each one is a stop, not a warning.

| Invocation | Exit | Message |
| --- | --- | --- |
| `ADMIN_BOOTSTRAP_CONFIRM=0` | **3** | `ADMIN_BOOTSTRAP_CONFIRM is not "1". Creating the first administrator is a deliberate, privileged act…` |
| `ADMIN_BOOTSTRAP_ALLOWED_DBS=some-other-database` | **3** | `The target database "c1861_fresh" is not in ADMIN_BOOTSTRAP_ALLOWED_DBS (some-other-database). No default or guessed database is used.` |
| `ADMIN_BOOTSTRAP_PASSWORD=ChangeMe123!` | **3** | `The supplied credential is the documented DEVELOPMENT seed password. It must never be settable on a real installation. The value is not echoed here.` |
| A second run on an installation that has an administrator | **3** | `This installation already has 1 administrator account(s). A first administrator may only be created where none exists: nothing here is ever overwritten.` |

The database was queried after the three pre-flight refusals and held **0 users, 0 tenants, 0
role-permissions** — a refusal that writes nothing is the point of it.

### F-1 — the CLI's own import path was wrong, and only the build said so

The first build after the mechanism was written failed:

```
src/platform/identity/admin-bootstrap/admin-bootstrap.cli.ts:40:30 - error TS2307: Cannot find module
'../../generated/core-client' or its corresponding type declarations.
```

From `src/platform/identity/admin-bootstrap/`, `../../generated` is `src/platform/generated`; the
generated client lives at `src/generated`, so the correct specifier is `../../../generated/core-client`
(and from `dist/…/admin-bootstrap/` that resolves to `dist/generated`, which `postbuild` copies). The
unit suite could not catch it — no test loads the CLI — and `tsc` still emitted the file, so the
failure appeared at runtime as `Error: Cannot find module '../../generated/core-client'`.

The lesson is procedural and is why §2 exists: the build's diagnostics are on **stderr**, and the first
build was launched detached without reading its exit code, so the phase's first "successful" build was
in fact a failed one. The gate wrapper (`build.cjs`) that writes `{status, seconds, stdoutBytes,
stderrBytes}` was written after this, and every gate below carries its exit code.

### 3.3 A fresh installation, end to end

Two core databases were created for this phase and migrated from zero (§5.1): `c1861_fresh` and
`c1861_fresh2`. Neither had ever been seeded, so neither had a role, a permission grant, a tenant or a
user when the bootstrap ran.

```
$ node dist/platform/identity/admin-bootstrap/admin-bootstrap.cli.js    # c1861_fresh2, operator file credential
--- BOOTSTRAP COMPLETE ---
tenant:      c1861-tenant (55c6f465-8761-4f7b-ac08-d97b872d4ec8)
administrator: c1861-admin@example.invalid (0828df17-5fc1-4acf-a1dd-49be61322068) as SUPER_ADMIN
replayed: 58 statement(s) from 33 migration(s) -> grants=158 memberships=5 featureGrants=6
verified permissions: 75
already satisfied: 17 replayed statement(s) (17 migration(s))
audit row:    admin-bootstrap-d3314d49-f804-4bcd-bc89-16d693532efc
NEXT STEP: sign in with the credential you supplied; it was never written or logged.
exit=0
```

The same run against `c1861_fresh` in the default `reset_required` mode produced the same numbers
(58 / 33 / 158 / 5 / 6 / 75 / 17) and `exit=0`.

The database afterwards, read by name rather than by count:

| Field | Value |
| --- | --- |
| `User.status` / `emailVerified` / `tokenVersion` | `EMPLOYEE` / `true` / `1` |
| `User.passwordHash` | present, prefix `$2a$` (bcrypt) |
| `Tenant.code` / `status` | `c1861-tenant` / `active` |
| role / hierarchy / `RolePermission` rows for it | `SUPER_ADMIN` / `0` / **75** |
| `UserRole` bindings for the account | 1 |
| `Role` / `Permission` / `RolePermission` in the database | 8 / 75 / 166 |
| `ModuleRegistrationTenant` / `ModuleFeatureGrant` | 5 / 6 |
| `_prisma_migrations` | 75, `unfinished = 0` |
| audit rows mentioning a password | **0** |

The permission count is the claim that matters: the administrator's role holds **every** permission the
guarded surfaces require, which is the post-condition the mechanism refuses to report success without.

### F-2 — the replay's 0-row rule was unsatisfiable on a fresh install, and the bootstrap said so

The first live run against a pristine database ended in `exit=4`:

```
FAILED: C-1: the replayed statement from "20260830130000_seed_survey_permission_grants" (into
"RolePermission") inserted 0 rows. Its enumeration matched nothing, which is the silent no-op this
replay exists to prevent. Aborting: a bootstrap must not report success over a database that cannot
authorise its own administrator.
```

The mechanism failed **closed**, which is the right direction, but the rule it failed on was wrong, and
the measurement says why. `20260828093000_seed_admin_permission_grants` grants the **whole** permission
catalogue to `SUPER_ADMIN`, `ADMIN`, `SECURITY_ADMIN` and `OPERATIONS_ADMIN` with
`CROSS JOIN "Permission" … ON CONFLICT DO NOTHING`. Every later, narrower grant — the survey migration
grants two survey permissions to `SUPER_ADMIN` and `ADMIN` — therefore matches rows that already exist,
and `ON CONFLICT DO NOTHING` inserts nothing. **Affected-rows 0 means "the desired state already
holds", not "the enumeration found nothing"**, and no row count can tell those two apart.

The rule was replaced:

* a statement that inserts nothing is **recorded** (`skipped: [{migration, table}]`), printed by the CLI
  (`already satisfied: 17 replayed statement(s)`), counted in the audit row, and does **not** abort;
* the fail-closed guarantee stays where it can be checked by name: the post-condition that the
  administrator's role holds every required permission (verified: 75), plus the aggregate counts
  (grants / memberships / featureGrants must all be non-zero).

Two tests pin it (`admin-bootstrap.spec.ts`, "replayMigrationProvisioning — a 0-row statement is
reported, not fatal"): one asserts the 0-row statement is recorded as skipped and was still executed,
one asserts a statement that does insert rows is counted and nothing is skipped. Both run against a
temporary migrations directory — the first draft of the test used a single-table fixture and failed on
the extractor's own guard that every replayed table must be represented, which is the extractor doing
its job.

### 3.4 The login

One API instance was started per fresh core database (`node dist/main.js`, `CORE_DATABASE_URL` pointed
at the phase's database, ports 13098 and 13099). Both answered `/api/v1/ready` with **HTTP 200**,
`status: "ready"`, and every required check true (`coreDatabase`, `cmsDatabase`, `observabilityDatabase`,
`correspondenceDatabase`, `hrDatabase`, `commerceDatabase`, `productionDatabase`, `financeDatabase`,
`inventoryDatabase`, `redis`, `rabbitmq`, `storage`; `tokenRevocationFeed: false` is the optional
feed, not a requirement).

| Request | Result |
| --- | --- |
| `POST /api/v1/auth/login` with the operator-supplied credential (`c1861_fresh2`) | **200** — envelope `{success, data, meta, timestamp, traceId}`, `data` keys `{accessToken, refreshToken, refreshTokenId, expiresIn}`, access token **2 925** characters, refresh token 48 |
| same endpoint, wrong password | **401** `Invalid credentials` |
| `c1861_fresh` (created in `reset_required` mode) with any password | **401** `Invalid credentials` |
| `c1861_fresh` with the credential that works on `c1861_fresh2` | **401** `Invalid credentials` |

The last two rows are the point of the default mode: an account created without a credential has no
usable secret, and nothing about a neighbouring installation's credential transfers.

### 3.5 What is **not** proven here

* **No image was rebuilt.** The running staging images (`aria85-api:8.5.0`, id `c922a5d63e54`, built
  earlier today) predate this phase's code: listing `/app/apps/api/dist/platform/identity` inside the
  image shows the contract and controller files and **no `admin-bootstrap` directory**. The CLI's
  presence in the image is an inference from two verified facts — the build emits
  `dist/platform/identity/admin-bootstrap/admin-bootstrap.cli.js` (exit 0), and
  `infrastructure/docker/Dockerfile.backend` copies `/app/apps/api/dist` wholesale into the runtime
  stage — not from an observation inside a container. The `docker exec` form of the command was
  therefore not exercised either.
* The password-reset flow (`POST /auth/forgot-password` → `POST /auth/reset-password`) was not driven
  for the `reset_required` account; the claim here is only that the account has no usable credential
  until that flow is run.

---

## 4. C-2 — the two legal pages

8.6 stated the condition as a disjunction: publish approved text, **or** remove the references until the
text exists. `R-3` is a content decision (terms of service and a privacy policy, reviewed by whoever
owns that risk) and there is no approved text; what this phase could do was hold the second branch, and
that is what it did — including the part 8.6 did not name, which is that the site was still *asking
visitors to accept* documents that do not exist.

| Where the reference lived | What it says now |
| --- | --- |
| `apps/web/src/app/sitemap.xml/route.ts` | Serialises `SITEMAP_PATHS`; `/terms` and `/privacy` are gone |
| `apps/web/src/lib/sitemap-paths.ts` (new) | The 13 routes that exist, with the reason each one is indexable |
| `apps/web/src/app/(auth)/register/page.tsx` | The two links removed; the consent control is `disabled`; the copy states in both languages that the documents are not published and that registration is closed until they are |
| `apps/web/src/lib/__tests__/sitemap.spec.ts` (new) | **4 tests** that make the rule mechanical |

### 4.1 The sitemap test enforces the class of defect, not the two instances

A list of paths in a file is a claim about the site; the tests resolve every claim against the
filesystem:

1. **every advertised path resolves** to a `page.tsx` (or a route handler, for `sitemap.xml`) under
   `src/app` — `/terms` fails this test today;
2. **every marketing page is advertised** unless it is named in an explicit exclusion list — so a new
   page cannot be forgotten, which is the failure mode that produced the original defect;
3. **no private or auth surface is advertised** — `/login`, `/register`, `/admin/*` and the API-backed
   paths are asserted absent;
4. **no duplicates**.

Result: **4/4 passed**. This turns R-3's engineering half into a build-time property: the next phase
cannot re-introduce a dead legal link by writing one, and cannot hide a real page by forgetting it.

### 4.2 The commercial surface is still gated off, measured live

The pricing estimate endpoint refuses to run without an approved catalogue, and the staging deployment
has neither the flag nor a catalogue code configured:

```
$ POST http://127.0.0.1:23001/api/v1/public/pricing/estimate   (staging, live)
HTTP 503
{"error":{"code":"PRICING_DISABLED", ...}}
```

This is the honest state of C-2's *other* half: no commercial number is invented, no fallback price is
served, and the public surface says so rather than guessing.

### 4.3 What is **not** proven

* **No approved commercial data exists**, so the catalogue lifecycle (draft → approve → publish →
  estimate → snapshot) was **not** exercised against a real catalogue in this phase. The snapshot
  immutability and lifecycle rules remain covered by unit tests only; a staging `TEST_ONLY` catalogue
  was considered and deliberately not created, because a catalogue that exists only to make a test pass
  is exactly the "test-only data in a release path" this project has already paid for once.
* The legal text itself is not written. Registration therefore stays blocked, which is the intended
  consequence of this branch of the condition, not a gap in it.

---

## 5. C-3 — the migrations

### 5.1 The from-zero install, reproduced twice

```
$ createdb c1861_fresh   && DATABASE_URL=…c1861_fresh  npx prisma migrate deploy
Applied 75 migrations …  exit 0
$ createdb c1861_fresh2  && DATABASE_URL=…c1861_fresh2 npx prisma migrate deploy
Applied 75 migrations …  exit 0
```

| Database | `_prisma_migrations` rows | `unfinished` | Roles | Permissions | RolePermission | Tenants | Users |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `c1861_fresh` | 75 | **0** | 0 | 71 | 0 | 0 | 0 |
| `c1861_fresh2` | 75 | **0** | 0 | 71 | 0 | 0 | 0 |

Two independent databases, the same result: the migration set in this tree builds the schema from
nothing, twice, with no unfinished statement. That is the reproducibility half of C-3.

### F-3 — a fresh database has no roles, and 4 permissions exist only in `seed.ts`

The table above is also the finding. A database built by migrations alone has **0 roles and 0
role-permissions** — the RBAC baseline (`SUPER_ADMIN` … and their grants) is created by
`prisma/seed.ts`, which is an opt-in development path, or by the C-1 bootstrap. And the permission
catalogue is **71** on a fresh database against **75** on the development database: the four
`blog.*` permissions are inserted only by `seed.ts`.

Consequences, stated plainly:

* "the migrations rebuild the schema" is true, and was already 8.6's claim; "the migrations rebuild a
  *working* installation" is **not** true and never was. A release runbook that stops at
  `migrate deploy` produces a server that cannot authorise anyone;
* `seed`-named migration statements are legitimate no-ops on an unseeded database, which is what F-2
  was about;
* C-1 is not an optional convenience on top of C-3 — it is the missing half of the installation
  procedure, and it re-establishes the catalogue itself (verified: 75 permissions after bootstrap).

### 5.2 What was staged

The 17 untracked migration files (12 core + 5 hr) were added to the index:

```
$ git diff --cached --name-only | wc -l   → 17
$ git status --porcelain | grep migrations
A  apps/api/prisma/core/migrations/20261023120000_seed_hr_attendance_self_permission/migration.sql
A  apps/api/prisma/core/migrations/…                                     (12 core in total)
A  apps/api/prisma/hr/migrations/20261022094324_hr_employee_profile/migration.sql
A  apps/api/prisma/hr/migrations/…                                       (5 hr in total)
```

All 17 are staged as added (`A `), none of them is modified-staged, and the two schema files they
depend on (`apps/api/prisma/core/schema.prisma`, `apps/api/prisma/hr/schema.prisma`) remain uncommitted
modifications in the working tree.

They are **staged, not committed**. `git status` for `prisma/**/migrations` is therefore *not* clean in
the sense C-3 asks, and this report does not claim it is.

### F-4 — line endings change a migration's identity, and nothing was pinning them

`core.autocrlf` is `true` on this host. Prisma records a SHA-256 checksum per migration in
`_prisma_migrations`, and that checksum is computed over the **file bytes as they exist in the working
tree** — measured: for an hr migration already applied in the deployed database, the recorded checksum
equals the SHA-256 of the on-disk LF file. With `autocrlf=true` and no attributes file, a fresh checkout
would write `*.sql` with CRLF, the bytes would differ from what the recorded checksums were computed
over, and Prisma would report the migration as modified — the classic "works on my machine, refuses on a
clean clone" failure, and it would appear on exactly the 17 directories C-3 is about.

`.gitattributes` with `*.sql text eol=lf` was added. Two honest limits: the effect on a real clone is
**not** verified here (no clone was made — see 5.3), and the file is uncommitted, so it protects the next
clone only once it is.

### 5.3 What is **not** proven

* **No clean-clone run.** The tree holds 317 modified and 966 untracked paths; commits are a
  release-engineering decision this phase did not take. So the demonstrated claim is "a fresh install
  from this working tree reproduces", not "a fresh install from a clean clone reproduces", which is
  what C-3 literally asks for.
* The 17 directories were not individually reviewed for what they do — only for whether they apply in
  order from zero, which they do, on two independent databases.

---

## 6. C-4 — the suite, and the gates that had never been run

### 6.1 The API suite, on the current tree

```
$ node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --json     (apps/api)
{
  "numTotalTestSuites": 361, "numFailedTestSuites": 0,
  "numTotalTests": 5581, "numPassedTests": 5568, "numFailedTests": 0, "numPendingTests": 13
}
exit 0
```

**Green, twice running** (an earlier full run in this phase: 361 suites, 5,579 tests, 0 failed, 13
skipped; this run adds the two tests F-2 required, 5,579 → 5,581).

The two items R-9 named are answered, and the answers differ in kind:

| R-9 item | Status |
| --- | --- |
| `TS2741: Property 'openCount' is missing` at `report-export-presentation.spec.ts:328` — a suite that did not compile | **gone** — the file compiles and the suite passes in both full runs |
| "one fails only inside the full run" (order-dependent, `report-export.spec.ts`) | **did not reproduce in two consecutive full runs.** Recorded as *not reproduced*, **not** as *fixed*: no root cause was established, so no claim is available. If it returns, it returns with a thread to pull |

A single failure in the first full run of this phase was **mine**, not the tree's: an assertion I had
written compared `"success", reason` with `success, reason`. Fixed; it has not recurred.

### 6.2 The web gates

| Gate | Command | Exit | Result |
| --- | --- | --- | --- |
| type-check | `npm run type-check --workspace=apps/web` | **0** | clean |
| build | `npm run build --workspace=apps/web` | **0** (33 s) | route table built: `○ /register`, `○ /sitemap.xml`, … |
| lint | `npm run lint --workspace=apps/web` | **1** | **13 problems (7 errors, 6 warnings)** in 7 files |
| jest | `jest --config jest.config.js` | **1** | 190 suites, **7 failed suites**, 2,739 tests, **20 failed**, 2,719 passed |

The lint offenders are `BlogEditForm.tsx`, `CoreAnnouncements.tsx`, `CoreDashboardActionWidgets.tsx`,
`CoreHomeMetrics.tsx`, `CoreMessagesView.tsx`, `ProductionBomChangeDetailView.tsx`,
`RealtimeProvider.tsx` — React Compiler diagnostics ("Cannot access variable before it is declared",
"Calling `setState` synchronously within an effect", "Cannot create components during render") plus
`react-hooks/exhaustive-deps` and `next/no-img-element`. **None is a file this phase touched.**

The 20 jest failures are in 7 suites — `hr-api.spec.ts`, `PreferenceProvider.spec.tsx`,
`CoreSidebarPersonalization.spec.tsx`, `HrAttendanceView.spec.tsx`,
`CoreCommunicationsCenter.unread.spec.tsx`, `HrTrafficReportView.spec.tsx`,
`MissionPolicyVersionPanel.spec.tsx` — none of which this phase touched, and none of which imports
anything this phase changed (checked by searching those files for this phase's modules: no match). The
new `sitemap.spec.ts` passes inside that same run (4/4).

**A limit on the word "pre-existing":** all seven of those suites are *modified relative to HEAD* by
earlier uncommitted work. So they are demonstrably **not this phase's** failures, but they cannot be
called "pre-existing versus a committed baseline", because there is no committed baseline in this tree —
which is the same root cause as C-3's gap. Attributing them properly requires a commit.

### 6.3 The API gates

| Gate | Exit | Result |
| --- | --- | --- |
| build | **0** (~156 s, re-run confirmed) | `dist/main.js` + the bootstrap CLI emitted |
| lint | **1** | **21 problems (21 errors, 0 warnings)** in 9 files |
| unit/integration suite | **0** | 5,581 tests, 0 failed (§6.1) |

The API lint offenders: `announcement-attachment.service.ts`, `announcement.controller.ts`,
`announcement.service.ts`, `hr-personnel-traffic-reporting.reader.spec.ts`, `pricing-admin.service.ts`,
`pricing-engine.ts`, `pricing-estimate.service.ts`, `roi-validation.ts`, `messaging.e2e-spec.ts` — rules
`@typescript-eslint/no-unused-vars` and `@typescript-eslint/no-explicit-any`. **None is this phase's**:
the five problems that *were* in `admin-bootstrap/**` — two unused `eslint-disable` directives for
`no-console` (`cli.ts:48,53`), an interface declaring no members and equivalent to its supertype
(`service.ts:73`), and two unused `_values` parameters (`spec.ts:51,59`) — were fixed in this phase, and
the files no longer appear in the output. The API gate went from **26 problems (24 errors, 2 warnings)**
to **21 problems (21 errors, 0 warnings)** as a result; the remaining 21 are all in other modules.

### 6.4 Gates that were **not** run

| Gate | Why not | What would be needed |
| --- | --- | --- |
| DB integration suites (cross-module, against a real database) | They need the multi-database harness that §6.1's suite does not include; this phase used its time on C-1/C-3 and did not stand one up | The harness command from the release runbook, with the nine databases provisioned |
| Image secret scan | The images predate this phase (§3.5) | A rebuild, then a scanner run over the image |
| Web E2E / browser gates | Not in C-4's text | — |

### 6.5 What was checked inside the released image

Read-only inspection of the running staging artifact (`aria85-api:8.5.0`, `c922a5d63e54`):

* **no `.env`** (or `*.env`) file anywhere in the image filesystem;
* **no `seed*` build artifact** — `prisma/seed.ts` does not reach the runtime stage;
* `/tmp` clean;
* `/app/apps/api/dist/platform/identity` contains the contract/controller files and **no
  `admin-bootstrap` directory** — the finding behind §3.5.

---

## 7. Findings register

| Id | Finding | Class | State |
| --- | --- | --- | --- |
| **F-1** | The bootstrap CLI imported `../../generated/core-client`, which resolves to `src/platform/generated` — a directory that does not exist. Build: `TS2307`; runtime: `Cannot find module`. Fixed to `../../../generated/core-client`. | **defect, this phase** | **fixed** (§3.2) |
| **F-2** | The migration replay required every statement to insert ≥ 1 row, which is unsatisfiable on a fresh database: `20260828093000_seed_admin_permission_grants` grants the whole catalogue with `ON CONFLICT DO NOTHING`, so every later narrower grant inserts nothing. The first live run aborted with `exit=4`. Fixed: 0-row statements are recorded (`skipped`), printed, counted in the audit row and not fatal; the named permission post-condition (75) remains the gate. | **defect, this phase** | **fixed**, pinned by 2 tests (§3.3) |
| **F-3** | A database built by migrations alone has **0 roles, 0 role-permissions** and **71** permissions (the 4 `blog.*` rows come only from `seed.ts`). `migrate deploy` alone produces an installation that cannot authorise anyone. | **release-engineering gap** | **documented** — the bootstrap is the missing half; the runbook must say so (§5.1) |
| **F-4** | `core.autocrlf=true` with no `.gitattributes`: a fresh checkout would rewrite `*.sql` to CRLF and change the bytes Prisma's checksums were computed over, so the 17 migrations would read as modified on exactly the clone C-3 depends on. | **defect, release process** | **fixed in tree**, uncommitted — no clone verified (§5.2) |
| **F-5** | **The released artifact does not contain this phase's deliverable.** `aria85-api:8.5.0` (`c922a5d63e54`) has no `admin-bootstrap` directory under `dist/platform/identity`, because it was built before the code existed. No image was rebuilt in this phase. | **release gap** | **open** (§3.5) |
| **F-6** | The web gate is red: 20 jest failures across 7 suites and 7 lint errors, plus 21 API lint errors in 9 files. None is a file this phase touched, but none can be attributed to a committed baseline either, because nothing is committed. | **release gap / attribution limit** | **open** (§6.2, §6.3) |
| **F-7** | The site asked visitors to accept documents that do not exist: the registration form carried a consent control referring to unpublished `/terms` and `/privacy`, and the sitemap advertised both. | **defect, publication** | **fixed** — links removed, consent disabled, sitemap derived from the filesystem and tested (§4) |

---

## 8. Gate status

| Gate | Command | Exit | Status |
| --- | --- | --- | --- |
| API build (release artifact) | `npm run build --workspace=apps/api` | **0** | PASS (~156 s; `dist/main.js` + bootstrap CLI) |
| API suite (full) | `jest --json`, `apps/api` | **0** | PASS — 361 suites, 5,581 tests, 0 failed, 13 skipped |
| API lint | `npm run lint --workspace=apps/api` | **1** | **FAIL** — 21 errors, 0 warnings, 9 files, none this phase's |
| Web type-check | `npm run type-check --workspace=apps/web` | **0** | PASS |
| Web build | `npm run build --workspace=apps/web` | **0** | PASS (33 s; `/register`, `/sitemap.xml` in the route table) |
| Web lint | `npm run lint --workspace=apps/web` | **1** | **FAIL** — 13 problems (7 errors, 6 warnings), 7 files, none this phase's |
| Web suite | `jest --config jest.config.js`, `apps/web` | **1** | **FAIL** — 190 suites, 7 failed, 2,739 tests, 20 failed, none this phase's |
| Bootstrap refusals (live) | CLI, 4 invocations | **3** ×4 | PASS — no writes (0 users / 0 tenants / 0 role-permissions after refusal) |
| Bootstrap on a fresh DB (live) | CLI against `c1861_fresh`, `c1861_fresh2` | **0** ×2 | PASS — 158 grants, 5 memberships, 6 feature grants, 75 verified permissions, audit row |
| Migration from zero (reproducibility) | `prisma migrate deploy` ×2 | **0** | PASS — 75 migrations, `unfinished=0` both times |
| Login on a fresh installation (live) | `POST /api/v1/auth/login` | 200 | PASS — access token 2 925 chars; 401 for wrong password, `reset_required`, and a neighbouring DB's credential |
| Readiness on a fresh installation | `GET /api/v1/ready` | 200 | PASS — all required checks true |
| Public pricing gate (staging) | `POST /api/v1/public/pricing/estimate` | 503 | PASS — `PRICING_DISABLED`, no catalogue served |
| Sitemap integrity | `sitemap.spec.ts` | **0** | PASS — 4/4 |
| Bootstrap spec | `admin-bootstrap.spec.ts` | **0** | PASS — 24/24 |
| DB integration suites | — | — | **NOT RUN** |
| Image secret scan | — | — | **NOT RUN** (images predate the code) |
| Clean-clone install | — | — | **NOT RUN** (nothing is committed) |

---

## 9. Decision

### **CONDITIONAL GO**

Two of the four conditions are closed outright, and two are closed in substance while failing their own
literal test — both for the same reason, which is that **nothing is committed**.

| Condition | Verdict | The sentence behind it |
| --- | --- | --- |
| **C-1** first administrator | **CLOSED** | Built, four refusals exercised live with zero writes, run twice against pristine databases (`exit=0`, 75 verified permissions, audit row), and a real login returns a 2 925-character token while every wrong credential is refused. |
| **C-2** legal references | **CLOSED** (removal branch) | The links and sitemap entries are gone, the registration consent control is disabled, and a filesystem-resolved test forbids advertising a page that does not exist (4/4). |
| **C-3** migrations | **PARTIAL** | A from-zero install is reproducible twice on independent databases, and the 17 directories are staged with line endings now pinned — but they are staged, not committed, so `git status` is not clean and no clean-clone run exists. |
| **C-4** suite and gates | **PARTIAL** | The API suite is green (5,581 tests, 0 failed, twice) and the web gates are recorded — but two lint gates are red and 20 web tests fail, all outside this phase's files, none attributable to a committed baseline. |

### Why not an unconditional GO

Three things are true at once, and each of them is enough to keep this conditional:

1. **The deliverable is not in any deployable artifact** (F-5). The image that exists does not contain
   the bootstrap CLI. Everything proven about C-1 was proven by running `dist` on this workstation,
   against local Postgres. The container path — the one that ships — is inferred, not observed.
2. **Nothing is committed** (C-3, F-6). No clean-clone install, and no way to attribute the 20 web
   failures and 34 lint problems (21 API + 13 web) to a baseline. A release candidate that cannot be
   re-created from the repository is not a release candidate.
3. **Gates remain unrun** (§6.4): the DB integration suites and the image secret scan. Recording them as
   "not run" is what 8.6 asked for and what this report does; it is not the same as passing them.

### Why not a NO-GO

Because every condition that was a *defect* in the product is fixed and verified, and each fix was
verified by running the thing rather than reading it:

* the phase's central deliverable works end to end on a pristine installation, including the login;
* the two defects found (F-1, F-2) were found **by execution** and are pinned by tests;
* the two publication defects (F-7) are fixed, and the rule that produced them is now enforced by a test
  that resolves every advertised path against the filesystem;
* the conditions that remain are procedural (commit, rebuild, triage) or belong to people who own the
  content decision (R-2, R-3) — not unknowns in the code.

### The shortest path to GO

| Step | Closes | Evidence it produces |
| --- | --- | --- |
| 1. Rebuild the API image from this tree; confirm `dist/platform/identity/admin-bootstrap/` is inside it, then run the CLI inside the container against a fresh database | **F-5**, and the `docker exec` form of C-1 | Image id/digest, `ls` inside the container, bootstrap `exit=0` from within it, then a login through the edge |
| 2. Commit the release set (source, the 17 migration directories, `.gitattributes`), then make a clean clone and run `migrate deploy` + bootstrap + login in it | **C-3** in full, and the LF pinning in F-4 | Clean `git status`, fresh clone install with the same 75/fingerprint numbers |
| 3. Triage the 20 web failures and the 34 lint problems (§6.2, §6.3) — fix or explicitly waive, with an owner per file | **F-6**, **C-4** in full | A green web gate on a committed tree |
| 4. Stand up the DB integration harness and run the image secret scan | §6.4 | Suite results and scanner output against the release image |

Steps 1–3 are engineering work of the same order as this phase; step 4 needs the harness that 8.6 also
lacked. R-2 (an approved commercial catalogue) and R-3 (approved legal text) remain **content
decisions** — until they are taken, pricing stays disabled (correctly: `503 PRICING_DISABLED`) and
registration stays closed.

### Where the risk actually is

The bootstrap is a privileged path that mints an administrator and writes RBAC rows into a live database
inside one transaction. It has now been exercised on this workstation, on two pristine databases, with
the four refusals behaving as designed. What has **not** been exercised is the container, the
`docker exec` invocation, and the transaction under a database that is being written to concurrently.
The least-tested surface of this phase is precisely the surface it delivers.

---

## 10. Cleanup and evidence

* The executable harness (`E:\Ariya-Dev\.tmp-861\*.cjs`), the helper SQL files, the credential file
  written for the login test, and the PID files were **deleted**. The credential existed on disk only for
  the duration of the login test and was never written into the database or the audit log.
* The gate output files (`.tmp-861\*.json`, `*.log`, `*.out`, `*.err`) were kept: they are the raw
  artefacts behind §6 and §8, and every claim in those sections can be re-checked against them.
* The two core databases created for this phase (`c1861_fresh`, `c1861_fresh2`) were **left in place**
  rather than dropped, because they are the state C-1 was verified against and dropping them is
  irreversible. They are disposable: drop them with
  `DROP DATABASE "c1861_fresh"; DROP DATABASE "c1861_fresh2";` when the verification is no longer
  wanted. Both contain a bootstrap administrator and an audit row.
* Untracked scratch from earlier phases (`.tmp-N-prisma-probe.js`, `apps/api/prisma/.tmp-q1-*.ts`,
  `apps/api/prisma/.tmp-prefix-seed.ts`) was **left untouched** — it is not this phase's, and it is part
  of how those phases were verified. It is also a reminder for step 2 above: a release commit has to
  decide about these files rather than let `git add -A` decide.
* The temporary API instances on ports 13098/13099 were stopped.
* `pm2` was restored to its pre-phase state (`ariya-web` online; `ariya-api` was already stopped before
  this phase began).

---
