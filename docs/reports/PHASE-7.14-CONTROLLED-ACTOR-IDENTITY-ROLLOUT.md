# PHASE 7.14 — CONTROLLED ACTOR-IDENTITY ROLLOUT (Development)

**Scope:** apply the PHASE 7.13 patch and its migration to the Development workspace
(`E:\Ariya-Dev`, branch `ui-redesign`), validate it against the Development cluster
(`ariya-dev-postgres`, port `15433`), and deliberately resume the Development runtime so the nine
historical outbox events can be recorded when they become due. **Production and `E:\ERP` were not
touched, nothing was staged, committed, pushed, stashed, reset or checked out, and none of the nine
historical outbox rows was altered, deleted, acknowledged, rescheduled or manually replayed.**

**Status: COMPLETE for every step that could be executed tonight, with one part necessarily
PENDING (section 9).** The patch is applied, the migration is deployed, the client the runtime
loads knows the new column, the focused suites and the type-check are green, the runtime is
activated, and the new behaviour was **proved live on the Development stack** (sections 7 and 8).
The nine historical events were **not** processed, and that is the designed outcome of this phase
as it stands tonight: every one of them is parked with a future `next_at`, so no relay pass can
claim it yet. No success is claimed on the basis of an outbox count.

---

## 1. What was authorized, and what that meant in practice

The operator approved the PHASE 7.13 patch and the deliberate processing of the nine historical
Development outbox events **after all safety gates pass**, with these conditions: identify the
watcher and the relay first and verify a way to pause them; apply only to Development; run only the
directly affected tests; do not touch the nine rows; do not stage/commit/push; stop and report if
the environment or watcher ownership is ambiguous.

The environment was **not** ambiguous once measured (section 2), so the rollout proceeded rather
than stopping. Two judgement calls are called out explicitly because they narrow what was executed
relative to the widest reading of the brief:

1. **The backfill was run in DRY RUN only** (section 6.4). Applying it would set `actorIdSnapshot`
   on ~894 legacy rows and therefore change their idempotency digests — a one-way change to
   historical data that the brief did not authorize (it authorized processing the *nine*, not
   repairing the *894*). Its dry-run result reproduces the reviewed number exactly.
2. **One labelled probe row was written to the Development trail** (section 8) because the
   deleted-actor fallback could not otherwise be verified on the Development stack tonight: the
   nine are not due until 2026-10-28 04:39:43Z at the earliest. The row is unmistakably labelled and
   disclosed in section 10.

---

## 2. Target environment, positively identified

| item | value | how it was established |
|---|---|---|
| workspace | `E:\Ariya-Dev` | cwd; branch `ui-redesign`; HEAD `6ebdb4cab95fe757caa791705449156e3ca13481` |
| patch | `docs\reports\PHASE-7.13-ACTOR-IDENTITY-SNAPSHOT.patch` | 43,900 bytes, sha256 `DF2453922F32934F5A5C81F23BC50F55078EF4FB5CBED42D991506D528E8DBF9` |
| Development database | `core_db` @ `localhost:15433` | Prisma's own output: `Datasource "db": PostgreSQL database "core_db", schema "public" at "localhost:15433"` |
| database container | `ariya-dev-postgres` (`pgvector/pgvector:pg16`, `0.0.0.0:15433->5432`) | `docker ps`; the only container publishing 15433 |
| dev API | pm2 app `ariya-api`, listening on **13001** | pm2 jlist; `Get-NetTCPConnection` → port 13001 owned by the API pid |
| ERP / Production stack | `aria-erp-*` containers, DB `postgres:5432` **inside their own compose network** | `docker inspect aria-erp-api` shows `postgres:5432`, and it is not on 15433 |
| pre-existing WIP | 826 status entries (7.13 applied on top of them) | `git status --short` before/after (section 4) |

**The isolation argument, measured rather than asserted:** the `aria-erp-*` stack (the Production
compose project) resolves its databases to `postgres:5432` on its own network and publishes only
3000/3001/5433/…; it cannot reach `ariya-dev-postgres`. The four tenant databases holding the nine
outbox rows are reachable only through port 15433, which only the Development API uses. Nothing in
this rollout addressed Production, and no command in this session named a Production host, URL or
container.

---

## 3. Watcher and relay control: identified first, then paused with proof

### 3.1 The ownership chain (the ambiguity that stopped nothing this time)

```
pm2 daemon (pid 7600)
└── pm2 app "ariya-api" (pid 24824, restarts=30, watch=false, autorestart=true)
    └── nest start --watch (pid 9300, started 2026-10-27 00:27:14)
        └── cmd.exe /d /s /c "node --enable-source-maps apps\api\dist\main" (pid 21784)
            └── node apps\api\dist\main (pid 16792, listening on :::13001)
```

`ariya-docker-watch` (pid 25560) is a pm2 app running `scripts/docker-watch.cjs`; it keeps the
`ariya-dev-*` containers alive and has nothing to do with code watching. It was left running on
purpose, so Postgres could not disappear mid-rollout.

### 3.2 The relay that can process the nine

Four services, one per context, each an `OnModuleInit` loop **inside the API process**:

| service | database | loop |
|---|---|---|
| `HrAuditOutboxRelayService` | `hr_db` | `setInterval` 10 s + an immediate drain on cold start |
| `CommerceAuditOutboxRelayService` | `commerce_db` | same |
| `ProductionAuditOutboxRelayService` | `production_db` | same |
| `AuditOutboxRelayService` (financial) | `finance_db` | same |

