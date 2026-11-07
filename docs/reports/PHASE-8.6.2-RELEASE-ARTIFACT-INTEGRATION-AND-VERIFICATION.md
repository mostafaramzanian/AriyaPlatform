# PHASE 8.6.2 — RELEASE ARTIFACT INTEGRATION AND VERIFICATION CLOSURE

**Date:** 2026-10-30
**Subject:** the four conditions PHASE 8.6 left open, carried to a *deployable artifact* and re-measured there
**Environment:** this workstation — dev Postgres `127.0.0.1:15433` (`aria_user`), Docker Desktop 29.7.2 (`linux`), the `ui-redesign` worktree at `E:\Ariya-Dev` (HEAD `6ebdb4c`)
**Decision:** **CONDITIONAL GO** — C-1 is now closed **inside the release artifact**, not merely on the host; C-4 is closed for the API lint gate and *measured* for the two web gates; C-3 remains open because nothing is committed. See §9.

Every claim below carries the command that produced it and the observed output. Where a gate was
not run, it says so. Where a result came from a runner whose exit code could not be trusted, it says
that too, and says what was used instead.

---

## 1. What this phase actually closed

| Condition | What 8.6 asked for | At the end of 8.6.1 | **Now** |
| --- | --- | --- | --- |
| **C-1 / F-5** (R-1) | A supported way to create the first administrator, then log in | Mechanism worked from `dist` on the **host**; the image did not contain it | **CLOSED** — `aria86-api:8.6.2` ships the CLI; `prisma migrate deploy` **and** `admin:bootstrap` were both executed **inside that image** against a database created for this phase, and a second run was refused `exit=3` (§3) |
| **C-2** (R-3) | Legal text published, or the references removed | CLOSED by the removal branch | **CLOSED, unchanged** — untouched by this phase; `/terms` and `/privacy` remain absent and the sitemap test still forbids advertising a page that does not exist |
| **C-3** (R-4) | 17 migration directories committed + clean-clone reproduction | PARTIAL — staged, not committed | **STILL OPEN** — the 17 directories are still staged and still not committed; this phase did not take the release commit (§6) |
| **C-4** (R-9) | Full suite green; web and DB gates recorded against the release tree | PARTIAL — API lint 21 errors, web lint 13 problems, 24 web test failures | **HALF CLOSED** — API lint is **green (21 → 0)**; the two web gates are **measured and triaged to a cause per failure**, not fixed; DB integration suites still not run (§4, §5) |

### Files changed in this phase

| File | Change | Why |
| --- | --- | --- |
| `infrastructure/docker/Dockerfile.backend` | The runner stage's `npm ci` now carries `--fetch-retries=5 --fetch-retry-maxtimeout=120000` **and** a chained fail-closed guard (`test -x node_modules/.bin/prisma && test -d node_modules/prisma/build`) | The pipeline can produce a *silently incomplete* dependency tree and cache it (§3.1) |
| `apps/api/eslint.config.mjs` | A second scoped override: `src/announcements/**` gets the same `argsIgnorePattern: '^_'` the config already grants three other directories | 5 of the 21 lint errors were the repository's own `_`-prefix convention (§4) |
| `apps/api/src/announcements/announcement.controller.ts` | 5 × `@Request() req: any` → `AuthenticatedPrincipalRequest`; `@UploadedFile() file: any` → the structural file type `AnnouncementAttachmentService.upload` already declares | `@typescript-eslint/no-explicit-any` (§4) |
| `apps/api/src/announcements/announcement-attachment.service.ts` | `catch (e)` → `catch` at the storage-upload site | The binding was never used |
| `apps/api/src/pricing/pricing-estimate.service.ts` | Removed 4 unused type imports (`AppliedAdjustment`, `PricedLine`, `PricingBucket`, `VersionCandidate`) | dead imports |
| `apps/api/src/pricing/pricing-admin.service.ts` | Dropped `MONTHS_PER_YEAR` from the import | unused |
| `apps/api/src/pricing/pricing-engine.ts` | Dropped `DEFAULT_ROUNDING_MODE` from the import | unused |
| `apps/api/src/roi/roi-validation.ts` | `normalizeRework` no longer takes an `assumptions` set; the single call site updated | the parameter was never read |
| `apps/api/src/modules/hr/reporting/hr-personnel-traffic-reporting.reader.spec.ts` | `countOpen` dropped from one destructuring | assigned, never used |
| `apps/api/test/messaging.e2e-spec.ts` | `type SocketFrame` dropped from the harness import | unused |

**No product behaviour was changed by this phase.** Every edit above is a lint finding or a build
guard; none alters a request path, a response shape, a permission or a price.

---

## 2. Method

1. **The artifact is built, then executed.** C-1 was answered by running the CLI that is *inside*
   the image, against a database created for this phase — not by running the host checkout again.
2. **A gate is a command with an exit code.** Where the runner's exit code could not be captured
   (measured: PowerShell's `Start-Process … -PassThru` returned `$null` for `.ExitCode` three times
   in a row on a build that had in fact succeeded), the claim rests on the artifact instead:
   `#35 DONE` in the build log **and** the image's contents read back out of the image.
