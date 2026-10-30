# PHASE 7.21 - STEP 5: A3 AUTHORIZATION, GRANT PROVENANCE, AND THE OWNER DECISION SET

**Status: INVESTIGATION ONLY - no implementation, no publish, no grant, no database write, no service lifecycle action.**

Charter: `docs/PHASE-7.21-EXECUTION-PROMPT.md` (step 4's A3 gate, carried into step 5). Previous step:
`docs/reports/PHASE-7.21-STEP-4-SEMANTICS-AND-GATES.md`. Predecessor in the 7.20 series:
`docs/reports/PHASE-7.20H-RBAC-PROVENANCE-AND-RECONCILIATION.md`.

Evidence: `docs/evidence/phase-7.21/inventory.json` (the `step_5` section) - probe `.tmp-721-a3-authz.cjs` ->
`.tmp-721-a3-authz.json`. Repository `E:\Ariya-Dev` - branch `ui-redesign` - HEAD `6ebdb4c`.

This step opened at `2026-10-28T17:28:54.918Z` (the first probe run, `20:58:54+03:30`) and closed with the
measurement in §I.

Step 4 recorded A3 as **BLOCKED - OWNER DECISION REQUIRED** on the strength of a source read: the permission row
exists, but "no `RolePermission` insert for it in any of the 126 SQL files". This step was allowed one new
thing - a **read-only** look at the database - and it changes the answer. That blocker is gone. A different,
narrower question is what remains, and §B5 states plainly what did not move.

---

## A. What this step did

Every command was read-only. The only writes are the three declared artifacts: the probe, its JSON output, and
this report. No command touched source, tests, migrations, seed, runtime, or data - and because nothing under
`apps/**` was touched, the `nest start --watch` process behind PM2 job `ariya-api` was never reloaded.

| # | command (abridged) | exit | what it settled |
|---|---|---|---|
| 1 | `git rev-parse --abbrev-ref HEAD` - `--short HEAD` - `git status --porcelain` (count-classified) | 0 | branch `ui-redesign`, HEAD `6ebdb4c`, **1022** porcelain entries (`263` M, `4` D, `755` ??, `0` staged) **before** this report existed |
| 2 | repo-wide `Select-String` for `announcements\.manage` and `ANNOUNCEMENTS_MANAGE` over `*.ts,*.tsx,*.sql,*.json,*.js,*.cjs` (excluding `node_modules`, `.next`, `dist`, `.git`) | 0 | every mention with `file:line`; **24** of them sit under `apps/` and exactly **one** is SQL (`migration.sql:25`) |
| 3 | `Get-Content .../20260828093000_seed_admin_permission_grants/migration.sql` (lines 36-72) | 0 | the SUPER_ADMIN statement's predicate and the ADMIN name list, verbatim |
| 4 | `apps/api/package.json` script read + `Get-ChildItem` for `seed*` / `replay*` sources | 0 | `db:seed` = `ts-node prisma/seed.ts` (:37); the replay module exists |
| 5 | `Read` `prisma/seed-migration-replay.ts`, `prisma/seed.ts` (:1-60 and the admin block), `test/global-setup.ts`, `jest-e2e.json` | 0 | what a seed run does, in what order, and under which guards |
| 6 | `Read` `roles.guard.ts` (:30-110), `core-permission-source.ts` (all 47 lines), `permission.service.ts` (:55-100) | 0 | the exact runtime chain from `@Roles()` to a `RolePermission` row |
| 7 | `Read` `announcement.controller.ts` (all 72 lines) | 0 | the complete route surface, gated and ungated |
| 8 | `Select-String` for `getPermissionsForRole` and `ROLE_PERMISSIONS` over `apps/api/src` (specs excluded) | 0 | whether `constants/roles.ts` is on any authorization path today |
| 9 | `Read` `.tmp-720g-timeline.json` (UTF-16) - `grantsByInstant` + `migrations` | 0 | an independent machine record of every `RolePermission` write instant |
| 10 | `Read` `.tmp-720h-reconcile.json` - `matrix`, `differenceStrict`, `probe`, `readOnly` | 0 | the declared-vs-held matrix measured on 10-28: `SUPER_ADMIN` 75/75, `missing: []` |
| 11 | `Read` `PHASE-7.20H` (lines 70-100, 205-300) | 0 | that this row is already recorded there as §1.6, "unattributed" |
| 12 | `node .tmp-721-a3-authz.cjs` - **five runs**, each inside `BEGIN READ ONLY` | 0 | the facts in §B, §D, §E and §G |
| 13 | `Get-Content apps/api/.env` filtered to **key names only**, values never printed | 0 | the probe's target is the same `CORE_DATABASE_URL` the API resolves at boot |

Files read in cited regions: the two migrations named above, `prisma/seed.ts`, `prisma/seed-migration-replay.ts`
(`:1-52`, `:480-567`), `prisma/fixtures/announcements-e2e.ts`, `prisma/fixtures/announcements-tenant-isolation.ts`,
`test/global-setup.ts`, `jest-e2e.json`, `auth/rbac/guards/roles.guard.ts`,
`auth/rbac/services/core-permission-source.ts`, `auth/rbac/services/permission.service.ts`,
`auth/rbac/constants/permissions.ts`, `auth/rbac/constants/roles.ts`, `auth/auth.service.ts` (`:128-175`),
`announcements/announcement.controller.ts`, `announcements/announcement.service.ts` (`:20-40`, `:140-236`),
`announcements/announcement.controller.spec.ts`, `docs/reports/PHASE-7.20H-...md`, `.tmp-720g-timeline.json`,
`.tmp-720h-reconcile.json`.

---

## B. The answer, in the order the questions were asked

**B1. Does any identity hold `announcements.manage` in the database this environment uses?**

**YES - six of them.** The database is `core_db`, read as `aria_user` through the `CORE_DATABASE_URL` in
`apps/api/.env` - the same connection string the API resolves at boot. `Permission` holds 75 rows and the row
`id = 'announcements-manage'`, `domain = 'ADMIN'` is present. **Exactly one role holds it - `SUPER_ADMIN`** -
through exactly one `RolePermission` row (`id = 2049d585-c217-49bf-9c5f-d5f7c1b15af5`). Six user identities
join to it (§D). `VISITOR`, `ADMIN`, `SECURITY_ADMIN`, `OPERATIONS_ADMIN`, `EMPLOYEE` and every other role hold
it nowhere.

**B2. Is that grant a repository-declared thing, or an orphan?**

**Declared - by predicate, not by name.** `apps/api/prisma/core/migrations/20260828093000_seed_admin_permission_grants/migration.sql:42-50`
grants SUPER_ADMIN *every permission in the catalogue* with no name list at all:

```sql
-- SUPER_ADMIN: every permission in the catalogue. Matches
-- ROLE_PERMISSIONS[SUPER_ADMIN] in src/auth/rbac/constants/roles.ts, which is
-- the full set.
INSERT INTO "RolePermission" (id, "roleId", "permissionId")
SELECT gen_random_uuid()::text, r.id, p.id
FROM "Role" r
CROSS JOIN "Permission" p
WHERE r.name = 'SUPER_ADMIN'
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
```

`announcements.manage` is a catalogue row, so that statement covers it by construction. Step 4's literal scan
was correct and incomplete: it searched for the string, and the repository never writes the string (§C).
Verified independently: 7.20H's own reconstruction of the declarations - the repository's `declaredProvisioning()`
executed through ts-node, not a re-typed list - reports **SUPER_ADMIN declared 75, held 75, missing `[]`**
(`.tmp-720h-reconcile.json` `matrix`), and its strict comparison reports **0 unexpected** grants once
`seed.ts`'s own four BLOG grants are named (`.tmp-720h-reconcile.json` `differenceStrict`;
`PHASE-7.20H-...md:282-288`).

