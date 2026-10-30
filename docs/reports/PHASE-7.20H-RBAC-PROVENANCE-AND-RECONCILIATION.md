# PHASE 7.20H — RBAC PROVENANCE AND GRANT RECONCILIATION

**A read-only investigation of the 2026-10-14 authorization writes, and the plans that would repair
them.**

| | |
|---|---|
| Phase | 7.20H (follows 7.20F, 7.20G) |
| Question it answers | *Who wrote the 60 SUPER_ADMIN grants at 2026-10-14T08:55:28.504Z, why is the database still 68 grants short of what its own migrations declare, and what exactly should be done about it — without touching anything?* |
| Workspace | `E:\Ariya-Dev`, branch `ui-redesign`, HEAD `6ebdb4c` |
| Datasource examined | `core_db` on `ariya-dev-postgres` (localhost:15433), tenant `tenant-test-1` |
| Measurement clock | `2026-10-28T13:31:53.661Z` (probe identity row) through the SQL probes of the same session |
| Nature of this phase | **Investigation only.** No repair, no migration, no seed run, no service action, no source change, no git write. §10 is the receipts list. |
| Verdict on provenance | **Unattributable to a named actor — and that is a finding, not an omission.** §1.5 |
| Verdict on the 68 missing grants | **Root cause proved at the row level**: the `*_seed_*` migrations' grant halves matched zero rows on 2026-10-14 (no `Role`/`Tenant` existed yet). §3 |
| Deliverables | This report; R1 and R2 as **plans with go/no-go gates** (§4, §5); HR item retained separately (§6) |

---

## 0. Method, and the guarantee that nothing was touched

Every measurement below comes from one of the artifacts in this table, all of which are `SELECT`-only. The two
that touch the database open the session with `BEGIN READ ONLY` and commit nothing; the probe's adapter
exposes **only** `$queryRawUnsafe`, so it cannot construct a write even by mistake.

| Artifact | What it does | Writes |
|---|---|---|
| `.tmp-720h-reconcile.cjs` → `.tmp-720h-reconcile.json` (30,167 B) | Loads the repository's **own** `prisma/seed-migration-replay.ts` through ts-node and calls `extractSeedReplayStatements` / `declaredProvisioning` / `measureSeedProvisioning` / `compareSeedProvisioningExactly` against `core_db`. The reconstitution of "declared" is therefore the code's own, not a re-typed list. | none |
| `.tmp-720h-migration-checksums.cjs` | Compares every `_prisma_migrations` row's recorded checksum with the sha256 of `migration.sql` on disk. Proves whether an applied migration's SQL has been edited since. | none |
| `.tmp-720h-env-identity.cjs`, `.tmp-720h-summarize.cjs` | Prints the connection identity with the password masked, and summarises the probe JSON. | none |
| `%TEMP%\p720h-e.sql` … `p720h-l.sql` | The SQL probes: logging posture, role holders, ledger census, catalogue/grant chronology, role instants, the audit window, tenant-scoped provisioning, population fingerprints, the migration-ledger retries of §3.3, and the login-address census of §1.3. Piped in with `-v ON_ERROR_STOP=1` under `BEGIN READ ONLY`. | none |

Connection identity, from the repository's own configuration (`.tmp-720h-env-identity.cjs`): every
`*_DATABASE_URL` in `apps/api/.env` is `aria_user@localhost:15433`, password present and masked. **The
probes used the application's own unprivileged identity** — no superuser, no elevated role — so nothing
here rests on a capability the API does not have.

Two earlier phases already ruled out whole classes of explanation and this report does not re-open them:
Postgres statement logging was **off** with no `pgaudit` and no `pg_stat_statements` (so no statement
trail can exist for 2026-10-14), and `initializeDefaultRoles()` cannot have produced the write because
it returns early when `role.count() > 0` (`apps/api/src/auth/rbac/services/role.service.ts:261-267`).

### 0.1 The logging posture, as measured (`p720h-e.sql`, section O)

| `log_connections` | `log_disconnections` | `log_destination` | `logging_collector` | `log_statement` | `log_min_duration_statement` | `log_line_prefix` |
|---|---|---|---|---|---|---|
| `off` | `off` | `stderr` | `off` | `none` | `-1` | `%m [%p] ` |

This single table is why §1 ends in *unattributable*. It is the measurement, not an excuse: with
`log_statement = none` and `log_connections = off`, **no configuration in this cluster could have
recorded the client that ran the write**, and the setting was already live on 2026-10-14.

---

## 1. Provenance of the write at 2026-10-14T08:55:28.504Z

### 1.1 What the rows fix, beyond argument

`p720h-f.sql` groups every `RolePermission` row in the database by its creation instant. A row's
`createdAt` is `@default(now())` (`apps/api/prisma/core/schema.prisma:412`), and in PostgreSQL `now()`
is **transaction start time** — so rows sharing one instant were inserted by **one transaction**.

| Instant (UTC) | Role | Rows | What it is |
|---|---|---|---|
| 2026-10-14T06:02:08.492 | SUPER_ADMIN | 4 | `seed.ts`'s own BLOG four |
| 2026-10-14T06:02:08.492 | ADMIN | 4 | `seed.ts`'s own BLOG four |
| **2026-10-14T08:55:28.504** | **SUPER_ADMIN** | **60** | **the write under investigation** |
| 2026-10-18T08:13:39.212 | SUPER_ADMIN / ADMIN | 1 / 1 | `20261017140100_seed_commerce_supplier_permission` |
| 2026-10-18T09:31:34.829 | SUPER_ADMIN / ADMIN | 3 / 3 | `20261018140100_seed_inventory_permission_grants` |
| 2026-10-23T14:21:16.009 | SUPER_ADMIN / ADMIN / EMPLOYEE | 1 / 1 / 1 | `20261023120000_seed_hr_attendance_self_permission` |
| 2026-10-25T08:16:31.428 | SUPER_ADMIN / ADMIN / EMPLOYEE | 2 / 2 / 2 | `20261023160000_seed_hr_self_leave_mission_permissions` |
| 2026-10-25T10:38:13.861 | SUPER_ADMIN / ADMIN | 1 / 1 | `20261025130000_seed_hr_attendance_scope_manage` |
| 2026-10-25T12:26:01.837 | SUPER_ADMIN / ADMIN / EMPLOYEE | 2 / 4 / 4 | `20261025150000_seed_hr_team_approve_permissions` |
| 2026-10-26T11:56:39.262 | SUPER_ADMIN | 1 | `20261026090000_organization_announcements` |

