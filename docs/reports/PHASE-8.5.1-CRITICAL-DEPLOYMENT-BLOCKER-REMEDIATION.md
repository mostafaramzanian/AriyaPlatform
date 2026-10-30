# PHASE 8.5.1 — CRITICAL DEPLOYMENT BLOCKER REMEDIATION

**Source of the findings:** `docs/reports/PHASE-8.5-INTEGRATED-WEBSITE-VALIDATION.md`
**Scope:** close the two High blockers that phase measured (HS-1, HS-4), settle HS-2/HS-7/HS-3, and
re-prove the affected paths on the same isolated `aria85` staging stack.
**Explicitly out of scope:** Phase 8.6 security hardening (HS-5 headers, HS-6 published ports and root
users). No production action of any kind was taken. Nothing was deployed.

**Every claim below carries one of these labels**, and a claim with no label is a mistake:

| Label | Means |
| --- | --- |
| *Verified locally* | observed on this host's working tree or docker CLI |
| *Verified inside Docker* | observed inside a container built from this repository |
| *Verified in staging through Nginx* | an HTTP request crossed the edge (`http://localhost:8080` → nginx → service) |
| *Verified against a database* | observed in a PostgreSQL catalog or table on the `aria85` stack |
| *Not verified* | not established, stated so rather than implied |
| *Requires production approval* | a judgement or action that is not mine to make |

---

## 1. Executive summary

**HS-1 is closed and proven on both paths.** The `hr_db` migration chain had never completed, in any
environment, because `20261025170000_leave_attachment` re-declared a unique key that an earlier
migration had already created under the same name. The statement was removed after proving the two
objects equivalent attribute-for-attribute; the alternative (dropping the existing index) was rejected
by measurement, not taste. The chain now applies from empty (18/18) and applies over the
existing-index database that staging actually had.

**HS-4 is closed and proven through the edge.** Public form submission failed at three independent
layers, not one. All three were fixed, and the four website endpoints now work end-to-end through
nginx: **23/23 acceptance checks pass**, and the rows they create are in `core_db."Lead"` — with the
honeypot and the invalid submissions provably storing nothing.

**One thing this phase found that Phase 8.5 could not:** the migration is *in the image*. Fixing the
file on disk changed nothing until the api image was rebuilt, and the first re-run after the fix
failed with the identical error for exactly that reason. That is a property of the artefact under
test, and the next person to "just fix a migration" needs to know it.

| Item | State after 8.5.1 | Strongest evidence |
| --- | --- | --- |
| HS-1 migration collision | **Closed** | 18/18 from empty *and* applied over the existing index — *Verified against a database* |
| HS-4 public lead capture | **Closed** | 23/23 through nginx + 3 persisted rows, honeypot/invalid 0 rows — *Verified in staging through Nginx*, *Verified against a database* |
| HS-2 inventory command | **Closed** | root `db:migrate:inventory` added after capturing its absence — *Verified locally* |
| HS-7 seed in image | **Settled (documentation)** | seed.ts and ts-node absent from the image — *Verified inside Docker* |
| HS-3 consent links | **Blocked, documented** | `/privacy` and `/terms` return 404; no approved legal text exists in the repository — *Verified in staging through Nginx* |
| HS-5 headers, HS-6 ports/root | **Not touched** | deferred to 8.6 by instruction — *Not verified in this phase* |
| Residue introduced by 8.5.1 | see §15 | `hr_db_fresh85`, a staging tenant, 3 lead rows, a rebuilt image |

---

## 2. Initial state, and the exact reproduction of each failure

### 2.1 Environment

| Fact | Value | Label |
| --- | --- | --- |
| Repository | `E:\Ariya-Dev`, branch `ui-redesign` | *Verified locally* |
| Working tree | already dirty before this phase: **311 modified, 954 untracked, 5 deleted** | *Verified locally* |
| Staging project | `aria85`, nine services, ports 8080/23000/23001/25433/26379/35672/29000/38025/25544 | *Verified inside Docker* |
| Live stack | nine `aria-erp-*` containers, **all still "Up 25 hours (healthy)"** with their original images, before and after this phase | *Verified locally* |
| PostgreSQL | 16.15 (Debian 16.15-1.pgdg12+2) | *Verified against a database* |

The migration file this phase changes is **untracked** (`?? apps/api/prisma/hr/migrations/20261025170000_leave_attachment/migration.sql`), i.e. it had never been committed. The earlier, applied migration it collides with *is* tracked (added by `6e4f4d3 release: publish Ariya ERP production RC 2026-10-13`). *Verified locally*

### 2.2 HS-1 — the failure, reproduced and bounded

The chain had never completed. Reproduced first against the Phase 8.5 image:

```
Applying migration `20261025170000_leave_attachment`
Error: P3018  Database error code: 42P07
ERROR: relation "LeaveRequest_tenantId_id_key" already exists
  ... file: Some("index.c"), line: Some(892), routine: Some("index_create")
```

Then, because a P3009 row is sticky, every later attempt failed at the *door*:

```
Error: P3009
migrate found failed migrations in the target database, new migrations will not be applied
```

*Verified inside Docker*

Before touching anything, the state was measured rather than assumed. The two questions that mattered:

| Question | Answer | Label |
| --- | --- | --- |
| Did the failed attempt leave anything partially applied? | **No.** `pg_class` holds **0** objects matching `LeaveAttachment%`; `applied_steps_count = 0` | *Verified against a database* |
| Had it ever applied anywhere? | **No.** staging `finished_at IS NULL`; live `hr_db` has **0** rows for that migration name | *Verified against a database* |

The catalog also showed what the collision actually was — an **index**, not a constraint:

```
relname = LeaveRequest_tenantId_id_key, relkind = i, has_backing_constraint = f
CREATE UNIQUE INDEX "LeaveRequest_tenantId_id_key" ON public."LeaveRequest" USING btree (tenant_id, id)
```

*Verified against a database*

### 2.3 HS-4 — the failure, separated into its three layers

A `POST` through the deployment-shaped entry point, on the unfixed stack:

```
/api/contact    -> 404        /api/roi        -> 404
/api/book-demo  -> 404        /api/subscribe  -> 404
```

*Verified in staging through Nginx*

Calling the web container **directly** (:23000) showed the handlers were alive, and that a *second*,
independent failure sat behind the first:

```
POST /api/contact    (direct) -> 422   (handler reached, validated, refused that payload)
POST /api/subscribe  (direct) -> 503   (handler reached, then could not reach the API)
```

*Verified inside Docker*

The environment facts behind that second layer, measured inside the running containers:

```
aria85-web  INTERNAL_API_URL          -> (absent)
aria85-api  PUBLIC_LEAD_TENANT_CODE   -> (absent)
```

*Verified inside Docker*

And the limiter state — worth recording, because a 5-per-hour budget shared by every staged request is
easy to misread as an application fault. These keys were Phase 8.5's leftovers, keyed by the *previous*
container generation's IPs (`.10` and `.11`; the current web container is `.8`):

```
rl:public-lead:ip:::ffff:172.24.0.10 = 1  (ttl 1698s)
rl:public-lead:ip:::ffff:172.24.0.11 = 1  (ttl 1786s)
```

*Verified against a database* (Redis)

---

## 3. Root cause of HS-1

One name, created twice, by two different mechanisms.

`20260919120000_hr_leave` — a hand-written migration — created the composite target as a **unique
index** (`hr_leave/migration.sql:183`):

```sql
-- The composite-key target for the two same-tenant foreign keys below; no query uses it alone.
CREATE UNIQUE INDEX "LeaveRequest_tenantId_id_key" ON "LeaveRequest"("tenant_id", "id");
```

`20261025170000_leave_attachment` then asked for the same thing as a **constraint**
(`migration.sql:14`):

