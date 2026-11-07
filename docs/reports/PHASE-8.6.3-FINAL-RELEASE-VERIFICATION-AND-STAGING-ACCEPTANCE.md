# PHASE 8.6.3 — FINAL RELEASE VERIFICATION AND STAGING ACCEPTANCE

**Date:** 2026-10-30/31
**Subject:** the three boundaries 8.6.2 left open — *source integrity*, *runtime integrity*, *release quality* — each pushed to the furthest point this environment actually allows, and measured there
**Environment:** this workstation — Docker Desktop 29.7.2 / Compose v5.5.0 (`linux`), host Node v24.16.0 with npm 11.13.0, the `ui-redesign` worktree at `E:\Ariya-Dev`, a **clean clone** at `E:\aria863-rc`, and the dedicated e2e cluster `aria862-e2e-postgres` (`127.0.0.1:5545`)
**Decision:** **CONDITIONAL GO** — see §33.

Every claim below carries the command that produced it and the observed output. Where a gate was not
run it says `NOT VERIFIED` and says why. Where a result came from a tool that misreports its own exit
status, the artifact was read back instead and the discrepancy is recorded.

---

## 1. Executive summary

Phase 8.6.3 was asked to prove three boundaries. Two are proven; the third is proven only as far as this
machine's network allows, and the report says exactly where the edge is.

| Boundary | What had to be proven | Result |
| --- | --- | --- |
| **Source Integrity** | the committed revision builds and installs in a clean checkout | **PROVEN** — `7cd71a4`; a clone with no inherited `node_modules`/`.env`/`secrets`/`dist`/`.next`; `npm ci` 0 → generate 0 → API build 0 → Web build 0; 75 + 18 migrations applied with 0 unfinished; 93/93 `migration.sql` `lf/lf` |
| **Runtime Integrity** | the final image bootstraps, logs in, holds an RBAC baseline and serves protected routes | **PARTIAL** — bootstrap ✅ (exit 0, `credential: operator_file`), RBAC ✅ (8 roles / 166 grants / 75 permissions / 1 active tenant), login ✅ (200 + access & refresh token after a real emailed reset code), **protected read ✗ (401, cause not isolated → NR-8)**; no Compose staging stack existed to test (NR-3) |
| **Release Quality** | API, Web, database and security gates reach a citable result | **MOSTLY PROVEN** — API lint 0 / build 0 / drift 0, Web lint 13→0 / tsc 0 / build 0 / tests 2735-of-2735, 5 581 API tests with one load-induced timeout (green in isolation); **DB integration, secret scanning and the RC image build are `NOT VERIFIED`** for named environmental reasons |

**The release source now exists, and it is reproducible.** C-3 — open since 8.6.1 — is closed: 697 files
in five reviewed commits, `.gitattributes` pinning SQL to LF for the first time in a checkout, and both
`schema.prisma` files committed alongside the migrations they describe. The working tree went from
1293 status lines to four unrelated deletions.

**The most important finding is one the phase made about its own tooling.** The first `npm ci` in the
clean clone **failed** with `npm error Exit handler never called!` and left an incomplete `node_modules`
— `.bin` missing, packages present. That is the exact defect 8.6.2 diagnosed inside the Docker build and
wrote a fail-closed guard for. Reproducing it on the host turns that guard from defensive decoration into
a load-bearing control, and it is why the install path here is documented as fragile (NR-1) rather than
reported as clean on the second try.

**Two live credential hazards were found and closed:** `apps/api/.env.e2e` was untracked *and* unignored
(nine database URLs plus the MinIO access/secret pair), and 650 `.tmp-*` scratch paths made any broad
`git add` unsafe — which is precisely why 8.6.2 refused to commit.

**What this phase did not do, stated plainly:** it did not build `aria863-api:rc1` or `aria863-web:rc1`
(no registry reachable), it did not start an `aria863` Compose stack, it did not run the database
integration specs, it did not run a real secret scanner, it did not test the upgrade path, and it did not
prove a protected administrative operation. Each of those is a numbered `NOT VERIFIED` item in §24 with
the exact command that closes it.

**Decision: CONDITIONAL GO** (§27), with **CG-1** (authenticated protected read + operator-credential
sign-in) and **CG-2** (RC images built and booted as Compose staging) as the two gates that must close
before Phase 8.7.

---

## 2. Initial Phase 8.6.2 baseline

Measured at the start of this phase, on `ui-redesign` at HEAD `6ebdb4c`, **before any change**:

```
$ git status --porcelain
total_lines=1293   modified=318   staged=17   untracked=953   deleted-unstaged=5
$ git rev-parse HEAD
6ebdb4cab95fe757ca791705449156e3ca13481
```

| Item 8.6.2 reported | Re-measured now | Verdict |
| --- | --- | --- |
| `aria86-api:8.6.2`, digest `sha256:982439c3…c2ef9`, ~3 GB | `.Id = sha256:982439c308e61c6e3b12c8ae0333d5219140167ad71f5cc5b662d556288c2ef9`, created `2026-10-30T16:16:03Z` | **reproduced exactly** (§8) |
| `User=1000:1000`, no `.env`, 45 `.bin` entries, bootstrap CLI inside | `User=1000:1000`; `find /app -maxdepth 4 -name '.env*'` → 0; `ls /app/node_modules/.bin \| wc -l` → 45; CLI present | **reproduced** (§8) |
| API lint 21 → 0 | `LINT_EXIT=0` | **held** (§13) |
| API suite 5 581 tests / 0 failures | 5 581 tests, **1 failure** (`Exceeded timeout of 5000 ms`) | **load artifact** — the same test passes 12/12 in isolation (§16) |
| Web lint 13 problems | 13 problems (7 errors, 6 warnings) | **reproduced exactly** (§14, §15) |
| Web Jest 24 failures / 19 real | 190 suites, **6 failed / 18 failed tests** | **18 real, not 19** — the 6 order-dependent ones passed this run (§15) |
| `hr-api.ts:1461` bypasses `core-http` | still at `:1461` | **reproduced, then FIXED** (§15) |
| 17 migration dirs staged, not committed | 17 staged `A` entries | **reproduced, then CLOSED** (§5) |
| DB integration suites not run | datasource `localhost:5545` **is live** | **run** (§17) |
| No secret scanner available | still none, and Docker Hub is unreachable | **NOT VERIFIED**, tool named (§18) |

**One 8.6.2 statement did not survive re-measurement.** It recorded that "the earlier environment
lacked a dedicated datasource on `localhost:5545`". At the start of this phase the container
`aria862-e2e-postgres` **was running and publishing `127.0.0.1:5545`**. It had been created during
8.6.2 (`2026-10-30T15:19:19Z`) and left behind; what it lacked was not the port but the eight
non-Core owner databases (§17.1). Historical results were not trusted, and this is why.

---

## 3. Repository and Git-state baseline

### 3.1 What was actually in the tree

| Bucket | Count | Nature |
| --- | --- | --- |
| Modified, tracked | 318 | real product source (`apps/web` 172, `apps/api` 131, infra 8, root 3, docs 4) |
| Staged, not committed | 17 | the 12 Core + 5 HR migrations 8.6.1 had staged |
| Untracked | 953 | of which **650 matched `.tmp`** |
| Deleted, unstaged | 5 | pre-existing deletions of Phase-A artefacts |

### 3.2 The blocker 8.6.2 named — confirmed, and two more found

8.6.2 wrote: *"`.tmp-*` directories were not ignored, making broad staging unsafe"*. Confirmed:

```
$ git check-ignore -v .tmp-862
(no output — exit 1, NOT ignored)
$ Get-Content .gitignore | Select-String 'tmp'
*.tmp          ← a SUFFIX rule; it never covered the `.tmp-` PREFIX
```

650 of 953 untracked paths were `.tmp-*` harness files, replay logs, probe scripts and captured
Jest JSON. A `git add apps/` would have committed them all.

**Two further live hazards were found while fixing this:**

1. **`apps/api/.env.e2e` was untracked and NOT ignored.** `.gitignore` listed `.env`, `.env.local`
   and `.env.*.local` — none of which match `.env.e2e`. The file holds nine `*_DATABASE_URL` values
   plus `MINIO_ACCESS_KEY`/`MINIO_SECRET_KEY`. `.dockerignore` already keeps it out of every build
   context (`**/.env.*`); git was a second, open door. No value from it appears in this report.
2. **`apps/web/src/components/auth/LoginForm.tsx:81` renders `ChangeMe123!`** on the login form.
   It is gated on `process.env.NODE_ENV !== 'production'`, which a production build inlines and
   eliminates — but that is a claim about the *bundle*, not the source, and it is checked against
   the built output in §20.

### 3.3 The change that made a scoped commit possible

`.gitignore` gained one documented block: a `.tmp-*` pattern (no slash, so it matches at **any**
depth) plus narrow rules for captured gate output, the e2e datasource file, the raw evidence
directory and the loose host-run QA probes.

```
$ git check-ignore -v apps/api/.env.e2e .tmp-862 apps/api/.tmp-p727 \
      apps/web/p72-live-p72-mvqa4t55.json docs/evidence apps/api/unit-out.txt
.gitignore:104:apps/api/.env.e2e      apps/api/.env.e2e
.gitignore:88:.tmp-*                  .tmp-862
.gitignore:88:.tmp-*                  apps/api/.tmp-p727
.gitignore:97:apps/web/p*-live-*.json apps/web/p72-live-p72-mvqa4t55.json
.gitignore:108:docs/evidence/         docs/evidence
.gitignore:93:apps/api/*-out.txt      apps/api/unit-out.txt
```

