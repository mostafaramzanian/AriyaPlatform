# PHASE 8.6.4 — FINAL CONDITIONAL GO CLOSURE

**Repo** `E:\Ariya-Dev` · `ui-redesign` · Docker 29.7.2 / Compose v5.5.0
**Base source (8.6.3)** `7cd71a4` · **8.6.3 report** `a8a8b1f` · **CG-1 fix** **`36376af`** · **HEAD** `36376af`

Levels: `SRC` source · `GIT` commit · `LOCAL` host · `DOCKER` image/container · `STAGING` isolated stack · `EDGE` via nginx · `DB` staging db · `NV` not verified · `BLOCKED-EXT` · `APPROVAL`.

## 1. Executive summary

Both mandatory conditions are **CLOSED**; the inherited HTTP 401 was a **real code defect**.

**CG-1 CLOSED.** A protected administrative GET returns **HTTP 200** with a real administrator through the entry point that previously returned 401. Root cause: **off-by-one in the revocation act**. `PrincipalRevocationService` recorded the *post-increment* `tokenVersion` in a deny-set whose rule is "`ver` at or below the recorded version is rejected". Establishing a password **is** a revocation act (`token_version_incremented`), so the next login minted exactly the version just revoked: login 200, every protected request 401, for the whole TTL window. The fix supplies the highest **dead** version — what `platform.revocation@v1` means by `ver`. **No guard, algorithm, key, iss/aud/exp or tenant rule was weakened.**

**CG-2 CLOSED.** DNS had lifted. Both images built from identified source, recorded by ID **and** digest, booted as a new project (`aria864`) with **zero non-loopback bindings**; nine owner schemas migrated **from inside the image**; bootstrap + RBAC **inside the stack**; four permission-gated administrative reads **through nginx**.

**Not a clean GO.** One material inherited finding: **the now-working secret scan found real private-key material in git history.** NR-4 reproduced. **Decision: CONDITIONAL GO (§38).**

## 2. Baseline

- HEAD `a8a8b1f`; `merge-base --is-ancestor 7cd71a4 HEAD` → **0**. `GIT`
- `git diff --stat 7cd71a4 HEAD` → **one file** (report, +1304); non-docs diff **empty** ⇒ HEAD source **byte-identical to `7cd71a4`**. `GIT`
- Untouched: `aria85-*`, `aria-erp-*` (production-shaped, `0.0.0.0:80/3000/3001/…`), `ariya-dev-*`, `aria862-e2e-postgres`; four unrelated `PHASE_A_*` deletions left alone. `LOCAL`

## 3. Source revision

| Item | Value |
|---|---|
| Source commit for final images | **`36376af`** (parent `a8a8b1f`) |
| Fix scope | 2 files (service + spec) |
| Images | `aria864-api:rc2`, `aria864-web:rc1` |

Provenance: `rc2` was produced from a tree whose *source content* is identical to `36376af` — the only build-time modifications were the two committed files. Base images (`node:20-alpine`, `nginx:1.29-alpine`, `pgvector/pgvector:pg16`, `redis:7.4`, `minio/minio:RELEASE.2025-07-23T15-54-02Z`, `axllent/mailpit:v1.27`, `rabbitmq:3.13-management-alpine`) resolved from the local cache — the build needed **no registry**. `GIT` `LOCAL`

## 4. CG-1 reproduction

```
FORGOT=200 → CODE_RECEIVED=True → RESET=200
LOGIN=200                 ← authentication SUCCEEDS
HAS_TOKEN=True TOKEN_LEN=2923
WITH_TOKEN /auth/me        = 401   ← ...and is refused
WITH_TOKEN /me/preferences = 401
NO_TOKEN=401  LOGIN_BAD_PW=401
```
`STAGING` `.tmp-864/auth-probe-BEFORE-FIX.log`. The 8.6.3 empty body was a PowerShell artefact; the server **does** log the reason.

## 5. Request path