Each tick reads `"AuditOutbox"` rows with `nextAt <= now()` (batch 50), claims one optimistically,
dispatches it through `AUDIT_PORT`, and deletes it only on a `recorded`/`duplicate` verdict. There
is **no separate worker, no queue-consumer process and no cron entry** for these rows, and no
environment flag gates them — which is exactly why pausing the API pauses processing. A scan for
any other process running `apps\api\dist\main` or `nest.js start` returned **none**, so the four
relays have exactly one possible owner.

### 3.3 The pause, verified rather than inferred

| check | before | after `pm2 stop ariya-api` |
|---|---|---|
| pm2 status | `ariya-api online` pid 24824 | **`stopped`**, pid 0, `restarts=30` unchanged |
| TCP 13001 reachable | `True` | **`False`** |
| pids 9300 / 21784 / 16792 | all alive | **0 alive** |
| any other `dist\main` / `nest start` | — | **none** |

Every write of this rollout (patch, migration, client regeneration, tests, probes) happened while
the API was stopped, so no watcher could rebuild and no relay could tick. The restart was a
separate, deliberate command (section 7).

**This also closes the PHASE 7.13 open item 7.2 as far as it can matter operationally.** The watcher
that rebuilt the API ten times during that implement-only phase is a **pm2-managed app**, i.e. it is
positively controllable (`pm2 stop` / `pm2 restart` plus the port check above); the earlier mystery
was about *why* it rebuilt, never about *whether* it could be stopped. The cause of those ten
rebuilds is still unattributed, and that risk is carried forward in section 12 rather than papered
over.

---

## 4. Patch application

```
cd E:\Ariya-Dev
git status --short          # 826 entries, recorded to a temp file first
git apply --check -p2 docs\reports\PHASE-7.13-ACTOR-IDENTITY-SNAPSHOT.patch   -> exit 0
git apply       -p2 docs\reports\PHASE-7.13-ACTOR-IDENTITY-SNAPSHOT.patch     -> exit 0
```

* **HEAD unchanged** before/after (`6ebdb4ca…`), **stash list still empty**, and the status delta
  contains no removals — only three new entries appeared (` M platform-audit-read.spec.ts`,
  `?? prisma/backfill-audit-actor-snapshot.ts`, `?? prisma/core/migrations/20261027204500_…/`),
  because five of the six modified files were *already* ` M` from earlier phases.
* **Content identity, 8 of 8:** every patched path was SHA-256 compared against the verified
  isolated implementation tree (`E:\p713-isolated`). Seven matched byte-for-byte; the eighth
  (`prisma/core/schema.prisma`) differed only in line endings, and `git diff --no-index` reported
  **no content difference**. All workspace copies are pure CRLF, matching the repo convention
  (`core.autocrlf=true`, no `.gitattributes`) and the untouched control files — so the patch
  introduced no invisible whitespace rewriting.
* The deployed audit binding is byte-identical to the measured one: `platform-audit.service.ts` =
  **`FE72777211E13EBB`** (the file the 7.13 performance numbers were measured on); the shipping
  baseline file remains `2EF3BE878FCE5069`.
* The patched files carry the expected 7.13 markers (13 hits in the service, 6 in the contract,
  1 in the schema).

---

## 5. Migration

### 5.1 Before deploying

```
cd E:\Ariya-Dev\apps\api
prisma migrate status --schema=prisma/core/schema.prisma
  Environment variables loaded from .env
  Datasource "db": PostgreSQL database "core_db", schema "public" at "localhost:15433"
  69 migrations found in prisma/migrations
  Database schema is up to date!
```

A pre-existing oddity was checked before deploying, because it is the classic way a deploy stops
with `P3009`: `_prisma_migrations` holds **two** rows named
`20261026120000_announcement_audience_attachments_reads`. The unfinished one is not a failure — it
carries `rolled_back_at = 2026-10-26 11:39:33.229081+00` and `applied_steps_count = 0`, while the
second row finished at `2026-10-26 11:39:35.743338+00`. Prisma therefore sees a rolled-back
attempt, not a failed migration, and `migrate status` agreed (`up to date`). Nothing was assumed
away here; it was read out of the table.

### 5.2 The deploy

```
prisma migrate deploy --schema=prisma/core/schema.prisma
  70 migrations found in prisma/migrations
  Applying migration `20261027204500_audit_log_actor_id_snapshot`
  All migrations have been successfully applied.                                   -> exit 0
```

Post-deploy verification, read from the database rather than from the CLI's summary:

| check | result |
|---|---|
| `_prisma_migrations` row | `started_at 2026-10-27 17:48:47.467882+00`, `finished_at 17:48:47.487959+00`, `applied_steps_count = 1` |
| new column | `actorIdSnapshot` / `text` / `is_nullable = YES` |
| migrations finished | 69 → **70** |
| **no index added** | `AuditLog` indexes still exactly `AuditLog_pkey`, `AuditLog_auditId_key`, `AuditLog_createdAt_idx`, `AuditLog_requestId_idx`, `AuditLog_resourceType_resourceId_idx`, `AuditLog_userId_idx` |
| trail untouched by the migration | 1265 rows, fingerprint `f0d24d8662757063d50ba9aaa06fd3f3` (unchanged), 0 of the nine present |

