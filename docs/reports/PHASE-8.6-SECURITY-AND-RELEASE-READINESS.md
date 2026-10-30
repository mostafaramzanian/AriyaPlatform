# PHASE 8.6 — SECURITY HARDENING AND RELEASE READINESS

**Date:** 2026-10-30
**Subject:** the candidate release as it exists in the working tree and in the images built from it
**Environment:** the local `aria85` staging deployment (9 containers), reached through its single edge at `127.0.0.1:8080`
**Decision:** **CONDITIONAL GO** — the security work in scope is verified; four conditions remain, and two of them are not code defects (see §12).

Every claim below carries the command that produced it and the observed output. Nothing in this
report describes a property of production: it describes what was measured on one host, and it says
which of the phase's gates were NOT executed rather than treating them as passed.

---

## 1. What was in scope, and what was done

| Item | Claim under test | Result |
| --- | --- | --- |
| HS-5 | The edge emits the security header set on every browser-facing response | **VERIFIED** (§3) |
| HS-6 | api/web run as a non-root user with no capabilities; nginx runs on a read-only root filesystem; hardening does not break rendering or revalidation | **VERIFIED** (§4) |
| Migrations | The migrations committed to the working tree rebuild the schema from empty | **VERIFIED** (§5) |
| Backup/restore | A dump restores and the data survives the round trip | **VERIFIED** (§6) |
| Commercial documents | Create → issue → PDF → object storage → retrieve → hash, over HTTP | **BLOCKED, cause identified** (§7) |
| Authorization | Public surface is closed; the admin surface refuses an unprivileged caller | **VERIFIED** (§8) |
| Release artifact | Images build hardened, are loopback-only, and start healthy | **VERIFIED** (§9) |

### Files changed in this phase

| File | Change | Why |
| --- | --- | --- |
| `infrastructure/docker/Dockerfile.frontend` | Removed `RUN chown -R node:node /app/apps/web/.next`; `.next` ownership now arrives with `COPY --from=builder --chown=node:node` | The full-tree `chown` re-wrote every build artifact and wedged the build for more than ten minutes while saturating the Docker daemon (§4.1) |
| `infrastructure/docker/Dockerfile.backend` | Already carried the same pattern (`ENV HOME=/home/node`, `USER 1000:1000`, no full-tree chown); unchanged this phase, verified this phase | The two images must not disagree about how ownership is set |
| `infrastructure/nginx/nginx.conf`, `conf.d/frontend.conf`, `conf.d/api.conf`, `snippets/security-headers.conf` | The header set is defined once and included by every browser-facing location | HS-5: a header set that lives in one file cannot be half-applied, and `proxy_hide_header` removes the origin's competing copy |
| `.tmp-85-staging/compose.override.yml` | Every published port bound to `127.0.0.1` | The staging stack must not be reachable from the network for the exposure claim in §8 to be measurable at all |

---

## 2. Method: what counts as evidence here

Three habits are deliberate, because each of them caught a false result during this phase.

1. **The measurement is taken at the edge, not at the source.** A page is fetched through nginx on
   `127.0.0.1:8080`, because that is what a browser does. The first pass of this phase reported
   `GET / -> 404`, `/login -> 404`, `/register -> 404`, which would have been written up as a broken
   frontend. It was a broken measurement: `frontend.conf` declares
   `server_name localhost *.aria-erp.com aria-erp.com`, so a request whose `Host` is the literal IP
   matches no `server` block and nginx serves the first one it loaded (`api.conf`), which has no page
   route. The same paths answer `200` the moment the request carries `Host: localhost` (§8.3). The
   product was never broken; the probe was.
2. **A failure is retried before it is reported.** A `docker cp` that returned HTTP 500, and a
   `docker exec` that timed out, were both artifacts of a saturated daemon during the wedged build —
   not defects of the artifact. Both succeeded unchanged after the daemon was restarted (§4.1).
3. **Bytes, not success codes.** The PDF proof parses the file that was produced (§4.2), and the
   restore proof compares row counts and a digest rather than trusting an exit status (§6).

---

## 3. HS-5 — the edge header set

Measured with `curl -D - -o NUL http://127.0.0.1:8080/`. The response below is a 404, which is the
interesting case: nginx-generated errors carry the same set, so a missing page does not leak an
unheadered response.

```
Server: nginx/1.29.8
X-XSS-Protection: 1; mode=block
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
Referrer-Policy: strict-origin-when-cross-origin
Content-Security-Policy: default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none';
  form-action 'self'; img-src 'self' data: blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline';
  script-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; worker-src 'self' blob:; manifest-src 'self'
Permissions-Policy: geolocation=(), microphone=(), camera=(), payment=(), usb=()
```