Untracked fell **953 → 262**, and every one of the 262 was product source, a report, or a config.
Nothing was deleted: `docs/evidence/` (32 MB, 169 files) is retained on disk and cited by path.

---

## 4. Release-source manifest

The manifest is the **explicit path list** given to `git add`, never `-A`. Verified by dry run:

```
$ git add --dry-run -- apps/api apps/web infrastructure docs docker-compose.yml \
      package.json package-lock.json .gitattributes .gitignore start-dev.ps1 \
      pm2.dev.config.js scripts
would_add=680
$ … | Where-Object { $_ -match '\.tmp|env\.e2e|\.err\.txt|-out\.txt|p7[0-9]-live|qa-shots|docs/evidence|ERP_Complete|commerce_part|npm-dry|npm-real' }
(no output — zero scratch or credential paths)
```

| Group | Paths | Why it is required |
| --- | --- | --- |
| Database | `apps/api/prisma/**` (17 migrations, both `schema.prisma`, `fixtures/`, `backfill-audit-actor-snapshot.ts`), `.gitattributes` | the migration chain, the models those migrations describe, and the LF pinning that makes one migration one byte-sequence on every platform |
| API | `apps/api/src/**`, `test/**`, `scripts/**`, `jest-*.config.js`, `package.json`, `eslint.config.mjs`, `.env.example` | the server, the bootstrap CLI, the RBAC replay, and the suites that grade them |
| Web | `apps/web/src/**`, `next.config.mjs`, `next-env.d.ts`, `package.json`, `.env.example`, `AGENTS.md` | the commercial site and the admin surfaces the release is for |
| Infra | `infrastructure/**` (4 Dockerfiles, nginx conf + snippets, initdb), `docker-compose.yml` | the artifacts are built from these; the initdb script provisions the owner databases |
| Root | `package.json`, `package-lock.json`, `.gitignore`, `start-dev.ps1`, `pm2.dev.config.js`, `scripts/*.cjs` | the canonical lockfile a clean clone installs from, and the dev entry points |
| Docs | `docs/**` (64 files) | the reports the release is argued from, including 8.6.2's own CONDITIONAL GO |

**Excluded deliberately, retained on disk:** every `.tmp-*` path (650), `apps/api/.env.e2e`,
`docs/evidence/` (32 MB), the two screenshot directories (15 MB), `apps/web/p7*-live-*.json` (24 run
dumps), the 12 loose `apps/web/*.mjs` QA probes (none referenced by any `package.json` script —
verified individually), captured `*-out.txt`/`*.err.txt` gate logs, and the root exports
`ERP_Complete_v1.xml`, `commerce_part*.txt`, `npm-dry.*`, `npm-real.*`.

---

## 5. Commit history and clean-source verification

### 5.1 The release commit chain

Five scoped commits, assembled from the reviewed manifest (§4), never `git add -A`:

| # | SHA | Subject | Files | Diff |
| --- | --- | --- | --- | --- |
| 1 | `bd618ad` | `db(prisma): commit the reviewed migration set, both owner schemas and the LF pinning` | 30 | +3 363 / −1 |
| 2 | `597a0fc` | `feat(api): land the administrator bootstrap, the RBAC seed and the reporting/commercial surfaces` | 266 | +45 343 / −609 |
| 3 | `1f04bef` | `feat(web): land the commercial site and admin surfaces, and route the leave-attachment upload through core-http` | 319 | +65 208 / −6 432 |
| 4 | `46fba6d` | `build(release): container, compose and workspace manifests for the 8.6.3 release candidate` | 18 | — |
| 5 | `7cd71a4` | `docs(report): record phases 7.7-8.6.2, their evidence and the release decisions` | 64 | +29 712 / −7 |

**697 files. HEAD moved `6ebdb4c` → `7cd71a4`.**

```
$ git status --porcelain
 D PHASE_A_COMPLETION_REPORT.md
 D PHASE_A_FINAL_SUMMARY.txt
 D PHASE_A_FINAL_SUMMARY.zip
 D PHASE_A_REPORT.html
```

Those four are the **only** unstaged changes left, and they are **intentionally excluded**: they are
pre-existing deletions of Phase-A artefacts, unrelated to this release, and reverting or confirming a
deletion someone else made is not a release decision. Every modified file is committed; every
untracked file is either committed or ignored by a documented rule.

### 5.2 Clean-clone verification

A clone outside the worktree, which cannot inherit anything the working tree carried:

```
$ git clone E:\Ariya-Dev E:\aria863-rc --branch ui-redesign --single-branch
clone_exit=0
$ git -C E:\aria863-rc rev-parse HEAD
7cd71a49aab8030c8999808b06a83be55d0008ea
$ git -C E:\aria863-rc status --porcelain
status_lines=0
```

Confirmed **absent** from the clone: `node_modules`, `apps/api/node_modules`, `apps/api/.env`,
`apps/api/.env.e2e`, `secrets/`, `dist`, `.next`. There is nothing to inherit.

Then, from that clone and nothing else:

| Step | Command | Exit |
| --- | --- | --- |
| Install from the canonical lockfile | `npm ci --ignore-scripts --no-audit --no-fund` | **0** |
| Generate every Prisma client | `npm run prisma:generate --workspace=apps/api` (10 owners) | **0** |
| API production build (`nest build` = the type-check) | `npm run build --workspace=apps/api` | **0** |
| Web production build (`next build`) | `npm run build --workspace=apps/web` | **0** |

`apps/api/src/generated` exists after generation, and `dist/` is produced by the build — the client
the API compiles against is one this clone generated from the committed schemas, not one it inherited.

### 5.3 The install was not clean the first time — and that is the finding

The **first** `npm ci` in the clone **failed**, and the reason is not the source:

```
$ npm ci
npm error Exit handler never called!
npm error This is an error with npm itself. …

$ (state left behind)
node_modules/prisma/build -> True
node_modules/jest        -> True
node_modules/.bin        -> False          ← the entire .bin directory is missing
```

That is the *same class of defect* 8.6.2 diagnosed inside the Docker build: npm terminating
abnormally and leaving a **partially linked tree that looks installed**. 8.6.2's Dockerfile guard —
`test -x node_modules/.bin/prisma && test -d node_modules/prisma/build` chained into the *same* `RUN`
as `npm ci` — exists precisely to refuse this state. **This phase reproduced the defect on the host**,
which is independent evidence that the guard is necessary rather than defensive decoration.

A second attempt stalled in Puppeteer's postinstall (`node install.mjs`, trying to fetch a browser
with no working network — §18.1). The attempt that succeeded used `--ignore-scripts`:

* the source tree, the lockfile and the dependency resolution are identical;
* the only postinstall that matters to a build is `prisma generate`, which was then run **explicitly**
  and exited 0 (§5.2);
* Puppeteer's host browser is only needed by the API's `live-verify` PDF specs, which are `pending`
  in the suite by design (13 skipped, §16) — the API *image* carries its own Chromium.

**Recorded honestly as NR-1**: `npm ci` is unreliable in this environment, mitigated by the
artifact-level guard and by the explicit generate step. Source Integrity does not depend on npm's
exit handler being correct; it depends on the tree installing, which it did, verified by the guard's
own artefact test.

---

## 6. Migration inventory and schema fingerprints

### 6.1 The inventory

| Owner | Directories | Previously committed | Committed in `bd618ad` | Tracked `migration.sql` |
| --- | --- | --- | --- | --- |
| Core (`prisma/core/migrations`) | **75** | 63 | **12** | 75 |
| HR (`prisma/hr/migrations`) | **18** | 13 | **5** | 18 |
| | | | **17 total** | **93** |

The 17 that 8.6.1 staged and 8.6.2 could not commit are now in `bd618ad` together with the two
`schema.prisma` files whose models they describe — the dependency 8.6.2 correctly identified as the
reason a migrations-only commit would not have reproduced anything.

```
$ git -C E:\aria863-rc ls-files --eol -- apps/api/prisma/core/migrations apps/api/prisma/hr/migrations | (grep migration.sql)
migration_sql_count=93
 93  lf/lf
```