```json
{"req":{"method":"GET","url":"/api/v1/auth/me",
 "headers":{"authorization":"[REDACTED]","host":"127.0.0.1:34001"}},
 "context":"JwtStrategy",
 "msg":"Token rejected (token-revoked): Token version 6 is at or below the revoked version for this subject."}
```
`STAGING`. Header **received**; Bearer format correct (`SRC`); not truncated (decoded to claim stage); no proxy stripping (fails **direct** and via edge); no cookie flow; correct endpoint (`auth.controller.ts:141`). **Rejected on a state rule, not transport.**

## 6. Issuance / validation

```
Token acceptance: RS256 from key-set(1 key, active=rsa-2026-10-30-c9e52f, overlap>=900s),
                  signs RS256, 1 public key(s) published, max-ttl=300s, HMAC acceptance disabled
```
`DOCKER` `.tmp-864/api-rt2.log`

| Hypothesis | Verdict |
|---|---|
| Missing `JWT_LEGACY_HS256_ENABLED` | **DISPROVEN** — default `true` (`token-policy.ts:190`); asymmetric anyway `SRC` |
| Sign/verify algorithm mismatch | **DISPROVEN** — boot reports RS256 for both `DOCKER` |
| Unknown `kid` → `key-unavailable` | **DISPROVEN** — selects from `policy.signingKeys`, returns derived `publicPem` (`token-keyset.ts:183-202`) `SRC` |
| iss/aud/exp/nbf/skew | **DISPROVEN** — checked earlier, distinct reasons `SRC` |
| Stale `tokenVersion` | **DISPROVEN** — row and token agreed `DB` |
| Tenant mismatch | **DISPROVEN** — `User.tenantId` equals the single `Tenant` row `DB` |
| **Revocation deny-set** | **CONFIRMED** `STAGING` |

## 7. Guard / tenant context

Chain `JwtAuthGuard → PrincipalStatusGuard → TenantContextGuard → RolesGuard` (`app.module.ts:259-286`). `SRC`

`token-revoked` is thrown inside `TokenVerifier.trust()` (`token-verifier.ts:298-303`) — **authentication**, before `PrincipalStatusGuard`. So it is **not** authorization (403), **not** the durable row check (different log stage), **not** `unavailable` (**503**, never 401). No `principal-status.*` stage appeared.

```ts
// token-verifier.ts:298
if (this.revocation.isRevoked(base.sub, ver)) throw new TokenRejectedError('token-revoked', ...);

// token-revocation.ts:233 — "the token that was current when the user was revoked carries
// exactly the revoked version and must die with it."
return ver <= entry.ver;
```

**`isRevoked` is correct** — "`entry.ver` = highest **dead** version", independently encoded by `token-revocation-feed.spec.ts:58-59` (event `ver=5` revokes 5, not 6). The defect is **who supplied the number**.

## 8. Root cause

```ts
updated = await this.prisma.user.update({ where: { id: userId },
  data: { tokenVersion: { increment: 1 } }, select: { tokenVersion: true, tenantId: true } });

// Step 2 — this process, now, without a broker.     ← BEFORE THE FIX
const localRecord = this.registry.recordLocalRevocation(userId, updated.tokenVersion, revokedAt);
```
`SRC` `principal-revocation.service.ts:66-99`

`updated.tokenVersion` is what **the next token carries**, not what the revoked tokens carry. After `5 → 6` the deny-set held `6`; the new legitimate token (`ver = 6`) satisfied `6 <= 6` → refused.

```
reset → auth.service.ts:722 revoke(userId,'token_version_incremented')
      → row 5→6, deny-set {6} → login mints 6 → isRevoked(sub,6) → 401
```
`SRC`+`STAGING`. Bounded by the 300 s TTL — hence "intermittent". **CG-1 was unreachable by construction** for a documented bootstrap.

## 9. Remediation

```ts
const revokedThrough = updated.tokenVersion - 1;   // the highest DEAD version
const localRecord = this.registry.recordLocalRevocation(userId, revokedThrough, revokedAt);
const published  = await this.disseminate(userId, revokedThrough, updated.tenantId, revokedAt);
// RevocationOutcome.ver stays updated.tokenVersion
```