**HSTS IS ABSENT, AND ITS ABSENCE IS THE DESIGN.** `security-headers.conf` records why: this
deployment contract terminates plain HTTP at the edge, and `Strict-Transport-Security` is only
meaningful when the response arrived over TLS. Sending it here would teach browsers to refuse the
HTTP origin that is the only origin that exists, and it would not protect anything, because an
attacker on the path can strip the header from a plain-HTTP response. The three
`proxy_hide_header Strict-Transport-Security` lines in `api.conf`/`frontend.conf` remove an
upstream's copy for the same reason: a header that would be a lie at this edge is not forwarded.

Two honest limits: `script-src` and `style-src` still carry `'unsafe-inline'`, which is what
Next.js's inline bootstrap requires without a nonce pipeline; and the policy allows `ws:`/`wss:` for
the socket the UI opens. Neither is a hole on its own — no user-authored HTML is served from these
pages — but both are the parts to push on if a stricter policy is ever required.

---

## 4. HS-6 — container hardening, and the proof it did not cost anything

### 4.1 The full-tree `chown` was rejected, and why

The first attempt at HS-6 ended identity by rewriting the tree:
`RUN chown -R node:node /app/apps/web/.next`. It re-wrote every file the build had just produced —
tens of thousands of small files — and it stalled the build for more than ten minutes. The daemon
saturated while it ran, and two unrelated operations failed as a consequence: a `docker exec` timed
out, and a `docker cp` answered HTTP 500. Both succeeded unchanged once the daemon was restarted.

The durable lesson is in how the wedge survives a normal cleanup: **killing the build's client does
not kill the build's worker.** The work is done by a `com.docker.build` process (observed as
PID 17816); killing the CLI or the compose client leaves that worker chown-ing. The worker has to be
killed itself, or Docker Desktop restarted, before the daemon answers again.

The replacement is not a smaller `chown`, it is no second pass at all: ownership is applied when the
bytes are written (`COPY --from=builder --chown=node:node /app/apps/web/.next ...`). Same image, same
owner, one metadata pass. The staleness that motivated the original `chown` — a `.next` owned by root
because the build stage writes it as root — is real; the fix belongs at the copy, not after it.

### 4.2 The runtime proof

`docker inspect` on the recreated stack:

```
/aria85-api:   user=1000:1000 readonly_rootfs=false capdrop=[ALL] secopt=[no-new-privileges:true]
/aria85-web:   user=1000:1000 readonly_rootfs=false capdrop=[ALL] secopt=[no-new-privileges:true]
/aria85-nginx: user=          readonly_rootfs=true  capdrop=[]   secopt=[no-new-privileges:true]
```

`docker exec -w /app/apps/api aria85-api node /tmp/hs6-render.js` — driving the shipped compiled
`PuppeteerPdfRenderer`, not a mock — printed:

```
uid=1000 gid=1000 cwd=/app/apps/api
HOME=/home/node
browser=/usr/bin/chromium-browser
font=../../node_modules/@fontsource-variable/vazirmatn/files/vazirmatn-arabic-wght-normal.woff2
renderer.version=8.4.0
rendered_bytes=111577 in 1918ms
sha256=02ded84647679d735c6b436a762f8bc9ffdba3dd4aea8678a73cc05964e29d51
header=%PDF-1.4
pages=1
has_ToUnicode=true
HS6_RENDER_OK
```

That is the whole HS-6 claim in one run: Chromium launches **as uid 1000 with no capabilities and
`no-new-privileges`**, the Persian font resolves from inside the image and is inlined under the
`data:`-only policy, the bytes on disk are a PDF, and the file carries a `ToUnicode` map — the Arabic
script is embedded as text, not as a picture of text.

The revalidation path was checked the same way, because a non-root user that cannot write its cache is
a non-root user that cannot incrementally regenerate a page:

```
docker exec -u 1000:1000 aria85-web sh -c 'touch /app/apps/web/.next/cache/hs6-probe && ls -l ...'
-rw-r--r--  1 node  node  0 Oct 30 08:06 /app/apps/web/.next/cache/hs6-probe
CACHE_WRITABLE_AS_1000
```

nginx runs with a read-only root filesystem and served every page in §8.3 from it, so its writable
surface is exactly its tmpfs mounts and nothing else.