Nineteen instants. **Seventeen** of them map to a statement in a migration applied that same day, or to
`seed.ts`'s own BLOG four. **Two do not**, and they are the only unexplained transactions in the table:

- the **60-row instant** at 08:55:28.504 (this section), and
- a **single-row instant** at 2026-10-26T11:56:39.262, which grants SUPER_ADMIN exactly one permission —
  `announcements.manage`, created that same morning at 08:16:48.484 — although **no migration file and no
  code path in the tree declares that grant** (§1.6).

**The 60-row write is one transaction, and it is the only *large* transaction in the table that no
migration and no `seed.ts` ever issued.**

### 1.2 What the write contains — and what that rules out

`p720h-f.sql` + the probe (`theSixty`): the 60 rows are **exactly the 60 non-BLOG permissions that existed
at that instant** — `inSixtyButNotDeclaredForSuperAdmin = []`, and the 15 declared-but-absent ones are the
BLOG four plus the eleven permissions created *after* 08:55 (10-18 onward). The write therefore granted
SUPER_ADMIN **the whole catalogue as it stood**, and nothing outside its declared set.

That single transaction is row-for-row what a re-run of one specific statement in the repository would
produce — the SUPER_ADMIN statement of
`apps/api/prisma/core/migrations/20260828093000_seed_admin_permission_grants/migration.sql:45-50`:

```sql
INSERT INTO "RolePermission" (id, "roleId", "permissionId")
SELECT gen_random_uuid()::text, r.id, p.id
FROM "Role" r CROSS JOIN "Permission" p
WHERE r.name = 'SUPER_ADMIN'
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
```

The same file continues with three more statements — ADMIN (eleven permissions), SECURITY_ADMIN (six),
OPERATIONS_ADMIN (five). **Their rows are absent at 08:55:28.504 and absent to this day** (§2). So the
write was not "the file's contents replayed": it was that file's SUPER_ADMIN blanket grant, alone.

Two exclusions now hold, both on evidence rather than intuition:

- **Not `seed.ts`.** The replay module executes the migration statements **one `$executeRawUnsafe` per
  statement, autocommit** (`apps/api/prisma/seed-migration-replay.ts`, the `verbatim` path). Each would
  be its own transaction and its own timestamp. The catalogue half of the same migration family gives us
  the control: sixteen statements, sixteen instants, **87 ms apart** on average (06:01:22.690 →
  06:01:24.081). Sixty rows in *one* instant is therefore not the signature of that code path. It is the
  signature of one statement (or an explicitly wrapped transaction).
- **Not the API.** The only grant writer the application exposes is
  `PermissionService.updateRolePermissions` (`.../services/permission.service.ts:337-374`), and it
  (a) `deleteMany`s and re-`createMany`s — which would have stamped **all 75** rows with 08:55, BLOG
  included, and (b) emits an audit event `rbac_role_permissions_updated`. The ledger holds **0** such
  events, ever (§1.3).

### 1.3 The actor context that *is* recorded

The ledger (`p720h-h.sql`) was **live, working, and watching** across the whole window:

- **1,480 audit rows in total**, from 2026-10-14T06:10:56.722Z to 2026-10-28T12:51:35.562Z.
- In the twelve hours that contain the write, the ledger holds **33 rows — all of them `login` / `logout`
  for `super-admin-user`**, from 06:10:56.722Z to 11:25:30.399Z. Nothing else. No role action, no
  permission action, no failure.
- The two logins nearest the write: **2026-10-14T08:46:18.478Z** (9 min 10 s before it) and
  **2026-10-14T08:56:07.463Z** (39 s after it). The write sits **inside a period of active
  `super-admin-user` sessions**, and 39 seconds after it that same account logged in again.
- Across the ledger's entire history: **3 `rbac_role_assigned` events and 0 role-permission events**
  (`p720h-e.sql`, sections Q and R). The three are the 7.20F test identities.
- **Every login on record is loopback**: 684 from `::1` and 41 from `::ffff:127.0.0.1`, 725 in total, with the
  seven `logout` rows carrying no address (`p720h-l.sql`). The application is reached over loopback and
  connects as `aria_user` — neither of which produces "password authentication failed for user postgres".

Two further fingerprints of that session, both outside the database:

- **2026-10-14T08:49:04.040Z**: a `FATAL: password authentication failed for user "postgres"`, 6 min 24 s
  before the write. The fail came through `pg_hba`'s **non-loopback** branch: `127.0.0.1/32` and `::1/128`
  are `trust` in this cluster, so a password prompt is only reachable from **outside the container, through
  the published port** — a client on the Windows host, using a username (`postgres`) that the
  application's configuration never uses.
- **Client tooling exists on that host**: `C:\Program Files\PostgreSQL\15\bin\psql.exe` (and
  `pg_dump`/`pg_restore`, plus a bundled pgAdmin 4 runtime under `C:\Program Files\PostgreSQL\15\pgAdmin 4`),
  installed 2026-06-11. None of it is on `PATH`, so nothing in the shell would have to *look* like
  database access; and there is no user-level client profile (`%APPDATA%\postgresql`, DBeaver, pgAdmin
  appdata: all absent), no `.psql_history`, and no PowerShell history entry naming a database.