The migration is additive and metadata-only: a nullable column with no default, so PostgreSQL 11+
adds a catalog entry and rewrites no heap. It ran while the API was stopped, and the pre-7.13 code
was measured in 7.13 §5.2 to work **with and without** the column, so the migration carried no
coupling to the code deploy.

**Rollback protocol is unchanged and is a forward revert.** 7.13 measured `P3012` on
`prisma migrate resolve --rolled-back` for an applied migration, so undo means deploying a
subsequent, explicitly reviewed migration (7.13 §9.3); the new column is nullable, so pre-7.13 code
runs against it without change.

---

## 6. Client regeneration, the runtime's client, and the backfill

### 6.1 The operational trap that had to be handled (it would have broken the API)

`PrismaService` imports `'../generated/core-client'`. Compiled, that resolves from `dist/database/`
to **`apps/api/dist/generated/core-client`** — confirmed in the compiled output:
`const core_client_1 = require("../generated/core-client");`.

The generated client is a real directory containing **`.js`** runtime files (`index.js` 483,805 B,
`runtime/library.js`, query engines) plus `index.d.ts`. `tsconfig.json` does **not** set `allowJs`,
so `tsc` cannot emit those files — and `nest start --watch` **never runs the npm `postbuild`
hook**. The project's own `postbuild` step exists precisely to paper over this: it copies
`src/generated` → `dist/generated` after `nest build`. Therefore **regenerating
`src/generated/core-client` alone would have left the running API with a client that does not know
`actorIdSnapshot`**, and its first write would have failed with
`Unknown field actorIdSnapshot … for model AuditLog` — a failure that would have looked like a
defect in the patch.

**The repository already knows this, and its pm2 path automates it.** `scripts/run-api-dev.cjs` — the
pm2 app's entry point — runs `npm run prisma:generate` and then the same
`src/generated` → `dist/generated` copy **before** it spawns `nest start --watch`, and it refuses to
boot if generation fails. So a **pm2 restart is the safe activation path** after a schema change,
while a watch rebuild recompiles TypeScript and copies nothing. Tonight's manual copy was therefore
belt-and-braces rather than the only thing standing between the API and a stale client — but it is
what made the client correct *before* the restart, and it is what would be required if the runtime
were ever left to rebuild on its own.

Handled explicitly, in this order (API stopped throughout):

1. `prisma generate --schema=prisma/core/schema.prisma` →
   `Generated Prisma Client (v5.22.0) to .\src\generated\core-client in 563ms`, exit 0.
2. The `postbuild` copy, executed as the same logic (temp script, repo untouched):
   `rmSync(dist/generated)` → `mkdirSync(dist)` → `cpSync(src/generated, dist/generated)`.

Evidence afterwards: `src` and `dist` copies both contain `actorIdSnapshot` in `index.d.ts`,
`index.js` and the embedded `schema.prisma`; and the **dist** client's own DMMF lists `AuditLog`
with **22 fields** — `id, auditId, requestId, tenantId, correlationId, userId, actorIdSnapshot,
ipAddress, userAgent, sessionId, action, resourceType, resourceId, oldValue, newValue,
changedFields, success, reason, durationMs, changes, createdAt, user`.

Because a later rebuild could in principle wipe that directory, the risk was measured rather than
assumed: there is **no `nest-cli.json`** anywhere outside `node_modules`, so Nest's default
`deleteOutDir: false` applies — and the activated watcher's own build then confirmed it
empirically: `dist/generated/core-client/index.js` still carries its **21:26:52** timestamp after
the 21:27:3x rebuild, i.e. the watcher did **not** touch the generated client.

### 6.2 Read-only proof that the client and the migrated column agree (before activation)

Through the exact specifier the runtime uses, against the Development database:

```
resolved                  E:\Ariya-Dev\apps\api\dist\generated\core-client\index.js
dmmf_has_actorIdSnapshot  true
SELECT_actorIdSnapshot_OK {"id":"adc322f5-...","auditId":"86c3cbd8-...","userId":"super-admin-user","actorIdSnapshot":null}
audit_rows 1265 | null_snapshots 1265 | non_null_snapshots 0
```

This is the intended reading for a legacy trail: every pre-existing row is `NULL`, which is the
documented meaning of "written before this phase" — the snapshot is the format marker, and nothing
was invented for the 371 rows whose actor is already gone.

### 6.3 Backfill: dry run on Development, **not applied**

```
CORE_DATABASE_URL=<from apps/api/.env>  ts-node -T prisma/backfill-audit-actor-snapshot.ts
  DRY RUN batch=1000 sleep=50ms recoverable=894 unrecoverable=371 alreadyDone=1
  batch=1 cursor=fff0a733-5696-43c0-b512-2618327b4ff8 processed=894 total=894 ms=0
  done batches=1 would update=894 remaining recoverable=894 unrecoverable=371        -> exit 0
  P713_BACKFILL_CONFIRM=<unset>  =>  SELECT-only, zero writes
```

`894 / 371` matches the reviewed prediction in 7.13 exactly (`alreadyDone=1` is the probe row of
section 8). **The write was deliberately not performed:** repairing 894 rows would change their
idempotency digests and is a one-way change to historical data, i.e. a separate decision with its
own review — the brief authorized processing the *nine*, not repairing the *894*. The script is
idempotent, keyset-batched and resumable, so applying it later is a deliberate, repeatable command
(`P713_BACKFILL_CONFIRM=1`).