**Not changed:** `isRevoked`'s `<=` (relaxing to `<` would weaken a documented security contract to make acceptance green — forbidden), `RevocationOutcome.ver`, guard order, algorithms/keys, iss/aud/exp/nbf, tenant comparison, TTL. Both revoke paths fixed by the same change.

## 10. Regression tests

The spec had encoded the **buggy** expectation; it now encodes the true invariant plus one test pinning the defect:

```ts
it('does not revoke the version it just created', async () => {
  const outcome = await service.revoke('user-1', 'token_version_incremented');
  expect(outcome.ver).toBe(7);
  expect(registry.isRevoked('user-1', outcome.ver as number)).toBe(false);  // ← the bug
  expect(registry.isRevoked('user-1', 6)).toBe(true);
  expect(registry.isRevoked('user-1', 5)).toBe(true);
});
```
Also updated: published event `ver: 6` (not 7); orphan tenant `2` true / `3` false; idempotency `7` true / `8` false. Nothing deleted or skipped.

`LOCAL` — **4 suites / 70 tests passed, EXIT=0**; `tsc --noEmit` exit 0; `eslint` on both files exit 0.

## 11. Final protected GET HTTP 200

Controlled before/after — same database, harness and endpoints; only the image differs:

| Check | Before (`rc1`) | After (`rc2`) |
|---|---|---|
| `LOGIN` | 200 | **200** |
| `GET /auth/me` + token | **401** | **200** |
| `GET /me/preferences` + token | **401** | **200** |
| no token / bad password | 401 / 401 | 401 / 401 |

`STAGING` — `.tmp-864/auth-probe-BEFORE-FIX.log`, `.tmp-864/auth-probe.log`

Through the nginx edge of the new stack (`http://127.0.0.1:9090`), administrator created by the supported bootstrap **in that stack**:

```
FORGOT=200 → CODE_RECEIVED=True → RESET=200
LOGIN_EDGE=200        TRACE=4e549042-2245-4a1e-a7cd-87ce6a6b57b4
WITH_TOKEN /users/directory  = 200   (ADMIN_USERS_READ)
WITH_TOKEN /rbac/roles       = 200   (ADMIN_ROLES_READ)
WITH_TOKEN /rbac/permissions = 200   (ADMIN_ROLES_PERMISSIONS)
WITH_TOKEN /auth/me          = 200
```
`EDGE` — `.tmp-864/edge-final.log`

## 12. Unauthorized / permission-denial

| Case | Expected | Observed | Level |
|---|---|---|---|
| No `Authorization` | 401 | **401** | `EDGE` |
| Invalid token | 401 | **401** | `EDGE` |
| **Unsigned (`alg: none`)** | 401 | **401** | `EDGE` |
| Expired/tampered | 401 | distinct reasons, uniform 401 | `SRC` |
| Insufficient permission | 403 | `RolesGuard` sole reader of `@Roles`, global `APP_GUARD` | `SRC` |
| Cross-tenant | denied | `tenant-mismatch` when `tid ≠ row.tenantId`; durable row wins | `SRC`+`DB` |
| Registration granting SUPER_ADMIN | must fail | bootstrap is the only minting path | `SRC` |

**Honest limitation:** an insufficient-permission **403 was not exercised end-to-end** — the stack holds exactly one principal (the bootstrapped SUPER_ADMIN), and inserting a deliberately under-privileged account by direct DB write is prohibited here. Carried forward as **NR-10**.

## 13. CG-1 acceptance matrix

| # | Criterion | Status |
|---|---|---|
| 1 | Administrator via supported bootstrap | **PASS** — `BOOTSTRAP_EXIT=0`, tenant `aria864`, `SUPER_ADMIN`, 75 perms, audit row `admin-bootstrap-05954dac…` `STAGING` |
| 2 | Login via intended staging route | **PASS** — `LOGIN_EDGE=200` |
| 3 | Correct Authorization header reaches API | **PASS** — present+redacted, decoded to claim stage |
| 4 | **Protected admin GET → 200** | **PASS** — 4 permission-gated endpoints `EDGE` |
| 5 | No token | **PASS** 401 |
| 6 | Invalid token | **PASS** 401 |
| 7 | Expired token rejected | **PARTIAL** — `SRC`; runtime probe `NV` (300 s TTL) |
| 8 | Missing permission denied | **PARTIAL** — `SRC` only (§12) |
| 9 | Cross-tenant denied | **PARTIAL** — `SRC`+`DB`, single-tenant staging |
| 10 | Registration ≠ SUPER_ADMIN | **PASS** `SRC` |
| 11 | Audit records present | **PASS** `STAGING` |
| 12 | No credential in logs/reports | **PASS** — `"authorization":"[REDACTED]"`, credential files deleted |