### 1.4 Why the database cannot name the writer

| Source | Status for 2026-10-14 | Consequence |
|---|---|---|
| Postgres statement log (`log_statement = none`) | off, and no collector | the statement text was never recorded |
| Postgres connection log (`log_connections = off`) | off | the client's address/user was never recorded |
| `pgaudit`, `pg_stat_statements` | not installed (7.20G) | no third-party trail either |
| `_prisma_migrations` | **not touched by the write** | the write was not a migration (`p720h-e.sql`, section Q: it left no ledger row of any kind) |
| `AuditLog` | 0 grant events ever | the write did not pass through `AuditService` |
| PM2 | daemon born 2026-10-15T13:51:40Z | the API was *not* supervised by PM2 on 10-14 — it was, however, **running**: it recorded the 08:46/08:56 logins |
| Cline session history | no session between 07:04Z and 19:27Z on 10-14 | the repository's own tooling was not driving the database at that hour |
| Git | no commit in the window; the commit that would have prevented all of this landed **2026-10-20** (§3) | not a repository action |

### 1.5 Verdict, with its confidence

> **The write is one transaction, out of band, outside every code path the repository owns, executed at
> 2026-10-14T08:55:28.504Z from a client the cluster was configured not to name, in a window where the
> `super-admin-user` account was actively logging in and an unidentified `postgres` client had just failed
> to authenticate. The writer cannot be attributed to a named identity from any durable artifact, and no
> further evidence exists in this cluster that could change that.**

Confidence in the *mechanics* — one transaction, blanket SUPER_ADMIN grant, not the seed, not the API,
not a migration, no audit row — is **high**: each clause is a measurement quoted above.

Confidence in the *motive* is **medium-low**, and is offered as a reading, not a finding: the environment
was being brought up that morning (first-ever audit row 06:10:56.722Z; logins from 08:19; a failed
`postgres` login at 08:49; the write at 08:55; a fresh login at 08:56), and the effect was to make the
administrator able to act at all. The plausible reading is an operator repairing a bootstrap that had
left the super-administrator unable to pass a single guard. Nothing in the repository corroborates it:
no runbook, no note, no commit and no ticket in the tree mentions granting the catalogue by hand on 10-14.

What cannot be distinguished, and is therefore **not claimed**: whether the writer pasted the migration's
statement verbatim or wrote an equivalent `CROSS JOIN` grant, and whether they acted from `psql`, from
pgAdmin's runtime, or from a one-off script.

### 1.6 The same class of write, twice more — newly found by this phase

`p720h-j.sql` shows the tenant-scoped provisioning was completed **by hand, later the same day**:

| Instant (UTC) | Rows | Content | Signature |
|---|---|---|---|
| 2026-10-14T11:19:22.918–.943 | 4 | `ModuleRegistrationTenant` for `hr`, `commerce`, `production`, `financial` | four **separate** transactions, 5–15 ms apart |
| 2026-10-14T11:22:33.087–.107 | 4 | `ModuleFeatureGrant` for `hr/leave`, `hr/mission`, `commerce/purchase`, `production/bom` | four **separate** transactions, 5–10 ms apart |

Both are exactly the *declared* tenant-scoped sets for the modules that existed then, and both sit in the
same session as the RBAC write: the ledger records `super-admin-user` logging in at 11:19:54.466Z (32 s
after the first burst) and at 11:23:02.896Z (29 s after the second).

Neither is the API, and this is checkable in the source rather than argued: the application's feature-grant
path writes **one** `createMany` — a single transaction, one `grantedAt` for every row
(`apps/api/src/platform/entitlement/module-feature.service.ts:429-461`) — and then records an audit row
(`this.record(MODULE_FEATURE_ACTIONS.GRANTED, …)`, line 454). Four distinct `grantedAt` values plus zero
audit rows is the opposite of that on both counts. The module platform's membership path is audited the
same way (`module-provisioning.service.ts` and `module-registry.service.ts` both inject `AuditService`).

The finding generalises, and it is the part that matters for §4: **on 2026-10-14 this environment was
repaired by hand three times — RBAC grants at 08:55, module memberships at 11:19, feature grants at 11:22
— and only the SUPER_ADMIN half of the first repair was completed.** The memberships and features were
finished (§2.4); the ADMIN, SECURITY_ADMIN and OPERATIONS_ADMIN grants were not, and nothing since has
noticed. Which is precisely why §3's root cause stayed live for fourteen days.

**A fifth write, still open.** One more instant has no declaring SQL anywhere in the tree: on
2026-10-26T11:56:39.262Z a single `RolePermission` row granted SUPER_ADMIN `announcements.manage` — a
permission created the same morning (08:16:48.484Z). The only references to that permission in code grant
it to **VISITOR**, temporarily, from an E2E fixture (`apps/api/prisma/fixtures/announcements-tenant-isolation.ts:42`,
whose sibling fixture still states "No role holds announcements.manage",
`apps/api/prisma/fixtures/announcements-e2e.ts:3`). One row, one transaction, no audit row, no ledger row:
the same shape as 08:55, at the scale of the one permission that existed. This phase records it as
**unattributed** and treats it as in scope for R1's reconciliation (R1 would produce the same row from the
declaration), not as something to explain away.

---

## 2. Declared versus held: the reconciliation matrix

The probe reconstitutes "declared" by executing the repository's **own** `declaredProvisioning()`, which
parses the 33 `*_seed_*` migrations and evaluates their `WHERE` clauses against the live catalogue — 58
statements: **47 `RolePermission`**, 5 `ModuleRegistrationTenant`, 6 `ModuleFeatureGrant`
(`replayStatements`). "Held" is read from the tables. Neither side is re-typed by hand.