```sql
ALTER TABLE "LeaveRequest" ADD CONSTRAINT "LeaveRequest_tenantId_id_key" UNIQUE ("tenant_id","id");
```

`ADD CONSTRAINT ... UNIQUE` builds an index *under the constraint's own name*, and PostgreSQL will not
have two relations with one name — hence `42P07`, `routine: index_create`. *Verified against a database*

Three facts make this diagnosable rather than guessable, and all three were measured:

1. The intended object already exists and is **semantically complete**: a unique index on
   `(tenant_id, id)` with `indisunique/indisvalid/indisready` true, no predicate, no expressions, no
   `INCLUDE` columns — the same object `ADD CONSTRAINT` would have built.
2. The statement was **never needed for uniqueness**: `LeaveRequest_pkey` is `PRIMARY KEY (id)`, so
   `id` alone is already unique and the composite key cannot be what prevents duplicates.
   *Verified against a database*
3. Its real job is being an **FK target**, and PostgreSQL needs a unique *index* for that, not a
   constraint. The FK this same migration adds reports exactly that index as its backing object:

```
LeaveAttachment_tenantId_leaveRequestId_fkey | LeaveRequest_tenantId_id_key
```

*Verified against a database*

A scope check ran at the same time, because one collision of this shape invites "how many others are
there?": across **all nine owners, 210 unique-object creation sites**, this is the **only** name that
appears as both an index and a constraint. *Verified locally*

**A claim this work had to withdraw.** An earlier draft argued the index must be kept because an
existing FK depended on it. The catalog disproved that: the only FK whose parent is `LeaveRequest` is
`LeaveApprovalInstance_leave_request_id_fkey`, defined as
`FOREIGN KEY (leave_request_id) REFERENCES "LeaveRequest"(id)` — not composite, and backed by
`LeaveRequest_pkey`. When the change was made, **no composite FK referenced that index at all**.
The conclusion survives; that argument does not, and it is recorded here rather than deleted.
*Verified against a database*

---

## 4. Migration remediation design

**Approach: correct the never-applied migration by removing the redundant statement** — removal, not
replacement, and not a forward repair migration. The reasons, each checkable:

| Option | Why not |
| --- | --- |
| **Forward repair migration** | It cannot help. No environment had applied this migration successfully (verified in §2.2), so the chain halts *at this file*; a later migration never runs. It would also leave every fresh install broken. |
| **`DROP INDEX` then `ADD CONSTRAINT`** | Two objections. It trades a working object for an equivalent one, and it must first *remove* the index other objects may reference — a window in which the composite uniqueness guarantee does not exist. The `USING INDEX` form avoids that window and is recorded in the probes, but it still rewrites an object that 26 sibling HR models implement as a unique index, for no functional gain. |
| **Rename the new constraint** | It would leave two uniqueness objects on the same columns, and diverge from the name the Prisma model declares (`map: "LeaveRequest_tenantId_id_key"`). |
| **`migrate resolve --applied`** | Explicitly refused: it would mark an unapplied migration as applied while its `CREATE TABLE` never ran — a lie in the migration history. `--rolled-back` was used instead, for the genuinely failed attempt, which is what the procedure is for. |

**The precondition the change had to satisfy first.** Removing that line is legitimate only if the
existing index *is* the constraint in every respect that matters. That was proved differentially —
both forms built side by side in a throwaway schema, compared and then exercised:

| Test | Index-backed | Constraint-backed |
| --- | --- | --- |
| catalog flags | `unique/valid/ready/live = t`, `key_atts = 2`, `all_atts = 2`, `indoption = "0 0"`, `nulls_not_distinct = f`, no predicate, no expressions | identical |
| definition | `CREATE UNIQUE INDEX ... USING btree (tenant_id, id)` | identical modulo name |
| `pg_constraint` row | none | `contype = u`, `condeferrable = f`, `condeferred = f` |
| duplicate `(tenant_id, id)` | `23505` `... unique constraint "eq85_idx_tenant_key"` | `23505` `... unique constraint "eq85_con_tenant_key"` |
| same id, other tenant | accepted | accepted |
| same tenant, other id | accepted | accepted |
| composite FK targeting it | created, cascaded | created, cascaded |

*Verified against a database*

The only structural difference is the missing `pg_constraint` row — i.e. the constraint is not
*deferrable*, and nothing can require that here: `hr_db` contains **0** deferrable constraints, and
**0** migrations in the whole repository declare `DEFERRABLE` or `NULLS NOT DISTINCT`.
*Verified against a database*, *Verified locally*

**Two invalid probes were run first and are recorded rather than deleted**, because a test that cannot
fail is not evidence:

- v1's duplicate test inserted only `tenant_id`, so the default `gen_random_uuid()` gave every row a
  different `id`; `(tenant_id, id)` was never duplicated. Its NULL test was unreachable too.
- v2 pinned ids but kept the primary key on `id`, so PostgreSQL reported `"p_index_pkey"` — the **PK**
  rejected the row and the composite object was never exercised. v3 removes the PK on `id` so the
  composite object is the *only* thing that can reject, and the error now names the object under test.
- v3's inline comment predicted "2 and 2" rows where the script prints 3 and 3 (one row comes from a
  preceding block). The comparison that matters — both forms equal — holds; the comment was wrong.

**One consequence the file itself now records.** The removed statement was replaced by a comment
explaining why it must not be re-added, because the next reader's natural instinct on seeing a
migration that is missing its `ADD CONSTRAINT` is to add it back. The file is untracked, so this edit
rewrites no committed history. *Verified locally*

---

## 5. Fresh-install migration evidence

An **empty** database was created on the staging cluster (`hr_db_fresh85`; 0 relations, no
`_prisma_migrations`), then the documented per-owner command was run against it with the rebuilt image.
*Verified against a database*

```
$ docker compose -f docker-compose.yml -f .tmp-85-staging/compose.override.yml \
    -f .tmp-85-staging/compose.override.851.yml -p aria85 run -T --rm --no-deps \
    -e HR_DATABASE_URL=postgresql://aria_user:aria_password@postgres:5432/hr_db_fresh85 \
    api sh -c 'cd /app && npm run db:migrate:hr'

Prisma schema loaded from prisma/hr/schema.prisma
Datasource "db": PostgreSQL database "hr_db_fresh85", schema "public" at "postgres:5432"
18 migrations found in prisma/migrations
...
All migrations have been successfully applied.
fresh db:migrate:hr exit: 0
```

*Verified inside Docker*

| Check | Result |
| --- | --- |
| migrations applied / unfinished / rolled back | **18 / 0 / 0** |
| chain ended at head | `20261025170000_leave_attachment`, `applied_steps_count = 1` |
| `LeaveAttachment` table | present (`relkind = r`) |
| `LeaveAttachment_pkey`, `LeaveAttachment_tenant_request_idx` | present (`relkind = i`) |
| `LeaveRequest_tenantId_id_key` | present, still an **index**, still no backing constraint |
| the new FK's backing index | **`LeaveRequest_tenantId_id_key`** |
| `prisma migrate status` | **"Database schema is up to date!"** |

*Verified against a database*

Behaviour on the freshly migrated schema — the assertions that make "it applied" different from "it
works" (all in the throwaway database, all test rows removed afterwards):

| Test | Result |
| --- | --- |
| duplicate `(tenant_id, code)` on `LeaveType` | rejected: `23505 ... unique constraint "LeaveType_tenantId_code_key"` |
| same code, different tenant | accepted (the key is composite) |
| same tenant, different id | accepted |
| attachment with a dangling composite reference | rejected: `23503 ... violates foreign key constraint "LeaveAttachment_tenantId_leaveRequestId_fkey"` |
| DDL defaults on the accepted rows | `status = ACTIVE`, `granularity = DAILY` |
| rows left behind | `LeaveType` 0, `LeaveAttachment` 0 |