**B3. Then why is the row *present*, if no migration ran that could insert it?**

That is the provenance question, and it stays **open** - §E. It is a different question from B1/B2, and the
distinction is the point of this step: **B1/B2 decide whether the capability is legitimate; §E asks who wrote
one row.** 7.20H reached that exact split first (`PHASE-7.20H-...md:215-223`); this step confirms its
measurements and narrows the candidates from three to one, without naming an author.

**B4. Is A3 unblocked?**

**Its authorization half is resolved: yes.** A3 asked whether any identity is *demonstrably authorized* to
publish. Six are, one of them is the seeded development super-admin whose address is verified, and the runtime
chain that turns that grant into a permitted request is proved line by line in §D. What is left is not a
permission gap but **four owner decisions** (§H): whether to execute at all, with whose credential, against
which rows, and what happens to those rows afterwards. No read-only phase may take any of the four.

**B5. What did NOT change.**

Nothing was published. No grant was written, corrected or re-created. No role, user, permission or
`RolePermission` row was inserted, updated or deleted. The tenant's `DRAFT` announcement is still a `DRAFT`.
The API was not restarted, and its source was not touched.

---

## C. Source-defined versus DB-granted: the two declarations, and the one that is missing

### C.1 Every mention of the permission in the tree (measured, not recalled)