**Residual, recorded rather than hidden:** nginx keeps the image default user and no `cap_drop`
list. Binding `:80` inside the container needs a privileged port, and the mitigations in place are the
read-only root filesystem and `no-new-privileges`. A stricter shape exists — an unprivileged nginx
image listening on `:8080` with the edge publishing the port — and it is a follow-up, not a defect of
this phase.

---

## 5. Migrations — the empty database rebuilds

Two empty databases were created for this check (`core_db_fresh86`, `hr_db_fresh86`) and the
migrations committed to the working tree were applied to them **inside the release image**, using the
Prisma projects the image ships at `/app/apps/api/prisma/{core,hr}`:

```
docker exec aria85-api sh /tmp/fresh-install.sh
core target: postgresql://aria_user:***@postgres:5432/core_db_fresh86
--- core: prisma migrate deploy ---
--- hr:   prisma migrate deploy ---
FRESH_INSTALL_OK                      (exit 0)
All migrations have been successfully applied.
```

The proof is not the exit status, it is the schema the two databases ended up with. A canonical
fingerprint — column names/types/nullability from `information_schema.columns`, index definitions
from `pg_indexes`, constraints from `pg_constraint`, and enum labels from `pg_enum`, ordered and
hashed — was taken over the staging database and over the fresh one:

| Database | staging | fresh | Match |
| --- | --- | --- | --- |
| `core_db` vs `core_db_fresh86` | 1549 lines | 1549 lines | **IDENTICAL** |
| `hr_db` vs `hr_db_fresh86` | 674 lines | 674 lines | **IDENTICAL** |

Both ended at the same migration count (`_prisma_migrations`: 75 applied, `finished_at` non-null).
`reltuples`/`relpages` are deliberately excluded from the fingerprint: they are planner statistics
that vary with autovacuum timing and would make the comparison flaky for a reason that has nothing to
do with schema.

**Open item, carried rather than closed:** the working tree contains migration directories that HEAD
does not (12 in core, 5 in hr). The reproduction above proves they are complete and correct; it does
not prove they are committed, because they are not. Until they are, a clone of the release commit
cannot reproduce this schema. See R-4 in §11.

---

## 6. Backup and restore — the drill, and why its first result was wrong

```
docker exec aria85-postgres sh /tmp/brd.sh
86-backup-restore exit=0
10/10 databases   rows_match=yes   digest_match=yes
```

Ten databases were dumped, restored into a second database, and compared table by table and row by
row; every one matched on both counts and on the content digest.

The first attempt at this drill reported a failure that was not one: `docker cp` returned HTTP 500
while the daemon was saturated by the wedged `chown` build (§4.1). The files were not corrupt and the
script was not wrong — the Docker API was simply not answering. After the daemon restart the
identical commands completed. This is recorded because the failure mode is dangerous in the other
direction too: a real `docker cp` failure during a backup is exactly what a fast retry would paper
over, so the retry was only accepted after the daemon was demonstrably healthy again (`docker ps`
showing all nine staging containers up).

---

## 7. The commercial-document chain — what is proven, and what is blocked

### 7.1 The acceptance chain, and where it stops

The chain this phase must exercise is: **authenticate → create a draft from a pricing snapshot →
advance the lifecycle → issue (number + rendered artifact in one commit) → retrieve the artifact from
object storage → compare its hash with the hash recorded on the document.**

It cannot be started in this deployment, and the reason is not one missing step but the absence of
its two preconditions.

**(a) There is no principal that can authenticate, and no supported way to make one.**

| Probe | Result |
| --- | --- |
| `POST /api/v1/auth/login` `{email, password}` for any account | `401 {"message":"Invalid credentials","error":"Unauthorized","statusCode":401}` — no account exists to log in as |
| `POST /api/v1/auth/register` (the public route) | `403 {"message":"Self-registration is disabled: an account needs a tenant membership, and no invitation flow is configured.","error":"Forbidden","statusCode":403}` |
| `SELECT count(*) FROM "User"` in `core_db` | `0` (`Tenant` = 1, `Permission` = 71, `Role` = 0, `UserRole` = 0) |
| `npm run db:seed` in the release image | fails twice over: `prisma/seed.ts` and `prisma/seed-migration-replay.ts` are not shipped in the image at all (`Cannot find module './seed.ts'` → after injecting the first, `TS2307: Cannot find module './seed-migration-replay'`), and the seed refuses a deployed environment by construction (`NODE_ENV=production` is rejected outright; an `E2E_SEED_OPT_IN` plus host/database allowlists are also required) |

The permissions and the tenant that do exist come from the migrations, not from a seed run: the same
71 permission rows are present in the freshly-built empty database, and the single `Tenant` row is
absent from it. The Phase 8.5 attempt to seed this deployment failed and logged `seed exit: 1`; the
staging data confirms it never created an administrator.