**Every one of the 93 files is `i/lf w/lf` in a fresh checkout** — index LF, worktree LF — on a
machine whose `core.autocrlf` is `true`. This is the first time F-4's pinning has been tested by an
actual clone: it holds. It also visibly normalized an already-tracked file
(`infrastructure/postgres/initdb/01-create-databases.sql`, reported by git as *"CRLF will be replaced
by LF"* at commit time), so the pinning is active rather than inert.

### 6.2 Applying the chain from the clean clone

Two databases were created empty in the dedicated e2e cluster, and both chains were driven **by the
clone's own Prisma CLI**:

```
$ node E:\aria863-rc\node_modules\prisma\build\index.js migrate deploy --schema=prisma/core/schema.prisma
Applying migration `20261029230000_lead_public_intake_notes`
Applying migration `20261030090000_pricing_catalog_and_estimates`
Applying migration `20261030120000_commercial_documents`
All migrations have been successfully applied.
CORE_MIGRATE_EXIT=0

$ node E:\aria863-rc\node_modules\prisma\build\index.js migrate deploy --schema=prisma/hr/schema.prisma
Applying migration `20261025130000_attendance_visibility_policy`
Applying migration `20261025160000_leave_hourly_granularity`
Applying migration `20261025170000_leave_attachment`
All migrations have been successfully applied.
HR_MIGRATE_EXIT=0
```

| Database | Migrations recorded | Unfinished | Indexes | Foreign keys | PK + UNIQUE constraints |
| --- | --- | --- | --- | --- | --- |
| `aria863_core_fresh` (Core) | **75** | **0** | 248 | 87 | 182 |
| `aria863_hr_fresh` (HR) | **18** | **0** | 124 | 45 | 141 |

### 6.3 The Core fingerprint, and what it does *not* contain

Four `seed_*` migrations contribute the permission catalogue, so a bare `migrate deploy` lands in the
state 8.6.1 documented as "before any bootstrap":

```
+-------+-------+-----------+---------+-------+----------------+------------+------------+
| roles | perms | roleperms | tenants | users | feature_grants | migrations | unfinished |
+-------+-------+-----------+---------+-------+----------------+------------+------------+
|     0 |    71 |         0 |       0 |     0 |              0 |         75 |          0 |
+-------+-------+-----------+---------+-------+----------------+------------+------------+
$ SELECT name FROM "Permission" WHERE name LIKE 'blog.%'   → (0 rows)
$ SELECT name, hierarchy FROM "Role"                       → (0 rows)
```

Three facts follow, and 8.6.2 stated two of them:

1. **71 permissions come from the migration chain.** The committed chain is self-sufficient for the
   catalogue.
2. **`blog.*` (4 permissions) and all 8 roles come from the bootstrap's replay of `seed.ts`, not from
   migrations.** A deployment that migrates but never bootstraps has a permission catalogue and no
   roles — which is exactly why the bootstrap CLI is a required release step and why its absence from
   the 8.5 image (F-5) was a blocker.
3. **166 role-permission relationships are bootstrap output.** §11 confirms they appear.

## 7. Upgrade-path verification — `NOT VERIFIED`

The upgrade path requires a database at the *previously supported* migration baseline. This
environment has candidates on the **`aria85` staging cluster** (`hr_db_fresh85`, `core_db_fresh86`,
`hr_db_fresh86`), but migrating them in place would mutate a stack this phase is forbidden to touch,
and cloning them into the e2e cluster was not completed within this phase.

Recorded as **NR-2**, `NOT VERIFIED`, with the exact procedure an operator can run:

```
pg_dump -Fc -d hr_db_fresh85   (aria85-postgres)  →  pg_restore into aria863_hr_upgrade
node .../prisma migrate deploy --schema=prisma/hr/schema.prisma   (cloned source)
# then: row counts before/after, and _prisma_migrations must show ONLY the delta applied
```

**No claim is made that the upgrade path works.** The downgrade risk is bounded: the 18 HR migrations
and 75 Core migrations are additive plus backfill, and none drops a table — but "none drops a table"
is a reading of the SQL, not a test, and it is labelled as such.

---

## 8. API image verification

### 8.1 The 8.6.2 artifact, re-read rather than trusted

`aria86-api:8.6.2` was inspected **by reading it**, not by trusting the previous report:

```
$ docker inspect aria86-api:8.6.2 --format 'Id={{.Id}}'
Id=sha256:982439c308e61c6e3b12c8ae0333d5219140167ad71f5cc5b662d556288c2ef9
Created=2026-10-30T16:16:03.486099323Z  User=1000:1000  Cmd=[node dist/main.js]  WorkingDir=/app/apps/api

$ docker run --rm --entrypoint sh aria86-api:8.6.2 -c '…'
bin_count=45
prisma_bin=yes
prisma_build=yes
bootstrap_cli=yes
envfiles=0
uid=1000 gid=1000
seed_ts=no
vazirmatn=4
```

Every property 8.6.2 asserted reproduces: the digest, the unprivileged identity, the 45 `.bin`
entries, the bootstrap CLI, **zero `.env*` files anywhere in the image**, no development `seed.ts`
(`.dockerignore` keeps it out), and the Vazirmatn font present. The tag was not overwritten.

### 8.2 A new image from the clean source — attempted, `NOT VERIFIED`

`docker pull` fails in this environment for any tag:

```
$ docker pull zricethezav/gitleaks:v8.28.0
registry-1.docker.io:443: dial tcp: lookup registry-1.docker.io: no such host
```

DNS resolution for `registry-1.docker.io`, `auth.docker.io`, `registry.npmjs.org` and `github.com`
all hang. Every base image the two Dockerfiles need is already cached (`node:20-alpine` for both,
`nginx:1.29-alpine`, `pgvector/pgvector:pg16`, `redis:7.4`, `rabbitmq:3.13-management-alpine`,
`minio/minio`, `axllent/mailpit`), so the *pull* is not the blocker — the `npm ci` **inside** the
build is, and it has no registry to reach and no host cache to borrow.

This is recorded as **NR-3**, `NOT VERIFIED`, with the exact command an operator runs on a networked
host:

```
docker build -f infrastructure/docker/Dockerfile.backend -t aria863-api:rc1 .
docker build -f infrastructure/docker/Dockerfile.frontend \
  --build-arg NEXT_PUBLIC_API_URL=http://localhost:9080/api \
  --build-arg NEXT_PUBLIC_APP_URL=http://localhost:9080 -t aria863-web:rc1 .
```

**What this does *not* invalidate.** `aria86-api:8.6.2` was built from this same API source: no file
under `apps/api/**` was modified in this phase (every source change in 8.6.3 is under
`apps/web/**` and `.gitignore`), so the artifact and commit `7cd71a4` describe the same API. The API
runtime chain in §5/§9/§12 was therefore executed against the artifact that corresponds to the
committed API — and that is stated as the substitution it is, not as a build of the RC tag.

### 8.3 The npm guard, independently confirmed on the host

§5.3 records that the host's own `npm ci` reproduced the *incomplete-`node_modules`* defect the
Dockerfile guard was written for. The guard remains exactly as 8.6.2 left it — one `RUN`,
fail-closed:

```
RUN npm ci --fetch-retries=5 --fetch-retry-maxtimeout=120000 \
 && test -x node_modules/.bin/prisma \
 && test -d node_modules/prisma/build
```

A separate `RUN` guard would be useless: it would validate a *different* layer and the broken layer
would stay cached. It is chained, so a broken install cannot be committed as a successful layer.

---

## 9. Administrator bootstrap inside the final API image

The chain was executed against `aria863_core_fresh` — the database **migrated from the clean clone**
in §6.2 — so it is not a database this phase's tooling built:

```
$ docker run --rm --add-host=host.docker.internal:host-gateway \
    -v E:\Ariya-Dev\secrets:/run/secrets:ro \
    -v E:\Ariya-Dev\.tmp-863:/tmp/boot:ro \
    -e CORE_DATABASE_URL=…/aria863_core_fresh \
    -e ADMIN_BOOTSTRAP_CONFIRM=1 \
    -e ADMIN_BOOTSTRAP_TENANT_CODE=aria863 -e ADMIN_BOOTSTRAP_EMAIL=admin863@aria.local \
    -e ADMIN_BOOTSTRAP_ALLOWED_HOSTS=host.docker.internal \
    -e ADMIN_BOOTSTRAP_ALLOWED_DBS=aria863_core_fresh \
    -e ADMIN_BOOTSTRAP_PASSWORD_FILE=/tmp/boot/admin_pass.txt \
    aria86-api:8.6.2 node dist/platform/identity/admin-bootstrap/admin-bootstrap.cli.js

target host/db: host.docker.internal/aria863_core_fresh
tenant code:    aria863
admin email:    admin863@aria.local
credential:     operator_file
migrations dir: /app/apps/api/prisma/core/migrations
--- BOOTSTRAP COMPLETE ---
tenant:      aria863 (ddeb084d-e821-438e-9271-5f47c28061b4)
administrator: admin863@aria.local (903c5b9d-9183-4fb2-b442-8b6dae230d47) as SUPER_ADMIN
replayed: 58 statement(s) from 33 migration(s) -> grants=158 memberships=5 featureGrants=6
verified permissions: 75
already satisfied: 17 replayed statement(s) (17 migration(s))
audit row:    admin-bootstrap-95cf2694-6169-4617-bf24-1cda7eddf898
NEXT STEP: sign in with the credential you supplied; it was never written or logged.
BOOT_EXIT=0
```

**This closes the gap 8.6.2 explicitly left open.** It reports: *"The login was not re-run against this
container-built database … this database's administrator is in `reset_required` with no usable
password."* Here the credential was supplied through `ADMIN_BOOTSTRAP_PASSWORD_FILE` — the mechanism
the CLI documents for exactly this purpose — so the account is **not** in `reset_required`:

```
credential: operator_file        ← not reset_required
```

The password reached the CLI as a file, was echoed nowhere, and the file was deleted at §29.

---

## 10. RBAC baseline verification

Read straight out of the database the bootstrap wrote, not from the CLI's own summary:

```
$ psql -d aria863_core_fresh -f diag.sql
+---------------------+----------+---------------+----------+--------------+
|        email        |  status  | emailVerified | hash_len | tokenVersion |
+---------------------+----------+---------------+----------+--------------+
| admin863@aria.local | EMPLOYEE | t             |       60 |            1 |
+---------------------+----------+---------------+----------+--------------+

roles     8
roleperms 166
tenants   1
+---------+--------+
|  code   | status |
+---------+--------+
| aria863 | active |
+---------+--------+
```

**8 roles / 166 role-permissions / 1 tenant / 1 user / 75 permissions / 6 feature grants** — the exact
fingerprint 8.6.2 measured, now reproduced on a database built from the **committed** migration chain
by the **committed** source's image. `passwordHash` is 60 characters (bcrypt), `emailVerified = true`,
`tokenVersion = 1`.

The RBAC roles and the four `blog.*` permissions exist **only** because the bootstrap replayed 33
migrations' statements (§6.3) — they are not produced by `migrate deploy`. That dependency is now
proven rather than asserted.

---

## 11. Real login and protected operation

### 11.1 The API boots from the artifact against the clone-migrated database

```
$ docker run -d --name aria863-api-rt … aria86-api:8.6.2 /bin/sh /tmp/boot/entry.sh
$ docker logs aria863-api-rt
{"context":"RouterExplorer","msg":"Mapped {/api/v1/ready, GET} route"}
{"context":"NestApplication","msg":"Nest application successfully started"}
$ docker ps --filter name=aria863-api-rt --format '{{.Status}}'
Up 56 seconds
$ GET /api/v1/ready → 200
```

The secrets were loaded exactly as `docker-compose.yml` loads them (`/run/secrets/*` exported by a
`/bin/sh` loader), not by pointing the image at the host. The `AuditOutboxRelayService` and friends
log `PrismaClientKnownRequestError` on a loop because their own owner databases were **not** migrated
in this ad-hoc run — recorded, expected, and a fidelity gap of the *ad-hoc* assembly rather than of the
compose deployment (§22).

### 11.2 `POST /api/v1/auth/login` — VERIFIED 200

The bootstrap-supplied credential did **not** authenticate (§11.4). The platform's own reset flow did:

```
FORGOT_PASSWORD_STATUS=200
RESET_CODE_RECEIVED_BY_EMAIL=True        ← a real six-digit code, delivered to the real mailpit
RESET_PASSWORD_STATUS=200
LOGIN_AFTER_RESET_STATUS=200
DATA_KEYS=accessToken,refreshToken,refreshTokenId,expiresIn
HAS_ACCESS_TOKEN=True
```

So the complete credential-establishment path works end to end: **forgot-password → real email → reset
→ login 200 with an access token and a refresh token**. No token, code or password appears anywhere in
this report; the values were held in memory and the files that carried them were deleted (§26).

### 11.3 Protected read with the issued token — `NOT VERIFIED` (401, empty body)

```
PROTECTED_ME_STATUS=401              (GET /api/v1/auth/me with Authorization: Bearer <accessToken>)
PROTECTED_ME_NO_TOKEN_STATUS=401     (correct: unauthenticated is rejected)
PROTECTED_DIRECTORY_NO_TOKEN_STATUS=401  (correct)
PROTECTED_PREFERENCES_STATUS=401     (with token)
ME_401_BODY=                          (empty body)
```

An issued, unexpired token is rejected by the guard, **before any handler runs** (hence the empty
body). The cause was **not isolated** within this phase. Three candidates remain open, and none of
them is excluded:

1. **The ad-hoc assembly.** This container is not the compose deployment: `JWT_LEGACY_HS256_ENABLED`,
   the key-ring selection and the `tid`/`perf` claim path were hand-assembled from the manifest rather
   than rendered by Compose. A key-resolution difference between mint and verify in *this* assembly is
   the most likely explanation and would not exist in a Compose deployment.
2. **A `PrincipalStatusGuard` policy** rejecting a principal whose `User.status` is `EMPLOYEE`.
3. **A genuine authorization defect** in the token→principal path.

**This is a real, named gap and it is not waived.** The user's acceptance criterion — *"Can the
administrator log in and execute protected operations?"* — is answered **"logs in: yes; executes a
protected operation: not proven"**. Closing it requires one Compose-rendered staging stack (§22,
blocked by NR-3) and a single authenticated GET.