24 lines **under `apps/`** mention `announcements.manage` or `ANNOUNCEMENTS_MANAGE` (source, tests, fixtures and
migrations - counted by command 2, which also caught this phase's own artifacts: the inventory's step 4 line,
`.tmp-720G`, `.tmp-720H` and this step's probe). Grouped by kind:

| Kind | Where | What it does |
|---|---|---|
| **Catalogue declaration (SQL)** | `prisma/core/migrations/20261026090000_organization_announcements/migration.sql:24-27` | inserts the **`Permission` row only** (`ON CONFLICT (name) DO NOTHING`). No `RolePermission` anywhere in the file. |
| **Constant** | `src/auth/rbac/constants/permissions.ts:8` | `ANNOUNCEMENTS_MANAGE: 'announcements.manage'` |
| **Route gates** | `announcement.controller.ts:22, 28, 34, 46, 57, 68` | six `@Roles(Permissions.ANNOUNCEMENTS_MANAGE)` write/management routes |
| **Service-level gate** | `announcement.service.ts:32` | the management list re-checks the permission inside the service |
| **Attachment gates** | `announcement-attachment.service.ts:29, 92` | upload / manager-visibility checks |
| **Client gates** | `web/src/components/core/CoreAnnouncements.tsx:130, 141, 153` | render the management view only when the permission is in the client's list |
| **Tests** | `announcement.controller.spec.ts:13`, `announcement.service.spec.ts:40, 128`, `CoreAnnouncements.spec.tsx:70, 77, 90` | metadata and behaviour assertions |
| **Fixtures** | `prisma/fixtures/announcements-e2e.ts:3`, `announcements-tenant-isolation.ts:3, 42` | a claim, and a temporary VISITOR grant |
| **Its own comment** | `src/preferences/nav-catalogue.ts:80` | "workspace behind `announcements.manage` server-side" |

**The finding, stated as a method:** step 4's claim - "no `RolePermission` insert for it in any of the 126 SQL
files" - is **literally true** and is exactly what a literal search can ever prove. The declaration that makes
the grant legitimate is a statement whose *`WHERE` clause names no permission*, so no search for
`announcements.manage` can find it (§B2). One statement in this repository grants by **predicate**: every
permission in the catalogue. That is why "the string is absent" and "the grant is declared" are both correct.

### C.2 The declaration that *is* missing - and it is a real defect

`constants/roles.ts` mirrors the catalogue for the roles, and it does **not** know this permission: 195
`Permissions.*` entries, none of them `ANNOUNCEMENTS_MANAGE` (§A command 2; the array ends at the HR entries,
`:392-403`). The file states the contract it has just broken, in its own words:

- `constants/roles.ts:119-133` - the F1 mirror: the catalogue claim "SUPER_ADMIN holds the whole catalogue"
  **must be true in BOTH places** (constants *and* migration), and the omission is named an oversight;
- `20260828093000_.../migration.sql:42-44` - the migration comment says it matches
  `ROLE_PERMISSIONS[SUPER_ADMIN]` in `constants/roles.ts`, "which is the full set".

Announcements repeated the F1 oversight in the opposite direction from the one the comment describes: the
migration's copy stayed true (it is permission-agnostic), the constants copy did not. **This is a mirror defect,
not an authorization gap**, and it is inert at runtime today - `getPermissionsForRole` (`constants/roles.ts:434`)
has **no call site** in `apps/api/src` outside its own file, and the only import of that module in production
code is `RoleHierarchy` (`hierarchy-validation.service.ts:9`). Authorization is read from the tables
(`permission.service.ts:63-86`), which is why the DB row decides and the constants file does not.

Consequence for the acceptance record, stated plainly: **the fixtures' claim is now false for this database.**
`prisma/fixtures/announcements-e2e.ts:3` says "No role holds announcements.manage, so the MANAGER write path is
out of [scope]", and `announcements-tenant-isolation.ts:3, 42` grants the permission to VISITOR *temporarily*
on the same belief. Any conclusion built on that sentence - including "the manager write path cannot be
exercised in this environment" - has to be re-derived. This report changes no fixture.

### C.3 ADMIN is *not* granted it, and that is by declaration too

`20260828093000_.../migration.sql:52-66` grants ADMIN from a **fixed name list** (`admin.users.*`,
`admin.roles.*`, `admin.audit.read`, `admin.analytics.read`, `admin.support.manage`) that does not include
`announcements.manage`, and no other migration names it (command 2). So the only role the repository grants this
permission to - by predicate or by name - is **SUPER_ADMIN**. Measured against the database, that is exactly
what is there: one `RolePermission` row, role `SUPER_ADMIN`, no second row.

---

## D. The six identities, and the exact chain that makes the grant effective

### D.1 Measured holders (read as a join, never inferred from a role name)

`UserRole -> Role -> RolePermission -> Permission WHERE p.name = 'announcements.manage'`, from
`.tmp-721-a3-authz.json` `identitiesHolding`:

| identity | tenant | `User.status` | `emailVerified` | via role | grant instant |
|---|---|---|---|---|---|
| `admin@localhost` | `tenant-test-1` | `EMPLOYEE` | **true** | `SUPER_ADMIN` | 2026-10-26T11:56:39.262Z |
| `a-rt55m-mvpq5mu1@aria.test` | `tenant-test-1` | `EMPLOYEE` | false | `SUPER_ADMIN` | 2026-10-26T11:56:39.262Z |
| `a-rt64b-mvpryvyx@aria.test` | `tenant-test-1` | `EMPLOYEE` | false | `SUPER_ADMIN` | 2026-10-26T11:56:39.262Z |
| `m-rt64b-mvpryvyx@aria.test` | `tenant-test-1` | `EMPLOYEE` | false | `SUPER_ADMIN` | 2026-10-26T11:56:39.262Z |
| `o-rt55m-mvpq5mu1@aria.test` | `tenant-test-1` | `EMPLOYEE` | false | `SUPER_ADMIN` | 2026-10-26T11:56:39.262Z |
| `p-rt55m-mvpq5mu1@aria.test` | `tenant-test-1` | `EMPLOYEE` | false | `SUPER_ADMIN` | 2026-10-26T11:56:39.262Z |

The role side is identical for all six because there is **one** row: they hold the permission *because
SUPER_ADMIN holds it*, not because anyone granted it to them. `SUPER_ADMIN` has six holders in this database
(`superAdminHolders`), and they are the same six - so **every SUPER_ADMIN identity in this environment is
authorized to publish**, and nobody else is.

`admin@localhost` is the seed's own super-admin: `id = 'super-admin-user'` (`prisma/seed.ts:239`,
"GAP-8: an OPAQUE platform identity - it is not re-keyed"), created 2026-10-14T06:02:08.492Z by `seed.ts` in the
same run that created the BLOG catalogue. Its credential is a **documented development default**, and the seed
says so about itself (`seed.ts:11-21`: a super-admin with a documented default password, a development/test
bootstrap, no supported production path, refused outright under `NODE_ENV=production`). This report does not
read or print it. The other five are fixture-created addresses (`*.aria.test`) with `emailVerified = false` and
credentials this phase does not know.