3. **A poisoned cache is a finding, not an inconvenience.** The first two builds of this phase
   failed for environmental reasons; the third "succeeded" and produced a broken image. Both are
   recorded, because the second one is the reason the Dockerfile changed.
4. **A red gate is triaged to a cause, per failure.** §5 names, for every failing web test, which
   of three things it is: a stale spec, an order-dependent flake, or a real inconsistency.

---

## 3. C-1 / F-5 — the first administrator, delivered *inside the artifact*

8.6.1 closed C-1 by running `dist` from the host checkout and said so: *"the container path — the one
that ships — is inferred, not observed."* This phase observed it.

### 3.1 The pipeline had to be fixed before it could be trusted, and it took four attempts

Each attempt is a measurement, and the last one is the finding.

| # | Stage that failed | Observed message | Cause |
| --- | --- | --- | --- |
| 1 | `runner` — `npm ci` | `npm error code ECONNRESET` … `network aborted` | registry connection dropped mid-install |
| 2 | `runner` + `builder` — `npm ci` | `npm error Exit handler never called!` … then step recorded **`DONE`** | npm 10.8.2 exited **0** with an incomplete `node_modules`; buildkit cached the broken layer |
| 3 | `builder` — `npm run build` | `sh: rimraf: not found`, exit `127` | replay of attempt 2's poisoned cache — `rimraf` was never installed |
| 4 | `builder` — `npm run build` → `prisma generate` | `getaddrinfo EAI_AGAIN binaries.prisma.sh` | transient DNS failure inside the build container |
| 5 | `runner` — `apk add chromium` | `DNS: transient error (try again later)`, exit `99` | same flaky DNS, hit while forcing the runner stage to rebuild |
| 6 | **none** | `#35 DONE 40.4s`, image named | **but the resulting image was defective — see 3.2** |

### 3.2 The important one: a build that reports success and ships an incomplete tree

Attempt 6 produced `aria86-api:8.6.2`. It started, it ran, and it was wrong. Measured by reading the
artifacts back out of both images:

```
$ docker run --rm --entrypoint sh aria85-api:8.5.1 -c 'ls /app/node_modules/.bin | wc -l'
45
$ docker run --rm --entrypoint sh aria86-api:8.6.2 -c 'ls -d /app/node_modules/.bin'
ls: /app/node_modules/.bin: No such file or directory
```

and

```
$ docker run --rm --entrypoint sh aria86-api:8.6.2 -c 'ls -d /app/node_modules/prisma/build'
ls: /app/node_modules/prisma/build: No such file or directory
```

`node_modules/.bin` is not a cosmetic directory in this image. The Dockerfile's own comments depend on
it — *"without them there is no way to bring `hr_db` to the revision the running code expects
(`npm run prisma:migrate:hr` inside this layout)"* — and `npm run admin:bootstrap`, the path C-1
delivers, is an npm script. An image whose `node_modules` is a directory of package folders with no
binaries is an artifact that boots and cannot be operated.

**Root cause, measured:** the `runner` stage's `npm ci` had been replaying the layer cached in
attempt 2 — the one that printed `Exit handler never called!` and was recorded `DONE`. Nothing in
the pipeline could tell the difference between a complete install and an incomplete one.

### 3.3 The fix: the install and its verification are the same layer

`infrastructure/docker/Dockerfile.backend`, runner stage:

```dockerfile
RUN npm ci --prefer-offline --no-audit --omit=optional \
      --fetch-retries=5 --fetch-retry-maxtimeout=120000 \
 && test -x node_modules/.bin/prisma \
 && test -d node_modules/prisma/build
```

Two decisions in that block are deliberate and are argued in the file itself:

* **`&&` in one `RUN`, not a separate verification step.** As a separate step the broken tree would
  still be *committed to the layer cache*; every later build would replay it, fail at the guard, and
  be unable to recover without editing the file — a build that fails closed *forever* rather than
  once. Chained, a bad tree produces no layer and the next build simply installs again.
* **The two assertions are exactly what the known-good images have** — verified in `aria85-api:8.5.1`:
  `node_modules/.bin/prisma -> ../prisma/build/index.js`, and `node_modules/prisma/build` exists. The
  guard cannot fail a good tree.

The `--fetch-retries` flags answer attempt 1 and the same-session DNS evidence.

### 3.4 The rebuilt artifact

```
$ docker images --no-trunc --digests aria86-api --format '{{.Repository}}:{{.Tag}} ID={{.ID}} DIGEST={{.Digest}}'
aria86-api:8.6.2 ID=sha256:982439c308e61c6e3b12c8ae0333d5219140167ad71f5cc5b662d556288c2ef9
                 DIGEST=sha256:982439c308e61c6e3b12c8ae0333d5219140167ad71f5cc5b662d556288c2ef9
```