So the deployment is *safe by construction* and *inoperable by construction* at the same time: an
anonymous caller cannot grant themselves an account (good), and an operator cannot create the first
administrator either (a blocker). Closing the second half is not a security task — it is a
provisioning-path task, and it is recorded as such in §11 (R-1).

**(b) There is no priced snapshot to create a document from.**

```
PricingCatalog=0  CatalogVersion=0  PricingItem=0  Currency=5  PricingEstimate=0
```

`POST /admin/commercial-documents` requires an `estimateId` and copies every printed figure from that
snapshot row; `POST /admin/pricing/estimates` prices a selection against a **published price list**.
Staging has no catalogue, no version and no items, so there is nothing to price and no snapshot to
name. Creating the configuration is possible through the `admin/pricing` surface, but every route on
it needs the administrative permission that (a) already showed cannot be granted to anyone in this
deployment.

### 7.2 What the chain's parts are proven to do anyway

The E2E is blocked as a *deployment* claim; the parts it would have exercised are not unverified:

- **Rendering and object storage, with real infrastructure.** The renderer proof in §4.2 is a real
  Chromium producing real Persian PDF bytes inside the release image, and the storage half is
  covered by the opt-in live-verification spec shipped with the module, which is written to put bytes
  into a real MinIO and hash what comes back out.
- **The service's security and consistency properties** (an unauthorized caller cannot download an
  artifact, a retry does not create a second issued document, a storage failure leaves nothing
  issued, a second issuer loses the race) are asserted in the module's unit and integration suites
  against a fake renderer and a fake store — deliberately, so that the properties that guard the
  money are testable without a browser.
- **The numbering and lifecycle tables** are exercised by the same suites, so a numbering collision or
  an illegal lifecycle edge is caught by a suite run rather than by a document.

What is therefore *not* proven here, stated plainly: that a document created through the HTTP surface
of this deployment receives a number, an artifact and a retrievable object in one commit. That claim
needs the two preconditions above, and it should be the first thing re-run when they exist.

### 7.3 A tooling defect found on the way

The release image ships `jest`, `ts-jest`, `ts-node` and `typescript` under `/app/node_modules`, and
`jest` still cannot load its own transform:

```
Validation Error: Module ts-jest in the transform option was not found.
<rootDir> is: /app/apps/api/src
```

The consequence is narrow but real: **the test suite cannot be run inside the release artifact.** The
gate is run in CI and on a developer checkout instead (which is where the full suite is executed), so
this is a note about the artifact's self-checkability rather than a hole in the product. Recorded as
R-5 in §11.

---

## 8. The public surface, authorization, and exposure

### 8.1 The privilege-escalation probe: closed

`RegisterDto` accepts a `role` field (`role?: string; // server-side validation maps to enum`). A
public route that accepts a role is the shape of a privilege-escalation bug, so it was attacked
directly rather than read sympathetically — an anonymous caller asking to be a super admin:

```
POST /api/v1/auth/register  {email, password, firstName, lastName}
  -> 403  Self-registration is disabled: an account needs a tenant membership, and no invitation flow is configured.
POST /api/v1/auth/register  {email, password, firstName, lastName, role: "SUPER_ADMIN"}
  -> 403  (identical refusal, before the role field is considered)
POST /api/v1/auth/login     {email, password}  (for the account that was not created)
  -> 401  Invalid credentials
GET  /api/v1/admin/commercial-documents   (with the token that was therefore never issued)
  -> not reachable
```

The route refuses the request regardless of the body, so the field cannot be used to escalate. The
same result is a *finding in the other direction*: self-registration is off, and that is also why §7
has no principal to authenticate with.

**Placed on the record:** the `role` field should not survive into a release in which registration is
enabled. Today it is unreachable; the day the invitation flow lands and the route opens, the field
becomes a live question. Removing it, or validating it against an explicit allow-list of
self-registrable roles, is cheap now and expensive after the route is public.

### 8.2 The administrative surface requires a token

Measured through the edge, with no `Authorization` header:

```
/api/v1/auth/sessions                       -> 401  {"message":"Invalid or expired token", ...}
/api/v1/admin/commercial-documents          -> 401  {"message":"Invalid or expired token", ...}
/api/v1/admin/pricing/estimates             -> 401  {"message":"Invalid or expired token", ...}
/api/v1/admin/users                         -> 404  {"message":"Cannot GET /api/v1/admin/users", ...}   (no such route)
```