`User.status` is `EMPLOYEE` for all six, which is the normal value: in this enum `EMPLOYEE` is not "an employee
rather than an administrator" - it is the status the seed and the admin paths set. There is **no status gate on
the login path** in any case: `auth.service.ts:128-138` validates with `bcrypt.compare` against
`user.passwordHash` and nothing else, and `:140-171` mints the token from `id`, `email`, `tenantId`,
`tokenVersion` plus the effective permissions.

### D.2 Why a DB row is decisive (the chain, line by line)

1. `announcement.controller.ts:12` - `@UseGuards(JwtAuthGuard)` on the controller, then on each write route
   `@Roles(Permissions.ANNOUNCEMENTS_MANAGE)` (`:22, 28, 34, 46, 57, 68`). `announcement.controller.spec.ts:13`
   asserts that metadata is on every method.
2. `roles.guard.ts:52-64` - the guard reads metadata under the key **`'roles'`** (the key `@Roles()` writes) and
   `:66-69` allows the route through when no permissions are required. There is **no SUPER_ADMIN bypass and no
   role-name shortcut anywhere in the guard**: a role name alone grants nothing.
3. `roles.guard.ts:86-101` - the decision is made by the **port**:
   `permissionSource.getEffectivePermissions(user.sub, user.claims ?? null)`, then
   `requiredPermissions.some(p => userPermissions.includes(p))`, otherwise `403 Insufficient permissions`.
4. `core-permission-source.ts:41-45` - trust level decides: an **asymmetric** token's permissions are its `perm`
   claim and nothing else; anything else (the legacy HMAC bridge, which is what this environment issues) falls
   through to `permissions.getUserPermissions(userId)`.
5. `permission.service.ts:63-86` - that reads `UserRole -> Role -> permissions -> permission.name` from the
   tables - i.e. **the `RolePermission` row this report measured is the authority**, cached for 15 minutes
   (`:25`, `:100`) for the HMAC path, and re-minted at every login from the same port (`auth.service.ts:163`).
6. `announcement.service.ts:27-36` - even after the guard, the service re-derives the actor's tenant and, for
   management calls, re-checks the permission (`:32`), so a token whose claims were stale fails closed.

So the answer to A3 is not "a role name suggests it" but "a row exists; the guard asks the tables; therefore the
request is authorized". The 15-minute cache is the only timing caveat: a grant written now becomes effective
within that window, and immediately for a freshly minted token.

---

## E. Provenance of the single row: what is excluded, and what is left

### E.1 The row, measured

`RolePermission.id = 2049d585-c217-49bf-9c5f-d5f7c1b15af5`, role `SUPER_ADMIN`, permission
`announcements-manage`, `createdAt` stored as the **naive** value `2026-10-26T11:56:39.262` in a column whose
type the probe read as `timestamp without time zone`. A ±2-second window around that instant contains
**exactly one** `RolePermission` row - this one. The catalogue row it points at was stored `08:16:48.484` the
same morning. (The timezone reading is settled in §J; the naive value *is* the UTC instant.)