**A note on the identifier, because it is easy to get wrong here.** The wrapper rebuilt the image
three times from a byte-identical context: its retry loop read `$null` from
`Start-Process -PassThru … .ExitCode` on builds that had succeeded, so it tried again, and each rebuild
re-tagged the same content under a fresh config digest. The first build's manifest-list digest was
`2acd933a6e56`; the digest the tag resolves to now is `sha256:982439c3…c2ef9`, and under this daemon's
containerd store the image ID and the repo digest are the same value. Everything below was verified
against **the currently tagged image**.

Verified by reading the artifact, not the build log:

```
$ docker run --rm --entrypoint sh aria86-api:8.6.2 -c '…'
45                                                    ← node_modules/.bin entries, as in 8.5.x
lrwxrwxrwx  /app/node_modules/.bin/prisma -> ../prisma/build/index.js
/app/node_modules/prisma/build
/app/apps/api/dist/platform/identity/admin-bootstrap/admin-bootstrap.cli.js
                                                      ← find /app -name ".env*" printed nothing
```

```
$ docker inspect aria86-api:8.6.2 --format 'User={{.Config.User}} Cmd={{.Config.Cmd}}'
User=1000:1000 Cmd=[node dist/main.js]
```

So the delta against 8.5.x is exactly the one C-1 delivered: **the bootstrap CLI is now in the
image**, the image still runs unprivileged, and it still bakes no environment file.

### 3.5 `prisma migrate deploy`, run inside the image

A database was created for this phase — `c1862_fresh` — and never seeded:

```
$ docker run --rm --add-host=host.docker.internal:host-gateway \
    -e CORE_DATABASE_URL=...c1862_fresh \
    aria86-api:8.6.2 npx prisma migrate deploy --schema=prisma/core/schema.prisma
...
  └─ 20261030120000_commercial_documents/
    └─ migration.sql
All migrations have been successfully applied.
```

This is the claim 8.6.1 could not make: the migration tree is in the image, and the image can drive it.

### 3.6 `admin:bootstrap`, run inside the image

The CLI was invoked as the image's own artefact, with the destination checked against both
allowlists before any write:

```
$ docker run --rm --add-host=host.docker.internal:host-gateway \
    -e CORE_DATABASE_URL=...c1862_fresh -e ADMIN_BOOTSTRAP_CONFIRM=1 \
    -e ADMIN_BOOTSTRAP_TENANT_CODE=aria862 -e ADMIN_BOOTSTRAP_EMAIL=admin862@aria.local \
    -e ADMIN_BOOTSTRAP_ALLOWED_HOSTS=host.docker.internal \
    -e ADMIN_BOOTSTRAP_ALLOWED_DBS=c1862_fresh \
    aria86-api:8.6.2 node dist/platform/identity/admin-bootstrap/admin-bootstrap.cli.js

target host/db: host.docker.internal/c1862_fresh
tenant code:    aria862
admin email:    admin862@aria.local
credential:     reset_required
migrations dir: /app/apps/api/prisma/core/migrations
--- BOOTSTRAP COMPLETE ---
tenant:      aria862 (9b83e01a-2056-4cbd-9f5e-60f40285279f)
administrator: admin862@aria.local (7efeef1f-f109-464e-8458-b4b9c5441ce5) as SUPER_ADMIN
replayed: 58 statement(s) from 33 migration(s) -> grants=158 memberships=5 featureGrants=6
verified permissions: 75
already satisfied: 17 replayed statement(s) (17 migration(s))
audit row:    admin-bootstrap-341e36cb-82e0-4c05-9f34-41dee5cad5ce
NEXT STEP: the administrator has no usable password. Run the platform password-reset flow ...
```

No credential was supplied, so the account was created in `reset_required` state with no usable
secret — the designed path when an operator does not hand the CLI a password. **No value that could
be a secret appears in this report.**

### 3.7 The database after both steps

```
$ Get-Content counts-core.sql | docker exec -i ariya-dev-postgres psql -U aria_user -d c1862_fresh
+-------+-------+-----------+---------+-------+----------------+------------+------------+
| roles | perms | roleperms | tenants | users | feature_grants | migrations | unfinished |
+-------+-------+-----------+---------+-------+----------------+------------+------------+
|     8 |    75 |       166 |       1 |     1 |              6 |         75 |          0 |
+-------+-------+-----------+---------+-------+----------------+------------+------------+
```

Against 8.6.1's measurement of the same kind of database **before** any bootstrap — *0 roles, 71
permissions, 0 role-permissions, 0 tenants, 0 users* — this closes F-3's two gaps in the artifact
rather than on the host:

* the RBAC baseline exists: 8 roles (`SUPER_ADMIN` … `VISITOR`) and 166 grants;
* the permission catalogue is complete — **75**, including the four `blog.*` permissions that exist
  only in `seed.ts` and in the bootstrap's own replay;
* `_prisma_migrations` = 75 with **0 unfinished** statements.

### 3.8 What is still **not** proven about C-1

* **The login was not re-run against this container-built database.** 8.6.1 proved login end to end
  (200 with a 2 925-character token; 401 for every wrong credential) against a host-built database.
  This database's administrator is in `reset_required` with no usable password, so a login would first
  need `forgot-password` → `reset-password` through a **running API container**, which this phase did
  not stand up.