*Verified against a database*

**Drift was measured, not assumed.** `prisma migrate diff --from-schema-datasource ... --to-schema-datamodel ... --script` reports five items, and the object this phase is about is **not among them**:

```
-- DropForeignKey    ALTER TABLE "LeaveAttachment" DROP CONSTRAINT "LeaveAttachment_tenantId_leaveRequestId_fkey";
-- DropIndex         DROP INDEX "AttendanceVisibilityPolicy_tenantId_idx";
-- AlterTable        ALTER TABLE "LeaveAttachment" ALTER COLUMN "id" DROP DEFAULT;
-- RenameForeignKey  ... "AttendanceVisibilityPolicy_unit_fkey" TO "..._organization_unit_id_fkey";
-- AddForeignKey     ... ADD CONSTRAINT "LeaveAttachment_tenant_id_leave_request_id_fkey" ...
```

Three things about that output matter, and each was checked:

1. **`LeaveRequest_tenantId_id_key` appears nowhere in it.** A unique index satisfies Prisma's
   `@@unique`; the end state matches the intended model.
2. The items are **pre-existing hand-written-migration conventions** — the FK *name style*
   (`snake_case` vs Prisma's expectation), the `gen_random_uuid()` DB default where Prisma's `uuid()`
   is client-side, and two objects belonging to an unrelated `AttendanceVisibilityPolicy` migration.
3. That is not an opinion: the identical diff was produced against **staging `hr_db`**, whose other
   migrations were applied long before this change. Same five items, same order.
   *Verified against a database*

**A residual, pre-existing risk this exposes** (not introduced here, not fixed here): those naming and
default divergences mean `prisma migrate dev` would not be clean on this schema — it would propose
renames and default drops. `migrate deploy` is unaffected. Recorded in §15.
*Requires production approval*

---

## 6. Upgrade-path migration evidence

The upgrade case is **real, not synthetic**: staging `hr_db` already had the unique index, no
`LeaveAttachment` table, and (from Phase 8.5) a failed row blocking the door. That is precisely the
state a database would be in if the offending migration had ever been attempted against it.
*Verified against a database*

### 6.1 Recovery, using the documented procedure

```
$ ... api sh -c 'cd /app/apps/api && npx prisma migrate resolve \
      --rolled-back 20261025170000_leave_attachment --schema=prisma/hr/schema.prisma'
Migration 20261025170000_leave_attachment marked as rolled back.
resolve exit: 0
```

*Verified inside Docker*

Two failed attempts existed in `_prisma_migrations` and both were cleared this way — the original
Phase 8.5 attempt (05:22:22, marked rolled back 05:55:04) and a second failure this phase created
(05:55:08) while the image still carried the old SQL (§6.2). Neither had `applied_steps_count > 0`,
and the catalog confirmed **0** partial objects each time, so `--rolled-back` was recording the truth
rather than hiding an error. Both rows remain in the table as history: a `rolled_back_at` row is a
record, not a deletion. *Verified against a database*

### 6.2 The first post-fix run failed for a reason that is a finding in itself

Fixing the file changed nothing until the **image** was rebuilt:

```
Applying migration `20261025170000_leave_attachment`
Error: P3018   Database error code: 42P07
ERROR: relation "LeaveRequest_tenantId_id_key" already exists
```

The SQL had already been removed. Three measurements explain the identical failure:

| Measurement | Result |
| --- | --- |
| migration file **inside** `aria85-api:8.5.0` | **16 lines**, line 14 = the old `ADD CONSTRAINT` |
| migration file in the **working tree** | **46 lines**, statement removed |
| mounts on the api container | six `/run/secrets/*` files, **no repository bind-mount** |

*Verified inside Docker*

The migration SQL is `COPY`ed into the image by the api service's build target, `infrastructure/docker/Dockerfile.backend` (compose line 137), so a running stack never reads
`apps/api/prisma` from the host. The fix therefore had to be delivered the way a deployment delivers
it — through a rebuild — rather than by re-running a command against an unchanged artefact. Rebuilt as
**`aria85-api:8.5.1` (`caf3c367fd9a`)**; `aria85-api:8.5.0` (`ae7213d9b604`) was left untouched as
Phase 8.5 evidence, and the rebuilt image was verified to contain the corrected file before use.
*Verified inside Docker*

This also moves a Phase 8.5 line: "editing a migration is enough" was never tested there, and the
first attempt here proves it is not.

### 6.3 The upgrade itself, and its delta

```
Applying migration `20261025170000_leave_attachment`
The following migration(s) have been applied:  ... 20261025170000_leave_attachment/migration.sql
All migrations have been successfully applied.
db:migrate:hr exit: 0
```

*Verified inside Docker*

Before and after, from the same snapshot script — the delta is exactly what was predicted beforehand
(+1 table, +2 indexes, +2 constraints), which is the useful kind of assertion:

| Measure | Before | After |
| --- | --- | --- |
| tables / indexes / constraints (public) | 29 / 122 / 113 | **30 / 124 / 115** |
| `LeaveAttachment` | absent | present |
| `LeaveAttachment_pkey`, `LeaveAttachment_tenant_request_idx` | absent | present |
| `LeaveRequest_tenantId_id_key` | index, no constraint | **unchanged** — still an index, still no constraint |
| FKs on `LeaveRequest` | 1 (pre-existing discussion FK) | 2 (the new composite FK added) |
| row counts: `LeaveRequest`, `LeaveApprovalInstance`, `LeaveType`, `Employee`, `Attendance` | 0 each | **0 each — no unrelated data altered** |
| `LeaveAttachment` rows | — | 0 |
| `prisma migrate status` | (P3009 beforehand) | **"Database schema is up to date!"** |

*Verified against a database*

Nothing was dropped, renamed or rewritten: no `DROP`, and the object at the centre of the finding is
byte-identical in shape to what it was before the change.

---

## 7. Root cause of HS-4

Phase 8.5 described HS-4 as one problem (routing) with a second symptom (a missing variable). It is
three independent failures in series, and each one alone is enough to lose a lead. They are listed in
the order a submission meets them.

### Layer 1 — the edge sends website endpoints to the API

`frontend.conf` matched every `/api/...` path to the API upstream. The four Next.js handlers live at
`/api/contact`, `/api/roi`, `/api/subscribe`, `/api/book-demo` — i.e. under that same prefix — so they
were never reached from outside. The API answered for paths it does not own:

```
through nginx (:8080)      pre-fix -> 404 on all four
direct to web  (:23000)    pre-fix -> the handlers answered (422 / 503)
```

*Verified in staging through Nginx*, *Verified inside Docker*

### Layer 2 — the web server could not reach the API

`apiBase()` in `apps/web/src/lib/lead-intake.ts` (and `roi-api.ts`) prefers `INTERNAL_API_URL` and
otherwise falls back to `API_ENDPOINT`, which is `NEXT_PUBLIC_API_URL + '/v1'` — the **browser's**
origin, inlined at build time by `Dockerfile.frontend`:

```ts
export const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api';
export const API_ENDPOINT = `${API_BASE_URL}/${API_VERSION}`;
```

Inside the web container `http://localhost:8080/api/v1` is the web container itself, where no such
route exists. Measured before the fix: a subscription POST straight to the web container returned
**503** — the handler's "API unreachable" path, not a validation error.
*Verified inside Docker*

### Layer 3 — the API had no tenant to attribute a lead to

`LeadService.createFromPublicSite` resolves `PUBLIC_LEAD_TENANT_CODE` to a
`core_db."Tenant"."code"` row, fails closed with **503 `LEAD_INTAKE_NOT_CONFIGURED`** when the variable
is unset, and with **503 `LEAD_INTAKE_TENANT_NOT_FOUND`** when the code matches nothing. The variable
was documented in `apps/api/.env.example` alone and plumbed nowhere in `docker-compose.yml`, and the
fresh staging volume had **0 tenants** — so even a perfectly routed, perfectly configured site could
not have kept a lead. *Verified inside Docker*, *Verified against a database*

### Why "fix the environment variable" would have been a false pass

Setting `INTERNAL_API_URL` alone moved the *handler's* answer from 503 to 202 while the public path
still returned 404 (Phase 8.5 recorded exactly this), and the database still contained nothing
attributable. The acceptance test had to be a real request through the edge that ends in a row, which
is what §9 and §10 record.

---

## 8. Nginx and internal API routing changes

### 8.1 The edge: four exact matches, and nothing else moves

Added to `infrastructure/nginx/conf.d/frontend.conf`, **above** the existing `location /api/` block:

```nginx
location = /api/contact   { proxy_pass http://web; ... }
location = /api/book-demo { proxy_pass http://web; ... }
location = /api/subscribe { proxy_pass http://web; ... }
location = /api/roi       { proxy_pass http://web; ... }
```

The decisions inside that shape, each deliberate:

| Decision | Reason |
| --- | --- |
| **Exact** (`location =`) rather than a prefix | Rewriting a prefix would move `/api/v1/*` — the API's entire surface — to the web service and break login, docs and every endpoint. An exact match is the narrowest instrument that fixes the four paths. |
| Four locations rather than a shared regex | The set is **closed and known**: `apps/web/src/app/api/` contains exactly these four handlers. A new website endpoint must therefore be added here on purpose — an unlisted one fails loudly at the edge (404) instead of silently inheriting API routing. |
| Placed above `location /api/` | Readability only: nginx gives an exact match precedence over any prefix location regardless of order. A reader meets the exception before the rule. |
| Headers mirror `location /` **minus** its cache directives | `proxy_no_cache` / `add_header Cache-Control` describe page responses; these are JSON POSTs whose bodies must never be shared-cached. |
| **No** CORS header added at the edge | The API owns CORS with an explicit allow-list; Phase 8.5 recorded that an edge wildcard would be rejected by browsers against credentialed responses and would silently replace the API's contract. These paths are same-origin by construction. |

`infrastructure/nginx/conf.d/api.conf` was **deliberately not changed**. It serves
`server_name api.aria-erp.com api.localhost` — a different vhost — where `/api/contact` is not a
website endpoint and `proxy_pass http://api` is the correct answer. Changing it would put a website
front-end behind the API's hostname. *Verified locally*, *Verified in staging through Nginx*

### 8.2 The internal hop: a runtime variable, not a build argument

Added to the `web` service in `docker-compose.yml`:

```yaml
    environment:
      INTERNAL_API_URL: http://api:3001/api/v1
```

It is **not** a `NEXT_PUBLIC_*` value and **not** a build argument, for two different reasons: an
internal address in a browser bundle leaks the deployment's topology, and a runtime variable can be
corrected on a running deployment without a rebuild. The value includes the `/api/v1` segment because
that is the API's global prefix — `<base>/public/leads` must resolve to
`http://api:3001/api/v1/public/leads`.

### 8.3 The third layer: configuration that must be plumbed *and* provisioned

Added to the `api` service in `docker-compose.yml`:

```yaml
      PUBLIC_LEAD_TENANT_CODE: ${PUBLIC_LEAD_TENANT_CODE:-}
```

Interpolated rather than hard-coded — a tenant code is a per-deployment fact, and committing one would
put one deployment's identity into every other. The empty default keeps the fail-closed behaviour.
The other half is an **operator act**: the code must name an existing `core_db."Tenant"` row, and the
fresh volume had none. Both halves are now in the first-install procedure in `docs/DEPLOYMENT.md`.
*Verified inside Docker*, *Verified against a database*

### 8.4 How the changes reach a running stack — and one trap

| Change | Delivery mechanism | Why |
| --- | --- | --- |
| nginx locations | `nginx -s reload` (config is bind-mounted `:ro`) | a reload re-reads conf.d; no image involved |
| web `INTERNAL_API_URL` | container recreate | environment is set at container creation |
| api `PUBLIC_LEAD_TENANT_CODE` | container recreate | same |
| **migration SQL** | **image rebuild** (§6.2) | the file is COPYed into the image |

**The trap, observed rather than theorised:** recreating a container changes its IP, and nginx resolves
`upstream web { server web:3000; }` and `upstream api { server api:3001; }` **at config load**. After
recreating web and api, *every* route through the edge returned **502 — including `/` and
`/api/v1/health`**, which have nothing to do with this phase. A second `nginx -s reload` after the
recreate cleared it (all four endpoints then 405, controls 200). Operationally: **reload the edge after
recreating an upstream, never before**; a deployment script that recreates api and reloads nginx in the
wrong order produces a site-wide 502 that looks like a code failure. *Verified in staging through Nginx*

---

## 9. Four-route end-to-end test results

A Node harness (`.tmp-85-staging/85.1-lead-matrix.mjs`) posts to `http://localhost:8080` — i.e. through
nginx — and asserts on status, on the message the visitor sees, and on what is *not* in the response.
It runs in four phases because the `public-lead` limiter allows **5 requests per hour**, keyed by the
peer the API sees (the web container's IP, since `TRUSTED_PROXY_CIDR` is unset). Every bucket reset is
logged with its before/after value, so the rate-limit result cannot be an artefact of a stale counter.

**Final run: 23/23 checks passed, exit code 0.** *Verified in staging through Nginx*

| Route | Valid | Invalid | Notes |
| --- | --- | --- | --- |
| `POST /api/contact` | **202** + success message | **422** + that route's message | malformed JSON → **400** + its message |
| `POST /api/book-demo` | **202** + success message | (same schema family as contact) | enum fields (`companySize`, `timeline`) accepted |
| `POST /api/subscribe` | **202** + success message | **422** + its own message | honeypot field accepted and ignored |
| `POST /api/roi` | **200** + `result` (engine `8.3.0`) | (validated by the same schema as the form) | separate budget: `public-roi` |

Behaviours measured in the same run:

- **Honeypot:** a filled `companyWebsite` still answers **202** (a bot is told nothing), and §10 proves
  nothing was stored. The route handler passes it through; the API logs the IP and refuses to store.
- **Duplicate:** an exact repeat answers **202**, and the row count does not move. The API's dedupe is
  `tenantId + email (lowercased) + leadSource + createdAt ≥ now − 10 min`; the handler only forwards
  the message, so the *database* is the proof, not the response body.
- **Rate limit:** after the fifth lead request in the window, the next one is **429**, and the body is
  the declared Persian message rather than a raw framework error. The ROI route did **not** consume the
  lead budget (`public-roi` is a separate bucket) — the log shows the lead bucket still at `1` after a
  successful ROI call, which is what a wrong bucket key would have contradicted.
- **No internal detail leaks:** every response body was searched for `api:3001`, `INTERNAL_API_URL`,
  the tenant code, `postgres:5432` and `127.0.0.1:3001`. All clean.

### 9.1 Missing tenant configuration (the acceptance case that must NOT look configured)

Run twice, with the same image, differing only in configuration. The migration-free part of this test
is the point: it proves the variable is read at request time. **3/3 checks passed, exit code 0.**

| Deployment | Response |
| --- | --- |
| without `PUBLIC_LEAD_TENANT_CODE` (the tracked default) | **503** — *"ثبت درخواست در این نسخه از سایت فعال نیست…"* (the message the web code declares for `notConfigured`) |
| with `PUBLIC_LEAD_TENANT_CODE=tenant-test-1` | **202** — *"درخواست شما ثبت شد…"* |

*Verified in staging through Nginx*

### 9.2 The harness was wrong three times, and that is recorded

Being explicit, because a passing test that was quietly edited to pass is worth nothing:

| Run | Result | What was actually wrong |
| --- | --- | --- |
| 1 | 19/23 | Four message comparisons failed: the expectations were **hand-transcribed Persian**, and the served text contains a ZWNJ (U+200C), which is invisible when copied by eye. Nothing was wrong with the application — every status code passed. |
| 2 | 22/23 | One failure left: the `subscribe` 422 expectation was extracted by *position* and picked up the **400** message, because that file's header comment contains the literal `message: 'Subscribed successfully...'`. Fixed by extracting per **status code** and stripping comments. |
| 3 | **23/23** | — |

The expectations are now read from the files that declare them, which is a stronger assertion than the
one they replaced: the message a visitor is shown must equal the message the code promises.

---

## 10. Actual database persistence evidence

Measured in `core_db` on the staging stack. Baseline before any fixed submission: `"Lead"` **0 rows**,
`"Tenant"` **0 rows**. After the matrix: **3 leads, 1 tenant.** *Verified against a database*

| Question | Result |
| --- | --- |
| Were accepted submissions persisted? | **Yes** — one row per form: `p851-contact@example.com` (`website:contact`, `status=new`), `p851-demo@example.com` (`website:request-demo`, `status=new`), `p851-newsletter@example.com` (`website:newsletter`, `status=newsletter`) |
| Were refused submissions persisted? | **No** — honeypot rows **0**; invalid-submission rows **0** |
| Attributed to the configured tenant, or to something the caller sent? | **Every row** belongs to `tenant-test-1`, the code named by `PUBLIC_LEAD_TENANT_CODE`. The request body carries no tenant field at all |
| Did the demo request keep the fields the form collected? | **Yes**, verbatim: `company = Aria QA`, `phone = +989121234567`, `companySize = 51-200`, `timeline = 1-3-months`, `industry = Manufacturing` |
| Does the newsletter row invent a name? | **No** — `name` is `NULL`, per the Phase 8.1 rule that an address-only opt-in has no name |
| Did repeat submissions duplicate rows? | **No** — one row per email. Runs 2 and 3 submitted identical payloads inside the 10-minute dedupe window and created nothing |

The last row deserves its precision: the dedupe window means "one row per email" here is *also*
evidence that the dedupe works, and the three rows carry timestamps from the **first** run only
(`06:08:18`–`06:08:21`). A harness that had bypassed the API would have produced six rows.

**Residue this test deliberately leaves behind** (staging only, and stated rather than hidden):

- `core_db."Tenant"` row `tnt-p851-0000-0000-0000-000000000001` / `tenant-test-1`
- `core_db."Lead"` rows for the three `p851-*@example.com` addresses, kept because deleting them would
  delete the evidence that persistence happened
- `hr_db_fresh85` (§5)
- `aria85-api:8.5.1` (`caf3c367fd9a`), with `8.5.0` preserved

None of it is production, and none of it is in the live `aria-erp-*` stack, which was verified
untouched (§2.1). *Verified locally*

---

## 11. HS-3 — registration consent links

**What is wrong, re-measured at the edge:** `/register` renders (200) and its consent sentence links to
`/privacy` and `/terms`; both return **404**.

```
/register -> 200
/privacy  -> 404
/terms    -> 404
```

*Verified in staging through Nginx*

**What is *not* available to fix it with.** The repository contains no approved privacy or terms text:
no `privacy`/`terms`/`legal` route, and no policy document under `docs/`. A search for the Persian and
English phrases returns the link itself plus two unrelated marketing sentences on product pages.
*Verified locally*

**Decision: this stays open, and nothing was invented.** Writing plausible-looking privacy or terms
text on a product's behalf would create commitments the business has not made — the opposite of what
this phase is for. The instruction was explicit and the instruction is right.

| Options for the owner | Consequence |
| --- | --- |
| Supply approved privacy/terms documents (FA, EN) | then the two routes can be added and the links become true — the correct fix |
| Change the consent sentence to stop linking | a copy change on a legally-shaped sentence: small, but a product/compliance decision, not an engineering one |
| Link to an existing page that covers it | **no such page exists**, so this option is currently closed |
| Leave as-is | a visitor can read "I agree to the terms and privacy policy" and cannot reach either — intolerable for a public launch |

*Requires production approval.* The blocker is content and approval, not code: **Not verified** that any
of the options is acceptable, because accepting one is not an engineering decision.

---

## 12. HS-2 and HS-7 — installation and seed workflow

### 12.1 HS-2 — the documented inventory command

Measured **before** any fix, so the evidence is not a description of the fixed state:

```
$ npm run db:migrate:inventory
npm error Missing script: "db:migrate:inventory"
   npm error   npm run db:migrate:core # run the "db:migrate:core" package script
exit: 1
```

*Verified locally*

Meanwhile `apps/api`'s own all-owner orchestration already chained
`... && npm run prisma:migrate:inventory`, and `DEPLOYMENT.md` uses
`npm run prisma:migrate:inventory` correctly in its inventory example (line 66). So the defect is
**incomplete plumbing at the root**: eight sibling owners have a `db:migrate:<owner>` passthrough and
inventory did not, while the table in the deployment document claimed all nine.

**Fix chosen: add the missing root script**, rather than rewrite the documents. The documentation
described the intended contract, the migration itself existed, and the chain order in the document
matches the code — so the document was right and the script was absent.
`"db:migrate:inventory": "npm run prisma:migrate:inventory --workspace=apps/api"` is now the ninth
sibling, and the documented command resolves. *Verified locally*

### 12.2 HS-7 — seeding a deployed image

Measured against the built image, with a correction to Phase 8.5's wording:

| Question | Result |
| --- | --- |
| Does `apps/api/prisma/seed.ts` exist in the repository? | **Yes** |
| Is it in the deployed image? | **No** — `ls: /app/apps/api/prisma/seed.ts: No such file or directory` |
| Does the image ship `ts-node` (which `db:seed` requires)? | **No** — `node_modules/.bin/ts-node: No such file or directory` |
| Does the image ship `apps/api/src`? | **Yes** — Phase 8.5's report said it did not; the measurement says it does. Corrected here. |

*Verified inside Docker*, *Verified locally*

**Decision: production keeps no seed path, and the procedure is documented instead.**

- Demo or bootstrap data is **not** embedded in, or imported by, the image. An image that can seed
  itself is an image that can insert development data into a production database.
- The supported first-install procedure is now written down in `docs/DEPLOYMENT.md` ("First install —
  the acts a fresh deployment still needs after its migrations"): migrate every owner, then
  deliberately provision the tenant that owns public leads (both halves — the row *and*
  `PUBLIC_LEAD_TENANT_CODE`), and know that the website→API hop depends on `INTERNAL_API_URL`.
- The Seed section now also records where the tool can actually run (repository-side only), because
  the previous wording ("`npm run db:seed` seeds `core_db`…") reads as if it were available on a
  deployment.

The gap this closes is exactly the one that made HS-4's third layer invisible: a fresh volume has
schema and no data, and no document said so. *Verified locally*

---

## 13. Regression results

Two rules were applied to every run below: **do not weaken a control to make a test pass**, and **do not
report a run that did not finish as if it had**.

| Suite | Command | Result |
| --- | --- | --- |
| Focused specs for the areas this phase touched: `lead.service`, `public-lead.controller`, `prisma-drift-guard` (the enum/schema guard), `runtime-policy` | `jest --config apps/api/package.json --testPathPatterns 'lead.service|public-lead.controller|prisma-drift-guard|runtime-policy' --silent --forceExit` | **68 passed, 68 total** (220 s) |
| `docker-artifact-guard` (the guard that checks the image carries every owner's `prisma/<owner>` — the image-content contract behind HS-8) | `jest --config apps/api/package.json --testPathPatterns 'docker-artifact-guard' --runInBand --forceExit` | **8 passed, 8 total** (10.3 s) — including *"combined Dockerfile copies exactly the expected Prisma projects"* |
| **HR regression specs** — `apps/api/src/modules/hr/**`, required by the mission's regression list | `jest --config apps/api/package.json --testPathPatterns 'src/modules/hr' --silent --forceExit` | **1 failed, 707 passed, 708 tests, 51 suites.** The single failure is `hr-isolation.spec.ts`; §13.1 shows it is **not** attributable to this phase |
| **`apps/api` type-check** (the api has no `type-check` script; its build is `nest build`, i.e. `tsc`) | `npx tsc --noEmit -p apps/api/tsconfig.json` | **exit 0**, zero diagnostics |
| **`apps/web` type-check** | `npm run type-check --workspace=apps/web` (`tsc --noEmit`) | **exit 0**, zero diagnostics |
| **`apps/web` production build** | `npm run build --workspace=apps/web` (`next build`) | **exit 0** — `Compiled successfully in 3.2s`, `Finished TypeScript in 3.9s` (Next's own type gate, independent of the `tsc --noEmit` above), static routes generated including `/register`, `/roi`, `/request-demo`, `/pricing` |
| **`apps/api` production build** | the build the deployment actually uses: `docker build` on the api service's target, `infrastructure/docker/Dockerfile.backend` | **succeeded** — produced `aria85-api:8.5.1` (`caf3c367fd9a`), and that image is the one every acceptance run in §§5–10 used. *Verified inside Docker* |
| Full `apps/api` unit suite | `npm run test --workspace=apps/api` | **terminated mid-run — not a failure.** 94,479 bytes of Nest output, first line `09:47:33`, last line `09:53:06`, **zero `FAIL` lines**, and **no Jest summary**: the process never reached the end of the suite, so no result is claimed. *Not verified* |
| `npm run verify:drift` (policy → enums → docker artifacts) | `npm run verify:drift` | the wrapper log stops right after the npm header, **but all three members were run and passed individually**: `test:policy` and `prisma:verify:enums` inside the 68-test run above, `docker:verify:artifacts` 8/8 (10.3 s). The chain's substance is verified; the wrapper invocation is not |

*Verified locally* for the completed runs; *Not verified* for the two that did not finish.

### 13.1 The one failing HR test, and why it is not this phase's

`hr-isolation.spec.ts` fails on the §43.10 gate-3 assertion:

```js
expect(moduleSource).toMatch(/imports:\s*\[[^\]]*PlatformEntitlementModule\s*,?\s*\]/);
```

In the working tree, `hr.module.ts` (uncommitted, +24/−2) now ends its imports array with
`InboxSourceModule` **after** `PlatformEntitlementModule`, carrying a comment that the import is
required — `HrInboxSources` injects `HOME_INBOX_SOURCES`, and without it the module graph fails to
instantiate. The regex demands that `PlatformEntitlementModule` be the **last** element, which is a
positional claim; the gate's own stated intent is that entitlement is *declared at the boundary*. The
test therefore fails on a change it was never meant to forbid, and the array genuinely needs the new
import.

**Attribution.** `git status` shows both `hr.module.ts` and `hr-isolation.spec.ts` as `M` (modified,
uncommitted) and shows this phase's five changed paths as a disjoint set: `docker-compose.yml`,
`docs/DEPLOYMENT.md`, `infrastructure/nginx/conf.d/frontend.conf`, `package.json`, and the untracked
`prisma/hr/migrations/20261025170000_leave_attachment/`. The failing assertion reads source text out of
`hr.module.ts`; it touches no migration, no constraint, no container configuration, and no environment
variable. **Not caused by 8.5.1** — it is pre-existing in-flight work, recorded here as HS-13.

**Recommended fix (owner of that work, not this phase).** Assert membership rather than position: the
invariant is "the module imports entitlement at its boundary", not "entitlement is imported last".
Reordering the imports to satisfy the regex would also go green, but it would leave in place a test that
forbids a correct append — which is exactly how this failure appeared.

### 13.2 A scoping disclosure about the HR migration chain

Five of the HR migration directories in the working tree are **untracked**: `20261022094324_hr_employee_profile`,
`20261023090000_position_grade_capacity`, `20261025130000_attendance_visibility_policy`,
`20261025160000_leave_hourly_granularity`, and `20261025170000_leave_attachment` (the last is the one this
phase corrected). Four of them were neither authored nor reviewed by this phase.

This matters for how the fresh-install evidence in §5 should be read: the "18/18 migrations, 0 unfinished"
result proves the **working tree's** HR chain applies cleanly from empty. A clone of the committed tree
does not contain four of those migrations, so its chain is shorter and differs from what was tested.
*Verified against a database*, for the working-tree chain; the committed-tree chain is *not verified* here.


- **No e2e suite.** `apps/api/.env.e2e` points at a *different* datasource (`localhost:5545`, MinIO
  `:19000`) — retargeting it at the staging stack would mean editing a tracked environment file to point
  tests at a live-adjacent database, and leaving it alone is what keeps the live stack untouched.
- **No migration of any owner other than `hr`.** The other eight were already at head in staging, and
  re-running `deploy` against them would have proved nothing new.

**The regression that mattered most was not a test suite.** It was re-running the *acceptance* evidence
after every fix (§§5, 6, 9, 10) on the real stack, because the failures this phase was sent to fix were
all invisible to unit tests: a migration that cannot apply, an edge that routes to the wrong upstream,
and a configuration that was never plumbed.

---

## 14. Files changed

Five files. Four are tracked and modified; the migration is **untracked**, so this edit rewrote no
committed history. Because the working tree already carried 311 modifications before this phase,
`git status` cannot attribute changes on its own — the added content is enumerated here instead.
*Verified locally*

| File | Change | Why |
| --- | --- | --- |
| `apps/api/prisma/hr/migrations/20261025170000_leave_attachment/migration.sql` | removed `ALTER TABLE "LeaveRequest" ADD CONSTRAINT "LeaveRequest_tenantId_id_key" UNIQUE ...`; added a comment recording why it must not return | the blocker. 16 → 46 lines; sha256 `77B21E7D…` → `9A03C5AB…`; diff = 32 insertions, 1 deletion |
| `docker-compose.yml` | `web`: `environment.INTERNAL_API_URL: http://api:3001/api/v1`. `api`: `environment.PUBLIC_LEAD_TENANT_CODE: ${PUBLIC_LEAD_TENANT_CODE:-}` | HS-4 layers 2 and 3, each with its rationale in place |
| `infrastructure/nginx/conf.d/frontend.conf` | four `location = /api/…` exact matches to the `web` upstream, above `location /api/` | HS-4 layer 1 |
| `package.json` | added `db:migrate:inventory` (the ninth owner passthrough) | HS-2: the documented command did not exist |
| `docs/DEPLOYMENT.md` | added "First install — the acts a fresh deployment still needs after its migrations"; recorded where `db:seed` can actually run | HS-7 + HS-4 layer 3: the unstated provisioning an operator must do |

Untracked scratch under `.tmp-85-staging/` (the Phase 8.5 convention; **not** gitignored — see §15):
`compose.override.851.yml`, the three equivalence probes, the HR state snapshot, the fresh-install
verifier, the tenant provisioner, the lead baseline/assertion scripts, the Node acceptance harness, the
configuration test, and the logs each produced.

Artefacts created on the host, outside the repository:

| Artefact | Detail |
| --- | --- |
| `aria85-api:8.5.1` | `caf3c367fd9a`, built from the corrected migration; `aria85-api:8.5.0` (`ae7213d9b604`) left intact as Phase 8.5 evidence |
| `hr_db_fresh85` | the empty database used for the fresh-install proof; not referenced by any running service |
| `core_db` on staging | +1 `Tenant` row, +3 `Lead` rows (the persistence evidence, §10) |
| Redis | the two Phase 8.5 `rl:public-lead:*` buckets were **deleted** by the harness's documented resets (their values are preserved in the log first), and the bucket is left empty |

### 14.1 Validation of the changed files themselves

A change that fixes a runtime problem but breaks the manifest is not a fix, so each edited file was
re-checked after the edits:

| File | Check | Result |
| --- | --- | --- |
| `docker-compose.yml` | `docker compose -f docker-compose.yml -f …85.yml -f …851.yml config --quiet` | **exit 0** — valid YAML, and it merges with both override files. The merged config contains `INTERNAL_API_URL: http://api:3001/api/v1` (web) and `PUBLIC_LEAD_TENANT_CODE: tenant-test-1` (api) |
| `package.json` | `node -e "JSON.parse(...)"` | parses; `db:migrate:inventory` resolves to `npm run prisma:migrate:inventory --workspace=apps/api` |
| `infrastructure/nginx/conf.d/frontend.conf` | `nginx -t` after the edit, then a reload | *"configuration file /etc/nginx/nginx.conf syntax is ok"*, *"test is successful"* — and the stronger check: the reloaded edge answers the four endpoints (405 to GET, 202 to POST) while `/api/v1/health` still answers 200 |
| the migration | applied to an empty database **and** to staging `hr_db` | exit 0 both times — the SQL is valid, which in a migration file is the only validation that counts |
| `docs/DEPLOYMENT.md` | prose | no executable surface |

*Verified locally*, *Verified inside Docker*, *Verified in staging through Nginx*

The staging stack was left healthy: all nine `aria85-*` services `healthy`, with `aria85-api` on
`aria85-api:8.5.1` and `aria85-web` on `aria85-web:8.5.0`. *Verified locally*

---

## 15. Remaining risks and blockers

### 15.1 Blockers

**HS-3 — the consent links.** No approved legal text exists to link to (§11). This is a content and
approval blocker, not an engineering one, and it is the only item from the original finding set that
cannot be closed by this phase. *Requires production approval*

### 15.2 Risks that arrived with the fix (accepted, and stated)

1. **`INTERNAL_API_URL` is now hard-coded to `http://api:3001/api/v1` in the tracked manifest.** It is
   correct for this compose topology and nowhere else. A deployment that renames the api service, or
   puts the web server outside the compose network, must override it. The value is runtime-only, so
   the correction needs a container recreate, not a rebuild.
   *Requires production approval*
2. **The four edge locations are a closed list.** A fifth website endpoint added under
   `apps/web/src/app/api/` will 404 at the edge until it is added to `frontend.conf`. That is the
   intended trade (fail loudly rather than inherit API routing), but it is a coupling between the
   application's route tree and the edge config that nothing currently tests.
   *Not verified* that any guard covers it.
3. **`PUBLIC_LEAD_TENANT_CODE` must be provided by the deploy environment.** Unset, the forms answer
   503 — honest and fail-closed, and now documented, but still a deployment step that a scripted
   install could omit. *Requires production approval*
4. **The edge must be reloaded after an upstream is recreated** (§8.4). Getting that order wrong
   produced a site-wide 502 during this phase, including on `/`. *Verified in staging through Nginx*

### 15.3 Pre-existing risks this phase measured but did not change

5. **Prisma drift on `hr_db` (§5).** The FK name style, a `gen_random_uuid()` default where Prisma
   expects a client-side `uuid()`, and two `AttendanceVisibilityPolicy` objects differ from the
   datamodel. `migrate deploy` is unaffected and `migrate status` is clean; `migrate dev` would not be.
   Identical before and after this change. *Requires production approval*
6. **`hr_db` reached its migration head for the first time in this phase.** Anything in HR that was
   never exercised because the chain stopped short of head has been exercised less than the rest of
   the platform. `LeaveAttachment` is the newest surface and this phase verified its schema, its
   uniqueness behaviour and its foreign-key enforcement — but not the application paths that upload or
   read an attachment. *Not verified*
7. **`/ready` is not a schema-completeness check.** Phase 8.5 recorded 200 from `/ready` while `hr_db`
   was one migration short; nothing in this phase changed that, and nothing detects a database that is
   behind on migrations. *Not verified*
8. **`.tmp-85-staging/` is still not gitignored** — it appears as untracked in `git status`, as
   Phase 8.5 recorded. It now also holds this phase's probes and logs. Whether to delete it or ignore
   it is a repository-hygiene decision. *Requires production approval*
9. **HS-5 and HS-6 remain open by instruction** (nginx `add_header` inheritance cancelling the
   http-level security headers; services published on `0.0.0.0`; api/web/postgres running as root).
   They are Phase 8.6 scope and were **not** touched here. *Not verified in this phase*
10. **One api unit test fails on the working tree, from in-flight work this phase did not touch**
    (§13.1). `hr-isolation.spec.ts`'s gate-3 assertion requires `PlatformEntitlementModule` to be the
    **last** entry in `hr.module.ts`'s imports array, while that file (uncommitted, +24/−2) now
    legitimately appends `InboxSourceModule` — an import its own comment says is required or the module
    graph fails to instantiate. The assertion pins position instead of testing the invariant it states.
    **Not caused by this phase**, and fixing it is not this phase's to do: it belongs to the owner of
    that change. It is, however, why the mission's "relevant regression gates pass" line reads *Not
    verified* rather than passing. *Verified locally*

### 15.4 What must not be assumed after this phase

- That a migration change reaches a running stack without a rebuild — §6.2 disproves it.
- That `migrate resolve --rolled-back` is bookkeeping: it was used only after the catalog proved
  nothing had been applied, and `--applied` was refused entirely.
- That 202 means stored. The honeypot answers 202 and stores nothing; only the database decides.
- That a green handler test means a working feature — the direct-to-web probe answered 422/503 while
  the public path was 404 all along.

---

## 16. Final status of each finding

Findings HS-0 … HS-7 are Phase 8.5's; HS-8 … HS-12 were found **by this phase**, and are numbered to
continue the series rather than to hide them in prose.

| Finding | Severity | Status after 8.5.1 | Evidence |
| --- | --- | --- | --- |
| **HS-0** running deployment behind the repository | Info | **Unchanged, out of scope** — the live stack was deliberately not touched; this phase adds nothing to 8.5's `live`-vs-`new` route comparison | *Not verified in this phase* |
| **HS-1** HR migration index/constraint name collision | High | **CLOSED** — 18/18 from empty **and** applied over the existing index; uniqueness and FK behaviour verified on the real table | *Verified against a database*, *Verified inside Docker* |
| **HS-2** documented `db:migrate:inventory` did not exist | Med | **CLOSED** — absence captured first, then the ninth root passthrough added; the documented command now resolves | *Verified locally* |
| **HS-3** `/register` consent links to 404 pages | Med | **OPEN — blocked on approved content.** No legal text exists to link to; none was invented | *Verified in staging through Nginx*, *Requires production approval* |
| **HS-4** public lead capture fails | High | **CLOSED** — all three layers fixed; 23/23 through the edge, 3/3 configuration test, rows persisted, honeypot/invalid provably stored nothing | *Verified in staging through Nginx*, *Verified against a database* |
| **HS-5** nginx security headers cancelled by nested `add_header` | Med | **Untouched by instruction** — Phase 8.6 scope | *Not verified in this phase* |
| **HS-6** services on `0.0.0.0`; root users | Med | **Untouched by instruction** — Phase 8.6 scope | *Not verified in this phase* |
| **HS-7** `db:seed` cannot run against the deployed image | Low/Med | **SETTLED** — confirmed (`seed.ts` and `ts-node` absent from the image); production keeps no seed path, and the first-install procedure that replaces it is now documented | *Verified inside Docker*, *Verified locally* |
| **HS-8 (new)** migration SQL ships **inside the image**, so a file fix has no effect until rebuild | **High** | **CLOSED for this case, and now understood** — caught because the first post-fix run failed identically; the rebuilt image was verified to carry the corrected file before use | *Verified inside Docker* |
| **HS-9 (new)** nginx resolves `upstream` at config load: reload must follow a container recreate | Med | **Observed and documented** — after the recreate, all routes including `/` returned 502 until a second reload | *Verified in staging through Nginx* |
| **HS-10 (new)** `PUBLIC_LEAD_TENANT_CODE` was plumbed nowhere and documented only in `.env.example`; a fresh volume has 0 tenants | Med | **CLOSED** — now interpolated in the manifest, both halves written into the first-install procedure | *Verified inside Docker*, *Verified against a database* |
| **HS-11 (new)** nothing couples the app's `/api/*` route tree to the edge config | Low | **OPEN** — the four locations are a hand-maintained closed list; a fifth endpoint will 404 until added | *Not verified* (no guard exists) |
| **HS-12 (new, pre-existing)** Prisma drift on `hr_db` (FK name style, `gen_random_uuid()` default, two `AttendanceVisibilityPolicy` objects) | Low | **Measured, not changed** — identical before and after; `migrate status` clean, `migrate dev` would not be | *Verified against a database* |
| **HS-13 (new, pre-existing)** `hr-isolation.spec.ts` gate 3 pins `PlatformEntitlementModule` as the **last** import, so it fails on any later append | Med | **OPEN — not this phase's, and not fixed here.** Fails on in-flight `hr.module.ts` (+24/−2, `InboxSourceModule` appended for `HOME_INBOX_SOURCES`); HR specs are 707/708, and every other gate run by this phase is green | *Verified locally* |

### 16.1 Readiness

**Not ready for a production install of this build until HS-3's content is approved**, and production
should not be attempted until HS-5/HS-6 have been reviewed in Phase 8.6 and the §15.2 operational
conditions (the tenant code, and reload-after-recreate) are part of the deployment procedure.

**Ready to leave Phase 8.5.1**, because both High blockers are closed with reproducible evidence, and
every remaining item is either deferred by instruction (HS-5, HS-6), blocked on a non-engineering
decision (HS-3), or — in HS-13's case — an in-flight change this phase did not make and must not fix.

The honest qualifier: **HS-13 means the api unit suite is not fully green on this working tree**, so
"all regression gates pass" is *not* claimed anywhere in this report. What is claimed is narrower and
checkable: every gate this phase ran passed (68/68 focused, 8/8 artifacts, both type-checks exit 0,
both production builds exit 0, HR specs 707/708) except one test that fails on a positional assertion
about a file this phase never touched.

### 16.2 What a reviewer should check first

1. §6.2 — the image-rebuild finding (HS-8), because it invalidates a natural assumption.
2. §4 — that the equivalence proof actually supports removing the statement, including the two invalid
   probes that were replaced.
3. §10 — that persistence was proved in the database rather than in a response body.
4. §13.1 — the one failing HR test: whether the attribution holds (it reads source text out of a file
   this phase never touched) before accepting the phase's claim that it did not cause it.
5. §13.2 — the scope of the fresh-install proof: the chain that was proven clean includes four untracked
   migrations this phase did not author, so it is the working tree's chain, not the committed one.

---

## Appendix A — Operator summary

**What was wrong, in one paragraph.** `hr_db` could never finish migrating (a migration re-declared a
unique key that already existed under the same name), so no fresh install reached the HR schema's head
— and it is also why every owner after `hr` in the all-owner chain never ran. Independently, the
website's four public form endpoints were unreachable from outside (the edge sent `/api/*` to the API),
could not have reached the API anyway (no internal base URL), and had no tenant to attribute a lead to.

**What an operator must do to deploy this fix**

1. **Rebuild the api image.** The migration ships inside it (`infrastructure/docker/Dockerfile.backend` COPYs the repository), so
   replacing the container without rebuilding changes nothing — this is HS-8 and it was caught by
   re-running against the unchanged image.
2. **Migrate every owner** in the documented order and per-owner:
   `npm run db:migrate:<owner>` for `core, cms, observability, correspondence, hr, commerce, production,
   financial, inventory` (all nine now resolve at the root; `db:migrate:inventory` was added by HS-2).
   If `hr_db` carries a failed row from an earlier attempt, first
   `npx prisma migrate resolve --rolled-back 20261025170000_leave_attachment --schema=prisma/hr/schema.prisma`
   — after confirming `applied_steps_count = 0` and that no `LeaveAttachment*` object exists.
3. **Provision the public-lead tenant and name it**: insert the `core_db."Tenant"` row, then set
   `PUBLIC_LEAD_TENANT_CODE` in the deploy environment. Unset means every public form answers 503 (which
   is honest, not a silent failure).
4. **Recreate the web and api containers, then reload the edge — in that order.** Recreating changes
   container IPs while nginx resolved the upstreams at config load; the wrong order produced a
   site-wide 502 during this phase.

**How to verify the result**

```bash
# 1. the HR chain, from empty or over the existing index
npm run db:migrate:hr                     # expect: All migrations have been successfully applied
npx prisma migrate status --schema=prisma/hr/schema.prisma   # expect: Database schema is up to date!

# 2. the four public endpoints, THROUGH the edge (a direct handler call proves nothing)
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://<edge>/api/contact \
  -H 'Content-Type: application/json' \
  -d '{"name":"probe","email":"probe@example.com","message":"at least ten characters"}'
# expect 202; 404 means the edge is still routing /api/* to the API

# 3. the row, in the tenant named by the configuration
docker exec -i <postgres> psql -U aria_user -d core_db \
  -c 'SELECT email, "leadSource", status, "tenantId" FROM "Lead" ORDER BY "createdAt" DESC LIMIT 5;'
```

**What this change does *not* do.** It drops nothing: no `DROP`, no rename, no data migration. The only
DDL the corrected migration adds is the `LeaveAttachment` table, its two indexes and one foreign key.
The object at the centre of HS-1 is left exactly as it was — same name, same columns, still a unique
index, which is what the new foreign key is backed by. There is therefore no rollback path to design,
and reverting the file would reintroduce a chain that cannot complete.

**Reproduction harness** (all in `.tmp-85-staging/`, untracked):

| Script | What it does |
| --- | --- |
| `85.1-eq-probe.sql`, `85.1-eq-probe2.sql`, `85.1-eq-probe3.sql` | the differential equivalence proof (§4); v1 and v2 are kept because they are wrong in instructive ways |
| `85.1-hr-state.sql` | the before/after catalog snapshot for `hr_db` (§6.3) |
| `85.1-fresh-verify.sql` | fresh-install verification and real-table behaviour (§5) |
| `85.1-provision-tenant.sql` | the operator act a first install needs (§12.2) |
| `85.1-lead-baseline.sql`, `85.1-lead-after.sql` | the lead baseline and the persistence assertions (§10) |
| `85.1-lead-matrix.mjs` | the 23-check four-route acceptance matrix through nginx (§9) |
| `85.1-noconfig.mjs` | the missing-tenant-configuration test (§9.1) |
| `compose.override.851.yml` | pins the rebuilt api image and the staging tenant code |
| `85.1-tsc.ps1` | runs both `tsc --noEmit` legs (api, web) and appends `API_TSC_EXIT=` / `WEB_TSC_EXIT=` to their logs — the exit codes §13 reports |
| `85.1-web-build.ps1` | the web production build, with `WEB_BUILD_EXIT=` appended to its log |