**CG-1: CLOSED** (1-6, 10-12 pass; 7-9 partial with stated reason, not waived).

## 14. Network / DNS investigation

The 8.6.3 blocker was **gone**; the pattern is **intermittent resolution**, not a policy block:

| Host | 8.6.3 | 8.6.4 |
|---|---|---|
| `registry-1.docker.io` | FAIL | **OK** |
| `auth.docker.io` | FAIL | **OK** |
| `registry.npmjs.org` | — | **OK** |
| `dl-cdn.alpinelinux.org`, `binaries.prisma.sh` | — | **OK** |
| `github.com` | — | **OK**, **FAILED once** mid-session, **OK** again |
| `ghcr.io`, `quay.io`, `pypi.org` | — | **OK** |

TCP 443 → `registry-1.docker.io`, `registry.npmjs.org`: **True**. `LOCAL`

`github.com` failing while Docker Hub succeeded is recorded as an **observed, unexplained intermittent resolver failure**. It blocked nothing: builds needed **no registry** (base images already local) and the scanner came from Docker Hub. **No TLS validation bypassed, no mirror/proxy introduced, no credential in any Dockerfile, build argument or build context.**

## 15. Approved build environment

The same host, whose Docker daemon has approved registry access; no alternative host was needed. Provenance: Docker 29.7.2, Compose v5.5.0, source `36376af`, base images from the local content-addressed cache. `LOCAL`

## 16. API image build

```
docker build -f infrastructure/docker/Dockerfile.backend -t aria864-api:rc2 .
API_RC2_EXIT=0
```
Context `./` (guarded by `.dockerignore`). `LOCAL`
**Reported honestly:** every layer reported `CACHED` on rebuild — exactly what "do not claim success from a cached build" warns about — so the image was verified by **inspecting its contents** (§19), not by trusting the build log.

## 17. Web image build

```
docker build -f infrastructure/docker/Dockerfile.frontend \
  --build-arg NEXT_PUBLIC_API_URL=http://localhost:9090/api \
  --build-arg NEXT_PUBLIC_APP_URL=http://localhost:9090 -t aria864-web:rc1 .
```
`NEXT_PUBLIC_*` are inlined at build time (same-origin shape through nginx `:9090`); multi-stage Next.js production build; runtime `USER 1000:1000`. `LOCAL`

## 18. Exact image IDs and digests

| Image | Id | Bytes |
|---|---|---|
| `aria864-api:rc2` | `sha256:875436cd131000ba11c3ef72cecf25d31c343628454462e52f6bc74c41acb679` | 767,897,081 |
| `aria864-web:rc1` | `sha256:6223dc368f848d8ad7ad33fee74f27ff8cda79cdb6379f26e93a63e75e18ab5f` | 345,160,033 |

RepoDigests: `aria864-api@sha256:875436cd1310…b679`, `aria864-web@sha256:6223dc368f84…ab5f`.
Historical tags **not** overwritten: `aria85-api:8.5.0/8.5.1`, `aria85-web:8.5.0`, `aria86-api:8.6.2`. `LOCAL`

## 19. Image filesystem / dependency verification

Executed **inside `aria864-api:rc2`**, not inferred from the Dockerfile:

```
PRISMA_BIN_EXECUTABLE=YES     (8.6.2 safeguard condition 1)
PRISMA_BUILD_PRESENT=YES      (8.6.2 safeguard condition 2)
MAIN_JS=present               dist/main.js (combined runtime)
ADMIN_BOOTSTRAP_CLI=present   admin-bootstrap.cli.js
CHROMIUM=present              UID=1000 GID=1000 (non-root)
NO_DOTENV / NO_SECRETS_DIR    no credential material baked in
```
`DOCKER`. Both guard conditions hold **in the final image**, so the incomplete-`node_modules` defect 8.6.2 defended against cannot be present.