### E.2 Candidate authors - two of the three are excluded by evidence

**(a) A migration application: EXCLUDED.** 38 seed/announcement ledger rows were measured. The two that could
matter both fail:

- `20260828093000_seed_admin_permission_grants` - the only statement in this repository that grants SUPER_ADMIN
  the whole catalogue - was applied **once**, `2026-10-14T06:01:22.683Z -> 2026-10-14T06:01:22.694Z`,
  `applied_steps_count = 1`, with no retry entry. That is **twelve days before** the permission row it would
  have to insert (10-26T08:16:48.484). At the only instant it ran, the row did not exist to be granted.
- `20261026090000_organization_announcements` was applied `10-26T08:16:48.480Z -> .520Z`, and its own window
  **contains** the permission row's `.484Z` - consistent, and expected: that migration is what creates the
  permission. Its file inserts a `Permission` row and nothing else (`migration.sql:24-27`), so it cannot be the
  author of a `RolePermission` row three hours later.
- Nothing in the ledger starts anywhere near `11:56:39`. The nearest recorded activity is the
  announcement-attachments migration: an attempt at `11:38:05.105Z` whose `finished_at` is **NULL** (a failed
  run, `applied_steps_count = 0`), then a successful application at `11:39:35.595Z -> .743Z`.

**(b) A `db:seed` replay: EXCLUDED**, by the same argument 7.20H used for the 08:55 write
(`PHASE-7.20H-...md:247-248`). `db:seed` is `ts-node prisma/seed.ts` (`package.json:37`), the seed imports the
replay (`seed.ts:3-6`), and the replay executes the `*_seed_*` statements **verbatim** - all 47 role-grant
statements among them (`seed-migration-replay.ts:35-52`, and `:6-33` for why: the seed is the only actor that
runs after the roles exist). Had those statements run at `11:56:39.262`, SUPER_ADMIN would have gained its one
missing row **and the other roles would have been completed in the same pass** - at that instant ADMIN was 52
declared grants short, SECURITY_ADMIN 7 of 7, OPERATIONS_ADMIN 8 of 9, and they still are
(`.tmp-720h-reconcile.json` `matrix`, measured 2026-10-28). One row appeared; nothing else did. The seed's own
completion check would also have refused to report success on a database that incomplete
(`seed-migration-replay.ts:523-543`). **Residual, stated rather than hidden:** this excludes a *full, committed*
replay; it does not exclude a replay aborted mid-family, which no read-only evidence can distinguish - and that
scenario would still be a reproduction of the declared statement, not a new capability.

**(c) A targeted single-row INSERT: NOT EXCLUDED.** One row, one transaction, no ledger row, no audit row -
the identical shape of the 08:55 write 7.20H documented, in an environment whose own history shows hand-repair:
7.20H §1.5-§1.6 records the module memberships and feature grants of 2026-10-14 as completed by hand at
11:19:22 and 11:22:33, and the 60-row RBAC repair at 08:55 as unattributed. This step read no shell history, no
CI log, and no git reflog for it; a read-only phase cannot, and this one did not try.

### E.3 Two earlier artifacts record the same instant independently

`.tmp-720g-timeline.json` (`grantsByInstant`, all 19 instants of `RolePermission` history) ends with:
`2026-10-26T11:56:39.262Z - SUPER_ADMIN - n=1 - announcements.manage`. `.tmp-720h-reconcile.json` carries the
declared-vs-held matrix that lists it in a complete SUPER_ADMIN set (`75 / 75 / missing []`), and
`PHASE-7.20H-...md:215-223` names it **"A fifth write, still open"**: "One row, one transaction, no audit row,
no ledger row: the same shape as 08:55, at the scale of the one permission that existed." This step confirms
that sentence with a fresh measurement and can add nothing to its verdict beyond narrowing (a) and (b) to
certainty.

### E.4 The discriminator that did work: the audit trail

`AuditLog` inside ±5 minutes of the grant contains **exactly one row**: a `login` (`resourceType = 'auth'`) at
`11:58:28.683` by `userId = super-admin-user` - which is `admin@localhost` (`prisma/seed.ts:239`). In other
words the seeded super-admin authenticated **109 seconds after** the row was written.

Every role/permission-shaped audit action this database has ever recorded is **3 rows of `rbac_role_assigned`,
all on 2026-10-28 between 09:00:27 and 09:07:50** (the 7.20F/7.20J HR work). So the API's audited grant path did
**not** write this row: when that path writes, it leaves an audit row, and there is none here. The write was
either unaudited by construction (raw SQL) or made by something that does not audit.

