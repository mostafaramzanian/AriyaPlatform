# PHASE 7.20I — REMEDIATION READINESS: THREE REQUESTS, AND THE 7.15 RECONCILIATION

**A read-only readiness phase. It re-measures the RBAC delta independently, answers the questions R1 and R2
left open by reading the writer itself, and hands an owner three requests that nobody has executed.**

| | |
|---|---|
| Phase | 7.20I (follows 7.20G, 7.20H; reconciles 7.15 / 7.15A) |
| Question it answers | *Is the scheduled 7.15 collection still pending or already closed; is 7.20H's measured delta still the same set two hours later; what exactly does `db:seed` write; and which of the three remediations is ready to hand to an owner — with what preflight, what tests and what reversal?* |
| Workspace | `E:\Ariya-Dev`, branch `ui-redesign`, HEAD `6ebdb4c` |
| Datasources examined | `core_db` and `hr_db` on `ariya-dev-postgres` (localhost:15433; server address `172.22.0.2/32`, PostgreSQL 16.15), tenant `tenant-test-1` |
| Measurement clocks | `2026-10-28T15:02:09.292Z` (core reconciliation), `2026-10-28T15:08:19.922Z` and `15:09:13.627Z` (HR decision surface) |
| Nature of this phase | **Readiness only.** No repair, no seed run, no migration, no SQL write, no source change, no test-suite run, no service action, no git write. §8 is the receipts list. |
| Verdict on 7.15 | **`PENDING BY SCHEDULE`, by construction — not by failure.** Due `2026-10-28T16:15:00Z`, ~1 h 04 m after the last clock reading in this report; distinct from 7.15A, which is closed. §1 |
| Verdict on R1 | **`READY FOR OWNER APPROVAL`** — request R1 is executable exactly as specified, with four decisions named. §3 |
| Verdict on R2 | **`READY FOR OWNER DECISION`** — the repair direction is a contract choice, not a mechanical edit; the request states both candidates and what each costs. §4 |
| Verdict on the HR item | **`READY FOR G-1 REQUEST` (retained from 7.20G), now with a validator-level proof and a corrected acceptance criterion.** §5 |
| Deliverables | This report; three requests (§3, §4, §5) each with preconditions, exact files, tests and reversal; the 7.15 reconciliation (§1); a re-measurement that can be diffed against 7.20H (§2) |

---

## 0. Method, artifacts, and the guarantee that nothing was touched

Three probes were written for this phase. Each loads the repository's **own** code where a judgement about the
repository is involved, and each opens its database session with `BEGIN READ ONLY`.

| Artifact | What it does | Writes |
|---|---|---|
| `%TEMP%\p720i-reconcile.cjs` → `p720i-reconcile.json` | Loads `apps/api/prisma/seed-migration-replay.ts` through `ts-node` (transpile-only) and calls that module's own `extractSeedReplayStatements`, `declaredProvisioning`, `compareSeedProvisioningExactly` against `core_db`. The declared set is therefore **the module's reading of the migration SQL**, not a list re-typed here. Adds census, chronology and the bootstrap-account reading. | none |
| `%TEMP%\p720i-catalogue.cjs` → `p720i-catalogue.json` | The identifier contract: the 75 catalogue rows with their ids, domain census, the `hr.leave.*` / `hr.mission.*` families, the `ADMIN` held set, the grant-id convention census, and the tables `core_db` does **not** hold. | none |
| `%TEMP%\p720i-hr-surface.cjs` → `p720i-hr-surface.json` | `hr_db`'s decision surface: the approval tables, `decision_reason`'s nullability and length, every CHECK constraint that names it, the step/request census, and the per-request journey join. | none |

**Two independent write barriers, on every connection.** (1) The adapter handed to the repository's own code
exposes exactly one method, `$queryRawUnsafe`, bound to `client.query` — the module's only writer,
`replaySeedOwnedMigrationProvisioning`, is never imported and could not run if it were, because
`$executeRawUnsafe` does not exist on the adapter. (2) The session is opened with `BEGIN READ ONLY`, so
PostgreSQL itself refuses a write (SQLSTATE 25006) even if a barrier were bypassed.

**Why `%TEMP%`.** The 7.20H artifacts (`.tmp-720h-reconcile.cjs` / `.json`) are the *before* image this phase
compares against. They were **read, never rewritten**: §2's comparison opens the old JSON and the new one side
by side, which is the only way a re-measurement can be evidence of *drift* rather than of *identity*.

**What was not done.** No `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE`/`RETURNING`/`FOR UPDATE` anywhere; no
migration, seed, backfill, relay pass or test suite (an e2e run writes to databases); no `pm2`, no restart, no
reconfiguration; no product or test source edited; no `git` state-changing command — HEAD is still `6ebdb4c`
on `ui-redesign`, and nothing was staged, committed, stashed or checked out.

**What was never read or printed.** `CORE_DATABASE_URL` and `HR_DATABASE_URL` are read into memory; only the
**host and database name** are reported, never the credentials. The bootstrap account's `passwordHash` was
read but never printed; the one thing derived from it is a *label*: whether it matches a plaintext this
repository itself documents (`ChangeMe123!`, `apps/api/prisma/seed.ts:229`) or the value the operator passed
in `E2E_SUPERADMIN_PASSWORD`. No candidate value, hash or token appears in any artifact.

## 1. The 7.15 collection: pending, and why that is neither a failure nor a duplicate of 7.15A

### 1.1 The schedule, read from the scheduler rather than from the report

| Field | Value |
|---|---|
| `scheduleId` | `sched_80d2c221-1b6d-4da0-8f44-83a3fb59487a` |
| Name | *"PHASE 7.15 follow-up - historical outbox outcome collection (read-only)"* |
| Kind | one-time (`cronPattern: "0"`), `enabled: true` |
| `nextRunAt` | `1793204100000` ms → **`2026-10-28T16:15:00Z`** |
| `createdAt` / `updatedAt` | `2026-10-27T18:28:33Z` / `2026-10-27T18:28:45Z` — both older than this phase |
| `createdBy` | `agent:agent_ff562ffc-…` |
| Mode / tags | `act`; `phase-7.15`, `audit-outbox`, `read-only`, `development` |

The phase clock at its **last** reading (`2026-10-28T15:10:45Z`, host clock) is **1 h 04 m** before the due
instant. Every measurement in this report therefore precedes it.

**Result of 7.15: `PENDING BY SCHEDULE`, and that is a statement about the schedule, not about the patch.**
7.15's own status line says the same thing from its side — *"Status: PRE-FLIGHT VERIFIED — OUTCOMES PENDING BY
SCHEDULE for all nine events"*, observation instant `2026-10-27 18:21:57Z` — and its §11 outcome table is
still empty, which is correct: only the collection run itself may fill it.

### 1.2 The distinction this phase must not blur: 7.15 is not 7.15A