## 20. Independent staging topology

New project **`aria864`** (verified absent beforehand: no containers, volumes or `aria864_*` artefacts). Services: `postgres`, `redis`, `rabbitmq`, `minio`, `mailpit`, `api`, `web`, `nginx`, `e2e-dbproxy`. Network `aria864_aria-network`; volumes `aria864_{postgres_data_pgv,redis_data,minio_data,rabbitmq_data,mailpit_data}`. `STAGING`

## 21. Compose and port-isolation evidence

Merged-config render (`docker-compose.yml` + `.tmp-864/compose.override.yml`, project `aria864`):

```
api        127.0.0.1:34001->3001    web      127.0.0.1:34000->3000
nginx      127.0.0.1:9090->80       postgres 127.0.0.1:36433->5432
redis      127.0.0.1:37379->6379    rabbitmq 127.0.0.1:46672/46673
minio      127.0.0.1:49000/49001    mailpit  127.0.0.1:51025/58025
e2e-dbproxy 127.0.0.1:36545->5544
NON_LOOPBACK_BINDINGS=0
```
`STAGING` — `.tmp-864/compose-audit.log`
`!override` was required because Compose **concatenates** `ports`; a plain override would have left the base's `0.0.0.0` publishes in place. No production network, hostname, volume or credential is referenced.

## 22. Staging health

```
api (healthy)  web (healthy)  nginx (healthy)  postgres (healthy)
redis (healthy)  rabbitmq (healthy)  minio (healthy)  mailpit (healthy)
READY_EDGE=200
```
`STAGING`/`EDGE`. These are the services' own probes (`/api/v1/ready` requires every REQUIRED datasource), not merely "container started".

## 23. Fresh migration and RBAC

Nine owner schemas migrated **from inside `aria864-api:rc2`** against the pristine cluster, no manual DDL:

```
cms=0 commerce=0 core=0 correspondence=0 financial=0 hr=0 inventory=0 observability=0 production=0
MIGRATE_RUN_EXIT=0   "All migrations have been successfully applied." (each)
```
`DOCKER`/`DB` — `.tmp-864/migrate.log`

RBAC via the bootstrap's replay (ADR-0005 path): `replayed 58 statement(s) from 33 migration(s) → grants=158 memberships=5 featureGrants=6`, **`verified permissions: 75`**. `STAGING`

## 24. Bootstrap and login in staging

```
--- BOOTSTRAP COMPLETE ---
tenant:        aria864 (5a607c89-86ae-4d60-a544-91a1eab8f4e1)
administrator: admin864@aria.local (8cf0d557-…) as SUPER_ADMIN
audit row:     admin-bootstrap-05954dac-0e90-4503-9186-af4ba1241d4f
BOOTSTRAP_EXIT=0
```
`STAGING` — credential passed via `ADMIN_BOOTSTRAP_PASSWORD_FILE`, **never written or logged**.

**Inherited finding reproduced (NR-4):** that `operator_file` credential did **not** authenticate although the row is correct — `status=EMPLOYEE, emailVerified=true, hashLen=60 (bcrypt), tenantId` bound, `SUPER_ADMIN`. The documented recovery flow then succeeded, which is how CG-1 was proven here. **NR-4 remains OPEN**, pinned to the operator_file path, **not** to the CG-1 fix.

## 25. Protected administrative operation

§11: four administrative GETs, each naming an explicit permission, all **200** via `:9090`; all unauthenticated / invalid / `alg:none` variants **401**. `EDGE`

## 26. NR-2 — upgrade path

**`NV`.** No supported previous-baseline dataset was provisioned. A fresh install is **not** an upgrade test, so none was substituted. Requires baseline data, the real upgrade chain and preservation checks. → **CG-4.1**

## 27. NR-6 — database integration suites