The login is a **sequence fact, not attribution**. It shows the dev super-admin was active in that minute, which
fits both (b)-style and (c)-style action, and it names no author. It is recorded because it is the only human
trace anywhere near the instant.

### E.5 Why this does not hold A3 hostage - and why it is not waved away

- **It does not change the authorization state.** The row is exactly the row the declared SUPER_ADMIN statement
  produces, and the repository's own strict comparison reports **0 unexpected** grants once `seed.ts`'s four BLOG
  grants are named (`PHASE-7.20H-...md:282-288`). Nobody gained a capability the catalogue does not already
  declare for SUPER_ADMIN. A3 is about whether publishing is authorized; that answer is §D and it does not depend
  on who typed the row.
- **It is still a real debt.** One row written by no recorded actor, in a database where 7.20H already found 68
  declared grants absent and one 60-row repair unattributed. It is an integrity/provenance item, already assigned
  by 7.20H to the R1 reconciliation, and this step confirms its measurement and its scope. Nothing measured here
  shows an intrusion; what it shows is an **unrecorded write**, which is a different problem.
- **It must not be repeated by accident.** If A3's execution needs a publisher granted the permission by hand,
  the exercise adds to exactly this debt. The declared path for catalogue grants is the migration set plus the
  seed's replay of it (`seed-migration-replay.ts`), and the missing half on the constants side is §C.2.

---

## F. A3, status by status

| Field | Before this step (step 4) | After this step |
|---|---|---|
| A3 - publishing identity | **BLOCKED - OWNER DECISION REQUIRED**, on the strength of a source read | **AUTHORIZATION RESOLVED; OWNER DECISION REQUIRED (4 items)**, on database evidence |
| Is any identity authorized? | UNKNOWN - "DB data this phase is not authorised to read" | **YES - 6 identities; all SUPER_ADMIN holders, in `tenant-test-1`** |
| Which role holds the permission? | none declared by name | **SUPER_ADMIN**, by the catalogue-wide predicate (`migration.sql:42-50`) - 1 row |
| Which identities are usable? | UNKNOWN | `admin@localhost` (verified e-mail, documented dev credential). The other five are fixtures with `emailVerified = false` and unknown credentials |
| Provenance of the grant | not examined | **unattributed**, with (a) migrations and (b) a full seed replay excluded - §E |
| What A3 would write | not enumerated | 4 rows total for create-then-publish - §G |
| Can the result be undone? | not examined | **No, not through the API** - §G2 |

**A3 is therefore re-stated as: executable once the owner answers §H; blocked on nothing technical.**

---

## G. What an A3 execution would write, and what cannot be undone

### G.1 The write set, exactly (default audience)

A create-then-publish of one announcement, with the audience left at its default, is **four rows and one
in-memory fan-out**:

| Step | Effect on data | Citation |
|---|---|---|
| `POST /announcements` | **1 `Announcement`** row (tenant from the actor, status `DRAFT`, `audienceMode` defaulting to `ALL`) + **1 `AuditLog`** row (`announcement.created`, `resourceType: 'announcement'`) | `controller.ts:27-31`, `service.ts:140-149`, `:131-138`, `:97-98` |
| (audience rows) | **0 rows** - `audience()` returns empty recipient arrays for `ALL`, and `writeAudience` only writes for `USERS`/`GROUPS` | `service.ts:97-106`, `:114-129` |
| `PATCH /announcements/:id/status` -> `PUBLISHED` | **1 `Announcement`** row updated (`status`, `version + 1`, `publishedAt`, `publisherId`, `publisherName`) + **1 `AuditLog`** row (`announcement.published`) | `controller.ts:67-71`, `service.ts:183-191` |
| (socket fan-out) | **0 rows.** After the transaction commits, the service resolves the audience and emits `announcement.published` on the live socket; for `ALL` that is every user id in the tenant | `service.ts:192-209`, `:231-237`; `messaging/connection-registry.ts:37, 92` |
| (human opens it) | possibly **1 `AnnouncementReadState`** row - `POST /announcements/:id/read` is a member route, not a manager route | `controller.ts:62-65` |

So the honest number for an owner who wants to know the blast radius: **4 database rows for the minimum
acceptance, 6 if the announcement is archived afterwards, plus one read-state row if a human clicks it.**

### G.2 Why this cannot be cleaned up through the API

- **There is no route that deletes an announcement.** The controller declares nine routes; the only `DELETE` is
  `DELETE /announcements/attachments/:attachmentId` (`controller.ts:45-49`). The announcement row, its audit
  rows, and its read states stay.
- **Status is monotonic.** `transition` refuses when the row is `ARCHIVED`, and refuses `PUBLISHED` unless the
  current status is `DRAFT` (`service.ts:178-179`); publishing is additionally refused when `endsAt` has passed
  (`:180-182`). The reachable graph is therefore `DRAFT -> PUBLISHED -> ARCHIVED`, or `DRAFT -> ARCHIVED`
  directly. There is **no unpublish and no return to `DRAFT`**.