| | 7.15 (`sched_80d2c221-…`) | 7.15A |
|---|---|---|
| What it is | the **scheduled** collection run: read-only observation of the nine historical outbox events | an **accelerated** processing phase that made the nine due by advancing `next_at` |
| State | **PENDING** — `nextRunAt` `2026-10-28T16:15:00Z`, not yet run | **COMPLETE — 9 of 9 `AUDIT PERSISTED`** |
| Evidence it produced | none yet; its table is empty | one durable `AuditLog` row per event, `actorIdSnapshot` = the payload actor, `userId NULL`, outbox row gone; its §5 table, instants `23:25:44.139` – `23:25:44.214` on **2026-10-27** |
| What it is worth | the *second*, independent observation of the same nine | the first, and today the only one |

The nine events' `next_at` values were **set into the future** by 7.15A (its §5 table: `2026-10-28 04:39:43`
… `16:05:15`), which is exactly why the scheduled run stays in the future. So the two are not duplicates and
7.15A is not a substitute: the actor-identity closure at the data level rests on 7.15A's measurement alone
until the scheduled run lands, and a phase that claims 7.15's result early would be claiming an observation
that has not happened.

### 1.3 What this phase did, and did not do, about it

- Did: read the schedule's own fields; read both reports' status lines and 7.15A's §5 table; confirmed the
  due instant is still ahead of the clock. That is the whole of the 7.15 work here.
- Did **not**: trigger it, run it, cancel it, reschedule it, disable it, edit its prompt, or "pre-fill" its
  outcome table. It is untouched, and it must stay untouched until it runs, after which its report is the
  only correct place for its result.

**One interaction to hold, and it is a sequencing rule, not a technical one.** R1 writes `core_db`'s
`RolePermission` rows; the 7.15 collection reads `core_db`'s `AuditLog` and four tenant outboxes. The two do
not touch the same rows — `db:seed` writes no `AuditLog` row (measured by reading every write site, §3.1) — but
a reviewer must be able to read each phase's before/after as its own, so R1 does not run inside 7.15's window.
This is 7.20H §4's precondition 1, retained verbatim.

---

## 2. The measurement, re-taken, and diffed against 7.20H

### 2.1 Identity and clock

| | 7.20H | 7.20I |
|---|---|---|
| Probe | `.tmp-720h-reconcile.cjs` | `%TEMP%\p720i-reconcile.cjs` |
| Clock (probe identity row) | `2026-10-28T13:31:53.661Z` | `2026-10-28T15:02:09.292Z` |
| Database / user | `core_db` / `aria_user` | `core_db` / `aria_user`, server `172.22.0.2/32`, PostgreSQL 16.15 |
| Artifact | written in the workspace | written to `%TEMP%` — the 7.20H JSON was read, never overwritten |

### 2.2 The comparison — every number identical, so the target set has not moved

| Measurement | 7.20H @ 13:31:53Z | 7.20I @ 15:02:09Z |
|---|---|---|
| Catalogue (`Permission`) | 75 | 75 |
| Declared-vs-held **missing** (seed-BLOG allowance) | 68 | **68** |
| Declared-vs-held **unexpected** (same allowance) | 0 | 0 |
| Strict **missing** / strict **unexpected** | 68 / 4 (`ADMIN -> blog.*`) | 68 / 4 (`ADMIN -> blog.*`) |
| `ADMIN` declared / held / missing / unexpected | 64 / 16 / 52 / 4 | 64 / 16 / 52 / 4 |
| `SUPER_ADMIN` declared / held | 75 / 75 | 75 / 75 |
| `SECURITY_ADMIN` declared / held | 7 / 0 | 7 / 0 |
| `OPERATIONS_ADMIN` declared / held | 9 / 0 | 9 / 0 |
| `EMPLOYEE` declared / held | 7 / 7 | 7 / 7 |
| Memberships held / declared | 5 / 5 | 5 / 5 |
| Feature grants held / declared | 6 / 6 | 6 / 6 |
| The 68, as a set | — | **identical**: a `Compare-Object` over 7.20H's list and this run's list reports **zero** differences |

The missing 68 split, this run's own grouping: **52 `ADMIN`**, **9 `OPERATIONS_ADMIN`**, **7
`SECURITY_ADMIN`** (the last two do not appear as rows in the matrix above because the snapshot only lists
roles that hold *something* — a role with zero grants has zero matrix rows, and its absence is otherwise
invisible). By declaring migration: 22 from `20260828093000_seed_admin_permission_grants`, then 6 + 6, 4, six
migrations at 3, and three at 2 — 15 migrations in total, which is 7.20H §2.2's attribution and is reproduced
by this run.

The census, measured in the same session: `Permission` 75, `Role` 8, `RolePermission` **98**, `Tenant` 1,
`User` 13, `ModuleRegistrationTenant` 5, `ModuleFeatureGrant` 6. Role holders (an axis R1 does **not** move):
`SUPER_ADMIN` 6, `ADMIN` 2, `OPERATIONS_ADMIN` 1, `SECURITY_ADMIN` 0, `PARTNER` 0, `CUSTOMER` 0, `EMPLOYEE`
0, `VISITOR` 0.

### 2.3 Three measurements 7.20H did not take, and why each matters to a request

**(a) Nothing has written a grant for two days.** `RolePermission.createdAt`, by day:

| Day | Grants created |
|---|---|
| 2026-10-14 | 68 |
| 2026-10-18 | 8 |
| 2026-10-23 | 3 |
| 2026-10-25 | 18 |
| 2026-10-26 | 1 |
| **total** | **98** |

"No row was created after 2026-10-26" is what makes §2.2's *identical set* a bounded claim: the target has
been stable for two days, so the 68 this phase re-measured are not a snapshot taken during someone else's
write.