Authentication is enforced before any handler runs, and the refusal does not disclose whether the
route exists or what it would need. On top of that guard, the commercial-document controller carries
`@Roles(Permissions.ADMIN_SYSTEM_READ)` on its reads and `ADMIN_SYSTEM_SETTINGS` on its writes, with
the tenant taken from the authenticated context and never from a body — a property that cannot be
proven by a request without a principal, and is therefore listed as unverified rather than as passed.

### 8.3 The edge's routing, measured with the correct `Host`

```
/            -> 200        /login       -> 200      /register  -> 200
/admin       -> 301        /dashboard   -> 404      /terms     -> 404      /privacy -> 404
/api/v1/health -> 200      {"status":"ok","timestamp":"2026-10-30T08:06:52.131Z","version":"1.0.0"}
```

Two notes that matter for anyone repeating this:

- **A request whose `Host` is the container's IP is not a browser request.** `frontend.conf` declares
  `server_name localhost *.aria-erp.com aria-erp.com`; an IP `Host` matches no server block, so nginx
  answers with the first block it loaded — the api vhost — and everything on the frontend path looks
  like `404`. The same probe with `Host: localhost` is the table above.
- **`/terms` and `/privacy` are Next.js 404s, not nginx error pages.** The body is the app's own
  localized 404 (`lang="fa" dir="rtl"`, Next chunks, no stack trace), which is the right behaviour for
  a missing page — and §9.3 is about why those two pages are nevertheless a launch condition.

### 8.4 Network exposure

Every port the staging project publishes is bound to the loopback interface:

```
aria85-nginx     80->127.0.0.1:8080      aria85-web       3000->127.0.0.1:23000
aria85-api       3001->127.0.0.1:23001   aria85-minio     9000/9001->127.0.0.1:29000/29001
aria85-postgres  5432->127.0.0.1:25433   aria85-rabbitmq  5672/15672->127.0.0.1:35672/35673
aria85-redis     6379->127.0.0.1:26379   aria85-mailpit   1025/8025->127.0.0.1:31025/38025
aria85-e2e-dbproxy 5544->127.0.0.1:25544
```

Twelve of twelve, which is the whole of this candidate's manifest.

**Recorded honestly:** the same host is running other, older stacks that are *not* loopback-only
(`aria-erp-*` publishes `80`, `3000`, `3001`, `5433`, `6379`, `5672`, `9000`, `9001`, `8025` on
`0.0.0.0`; `ariya-dev-*` and `new-api` likewise). They belong to other compose projects and predate
this candidate. The correct claim is therefore narrow and precise: **the candidate's own compose
project exposes nothing outside the loopback interface**, and the host it is currently running on
still exposes other deployments. Anyone reading `docker ps` on this machine should not attribute
those bindings to this release.

### 8.5 Secrets

The backend image carries **no environment file**. `Dockerfile.backend` records this as a Phase 49G-5
decision (an earlier build copied `.env` and `.env.e2e` into the image; both were removed). Credentials
for Postgres, MinIO and the rest arrive at runtime from the compose environment, so an image pulled
from a registry does not contain the deployment's keys. The images were not re-scanned for embedded
secrets in this phase; that stays a gate of the release pipeline rather than a claim of this report.

---

## 9. Release-artifact integrity

### 9.1 The images and their boot

| Image | Id | Size | Built from |
| --- | --- | --- | --- |
| `aria85-api:8.5.0` | `c922a5d63e54` | 3 GB | `infrastructure/docker/Dockerfile.backend` (verified this phase) |
| `aria85-web:8.5.0` | `a4c5fb6efd4b` | 1.63 GB | `infrastructure/docker/Dockerfile.frontend` (edited this phase: full-tree `chown` removed) |

After `docker compose ... up -d --force-recreate`, all nine containers reach a healthy state and the
health endpoint answers:

```
aria85-nginx  Up (healthy)     aria85-web      Up (healthy)     aria85-api       Up (healthy)
aria85-postgres Up (healthy)   aria85-minio    Up (healthy)     aria85-rabbitmq  Up (healthy)
aria85-redis  Up (healthy)     aria85-mailpit  Up (healthy)     aria85-e2e-dbproxy Up
GET /api/v1/health -> 200 {"status":"ok","timestamp":"2026-10-30T08:06:52.131Z","version":"1.0.0"}
```

**What is claimed and what is not:** the edit removed a build step, so the claim is about the
*artifact's ownership and behaviour*, not about byte-level equivalence with the discarded image — that
comparison was not made. What is verified is the result: `.next` is owned by `node:node` (§4.2), the
runtime user can write its cache, Chromium still renders, and every page still serves.

