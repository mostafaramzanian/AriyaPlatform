# PHASE 8.5 — INTEGRATED WEBSITE VALIDATION (REAL IMAGES, ISOLATED STAGING STACK)

**Date:** 2026-10-30
**Repository revision under test:** branch `ui-redesign`, commit `6ebdb4c` (working tree carries 1269 modified/untracked paths; this phase changed **no** tracked file)
**Scope:** build the real deployment images, boot the full Aria ERP stack a second time in an isolated staging project, and validate the public website plus the commercial-document surface **as deployed**.

## Claim labels used in this report

Every material statement carries one of these labels. They say how the statement was obtained, not how confident it feels.

| Label | Meaning |
| --- | --- |
| **Verified locally** | Command run on the host in this repository, output quoted. |
| **Verified in Docker** | Command run inside a container built by this phase (one-off `docker compose run` / `docker run`), output quoted. |
| **Verified in staging** | Observed against the *running* isolated stack (`-p aria85`) over HTTP or via `docker exec`, output quoted. |
| **Not verified** | Deliberately **not** claimed: the check could not be run or was not run, and the reason is stated. |
| **Requires prod approval** | An action this phase must not perform; recorded as a recommendation only. |

---

## 1. Objective, scope, and non-goals

**Goal.** Prove the *deployment artifact* — not the developer tree — serves the public website and the commercial features. The question is deliberately harder than "does the code work": *do the images that `docker-compose.yml` names actually boot, migrate, serve and behave on a clean database?*

**In scope.** Image builds (`Dockerfile.backend`, `Dockerfile.frontend`); an isolated second boot of the full topology; fresh-database bootstrap and the nine-owner migration path; the public site at desktop and mobile widths; the public lead-capture chain; the edge/security-header configuration; the authorization posture of the deployed API; network/volume/secret isolation; and an explicit accounting of what could **not** be validated.

**Non-goals.** No production deploy. No change to the running `aria-erp-*` stack, its volumes, its databases or its environment. No modification of any tracked file. No release tag. Phase 8.6 is **not** started.

**Safety constraint actually applied.** Every command names the staging project (`-p aria85`) or a staging-only port (8080 / 23000 / 23001 / 25433 / 29000 / 31025 / 38025 / 35672 / 25544). The live stack was re-verified untouched at the end of the phase (§13.4).

---

## 2. Environment under test

### 2.1 Topology — read from the deployment contract, not assumed
`docker-compose.yml` (523 lines) declares **nine services** and one network. **Verified locally.**

| Service | Image | Container (base) | Published (base) |
| --- | --- | --- | --- |
| postgres | `pgvector/pgvector:pg16` | aria-erp-postgres | 5433:5432 |
| redis | `redis:7.4` | aria-erp-redis | 6379:6379 |
| rabbitmq | `rabbitmq:3.13-management-alpine` | aria-erp-rabbitmq | 5672, 15672 |
| minio | `minio/minio:RELEASE.2025-07-23T15-54-02Z` | aria-erp-minio | 9000, 9001 |
| mailpit | `axllent/mailpit:v1.27` | aria-erp-mailpit | 8025, 1025 |
| api | `Dockerfile.backend` | aria-erp-api | 3001:3001 |
| web | `Dockerfile.frontend` | aria-erp-web | 3000:3000 |
| nginx | `nginx:1.29-alpine` | aria-erp-nginx | 80:80 |
| e2e-dbproxy | `alpine/socat:latest` | aria-erp-e2e-dbproxy | 5544:5544 |

There is **no** `cms` service in this file (the CMS image is a separate lineage under `infrastructure/docker/`).

### 2.2 Isolation mechanism — and an earlier assumption corrected
The first version of the staging overlay re-declared named volumes to "isolate" storage. That was wrong twice over, and the error is worth recording because it is the kind that makes a staging stack quietly test the wrong thing:

1. **`ports` are concatenated, not replaced.** Compose merges multi-value keys by appending: the merged model published web as `3000:3000` **and** `23000:3000`, and `3000` is already bound by the live stack, so the container would have failed to start. The overlay now uses `!override` (Compose ≥ 2.24; this host runs **Compose v5.5.0**) so each service publishes exactly one port. **Verified locally** (`docker compose config --format json`).
2. **Volume isolation is a property of the project name.** The base keys (`postgres_data_pgv`, `redis_data`, …) resolve to `aria85_*` under `-p aria85`, versus `erp_*` for the live project — no collision (`docker volume ls`). The redundant volume overrides were **removed**: mounting a second source at the same container path is exactly the ambiguity that lets a staging stack misreport what it tested.

A guard was added to the validation step: if any base port (3000, 3001, 5433, 6379, 5672, 15672, 9000, 9001, 8025, 1025, 80, 5544) survived the overlay, the run was to be aborted. Result: **PASS — no base port survives the overlay.** **Verified locally.**