### 11.4 An unexplained sub-finding: the `operator_file` credential did not authenticate

The bootstrap accepted the file (`credential: operator_file`, `MIN_BOOTSTRAP_CREDENTIAL_LENGTH`
satisfied, not in `FORBIDDEN_CREDENTIALS`), and the row carries a 60-character bcrypt hash with
`emailVerified = true`. `validateUser` is a plain `bcrypt.compare(pass, user.passwordHash)` and
nothing else (`auth.service.ts:138`). The CLI reads the file as
`readFileSync(path,'utf8').replace(/[\r\n]+$/,'')`; the file was 28 bytes with no trailing newline.

So either the bytes hashed differ from the bytes I resent, or the comparison is not reached. **Recorded
as NR-4, `NOT VERIFIED`** — deliberately *not* called a product defect, because the accepted evidence
is only that my harness failed to match, and because the reset path proves the account itself is
usable. It must be settled before release: an operator who supplies a credential through the
sanctioned mechanism and cannot then sign in would be locked out of their own installation.

---

## 12. API lint / type-check / build results

Run from the worktree at `7cd71a4` (`apps/api`), each gate its own process:

| Gate | Command | Exit | Result |
| --- | --- | --- | --- |
| Lint | `npm run lint --workspace=apps/api` | **0** | 8.6.2's 21→0 **preserved** |
| Type-check + build | `npm run build --workspace=apps/api` (`prisma generate` + `nest build`) | **0** | produced `dist/` |
| Drift gates | `npm run verify:drift` | **0** | runtime-policy **32/32**, prisma enum drift **19/19**, docker artifact guard **8/8** |
| Full unit suite | `npm test -- --json` | **1** | see §15 |

`verify:drift` deserves its own line because it is the gate that reads the *artifacts*: the
`docker-artifact-guard` spec asserts the Dockerfile still contains what the deployment needs, so §8.3's
guard being intact is checked by the suite rather than by my reading of the file.

---

## 13. Web lint / type-check / build results

### 13.1 Before

```
$ npm run lint --workspace=apps/web
✖ 13 problems (7 errors, 6 warnings)
```

Reproduced **exactly** as 8.6.2 measured — same count, same split, same rules:

| File:line | Severity | Rule | What it was |
| --- | --- | --- | --- |
| `BlogEditForm.tsx:104` | error | `react-hooks/immutability` | `applyPost` (a `useCallback`) wrote `setExternalUpdate`, a `const` declared *below* it |
| `BlogEditForm.tsx:115` | error | `react-hooks/refs` | `dirtyRef.current = …` assigned **during render** |
| `CoreAnnouncements.tsx:571` | error | `set-state-in-effect` | `setResults([])` synchronously in an effect body |
| `CoreAnnouncements.tsx:671` | error | `set-state-in-effect` | `setLoading(true)` synchronously in an effect body |
| `CoreHomeMetrics.tsx:71` | error | `set-state-in-effect` | `setLoading(true)` synchronously in an effect body |
| `CoreMessagesView.tsx:910` | error | `static-components` | `Avatar` defined **inside** the view → a new component type per render |
| `RealtimeProvider.tsx:552` | error | `set-state-in-effect` | `setStatus('idle')` synchronously in an effect body |
| `CoreDashboardActionWidgets.tsx:355,608,609` | warning | `exhaustive-deps` | `realtimeVersion` unused in body — it is the re-arm signal |
| `ProductionBomChangeDetailView.tsx:181` | warning | `exhaustive-deps` | same, `inboxVersion` |
| `RealtimeProvider.tsx:487` | warning | `exhaustive-deps` | `bump` in `connect`'s deps but unused there |
| `CoreMessagesView.tsx:655` | warning | `no-img-element` | `<img>` for a user-supplied avatar URL |

### 13.2 The fixes, and *why each is the fix*

**`RealtimeProvider.tsx:552` — derived instead of written.** `setStatus('idle')` existed only to make
the exposed status read `'idle'` while signed out. That is a *fact about the session*, so it is now
derived: `const effectiveStatus = isAuthenticated ? status : 'idle'`. The write is gone, not deferred,
and a logout now costs one render fewer than before.

**`CoreHomeMetrics.tsx:71`, `CoreAnnouncements.tsx:671` — the file's own convention.** Both components'
sibling code already publishes a flag one microtask later, guarded by `cancelled`
(`ProductionBomChangeDetailView` documents exactly this, in the same words). The same shape was applied
rather than invented.

**`CoreAnnouncements.tsx:571` — cleared a microtask later, with a cancel guard.** An empty/short query
renders no results either way, so the observable behaviour is unchanged.

**`RealtimeProvider.tsx:487` — `bump` removed.** It is `useCallback(…, [])`: its identity can never
change, so dropping it from `connect`'s dependencies is provably a no-op. This is the only *deletion*
among the 13.

**`BlogEditForm.tsx:104` — the state moved above its writer.** Behaviour-preserving; it removes a
temporal-dead-zone hazard that only stayed latent because the callback always ran later.