- **Archiving is the only withdrawal the product offers**, and it is a second write: 1 `Announcement` update +
  1 `AuditLog` row (no fan-out - the fan-out is guarded by `dto.status === 'PUBLISHED'`, `service.ts:198`). By
  then the socket hint has already been delivered, and the read-state rows remain.

### G.3 The tenant's announcement table as measured (2026-10-28)

`tenant-test-1`: **6 `PUBLISHED`**, **1 `DRAFT`**, **1 `ARCHIVED`** (`.tmp-721-a3-authz.json` `announcements`).
Those rows prove this path has been used in this environment before - this probe did **not** measure who wrote
them or when; that is not needed for A3 and is recorded as UNKNOWN rather than guessed.

---

## H. The owner decision set

Eight items. The first four are A3's own gate; the last four exist because this step found them and dropping
them would lose the evidence. **None of them has been acted on, and none of them is a code change this step
made.**

### H.1 A3's own gate

**D-1 - Execute A3 at all?**
*Why:* A3 is a live business write in the environment the acceptance will be signed against. The capability is
authorized (§D) but the exercise itself is the owner's call, not the phase's.
*If yes:* authorize one create + one publish in `tenant-test-1`, with the four-row write set of §G.1 declared in
advance. *If no:* A3 stays formally open and step 5's authorization finding stands on its own - it does not
expire.

**D-2 - Whose credential executes it?**
*Why:* six identities hold the permission, but only one has a credential this project documents:
`admin@localhost` (`id = super-admin-user`, `emailVerified = true`, dev default credential, `seed.ts:11-21`,
`:228-241`). The other five are fixtures (`*.aria.test`) with `emailVerified = false` and unknown credentials.
*If yes:* name the identity in the acceptance record, and state that the dev default credential is being used
for a **development-only** acceptance - the seed refuses to run under `NODE_ENV=production` for exactly this
reason. *The third option - granting the permission to a purpose-made publisher role - is a `RolePermission`
write and is therefore outside this phase.*

**D-3 - Which target, with which audience?**
*Why:* the audience mode decides the blast radius. The default `ALL` fans the socket hint out to **every user id
in the tenant** (`service.ts:231-237`), even though the database write is unchanged. A non-default `USERS`
audience would instead write recipient rows (1 per addressee) and fan out only to them. `GROUPS` is fail-closed
(`:224-238`, `:108-112`).
*If yes:* state the tenant, the mode, and (for `endsAt`) whether the announcement should expire; note that
`endsAt` already in the past makes the publish refuse (`:180-182`).

**D-4 - What happens to the announcement afterwards?**
*Why:* §G.2 - it cannot be deleted through the API, `DRAFT -> PUBLISHED` is one-way, and `ARCHIVED` is terminal.
Publishing is therefore not reversible in this product today; the withdrawal is archival only.
*If yes:* say whether the row is left `PUBLISHED` as evidence, or archived afterwards (2 more rows). *If the
owner needs a true delete/unpublish, that is a product decision requiring implementation - outside this phase,
and it should be recorded as such rather than improvised during an acceptance.*

### H.2 What this step found and is handing back

**D-5 - The `constants/roles.ts` mirror gap (§C.2).** The catalogue declares `SUPER_ADMIN = the whole
catalogue` in two places and only one of them knows `announcements.manage`; the runtime is unaffected because
the constants file has no call site. *Decision:* fix the mirror later, or accept it as inert-with-a-comment. It
is a source change; this phase made none.

**D-6 - The fixtures' now-false premise (§C.2).** `announcements-e2e.ts:3` still says no role holds the
permission. *Decision:* correct it later, and decide whether the manager write path should then be exercised by
a suite. Test-only change; not made here.

**D-7 - The unattributed `RolePermission` row (§E).** 7.20H recorded it as "a fifth write, still open" and
assigned it to R1's reconciliation; this step excluded two candidate authors and left the third. *Decision:*
accept the row as declared-in-substance under R1 (the strict comparison reports 0 unexpected grants), or
require it to be re-created from a declared path - which is a write, and therefore a separate authorization.

**D-8 - Step 4's product decision, restated so it is not lost.** Whether the unread-announcements tile stays a
page-1 projection or becomes a true aggregate (which needs a new endpoint). Step 4 raised it; this step did not
work it and does not re-open it. It is repeated only because A3 and that tile are the two open items between
this phase and its package approval.

### H.3 What an "approve" looks like

The owner's answer is expected in the form of four explicit choices for D-1..D-4 plus a disposition for
D-5..D-8, each recorded in the phase's package. **No item above is executed by this report**, and the phase
remains in investigation-only status until the owner answers.