### 2.3 Secrets
Six Docker secrets mount at `/run/secrets/` (`JWT_SIGNING_KEYS`, `JWT_ACTIVE_KEY_ID`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD`), loaded by the api service's `command:` loader with `read -r`. Staging reuses `./secrets/` (gitignored). **Verified in staging** (`docker inspect` shows all six mounts; the api boots with them).

### 2.4 Evidence inventory (staging-only artifacts, not deliverables)
```
.tmp-85-staging/compose.override.yml      isolated overlay (temporary)
.tmp-85-staging/build-api-web.log         build log (config exit 0, build exit 0)
.tmp-85-staging/migrate.log               first chain run (fails at hr)
.tmp-85-staging/migrate-matrix.log        per-owner matrix + summary
.tmp-85-staging/migrate-<owner>.log       per-owner raw output (9 files)
.tmp-85-staging/seed.log                  seed attempt inside the deployed image
.tmp-85-staging/validate-site.mjs         website harness (temporary tool)
.tmp-85-staging/evidence-staging/         34 screenshots + site-validation.json (NEW build)
.tmp-85-staging/evidence-baseline/        34 screenshots + site-validation.json (running stack)
.tmp-85-staging/app-paths-manifest.json   route manifest extracted from the web image
.tmp-85-staging/routes-manifest.json      redirects/headers baked into the web build
.tmp-85-staging/lead-body.json            lead-capture probe payload
```

---

## 3. Deployment images: build, size, runtime identity

### 3.1 Build result
```
config exit: 0
 Image aria85-api:8.5.0 Built
 Image aria85-web:8.5.0 Built
build exit: 0
```
`aria85-api:8.5.0` → id `ae7213d9b604`, **4.01 GB**. `aria85-web:8.5.0` → id `dda05b080df4`, **1.63 GB**. **Verified in Docker** (BuildKit build of the repository's own Dockerfiles, retagged by the overlay so the staging stack boots *these* images).

### 3.2 Runtime identity
| | api | web | postgres |
| --- | --- | --- | --- |
| Entrypoint | `docker-entrypoint.sh` | `docker-entrypoint.sh` | image default |
| WorkDir | `/app` (compose command runs `node dist/main.js`) | `/app/apps/web` | — |
| Cmd | image default, **overridden** by compose to export the six secrets then `exec node dist/main.js` | `npm start` (`next start`) | — |
| User | **empty ⇒ root** | **empty ⇒ root** | **empty ⇒ root** |

All three run as **root**; recorded as hardening finding HS-6 (§13.3). **Verified in Docker** (`docker inspect --format '{{.Config.User}}'`).

### 3.3 What the web image contains — and one hypothesis that had to be withdrawn
`/app/apps/web` holds exactly `.next`, `package.json`, `public`: **no `next.config.mjs`**, no `src/`. The repository's `apps/web/next.config.mjs` defines `headers()`, `redirects()` and `images.remotePatterns`, so the first reading was "the deployed site silently loses its security headers and two redirects".

That reading is **wrong**, and it was refuted by the running stack rather than by reasoning:

* `routes-manifest.json`, extracted from the built image, contains
  `redirects: /admin/hr/attendance → /admin/reporting/hr/personnel-traffic (308)`, `/admin/hr/traffic-report → …`,
  and `headers: /:path* :: X-Content-Type-Options, X-Frame-Options, X-XSS-Protection, Referrer-Policy`.
* **Verified in staging:** `GET http://localhost:23000/admin/hr/attendance` → `308 → http://localhost:23000/admin/reporting/hr/personnel-traffic` — the config's redirect *is* in force, and the four headers arrive on the direct-to-web response too.

Next.js serialises `redirects()`/`headers()` into `.next/routes-manifest.json` **at build time**; the config file is needed to *build*, not to *serve*. The missing file is therefore **not** a defect, and this report records the tested refutation instead of the plausible-sounding claim. **Verified in Docker + Verified in staging.**

### 3.4 The route surface the new web image actually ships
`app-paths-manifest.json`, extracted from `aria85-web:8.5.0`, lists **129 route entries** — including `/roi`, `/forgot-password`, `/reset-password`, `/register`, `/pricing`, the whole `/admin/**` tree and `/admin/reporting/hr/personnel-traffic` — and it does **not** contain `/privacy` or `/terms`. This manifest is the basis for the baseline comparison in §8. **Verified in Docker.**

---

## 4. Staging bring-up and health

### 4.1 Boot order and commands
```
1. up -d postgres redis rabbitmq minio mailpit e2e-dbproxy      # backing services
2. run -T --rm --no-deps api sh -c 'cd /app && npm run db:migrate'   # migrations (§5)
3. up -d api                                                    # waits for the healthy backends
4. up -d web                                                    # waits for api healthy, then its own healthcheck
5. up -d nginx                                                  # waits for web healthy, then its own healthcheck
```

### 4.2 Final state of all nine services
```
aria85-api          Up (healthy)      aria85-minio        Up (healthy)
aria85-web          Up (healthy)      aria85-mailpit      Up (healthy)
aria85-nginx        Up (healthy)      aria85-e2e-dbproxy  Up
aria85-postgres     Up (healthy)
aria85-redis        Up (healthy)
aria85-rabbitmq     Up (healthy)
```
Every service the deployment file declares reached its own healthcheck's definition of healthy, including `rabbitmq` (which earlier showed `health: starting`). **Verified in staging.**

### 4.3 The api became ready on an incompletely migrated database
`/api/v1/ready` answers **200** (that is the compose healthcheck's criterion), and the boot log ends with `Nest application successfully started` / `Application is running on: http://localhost:3001`. Two further boot lines matter later:

* `ObservabilityWriter … "Observability writer disabled (OBSERVABILITY_ENABLED is not \"true\")"` — matches the compose comment that the combined image prunes the observability client, so `OBSERVABILITY_ENABLED=true` could never persist anything.
* **The readiness probe returned 200 while `hr_db` was one migration short of HEAD** (§5). A readiness contract that measures connectivity is not a schema-completeness contract, and this is the phase's clearest example of why "the stack is healthy" is not the same statement as "the deployment is complete".

### 4.4 Web served, api reachable inside the network
`next start` → `▲ Next.js 16.4.2 / Local: http://localhost:3000 / ✓ Ready in 421ms`. From **inside the web container**, `http://api:3001/api/v1/health` returns `{"status":"ok","timestamp":"…","version":"1.0.0"}` — the service-name path works, which is what makes §10's finding a configuration omission rather than a network limitation. **Verified in staging.**

### 4.5 Fresh-volume bootstrap actually created every database
`infrastructure/postgres/initdb/01-create-databases.sql` carries a long header explaining that its previous `DO $$ … CREATE DATABASE … $$` form failed (PostgreSQL forbids `CREATE DATABASE` inside a function/transaction), so initdb aborted under `ON_ERROR_STOP=1` and **every** database in existing clusters was created by an operator by hand; the file was rewritten with the `SELECT … \gexec` idiom, which "is safe on a fresh volume". Only a fresh volume can test that claim, and staging is a fresh volume:

```
aria_erp   core_db   cms_db   correspondence_db   hr_db
commerce_db   production_db   finance_db   inventory_db   observability_db
```
**All ten present** (`SELECT datname FROM pg_database`). The `\gexec` rewrite is therefore **Verified in staging** — the strongest evidence available for that file, and evidence the live cluster could never have produced.

---

## 5. The migration path on a clean database — the deployability matrix

### 5.1 What the contract says
`docs/DEPLOYMENT.md` requires `npm run db:migrate:<owner>` per owning context (nine owners; `observability` optional), and states that `npm run db:migrate` runs all nine in the order core → cms → observability → correspondence → hr → commerce → production → financial → inventory. The api container itself never migrates (`command:` is only the secret loader + `exec node dist/main.js`). **Verified locally.**

### 5.2 The chain run — and where it stops
```
core            All migrations have been successfully applied.   (75 migrations found)
cms             All migrations have been successfully applied.   (18 migrations found)
observability   All migrations have been successfully applied.
correspondence  All migrations have been successfully applied.
hr              Error: P3018   Database error code: 42P07
                ERROR: relation "LeaveRequest_tenantId_id_key" already exists
migrate exit: 1
```
Because the root script chains the owners with `&&`, **owners 6–9 were never attempted**. Had this phase reported only the chain's exit code, it would have under-reported the blast radius. **Verified in Docker** (`migrate.log`).

### 5.3 The per-owner matrix (each owner invoked separately)
| Owner | Exit | Result |
| --- | --- | --- |
| core | 0 | applied |
| cms | 0 | applied |
| observability | 0 | applied |
| correspondence | 0 | applied |
| **hr** | **1** | **P3018 / 42P07 — cannot apply from empty** |
| commerce | 0 | applied |
| production | 0 | applied |
| financial | 0 | applied |
| **inventory** | **1** | **`npm error Missing script: "db:migrate:inventory"`** |

Eight of nine owner databases migrate from empty; the two failures are one broken migration and one naming/doc defect. **Verified in Docker** (`migrate-matrix.log` + the nine raw `migrate-<owner>.log` files).

---

## 6. Finding HS-1 (high) — `hr_db` cannot be migrated from empty

### 6.1 The defect, exactly
Two migrations in the same history act on the same object name:

* `apps/api/prisma/hr/migrations/20260919120000_hr_leave/migration.sql:183`
  `CREATE UNIQUE INDEX "LeaveRequest_tenantId_id_key" ON "LeaveRequest"("tenant_id", "id");`
* `apps/api/prisma/hr/migrations/20261025170000_leave_attachment/migration.sql:14`
  `ALTER TABLE "LeaveRequest" ADD CONSTRAINT "LeaveRequest_tenantId_id_key" UNIQUE ("tenant_id","id");`

In PostgreSQL a `UNIQUE` **constraint** is backed by an index of the same name, so the later `ALTER TABLE` collides with the index the earlier migration created: `42P07 relation "LeaveRequest_tenantId_id_key" already exists` → Prisma `P3018`. **Verified locally** (both files read) **+ Verified in Docker** (the error text).

### 6.2 Consequences, measured
1. **`hr_db` stops one migration short of HEAD** on a fresh database: `_prisma_migrations` shows 17 rows `finished = t` and `20261025170000_leave_attachment | finished = f | applied_steps_count = 0`. **Verified in staging.**
2. **`npm run db:migrate:hr` becomes un-rerunnable** without intervention: the second attempt returns `Error: P3009` ("failed migrations found") — the failure is *sticky* and needs `migrate resolve`, not another `deploy`. Both codes were observed (P3018 on the chain run, P3009 on the matrix run). **Verified in Docker.**
3. **The whole documented chain fails**, so a fresh deployment cannot reach `commerce`/`production`/`financial`/`inventory` through `npm run db:migrate` at all (§5.2).

### 6.3 The live environment never got past it either
A read-only query against the **running** stack's `hr_db` (no writes, staging work unaffected):

* `_prisma_migrations` for `%leave_attachment%` → **(0 rows)**
* `information_schema.tables WHERE table_name='LeaveAttachment'` → **0**
* `LeaveRequest_tenantId_id_key` exists as an **index only**, never as a constraint.

So the migration has **never been applied anywhere** — the live database is simply behind, not fixed by hand. The defect is latent in every environment and blocks every fresh install. **Verified locally** (read-only SQL against `ariya-erp-postgres`).

### 6.4 Why this is *not* fixed in this phase
Editing an already-published migration changes its checksum, and Prisma records checksums: an edited file would make `migrate deploy` fail in any environment where the migration *is* recorded, converting a clean failure into a checksum-mismatch failure. A safe remediation needs one of: a new compensating migration plus `migrate resolve` on affected databases, or an explicit, documented `ALTER TABLE … ADD CONSTRAINT … UNIQUE USING INDEX`/`DROP INDEX` step. That is a schema decision with data consequences for the HR module, so it is **Not verified** here and is filed as **Requires prod approval** — a schema change to a deployed database must not be made by a validation phase. The repo was left untouched so the finding stays reproducible from a clean volume.

---

## 7. Finding HS-2 (medium) — the documented inventory migration command does not exist

`docs/DEPLOYMENT.md:49` documents the inventory owner's step as `npm run db:migrate:inventory`. That script does not exist:

```
npm error Missing script: "db:migrate:inventory"
npm error Did you mean one of these?
npm error   npm run db:migrate:core
npm error   npm run db:migrate:financial
```

* **Root `package.json`** defines `db:migrate:core|cms|observability|correspondence|hr|commerce|production|financial` — and **no** `db:migrate:inventory`. **Verified locally.**
* The real script is `prisma:migrate:inventory` in `apps/api/package.json` (`prisma migrate deploy --schema=prisma/inventory/schema.prisma`), and the root `db:migrate` chain does call `npm run prisma:migrate:inventory` — from inside the `apps/api` workspace, where the name resolves. **Verified in Docker** (`inventory` reported "No pending migrations to apply" only once invoked by its real name).

**Impact, measured.** `inventory_db` **is** fully migrated once the correct script is used: 1 row in `_prisma_migrations` (applied 2026-10-30 05:25:44Z) and **12 tables** in `public`. So the schema itself is sound; the defect is a documentation/client-interface mismatch, and its practical danger is that an operator following `DEPLOYMENT.md` will see the inventory step fail and may conclude the database — rather than the command — is broken. Medium, doc-level, one-line fix. **Requires prod approval** only in the sense that the doc change should be reviewed; the command's equivalent is already exercised by `db:migrate`.

---

## 8. Public website validation — method, results, and the delta against the running stack

### 8.1 Method
A temporary Puppeteer harness (`.tmp-85-staging/validate-site.mjs`, `node --check` clean) loads every public route through the **nginx entry point** and, for each visit, records: HTTP status at **desktop 1440×900** and **mobile 390×844**, document title, computed `dir`, the resolved font stack, whether the Vazirmatn webfont actually loaded, a Persian-vs-mojibake text check, console/page errors, failed requests, sub-resource responses ≥ 400 (excluding prefetch noise), internal links, and a screenshot. It then crawls same-origin links. Runs: **34 page visits**, one PNG per visit.

The **same harness** was first run against the **currently deployed live site** (`http://localhost`, the `aria-erp-*` stack) to establish a baseline. This matters: without it, "34 pages returned 200" would say nothing about whether the new images *changed* anything.

### 8.2 Results — new images, `http://localhost:8080`
```
pages: 34    link failures: 2 (/privacy -> 404, /terms -> 404)
page failures: (none)
mojibake pages: (none)      non-RTL pages: (none)      horizontal overflow: (none)
console-error pages: /register (1440×900, 390×844)
sub-resource >= 400: /register only (404 /privacy, 404 /terms — next.js route prefetch)
```
Every route — `/`, `/product`, `/ai-platform`, `/ai-agents`, `/architecture`, `/integrations`, `/pricing`, `/roi`, `/contact`, `/request-demo`, `/resources`, `/blog`, `/about`, `/login`, `/register`, `/forgot-password`, `/reset-password` — returned **200 at both viewports**, RTL, with no mojibake and no layout overflow. **Verified in staging.**

### 8.3 The delta versus the live deployment (same harness, same routes)
| Route | Live stack (baseline) | New images (staging) |
| --- | --- | --- |
| `/roi` | **404** (both viewports) | **200** (both) |
| `/forgot-password` | **404** (both) | **200** (both) |
| `/reset-password` | **404** (both) | **200** (both) |
| `/privacy`, `/terms` (links on /register) | 404 | 404 (unchanged — HS-3, §9) |
| `/register` console errors | 2 (same prefetch 404s) | 2 (same) |
| Page failures (total) | **6** | **0** |
| Link failures (total) | 2 | 2 |
| Mojibake / non-RTL / overflow | none | none |

**The running deployment is behind the repository**: three public routes that exist in the new build are 404 in the live stack, and the new images fix all six failures. This corroborates the web-image manifest (§3.4) from the outside: the old image does not contain `/roi`, `/forgot-password`, `/reset-password`; the new one does. **Verified in staging + Verified locally (baseline run).**

Additional signal from the same runs: the harness's Persian-character counter is markedly higher on every route in the new build (e.g. `/` `fa=1586/2021` versus `450/575`), which is what one expects when every route serves its real page instead of a 404 body. It is a harness-internal ratio, not a specification, and is reported as corroboration only.

### 8.4 What the screenshots support, and what they do not
34 screenshots per run exist for visual diffing (`evidence-baseline/screens`, `evidence-staging/screens`). This phase **did not** perform automated pixel diffing, and no human reviewed the pairs; the machine-readable assertions (status, `dir`, font stack, mojibake scan, overflow scan, error capture) are the evidence, and the images are retained for a reviewer. **Not verified: pixel-level visual regression.**

---

## 9. Finding HS-3 (low/medium) — two consent links on `/register` point at pages that do not exist

The register page's consent sentence links to `/terms` ("شرایط استفاده") and `/privacy` ("حریم خصوصی"):

```
app/(auth)/register/page.tsx:85
  با <Link href="/terms" ...>شرایط استفاده</Link> و <Link href="/privacy" ...>حریم خصوصی</Link> موافقم.
```

Neither route exists: no `app/**/privacy/page.tsx` or `app/**/terms/page.tsx` in the repository, and neither path appears in the built image's `app-paths-manifest.json`. The harness sees the consequence on `/register` only: **two 404s and two console errors at both viewports** (identical in the baseline, so this is not a regression — it is an unfixed defect on the site's consent surface). Every other page is clean. **Verified in staging + Verified locally (source + manifest).**

Severity: low/medium. It is a compliance-adjacent surface (a consent statement whose terms are unreachable) rather than a functional break. Fix requires a legal-content decision, which is why it is reported rather than patched. **Requires prod approval** (of the content, not of the fix).

---

## 10. Finding HS-4 (high) — the public lead forms cannot work in the deployed topology

### 10.1 The intended chain, from the code
The site's four capture routes (`apps/web/src/app/api/{contact,book-demo,roi,subscribe}/route.ts`) exist so the browser never talks to the API origin directly. Each handler validates the body and then calls `submitPublicLead()` / `requestRoiEstimate()`, which fetch `${apiBase()}/public/leads` (or `/public/roi/estimate`) where:

```ts
function apiBase(): string {
  const internal = process.env.INTERNAL_API_URL?.trim();   // documented server-to-server base
  return internal ? internal.replace(/\/+$/, '') : API_ENDPOINT;   // constants.ts: NEXT_PUBLIC_API_URL + '/v1'
}
```

`apps/web/src/lib/lead-intake.ts:17` states the reason for `INTERNAL_API_URL` outright: *"in the containerised deployment the Next server reaches the API by its service name, not by `localhost` … It must be the FULL API base INCLUDING the version segment — e.g. `http://api:3001/api/v1`"*. `lib/roi-api.ts:16` says the same. **Verified locally.**

### 10.2 Two independent breaks, both measured
**(a) The edge never reaches these handlers.** `infrastructure/nginx/conf.d/frontend.conf` has `location /api/ { proxy_pass http://api; }` — *every* `/api/*` request goes to the API upstream, whose global prefix is `/api/v1`:

```
POST http://localhost:8080/api/contact         -> 404  (Cannot POST /api/contact)
POST http://localhost:8080/api/book-demo       -> 404
POST http://localhost:8080/api/roi             -> 404
POST http://localhost:8080/api/subscribe       -> 404
POST http://localhost:8080/api/v1/public/leads -> 422  (the API's own route, and it works)
```
The 404 body is Express's `Cannot POST /api/contact`, i.e. the request reached the **API**, not the Next handler. **Verified in staging.**

**(b) Even when reached directly, the handler's own outbound call fails.** `docker-compose.yml` sets no `INTERNAL_API_URL` for the web service (the string does not appear anywhere in the file — **Verified locally**), so `apiBase()` falls back to the build-time-inlined `http://localhost:8080/api/v1`, which inside the web container is *the web container itself*:

```
$ docker exec aria85-web wget -qO- --timeout=2 http://localhost:8080/api/v1/health
wget: can't connect to remote host: Connection refused
$ docker exec aria85-web wget -qO- --timeout=3 http://api:3001/api/v1/health
{"status":"ok","timestamp":"2026-10-30T05:29:49.797Z","version":"1.0.0"}
```
The API *is* reachable by service name; nothing listens on 8080 inside that container. **Verified in staging.**

### 10.3 The three-way probe (valid submission, honeypot set so nothing is stored)
```
CONTROL   as deployed, direct to web :23000                  -> 503
          {"message":"در حال حاضر ارتباط با سرور برقرار نشد. ..."}     (MESSAGES.unavailable)

FIX       identical image, same network, only
          INTERNAL_API_URL=http://api:3001/api/v1 added, :23999 -> 202
          {"message":"درخواست شما ثبت شد. تیم آریا برای هماهنگی گام بعدی با شما تماس می‌گیرد."}

EDGE      through nginx :8080                                -> 404
          <pre>Cannot POST /api/contact</pre>
```
The middle line is the proof of causation: **one environment variable**, no code change, turns a 503 into a 202. **Verified in staging.**

### 10.4 What was checked to keep this honest
* The first attempt returned `{"message":"درخواست نامعتبر است."}` / 400 — the handler's JSON-parse guard, triggered by the probe's own quoting, not by the deployment. It was corrected (payload file + `curl -d @file`) rather than reported.
* The honeypot works: `SELECT count(*) FROM "Lead"` → **0** rows in the staging `core_db` after the 202. No test data was written and none needed cleanup. **Verified in staging.**
* Nothing was left behind: the one-off container was stopped (`docker stop aria85-web-run-19c4d238f4a2`).

### 10.5 Severity and remediation
**High.** Contact, request-demo, ROI and newsletter submission are the site's commercial intake; in the deployed topology they are unreachable at the edge and broken behind it. Remediation is two decisions, not code: set `INTERNAL_API_URL: http://api:3001/api/v1` on the web service (as the code's own documentation prescribes), **and** settle ownership of `/api/*` at the edge — either give the web's capture routes their own `location` (e.g. `location ^~ /api/contact`) or have the browser post straight to `/api/v1/public/*`. Both are deployment-owner decisions and are **not** applied here. **Requires prod approval.**