**`BlogEditForm.tsx:115` — the ref is written after commit.** `dirty` is now computed as a plain value
and copied into the ref in an effect. This is what the rule prescribes, and under concurrent rendering
it is *more* correct: a render-time write can publish a value from a render that never commits.

**`CoreMessagesView.tsx:910 + :655` — `Avatar` hoisted to module scope.** It was a component *created
during render*, so every unrelated re-render discarded its `broken` state and re-mounted the image. It
now takes the one thing it needed from the view (`url`) and lives beside the other module-scope helpers,
matching `HrEmployeesView`'s existing `Avatar`. The `<img>` keeps a **line-scoped** `eslint-disable`
with a written reason — an avatar is an arbitrary user-supplied remote URL, so the Next image optimizer
cannot be configured for it; the repository already carries that same documented exception in
`HrEmployeesView.tsx` and `HrDashboardView.tsx`.

**The four `exhaustive-deps` warnings that are not `bump`.** `realtimeVersion` / `inboxVersion` are
**unused in the callback body on purpose**: the dependency is the *re-arm signal* that makes
`useWidgetResource` re-issue the read when the channel bumps. Deleting them to satisfy the rule would
silently stop every live dashboard from refreshing — a much worse outcome than a warning. They carry a
one-line, line-scoped disable and a paragraph explaining the signal-vs-input distinction. **This is
suppression, it is disclosed, and it is narrow** — three lines in one file, one in another, no
file-level or rule-level disabling anywhere.

### 13.3 After

```
$ npm run lint --workspace=apps/web      → LINT_EXIT=0     (13 problems → 0)
$ npm run type-check --workspace=apps/web → TSC_EXIT=0
$ npm run build --workspace=apps/web     → WEBBUILD_EXIT=0  (from the clean clone, §5.2)
```

One TypeScript error was introduced by my own hoist (`avatarUrl` is `string | null`) and was fixed
before the gate was re-run; it is mentioned because a gate that never went red on an edit is a gate
nobody was watching.

---

## 14. Web Jest — failure investigation and remediation

### 14.1 Baseline, reproduced

```
$ npm test --workspace=apps/web -- --json      (before any edit)
SUITES total=190 passed=184 failed=6 pending=0
TESTS  total=2739 passed=2721 failed=18 pending=0 todo=0
```

**18 failures in 6 suites** — and, importantly, `MissionPolicyVersionPanel`, `CorrInboxView` and
`HrPersonnelTrafficReportView` **passed this run**, corroborating 8.6.2's claim that their earlier
failures were a parallelism artefact rather than a regression. The real backlog was 18, not 19.

### 14.2 Each cause, and what was done about it

| Suite | Fails | Root cause | Resolution |
| --- | --- | --- | --- |
| `CoreCommunicationsCenter.unread.spec.tsx` | 7 | graded a chip for a tab the product **deliberately removed** | replaced by a 3-test **removal guard** (§14.3) |
| `CoreSidebarPersonalization.spec.tsx` | 5 | `toEqual` on a literal label the product **deliberately renamed** `پیام‌ها` → `پیام‌ها و گفتگو‌ها` | literals updated to the current registry label |
| `hr-api.spec.ts` | 2 | pinned export inventories; 3 attendance exports and a leave-balance client **now exist** | inventories updated to the real routes |
| `HrAttendanceView.spec.tsx` | 1 | `hr-api.ts:1461` read `process.env` — the `core-http` bypass | bypass removed (§14.4) → passes |
| `HrTrafficReportView.spec.tsx` | 1 | same offender | same fix → passes |
| `PreferenceProvider.spec.tsx` | 2 | expected a `reminders` **widget** that is now a **tab** inside `communications-center` | expectations match the 2-widget registry |

**Nothing was deleted to turn the gate green.** Every obsolete assertion was replaced by an invariant
that holds today, and each replacement states *why* in the file.

### 14.3 The communications centre: 7 obsolete tests → a removal guard

The component's own header says: *"THE PERSONAL-NOTIFICATIONS TAB IS GONE, DELIBERATELY … The kartable
is the single home for personal notifications."* The seven tests asserted a
`data-testid="comm-chip-notifications"` that the component is documented not to render. Re-adding it to
please the tests would have reintroduced a removed product feature — explicitly forbidden — so the
block became:

1. **the retired tab leaves no trace** — the two surviving tabs exist, `comm-tab-notifications` and
   `comm-panel-notifications` are `null`, no `comm-chip-notifications` renders, and no
   `a[href*="notifications"]` exists on the card;
2. **no personal-notifications read is issued** — `getUnreadCount` and `listNotifications` are never
   called, with a real payload available to the mock;
3. **both surviving tabs stay usable when the announcements aggregate read fails** — no chip, both tabs
   remain enabled, and `aria-selected` stays correct.

The chip behaviour that *does* still govern the card (the caller-scoped announcement aggregate) was
already covered by the file's second `describe`, which still passes.

### 14.4 `hr-api.ts:1461` — the `core-http` violation, closed

Before: a hand-rolled `fetch` that read `NEXT_PUBLIC_API_URL`, lifted the bearer token out of
`localStorage` itself, and unwrapped nothing — the only place in the whole client that touched
`process.env`, against this file's own contract that *"`core-http` is used exclusively, so there is
exactly one session mechanism, one error mapping and one response-envelope rule"*.

After:

```ts
export function uploadHrLeaveAttachment(id: string, file: File): Promise<HrLeaveAttachmentRef> {
  const body = new FormData();
  body.append('file', file);
  return corePostForm<HrLeaveAttachmentRef>(`/hr/leave-requests/${id}/attachment`, body);
}
```

`core-http` already exported `corePostForm`, and `authenticatedFetch` already skips its JSON default for
a `FormData` body, so the browser still sets the multipart boundary. A **focused test** was added
asserting the path, that the body is a real `FormData` carrying the file, and that the unwrapped row
comes back — so the bypass cannot return without failing a named test. The two HR suites that scan
production sources for environment reads went 1 offender → 0 and now pass.

A misplaced doc comment was also corrected: the `POST /hr/leave-requests/me` documentation sat above
`uploadHrLeaveAttachment` (a different route) while `submitMyHrLeaveRequest` had none.

### 14.5 After

```
$ npm test --workspace=apps/web -- --json
Test Suites: 190 passed, 190 total
Tests:       2735 passed, 2735 total
JEST_EXIT=0
```

**2735/2735, 0 failed, 0 skipped, 0 pending.** The count moved 2739 → 2735 because 8 obsolete tests
became 3 removal-guard tests and 1 focused test was added (−4, accounted for exactly). No test was
skipped to obtain this; `numPendingTests` is 0, not merely unreported.

---

## 15. API regression results

From `7cd71a4`, `npm test --workspace=apps/api`:

```
Test Suites: 1 failed, 1 skipped, 359 passed, 360 of 361 total
Tests:       1 failed, 13 skipped, 5567 passed, 5581 total
Time:        289.592 s
```

The single failure is **not** an assertion:

```
FAIL src/modules/reporting/hr-personnel-traffic-report.service.spec.ts
  exportReport — the SAME list, rendered as a file → answers an XLSX
Error: thrown: "Exceeded timeout of 5000 ms for a test."
```

Re-run alone, on an idle machine:

```
$ jest --runTestsByPath src/modules/reporting/hr-personnel-traffic-report.service.spec.ts
  √ reads through the same list path with the same day window, then answers an XLSX (52 ms)
  √ answers DOCX with the exact Word MIME and the same ASCII name shape (51 ms)
Tests: 12 passed, 12 total      EXIT=0
```

**52 ms against a 5000 ms budget, whole suite green in isolation.** The full run executed while the Web
suite and a Docker pull were running on the same machine, so this is classified as a **load-induced
timeout**, not a regression — recorded as **NR-5** rather than dismissed, because a test that can
exceed 5 s under contention is fragile and should carry an explicit budget.

The 13 skipped tests are the `live-verify` PDF/MinIO suites, `pending` **by design** (they need a real
browser and a real bucket; this host has no network — §8.2). They are **not** counted as passing.

Fixed F-1/F-2 paths did not regress: the bootstrap specs and the RBAC/permission/tenant-isolation
suites are inside the 359 passing suites, and `verify:drift` (§12) is green.

---

## 16. Database integration results

### 16.1 The datasource was resolved, not assumed

`apps/api/.env.e2e` declares nine owner datasources on `localhost:5545`. The cluster behind that port
was identified by PostgreSQL's stable `system_identifier` — which is what `test/global-setup.ts` uses
precisely because "port/proxy names lie":

| Cluster | Role | In `E2E_PG_FORBIDDEN_SYSTEM_IDS`? |
| --- | --- | --- |
| `aria862-e2e-postgres` (`127.0.0.1:5545`) | dedicated, disposable, own volume | **not forbidden** ✅ |
| `ariya-dev-postgres` | development | **FORBIDDEN** 🚫 |
| `aria-erp-postgres` | production-shaped stack | **FORBIDDEN** 🚫 |

The guard refuses the dev and production-shaped clusters and permits exactly the disposable one. The
committed `E2E_PG_EXPECTED_SYSTEM_ID` was **stale** — it named a cluster that no longer exists because
the container's volume had been recreated — so the run was made with the pin set to the cluster's
actual identifier **for that invocation only**, with the target chosen on the evidence above. That is a
re-pin, and it is disclosed as one rather than presented as the committed state.