**(b) Grant ids carry no derivable convention.** Of the 98 rows, **0** have an id of the form
`<role.name>-<permission.id>` and **98** carry generated ids (the migrations insert `gen_random_uuid()::text`;
`src/auth/rbac/constants/roles.ts`'s derived names are never materialised). Consequence for R1: its baseline
and its reversal **must be an id list, captured immediately before the run** — a name-derived deletion
predicate would delete the wrong rows or none. This is 7.20H §4's precondition 4, now measured rather than
assumed.

**(c) The bootstrap account's current credential matches the seed's documented default.** `User` row
`admin@localhost` (id `super-admin-user`, `tenantId` `tenant-test-1`, `status` `EMPLOYEE`, `tokenVersion` 1,
`createdAt` = `updatedAt` = `2026-10-14T02:32:08.492Z`), compared with `bcryptjs.compareSync` against
`'ChangeMe123!'` — the plaintext `seed.ts:229` documents — returns **true**. Only the matching candidate's
*label* was recorded; no value or hash left the process. §3.2 Q3 turns this into a precondition.

---

## 3. REQUEST R1 — the RBAC seed repair (`db:seed`)

**Status: `READY FOR OWNER APPROVAL`.** The repair is the repository's own command, unchanged; this request
adds what 7.20H §4 deliberately left open — the write surface read line by line, the five questions answered
from the code, and a corrected write count.

### 3.1 What `db:seed` actually writes (read site by site, `apps/api/prisma/seed.ts`)

Entry points: root `package.json:40` → `apps/api` `package.json:37` `"db:seed": "ts-node prisma/seed.ts"`.

| # | `seed.ts` lines | Statement | Effect on **this** database | Idempotent by |
|---|---|---|---|---|
| 0 | 15–22 | `NODE_ENV === 'production'` → **throw** | refused before any write if the environment claims production | — (a guard) |
| 0 | 32–38 | `E2E_SEED_OPT_IN !== '1'` → **throw** | refused before any write | — (a guard) |
| 0 | 40–78 | parses `CORE_DATABASE_URL`, requires its host in `E2E_SEED_ALLOWED_HOSTS` **and** its database in `E2E_SEED_ALLOWED_DBS` → **throw** | refused before any write | — (a guard) |
| 1 | 82–… | 8 × `role.upsert` | 8 roles exist, all matched → **no-op** | `update: {}` |
| 2 | … | 4 × `permission.upsert` (`blog.read/write/publish/delete`) | exist → **no-op** | `update: {}` |
| 3 | … | 8 × `rolePermission.upsert` (`ADMIN` ×4, `SUPER_ADMIN` ×4, the `blog.*` grants) | exist → **no-op** | `update: {}` |
| 4 | … | `tenant.upsert` (`tenant-test-1`) | exists → **no-op** | `update: {}` |
| 5 | **219** | `replaySeedOwnedMigrationProvisioning(prisma, tenant-test-1)` → **the repair itself** | **+68 `RolePermission`**, +0 memberships, +0 feature grants (§3.2 Q4) | **58 replay statements, every one `ON CONFLICT DO NOTHING`** |
| 6 | 227–251 | `user.upsert` — `update: { passwordHash, updatedAt: new Date(), tenantId }` | **1 `User` row UPDATE**: `passwordHash` re-hashed (new salt), `updatedAt` bumped, `tenantId` re-stated as the value it already holds. `id`, `status`, `tokenVersion`, `createdAt`, `emailVerified` are **not** touched | `where: { email }` |
| 7 | 253–268 | `userRole.upsert` (`super-admin-user` ↔ `SUPER_ADMIN`) | exists → **no-op** | `update: {}` |
| 8 | **281** | `assertSeedProvisioningComplete(prisma, tenant-test-1)` → re-derives the declared sets from the same migration SQL and **throws** if anything declared is missing | read-only **certification** — it is what makes exit 0 mean something | — (a guard) |

Two properties of the replay matter to a request, both read from `seed-migration-replay.ts:214-277`:

- The 47 non-tenant-enumerating statements run as **independent** `$executeRawUnsafe` calls (lines 237–239) —
  each commits on its own. The 11 tenant-enumerating ones run inside **one** `$transaction` (241–273) that
  first installs a one-row `pg_temp."Tenant"` shadow, asserts the shadow read exactly 1 row (253–258), and
  asserts afterwards that no *other* tenant's memberships or feature grants changed (264–272). A seed therefore
  cannot re-enumerate a live installation's tenant set.
- There is **no seed-wide transaction**. A failure mid-run leaves earlier statements committed; because every
  statement is a no-op on a second attempt, the recovery for a partial run is simply **to run it again**, not
  to clean up.

**Write count for R1 on this database: 68 `INSERT`s (all in `RolePermission`) + 1 `UPDATE` (one `User` row).**
7.20H §4's table says "zero rows removed, zero rows updated" — true of `RolePermission`, incomplete for the
database as a whole. That single `User` update is precondition 2's whole subject, and §3.2 Q3 is where it is
decided.

---

### 3.2 The five questions 7.20H §4 left open, answered from the code

**Q1 — Does `db:seed` perform unrelated writes, or update the existing administrator's other fields?**

It performs the four extra classes of write in §3.1 (roles, the four BLOG permissions, eight BLOG grants, one
tenant, one `UserRole`, one `User`), and they are **all** either no-ops here (every `upsert` carries
`update: {}` except the `User` one) or the replay itself. The `User` update re-states **`passwordHash`,
`updatedAt`, `tenantId` only** (`seed.ts:237`). `status`, `tokenVersion`, `createdAt`, `emailVerified`, `id`
and the name fields are absent from the update payload, so the seeded administrator is not "reset": an
interactive session is not invalidated by `tokenVersion`, and the identity is not re-keyed. The one genuine
side effect is that the **stored hash changes** (new salt, same plaintext) — Q3.

**Q2 — What are the exact semantics of `E2E_SEED_OPT_IN` and the allowlists?**

Three checks, all **before the first write** (`seed.ts:15-78`), and no fallback anywhere:

| Variable | Required value | If absent or wrong |
|---|---|---|
| `NODE_ENV` | anything but `production` | throws *"Refusing to run the development seed with NODE_ENV=production…"* |
| `E2E_SEED_OPT_IN` | exactly `'1'` | throws *"Refusing to seed: E2E_SEED_OPT_IN is not \"1\"…"* |
| `E2E_SEED_ALLOWED_HOSTS` | comma-separated list **containing** the host parsed out of `CORE_DATABASE_URL` | throws naming the host and the list (*"…is not in the E2E host allowlist (unset)"* when empty) |
| `E2E_SEED_ALLOWED_DBS` | comma-separated list **containing** the database name parsed out of `CORE_DATABASE_URL` | throws (*"No default or guessed database is used."*) |

The host/database are parsed with `new URL(coreUrl)` and compared **exactly** (`.includes`); an unparseable URL
yields `''`, which is in no allowlist, so it refuses. Comments at `seed.ts:24-31` state the intent: the flag is
set *only* by the CI workflow and by the jest e2e global setup (`apps/api/test/global-setup.ts:65-66`), never by
the application. **For R1 the trio must therefore be passed explicitly in the same shell as the command** —
`E2E_SEED_OPT_IN=1`, `E2E_SEED_ALLOWED_HOSTS=localhost`, `E2E_SEED_ALLOWED_DBS=core_db` — and the operator
should read the parsed target from §2.1's probe (`localhost` / `core_db`) rather than trust the text.

**Q3 — Can the current administrator password be preserved?** *Not by the seed. Yes by the operator — and in
this environment it happens to need no value passed at all.*

`seed.ts:229-230` computes `bcrypt.hashSync(process.env.E2E_SUPERADMIN_PASSWORD || 'ChangeMe123!', 10)` and line
237 writes it unconditionally on every run. So the seed offers **no** "leave the credential alone" mode; the
only way an operator preserves the *effective* credential is to supply the plaintext that currently matches, or
to rely on the current plaintext already being the documented default. §2.3(c) measured that the live hash
*does* match `'ChangeMe123!'`, so on **this** database a run without `E2E_SUPERADMIN_PASSWORD` re-hashes the same
password and the development login keeps working. That is a **measured coincidence of this environment, not a
property of the seed**, and this request treats it as such:

> **Decision D1 (owner).** Either (a) run R1 with **no** `E2E_SUPERADMIN_PASSWORD`, on the strength of the
> pre-flight bcrypt match, or (b) run it with `E2E_SUPERADMIN_PASSWORD=<the current password>` so the guarantee
> does not rest on the default being in place. Either way the **pre-flight match must be re-taken immediately
> before the run** (§3.3 P2): if it stops matching, (a) is void and (b) is mandatory.

**Q4 — The full expected delta, by role and permission.** 68 rows, exactly: **+52 `ADMIN`**, **+9
`OPERATIONS_ADMIN`**, **+7 `SECURITY_ADMIN`**; **0** for `SUPER_ADMIN` (already 75/75), **0** for `EMPLOYEE`
(already 7/7), and 0 for `PARTNER` / `CUSTOMER` / `VISITOR` (nothing declared). Zero memberships, zero feature
grants (both already complete). The named 68 with their declaring migration are in
`%TEMP%\p720i-reconcile.json` (`differenceWithSeedBlog.missing`) and attributed per migration in 7.20H §2.2; the
per-migration counts this phase re-derived are in §2.2 above. `RolePermission` total goes **98 → 166**.

**Q5 — Idempotency, partial-failure recovery, post-run reconciliation.**

- *Idempotency*: every replay statement is `ON CONFLICT DO NOTHING` (the grant halves conflict on
  `("roleId","permissionId")`, the catalogue halves on `(name)`); every non-replay write is an `upsert` with an
  empty update except the `User`. A second run adds **0** rows. Therefore R1 cannot double-grant.
- *Partial failure*: there is no seed-wide transaction, so a failure after statement *n* leaves statements
  1…*n* committed. Because a re-run is a no-op for everything already applied, the recovery is **re-run the
  same command** — no cleanup step, no half-state to reason about. The one case that must *not* be recovered by
  re-running is a **guard** failure (Q2) or a `pg_temp` shadow assertion (`seed-migration-replay.ts:253-258`,
  `264-272`): those mean the target is not the environment the seed promises, and the correct response is to
  stop, not to retry.
- *Post-run reconciliation*: three independent checks, in this order — (1) the process must have **exited 0**,
  which is `assertSeedProvisioningComplete` having passed, i.e. the seed certifying its own result rather than
  a log line claiming it; (2) the probe re-run must report `differenceWithSeedBlog = { missing: 0, unexpected:
  0 }` and `RolePermission = 166` with role counts 75 / 68 / 7 / 9 / 7; (3) `test/e2e:seed-conformance` on a
  **rebuilt** database (it writes, so it is *not* a check to run against this environment — §6 rule 4).

---

### 3.3 Preconditions (all must hold, or R1 does not run)

| # | Precondition | How it is satisfied |
|---|---|---|
| P1 | **The 7.15 window is closed** — after `2026-10-28T16:15:00Z`, and after its report has been read | §1; 7.20H §4 precondition 1 |
| P2 | **The credential decision D1 is taken, and re-verified at the moment of the run** | re-run `%TEMP%\p720i-reconcile.cjs` immediately before: `adminUser.matchesKnownCandidates` must be `["seed.ts documented default"]` for option (a); otherwise pass `E2E_SUPERADMIN_PASSWORD` |
| P3 | **The target is attested** | the same probe's `target=localhost/core_db` line, and the seed's own allowlist guard (§3.2 Q2) |
| P4 | **A baseline is captured** — the 98 `RolePermission.id` values, on disk, immediately before the run | the SQL in this section |
| P5 | **No other writer intends to write grants** | the API only reads `RolePermission` to authorize; §2.3(a) shows the last grant write was 2026-10-26 |

**Pre-flight / baseline capture** (`%TEMP%\p720i-r1-before.sql`, then the workspace's established read-only
invocation — the same one 7.15 uses):

```sql
BEGIN READ ONLY;
SELECT count(*) AS grants_total FROM "RolePermission";
SELECT rp.id FROM "RolePermission" rp ORDER BY rp.id;
COMMIT;
```

```powershell
docker exec -i ariya-dev-postgres psql -U aria_user -d core_db -v ON_ERROR_STOP=1 --no-psqlrc `
  -f /dev/stdin < "$env:TEMP\p720i-r1-before.sql" | Set-Content "$env:TEMP\p720i-r1-before.txt"
```

**The command** (from `E:\Ariya-Dev`, all four variables in the same shell):

```powershell
$env:E2E_SEED_OPT_IN='1'; $env:E2E_SEED_ALLOWED_HOSTS='localhost'; $env:E2E_SEED_ALLOWED_DBS='core_db'
# $env:E2E_SUPERADMIN_PASSWORD='<current password>'   # only if D1 chose (b)
npm run db:seed
```

**After-image, and the set difference** — the same query re-run to `%TEMP%\p720i-r1-after.txt`, then:

```powershell
Compare-Object (Get-Content "$env:TEMP\p720i-r1-before.txt") (Get-Content "$env:TEMP\p720i-r1-after.txt")
# expected: 68 lines, all SideIndicator '=>' — the new ids, and nothing else
```

### 3.4 Success criteria, and the reversal

**Success — all three, and the first is the strongest:**

1. `npm run db:seed` exits **0**, which means `assertSeedProvisioningComplete` passed inside the same process
   (`seed.ts:281`). Exit 0 *is* the certification; this is the difference between R1 and a pile of `INSERT`s.
2. `RolePermission` = **166**, with role counts `SUPER_ADMIN` 75, `ADMIN` 68, `SECURITY_ADMIN` 7,
   `OPERATIONS_ADMIN` 9, `EMPLOYEE` 7, everything else 0.
3. The probe, re-run, reports `differenceWithSeedBlog = { missing: 0, unexpected: 0 }` — the same measurement
   that produced §2.2, now returning the empty set.

**Reversal.** The only rows the run creates are the 68 whose ids appear as `=>` in §3.3's comparison:

```sql
DELETE FROM "RolePermission" WHERE id IN ('<the 68 ids from the comparison>');   -- exactly 68 rows
```

This is exact **only** while no other writer has added grants since the after-image was taken — which is why the
comparison is taken *immediately* after the run and not reconstructed from a name convention (§2.3(b): 98 of 98
grant ids are generated, so no predicate can name them). If a reversal is ever needed, it must be recorded as
its own phase with its own before/after, not performed as a "cleanup".

### 3.5 The risks that remain after R1, named rather than implied

- **Provenance stays unattributable.** R1 repairs rows; it does not identify the writer of the 2026-10-14
  writes, and 7.20H §1.5's *unattributable* verdict survives this phase unchanged (logging was off; §0.1 of
  that report).
- **`UserRole` is a different axis.** R1 restores declared **grants**; holders are today `SUPER_ADMIN` 6,
  `ADMIN` 2, `OPERATIONS_ADMIN` 1, others 0. A user with no role gets nothing from R1.
- **Up to 15 minutes of staleness.** The combined runtime authorizes from the database
  (`CorePermissionSource` → `PermissionService`), and `getUserPermissions` caches per user for
  `USER_PERMISSIONS_CACHE_TTL = 15 * 60 * 1000` (`permission.service.ts:25`, `:100`). `db:seed` is a script and
  calls **no** invalidation. So an already-resolved session may keep the incomplete set for ≤ 15 minutes: a
  post-R1 acceptance check that still sees a 403 should be repeated after the TTL or after a re-login, and must
  not be read as "R1 failed".
- **The durable gap is still open.** `test/e2e:seed-conformance` is the only check in the repository that fails
  when a database is provisioning-incomplete, and it is **opt-in** (7.20H §8 item 6). R1 fixes one database; the
  gate is what stops the next one from being born the same way.

**Verdict: `READY FOR OWNER APPROVAL` (request R1).** The four decisions an owner must give are: **D1** the
credential option (§3.2 Q3), **D2** go/no-go after the 7.15 window (§3.3 P1), **D3** acceptance of the single
`User`-row update as the run's only effect beyond the 68 grants, and **D4** whether the reversal id-list is
retained (it should be).

---

## 4. REQUEST R2 — the `permissionIds` identifier contract

**Status: `READY FOR OWNER DECISION`.** Unlike R1 this is *not* a repair with one obvious shape: the endpoint's
contract has to be chosen by the owner, because two of the three candidate directions change an interface that a
client will one day speak. What this section adds to 7.20H §5 is the measured identifier census, the proof that
**nothing in the repository can currently exercise the endpoint**, a new hazard found in the consumer, and an
adjacent instance of the same defect class.

### 4.1 The defect, measured

| Fact | Evidence |
|---|---|
| The body requires UUIDs | `apps/api/src/auth/rbac/dto/rbac.dto.ts:35-39` — `@IsArray() @IsUUID('all', { each: true }) permissionIds!: string[]` |
| The catalogue holds **no** UUIDs | `p720i-catalogue.json`: 75 rows, **0** UUID-shaped ids, **75** slug-shaped; **all 75** satisfy `id === name.split('.').join('-')` |
| The ids a client would send | e.g. `hr.leave.approve` → `hr-leave-approve`, `admin.roles.permissions` → `admin-roles-permissions`; domain census `ADMIN` 27, `HR` 21, `COMMERCE` 7, `FINANCIAL` 7, `BLOG` 4, `CORRESPONDENCE` 3, `INVENTORY` 3, `PRODUCTION` 3 |
| Consequences | any client that reads `GET /rbac/permissions/all` and PUTs the returned `id`s back receives **422**; `[]` is the only body the validator accepts, and it means *strip the role* |

The schema's `@default(uuid())` (`prisma/core/schema.prisma`, `Permission.id`) is what makes this look fine on
paper — but **no** catalogue row in this database was created by that default: every row carries a slug id written
by its `*_seed_*` migration.

### 4.2 Why nothing caught it — three independent reasons, all verifiable

1. **The endpoint has no product client.** The only callers of `PUT /rbac/roles/:roleId/permissions` in the
   whole repository are three lines of one test suite (`apps/api/test/49s-closeout.e2e-spec.ts:344`, `:384`,
   `:403`). `apps/web` has **no** call: its RBAC surface is `GET /rbac/roles/assignable` and
   `POST /rbac/assign-role` (`apps/web/src/lib/rbac-api.ts:43-73`). The endpoint is a dead letter, exactly as
   7.20H §5 says.
2. **What the suite sends cannot fail the validator.** `:346` and `:405` send `permissionIds: []`; `:386` sends
   the target role's *existing* ids (`current!.permissions.map(p => p.permissionId)`) — for the `CUSTOMER` role,
   which declares nothing, so it is `[]` again. No line in the suite ever sends a **real catalogue id**, so the
   UUID rule is never exercised against the inventory it will actually receive.
3. **That suite is not in the E2E gate.** `apps/api/package.json:29` (`test:e2e:ci`) chains exactly four specs —
   `seed-conformance`, `financial-check-issuance`, `inventory-entitlement`, `procurement-real-posting` — and
   `apps/api/src/ci-e2e-contract.spec.ts:121-137` asserts that this list is the single source of truth and that
   every spec in it exists. `49s-closeout.e2e-spec.ts` is **not** in it, so the drift cannot fail CI. (The same
   structural fact is why the HR suite's stale block in §5.3 rotted unnoticed: one mechanism, two casualties.)

Note what this does **not** say: it is not evidence that the suite is wrong to create its own rows with
`prisma.permission.create` (`:238-241` — those rows *do* receive the schema's UUID default, which is why the
suite's own `linkPermission` round-trips look fine). It says the suite's fixtures are a different identifier
population from the product's catalogue, and the test therefore proves nothing about the real one.

---

### 4.3 A second hazard in the same consumer, found while reading it (new in 7.20I)

`PermissionService.updateRolePermissions` (`apps/api/src/auth/rbac/services/permission.service.ts:337-374`)
deletes **every** grant of the role and then re-creates the list it was given:

```ts
await this.prisma.rolePermission.deleteMany({ where: { roleId } });          // :343-345
await this.prisma.rolePermission.createMany({ data: permissionIds.map(...) }); // :348-353
```

Three properties follow, and none of them is hypothetical:

| Case | What happens today | Why |
|---|---|---|
| `permissionIds: [x, x]` (a duplicate) | the role is left **empty**: `deleteMany` has committed, `createMany` violates `@@unique([roleId, permissionId])` and throws | no transaction wraps the two statements |
| an id that does not exist | same: `deleteMany` commits, `createMany` violates the FK to `Permission` | same |
| an incomplete list | the omitted grants are **silently deleted**; nothing compares the body with the current set | the DTO has no minimum and no existence check |

So the endpoint's failure mode is not "returns an error" — it is **"returns an error after having already
stripped the role"**. Today the blast radius is zero because nothing calls it (§4.2 item 1). The moment R2 makes
it usable, a single mistyped id takes a role's authority to zero, and the only record is the audit entry the
method writes *after* the writes (`:365-371`) — which fires on the success path, not on the throw.

**This is why R2's request is not "change one decorator".** The identifier rule and the replacement protocol have
to be decided together, or the first working caller inherits the hazard.

### 4.4 An adjacent instance of the same identifier class (new in 7.20I, deliberately *not* part of R2's diff)

The same UUID-vs-slug assumption appears on the write path the web client **does** use:

| Element | Fact |
|---|---|
| `AssignRoleDto.userId` / `RemoveRoleDto.userId` | `@IsUUID()` / `@IsUUID()` — `rbac.dto.ts:12-13`, `:24-25` |
| `User.id` | `@default(uuid())` in the schema — **but the bootstrap account's id is `super-admin-user`**, measured (§2.3(c)), written by `seed.ts:239` as *"an OPAQUE platform identity — it is not re-keyed"* |
| Who calls it | `apps/web/src/lib/rbac-api.ts:67-73` (`POST /rbac/assign-role`), reached from `HrEmployeesView.tsx` (`:612-634`) when an employee is linked to a login |

So role assignment works for accounts created through the API (which receive a UUID) and is refused by the
validator for the one account this environment's bootstrap created. Its scope is narrower than R2's (one account,
not the whole catalogue) and its fix shape is different (relax `userId` to a non-empty string, or accept both),
which is exactly why folding it into R2 without a decision would be wrong. **It is recorded here so the owner can
choose to extend R2, or to open its own request — not executed either way.**

---

### 4.5 The decision the owner must make

| Direction | What changes | Cost / consequence |
|---|---|---|
| **A — accept the slug contract** | `@IsUUID('all')` → a catalogue-id rule (a non-empty string, or a shape rule matching the ids the migrations write), plus an existence check **before** the delete | honest to the data; **no** migration; the endpoint's input type becomes the same as its own output type |
| **B — make the catalogue UUID-keyed** | a migration rewriting 75 `Permission.id` values and every `RolePermission.permissionId` | every existing grant moves; every FK and every artifact that quotes an id becomes stale; the largest blast radius of the three, for no functional gain |
| **C — keep UUIDs, map at the edge** | the DTO keeps `@IsUUID`, the controller resolves slugs → ids | `GET /permissions/all` returns slug ids, so the client can never send what the API just gave it; the mapping table lives in the API and not in the data |

**Recommendation (not a decision): A**, because it is the only direction whose input type matches the endpoint's
own output, and because it needs no migration.

### 4.6 The request (a diff, not an action)

**Minimal diff shape** — `apps/api/src/auth/rbac/services/permission.service.ts`:

1. validate the requested set **before** deleting: refuse a duplicate, refuse an unknown id (a 404/422 naming the
   offending id, and — unlike today — after writing nothing);
2. wrap `deleteMany` + `createMany` in **one** `$transaction`, so any failure leaves the previous set intact;
3. only then invalidate the cache and emit the audit entry, as it already does.

Plus the DTO change from §4.5's chosen direction (one line for A).

**Tests the request must carry** (files, not intentions):

| # | Test | File | Why |
|---|---|---|---|
| R2-1 | the endpoint accepts **real catalogue ids** — read the catalogue, PUT a subset back, assert 200 **and that the role holds exactly that subset** | `apps/api/test/49s-closeout.e2e-spec.ts` (its RBAC describe) | the defect itself: this assertion fails today |
| R2-2 | an **unknown** id → refused, and the role's grants are **unchanged** | same file | §4.3's strip hazard |
| R2-3 | a **duplicate** id → refused, grants unchanged | same file | the same hazard by a different door |
| R2-4 | `[]` → 200 with the role empty (documented: "replace with nothing" is explicit) | same file | keeps the destructive act an explicit one |
| R2-5 | an unauthorized caller is still refused **before** any write | same file (`:334-355` does it today for the reader token) | preserves the existing authorization coverage |
| R2-6 | a unit test for the pre-delete validation | a `permission.service` spec beside the service | deterministic and DB-free, so the guarantee survives a DB-less CI |

**Rollback:** the diff is source-only, so reverting restores today's behaviour. The one non-revertible part is
data: if a caller ran the endpoint between deploy and revert with an incomplete list, that role's grants would
have to be restored **from the catalogue** — which R1's repair can do for declared roles, and only for declared
roles.

**Verdict: `READY FOR OWNER DECISION` (request R2).** The owner must choose §4.5's direction (A/B/C), say whether
§4.4 is folded in, and confirm whether R2-1's e2e coverage is acceptable **outside** the CI gate or the spec is
added to `test:e2e:ci` — which then requires updating the gate's own contract spec in the same change
(`ci-e2e-contract.spec.ts:121-137`).

---

## 5. REQUEST HR — `F-720F-1`: the approval DTO, and its stale test

**Status: `READY FOR G-1 REQUEST` (retained from 7.20G §3.7).** 7.20G already established the defect, the
one-decorator fix, the test matrix and the live acceptance criteria; this section does not re-litigate any of
that. It adds the two proofs 7.20G left as source readings, corrects one acceptance criterion that this phase
measured to be false, and sharpens the test-drift repair with the reason the drift was invisible.

### 5.1 The defect and the fix (retained, unchanged)

`ApproveLeaveRequestDto.reason` is optional in the type but is decorated with `@IsString() @MinLength(1)
@MaxLength(500)` and **no** `@IsOptional()` (`apps/api/src/modules/hr/dto/leave-approval.dto.ts:80-86`), so the
global `ValidationPipe` runs `@IsString()` against `undefined` and refuses the manager queue's own `{}` payload
with `422 VALIDATION_FAILED … reason must be a string`. The fix is one decorator, on the approval class only:

```ts
export class ApproveLeaveRequestDto {
  @IsOptional()                                 // ← the fix (7.20G §3.3)
  @TrimmedReason() @IsString() @MinLength(1) @MaxLength(MAX_LEAVE_DECISION_REASON_LENGTH)
  reason?: string;
}
```

`RejectLeaveRequestDto` keeps `@MinLength(1)` and is not touched: "a refusal states why" is unchanged.

### 5.2 Two things this phase proves by measurement, where 7.20G argued by reading

**(a) The decorator will actually work — the transform is not the obstacle.** `TrimmedReason` is a *pure*
transform, not a validating one:

```ts
export const TrimmedReason = () =>
  Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));   // attendance.dto.ts:40-41