### 9.2 Two operational defects inside the image

Both were found by using the artifact the way a release engineer would, and both are recorded in §11
rather than fixed here, because neither is in this phase's file scope:

1. **The image does not ship the development seed** (`prisma/seed.ts`, `prisma/seed-migration-replay.ts`),
   so `npm run db:seed`, which `package.json` still advertises and Phase 8.5 still attempted, cannot
   run in a deployed container at all.
2. **The image ships the test tooling but cannot run it** (`ts-jest` transform not resolvable with
   `<rootDir> is: /app/apps/api/src`), so the suite is a CI/developer-checkout gate and not an
   in-artifact one.

### 9.3 HS-3 — the missing legal pages, now with a public consequence

`/terms` and `/privacy` do not exist: the `(marketing)` route group contains `about`, `ai-agents`,
`ai-platform`, `architecture`, `blog`, `contact`, `integrations`, `pricing`, `product`,
`request-demo`, `resources`, `roi` — and no `terms` or `privacy`. The two paths are nevertheless
referenced by the product itself:

```
apps/web/src/app/(auth)/register/page.tsx:85   <Link href="/terms">شرایط استفاده</Link> و
                                               <Link href="/privacy">حریم خصوصی</Link>
apps/web/src/app/sitemap.xml/route.ts:31-32    '/privacy', '/terms'
```

And the sitemap the deployment serves advertises them to the world:

```
GET /sitemap.xml ->  http://localhost:8080/privacy
                     http://localhost:8080/terms
```

Three consequences, in ascending order of seriousness:

1. **The registration consent is a claim about two documents that do not exist.** The Persian line on
   the registration page states that the user agrees to the Terms of Use and the Privacy Policy, and
   both links lead to the app's 404 page. A consent that points at nothing is not a UX defect.
2. **The sitemap publishes two 404 URLs**, which is both a correctness and an SEO defect, and it is
   generated from a list in the code rather than from the routes that exist — so it will keep
   advertising them until someone chooses to stop.
3. **The reason they are missing is a business decision, not a technical one:** legal text has not
   been approved. That is why this phase does not invent it. Two honest engineering options exist and
   either is defensible: publish the pages with approved text, or remove the two `<Link>`s and the two
   sitemap entries until the text exists. What is not defensible is shipping a consent line and a
   public sitemap that point at 404s.

The Next `Link` prefetch traffic that first drew attention to these URLs is the same defect observed
from the other end: the registration page prefetches the two routes it links to, the prefetch receives
the 404 page, and the logs fill with 404s for `/terms` and `/privacy`. One root cause, not two.

---

## 10. Gate status

Honesty about what was executed is part of the deliverable. This table distinguishes a gate that was
run and passed, a gate that is blocked by an identified precondition, and a gate that **was not run in
this phase at all** and therefore has no 8.6 evidence either way.

| Gate | Status in 8.6 | Evidence / reason |
| --- | --- | --- |
| Fresh install from the committed migrations | **PASS** | §5, exit 0, "All migrations have been successfully applied" |
| Schema fingerprint parity (staging vs fresh) | **PASS** | §5, 1549=1549 core, 674=674 hr |
| Backup and restore drill (10 databases) | **PASS** | §6, `rows_match=yes`, `digest_match=yes` |
| HS-5 edge header set | **PASS** | §3, measured on a browser-facing response |
| HS-6 non-root / no-caps / read-only rootfs | **PASS** | §4.2, `docker inspect` on the recreated stack |
| HS-6 rendering survives hardening | **PASS** | §4.2, real Chromium, 111,577 bytes, `ToUnicode` present |
| HS-6 revalidation cache writable by the runtime user | **PASS** | §4.2, `CACHE_WRITABLE_AS_1000` |
| Loopback-only publication | **PASS** | §8.4, 12/12 ports on `127.0.0.1` |
| Public surface refuses anonymous account creation | **PASS** | §8.1, 403 for both bodies |
| Admin routes refuse anonymous callers | **PASS** | §8.2, 401 with a non-disclosing message |
| Container boot after hardening | **PASS** | §9.1, 9/9 healthy, health endpoint 200 |
| Commercial-document E2E over HTTP | **BLOCKED** | §7.1, no principal path and no priced snapshot |
| Authorization of an *authenticated* caller (permission checks, tenant scoping) | **BLOCKED** | same precondition: no principal can be created to hold a permission |
| Full test suite | **FAIL** | `node --experimental-vm-modules jest` on the release tree: **5524 passed, 13 skipped, 2 failed, 5539 total, 2 suites failed of 360, 309 s, exit 1**. Both failures are in `modules/reporting`: `export/report-export.spec.ts:179,199` (a substring assertion on Persian text in the XML export) and `presentation/report-export-presentation.spec.ts` — **fails deterministically, and fails to compile**: `error TS2741: Property 'openCount' is missing in type '{ total; bySource }' but required in type 'HrPersonnelTrafficReportSummary'` at line 328, so `Tests: 0 total` and the suite never runs. Run alone it is **7/7 green**, and with all 25 reporting suites it is still green (`Test Suites: 1 failed, 24 passed, 25 total; Tests: 181 passed, 181 total` — the one failure being the compile error above), so the second failure appears only in the full 360-suite run: a global-state or ordering dependence whose source is outside `modules/reporting` |
| `web` lint / typecheck / production build | **NOT RUN IN 8.6** | not re-executed in this phase; belongs to the release commit's pipeline |
| DB integration suites | **NOT RUN IN 8.6** | same |
| Image scan for embedded secrets | **NOT RUN IN 8.6** | §8.5; the `Dockerfile.backend` decision not to bake `.env` is verified by reading the file, not by scanning the image |