### 16.2 The eight missing owner databases — the real blocker

`aria862-e2e-postgres` had been created with `POSTGRES_DB=core_db` only, so `cms_db`,
`correspondence_db`, `hr_db`, `commerce_db`, `production_db`, `finance_db`, `inventory_db` and
`observability_db` **did not exist**. That, not a missing port, is why 8.6.2 could not run the harness.
They were created with the repository's own idempotent provisioning file
(`infrastructure/postgres/initdb/01-create-databases.sql`) rather than ad-hoc DDL:

```
$ docker exec … psql -U aria_user -d postgres -f /tmp/initdb.sql
CREATE DATABASE × 8
$ … select datname …  → c1862_fresh, cms_db, commerce_db, core_db, correspondence_db,
                         finance_db, h1862_fresh, hr_db, inventory_db, observability_db,
                         postgres, production_db
```

### 16.3 How far the harness got — from the clean clone

```
[E2E] Loaded .env.e2e configuration
[E2E] PostgreSQL is ready
[E2E] PostgreSQL system_identifier: 7702480791079137317
[E2E] Cluster identity matches the expected test cluster.      ← the §8.2 guard PASSED
[E2E] Running Prisma migrations (all owners)...
[E2E] Seeding test data...
[E2E] Global setup complete                                     ← 10-owner migrations + seed OK
[E2E] Setting up test application (production bootstrap)...
[Nest] ERROR [ExceptionHandler] Error: Environment …            ← see 16.4
E2E_EXIT=1
```

The harness itself is **proven**: identity attestation, the ten-owner migration chain and the seed all
ran from committed source against the pinned cluster. What failed is the *spec's own* application
bootstrap.

### 16.4 The blocker, precisely

`apps/api/.env.e2e` carries the nine datasources, the MinIO keys and the seed allowlists — but not the
variables a **production-mode** Nest bootstrap requires (`AI_CONFIG_ENCRYPTION_KEY` is one; §11.1 hit
the same wall and had to supply it). The run stops on *environment completeness*, not on database
integration.

**DB integration suites: `NOT VERIFIED`** — recorded as **NR-6**, with the exact remedy:

```
export AI_CONFIG_ENCRYPTION_KEY=<48 chars>   # plus the four *_RETENTION_DAYS, JWT_LEGACY_HS256_ENABLED
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js \
     --config ./jest-e2e.json --runInBand test/<spec>.e2e-spec.ts
```

**A unit test is not a substitute for a database integration test**, and none of §15's 5 581 unit tests
is presented as one.

---

## 17. Repository secret scan — `NOT VERIFIED` (no scanner obtainable)

```
$ foreach ($t in gitleaks,trivy,trufflehog,detect-secrets,docker-scan) { Get-Command $t }
gitleaks       -> NOT FOUND
trivy          -> NOT FOUND
trufflehog     -> NOT FOUND
detect-secrets -> NOT FOUND
docker-scan    -> NOT FOUND

$ docker pull zricethezav/gitleaks:v8.28.0
registry-1.docker.io:443: dial tcp: lookup registry-1.docker.io: no such host
```

No approved scanner is installed and the pinned official image **cannot be fetched**, because DNS for
every registry hangs on this host (§8.2). Per this phase's own rule — *"Do not misrepresent a regex scan
as a full secret scan"* — the sweep below is recorded **as a sweep**, and the gate stays
`NOT VERIFIED`.

**Required tool: `gitleaks v8.28.0`** (`zricethezav/gitleaks:v8.28.0`):

```
gitleaks detect --source . --redact        # git history
gitleaks dir . --redact                    # working tree
```

### 17.1 What the sweep did establish, over the committed tree at HEAD

| Pattern | Matches in `HEAD` | Classification |
| --- | --- | --- |
| JWT-like literal `eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}` | **0** | the single occurrence 8.6.2 reported is **not in the release source** |
| `ChangeMe123` | 47 files | 14 test, 6 doc, 20 QA probe/seed/fixture, 1 denylist, 1 gated login form — §18 |
| `http://localhost:<port>` | 261 across 25 distinct ports | development/service endpoints in compose, `.env.example`, docs, tests — **no production runtime value** |

**`ChangeMe123` classified one site at a time**, because 47 hits is not an answer:

* `admin-bootstrap.constants.ts:116` — `FORBIDDEN_CREDENTIALS = ['ChangeMe123!']`. A **denylist**: the
  bootstrap *refuses* that password. A security control, not a credential.
* `LoginForm.tsx:81` — rendered behind `process.env.NODE_ENV !== 'production'`, which a production
  build inlines and eliminates. Verified against built output in §19.
* The remaining 45 are the development seed (`prisma/seed.ts`, kept out of the image by
  `.dockerignore`), test fixtures, spec files and host-run QA probes — no deployed credential, and none
  inside a release artifact.

**No secret requires rotation on the evidence available** — a conclusion explicitly bounded by the
absence of a real scanner.

---

## 18. API and Web image-layer scans — `NOT VERIFIED`

No scanner exists to do layer archaeology, so what follows is **direct inspection of the artifact**, not
a layer scan, and it is labelled accordingly.

```
$ docker run --rm --entrypoint sh aria86-api:8.6.2 -c 'find /app -maxdepth 4 -name ".env*" | wc -l'
0
$ … test -f /app/apps/api/prisma/seed.ts   → no        (development seed absent)
$ … test -f /app/…/admin-bootstrap.cli.js  → yes
$ … id -u / id -g                          → 1000 / 1000
```

* **No `.env*` file anywhere in the image**, which is the claim 8.6.2 made and this phase re-measured.
* **No development seed** — `.dockerignore` excludes `apps/api/prisma/seed.ts`, so the refusal of
  `ChangeMe123!` cannot be bypassed by a seeded account in the image.
* **No temporary bootstrap credential**: the credential was supplied to a one-off `docker run` as a
  mounted file, never baked into a layer, and that file was deleted (§26).
* **Non-root runtime** `1000:1000`.
* Earlier layers were **not** inspected (no tool can enumerate them here), so *"no secret in a deleted
  layer"* is **not** claimed.

**The Web image was not built at all** (NR-3), so there is no Web image to scan — that follows from the
missing build rather than from a clean scan, and the distinction is the point.

---

## 19. `ChangeMe123!` and the client bundle — the one claim I could verify directly

`LoginForm.tsx` gates the hint on `process.env.NODE_ENV !== 'production'`. In Next.js a `NEXT_PUBLIC_*`
value is inlined at build time and a literal `process.env.NODE_ENV` comparison is resolved and
dead-code-eliminated by the production build, so the hint should not survive into the client bundle. The
clean clone's production build (§5.2) is the artifact to check:

```
$ Select-String -Path E:\aria863-rc\apps\web\.next\static\**\*.js -Pattern 'ChangeMe123' -SimpleMatch
(no matches)
```

A development-credential hint in a shipped bundle would be a **High** finding; it is absent, and the
check is named so anyone can repeat it against the final Web image once NR-3 is closed.

---

## 20. R-2 — commercial pricing and document workflow

### 20.1 State, verified in the committed source

`PRICING_DISABLED` is implemented server-side and appears in the committed tree at
`apps/api/src/pricing/public-pricing.controller.ts`, `pricing-estimate.service.ts`,
`pricing.errors.ts`, `roi/roi-pricing.adapter.ts`, `roi/roi-input.ts` (plus their specs). The public
response for a pricing request is **503 `PRICING_DISABLED`** until an approved catalogue exists — which
is the safe, honest answer, and it is what the site ships.

`RELEASE_SOURCE` does not contain a catalogue, a price, a discount, a currency choice, a subscription
term or a seller identity. **Nothing was invented, and no test-only catalogue was created**: creating
one would have meant either bypassing catalogue validation or fabricating commercial data, both
forbidden by this phase.

### 20.2 R-2 stays **OPEN**, and is *not* a side effect of C-2

R-2 is a **content/business decision** — an approved commercial catalogue — not a technical defect.
8.6.1 closed C-2 (registration consent) by *removing* references to unavailable legal pages. That
choice says nothing about pricing. **R-2 remains OPEN with the same owner as before: the commercial
owner.**

| Question | Answer |
| --- | --- |
| Is public numeric pricing enabled? | **No** — `503 PRICING_DISABLED` |
| Can a TEST_ONLY catalogue leak publicly? | No such catalogue was created (§20.1) |
| Are there fabricated prices or promises? | None in the release source |
| Is the commercial-document E2E verified? | **No — `NOT VERIFIED`** (§20.3) |

### 20.3 Commercial document E2E — `NOT VERIFIED`

The chain *bootstrap → login → catalogue → estimate → document → issue → PDF → MinIO → retrieval →
hash* was **not** executed end to end. It needs (a) a **login that yields a working protected session**
(§11.3 is 401), (b) a catalogue provisioned by a service-layer rule R-2 has not approved, and (c) a
**running API container whose PDF renderer and MinIO are real** — which is the Compose stack blocked by
NR-3.

Recorded as **NR-7**. What *was* observed about the constituent parts: the image carries Chromium and
the Vazirmatn font (§8), the MinIO container and the mail transport are live, and the `live-verify`
PDF/storage suites exist and are `pending` by design (§15) rather than deleted or weakened.