**`NV`.** Only the four token/revocation suites plus `tsc`/`eslint` were executed this phase (§10). The DB-backed integration harness was not run, so it is not claimed. → **CG-4.2**

## 28. NR-7 — commercial document E2E

**`NV`.** The public pricing surface remains `503 PRICING_DISABLED` by design; `Admin → Test Catalog → Estimate → Document → Issue → PDF → MinIO → Hash` was **not** executed, and no arbitrary DB inserts were used to fake a business process. → **CG-4.3**

## 29. API full-suite timeout disposition

**`NV` for the full run this phase.** 8.6.3 measured 5,581 tests with one 5,000 ms full-run timeout that passed in isolation (52 ms); that was load-induced, not a product defect. This phase ran only the focused suites (§10) and did **not** re-run the full suite, so it is **not** reported as a full successful run. Classification carried forward: **FLAKY/INFRASTRUCTURE_LIMITATION, unconfirmed**. → **CG-4.4**

## 30. Secret scan status

**`VERIFIED — WITH FINDINGS`.** `gitleaks v8.28.0` (obtained from Docker Hub, which now resolves) over **all git history**, `--redact`:

```
TOTAL_FINDINGS = 67     (a1552fb, 09fd257, 2afe5fa, 1f04bef)
private-key         .tmp-w4f-keyset.json, .tmp-w4f-campaign.env
generic-api-key     .tmp-w4f-campaign.env, apps/web/qa-w3-close.js,
                    apps/web/src/components/hr/__tests__/HrEmployeesView.spec.tsx
```
`LOCAL` — `.tmp-864/gitleaks-history.log` (values redacted).

**Material:** real **private-key material is in git history**. The leaked `.tmp-w4f-keyset.json` kid is `rsa-2026-10-30-…`-prefixed **differently** from the live signing kid in `secrets/JWT_ACTIVE_KEY_ID` (`rsa-2026-10-30-c9e52f`), so the leaked key is **not obviously the current signing key** — but it must be treated as **compromised**. Those files are **not tracked now**; history retains them. Also note the scan's own limit: **image layers were not scanned** (requires `docker export` of 3 GB trees) — recorded as `NV`. → **CG-4.5 (security incident / rotation decision, `APPROVAL`)**

## 31. Public pricing restriction

**Preserved.** R-2 remains a **commercial** decision, distinct from C-2 (registration/legal). Public numeric pricing stays disabled; no fabricated prices, discounts, taxes or currencies; no TEST_ONLY catalogue created; `503 PRICING_DISABLED` behaviour unchanged. `SRC` + `APPROVAL`

## 32. Registration / legal restriction

**Preserved.** No `/terms` or `/privacy` invented or advertised; registration consent does not imply acceptance of unpublished documents; the sitemap lists only existing public paths; public registration remains restricted pending approved legal content (C-2). `SRC` + `APPROVAL`

## 33. Security invariants

| Invariant | Result | Level |
|---|---|---|
| API / Web non-root | `uid=1000(node) gid=1000(node)` each | `DOCKER` |
| `no-new-privileges` + `cap_drop: ALL` | retained by base compose | `SRC` |
| All host ports loopback | `NON_LOOPBACK_BINDINGS=0` | `STAGING` |
| DB/Redis/MinIO not public | loopback-only, project network | `STAGING` |
| No production network/volume/credential | none referenced | `STAGING` |
| `X-Content-Type-Options` | `nosniff` | `EDGE` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | `EDGE` |
| `Content-Security-Policy` | `default-src 'self'; frame-ancestors 'none'; object-src 'none'; …` | `EDGE` |
| `X-Frame-Options` | `DENY` | `EDGE` |
| `Permissions-Policy` | `geolocation=(), microphone=(), camera=(), payment=(), usb=()` | `EDGE` |
| `Strict-Transport-Security` | **ABSENT** — correct for an HTTP-only staging edge | `EDGE` |
| Chromium present | yes; Persian PDF/ToUnicode **not exercised** | `DOCKER`/`NV` |
| `--no-sandbox` | documented in base compose; **not added by this phase** | `SRC` |

## 34. Cleanup and retained resources