* **Three of the four refusals were not re-exercised in the container.** One was. Running the CLI a
  **second time** against the same database — inside the same image — is refused, and the exit code
  matches what 8.6.1 recorded against the host `dist`:

  ```
  $ docker run -d --name c1862-ref2 ... aria86-api:8.6.2 node dist/.../admin-bootstrap.cli.js
  $ docker inspect c1862-ref2 --format 'exit={{.State.ExitCode}} status={{.State.Status}}'
  exit=3 status=exited

  stderr: REFUSED: This installation already has 1 administrator account(s). A first administrator may
          only be created where none exists: nothing here is ever overwritten. Create further
          administrators through the protected administrative workflow.
  ```

  This is the guard that matters most in an artifact, because it is the one that stops a re-run from
  silently minting a second privileged identity. The other three — `CONFIRM` not `1`, database not in
  the allowlist, and the documented development password — were exercised in 8.6.1 against the host
  `dist` only.

---

## 4. C-4 (first half) — the API lint gate is green

### 4.1 Before

```
$ npm run lint --workspace=apps/api
...
✖ 21 problems (21 errors, 0 warnings)
```

21 errors across 11 files: 5 × `@typescript-eslint/no-explicit-any` in
`announcements/announcement.controller.ts`, 5 × `no-unused-vars` on `_`-prefixed parameters in
`announcements/*`, 4 × unused type imports in `pricing/pricing-estimate.service.ts`, and one each in
`announcements/announcement-attachment.service.ts`, `pricing/pricing-admin.service.ts`,
`pricing/pricing-engine.ts`, `roi/roi-validation.ts`, `modules/hr/reporting/…reader.spec.ts` and
`test/messaging.e2e-spec.ts`.

### 4.2 The fixes, and the one that is a decision rather than a deletion

Fourteen of the twenty-one were dead code and were **deleted** — unused imports, an unused
`catch (e)` binding, an unused destructured `countOpen`, an unused `assumptions` parameter (and the
single call site that passed it). Five were `any` and were **typed**: `AuthenticatedPrincipalRequest`
for the request objects, and the structural file type
`{ originalname: string; mimetype: string; size: number; buffer: Buffer }` for the upload — the exact
shape `AnnouncementAttachmentService.upload` already declares and the shape
`leave-requests.controller.ts:155` already uses.

The remaining five were `_userId` / `_tenantId` / `_keys` in two announcement methods that **fail
closed** and keep their parameters because the HR-directory contract they will call is documented
beside them (both carry a `TODO(directory)`). The `^_` convention is the repository's own — the lint
config already blesses it for `src/modules/cms/**`, `src/common/filters/**` and `src/main.ts` — so
the fix was to extend that same rule to `src/announcements/**` rather than to delete a signature that
documents intent. **This is the one place in this phase where the gate was adjusted instead of the
code, and it is recorded as such.**

### 4.3 After

```
$ node .../eslint/bin/eslint.js <the 8 changed files>
EXIT=0

$ npm run lint --workspace=apps/api
> eslint "src/**/*.ts" "test/**/*.ts"
exit=0
```

**21 → 0. The API lint gate is green.**

### 4.4 The web lint gate — measured, not fixed

```
$ npm run lint --workspace=apps/web
✖ 13 problems (7 errors, 6 warnings)
```

| Rule | Count | Kind |
| --- | --- | --- |
| `react-hooks/exhaustive-deps` | 5 | warning |
| `react-hooks/set-state-in-effect` | 4 | error |
| `react-hooks/immutability` | 1 | error |
| `react-hooks/refs` | 1 | error |
| `react-hooks/static-components` | 1 | error |
| `@next/next/no-img-element` | 1 | warning |

These are **not** fixed here, and deliberately so. Four of the seven errors are
`set-state-in-effect` inside `RealtimeProvider.tsx` — the socket lifecycle. Changing how that
component schedules state transitions is a behavioural change in the most stateful surface of the
product, on the same release candidate whose only verified realtime claim is "it was accepted in
Phase 7.25". A rushed edit there would trade a known lint finding for an unknown realtime defect.
**Owner: the realtime surface.**

---

## 5. C-4 (second half) — the web test gate, triaged to a cause per failure

### 5.1 The measurement, twice

Full run (`apps/web`, `jest --json`, baseline captured before any edit in this phase):

```
numTotalSuites 190   failed 9    passed 181
numTotalTests  2739  failed 24   passed 2715
```

Then each of the nine failing suites was re-run **on its own**, to separate a real failure from an
artefact of running 190 suites in parallel:

| Suite | Full run | Isolated run |
| --- | --- | --- |
| `CoreCommunicationsCenter.unread.spec.tsx` | 7 failed | 7 failed / 12 |
| `CoreSidebarPersonalization.spec.tsx` | 5 | 5 / 17 |
| `MissionPolicyVersionPanel.spec.tsx` | 4 | **1** / 38 |
| `hr-api.spec.ts` | 2 | 2 / 35 |
| `PreferenceProvider.spec.tsx` | 2 | 2 / 18 |
| `HrAttendanceView.spec.tsx` | 1 | 1 / 31 |
| `HrTrafficReportView.spec.tsx` | 1 | 1 / 35 |
| `CorrInboxView.spec.tsx` | 1 | **0** / 8 |
| `HrPersonnelTrafficReportView.spec.tsx` | 1 | **0** / 17 |