```

A non-string — including `undefined` — is returned **unchanged**, so with `@IsOptional()` present,
`class-validator` skips every other validator on the property and `undefined` reaches the service as
`undefined`, which `normalizeReason` maps to `null` for an approval. If the transform had coerced
`undefined` to `''`, `@IsOptional()` would have been decorative and `@MinLength(1)` would still have refused the
queue's payload — a fix that *looks* right and is not. 7.20H's sibling case (**the Mission precedent**,
`mission-approval.dto.ts:11-33`) documents the identical defect and the identical fix, which is why this shape
is established ground rather than a new convention.

**(b) The database permits an approval with no reason — so the fix corrects a validator, not a requirement.** Read
from `hr_db`'s own catalogue (probe (3), §2.1), the two CHECK constraints on
`LeaveApprovalStepInstance.decision_reason` are:

```sql
-- LeaveApprovalStepInstance_reason_check: an absent reason is NULL or says something; '' is refused
CHECK (decision_reason IS NULL OR btrim(decision_reason) <> '')

-- LeaveApprovalStepInstance_decision_check: the APPROVED branch never mentions decision_reason
… OR (status = 'APPROVED' AND decision = 'APPROVED' AND decided_at IS NOT NULL)
  OR (status = 'REJECTED' AND decision = 'REJECTED' AND decided_at IS NOT NULL
      AND decision_reason IS NOT NULL AND btrim(decision_reason) <> '')