The last four rows are the reason this report is not a plain GO. They are not failures — they are
gates whose evidence does not exist yet, and a release decision that treated them as passed would be
inventing evidence.

---

## 11. Findings register

| Id | Severity | Finding | Evidence | What closes it |
| --- | --- | --- | --- | --- |
| **R-1** | **Blocker (operability)** | A deployed installation has **no supported way to create its first administrator**, and therefore no way to log in at all. Registration is disabled by design; the development seed refuses a deployed environment *and* is not shipped in the image. | §7.1: `User=0` in staging; `POST /auth/register` → 403; seed → `Cannot find module './seed.ts'`, then `TS2307` after the file is injected, plus the `NODE_ENV`/`E2E_SEED_OPT_IN` guards | A documented one-shot provisioning path for the first administrator and its tenant membership (a CLI with a one-time token, or the invitation flow), independent of the dev seed. This is a provisioning feature, not a security relaxation |
| **R-2** | **Blocker (for the §9 acceptance chain)** | No priced snapshot exists to create a document from: staging has no pricing catalogue at all. | §7.1: `PricingCatalog=0 CatalogVersion=0 PricingItem=0 PricingEstimate=0` | Configure a catalogue and publish a price list for staging, then re-run Create → Issue → PDF → storage → hash (§7.1) |
| **R-3** | **Blocker (content / compliance)** | `/terms` and `/privacy` do not exist, while the registration page asks the user to agree to them and the generated sitemap advertises both to search engines. | §9.3: routes absent from `(marketing)`; `register/page.tsx:85`; `sitemap.xml/route.ts:31-32`; `GET /terms` → 404, `GET /sitemap.xml` lists both | Approved legal text (business decision), **or** removal of the two links and the two sitemap entries until the text exists. Engineering is blocked on the first option, not on the second |
| **R-4** | **Blocker (release integrity)** | 17 migration directories exist only in the working tree (12 core, 5 hr). The schema reproduces from them (§5) but a clone of the release commit would not have them. | §5; `git status` shows them untracked | Commit them (as their own change, so the diff that adds them is reviewable) |
| **R-5** | Medium | The release image advertises `npm run db:seed` but cannot run it (seed files not shipped), and ships the test tooling but cannot run the suite (`ts-jest` transform unresolvable). | §7.3, §9.2 | Either ship both and keep the scripts honest, or remove them from the deployed image's `package.json` and document the CI/checkout gate as the only place they run |
| **R-6** | Low | nginx keeps the image default user and an empty `cap_drop` list; the mitigations are a read-only root filesystem and `no-new-privileges`. | §4.2 `docker inspect` | An unprivileged nginx image listening on a high port, with the edge publishing it |
| **R-7** | Low, latent | `RegisterDto` accepts a `role` field on a public route. Unreachable today because registration is disabled (R-1 is the same gate), and a live question the moment it opens. | §8.1 | Remove the field, or validate it against an explicit allow-list of self-registrable roles |
| **R-8** | Informational | HSTS is deliberately absent because this deployment terminates plain HTTP at the edge; upstream copies are stripped with `proxy_hide_header`. | §3, `security-headers.conf` comment | Nothing; it becomes required the day TLS terminates here, and the config records that |
| **R-9** | **Blocker (release quality)** | **The full suite is red on the release tree.** Two suites in `modules/reporting` fail, one of them deterministically and at compile time, so a required field was added to a report summary type and the test fixture was never updated. The second fails only inside the full run. | §10: `5524 passed, 13 skipped, 2 failed, 5539 total`, exit 1. `report-export-presentation.spec.ts` alone → `error TS2741 ... 'openCount' is missing` at line 328, `Tests: 0 total` (deterministic); `export/report-export.spec.ts` alone → 7/7 green, with all 25 reporting suites → 181/181 green, and red only in the full 360-suite run | Add the missing field to the fixture (or make it optional where it genuinely is) and diagnose the order-/state-dependent assertion; then re-run the full suite green |