**19 of the 24 failures are real; 5 are order-dependent** (two suites pass entirely on their own, and
three of `MissionPolicyVersionPanel`'s four are `Exceeded timeout of 5000 ms` that do not reproduce
when the suite owns the worker). That distinction did not exist before this phase: 8.6.1 recorded
"20 web tests fail" and had no baseline to attribute them to.

### 5.2 The seven `CoreCommunicationsCenter` failures are a **stale spec**, not a regression

The spec (Phase 7.24 / B-724-1) requires a chip with `data-testid="comm-chip-notifications"`. The
component renders `data-testid={`comm-chip-${t.id}`}` for its tabs — and its own header says why no
such tab exists:

> *THE PERSONAL-NOTIFICATIONS TAB IS GONE, DELIBERATELY. It and the kartable's «اعلان‌ها» filter read
> the SAME `Notification` rows twice on one screen … The kartable is the single home for personal
> notifications; the bell and `/admin/notifications` keep history and mark-as-read exactly as before.*

and `COMM_TABS` is `announcements` + `reminders`, with the chip moved to
`GET /announcements/unread-count` under a *later* ruling (B-724-1 / F-724-19 / D-722-2) than the
spec that is failing.

So the red here is **the spec testing a feature the product removed on purpose**, with the removal
documented in the component. The code is right and the test is obsolete. It is **not** waived by
deleting it in this phase: deleting 12 tests to turn a gate green is the kind of change that should
be a reviewed diff, not a side effect of a release phase. **Owner: the communications-centre spec.**

### 5.3 Two more stale inventories, and one real inconsistency

* **`hr-api.spec.ts` (2)** pins the exact export list of the attendance client. The module now exports
  three more — `fetchMyHrAttendance`, `fetchHrAttendanceVisibilityPolicies`,
  `upsertHrAttendanceVisibilityPolicy` — added by later phases (self-service attendance, attendance
  visibility policy). The assertion is `toEqual([...])` on a hand-maintained list, so every legitimate
  addition turns it red. **Stale inventory; the product is correct.**
* **`HrAttendanceView.spec.tsx` + `HrTrafficReportView.spec.tsx` (1 each)** assert
  `offenders(/process\.env|DATABASE_URL|JWT_[A-Z_]*|SECRET|PASSWORD/i)` is empty over the HR production
  files. The single offender is `apps/web/src/lib/hr-api.ts:1461`:
  `fetch(\`${process.env.NEXT_PUBLIC_API_URL ?? ''}/hr/leave-requests/${id}/attachment\`)`.
  This one **is** a real inconsistency, and the file says so about itself: *"`core-http` is used
  exclusively, so there is exactly one session mechanism, one error mapping and one response-envelope
  rule for the whole admin surface."* `NEXT_PUBLIC_API_URL` appears **once in the whole file**, in
  `uploadHrLeaveAttachment`, which also hand-rolls its `Authorization` header from `localStorage`
  instead of going through `authenticatedFetch` (which already handles `FormData` bodies correctly —
  `auth-api.ts:340`). The fix is to route that one call through the shared client; it was **not**
  applied here because it touches the leave-attachment upload path, which has no test that would
  notice a regression. **Owner: the HR client.**

### 5.4 What remains, by suite

| Suite | Failures | Cause | Owner |
| --- | --- | --- | --- |
| `CoreCommunicationsCenter.unread.spec.tsx` | 7 | stale spec for a deliberately removed tab (§5.2) | communications-centre spec |
| `CoreSidebarPersonalization.spec.tsx` | 5 | `toEqual` on a destination list, off by one entry — needs the intended list confirmed before either side is edited | core sidebar |
| `hr-api.spec.ts` | 2 | stale export inventory (§5.3) | HR client spec |
| `PreferenceProvider.spec.tsx` | 2 | partial-layout resolution: expected `action-center:true|communications-center:false|reminders:true`, received a different resolved set | preferences |
| `HrAttendanceView.spec.tsx` | 1 | `hr-api.ts:1461` bypasses `core-http` (§5.3) | HR client |
| `HrTrafficReportView.spec.tsx` | 1 | same offender, same line | HR client |
| `MissionPolicyVersionPanel.spec.tsx` | 1 | `Exceeded timeout of 5000 ms` on the authored-document test — the other three in the full run are the same timeout under load | mission policy |
| **Order-dependent (5)** | | `CorrInboxView` (1) and `HrPersonnelTrafficReportView` (1) pass alone; 3 × `MissionPolicyVersionPanel` timeouts | test isolation / `maxWorkers` |

**The web test gate is red, and this phase did not turn it green.** What it did is remove the
ambiguity: 19 real failures with a named cause each, and 5 that are a parallelism artifact.

---