---

## 11. Finding HS-5 (medium) — the edge's security headers are largely inert, and one path receives a conflicting header twice

`infrastructure/nginx/nginx.conf` declares five headers at the **`http`** level:

```
add_header X-Frame-Options "DENY" always;
add_header X-Content-Type-Options "nosniff" always;
add_header X-XSS-Protection "1; mode=block" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Permissions-Policy "geolocation=(), microphone=(), camera=()" always;
```

nginx inherits `add_header` into a nested context **only if that context declares no `add_header` of its own**. The vhosts and the asset locations do declare their own (`Cache-Control`), which cancels the inherited set. Measured through the edge:

| Request | Observed |
| --- | --- |
| `GET /` | `X-Content-Type-Options`, `X-Frame-Options: DENY`, `X-XSS-Protection`, `Referrer-Policy` — **no `Permissions-Policy`** |
| `GET /api/v1/health` | `X-Frame-Options: SAMEORIGIN` **and** `X-Frame-Options: DENY` (one from the API's helmet, one from nginx), plus `Permissions-Policy` |
| `GET /_next/static/chunks/…js` | `Cache-Control` only — **none of the five security headers** |

Two consequences. First, the header set varies by `location`, which is a property no security policy should have. Second, `/api/*` responses carry **two conflicting `X-Frame-Options` values**, which a browser may treat as no policy at all. On `/`, the four headers that *do* appear come from the web image's own baked manifest (§3.3) — so the nginx declarations are effectively dead config on the most-used path, and would silently vanish if the response stopped coming from Next.

Requests that bypass the edge entirely (web `:3000`, staging `:23000` — both published by the deployment file) are outside nginx's reach and rely solely on the baked Next headers, which the direct-to-web probes confirmed are present. **Verified in staging + Verified locally.** Severity: medium; **Requires prod approval** (edge-configuration change).

---

## 12. Authorization posture of the deployed API

Checked as an anonymous client against both the container and the edge:

```
GET http://localhost:23001/api/v1/admin/commercial-documents                     -> 401
GET http://localhost:8080/api/v1/admin/commercial-documents                      -> 401
GET http://localhost:23001/api/v1/admin/commercial-documents (bogus Bearer token) -> 401
```

All admin commercial-document routes are registered in the deployed image and fail closed for anonymous callers, both directly and through the proxy. The module's nine routes are mapped at boot:

```
AdminCommercialDocumentsController {/api/v1/admin/commercial-documents}:
  Mapped {/api/v1/admin/commercial-documents, GET}
  Mapped {/api/v1/admin/commercial-documents, POST}
  Mapped {/api/v1/admin/commercial-documents/:id, GET}
  Mapped {/api/v1/admin/commercial-documents/:id/preview, GET}
  Mapped {/api/v1/admin/commercial-documents/:id, PATCH}
  Mapped {/api/v1/admin/commercial-documents/:id/transitions, POST}
  Mapped {/api/v1/admin/commercial-documents/:id/issue, POST}
  Mapped {/api/v1/admin/commercial-documents/:id/replacements, POST}
  Mapped {/api/v1/admin/commercial-documents/:id/download, GET}
```

Every one is guarded by `@UseGuards(JwtAuthGuard)` with `@Roles(...)` on top (`ADMIN_SYSTEM_READ` for reads, `ADMIN_SYSTEM_SETTINGS` for writes), read from `apps/api/src/commercial-documents/admin-commercial-documents.controller.ts`. **Verified in staging + Verified locally.**

Also observed, and worth recording because it is a deployment-relevant *positive*: the API's own responses carry a full helmet header set (`content-security-policy`, `cross-origin-opener-policy`, `cross-origin-resource-policy`, `strict-transport-security`, `x-frame-options`, `x-dns-prefetch-control`, …), and `access-control-allow-credentials: true` with `vary: Origin` — i.e. the API owns CORS as its compose comments claim, and nginx adds no ACAO of its own. **Verified in staging.**

**Not verified:** role-level enforcement below the guard (i.e. that an authenticated non-admin is refused) — no principal exists in this environment (§14.2 explains why, and no administrator was fabricated to produce one).

---

## 13. Isolation, exposure, and runtime identity

### 13.1 Data isolation — verified four ways
* **Volumes:** `aria85_postgres_data_pgv`, `aria85_redis_data`, `aria85_rabbitmq_data`, `aria85_minio_data`, `aria85_mailpit_data` — distinct from the live stack's `erp_*` volumes. **Verified in staging.**
* **Network:** `aria85_aria-network` versus the live `erp_aria-network`; the two stacks share no network. **Verified in staging.**
* **Databases:** staging's fresh volume holds its own `aria_erp`, `core_db`, `cms_db`, … created by initdb (§4.5); the live cluster was only ever *read* (one `SELECT` against `hr_db`, §6.3).
* **Ports:** the merged overlay publishes staging-only ports; the guard in §2.2 proves no base port survives it.

### 13.2 The live stack was untouched, throughout
```
aria-erp-api  aria-erp-web  aria-erp-nginx  aria-erp-postgres  aria-erp-redis
aria-erp-rabbitmq  aria-erp-minio  aria-erp-mailpit  aria-erp-e2e-dbproxy
```
All nine still `Up` (25+ hours uptime) at the end of the phase, with no recreate and no downtime. **Verified in staging.**

### 13.3 Finding HS-6 (medium) — every published port is bound on `0.0.0.0`, and the application containers run as root
```
aria85-nginx    0.0.0.0:8080->80        aria85-postgres   0.0.0.0:25433->5432
aria85-web      0.0.0.0:23000->3000     aria85-redis      0.0.0.0:26379->6379
aria85-api      0.0.0.0:23001->3001     aria85-minio      0.0.0.0:29000->9000, 29001->9001
aria85-mailpit  0.0.0.0:38025->8025,    aria85-rabbitmq   0.0.0.0:35672->5672, 35673->15672
aria85-e2e-dbproxy 0.0.0.0:25544->5544
```
Every service — database, queue, object store, mail catcher, raw API and web — is published on **all interfaces**, so anything that can route to this host reaches Postgres, Redis, RabbitMQ, MinIO and Mailpit directly. The base `docker-compose.yml` behaves identically, so this is the deployment contract's own shape rather than something staging introduced; it is reported because a lab/staging host is usually a developer machine on a shared network, and because the file's stated model ("everything behind nginx") contradicts its port list. Staging should bind `127.0.0.1:<port>` only; production should publish nothing but the edge. **Requires prod approval.**

The same sweep found api, web and postgres running as **root** (`User=""`, §3.2): neither application image carries a `USER` directive. Medium.

### 13.4 Positive: healthchecks, the depends_on graph, and the edge all do their job
`nginx` refused to start until `web` was healthy, `web` until `api` was healthy, `api` until postgres/redis/rabbitmq/minio/mailpit were healthy. `frontend.conf`'s `/api/` and `/health` locations proxy to the API upstream and the API answered `{"status":"ok",…}` at the edge. The topology's *plumbing* is sound; §10 is about **which of two plausible routes owns `/api/contact`**, not about broken plumbing. **Verified in staging.**

---

## 14. The commercial-document cycle in staging: what was verified, what was not, and why

### 14.1 What *was* verified in the deployed stack
* The module is present and booted in the deployed image: all nine routes mapped (§12).
* It fails closed: anonymous and bogus-token access → **401**, direct and through nginx.
* The image carries what the feature needs to render and store: the PDF path's dependencies and font assets ship in `aria85-api` (the same image 8.4.1 probed), and `minio` reports healthy with its secret-mounted credentials.

### 14.2 What was **not** verified — and the precise blockers
The full cycle (create → lifecycle transition → issue → PDF → MinIO object → hash → access restriction → immutability) was **not** executed against staging. Two independent, measured blockers:

**(a) No principal can be provisioned from the deployed artifact.** `POST admin/commercial-documents` requires `ADMIN_SYSTEM_SETTINGS`, so an authenticated administrator is a precondition. The repository's bootstrap is `npm run db:seed` (`ts-node prisma/seed.ts`; default super-admin `admin@localhost` / `ChangeMe123!`), and it **cannot run in the image**:

```
$ docker compose … -p aria85 run -T --rm --no-deps api sh -c 'cd /app && npm run db:seed'
Error: Cannot find module './seed.ts'
    at requireResolveNonCached (/app/node_modules/ts-node/dist/bin.js:549:16)
seed exit: 1

$ docker run --rm --entrypoint sh aria85-api:8.5.0 -c 'ls -A /app/apps/api/prisma'
cms  commerce  core  correspondence  financial  hr  inventory  migrations  observability  production
```

The deployed api image ships only the Prisma **schema/migration** directories — no `seed.ts`, no `src/` (it ships `dist/`). **Finding HS-7 (low/medium): a documented step the deployed image cannot execute.** The seed's own header states a production administrator is provisioned out of band, so the practical consequence is a *procedure* inconsistency — an operator following `DEPLOYMENT.md` fails at the first step — rather than a missing capability. **Verified in Docker.**

Forcing a user into existence by mounting host source over the image was considered and rejected: it would have validated a configuration no deployment has. The cycle is therefore reported as **Not verified**.

**(b) The create route's precondition is a pricing snapshot.** `CreateCommercialDocumentDto` requires `estimateId` — PHASE 8.2's server-side pricing snapshot. With an empty `commerce_db` there is nothing to reference, so a create call would fail a precondition rather than exercise the lifecycle; building that chain means the commerce provisioning harness, which is §15's subject.

**Not verified:** the create→issue→PDF→MinIO→hash→access-restriction→immutability cycle *in the deployed staging topology*. Earlier phases (8.4 / 8.4.1) verified PDF rendering with Persian text, the storage round-trip, hashing and immutability locally and in-image; this phase neither re-asserts those results nor claims to have extended them to the deployment.

---

## 15. Gates and suites: what was run, what was not, and why

### 15.1 Run, with evidence
| Check | Result | Where |
| --- | --- | --- |
| `docker compose config` on the merged model | exit 0; no base port survives | Host |
| Image builds (`api`, `web`) | **exit 0** for both | Docker |
| Fresh-volume initdb bootstrap | 10/10 databases created | Staging |
| Nine-owner migration matrix | 8/9 apply; `hr` fails; `inventory` script missing | Docker |
| Website harness, 34 visits | 0 page failures, 0 mojibake, 0 overflow, 0 non-RTL; 2 broken links | Staging |
| Website harness baseline (old stack) | 6 page failures — the deployed image is behind | Host → live stack |
| Lead-capture probes | 503 as deployed / **202 with the fix** / 404 at the edge | Staging |
| Authorization probes | 401 anonymous, 401 bogus token, direct and edge | Staging |
| Redirect + header probes | 308 confirmed; header asymmetry confirmed | Staging |

### 15.2 Not run
* **`apps/api` and `apps/web` lint / type-check.** Not repeated in this phase. The image builds succeeded, which is the stronger statement about the artifact (a type error would have failed the build), but an independent lint pass is **Not verified** here. For the next phase: the 8.4.1 evidence directory contains `web-typecheck.err.txt` with non-empty content — a web type-check log that was never resolved into a pass/fail claim.
* **The e2e suites (8.1–8.4 regression, commercial-document domain suite, "live" suites).** They cannot run as configured on this host, and the reason is a datasource, not a preference. `apps/api/.env.e2e` points every `*_DATABASE_URL` at `localhost:5545` and MinIO at `localhost:19000` with bucket `aria-erp-dev`:

```
Test-NetConnection localhost:5545  -> False     (no listener)
Test-NetConnection localhost:19000 -> True      (a MinIO belonging to another project)
```

  `jest-e2e.json` runs `**/test/**/*.e2e-spec.ts` with a global setup against those URLs, so the suite needs its **own** e2e cluster on 5545. **Not verified.**
* **`npm run db:seed`** — attempted, failed in the deployed image; that failure *is* Finding HS-7 (§14.2).

### 15.3 Why the e2e suites were not "just pointed at staging"
`.env.e2e` is not the staging environment. Left untouched it would have driven the **live** datasource equivalents on this host, and the suites are provisioning-heavy: they create tenants, users and business documents. Retargeting them at `aria85` would have meant rewriting every URL, and their MinIO coordinates (`localhost:19000`, bucket `aria-erp-dev`, dev credentials) match neither the staging MinIO (`localhost:29000`, bucket `aria-erp`, secret-mounted credentials) nor a bucket that exists. The safe answer to "no, then" was a *deployment-shaped* validation instead — HTTP probes against the running images, which is what §8–§12 are — rather than making an in-process suite impersonate a deployment it was never written for.

### 15.4 Two tooling hazards worth recording (they cost real time and would recur)
1. **Windows PowerShell 5.1 reads a BOM-less `.ps1` as ANSI.** A UTF-8 em dash (`E2 80 94`) decodes to `0x94` — a curly double quote — which **terminates a string literal mid-line** and yields baffling parser errors ("Unexpected token 'started'", "The string is missing the terminator"). Every runner script in `.tmp-85-staging/` is therefore ASCII-only, with that reason written at the top of each file. Comments may contain non-ASCII; strings may not.
2. **`docker compose` writes its `version:` obsoletion notice to stderr**, and PowerShell turns native stderr into a terminating error under `$ErrorActionPreference = 'Stop'`. Parsing `compose config` therefore needs `Continue` plus redirection or filtering. Related: inline JSON on the Windows command line loses its inner quotes (`CommandLineToArgvW`), which is why the lead-capture probe uses `curl -d @file`; the earlier `400 {"message":"درخواست نامعتبر است."}` was the probe's own quoting and is recorded that way in §10.4 instead of as a defect.

---

## 16. Findings, production safety, and readiness

### 16.1 Findings summary
| ID | Severity | Finding | Evidence |
| --- | --- | --- | --- |
| **HS-1** | **High** | `hr_db` cannot be migrated from empty: `20261025170000_leave_attachment` adds a unique constraint whose name an index from `20260919120000_hr_leave` already occupies → P3018/42P07, then P3009 on retry. Breaks the documented `db:migrate` chain; never applied in any environment. | §6; `migrate.log`, `migrate-hr.log`; live `hr_db` read-only query |
| **HS-4** | **High** | Public lead capture is dead in the deployed topology: nginx routes `/api/*` to the API (Next handlers 404) **and** the web service never sets `INTERNAL_API_URL`, so the handler's own call goes to `localhost:8080` inside its own container (503). One env var turns the 503 into a 202. | §10; three-way probe |
| **HS-5** | Medium | The edge's five `add_header` declarations are inert wherever a nested context declares its own: `Permissions-Policy` never appears on `/`, static assets get no security headers, and `/api/*` carries two conflicting `X-Frame-Options` values. | §11; header probes |
| **HS-6** | Medium | Every service (Postgres, Redis, RabbitMQ, MinIO, Mailpit, raw API, web) is published on `0.0.0.0`, and api/web/postgres run as root. | §13.3 |
| **HS-2** | Medium | `DEPLOYMENT.md:49` documents `npm run db:migrate:inventory`, which does not exist at the root; the real script is `prisma:migrate:inventory`. `inventory_db` migrates correctly once invoked by its real name. | §7 |
| **HS-7** | Low/Medium | `npm run db:seed` — a documented bring-up step — cannot run against the deployed api image (no `seed.ts`, no `src/` in the artifact). | §14.2 |
| **HS-3** | Low/Medium | `/register`'s consent links to `/privacy` and `/terms` are 404; neither page exists in the tree or in the built manifest. The only page on the site with console errors. | §9 |
| **HS-0** | Informational | The running deployment is behind the repository: `/roi`, `/forgot-password`, `/reset-password` are 404 live and 200 in the new images (6 page failures → 0). | §8.3 |

**Withdrawn during the phase** (recorded so nobody re-raises them): the missing `next.config.mjs` in the web image — its `redirects()`/`headers()` are baked into the build and were observed live; and the inventory migration failing on its own SQL — the failure was a missing *script name*, and the schema applies cleanly.

### 16.2 Production safety — what this phase did not do
No production deploy; no release tag; no change to the live stack, its volumes, its databases or its environment; **no tracked file modified** (the working tree still carries its 1269 pre-existing paths — the only file this phase added is *this report*); no schema change attempted against any database; no administrator or seed user fabricated; no test record written that needed later cleanup (the honeypot probe stored nothing — `Lead` = 0 rows). Every remediation above is left to a deployment owner and labelled **Requires prod approval**.

One caveat for the next phase: `.tmp-85-staging/` is **not** covered by `.gitignore` (verified with `git check-ignore`), so the scaffolding currently appears in `git status` as untracked. `./secrets/` **is** ignored (`.gitignore:69`) and was reused, not created, by this phase. Delete or ignore the scaffolding deliberately rather than by accident.

### 16.3 What the next phase must not assume
* That a fresh install works end-to-end. **It does not**, until HS-1 is resolved (and HS-4 for the intake path).
* That "all services healthy" implies "the database is at HEAD": the readiness probe passed with `hr_db` one migration behind (§4.3).
* That `docs/DEPLOYMENT.md`'s command list is executable as written: `db:migrate:inventory` (HS-2) and `db:seed` (HS-7) both fail.
* That the e2e suites cover the deployed artifact: they target a separate e2e datasource (§15.2) and are not a deployment test.

### 16.4 Readiness recommendation
**Not ready to progress to a production install of this build.** The public site itself validated cleanly (34/34 visits, RTL, no mojibake, no overflow, no page failures) and the new images are strictly better than what is deployed — but three defects sit on the deployment's critical path: a fresh `hr_db` cannot reach HEAD (HS-1), the site's commercial intake cannot submit (HS-4), and two documented bring-up commands do not run against the artifact (HS-2, HS-7). None is architectural; all are small and specific.

**Recommended order:** HS-1 (schema decision, plus a `resolve` path for affected databases) → HS-4 (`INTERNAL_API_URL` and edge-routing ownership) → HS-2/HS-7 (docs, and either a runnable seed path or an explicit "out of band" statement) → HS-5/HS-6 (edge headers, loopback bindings, non-root users) → HS-3 (legal pages).

**Phase 8.6 is deliberately not started.** No part of this phase's staging scaffolding (`.tmp-85-staging/`, the `aria85-*` containers, volumes and network) is part of the deployment contract; the stack is left running only so the evidence remains inspectable, and it can be removed with `docker compose … -p aria85 down -v` when the reviewer is done.

---

## §9 — Report to the operator (required summary)

**What was asked.** Build the real deployment images, boot the full stack in isolation, and validate the public site and the commercial-document flow end-to-end.

**What was done.** Both images built (`build exit: 0`; api 4.01 GB `ae7213d9b604`, web 1.63 GB `dda05b080df4`). The full nine-service topology booted a second time as project `aria85`, on its own volumes, network and ports, with the live stack untouched (verified before and after). A fresh Postgres volume was bootstrapped by the repository's own initdb script — **all ten databases created**, the first real proof that the `\gexec` rewrite works. The nine-owner migration path was then measured **per owner**, because the chain's `&&` hides everything after the first failure. The public site was validated at two viewports with a harness that first recorded a **baseline against the currently deployed site**, so the comparison is a measurement rather than an impression. The lead-capture chain, the edge's headers, the API's authorization posture, and port/volume/network isolation were probed directly.

**What it found.** Eight findings, two of them high: a fresh `hr_db` cannot be migrated (a migration re-creates an object a previous migration already created — and no environment has ever applied it), and the site's commercial intake cannot submit in the deployed topology (the edge claims `/api/*` while the web container's own outbound base points at itself). Both have small, specific fixes, and both were proven with reproducible probes rather than by reading code. Two candidate findings were **withdrawn after testing** — the missing `next.config.mjs` (harmless: Next bakes its output into the build) and the inventory migration "failure" (a missing script name, not a broken schema).