---

## 7. Pre-activation validation: tests, then deliberate activation

### 7.1 Exact commands and exit codes

Run from `apps/api` while the API was stopped (jest writes to stderr, which PowerShell 5.1 with
`$ErrorActionPreference='Stop'` converts into a terminating error, so both suites were launched via
`Start-Process` with separated streams to obtain the **true** exit codes):

| gate | command | result |
|---|---|---|
| audit suite | `node --experimental-vm-modules ../../node_modules/jest/bin/jest.js src/platform/audit --ci` | **exit 0** — 5 suites, **130/130** tests |
| relay suite | `node --experimental-vm-modules ../../node_modules/jest/bin/jest.js audit-outbox-relay --ci` | **exit 0** — 4 suites, **51/51** tests |
| types | `tsc --noEmit -p tsconfig.json` | **exit 0**, zero diagnostics |
| lint | `eslint src/platform/audit/*.ts prisma/backfill-audit-actor-snapshot.ts` (shim, `.cmd`) | **exit 0**, no findings |
| backfill | dry run, section 6.3 | **exit 0**, `would update=894`, 0 writes |
| migration | `migrate deploy`, section 5.2 | **exit 0**, 1 migration applied |

130 and 51 are exactly the counts the 7.13 report records, which is the expected result: the
deployed file hashes are identical to the measured ones (section 4).

### 7.2 Activation (a single, deliberate command)

```
pm2 restart ariya-api
```

| check | result |
|---|---|
| pm2 | `ariya-api online`, pid **15568**, `restarts=30` (unchanged — no crash loop) |
| TCP 13001 | **True** |
| new process tree | `nest.js start --watch` pid 26876 (21:27:10) → `dist/main` pid **25588** (21:27:47) |
| compiled artifact carries 7.13 | `dist/platform/audit/platform-audit.service.js` (21:27:36, rebuilt by the watcher) contains `record.actor.unlinked` ×1, `AuditLog_userId_fkey` ×3, `actorIdSnapshot` ×5, `historicalAuditActorId` ×4 |
| generated client survived the rebuild | `dist/generated/core-client/index.js` timestamp unchanged (21:26:52) |

**The activation itself changed nothing in the data.** Immediately after the restart, all four
tenant outboxes and the trail were fingerprinted again and matched the pre-write baseline exactly:

| database | outbox rows | outbox fingerprint | nine rows | nine fingerprint | `due_now` |
|---|---|---|---|---|---|
| `hr_db` | 4 | `e9bd6603865cd7d692c6b05fd81d027b` | 4 | `4c1650d0f69f0bea35f7c1d6e26d35a3` | 0 |
| `commerce_db` | 1 | `a55d755c8df98e09890f802274c5f035` | 1 | `508cc00ddfc56e86efc9648049172240` | 0 |
| `production_db` | 2 | `d8c9d36f0b7c22a6fc1655056b11aae6` | 2 | `f4ab3f9192ec4f3455b35c6344fae23d` | 0 |
| `finance_db` | 2 | `346808c285d528752f1aba7dc186afae` | 2 | `1485b85296bd9a974f8e0652b4fa552c` | 0 |

That is the predicted and desirable outcome: **`due_now = 0` everywhere**, because every one of the
nine is parked with a future `nextAt`. The cold-start drain each relay performs on boot therefore
had nothing to claim.

---

## 8. Live validation of the new behaviour **on the Development stack**

The nine events cannot validate anything tonight (not due until 2026-10-28 04:39:43Z at the
earliest), so the deleted-actor path was exercised by inserting **one real outbox event** into
`finance_db` — shaped exactly like a producer's row, but labelled — and letting the **activated
relay** deliver it. Pre-check, on the database:

```
AuditLog_userId_fkey | f | n | FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE SET NULL
probe_actor_exists   0                    -- the actor really is gone, so the FK must refuse
User.id data_type    text
```

### 8.1 Probe A — the fallback (what this phase exists to do)

An outbox row with `next_at = now()`, `audit_id = 0714ae00-0000-4000-8000-0000000a0001`,
`actorId = 0714ac00-0000-4000-8000-0000000b0001` (absent), `resource = 'p714.rollout.probe'`,
`action = 'verify-actor-snapshot'`, `tenantId = 'p714-probe-tenant'`, plus `requestId`,
`correlationId`, `ip`, `userAgent`, `success`, `changedFields`, `oldValue`, `newValue` — the same
field set a Financial producer writes (`occurredAt` supplied fresh, which the digest excludes).

Within one 10 s tick the relay claimed it and the platform recorded it:

| evidence | result |
|---|---|
| trail row | `auditId` `0714ae00-…a0001`, **`userId` = NULL**, **`actorIdSnapshot` = `0714ac00-…b0001`**, `tenantId` `p714-probe-tenant`, `resourceType` `p714.rollout.probe`, `action` `verify-actor-snapshot`, `success` t, `createdAt` `2026-10-27 18:00:15.808` |
| trail size | 1265 → **1266** (exactly one row) |
| rows with a snapshot | **1** |
| `userId IS NULL` rows | 371 → **372** (371 unrecoverable legacy + this one) |
| outbox | the probe row was **deleted by the relay** (its designed disposition for `recorded`); `finance_db` back to 2 rows, nine fingerprint unchanged |
| API log (`pid 25588`) | a real `PrismaClientKnownRequestError` code **`P2003`** on `this.prisma.auditLog.create()` at `platform-audit.service.ts:179`, `meta.field_name = "AuditLog_userId_fkey (index)"`, immediately followed by `stage: "record.actor.unlinked"` with `auditId`, `auditLogId` `c2b2a544-baa5-4d09-bbb7-7a007f86e729`, `actorId`, and the message *"Audit actor is no longer resolvable - recorded with the actor snapshot and no relational link"* — and **no further error**, i.e. exactly one fallback insert and no retry loop |