## 6. C-3 — the migrations: still open, and why this phase did not close it

Baseline, measured at the start of this phase on branch `ui-redesign` at HEAD `6ebdb4c`:

```
$ git status --porcelain
total=1292   modified=323   staged=17   untracked=952   deleted-unstaged=5
```

The 17 staged paths are exactly the migration directories 8.6.1 staged (12 core + 5 hr), still `A `
in the index and **still not committed**:

```
A  apps/api/prisma/core/migrations/20261023120000_seed_hr_attendance_self_permission/migration.sql
A  apps/api/prisma/core/migrations/... (12 core in total)
A  apps/api/prisma/hr/migrations/20261022094324_hr_employee_profile/migration.sql
A  apps/api/prisma/hr/migrations/...   (5 hr in total)
```

What this phase **added** to the C-3 evidence is that the migration set in the *working tree* is not
merely "reproducible on this workstation": it was applied **by the release image** to a database that
had never existed (`c1862_fresh`), reaching `_prisma_migrations = 75`, `unfinished = 0` (§3.5, §3.7).
That is stronger than 8.6.1's claim and it is still **not** what C-3 asks, because C-3 asks for a
**clean clone** and there is nothing to clone from.

### Why the commit was not taken in this phase

A release commit that captures 323 modified and 952 untracked paths is a decision about what the
repository *is*, and it is the one action in this phase whose failure mode is silent and expensive:

* **`git add -A` is disqualified by measurement, not by taste.** `.tmp-*` is **not** gitignored on this
  checkout (`git check-ignore .tmp-862/build-api.ps1` returns nothing, exit 1), so a blanket add
  would commit this phase's scratch — build logs, jest JSON dumps of 1.6 MB, PowerShell wrappers and
  every earlier phase's `.tmp-*` directory. That is exactly the "let `git add -A` decide" failure 8.6.1
  warned about.
* **A scoped commit would not close C-3 either.** Committing only the 17 migrations leaves the two
  `schema.prisma` files they depend on uncommitted, so a clone still could not reproduce the
  fingerprint. C-3 needs the *release set*, and the release set is the 323-file decision.
* **The clean-clone half could not have been completed anyway.** It requires a fresh `npm ci`, and
  this phase measured that `npm ci` on this host/network fails intermittently (§3.1): `ECONNRESET` once,
  a silently-incomplete tree once. A clean-clone run started now would most likely produce a third
  failure mode whose cause is the network, at which point the report would have to say "the clone
  failed" for a reason that has nothing to do with the tree.

So C-3 remains **OPEN**, with the exact remaining steps written down rather than half-done:

1. decide the release set explicitly (source under `apps/` and `packages/`, `docs/reports/`,
   `infrastructure/`, `.gitattributes`; exclude `.tmp-*`, `npm-*.txt`, `ERP_Complete_v1.xml`,
   `commerce_part*.txt`), and commit it;
2. `git clone` to a path outside the worktree, `npm ci`, then `prisma migrate deploy` + `admin:bootstrap`
   and compare against §3.7's fingerprint (75 / 75 / 8 / 166 / 0);
3. only then does the LF pinning in `.gitattributes` get its first real test — it is still uncommitted,
   so it currently protects nothing.

---

## 7. Secret scanning — what was actually done

No scanner is installed on this workstation, measured:

```
gitleaks => NOT FOUND      trivy => NOT FOUND      trufflehog => NOT FOUND
detect-secrets => NOT FOUND  hadolint => NOT FOUND   syft => NOT FOUND   grype => NOT FOUND
```

Downloading a scanner was not attempted (the build container's DNS failed repeatedly this session —
§3.1 — so a registry fetch was not a reliable step to add). What was run instead is a **pattern sweep
over tracked files**, and it is reported as a sweep, not as a scanner:

| Pattern | Files |
| --- | --- |
| `-----BEGIN (RSA\|EC\|OPENSSH\|PGP\|DSA) PRIVATE KEY` | **0** |
| `AKIA[0-9A-Z]{16}` (AWS access key) | **0** |
| `ghp_[A-Za-z0-9]{36}` (GitHub PAT) | **0** |
| `xox[baprs]-…` (Slack token) | **0** |
| `sk_live_…` (Stripe live key) | **0** |
| `eyJhbGciOi…` (JWT-shaped literal) | **1** — `docs/reports/PHASE_B_1_HANDOFF.md` |
| `ChangeMe123` (the documented dev seed password) | **37** |
| `postgres(ql)://user:pass@…` (credentialed URL) | **15** — `.env.example`, `docker-compose.yml`, four specs, two docs, three phase reports |

Honest reading of each non-zero row:

* the **JWT-shaped literal** is in a Phase B.1 handoff document, not in code or configuration. It is
  almost certainly a specimen pasted into a report, but "almost certainly" is not a finding either way
  — **owner: whoever wrote PHASE_B_1_HANDOFF.md** should confirm it is not a live token;
* **`ChangeMe123` in 37 files** is the development seed password, and its presence is by design: it is
  the value `ADMIN_BOOTSTRAP_PASSWORD` **refuses** (8.6.1 exercised that refusal live, exit 3). It is
  a canary, not a leak — but 37 files is worth knowing;