```

An `APPROVED` step with `decision_reason = NULL` is therefore legal in PostgreSQL itself, while a blank string is
refused in every state — which is exactly the shape 7.20G §3.6 criterion 2 asks for ("stored as `null`, never
`''`"), now confirmed against the table rather than against the DTO's comment.

---

### 5.3 The tests the request carries (7.20G §3.5's T1–T6), with T6 corrected to measured truth

| # | Test | Where |
|---|---|---|
| T1 | `{}` is accepted; `reason === undefined` | new `apps/api/src/modules/hr/dto/leave-approval.dto.spec.ts`, mirroring `mission-approval.dto.spec.ts` |
| T2 | `null` accepted; a stated reason is trimmed; 500 accepted, 501 refused; non-strings refused; undeclared fields refused | same spec |
| T3 | `RejectLeaveRequestDto` still refuses `{}`, `''`, `'   '`, 501 chars and non-strings | same spec, second `describe` |
| T4 | `normalizeReason` yields `null` for an approval with no reason and refuses a blank one for a rejection | extend `leave-approval.service.spec.ts` |
| T5 | `POST /hr/leave-requests/:id/approve` with `{}` → 200, step `APPROVED`, request `APPROVED`, audit act raised | extend `apps/api/test/hr-runtime.e2e-spec.ts` |
| T6 | the stale block in `apps/api/test/hr.e2e-spec.ts:3453-3571` is corrected, **not** deleted | same file |

**T6, with the truth it must now state.** 7.20G §3.5 names the three false assertions; this phase measured the
values they contradict, so the replacement is exact rather than "larger than two":

| The stale assertion (`hr.e2e-spec.ts`) | Measured today |
|---|---|
| `:3561-3563` — `POST /hr/leave-requests/:id/approve` with `{}` is **404** | the route exists: `apps/api/src/modules/hr/leave/leave-requests.controller.ts:310-320`, `@HttpCode(200)`, `@Roles(Permissions.HR_LEAVE_APPROVE)`; `:329-338` is `reject`, same guard. A 404 is impossible for a registered route |
| `:3564-3567` — the reject route is **404** | same |
| `:3568` — `prisma.permission.findFirst({ name: 'hr.leave.approve' })` **is null** | it exists: id `hr-leave-approve`, domain `HR`, written by `20260922120000_seed_hr_leave_approve_permission_grant` |
| `:3571` — `hr.leave.*` catalogue count is **2** | it is **5**: `hr.leave.approve`, `hr.leave.manage`, `hr.leave.read`, `hr.leave.read.self`, `hr.leave.read.team` (ids `hr-leave-*`, measured) |

So the correction is mechanical: assert the permission's **presence** (exactly one row, and the family's five
names), and replace the two `404`s with the route's real, state-independent refusal. The section's other halves —
the "the trail records ACTS, not database writes" zeros at `:3459-3468` and the register counts at
`:3577-3580` — are **untouched**: nothing measured here contradicts them, and they are the part of that block that
is still evidence.

**Why it rotted, and the structural lesson.** `hr.e2e-spec.ts` is **not** in the CI E2E gate: `test:e2e:ci`
chains four specs (`apps/api/package.json:29`) and `src/ci-e2e-contract.spec.ts:121-137` enforces that list. A
suite outside the gate cannot fail a merge, so its assertions age in place — the same mechanism that hid R2
(§4.2 item 3). The lesson is one line: **T5 and T6 belong to a spec that the gate actually runs**, and that is a
decision for the owner alongside the fix.

**What this phase did *not* do:** run any of these tests. An e2e run writes to databases (§6 rule 4), so every
statement about them here is a source reading, disclosed as such.

---

### 5.4 Live acceptance criteria, with criterion 2 corrected against the measurement

7.20G §3.6 lists five criteria. Four stand as written; the second needs a correction, because this phase measured
that its *shape* has not yet existed in this environment.

**What `hr_db` holds today** (probe (3), `2026-10-28T15:08:19.922Z` `/ 15:09:13.627Z`):

| Measurement | Value |
|---|---|
| `LeaveApprovalDefinition` rows | 3 |
| `LeaveApprovalInstance` rows | 6 (`ACTIVE` 4, `COMPLETED` 2) |
| `LeaveApprovalStepInstance` rows | 6 (`ACTIVE` 4, `APPROVED` 2) |
| Steps with `decision_reason IS NULL` | **4 — all of them `ACTIVE` steps**, where the CHECK requires NULL |
| Steps with `decision_reason = ''` | **0** |
| `APPROVED` steps whose reason is NULL | **0** — both existing approved steps carry a reason |
| `LeaveRequest` by status | `APPROVED` 6, `CANCELLED` 3, `PENDING` 5, `REJECTED` 1 (15 total) |
| Requests with a live/closed flow instance | 6 of 15 (the other 9 have none) |

> **Corrected criterion 2.** "The decided step reports status `APPROVED` and `decisionReason: null`" is a
> statement about a row that **does not exist yet**: today all four NULL reasons belong to `ACTIVE` steps (the
> CHECK requires NULL there) and both `APPROVED` steps carry a reason. The acceptance run will therefore
> **create the first** approved-with-no-reason step in this environment, and the check is that the created row
> has `decision_reason IS NULL` and not `''` — with `steps_with_empty_reason` still reading 0 afterwards. That
> makes the check falsifiable in the right direction: a `422` means the fix did not apply, and a stored `''`
> means something wrote a blank reason where the column allowed NULL.

**Criteria 1, 3, 4, 5 as 7.20G states them**, with the delivery path for criterion 3 confirmed by reading:
`LeaveApprovalService` publishes `request.status_changed` **after** the write commits, to the requester's linked
login and the next pending approver's, with the actor removed from the audience
(`apps/api/src/modules/hr/leave/leave-approval.service.ts:435-452`). The web consumers are
`HrLeaveApprovalView.tsx:257-265` (the queue) and `HrLeaveTeamView.tsx:73-79` (the reporting line), with the
requester side reached through the inbox-versioned views; 7.20F already proved this path live
(`runId=P720F-HR-LEAVE-20261028T124806Z`, queue 2→3 rows on `request.created`, no reload, 0 observer writes).

**One observation recorded and deliberately not adjudicated.** In the same journey join, 9 of the 15 leave
requests have **no** `LeaveApprovalInstance` at all (4 `APPROVED`, 3 `PENDING`, 1 `REJECTED`, 1 `CANCELLED`), and
the two `CANCELLED` requests that *do* have a flow point at an instance still `ACTIVE`. An ungoverned request is a
legitimate state in the design (`LeaveRequestsController.getApprovalFlow` documents a request with no live flow
answering `null` rather than 404), so neither fact is claimed here as a defect — but neither is explained by
anything read in this phase, and they are exactly the kind of question the HR acceptance run will want to have an
answer ready for. **They are outside this request's diff and outside its acceptance criteria.**

### 5.5 Blast radius, rollback, and the verdict

- **Diff:** one decorator in `apps/api/src/modules/hr/dto/leave-approval.dto.ts`; plus tests (§5.3). No guard, no
  route, no permission, no schema, no migration, and no client file.
- **Side effect:** `apps/api/src` changing triggers the API's own rebuild/reload path — the same class of effect
  7.20F disclosed when it inadvertently killed API PID 22128 and restored it with `pm2 restart ariya-api`, and
  which the implementing phase must verify with `/health` and `/ready` afterwards.
- **Rollback:** revert the commit. No data is created by the fix itself; the *acceptance run* creates one step
  decision, which a rollback does not undo (and should not: the decision was a legitimate act).
- **Approval needed:** G-1, as 7.20G §3.7 concluded.

**Verdict: `READY FOR G-1 REQUEST`.** Ready, and *independent* of R1 and R2: the DTO fix clears the `422`, R1
clears the `403` on the listing surfaces, and neither alone makes the HR approval flow usable end to end.

---

## 6. What must not happen, and the order in which the rest may

1. **Do nothing to `sched_80d2c221-…` before `2026-10-28T16:15:00Z`.** Not a trigger, not a cancel, not a
   reschedule, not a disable, not a prompt edit. It runs itself; its report then carries its own result (§1).
2. **Do not run R1 inside 7.15's window**, and not before an owner has answered D1–D4 (§3.5). The window closes
   when the scheduled run has finished *and* its report has been read.
3. **Do not treat "68 rows were added" as authorisation to remove them.** Reversal is an id list captured
   immediately before and after (§3.3–3.4), never a name predicate (§2.3(b)).
4. **Do not "verify" R2 or the HR fix by running a test suite against this environment.** The E2E suites migrate
   and seed their databases (`test/global-setup.ts`); running one is a write, and it is not this phase's or a
   request's to perform.
5. **Do not extend any request by inference.** The four things this phase found but did **not** fold in — the
   assignment-DTO instance (§4.4), the strip-on-failure hazard as a *separate* decision from the identifier
   question (§4.3), the two unexplained `hr_db` journey facts (§5.4), and the gate's four-spec scope (§4.2 item
   3, §5.3) — each needs its own decision, and each is small enough to be its own request.
6. **After approval, the cheapest order is: HR → R1 → R2.** HR is one decorator and one spec, verifiable live in
   one screen; R1 is one command with a certification step; R2 needs a contract decision **before** any diff, and
   it is the only one that can strip data if it is used before its validation lands.
7. **Everything stays on Development.** Every measurement here is `core_db` / `hr_db` on the Development stack,
   tenant `tenant-test-1`. Nothing in this report is evidence about any other database.

---

## 7. What this phase does not claim

- **Not that 7.15 has produced a result.** It is `PENDING BY SCHEDULE` (§1); no part of its outcome is filled,
  and no part of the nine events is re-verified here.
- **Not that R1 is safe to run unattended.** It is *ready to request*: without D1–D4 and P1–P5 it is a command
  that rewrites the development login's hash.
- **Not that the 68 are the only thing `db:seed` writes.** 68 `INSERT`s **and** one `User` `UPDATE` (§3.1) — the
  correction to 7.20H §4's "zero rows updated".
- **Not that R2 has a single right answer.** §4.5's three directions are a decision; the recommendation is a
  recommendation.
- **Not that the HR fix is verified.** It is *ready for G-1*: read, not run. The stale block is called stale
  because the route and the permission were read and the catalogue was measured — the suite itself was not run
  (§5.3).
- **Not that `hr_db`'s journey anomalies are defects.** 9 flowless requests and 2 `CANCELLED` requests with an
  `ACTIVE` instance are recorded as measurements and left unadjudicated (§5.4).
- **Not that RBAC is healthy after R1.** Grants are one axis, holders another (today `SUPER_ADMIN` 6, `ADMIN` 2,
  `OPERATIONS_ADMIN` 1, everything else 0), module entitlements a third (complete for this tenant), and the
  2026-10-14 writer remains unattributable.
- **Not that the actor-identity defect is closed.** 7.15A observed 9/9 `AUDIT PERSISTED`; the scheduled second
  observation has not happened.

---

## 8. Writes and artifacts of this phase

**Writes to data: none.** No `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `RETURNING`, `FOR UPDATE` or DDL was
issued. Every statement in all three probes runs under `BEGIN READ ONLY` with a single-method `$queryRawUnsafe`
adapter; the repository's only seed writer (`replaySeedOwnedMigrationProvisioning`) was never imported. No
migration, seed, backfill, relay pass, test suite or service action was executed — no `pm2` command, no API
restart, no `.env` edit. No `git` state-changing command: HEAD is `6ebdb4c` on `ui-redesign`, nothing was staged,
committed, stashed or checked out.