So on the Development stack the refused insert was followed by **one** extra statement, which is the
structural cost the isolated harness measured (`2 → 3` on the failing path, `2 → 2` on the working
one).

### 8.2 Probe B — exact redelivery (the regression this phase fixes)

The same `audit_id` was re-inserted with the identical payload and only a fresh `occurredAt`
(`AuditDigestSubject` deliberately excludes the producer clock):

| evidence | result |
|---|---|
| outbox row | **deleted by the relay** — `probe_outbox_rows = 0`, `outbox_rows` back to 2 |
| trail size | **still 1266** — no second row |
| the existing row | unchanged: still exactly 1 snapshot, same `createdAt` `18:00:15.808` |
| API log | `stage: **"record.duplicate"**` with the same `auditId` and the **existing** `auditLogId` `c2b2a544-…` |
| nine | untouched; `nine_in_trail` 0, `nine_rows` 2, fingerprint `1485b85296bd9a974f8e0652b4fa552c` unchanged |

**This is the live proof that the false-`conflict` regression is gone.** The row's relational
`userId` is `NULL`, so pre-7.13 the stored side of the digest would have rendered the actor as
`null` while the arriving event still carried it — the same event would have looked *different* and
been classified `conflict` (row kept, `attempts = 1`, parked `+24h`). Instead the stored identity
was read from `actorIdSnapshot` through `historicalAuditActorId`, the digests matched, and the
verdict was `duplicate`. The disposition is not inferred from a log alone: `conflict`/`rejected`
**keep** the row, `recorded` is impossible for an `auditId` that already exists (the unique index
would refuse it), so *row deleted + trail row count unchanged* can only be `duplicate` — and the
service logged exactly that.

### 8.3 What was deliberately **not** probed live in Development

A `conflict` probe (same `auditId`, different payload) would have left a **permanently parked**
extra outbox row in `finance_db`. That path is covered by the unit suites and by the 7.13 harness
against a real PostgreSQL, so it was not re-created here to avoid leaving a lasting artifact in the
Development outbox.

---

## 9. Per-event outcomes for the nine historical records

**None of the nine has been processed, and none could have been.** Every row is parked with a
`nextAt` in the future, so `due_now = 0` in all four databases both before and after activation, and
the relay selects only `nextAt <= now()`. Not one of their nine `auditId`s appears anywhere in the
activated process's log (0 matches), and all nine fingerprints are unchanged.

| # | database | auditId | resource / action | attempts | `next_at` (UTC) | due (local, +03:30) |
|---|---|---|---|---|---|---|
| 1 | `finance_db` | `6b941e2e-e7f5-4c89-baba-4e0a073af158` | financial.check-request / submit | 100 | 2026-10-28 04:39:43.127 | 08:09:43 |
| 2 | `finance_db` | `37b00194-807c-448d-bc00-15023e7afdda` | financial.check-request / approve | 100 | 2026-10-28 04:39:43.141 | 08:09:43 |
| 3 | `commerce_db` | `c81dfa2c-12de-4154-a15c-f1df0c5e6ea2` | commerce.purchase_document / submit | 100 | 2026-10-28 05:26:30.167 | 08:56:30 |
| 4 | `production_db` | `bd62be19-3578-49a7-8c3f-96d694d66b1d` | production.bom.change / submit | 100 | 2026-10-28 14:31:36.979 | 18:01:36 |
| 5 | `production_db` | `5632115a-429d-410f-aadb-a5d669eec011` | production.bom.change / submit | 100 | 2026-10-28 14:33:47.022 | 18:03:47 |
| 6 | `hr_db` | `cee13ddc-a27c-431c-bbbc-efadaa903d57` | hr.mission / approve | 72 | 2026-10-28 16:04:13.746 | 19:34:13 |
| 7 | `hr_db` | `fe0af971-7eab-45f2-8a8a-57d48dd9c031` | hr.mission / submit | 46 | 2026-10-28 16:05:15.299 | 19:35:15 |
| 8 | `hr_db` | `a010eca3-b701-4f74-a61b-5f18cb3fcc13` | hr.mission / approve | 46 | 2026-10-28 16:05:15.448 | 19:35:15 |
| 9 | `hr_db` | `e33410d7-2e3f-4c03-a8fc-c111517ed7f5` | hr.mission / approve | 45 | 2026-10-28 16:07:00.443 | 19:37:00 |

**Outcome status: PENDING BY SCHEDULE for all nine.** Five are at the 100-attempt park horizon
(once-daily retry); the four HR rows are the four parked `+24h` by the 7.12 decision and carry
attempts 45–72. The schedule was deliberately **not** touched: rescheduling them is explicitly
prohibited by the brief, and it is also unnecessary — the relay will pick each one up as it becomes
due, now that the runtime that records it is deployed and running.