### 2.1 The matrix

| Role | Hierarchy | Declared | Held | **Missing** | Unexpected | Ratio | Holders |
|---|---|---|---|---|---|---|---|
| SUPER_ADMIN | 0 | 75 | 75 | **0** | 0 | 0/75 | 6 (`admin@localhost` + 5 test users) |
| ADMIN | 1 | 64 | 16 | **52** | 4 (BLOG, allowed) | 52/64 | 2 (`dev-720f-hr-requester@dev.aria.local`, `dev-720f-requester2@dev.aria.local`) |
| SECURITY_ADMIN | 2 | 7 | 0 | **7** | 0 | 7/7 | **0** |
| OPERATIONS_ADMIN | 3 | 9 | 0 | **9** | 0 | 9/9 | **1** (`dev-720f-approver2@dev.aria.local`) |
| PARTNER | 10 | 0 | 0 | 0 | 0 | — | 0 |
| CUSTOMER | 11 | 0 | 0 | 0 | 0 | — | 0 |
| EMPLOYEE | 12 | 7 | 7 | **0** | 0 | 0/7 | 0 |
| VISITOR | 100 | 0 | 0 | 0 | 0 | — | 0 |

**68 grants are declared by the migrations and absent from the database.** SUPER_ADMIN is complete only
because of the unattributed 08:55 write of §1 — the migrations did not do it, and the seed did not do it.
EMPLOYEE is complete because all seven of its grants were declared by migrations applied *after* 10-14
(10-23 → 10-25), when roles already existed.

### 2.2 The 68, attributed to the migration that declares each one

Fifteen migrations declare them, and this is the exact list R1 must produce:

| Declaring migration | Role | Missing |
|---|---|---|
| `20260828093000_seed_admin_permission_grants` | ADMIN | 11 — the whole `admin.users.*` / `admin.roles.*` / `admin.audit.read` / `admin.analytics.read` / `admin.support.manage` set |
| `20260828093000_seed_admin_permission_grants` | OPERATIONS_ADMIN | 5 |
| `20260828093000_seed_admin_permission_grants` | SECURITY_ADMIN | 6 |
| `20260830130000_seed_survey_permission_grants` | ADMIN | 2 (`admin.surveys.manage`, `.results`) |
| `20260902120500_seed_ai_permission_grants` | ADMIN / OPERATIONS_ADMIN | 2 / 1 |
| `20260904120500_seed_integration_permission_grants` | ADMIN / OPERATIONS_ADMIN | 2 / 1 |
| `20260905120500_seed_module_permission_grants` | ADMIN / OPERATIONS_ADMIN | 2 / 1 |
| `20260905160000_seed_observability_permission_grants` | ADMIN / OPERATIONS_ADMIN / SECURITY_ADMIN | 1 / 1 / 1 |
| `20260912120600_seed_correspondence_permission_grants` | ADMIN | 3 |
| `20260916100100_seed_hr_permission_grants` | ADMIN | 6 (`hr.employees.*`, `hr.organization.*`, `hr.positions.*`) |
| `20260918130000_seed_hr_attendance_permission_grants` | ADMIN | 2 |
| `20260919120000_seed_hr_leave_permission_grants` | ADMIN | 2 |
| `20260923131000_seed_hr_mission_permission_grant` | ADMIN | 3 |
| `20260926100100_seed_commerce_permission_grants` | ADMIN | 6 |
| `20261002100100_seed_production_permission_grants` | ADMIN | 3 |
| `20261003160100_seed_financial_permission_grants` | ADMIN | 3 |
| `20261004160000_seed_financial_check_stage_permission_grants` | ADMIN | 4 |

Note the two entries that are easy to miss and that R1 fixes by construction: **`blog.read` for
SECURITY_ADMIN and for OPERATIONS_ADMIN**. Both are declared by `20260828093000`, both were impossible to
insert on 10-14 (the statement ran at 06:01:22, the BLOG catalogue did not exist until 06:02:08), and
`seed.ts` grants its own BLOG four only to ADMIN and SUPER_ADMIN. So "the BLOG allowance" covers four
grants, not six.

### 2.3 The four strict "unexpected" grants, named rather than excused

`compareSeedProvisioningExactly` in strict mode reports four grants the migrations do not declare:
`ADMIN -> blog.read/write/publish/delete`. They are **`seed.ts`'s own**, created and granted in the same
run that created the BLOG catalogue (`apps/api/prisma/seed.ts:109-149`), which is why the module's own API
takes an `allowedExtraGrants` parameter for them. With that allowance the difference is **68 missing, 0
unexpected** — i.e. there is nothing in this database that should not be there.

### 2.4 The contrast that identifies the root cause

| Provisioning family | Statements | Declared | Held |
|---|---|---|---|
| Role grants (`RolePermission`) | 47 | 75 for SUPER_ADMIN, 64 ADMIN, 9 OPERATIONS_ADMIN, 7 SECURITY_ADMIN, 7 EMPLOYEE | **68 missing** |
| Module memberships (`ModuleRegistrationTenant`) | 5 | 5 | **5** |
| Feature grants (`ModuleFeatureGrant`) | 6 | 6 | **6** |

The two tenant-scoped families are **complete**, and §1.6 shows why: they were finished by hand at
11:19:22 and 11:22:33 on 2026-10-14. The RBAC family was half-finished at 08:55 and then forgotten. The
asymmetry is not a difference in the SQL — all three families are `CROSS JOIN` inserts that matched zero
rows on 10-14 — it is a difference in **who noticed afterwards**.

### 2.5 What this costs today, operationally