**What it did not do.** It did not deploy anything, change any tracked file, alter any database, or fabricate an administrator to make the commercial-document cycle look complete. That cycle is reported as **not verified in staging**, with both blockers named: `db:seed` cannot run against the artifact, and the create route requires a pricing snapshot. The e2e suites were not run because they demand a separate e2e datasource on `localhost:5545` that this host lacks — and pointing them at staging's ports would have been a configuration they were never written for.

**Recommendation.** Fix HS-1 and HS-4 first; then HS-2/HS-7 (documentation versus artifact); then the edge/identity hardening (HS-5, HS-6); then the legal pages (HS-3). Re-run this phase's harness and the per-owner matrix afterwards — the matrix is the fastest check that a fresh install is possible again. **Do not begin Phase 8.6 until HS-1 and HS-4 are closed.**

---

### Appendix A — One-line reproduction of every measured claim

```sh
# images
docker compose -f docker-compose.yml -f .tmp-85-staging/compose.override.yml -p aria85 build api web
# merged model / port guard
docker compose -f docker-compose.yml -f .tmp-85-staging/compose.override.yml -p aria85 config --format json
# staging
docker compose -f docker-compose.yml -f .tmp-85-staging/compose.override.yml -p aria85 up -d
# fresh-volume bootstrap
docker exec aria85-postgres psql -U aria_user -d aria_erp -tAc "SELECT datname FROM pg_database ORDER BY 1"
# migration matrix (per owner, no && masking)
powershell -NoProfile -File .tmp-85-staging/run-migrate-matrix.ps1
# website validation (new images / baseline)
node .tmp-85-staging/validate-site.mjs http://localhost:8080 .tmp-85-staging/evidence-staging
node .tmp-85-staging/validate-site.mjs http://localhost      .tmp-85-staging/evidence-baseline
# lead capture, three ways
curl -s -X POST -H 'Content-Type: application/json' -d @.tmp-85-staging/lead-body.json http://localhost:23000/api/contact
curl -s -X POST -H 'Content-Type: application/json' -d @.tmp-85-staging/lead-body.json http://localhost:23999/api/contact   # + INTERNAL_API_URL
curl -s -X POST -H 'Content-Type: application/json' -d @.tmp-85-staging/lead-body.json http://localhost:8080/api/contact
# authorization posture
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:23001/api/v1/admin/commercial-documents
# the live stack's hr_db never applied the migration (read-only)
docker exec aria-erp-postgres psql -U aria_user -d hr_db -tAc "SELECT count(*) FROM _prisma_migrations WHERE migration_name LIKE '%leave_attachment%'"
```