**Predicted outcome for each of the nine** (the basis, not a wish): all nine `actorId`s are absent
from `core."User"` (measured: `nine_actors_present = 0`), and each payload is a real producer
payload that previously reached the trail-write step and was refused only with
`AUDIT_ACTOR_UNRESOLVED`. Each should therefore take exactly the path Probe A just demonstrated:
the insert is refused by `AuditLog_userId_fkey`, one fallback insert records the row with
`userId = NULL` and `actorIdSnapshot = <the event's actorId>`, the platform logs
`stage: 'record.actor.unlinked'`, and the relay deletes the outbox row. If that holds for all nine,
the end state is: trail **1266 → 1275**, rows with a snapshot **1 → 10**, `userId IS NULL`
**372 → 381**, and all four tenant outboxes at **0 rows**.

**How to observe it, and what would falsify the prediction** (run after 2026-10-28 04:39:43Z; the
queries are the same ones this report used):

```sql
-- core_db: one row per historical event, with the identity that must survive
SELECT "auditId", "userId", "actorIdSnapshot", "resourceType", "action", "createdAt"
FROM "AuditLog" WHERE "auditId" IN (/* the nine */) ORDER BY "createdAt";

-- each tenant db: a row that is STILL there after its due time is a failure, not a delay
SELECT audit_id, attempts, next_at FROM "AuditOutbox"
WHERE audit_id IN (/* that database's slice of the nine */) ORDER BY next_at;
```

A row that remains in the outbox after its `next_at` — with `attempts` incremented — means the
delivery failed; the log line to read is `stage: 'relay.rejected'` / `'relay.conflict'` for the
matching `auditId`, and the correct response is to stop and capture evidence rather than delete or
rewrite the row. One non-failure variant to expect and not misread: if an actor id is **re-created**
in Core before its event becomes due, that event takes the normal path instead — `userId` is set and
the snapshot is still written — so `userId = actorIdSnapshot` for that row is correct behaviour, not
a regression.

---

## 10. The only data this rollout added to Development (full disclosure)

Everything else is byte-identical to the pre-write baseline. The single addition is the Probe A row
of section 8.1, written through the **real** relay → `AUDIT_PORT` → Core binding path (it is not a
hand-written trail row — a hand-written row could not have produced the `P2003` → fallback sequence
in the log):