**Artifacts, all outside the workspace** (so the 7.20H evidence stays byte-identical):

| Artifact | Size | Contents |
|---|---|---|
| `%TEMP%\p720i-reconcile.cjs` | 10,806 B | the reconciliation probe (source) |
| `%TEMP%\p720i-reconcile.json` | 22,839 B | identity, replay census, matrix, the 68 with declaring migrations, census, grant chronology, holders, the bootstrap-account reading |
| `%TEMP%\p720i-catalogue.cjs` | 5,332 B | the identifier-contract probe (source) |
| `%TEMP%\p720i-catalogue.json` | 3,083 B | the 75 catalogue rows, domain census, `hr.leave.*` / `hr.mission.*` families, `ADMIN`'s 16 held grants, grant-id census |
| `%TEMP%\p720i-hr-surface.cjs` | 6,513 B | the `hr_db` decision-surface probe (source) |
| `%TEMP%\p720i-hr-surface.json` | 12,948 B | approval tables, `decision_reason` nullability, both CHECK constraints, the step/request census, the journey join |

**Artifact inside the workspace:** this report
(`docs/reports/PHASE-7.20I-REMEDIATION-READINESS.md`) — the only file this phase created, and the only write of
any kind it performed. The working tree already carried other changes from earlier phases before this one began;
none of them was touched.

**Not read, not printed:** any password, hash, token or connection string value. Only host and database names,
row counts, schema facts, role/permission **names and ids**, and one *label* about the bootstrap credential.

---

**End of PHASE 7.20I. Three requests, none of them executed; one schedule, untouched; one set of numbers that can
be diffed against 7.20H line by line.**