* the **credentialed Postgres URLs** are local-development material (`.env.example`, compose defaults,
  test fixtures, documentation). None of them was matched by a *secret* pattern and none is a
  production credential, but they are the class of string that becomes a leak the day someone pastes a
  real one.

**Image-side check, which is the one that matters for a release artifact:**

```
$ docker run --rm --entrypoint sh aria86-api:8.6.2 -c 'find /app -maxdepth 3 -name ".env*" -type f'
(no output)
```

The release image bakes no environment file — consistent with the Dockerfile's Phase 49G-5 comment,
and now measured on the **new** image rather than the old one.

---

## 8. The gate table

| Gate | Command | Result |
| --- | --- | --- |
| API image build | `docker build -f infrastructure/docker/Dockerfile.backend -t aria86-api:8.6.2 .` | **PASS** — `aria86-api:8.6.2`, `sha256:982439c3...c2ef9`, 3 GB |
| Image carries the deliverable | `ls .../dist/platform/identity/admin-bootstrap/` | **PASS** — 6 compiled modules + `admin:bootstrap` script |
| Image runs unprivileged | `docker inspect ... .Config.User` | **PASS** — `1000:1000` |
| Image bakes no env file | `find /app -name ".env*" -type f` | **PASS** — no output |
| Dependency tree complete | `node_modules/.bin` count | **PASS** — 45, as in `aria85-api:8.5.1` |
| `migrate deploy` inside the image | `docker run ... npx prisma migrate deploy` | **PASS** — "All migrations have been successfully applied" |
| `admin:bootstrap` inside the image | `docker run ... node dist/.../admin-bootstrap.cli.js` | **PASS** — `BOOTSTRAP COMPLETE`, 75 verified permissions, 17 already-satisfied, audit row written |
| Fresh-database fingerprint | `psql` counts on `c1862_fresh` | **PASS** — 8 roles / 75 perms / 166 roleperms / 1 tenant / 1 user / 6 feature grants / 75 migrations / 0 unfinished |
| Login on the container-built database | `POST /api/v1/auth/login` | **NOT RUN** — admin is `reset_required`; needs a running API container + reset flow (§3.8) |
| Bootstrap refusals, in the container | re-run against a database that already has an administrator | **PASS (1 of 4)** — `exit=3`, *"already has 1 administrator account(s) … nothing here is ever overwritten"*; the other three were measured against host `dist` in 8.6.1 (§3.8) |
| API lint | `npm run lint --workspace=apps/api` | **PASS** — exit 0 (was 21 errors) |
| Web lint | `npm run lint --workspace=apps/web` | **FAIL** — 13 problems (7 errors, 6 warnings), triaged §4.4 |
| Web unit tests | `jest --config jest.config.js` in `apps/web` | **FAIL** — 24 of 2 739 failed in 9 of 190 suites; 19 real + 5 order-dependent, triaged §5 |
| API unit suite | `npm run test --workspace=apps/api` | **NOT RE-RUN** — 8.6.1 measured 5 581 passed / 0 failed twice; this phase touched 8 source files (lint-only edits) and re-linted them green |
| DB integration suites | — | **NOT RUN** — no harness was stood up in this phase |
| Secret sweep (tracked files) | pattern sweep, §7 | **RUN** — 0 for key/token classes; 3 non-zero rows recorded with owners |
| Secret scan (artifact) | `find /app -name ".env*"` | **PASS** — the image carries none; no scanner binary was available |
| Clean-clone install | — | **NOT RUN** — nothing is committed (§6) |
| Isolated staging `aria862` | — | **NOT RUN** — no staging deployment was stood up; the pre-existing `aria862-e2e-postgres` container was left untouched |

---

## 9. Decision

### **CONDITIONAL GO**

The release blocker that 8.6.1 named as the reason for its own conditionality — *"the deliverable is
not in any deployable artifact"* — is **closed**, and closed by execution rather than inference. What
keeps this conditional is not the product; it is the repository.

| Condition | Verdict | The sentence behind it |
| --- | --- | --- |
| **C-1 / F-5** | **CLOSED** | `aria86-api:8.6.2` ships the bootstrap CLI; `migrate deploy` and `admin:bootstrap` both ran **inside it**; the fresh database ends at 8 roles / 75 permissions / 166 grants / 0 unfinished, and the image is unprivileged and carries no env file. |
| **C-2** | **CLOSED** (unchanged) | Not touched by this phase; the removal branch still holds. |
| **C-3** | **OPEN** | Nothing is committed, so there is still no clean clone for the migrations to be reproduced in. The tree's migration set *is* now proven to be applied by the artifact — a stronger claim than 8.6.1 had, and not the claim C-3 makes. |
| **C-4** | **PARTIAL, improved** | The API lint gate went **21 → 0**. The two web gates are red but no longer unattributed: 19 failures with a named cause each, 5 shown to be a parallelism artifact, and one real inconsistency located to a line (`hr-api.ts:1461`). |