| field | value |
|---|---|
| `AuditLog.auditId` | `0714ae00-0000-4000-8000-0000000a0001` |
| `id` (trail row id) | `c2b2a544-baa5-4d09-bbb7-7a007f86e729` |
| `userId` / `actorIdSnapshot` | **NULL** / `0714ac00-0000-4000-8000-0000000b0001` |
| `tenantId` | `p714-probe-tenant` (a tenant that does not exist, so no real tenant's scoped read can surface it) |
| `resourceType` / `action` | `p714.rollout.probe` / `verify-actor-snapshot` |
| `createdAt` | `2026-10-27 18:00:15.808` |
| created by | `finance_db.AuditOutbox` row `0714e0b0-…0d0001`, deleted by the relay exactly as designed; the redelivery row `…0d0002` likewise deleted |

**Why it was left in place:** an audit trail is append-only, and removing a row from it is a worse
act than adding a labelled one — a future reader of this trail will see this row and can identify it
by `auditId`, `resourceType` or tenant. It is not one of the nine, it does not affect any tenant's
data, and it is the artifact that makes tonight's live validation auditable. Deleting it is an
explicit, separately authorized operation, deliberately not taken here.

---

## 11. Post-rollout state

### 11.1 Data

| item | baseline (pre-write) | final | verdict |
|---|---|---|---|
| `hr_db` outbox rows / fingerprint | 4 / `e9bd6603865cd7d692c6b05fd81d027b` | 4 / `e9bd6603865cd7d692c6b05fd81d027b` | identical |
| `commerce_db` outbox rows / fingerprint | 1 / `a55d755c8df98e09890f802274c5f035` | 1 / `a55d755c8df98e09890f802274c5f035` | identical |
| `production_db` outbox rows / fingerprint | 2 / `d8c9d36f0b7c22a6fc1655056b11aae6` | 2 / `d8c9d36f0b7c22a6fc1655056b11aae6` | identical |
| `finance_db` outbox rows / fingerprint | 2 / `346808c285d528752f1aba7dc186afae` | 2 / `346808c285d528752f1aba7dc186afae` | identical |
| nine-row fingerprints (per db) | `4c1650d0…`, `508cc00d…`, `f4ab3f91…`, `1485b852…` | same four | identical |
| `AuditLog` rows | 1265 | **1266** (+1: the disclosed probe) | expected |
| `AuditLog` rows with a snapshot | 0 | **1** | expected |
| `AuditLog` rows with `userId IS NULL` | 371 | **372** | expected |
| the nine in the trail | 0 | **0** | untouched |
| migrations finished | 69 | **70** | expected |

### 11.2 Runtime and repository

| item | value |
|---|---|
| pm2 | `ariya-api online`, pid 15568, **restarts still 30** (no restart loop); `ariya-web` and `ariya-docker-watch` untouched |
| API | TCP 13001 reachable; `nest start --watch` 26876 → `dist/main` 25588 |
| activated-process log (pid 25588) | 730 lines: **level 30 ×721, level 40 ×9, level 50 ×0**; stages `record.actor.unlinked` ×1, `record.duplicate` ×1; **mentions of the nine: 0** |
| git | HEAD `6ebdb4ca…` unchanged; stash list empty; status 826 → 830 entries (the patch's 3 new paths plus this report, all untracked); **nothing staged, committed, pushed, stashed, reset or checked out** |
| Production / `E:\ERP` | no command in this session addressed it; `aria-erp-*` containers keep running against `postgres:5432` on their own network |
| repo writes | only the report you are reading; all helper scripts and SQL lived in `%TEMP%` |

---

## 12. Performance evidence, and its limits

Two different kinds of evidence are involved and they are not interchangeable.

### 12.1 Structural gate — measured (isolated harness, PHASE 7.13)

Measured with a Prisma `$use` middleware that counts statements, in the isolated tree against a
disposable local cluster, **two runs per implementation**:

| path | before the patch | after the patch |
|---|---|---|
| success (actor exists) | **2 statements** | **2 statements** — no extra round trip |
| failure (actor FK refuses) | 2 statements, then rejection | **3 statements** — the refused insert plus exactly one fallback insert |

Latency, same harness, pooled means over the two runs: **4.761 ms** (pre-patch) vs **4.578 ms**
(post-patch) — inside run-to-run noise. **No latency improvement is claimed**; nothing on the
working path changed.

Why this still describes what was deployed tonight: the file the numbers were measured on
(`platform-audit.service.ts` = `FE72777211E13EBB`) is byte-identical to the file now in the
workspace and in the compiled artifact, the schema hunk and the contract are identical, and the only
new database object is a nullable column with no index. Re-measuring would have required rebuilding
the disposable cluster and the harness — work the brief explicitly discourages absent a regression
hypothesis — so the number is cited with its provenance instead of re-created.

### 12.2 Development runtime — observed tonight (different kind of evidence)

* The deleted-actor write produced **exactly one** refused insert and **exactly one** fallback: one
  `P2003` for `AuditLog_userId_fkey` at `auditLog.create`, then `stage: 'record.actor.unlinked'`, and
  **zero** level-50 (error) lines from the activated process. No retry loop, no repeated refusal.
* The redelivery inserted **nothing** (trail count unchanged) — the existing-row read path only.
* The activation itself and every relay pass in the observed window performed **no write at all**
  (`due_now = 0`).

### 12.3 Limitations, stated plainly

No latency figure was produced for the Development runtime tonight — Development was silent except
for the two probes (zero non-probe audit writes in the window), so there is no Dev-load latency
sample to report, and none is invented. The isolated numbers remain subject to 7.13's stated
limits: one workstation, loopback to a local container, small tables, no concurrency, and no HTTP or
queue layer in the loop. Nothing was measured on a production-sized trail, under concurrent relays,
or at the HTTP boundary.

---

## 13. Unexpected effects and process findings

1. **A false failure that cost a cycle:** the first `prisma generate` surfaced as `exit 1` even though
   it had generated correctly — PowerShell 5.1 with `$ErrorActionPreference='Stop'` turns the CLI's
   box-drawing output on the error stream into a terminating error. Both jest suites and `tsc` were
   subsequently run through `Start-Process` with separated streams, which reports the **true** exit
   codes quoted in section 7.1.
2. **Execution policy:** `pm2.ps1` and `npx.ps1` cannot load on this machine, so `.cmd` shims were
   used throughout (`pm2.cmd`, `node_modules\.bin\prisma.cmd`, `tsc.cmd`, `ts-node.cmd`).
3. **A mistake of mine, recorded because it could be misread later:** the `dist/generated` refresh
   and the client probe were initially issued in parallel. The probe transiently read the directory
   that was being replaced and reported `Unknown field actorIdSnapshot … for model AuditLog`, with a
   field list that looked stale — which, read in isolation, looks exactly like a defect in the new
   code. It was not: the serial re-run passed, and the DMMF inspection showed the dist client carries
   all 22 `AuditLog` fields including `actorIdSnapshot` and `auditId`. **Never probe a directory you
   are simultaneously replacing** — a rule this rollout earned rather than inherited.
4. **Quoting:** `docker exec … psql -c "… \"AuditLog\" …"` gets mangled by PowerShell's native-command
   argument passing; every non-trivial query in this rollout was therefore sent as a SQL file piped
   to `psql`'s stdin.
5. **The 7.13 watcher question is now bounded, not answered.** The watcher that rebuilt the shared dev
   API ten times during an implement-only phase is a pm2-managed app and is positively controllable
   (section 3). *Why* it rebuilt is still unattributed, but the search is now narrower than it was: the watcher's own
stdout records the event times (21:14:03, 21:14:04, 21:34:13, then 21:41:19, :21, :23, :25, :29,
:31, :36, :37, :45 — each followed within one second by `Found 0 errors. Watching for file
changes.`), while **no file under `apps/api` (including `dist`, excluding `node_modules`) has an
mtime inside those windows**, and no `src/` file changed after 21:27:50 at all. The obvious
hypothesis — that writing this report under `docs/reports/` was the trigger — was tested and
**refuted**: creating a scratch file there produced no watcher event within 44 s, and deleting it
produced none either, so the watch root is not the repository root. One consequence is measured and
worth carrying: those rebuilds **do** restart the app (new `dist/main` pid at 21:41:46, booting
normally at 21:41:52), so any in-place edit must assume a restart.
6. **A repo-wide operational finding worth keeping:** `nest start --watch` never runs the npm
   `postbuild` hook, and `tsc` cannot emit the generated Prisma client's `.js` files. Any schema
   change in Development therefore needs the client copied into `dist/generated` (or a full
   `npm run build`) before restart, or the running API will silently keep using the old client
   (section 6.1).

---

## 14. Residual risks and deliberate non-claims

1. **The nine historical events are still unprocessed** — pending by schedule, not by failure
   (section 9). No per-event outcome can honestly be reported until after 2026-10-28 04:39:43Z.
2. **The 371 unprovable legacy rows will always be unprovable**, and the 894 recoverable ones were
   **not** repaired: the backfill ran in dry-run only, because changing 894 digests is a one-way
   decision that belongs to its own review (section 6.3).
3. **The fix is one-way for what it records.** Rows written through the fallback carry
   `userId IS NULL` plus a snapshot; reverting the code leaves them in the trail and turns a
   redelivery of them back into a `conflict` (7.13 §9.3). Tonight's probe row is such a row, and
   Probe B is what a redelivery of such a row now looks like when the code is in place.
4. **The watcher's rebuild cause is bounded but unexplained** (7.13 §7.2 / section 13.5), and the two
   cheap hypotheses are now spent: no file in the watch root changed at the observed event times, and
   writing under `docs/` triggers nothing. Its rebuilds restart the API, so the rule for any in-place
   edit stays: `pm2 stop` + the port check, then a deliberate restart.
5. **The Development trail now contains one labelled probe row** (section 10). It is identifiable and
   was left in place on purpose.
6. **PHASE 7.12's deferred items are unchanged and still open:** the consumer-plane quarantine
   decision; and the alert that watches the relays' warnings, which lives outside this repository and
   must be re-pointed rather than fixed in code. The four HR rows parked `+24h` are four of the nine;
   this rollout does not repair them — it makes them **recordable** when they next come due, which is
   the resolution the operator chose.
7. **No Production readiness is claimed, and the PHASE 7.8 Realtime acceptance matrix is preserved
   unchanged** — nothing observed tonight is evidence about HTTP-level Realtime behaviour, so there is
   nothing to move in it.
8. **Not measured (unchanged from 7.13):** production-sized trail behaviour, concurrent relays acting
   on one outbox row, HTTP-boundary latency, and multi-node deployments.
9. **Not exercised live in Development:** the `conflict` and transient/outage paths. Deliberately so —
   a conflict probe would leave a permanently parked row (section 8.3) — and both remain covered by
   the unit suites and 7.13's real-PostgreSQL harness.
10. **The generated-client/`dist` gap is now a known operational hazard** (section 6.1) and is handled
    manually. Nothing in the repo automates the `postbuild` copy for watcher-driven rebuilds.

---

## 15. Verdict

| gate | requirement | result |
|---|---|---|
| Environment identity | workspace, branch, database and isolation established by evidence | **PASS** |
| Watcher / relay control | positively identified, paused with proof, resumed deliberately | **PASS** |
| Patch application | `--check` and `apply` exit 0; 8/8 files content-identical; HEAD/stash untouched | **PASS** |
| Migration (Development only) | nullable, no index, 70 migrations, trail unchanged | **PASS** |
| Runtime client | the client the API loads knows `actorIdSnapshot`; verified by DMMF + a live read | **PASS** |
| Focused tests | audit 130/130, relay 51/51, `tsc --noEmit` 0, all exit 0 | **PASS** |
| Backfill | dry run reproduces 894 / 371 / 1 | **PASS** (write deliberately not applied) |
| No unintended data change | all four outbox fingerprints and the trail identical across pause and activation | **PASS** |
| Normal path round trips | 2 → 2 statements, measured with a statement-counting middleware | **PASS** |
| Fallback precision (live) | exactly one `P2003` on `AuditLog_userId_fkey`, exactly one fallback, no recursion, zero errors | **PASS** |
| Actor identity retained (live) | `userId = NULL` **and** `actorIdSnapshot = <actor>` on the Development stack | **PASS** |
| Redelivery idempotency (live) | `record.duplicate`, no second trail row, outbox row cleared | **PASS** |
| The nine historical events | recorded via the deployed runtime | **PENDING BY SCHEDULE** — none is due before 2026-10-28 04:39:43Z; schedule untouched |
| Repository hygiene | nothing staged, committed, pushed, stashed, reset or checked out | **PASS** |
| Production readiness | — | **NOT CLAIMED** |

**Bottom line.** The PHASE 7.13 change is live in Development and behaves exactly as reviewed: the
actor's historical identity survives the loss of its referent, the relational link is not invented,
the working path gained no round trip, and a redelivery of an unlinked event is a `duplicate` rather
than a false alarm. The nine historical events were left alone, are still parked on their own
schedule, and will be recorded one by one as they become due — which is the only outcome the brief
permits without touching their rows. The one thing that can still falsify this report is that
processing: per-event outcomes should be collected after 2026-10-28 04:39:43Z using the queries in
section 9, and a row still in the outbox after its `next_at` is a failure to be captured, not
retried.

*No command in this rollout addressed Production or `E:\ERP`; no file outside the patched set and
this report was written; and no history in `E:\Ariya-Dev` was staged, committed, pushed, stashed,
reset or checked out.*