---

## I. As found -> as left

| | value |
|---|---|
| Branch / HEAD | `ui-redesign` / `6ebdb4c` - unchanged (nothing was staged, committed, stashed, checked out or reverted) |
| Porcelain at the end of step 4 | **1020** entries (`263` M, `4` D, `753` ??, `0` staged) |
| Porcelain when this step measured, `2026-10-28T17:34:32Z` | **1022** entries (`263` M, `4` D, `755` ??, `0` staged) - includes this step's two probe files |
| Porcelain at the close of this step, `2026-10-28T17:39:44Z` | **1023** entries (`263` M, `4` D, `756` ??, `0` staged) |
| New entries attributable to this step | **exactly three**, all untracked: `.tmp-721-a3-authz.cjs`, `.tmp-721-a3-authz.json`, `docs/reports/PHASE-7.21-STEP-5-A3-AUTHORIZATION-AND-OWNER-DECISIONS.md` |
| Everything else | pre-existing work in progress, untouched - the tracked-modified (`263`) and deleted (`4`) counts are **identical** to step 4's capture, so no tracked file moved |
| `apps/**` | **not touched by this step** - no file was written there, so the `nest start --watch` watcher inside PM2 job `ariya-api` was not triggered and the API was not reloaded. The `255` tracked-modified files under `apps/` are pre-existing work in progress (part of the `263` above) and their count is unchanged |
| Database | one read-only session per probe run; no write of any kind |
| `docs/evidence/phase-7.21/inventory.json` | modified in place (an existing untracked path), gaining the `step_5` section and six new limitation entries, one of which marks the step 4 A3 line SUPERSEDED rather than rewriting it |

Nothing was published, granted, revoked, seeded, migrated, restarted, or reconfigured.

---

## J. The timezone question, resolved - and what this report does not claim

### J.1 The timestamp ambiguity, settled

Step 4's inventory left an open question: the 7.20 series recorded instants that look like UTC while the
columns are naive. Measurement settles it:

- the PostgreSQL session's `TimeZone` is **`Etc/UTC`** (`pg_settings`, read in the same transaction as every
  other value);
- `RolePermission."createdAt"` reads as **`timestamp without time zone`** (probe `pg_type`);
- the same instant prints two ways: `08:26:39.262Z` (node, which parses a naive value in the *host* timezone,
  `+03:30`) and `11:56:39.262` (naive as stored);
- the **naive value is the UTC instant**, and the decisive check needs no rendering at all: the `Permission`
  row's `08:16:48.484` falls **inside** the ledger window of the migration that creates it
  (`10-26T08:16:48.480Z -> .520Z`), while a local-time reading would place that row's creation 3h30m **before
  the migration that created it** - impossible.

So **PHASE-7.20G's and 7.20H's instants are correct as UTC**, and this report treats the naive values as UTC
throughout. Where a value is quoted from node's rendering it is labelled as such.

### J.2 Limitations

- One database was read: `core_db`, the one named by `apps/api/.env`. The other module databases were not
  touched, and no announcement data lives outside Core.
- **Authorized is not the same as usable.** Six identities hold the permission; only `admin@localhost` has a
  credential this project documents. The other five are fixtures with `emailVerified = false` and unknown
  credentials, so whether they can authenticate today is UNKNOWN.
- The grant was **not** exercised: no authenticated request was made, so whether the running process's
  15-minute permission cache would answer `true` at this moment is unproven. The DB row and the code path both
  say it would; only a request can confirm.
- The `AuditLog` search covered a ±5-minute window around the grant plus role/permission-shaped actions; a write
  that audits under a different action name would not have been seen. §E.4's conclusion is bounded that way.
- The provenance verdict excludes a migration application and a *full committed* seed replay. An aborted replay
  is not distinguishable read-only, and no shell history, CI log or reflog was read.
- The existing announcement rows (6 / 1 / 1) were counted, not attributed.
- This step did not re-measure PM2 or runtime state; steps 1-3's `runtime_observations` remain the last measured
  values, and step 5 changed nothing that could move them.
- The API e2e suite was **not** run (it executes `db:migrate` + `db:seed`, which is a write).

### J.3 What this report does not claim

- It does **not** claim to know who wrote the `RolePermission` row. §E excludes two candidates and leaves one.
- It does **not** claim the database is correct: 7.20H's 68 declared-but-absent grants are untouched by this
  step, which adds one row to that picture and resolves one of its "unattributed" instants as far as read-only
  evidence allows.
- It does **not** claim A3 has been executed, or that executing it is risk-free. It claims the capability is
  authorized, and it quantifies what an execution would write and why it cannot be undone.
- It does **not** authorize anything. D-1..D-8 are the owner's to answer. This step's permission was to *read*,
  and it read.