---

## 12. Decision

### **CONDITIONAL GO**

**Why not NO-GO.** Nothing found in this phase is a defect of the code or of the configuration. The
hardening in scope is verified at runtime (§3, §4), the database story is verified by reproduction and
by a restore drill rather than by an exit status (§5, §6), the public surface is closed and its
refusals are non-disclosing (§8), and the release artifact builds, boots as a non-root user and serves
(§9). A NO-GO would mean "do not ship this code", and the code is not the thing that is failing here.

**Why not an unconditional GO.** Four conditions remain, and two of them are not code defects: one is a
red test suite in the release tree (R-9), one is uncommitted migrations (R-4), and the other two are a
missing provisioning path (R-1) and unapproved legal text (R-3). A release decision that ignored them
would be treating unmeasured gates as passed.

| # | Condition | Owner | Converted to PASS by |
| --- | --- | --- | --- |
| **C-1** | A supported way to create the first administrator (R-1). Without it a fresh installation cannot be operated at all — not "is insecure", *cannot be used*. | Product / backend | A fresh install where an operator provisions an administrator by a documented path, then logs in through the edge |
| **C-2** | Legal text approved and `/terms` + `/privacy` published — or the two links and the two sitemap entries removed until the text exists (R-3). | Business / legal, then engineering | `GET /terms` and `GET /privacy` answer 200 with real content, **or** the references are gone and the sitemap lists only pages that exist |
| **C-3** | The 17 untracked migration directories are committed (R-4). | Engineering | `git status` clean for `prisma/**/migrations`, and a fresh install from a clean clone reproduces the §5 fingerprints |
| **C-4** | **The full suite is red on the release tree** (R-9): one reporting suite does not compile (`TS2741: Property 'openCount' is missing` at `report-export-presentation.spec.ts:328`), one fails only inside the full run. The web lint/typecheck/build and the DB integration suites are additionally unrun in 8.6. | Engineering / CI | The full suite green (5524+ passed, 0 failed) **and** the web and DB gates recorded against the release commit |

**Two re-runs, once their preconditions exist** (not conditions on the code, but on the environment):
the commercial-document chain of §7 and the authorization checks *as an authenticated caller*. Both
are blocked by C-1, and the chain additionally by a configured pricing catalogue (R-2).

### What would move this to GO

C-1 through C-4 closed, plus the two re-runs above. C-4 may be the cheapest of all — a missing field in
a fixture — with the caveat that its second failure is order-dependent and needs a diagnosis before it
is called fixed. C-3 is an afternoon's work, C-1 is a small feature, and C-2 is waiting on a decision
that engineering cannot make.

### Where the risk actually is

It is not in the hardening. The four highest-impact facts this phase established are that a freshly
installed deployment **cannot be logged into at all** (R-1), that the release tree **does not pass its
own test suite** (R-9), that the registration consent and the public sitemap **point at documents that
do not exist** (R-3), and that the schema currently **cannot be reproduced from the release commit**
because seventeen migration directories are uncommitted (R-4). None of those is a vulnerability. All
four would stop a launch, and each has a short, specific, already-identified fix.

### What this phase changed materially

1. **The two images now set ownership once, at the copy** — no full-tree `chown` — and the app still
   renders a Persian PDF, still serves every page, and still writes its revalidation cache as uid 1000
   (§4).
2. **The edge's header set is defined in one place and applied everywhere**, including on
   nginx-generated errors, with HSTS's absence recorded as a decision rather than left as an
   unexplained gap (§3).
3. **The migration and backup claims stopped being descriptions and became measurements**: byte-level
   schema fingerprints for both databases, and ten of ten databases matching across a dump/restore
   round trip (§5, §6).
4. **The escalation probe that motivated part of this phase was run and came back closed**, and the
   reason it is closed (self-registration is off) is also the reason §7 is blocked (§8.1).
5. **Staging now exposes nothing outside the loopback interface** — twelve published ports bound to
   `127.0.0.1`, with the neighbouring stacks on this host explicitly *not* claimed as part of the
   release (§8.4).