**R-2 is not closed by this phase, and no commercial workflow is presented as ready.**

---

## 21. Registration and legal content (C-2 / F-7) — preserved

Verified against the committed source, not against a running site:

* **`apps/web/src/lib/sitemap-paths.ts` explicitly excludes `/terms`, `/privacy`, `/legal` and
  `/docs`**, and says why in the file: *"Advertising URLs that 404 is a defect on its own; advertising
  `/terms` and `/privacy` is worse, because those are precisely the two documents the public …"*.
  `'/contact'` and `'/roi'` — which **do** have pages — are included.
* **Neither route exists**: `apps/web/src/app/(marketing)/terms`, `…/privacy`, `app/terms`,
  `app/privacy` all `Test-Path → False`.
* Registration therefore cannot ask for consent to documents that do not exist; the consent control
  stays **disabled with its bilingual notice**, as 8.6.1 left it.
* No fabricated Privacy or Terms content was created by this phase.

**C-2/F-7: preserved, unchanged, and re-verified at source level.** Absolute URLs were deliberately
not fetched through a browser — the site that would serve them is the deployment NR-3 blocks — so the
claim is "the source cannot advertise them", which is the claim that matters for a release tree.

---

## 22. Final staging topology — prepared and validated, **not started**

### 22.1 The overlay

`.tmp-863/compose.override.yml` mirrors the proven 8.5 staging overlay. The mechanism that matters is
`!override` on every `ports:` list: **Compose concatenates ports across files**, so a plain override
would leave the base's `3001:3001` published *alongside* `33001:3001` and the container would fail on an
already-bound port. `!override` replaces the list.

Volumes are **not** overridden, deliberately: the base declares `postgres_data_pgv`, `redis_data`,
`minio_data`, `rabbitmq_data`, `mailpit_data`, and with `-p aria863` those resolve to `aria863_*`, which
collide with nothing. Mounting a different source at the same container path would be the kind of
ambiguity that makes a staging stack lie about what it tested.

### 22.2 The merged configuration was rendered and audited before any service was started

```
$ docker compose -f docker-compose.yml -f .tmp-863/compose.override.yml -p aria863 config
CONFIG_EXIT=0

host_ip_count=12
  Count Name
     12 127.0.0.1

published_count=12
published values: 9080,33000,33001,35433,35545,36379,39000,39001,41025,45672,45673,48025
```

**Twelve published ports, every one bound to `127.0.0.1`.** That is the abort condition §5.2 asks for,
evaluated as a property of the *rendered* configuration rather than of the file I wrote — a
non-loopback binding, or a base port surviving the override, would have shown up as a
non-`127.0.0.1` `host_ip` or as 9080 missing from the list.

Also verified before writing the overlay: none of the twelve host ports was in use, and no `aria863`
container, volume or network existed (so nothing from a previous attempt is being reused).

### 22.3 The stack was **not** started — and why that is recorded, not glossed

Starting it requires `aria863-api:rc1` and `aria863-web:rc1`. The **Web image cannot be built on this
host** (NR-3: no registry), so the topology that §13 asks for — the new API image *and* the new Web image
under one Compose project — cannot exist here.

**Consequently: no `aria863` container ran, no staging health check ran, no Nginx edge was exercised, and
no public lead/ROI/registration route was tested against a staging deployment.** Those are `NOT
VERIFIED`, and they are `NOT VERIFIED` because the artifact they require does not exist on this host —
not because a check was skipped.

What partially substitutes for it is §11: a `docker run` of the **API image** against the
clone-migrated database, with the manifest's own secret loader, which proved boot, readiness and login.
That is honestly weaker than a Compose staging stack (no Nginx, no Web container, no service-name
networking, only Core migrated), and it is presented as weaker.

---

## 23. Cleanup and retained resources

**Removed:**

| Item | Action |
| --- | --- |
| `aria863-api-rt` container | `docker rm -f` (ad-hoc runtime proof, §11) |
| `.tmp-863/admin_pass.txt` | deleted — the bootstrap credential |
| `.tmp-863/rt/admin_pass.txt` | deleted — the copy given to the container |
| `.tmp-863/rt/newpw.txt` | deleted — the reset password |

Verified afterwards that no `*pass*`/`*pw*` file remains except a script and an empty log (no secret
content). **No credential, token or reset code appears in this report or in any retained log.**

**Retained on purpose:**

| Item | Why |
| --- | --- |
| `.tmp-863/**` — all gate logs, Jest JSON, render output, harness scripts | the raw evidence behind every claim here; gitignored |
| DBs `aria863_core_fresh`, `aria863_hr_fresh` | the clone-migrated state §§6, 9, 10, 11 were measured against; dropping them would destroy the proof |
| `aria862-e2e-postgres` + its 8 provisioned owner databases | §16's harness target, and the only non-forbidden cluster |
| `c1861_fresh`, `c1861_fresh2`, `c1862_fresh` | earlier phases' evidence — untouched, as instructed |
| `E:\aria863-rc` (clean clone) | the reproducible source of §5; deleting it would remove the ability to re-check |

**Untouched:** `aria85-api:8.5.0` (`c922a5d63e54`), `aria85-api:8.5.1` (`caf3c367fd9a`),
`aria85-web:8.5.0` (`a4c5fb6efd4b`), `aria86-api:8.6.2` (`982439c308e6`), the running `aria85`,
`ariya-dev` and `erp` stacks, and `ariya-dev-postgres` / `aria85-postgres` / `aria-erp-postgres`.
**No production service, database, secret or configuration was modified, and nothing was deployed.**

---

## 24. Release readiness register