- **OPERATIONS_ADMIN is a live, not latent, failure.** Its single holder
  (`dev-720f-approver2@dev.aria.local`) holds **0 of 9** declared permissions — including
  `admin.system.read`, `admin.support.manage` and the AI / integration / module / observability read gates.
  Any route gated on those answers 403 to the only person carrying the role.
- **ADMIN's two holders** hold 16 of 64: no `admin.users.read` (the gate on `GET /users/directory` and
  `GET /users/:id`), no `admin.roles.*`, no `hr.employees.*` / `hr.organization.*` / `hr.positions.*`, no
  `hr.leave.read` or `hr.leave.manage`, no `commerce.*` read/manage/approve, no `production.bom.*`, no
  `financial.check.*`, no `correspondence.*` — while `hr.leave.approve`, `hr.leave.read.self` and the other
  seven HR grants it *does* hold explain why the approve button worked and the leave list answered 403.
- **SECURITY_ADMIN has no holder at all**, so its 7 missing grants are latent — but they are the same
  defect and would surface the day the role is assigned.
- **Financial remit** (probe `financial`): all seven `financial.check.*` permissions are declared for
  ADMIN + SUPER_ADMIN and held **only by SUPER_ADMIN**. The Financial surface works for one account.
- A role row exists for every role (`hasRoleRow = true` for all eight) — so these are missing *grants*, not
  missing roles, and no 403 in this environment is caused by a missing role row.

---

## 3. Root cause: the grant halves of the 10-14 migrations matched zero rows

### 3.1 The mechanism, in one line of SQL

Every `*_seed_*` migration grants by **enumerating rows it does not own**:

```sql
INSERT INTO "RolePermission" (id, "roleId", "permissionId")
SELECT gen_random_uuid()::text, r.id, p.id
FROM "Role" r CROSS JOIN "Permission" p
WHERE r.name = 'ADMIN' AND p.name IN (…)
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
```

On a database where `"Role"` is empty, that `SELECT` produces **zero rows**, the `INSERT` succeeds, and
the migration is recorded as applied. No error, no warning, no ledger row. That is the entire defect: it
is a *silent no-op*, not a failure.

### 3.2 Why the roles were empty at that moment — measured, not assumed

`prisma/core/migrations` is applied by `db:migrate`; **nothing in this repository creates a `"Role"` or a
`"Tenant"` row except `prisma/seed.ts`**, and `db:migrate` runs *before* `db:seed` on every documented path.
The instants confirm the ordering to the millisecond (`p720h-f.sql` section T, `p720h-g.sql`, `p720h-i.sql`):

| Instant (UTC), 2026-10-14 | Event | Rows written |
|---|---|---|
| 06:01:22.690 → 06:01:24.081 | `migrate deploy` applies the seed family: 16 transactions | **60 `Permission` rows** |
| 06:01:23.864 → 06:01:24.053 | same run: `ModuleRegistration` rows | 5 |
| 06:01:22 → 06:01:24 | same run: every `RolePermission` / `ModuleRegistrationTenant` / `ModuleFeatureGrant` statement | **0** |
| **06:02:08.492** | `db:seed` — `Tenant` (1), `Role` (**8**), BLOG `Permission` (4), BLOG `RolePermission` (8) | 21 |
| 08:55:28.504 | the unattributed blanket SUPER_ADMIN grant (§1) | 60 |
| 11:19:22.9xx / 11:22:33.0xx | the unattributed tenant-scoped repairs (§1.6) | 4 / 4 |

The `Tenant` row is born at **06:02:08.492** and so are all eight `Role` rows — 44 seconds *after* the last
grant statement ran. Every `CROSS JOIN` in the seed family ran against two empty tables.

### 3.3 Proof that the grant SQL was there when it ran (the checksums)

The obvious alternative — "the grant statements were added to those migration files later, so they never
ran at all" — is **refuted** by `_prisma_migrations` itself
(`.tmp-720h-migration-checksums.cjs`):

- **72 rows** in the ledger; **70** recorded checksums match the sha256 of `migration.sql` on disk
  **byte for byte**. A migration file that had been edited after being applied would not match.
- The **2** that do not match are both `rolled_back_at IS NOT NULL` with `finished_at` NULL — abandoned
  first attempts, not applied migrations. A retry leaves both rows behind, which is what `p720h-k.sql` shows:

  | Migration | Abandoned attempt | Successful retry | Grants land |
  |---|---|---|---|
  | `20261017140100_seed_commerce_supplier_permission` | 2026-10-18T08:13:02.377, checksum `b865efdda58c` | 08:13:39.202 → .218, checksum `f0c813016690` = **the file on disk** | the 1+1 rows appear at **08:13:39.212**, inside that window |
  | `20261026120000_announcement_audience_attachments_reads` | 2026-10-26T11:38:05.105, checksum `cfd10237e6b9` | 11:39:35.595 → .743, checksum `eb8d1536ff80` = **the file on disk** | n/a (this migration inserts no grants) |

  So the *only* checksum mismatches in the cluster belong to rows that were never committed, and **every
  successfully applied migration matches the file on disk byte for byte** (70 of 72, with the two exceptions
  both superseded).
- Therefore: no successfully applied migration's SQL has been altered. The four `RolePermission` statements
  in `20260828093000_seed_admin_permission_grants` are **exactly** what executed at 06:01:22 — and they
  inserted nothing, because `"Role"` did not yet exist.

This is the difference between a hypothesis and a root cause: the SQL is proved present, the table is
proved absent, and the resulting row count is proved zero.

### 3.4 The repository already knew — and the fix landed six days too late

`apps/api/prisma/seed.ts:199-218` describes this defect in its own words:

> *"Every `*_seed_*` Core migration grants what it grants by ENUMERATING rows it does not own: 43 statements
> read `"Role"` / `"Permission"` and 11 enumerate `"Tenant"`. Nothing in this repository creates a `"Role"`
> or a `"Tenant"` row except this file, and `db:migrate` runs BEFORE `db:seed` on every documented path — so
> on a database that has never been seeded, every one of those `CROSS JOIN`s matched zero rows and the whole
> family of seed migrations applied as a NO-OP. A "successful" bootstrap then held 8 grants in total (this
> file's own BLOG four for ADMIN and SUPER_ADMIN) …"*

That is a precise description of the state measured in §2 — **8 grants** (4 + 4, §1.1) — and of the reason.
The correction is the replay that follows it (`replaySeedOwnedMigrationProvisioning`, line 219), which
executes the migrations' own SQL after the roles and tenant exist, and the certification that closes it
(`assertSeedProvisioningComplete`, `seed-migration-replay.ts:523-543`), which **throws** rather than report a
successful bootstrap:

> *"Q1: this database is INCOMPLETE — the migrations declare provisioning that is not present … Refusing to
> report a successful bootstrap for a database that cannot authorise its own administrator."*

The chronology of the fix is the whole story of why this database is still broken:

| When | What |
|---|---|
| 2026-10-13 18:12:01 +0330 | `6e4f4d3` — the last commit touching the seed path **before** the bootstrap |
| **2026-10-14 06:01–11:22Z** | the environment is migrated, seeded (8 grants), and repaired **by hand** three times (§1) |
| **2026-10-20 18:28:58 +0330** | **`5fde7d3`** introduces `replaySeedOwnedMigrationProvisioning` into `seed.ts` (`git log -S`, the only commit that does) — six days *after* the database was bootstrapped |
| 2026-10-20 → 2026-10-28 | `db:seed` is **never run against `core_db`** again. The replay therefore never executed on the database it was written for |

`seed.ts` (mtime 2026-10-20T14:05:37+03:30) and `seed-migration-replay.ts` (created 2026-10-20T14:18:09+03:30,
567 lines) are newer than every row in §2 that they would repair.

### 3.5 Why nothing noticed for fourteen days

Four reasons, each visible in the data rather than argued:

1. **The administrator worked.** The 08:55 blanket grant made SUPER_ADMIN whole, so every smoke test an
   operator runs on the bootstrap account passed. The broken roles were the ones nobody logged in as.
2. **The audit ledger records no provisioning.** It holds 1,480 rows; its role/permission census finds **3**,
   all `rbac_role_assigned`, and **0** role-permission events (`p720h-e.sql`, sections Q and R). A grant
   inserted outside the service layer writes nothing, so there was never a row to notice missing.
3. **`prisma migrate status` is clean.** All 72 rows are applied; the migrations that no-op'd are marked
   *succeeded*. Prisma cannot distinguish "inserted 0 rows and succeeded" from "inserted 11 and succeeded".
4. **The conformance check lives in a suite that is not part of the default run.** `assertSeedProvisioningComplete`
   runs inside `db:seed`; `compareSeedProvisioningExactly` backs `test/seed-conformance.e2e-spec.ts`
   (`npm run test:e2e:seed-conformance`). Neither is invoked by `npm run build`, `npm test`, or `db:migrate`
   — so a database that never seeds and never runs that one suite stays silently incomplete.

The first 403s investigated by 7.20F/7.20G are exactly this defect surfacing: an HR requester whose `ADMIN`
role could not read the leave list (`hr.leave.read` among the 52 missing) and a check-approver carrying a role
with no grants at all (`OPERATIONS_ADMIN`, 0 of 9). Neither was a code defect; both were the 2026-10-14 no-op,
noticed fourteen days later.

---

## 4. R1 — the controlled, idempotent repair (a plan, not an action)

**What it is.** Run the repository's **own** repair, unchanged: `db:seed`. It replays the migrations' grant
SQL after the roles and tenant exist, then certifies the result or throws. No new SQL is written, nothing is
hand-granted, and the declaration stays the single source of truth (it is parsed from `migration.sql` on
every run, so it cannot drift).

**What it would change, predicted exactly** (from §2, before anything runs):

| Role | Held now | After R1 | Rows added |
|---|---|---|---|
| SUPER_ADMIN | 75 | 75 | 0 |
| ADMIN | 16 | **68** (64 declared + 4 seed BLOG) | +52 |
| SECURITY_ADMIN | 0 | **7** | +7 |
| OPERATIONS_ADMIN | 0 | **9** | +9 |
| EMPLOYEE | 7 | 7 | 0 |
| **`RolePermission` total** | **98** | **166** | **+68** |

Zero rows removed, zero rows updated, `ModuleRegistrationTenant` and `ModuleFeatureGrant` untouched
(already complete, §2.4).

**Preconditions — all five must hold, or R1 does not run:**

1. **Wait for the 7.15 collection** (`sched_80d2c221-…`, due 2026-10-28T16:15:00Z, §7). `db:seed` writes no
   `AuditLog` row, so it cannot corrupt that task's digests — but the two phases should not share a window,
   because a reviewer must be able to read each one's before/after as its own.
2. **Preserve the interactive password.** `seed.ts:232-251` **re-hashes and overwrites** the bootstrap
   account's `passwordHash` on every run (`E2E_SUPERADMIN_PASSWORD || 'ChangeMe123!'`). The run must carry
   `E2E_SUPERADMIN_PASSWORD=<the current password>`, or the development login silently changes. This is the
   one genuine side effect of R1 and it is avoidable, not acceptable-by-default.
3. **Environment allowlist, explicitly.** `E2E_SEED_OPT_IN=1`, `E2E_SEED_ALLOWED_HOSTS=localhost`,
   `E2E_SEED_ALLOWED_DBS=core_db` — the seed refuses to run without all three (`seed.ts:32-78`).
4. **A captured baseline**: the 68-grant list (§2.2), `RolePermission` = 98, the four per-role counts, and a
   list of every existing `RolePermission.id` — so the reversal deletes exactly the *new* ids and nothing else.
5. **No second writer.** Confirm nothing else holds the database open with intent (the API may run; it writes
   no grants).

**Command.** `npm run db:seed` from the repository root (→ `apps/api` → `ts-node prisma/seed.ts`).

**Success criteria — all three:**

- The seed exits 0 **and** `assertSeedProvisioningComplete` passed (it throws otherwise, so exit 0 *is* the
  certification; this is the difference between R1 and a pile of `INSERT`s).
- `RolePermission` = 166 and the per-role counts equal the table above.
- The probe, re-run, reports `differenceWithSeedBlog = { missing: 0, unexpected: 0 }` — the exact measurement
  that produced §2.

**Reversal.** Delete the `RolePermission` rows whose ids are not in the pre-run id list (the 68 are the only
rows the run creates). One statement, reversible without a backup — which is why precondition 4 is a
precondition.

**Rejected alternatives, and why:**

| Alternative | Why not |
|---|---|
| 68 hand-written `INSERT`s | repairs today's list, drifts tomorrow; no certification; indistinguishable from the 08:55 write that caused this |
| `PUT /rbac/roles/:roleId/permissions` per role | **destructive replacement** — `deleteMany` then `createMany` (`permission.service.ts:343-353`), so it must carry the *complete* list or it deletes what it omits; and it cannot be used at all until R2 is fixed (§5) |
| Editing the 10-14 migrations | they are applied and checksum-verified (§3.3); editing them changes nothing in the database and breaks `migrate status` |
| A new migration that grants | migrations run **before** roles exist on a fresh database — that *is* the root cause (§3.1); a grant migration can only ever be a no-op on a fresh install |

**Go / no-go.** R1 is **GO on the analysis and NO-GO on execution** in this phase: it needs an operator
decision on precondition 2 (password) and a clean window after 7.15. Everything else is ready and measured.

---

## 5. R2 — the `permissionIds` identifier contract (a plan, not an action)

**The defect.** `UpdateRolePermissionsDto` requires UUIDs for identifiers that are not UUIDs
(`apps/api/src/auth/rbac/dto/rbac.dto.ts:35-39`):

```ts
export class UpdateRolePermissionsDto {
  @IsArray()
  @IsUUID('all', { each: true })     // ← the catalogue's ids are slugs
  permissionIds!: string[];
}
```

The schema's `Permission.id` is `String @id @default(uuid())` (`prisma/core/schema.prisma:394-399`), so a
*Prisma-created* permission id is a UUID — but the catalogue is created by migrations that insert **explicit
slug ids** (`'admin-users-read'`, `'financial-check-read'`, …). The probe measures the result:
**75 catalogue rows, 0 UUID-shaped, 75 slug-shaped** (`identifierContract`).

**The consequence, and why it matters to §1.** Under the global pipe (`apps/api/src/main.ts:27`, mirrored in
`apps/api/test/setup.ts:76`), any real set of catalogue ids fails validation, so the endpoint cannot repair a
grant that a migration declared. The one API path that exists for this purpose is therefore unusable for its
purpose — which is why this environment's authorization state has only ever been changed by SQL, by hand,
unrecorded (§1).

**Why the e2e suite has never caught it.** `49s-closeout.e2e-spec.ts:225-243` creates the permissions it then
posts, **without an explicit id** — `prisma.permission.create({ data: { name, displayName, domain } })` — so
those ids are UUIDs from the schema default, and `expect(res.status).toBe(200)` at :376-388 passes while never
once posting a catalogue id. The suite is green about a contract it does not exercise. That is a conformance
gap to close, not a guarantee to cite.

**Plan (source change; not made here):**

1. Relax the decorator to what the column actually is: `@IsArray() @IsString({ each: true }) @IsNotEmpty({ each: true })`,
   keeping the foreign key as the real validator (an unknown id already fails on insert).
2. Add the regression case the suite lacks: post a **slug** id read from the live catalogue, expect 200, and
   restore the row.
3. Document the replacement semantics (`deleteMany` + `createMany`, `permission.service.ts:343-353`) in the
   DTO's doc comment — so nobody "adds a grant" with a one-element array and silently deletes the rest.
4. Keep R2 **out of R1's path**: R2 makes the endpoint honest; it does not repair data, and repairing 68 grants
   through a destructive replacement endpoint is strictly worse than R1.

**Go / no-go.** R2 is **GO on the analysis, needs approval to implement** (a production source + test change,
outside this phase's read-only remit). It is **not** a prerequisite for R1.

---

## 6. HR readiness (`F-720F-1`) — retained, not re-opened, and now bounded against R1

The 7.20F/7.20G conclusion stands unchanged and this phase took no action on it:

| Item | Conclusion (7.20G §1, §3.3, §11) |
|---|---|
| `ApproveLeaveRequestDto.reason` (`apps/api/src/modules/hr/dto/leave-approval.dto.ts:80-86`) | **the field IS optional by contract; the DTO is wrong** — it carries `@IsString() @MinLength(1) @MaxLength(500)` and **no `@IsOptional()`**, so the global pipe validates `undefined` and the approve button's `{}` payload answers `422` |
| Fix | one `@IsOptional()`, with `@MinLength(1)` retained on rejection — optional, **not loosened**. A source change; deliberately not made |

What this phase adds is a **boundary** the earlier reports could not draw: the two defects are independent, and
each hides the other's absence in a different place.

- `RolesGuard` runs **before** the validation pipe, so a caller who lacks the gate answers `403` and never
  reaches the DTO. `ADMIN` holds `hr.leave.approve` and `hr.leave.read.self` (both in its 16) so the approve
  route *is* reachable today — which is exactly how 7.20F saw the `422` — while it does **not** hold
  `hr.leave.read`, `hr.leave.manage` or `hr.employees.read` (three of its 52 missing, §2.2), so the *listing*
  and *management* surfaces it also needs answer `403` no matter what the DTO says.
- Therefore: **`@IsOptional()` does not make HR approval work for an administrator** (the list stays `403`), and
  **R1 does not make it work either** (the approve payload still fails validation with `{}`). Both are needed,
  in either order, and neither should be reported as "HR is fixed" on its own.

---

## 7. The scheduled 7.15 collection — still PENDING, and still untouched

The one-time read-only collection registered by PHASE 7.15 is **enabled, pending, and unmodified**:

| Field | Value |
|---|---|
| `scheduleId` | `sched_80d2c221-1b6d-4da0-8f44-83a3fb59487a` |
| Name | PHASE 7.15 follow-up - historical outbox outcome collection (read-only) |
| `nextRunAt` | `1793204100000` = **2026-10-28T16:15:00Z** (19:45 local) |
| Enabled / mode | `true` / `act` |

Its report (`docs/reports/PHASE-7.15-HISTORICAL-OUTBOX-OUTCOMES.md`, 283 lines) still carries §11's table at
**0 of 9 recorded, 9 of 9 `PENDING BY SCHEDULE`, 0 failures** — a statement about the *schedule*, not about the
patch, and it remains true: this phase's measurement clock (13:31:53Z) precedes the due time by 2 h 43 min.

**This phase did not run, trigger, reschedule or otherwise modify that task**, and R1 must not run inside its
window (§4, precondition 1). The 7.15 table stays `PENDING` until the collection run itself fills it.

---

## 8. What should happen next, in order

1. **Do nothing to `core_db` before 16:15Z.** The 7.15 collection owns that window.
2. **Decide precondition 2 of R1** — the value of `E2E_SUPERADMIN_PASSWORD` for the repair run, so the
   development login is preserved rather than silently reset.
3. **Run R1** (§4) with the baseline captured, then re-run the probe: the success signal is
   `missing 0 / unexpected 0`, `RolePermission = 166`, and per-role counts 75 / 68 / 7 / 9 / 7.
4. **Fix `F-720F-1`** (one `@IsOptional()`) and verify HR approval live. It is independent of R1, and neither
   alone makes HR work — the DTO fix clears the `422`, R1 clears the `403` on the listing surfaces (§6).
5. **Fix R2** (§5) and add the missing slug-id regression case, so the endpoint stops being a dead letter and
   starts being a tested contract.
6. **Close the durable gap, not just the data gap.** Put `npm run test:e2e:seed-conformance` in whatever gate a
   new environment must pass — it is the only check in the repository that fails when a database is
   provisioning-incomplete, and it is currently opt-in.
7. **Record the provenance limit where the environment lives.** The database cannot name the writer of the
   2026-10-14 writes (§1.4); a one-line note in the environment's own handover is the only durable place that
   fact can survive.

---

## 9. What this phase does **not** claim

- Not that the actor behind the 08:55:28.504Z write is identified. §1.5 says the opposite, and says why no
  further evidence exists in this cluster.
- Not that the write was improper in intent. It made the bootstrap account work; it is the *absence of a record*,
  and the partial scope (SUPER_ADMIN only), that are the defects.
- Not that R1 will end all 403s. It restores declared **grants**; `UserRole` assignments are a separate axis
  (today: SUPER_ADMIN 6 holders, ADMIN 2, OPERATIONS_ADMIN 1, every other role 0).
- Not that RBAC is otherwise healthy: R2 remains a live contract defect, and module **entitlements** (which gate
  tenants, not users) are a different question — they are complete for this tenant (§2.4).
- Not that the fifth write (§1.6) is explained. It is recorded, dated, and left open.
- Not that the four `ADMIN -> blog.*` grants are wrong. They are `seed.ts`'s, and they are the reason the
  module's own comparison takes an allowance instead of a hard-coded exception.
- Not any Production or platform-wide acceptance. Every measurement is `core_db` on the Development stack,
  tenant `tenant-test-1`, and nothing here is evidence about any other database.
- Not that the 7.15 actor-identity defect is closed at the data level. It is still pending by schedule (§7).

---

## 10. Writes and artifacts of this phase

**Writes to data: none.** No `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `RETURNING` or `FOR UPDATE` was issued;
every SQL artifact is `SELECT`-only and runs under `BEGIN READ ONLY` with `ON_ERROR_STOP=1`; the probe's
adapter exposes nothing but `$queryRawUnsafe`. No migration, seed, backfill, relay pass, test suite or service
action was executed — no `pm2` command, no API restart. No `git` state-changing command: HEAD is still
`6ebdb4c` on `ui-redesign`, and nothing was staged, committed, stashed or checked out.

The working tree was **already** carrying extensive uncommitted work from earlier phases when this phase
started; that is pre-existing and untouched. This phase's own filesystem writes are exactly the files listed
below and nothing else.

**Files written:**

| Path | Purpose |
|---|---|
| `docs/reports/PHASE-7.20H-RBAC-PROVENANCE-AND-RECONCILIATION.md` | this report |
| `.tmp-720h-reconcile.cjs`, `.tmp-720h-reconcile.json` | the read-only reconciliation probe and its 30,167-byte output |
| `.tmp-720h-migration-checksums.cjs` | the `_prisma_migrations` checksum comparison (§3.3) |
| `.tmp-720h-env-identity.cjs`, `.tmp-720h-summarize.cjs` | connection identity (password masked) and JSON summariser |
| `%TEMP%\p720h-e.sql` … `p720h-l.sql` | the eight read-only SQL probes (e, f, g, h, i, j, k, l) cited throughout |

The `.tmp-720h-*` files are untracked scratch, kept so every number in this report can be reproduced; they
contain no secret (the password is never printed, only its length) and may be deleted.