Removed: temporary diagnostic container `aria864-api-rt`; credential artefacts (`admin_pass.txt`, `ai_key.txt`, throwaway SQL); no token or password file remains; no background gate jobs running.

Retained for Phase 8.7 acceptance: project `aria864` (9 containers, `aria864_*` volumes, nine databases), images `aria864-api:rc2` + `aria864-web:rc1`, evidence in `.tmp-864`.

Untouched: `aria85-*`, `aria-erp-*` (production-shaped), `ariya-dev-*`, `aria862-e2e-postgres`, `aria863_core_fresh`/`aria863_hr_fresh`/`c1861_fresh*`/`c1862_fresh`, all `aria85`/`aria86` images, the `ariya-web` PM2 process, and `E:\aria863-rc` (to be deleted before 8.7).

## 35. Inherited blocker register

| ID | Severity | Status |
|---|---|---|
| **NR-8** protected GET 401 | Critical | **CLOSED** — fixed `36376af`, 200 `EDGE` |
| **NR-3** images + staging boot | Critical | **CLOSED** — digests, healthy stack, `EDGE` verified |
| **NR-4** `operator_file` credential | High | **OPEN — reproduced** (valid bcrypt/verified row, login 401); workaround = recovery flow |
| **NR-2** upgrade path | High | **OPEN** `NV` |
| **NR-6** DB integration | High | **OPEN** `NV` |
| **NR-7** commercial doc E2E | Medium | **OPEN** `NV` |
| **NR-5** API full-suite timeout | Low | Carried; unconfirmed this phase |
| **NR-9** stale `E2E_PG_EXPECTED_SYSTEM_ID` | Low | Unchanged |
| **Secret scan** | **High** | Scanner runs; **67 historical findings incl. private keys** |
| **NR-10** permission-denial probe | Low | New — `SRC` only (§12) |
| **NR-1** host `npm ci` defect | — | Unchanged; Docker safeguard re-verified (§19) |
| **R-2 / C-2** | Business | Unchanged, `APPROVAL` |

## 36. Final acceptance matrix

| Condition | Result |
|---|---|
| **CG-1** Authenticated runtime acceptance | **CLOSED** |
| **CG-2** Networked image build & staging boot | **CLOSED** |
| Source provenance for both images | **PASS** (`36376af`) |
| Immutable IDs + digests recorded | **PASS** |
| Required runtime dependencies present | **PASS** |
| Upgrade path | **NOT VERIFIED** |
| DB integration suites | **NOT VERIFIED** |
| Commercial document E2E | **NOT VERIFIED** |
| API full suite | **NOT VERIFIED this phase** |
| Secret scanning | **DONE — findings open** |
| Public pricing disabled | **PASS** |
| Registration/legal restricted | **PASS** |
| No unresolved Critical/High technical blocker | **NO** — NR-4 (High) + leaked key material (High) |

## 37. Reproduction commands

```powershell
cd E:\Ariya-Dev
git rev-parse HEAD                                              # 36376af
git diff --name-only 7cd71a4 HEAD | ? { $_ -notmatch '^docs/' } # empty

docker build -f infrastructure/docker/Dockerfile.backend -t aria864-api:rc2 .
docker build -f infrastructure/docker/Dockerfile.frontend `
  --build-arg NEXT_PUBLIC_API_URL=http://localhost:9090/api `
  --build-arg NEXT_PUBLIC_APP_URL=http://localhost:9090 -t aria864-web:rc1 .
docker inspect aria864-api:rc2 --format '{{.Id}}'

# staging (env: NEXT_PUBLIC_* + AI_CONFIG_ENCRYPTION_KEY)
docker compose -f docker-compose.yml -f .tmp-864/compose.override.yml -p aria864 config --format json
docker compose -f docker-compose.yml -f .tmp-864/compose.override.yml -p aria864 up -d postgres redis rabbitmq minio mailpit
docker run --rm --network aria864_aria-network -v E:\Ariya-Dev\.tmp-864:/m:ro `
  -e CORE_DATABASE_URL=... aria864-api:rc2 sh /m/migrate-run.sh

cd apps\api
node ..\..\node_modules\jest\bin\jest.js --runTestsByPath src/auth/principal-revocation.service.spec.ts
node ..\..\node_modules\typescript\bin\tsc --noEmit -p tsconfig.json

docker run --rm -v E:\Ariya-Dev:/repo zricethezav/gitleaks:v8.28.0 `
  detect --source /repo --log-opts=--all --redact -v