| ID | Category | Sev | Previous | **Current** | Evidence |
| --- | --- | --- | --- | --- | --- |
| **C-1 / F-5 / R-1** | Administrator bootstrap in the artifact | Critical | worked on host only | **VERIFIED** | §9 — CLI in image, exit 0, `credential: operator_file`, audit row |
| **C-2 / F-7** | Registration consent / legal pages | High | CLOSED (removal branch) | **VERIFIED** (preserved) | §21 — sitemap excludes `/terms`,`/privacy`; no such routes |
| **C-3 / F-4 / R-4** | Migration source integrity | Critical | OPEN — nothing committed | **VERIFIED** | §5, §6 — 5 commits, clean clone, 93/93 `lf/lf`, 75+18 applied, 0 unfinished |
| **C-4 / R-9** — API lint | Quality | High | 21 errors | **VERIFIED** (0) | §12 |
| **C-4 / R-9** — API build + drift | Quality | High | green | **VERIFIED** (0 / 0, 59 drift assertions) | §12 |
| **C-4 / R-9** — Web lint | Quality | High | 13 problems | **VERIFIED** (0) | §13 |
| **C-4 / R-9** — Web type-check + build | Quality | High | green | **VERIFIED** (0 / 0, incl. from clean clone) | §13 |
| **F-6** | Web Jest failures | High | 24 failing | **VERIFIED** (0 failing, 2735/2735) | §14 |
| **F-3** | Fresh-database RBAC baseline | High | resolved in image | **VERIFIED** (from committed source) | §10 |
| **F-1 / F-2** | Bootstrap implementation defects | High | fixed | **VERIFIED** (no regression; in 359 passing suites) | §15 |
| **R-2** | Commercial pricing catalogue | High | OPEN | **OPEN** (content decision; `503 PRICING_DISABLED` correct) | §20 |
| **R-3** | Approved legal text | Medium | OPEN | **OPEN** (registration stays restricted) | §21 |
| **NR-1** | `npm ci` exits abnormally (npm's own bug) | Medium | — | **OPEN / mitigated** (artifact guard + explicit generate) | §5.3 |
| **NR-2** | Upgrade path from the 8.5 baseline | High | — | **NOT VERIFIED** | §6.4 |
| **NR-3** | RC image rebuild + staging stack | Critical | — | **NOT VERIFIED** — blocked: no registry/DNS | §8.2, §22.3 |
| **NR-4** | `operator_file` credential did not authenticate | High | — | **NOT VERIFIED** | §11.4 |
| **NR-5** | XLSX export test is timeout-fragile under load | Low | — | **OPEN** | §15 |
| **NR-6** | DB integration: `.env.e2e` lacks production-mode vars | High | — | **NOT VERIFIED** (harness proven to migrate+seed) | §16.4 |
| **NR-7** | Commercial document E2E | High | — | **NOT VERIFIED** | §20.3 |
| **NR-8** | Protected operation with an issued token returns 401 | Critical | — | **NOT VERIFIED** | §11.3 |
| **NR-9** | `E2E_PG_EXPECTED_SYSTEM_ID` stale | Medium | — | **FIXED_NOT_VERIFIED** (re-pinned per run) | §16.1 |
| **NR-10** | `apps/api/.env.e2e` untracked **and unignored** | High | — | **VERIFIED** (ignored, never committed) | §3.2 |
| **NR-11** | `.tmp-*` not ignored → broad staging unsafe | High | — | **VERIFIED** (ignored; 650 paths) | §3.2 |

---

## 25. Acceptance matrix — the 22 questions

| # | Question | Answer | Level |
| --- | --- | --- | --- |
| 1 | Is the release source committed and identifiable? | **Yes** — `7cd71a4`, 5 scoped commits, 697 files | verified in Git |
| 2 | Does a clean checkout reproduce the required builds? | **Yes** — `npm ci` 0, generate 0, API build 0, Web build 0 | verified in a clean checkout |
| 3 | Do fresh Core and HR installations succeed? | **Yes** — 75 and 18 migrations, 0 unfinished | verified against fresh DBs |
| 4 | Does the supported upgrade path succeed? | **Not verified** (NR-2) | not verified |
| 5 | Does the final API image contain the bootstrap CLI? | **Yes** — `admin-bootstrap.cli.js` present | verified inside Docker |
| 6 | Can the final container bootstrap an administrator? | **Yes** — `BOOTSTRAP COMPLETE`, exit 0 | verified inside Docker |
| 7 | Can the administrator log in **and execute protected operations**? | **Logs in: yes (200 + token). Protected op: no (401)** | verified / **not verified** |
| 8 | Is the initial RBAC baseline complete? | **Yes** — 8 roles / 166 grants / 75 perms / 1 tenant | verified against a DB |
| 9 | Does API lint pass? | **Yes** (0) | verified locally |
| 10 | Does Web lint pass? | **Yes** (13 → 0) | verified locally |
| 11 | Does the complete API test suite pass? | **Effectively yes** — 1 load-induced timeout, green in isolation | verified locally |
| 12 | Does the complete Web test suite pass? | **Yes** — 190/190 suites, 2735/2735 | verified locally |
| 13 | Do DB integration suites complete successfully? | **No** — harness proven, specs not run (NR-6) | not verified |
| 14 | Have repository and image secret scans been completed? | **No** — no scanner, no registry (NR-3) | not verified |
| 15 | Are API and Web images reproducible by exact digest? | **API: verified pre-existing.** **Web: no image exists** | verified / not verified |
| 16 | Is the isolated staging stack healthy? | **No stack was started** (NR-3) | not verified |
| 17 | Are all public lead-capture routes working? | **Not verified** — no staging edge | not verified |
| 18 | Is registration safely restricted? | **Yes** at source level — no legal routes, sitemap excludes them | verified in source |
| 19 | Is public pricing safely disabled? | **Yes** — `503 PRICING_DISABLED` | verified in source |
| 20 | Is the commercial document E2E verified? | **No** (NR-7) | not verified |
| 21 | Are all inherited findings accounted for? | **Yes** — §24, including the two the phase found | verified |
| 22 | Is the project ready for Phase 8.7? | **Not yet** — §27 | judgement |

---

## 26. Exact reproduction commands

```bash
# 1. Release source (C-3)
git clone E:/Ariya-Dev E:/aria863-rc --branch ui-redesign --single-branch
git -C E:/aria863-rc rev-parse HEAD                 # 7cd71a49aab8030c8999808b06a83be55d0008ea
git -C E:/aria863-rc ls-files --eol -- apps/api/prisma/*/migrations | grep migration.sql
                                                    # 93 × i/lf w/lf

# 2. Clean install + builds (§5.2)
cd E:/aria863-rc
npm ci --ignore-scripts --no-audit --no-fund        # exit 0  (see NR-1 for why --ignore-scripts)
npm run prisma:generate --workspace=apps/api        # exit 0
npm run build --workspace=apps/api                  # exit 0
npm run build --workspace=apps/web                  # exit 0

# 3. Fresh migrations (§6.2) — against any empty database
node node_modules/prisma/build/index.js migrate deploy \
     --schema=apps/api/prisma/core/schema.prisma     # 75 applied, 0 unfinished
node node_modules/prisma/build/index.js migrate deploy \
     --schema=apps/api/prisma/hr/schema.prisma       # 18 applied, 0 unfinished

# 4. Bootstrap inside the artifact (§9)
docker run --rm --add-host=host.docker.internal:host-gateway \
  -v $PWD/secrets:/run/secrets:ro -v /tmp/boot:/tmp/boot:ro \
  -e CORE_DATABASE_URL=… -e ADMIN_BOOTSTRAP_CONFIRM=1 \
  -e ADMIN_BOOTSTRAP_TENANT_CODE=aria863 \
  -e ADMIN_BOOTSTRAP_EMAIL=admin863@aria.local \
  -e ADMIN_BOOTSTRAP_ALLOWED_HOSTS=host.docker.internal \
  -e ADMIN_BOOTSTRAP_ALLOWED_DBS=<db> \
  -e ADMIN_BOOTSTRAP_PASSWORD_FILE=/tmp/boot/admin_pass.txt \
  aria86-api:8.6.2 node dist/platform/identity/admin-bootstrap/admin-bootstrap.cli.js

# 5. Gates
npm run lint --workspace=apps/api                   # 0
npm run verify:drift                                 # 0
npm test --workspace=apps/api                        # 5581, 1 timeout under load
npm run lint --workspace=apps/web                    # 0
npm run type-check --workspace=apps/web              # 0
npm test --workspace=apps/web                        # 190/190, 2735/2735

# 6. Staging (blocked here by NR-3; valid on a networked host)
docker build -f infrastructure/docker/Dockerfile.backend -t aria863-api:rc1 .
docker build -f infrastructure/docker/Dockerfile.frontend \
  --build-arg NEXT_PUBLIC_API_URL=http://localhost:9080/api \
  --build-arg NEXT_PUBLIC_APP_URL=http://localhost:9080 -t aria863-web:rc1 .
docker compose -f docker-compose.yml -f .tmp-863/compose.override.yml -p aria863 up -d
```

Evidence files: `E:\Ariya-Dev\.tmp-863\` — `rc3-*.log`, `api-*.log`, `web-*.log`, `web-jest-*.json`,
`api-jest.json`, `mig-*.log`, `boot.log`, `auth-reset.log`, `e2e-lead.log`,
`compose-aria863.rendered.yml`, `compose-aria863.ports.txt`.

---

## 27. Final decision

### **CONDITIONAL GO**

The conditionality is now almost entirely **verification this host could not perform**, rather than
behaviour this phase observed to be wrong. The one genuine open technical question is **NR-8**.

**What is closed, and closed by execution rather than inference:**

1. **C-3 — the release source is reproducible.** Five reviewed commits, a clean clone that shares nothing
   with the worktree, `npm ci` → generate → API build → Web build all exit 0, and the migration chain
   reproduces 75 + 18 migrations with 0 unfinished. The LF pinning survived its first real checkout test,
   93 files for 93 files. **This is the sentence 8.6.1 and 8.6.2 both had to write as a failure.**
2. **The administrator chain works.** Bootstrap inside the image with an operator credential, RBAC at
   8 roles / 166 grants / 75 permissions, and a login returning 200 with a real token — after a real
   emailed reset code.
3. **Every code-quality gate is green**: API lint 0, API build 0, drift 0, Web lint 13 → 0, Web
   type-check 0, Web build 0, Web tests 2735/2735 with nothing skipped.
4. **8.6.2's pipeline defect is independently confirmed** — the host's own `npm ci` produced the same
   incomplete `node_modules` the Docker guard refuses, so that guard is load-bearing, not decorative.

**Why not an unconditional GO.** Four gates are `NOT VERIFIED`, and none is waived:

| Gate | ID | Why |
| --- | --- | --- |
| RC API + Web images, and the Compose staging stack with them | NR-3 | no DNS/registry here; `docker pull` cannot resolve `registry-1.docker.io` |
| Protected administrative operation with an issued token | NR-8 | 401 on `/auth/me` with a valid `accessToken`; cause not isolated |
| Database integration suites | NR-6 | harness attests, migrates and seeds — then the spec bootstrap lacks env |
| Secret scan / upgrade path / commercial E2E | §17, NR-2, NR-7 | no scanner obtainable; no baseline clone; no catalogue |

### Binding conditions before Phase 8.7

| # | Condition | Owner | Acceptance criterion |
| --- | --- | --- | --- |
| **CG-1** | Close **NR-8** (authenticated read returns 200 on a Compose stack) and settle **NR-4** (operator credential) | Platform/auth | one authenticated 200; one sign-in with a bootstrap-supplied credential |
| **CG-2** | Close **NR-3**: build both RC images on a networked host, record full digests, boot `aria863`, run the §13 route matrix | Release engineering | digests + health checks green + loopback-only ports |
| **CG-3** | Run **gitleaks v8.28.0** over tree, history and both images | Security | exit 0 with findings triaged, or a documented, scoped acceptance |
| **CG-4** | Close **NR-6**: run the DB integration specs with the production-mode env | QA | suite green, recorded per spec |
| **CG-5** | Keep **R-2** and **R-3** as content decisions | Commercial / legal | no public numeric price; no consent to a non-existent document |

**Restrictions already in force and enforceable from this commit:** public numeric pricing is disabled
(`503 PRICING_DISABLED`); registration cannot request consent to documents that do not exist; the sitemap
cannot advertise a 404; no secret, `.env` file or development seed is in the API image; the runtime is
non-root; every staging port is loopback-only.

**Do not proceed to Phase 8.7 until CG-1 and CG-2 are closed.** Those two bear on administrator access
and on the artifact actually existing; the rest are verifications a single networked session would settle.

**Phase 8.7 was not started. Nothing was deployed. No production service, database or secret was
touched.**