### Why not an unconditional GO

1. **Nothing is committed.** A release candidate that cannot be re-created from the repository is not a
   release candidate — the same sentence 8.6.1 wrote, still true.
2. **The web gates are red** — 13 lint problems and 19 genuine test failures. Most are stale specs, but
   "stale spec" is a judgement this phase can *evidence*, not one it may *act on* by deleting tests.
3. **Two gates were measured rather than passed**: the DB integration suites and a real secret scan.
   Recording them as not-run is what 8.6 asked for; it is not the same as passing them.

### Why not a NO-GO

* The blocker that made 8.6.1 conditional is gone, and the evidence is an **artifact that was built,
  inspected and executed** — image id, digest, `.bin` count, `BOOTSTRAP COMPLETE`, and a database
  fingerprint.
* The pipeline defect this phase found is the dangerous kind: a build that reports success and ships an
  incomplete `node_modules`. It was found by **reading the artifact back out of the image**, and it now
  fails closed at build time instead of shipping.
* Every change to product code in this phase is a lint finding; no request path, permission, price or
  response shape was altered.

### The shortest remaining path to GO

| Step | Closes | Evidence it produces |
| --- | --- | --- |
| 1. Take the release commit with an explicit path list — never `git add -A` | C-3 (first half) | a clean `git status` for `apps/`, `infrastructure/`, `docs/reports/`, `.gitattributes` |
| 2. Clone outside the worktree, `npm ci`, `migrate deploy` + `admin:bootstrap`, compare to §3.7 | C-3 (second half), F-4 | 75 / 75 / 8 / 166 / 0 reproduced from the clone; the LF pinning gets its first real test |
| 3. Run the API container from `aria86-api:8.6.2` against a fresh database, complete `forgot-password` → `reset-password`, then log in | C-1 in full | a 200 with a token, from the artifact |
| 4. Retire the stale specs (communications chip, HR export inventory) in one reviewed diff and route `hr-api.ts:1461` through `core-http` | C-4 (web tests) | a green web test gate on a committed tree |
| 5. Fix or explicitly waive the 13 web lint problems, starting with `RealtimeProvider.tsx` | C-4 (web lint) | a green web lint gate |
| 6. Stand up the DB integration harness and an actual scanner (gitleaks/trivy) | C-4 (last row) | suite results and scanner output against `aria86-api:8.6.2` |

R-2 (an approved commercial catalogue) and R-3 (approved legal text) remain **content decisions**.
Until they are taken, pricing stays disabled — correctly: `503 PRICING_DISABLED` — and registration
stays closed. **R-2 is not a side effect of C-2 and this report does not treat it as one.**

---

## 10. Evidence, and what was left behind

* **Kept** (raw evidence behind §3, §4, §5, §7) under `E:\Ariya-Dev\.tmp-862\`:
  `build-api-1..9*.{log,err}`, `lint-api-before.out`, `lint-api-after.*`, `lint-api-final.*`,
  `web-lint-before.*`, `web-jest-before.json` (1.6 MB), `web-jest-before-compact.txt`, the nine
  `iso_*.json` isolated-suite runs, `c1-migrate.*`, `c1-bootstrap.*`, `counts-core.sql`, and the
  wrappers (`build-api.ps1`, `build-api-retry.ps1`, `c1-*-in-container.ps1`, `gate-api-lint.bat`,
  `dump-specific.cjs`, `iso-summary.cjs`, `iso-detail.cjs`).
* **Database `c1862_fresh` was left in place** — like 8.6.1's `c1861_fresh` / `c1861_fresh2` — because
  it is the state C-1's container proof was taken against and dropping it is irreversible. It contains
  one tenant (`aria862`), one `SUPER_ADMIN` in `reset_required` state with **no usable password**, and
  one bootstrap audit row. Drop it with `DROP DATABASE "c1862_fresh";` when the proof is no longer
  wanted.
* **No historical image tag was touched.** `aria85-api:8.5.0` (`c922a5d63e54`),
  `aria85-api:8.5.1` (`caf3c367fd9a`) and `aria85-web:8.5.0` (`a4c5fb6efd4b`) are exactly as this phase
  found them. The only new tag is `aria86-api:8.6.2`.
* **No existing database was mutated.** `aria_erp`, `core_db`, `hr_db`, `cms_db` and the rest were
  read-only; every write went to `c1862_fresh`.
* **The pre-existing `aria862-e2e-postgres` container was left running and untouched** — it belongs to
  the earlier, abandoned 8.6.2 attempt, and dismantling it was not this phase's decision to take.
* **One harness limitation is recorded rather than hidden.** The build wrapper read
  `Start-Process -PassThru … .ExitCode` and got `$null` on builds that had in fact succeeded (`#35 DONE`
  in the log, image named and verified), so `build-api-a9.exit` says `1` for a successful build. The
  artifact claims in §3 rest on the image's own contents and on executing it, not on that file.
* **No secret, token or password appears in this report.** The Postgres password was read into a
  PowerShell variable and interpolated into a container environment; it was never echoed, logged, or
  written to a file.