```

## 38. Final decision

# CONDITIONAL GO

Both mandatory conditions are closed **on evidence, not assertion**: the protected GET is **200** where it was 401, the root cause is **proven** (source + runtime log + database), the fix **preserves every authentication and authorization control**, both images are **built from an identified commit** with **immutable IDs and digests**, and an **independent staging project boots healthy** with a **real administrator performing real administrative operations through the edge**.

It is **not** GO, because two High items remain open and one is a security exposure — **private key material sits in git history**, and the **`operator_file` bootstrap credential still does not authenticate**. Neither is waived.

### Binding conditions

| ID | Condition | Closing evidence | Restriction until closed |
|---|---|---|---|
| **CG-4.1** | NR-4 — `operator_file` credential authenticates | login 200 with the bootstrapped credential, no recovery detour | bootstrap not declared usable; recovery flow remains the documented path |
| **CG-4.2** | Rotation decision for keys in history (`.tmp-w4f-keyset.json`, `.tmp-w4f-campaign.env`) | written rotation/purge decision; keys rotated | treat those keys as compromised — **`APPROVAL`** |
| **CG-4.3** | NR-2 upgrade path | baseline + data + upgrade chain + preservation | upgrades unsupported in writing |
| **CG-4.4** | NR-6 DB integration suites | suite summaries recorded | DB-layer claims stay `NV` |
| **CG-4.5** | NR-7 commercial document E2E | `503 PRICING_DISABLED` preserved; TEST_ONLY lifecycle | commercial documents stay `NV`; pricing stays disabled |
| **CG-4.6** | API full suite + timeout adjudication | full run with per-suite timings | not reported as green |
| **CG-4.7** | R-2 / C-2 | approved commercial + legal content | pricing disabled, registration restricted |

### The 21 required answers

1. **Protected GET 200?** **Yes** — four permission-gated endpoints `EDGE`.
2. **Root cause of the 401 proven?** **Yes** — deny-set recorded the post-increment version; `6 <= 6`.
3. **Fix preserved security?** **Yes** — no guard/algorithm/key/claim rule altered; `isRevoked` untouched.
4. **Unauthorized/cross-tenant still rejected?** **Yes** — 401/401/401 `EDGE`; cross-tenant `SRC`+`DB`.
5. **Both images from the identified revision?** **Yes** — `36376af`.
6. **IDs and digests recorded?** **Yes** (§18).
7. **Required runtime dependencies present?** **Yes** — verified inside the image (§19).
8. **Independent staging boots?** **Yes** — project `aria864`.
9. **All services healthy?** **Yes** — eight services + `READY_EDGE=200`.
10. **Bootstrap works in the new container?** **Yes** — exit 0, audit row, 75 permissions.
11. **Administrator login through staging?** **Yes** — `LOGIN_EDGE=200`, trace `4e549042…`.
12. **Protected administrative operation through staging?** **Yes** — 200 ×4.
13. **Upgrade path verified?** **No** — `NV`.
14. **DB integration suites verified?** **No** — `NV`.
15. **API timeout explained?** **Partially** — previously load-induced; not re-run this phase.
16. **Secret scanning complete?** **Source + history yes** (with findings); **image layers no**.
17. **Commercial-document E2E verified?** **No** — `NV`.
18. **Public pricing safely disabled?** **Yes**.
19. **Public registration safely restricted?** **Yes**.
20. **All inherited findings accounted for?** **Yes** (§35) — none silently resolved.
21. **Technically ready for Phase 8.7?** **Conditionally** — CG-1 and CG-2 are closed, so the release chain is proven end to end; **CG-4.1 and CG-4.2 must close first**, the remainder may proceed in parallel under their restrictions.

**Phase 8.7 was not started. Nothing was deployed to production. No live stack was touched.**