/**
 * PHASE 8.6.1 (C-1) — THE MIGRATION-DECLARED PROVISIONING, READ OUT OF THE
 * MIGRATIONS THEMSELVES.
 *
 * THE DEFECT THIS ANSWERS (`prisma/seed-migration-replay.ts` documents it in
 * full): every `*_seed_*` Core migration grants what it grants by ENUMERATING
 * rows it does not own — the role-grant statements read `"Role"` / `"Permission"`
 * and the membership / feature-entitlement statements read `"Tenant"` — and
 * nothing but the seed ever created a `"Role"` or a `"Tenant"` row. On a database
 * that has never been seeded those `CROSS JOIN`s match ZERO rows: the whole
 * family is a NO-OP, its `count <> count` stop-guards compare `0 <> 0` and stay
 * silent, and a "successful" install cannot authorise anybody.
 *
 * The bootstrap is the only actor that runs AFTER the roles and the tenant
 * exist, so it completes that enumeration — with the MIGRATIONS' OWN SQL, read
 * out of their `migration.sql` files and executed verbatim. There is no second
 * copy of the grant set to drift.
 *
 * WHY THIS IS A SECOND IMPLEMENTATION AND NOT AN IMPORT
 * ----------------------------------------------------
 * `prisma/seed-migration-replay.ts` lives OUTSIDE `src`, and `tsconfig.json`
 * pins `rootDir: ./src` with an include of `src/**`. Importing it from `src`
 * would move the inferred build root up to `apps/api` and emit
 * `dist/src/main.js`, silently breaking the image's `CMD ["node","dist/main.js"]`.
 * So the algorithm is stated here, inside the build, and
 * `admin-bootstrap.spec.ts` asserts that BOTH extractors return the same
 * statement set for the same repository — the two cannot disagree about what the
 * migrations declare.
 *
 * TWO KINDS OF STATEMENT, TWO KINDS OF EXECUTION (identical to the seed's):
 *   1. Statements that do NOT read `"Tenant"` (the role-grant family) run
 *      verbatim — the bootstrap just created the roles and the catalogue.
 *   2. Statements that DO read `"Tenant"` would, verbatim, enrol EVERY tenant in
 *      the database. They run inside the bootstrap's own transaction with
 *      `SET LOCAL search_path = pg_temp, public` and a TEMPORARY `"Tenant"` table
 *      holding exactly the one bootstrap tenant: the SQL is still the migration's
 *      own text, but its `CROSS JOIN "Tenant"` reads exactly one row. Rows
 *      belonging to any OTHER tenant are counted before and after, and a
 *      difference ABORTS.
 *
 * IDEMPOTENT BY CONSTRUCTION: every replayed statement carries
 * `ON CONFLICT ... DO NOTHING`, so a re-run inserts nothing and an operator's
 * hand-provisioned rows are never rewritten.
 */
import * as fs from 'fs';
import * as path from 'path';

/** The tables a seed-owned Core migration fills by enumerating `"Role"` / `"Tenant"`. */
export const REPLAYED_TABLES: readonly string[] = [
  'RolePermission',
  'ModuleRegistrationTenant',
  'ModuleFeatureGrant',
];

/** One `INSERT` statement, read out of its migration and kept verbatim. */
export interface MigrationStatement {
  /** The migration directory it came from — its ordering key. */
  migration: string;
  /** The table the statement inserts into. */
  table: string;
  /** `true` when the statement reads `"Tenant"` and therefore runs under the tenant shadow. */
  enumeratesTenant: boolean;
  /** The statement itself, exactly as the migration wrote it (whole-line comments removed). */
  sql: string;
}

/** A whole-line SQL comment is dropped; an inline `--` inside a literal is NOT touched. */
const stripLineComments = (sql: string): string => sql.replace(/^[ \t]*--[^\r\n]*/gm, '');

const INSERT_RE = /INSERT\s+INTO\s+"([A-Za-z_]+)"([\s\S]*?);/gi;
// NOTE: no trailing `\b` after the quoted name — `"Tenant"` ends with a
// non-word character, so `"Tenant"\b` can never match and would classify every
// tenant-scoped statement as verbatim (i.e. "enumerate EVERY tenant").
const READS_TENANT = /\b(?:FROM|JOIN)\s+"Tenant"/i;

/**
 * Reads the replay set out of a Core migrations directory, in migration order
 * (the directory name IS the ordering key Prisma applies), and fails closed on
 * every way the set could become wrong rather than merely smaller.
 *
 * The selection rule is the seed's, statement for statement: a statement is
 * REPLAYED only when it inserts into one of `REPLAYED_TABLES`. Every other INSERT
 * in the inventory is none of this mechanism's business — migrations own their own
 * rows, and re-running their inserts from here would be exactly the duplication
 * this module refuses to introduce.
 */
export function extractMigrationStatements(migrationsDir: string): MigrationStatement[] {
  const replay: MigrationStatement[] = [];
  const unhandled: MigrationStatement[] = [];

  for (const migration of fs.readdirSync(migrationsDir).sort()) {
    const file = path.join(migration, 'migration.sql');
    const full = path.join(migrationsDir, file);
    if (!fs.existsSync(full)) continue;
    const cleaned = stripLineComments(fs.readFileSync(full, 'utf8'));
    INSERT_RE.lastIndex = 0;

    let match: RegExpExecArray | null;
    while ((match = INSERT_RE.exec(cleaned)) !== null) {
      const statement: MigrationStatement = {
        migration,
        table: match[1],
        enumeratesTenant: READS_TENANT.test(match[0]),
        sql: match[0].trim(),
      };
      if (REPLAYED_TABLES.includes(statement.table)) {
        replay.push(statement);
      } else if (statement.enumeratesTenant) {
        unhandled.push(statement);
      }
    }
  }

  if (unhandled.length > 0) {
    throw new Error(
      'C-1: the migration inventory enumerates "Tenant" into tables this replay does not know, ' +
        'so a fresh install would lose them again:\n  - ' +
        unhandled.map((s) => `${s.table} (${s.migration})`).join('\n  - ') +
        '\nExtend REPLAYED_TABLES (and the invariant checks below) before shipping that migration.',
    );
  }

  if (replay.length === 0) {
    throw new Error(
      `C-1: no replayed statements were found under "${migrationsDir}". A bootstrap that finds ` +
        'no declared provisioning would create an administrator who can authorise nothing.',
    );
  }

  for (const table of REPLAYED_TABLES) {
    if (!replay.some((statement) => statement.table === table)) {
      throw new Error(
        `C-1: no migration statement inserts into "${table}" any more, but this replay still ` +
          'expects it. Either the migration moved, or the table must be dropped from ' +
          'REPLAYED_TABLES deliberately.',
      );
    }
  }

  for (const statement of replay) {
    if (!/ON\s+CONFLICT/i.test(statement.sql)) {
      throw new Error(
        `C-1: the statement into "${statement.table}" in ${statement.migration} has no ` +
          'ON CONFLICT clause, so replaying it could duplicate rows. Refusing to replay it.',
      );
    }
  }

  return replay;
}

/**
 * Resolves the Core migrations directory, from the environment when set and from
 * two deterministic candidates otherwise. Never guessed: a directory that does
 * not exist is an error, not a default.
 */
export function resolveMigrationsDir(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): string {
  const explicit = String(env.ADMIN_BOOTSTRAP_MIGRATIONS_DIR ?? '').trim();
  const candidates = explicit
    ? [explicit]
    : [
        // 1. `apps/api/prisma/core/migrations` — the repository layout and the
        //    image layout (Dockerfile.backend copies `apps/api/prisma/core`), with
        //    the process started from `apps/api`.
        path.join(cwd, 'prisma', 'core', 'migrations'),
        // 2. The same directory reached from this module instead of from the cwd:
        //    `dist/platform/identity/admin-bootstrap` and
        //    `src/platform/identity/admin-bootstrap` are both four levels below
        //    `apps/api`, so one expression serves both build outputs.
        path.join(__dirname, '..', '..', '..', '..', 'prisma', 'core', 'migrations'),
      ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  throw new Error(
    'C-1: the Core migrations directory was not found. Looked in: ' +
      candidates.join(', ') +
      '. Set ADMIN_BOOTSTRAP_MIGRATIONS_DIR to the directory holding ' +
      '<timestamp>_<name>/migration.sql entries.',
  );
}

/** What the replay did, in numbers a report can quote without quoting secrets. */
export interface ReplayReport {
  statements: number;
  migrations: string[];
  grants: number;
  memberships: number;
  featureGrants: number;
  /**
   * Statements that inserted nothing. NOT a failure by itself — see
   * `replayMigrationProvisioning` for the measurement that establishes why — but
   * never silent either: the CLI prints them and the audit row counts them.
   */
  skipped: SkippedStatement[];
  bootstrapTenantId: string;
}

/** A statement the replay ran that left the database exactly as it found it. */
export interface SkippedStatement {
  migration: string;
  table: string;
}

/**
 * The minimal client surface the replay needs. Structural on purpose: it accepts
 * both a `PrismaClient` and an interactive-transaction client, so the caller
 * decides what is atomic.
 */
export interface ReplayClient {
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
}

const countRowsForOtherTenants = async (
  client: ReplayClient,
  bootstrapTenantId: string,
): Promise<{ memberships: number; featureGrants: number }> => {
  const rows = await client.$queryRawUnsafe<{ memberships: number; feature_grants: number }[]>(
    'SELECT ' +
      '(SELECT count(*)::int FROM "ModuleRegistrationTenant" WHERE "tenantId" <> $1) AS memberships, ' +
      '(SELECT count(*)::int FROM "ModuleFeatureGrant" WHERE "tenantId" <> $1) AS feature_grants',
    bootstrapTenantId,
  );
  return {
    memberships: rows[0]?.memberships ?? 0,
    featureGrants: rows[0]?.feature_grants ?? 0,
  };
};

/**
 * Replays the migration-declared provisioning, exactly once, in migration order.
 * Call it AFTER the roles, the permission catalogue and the bootstrap tenant
 * exist.
 *
 * WHY A 0-ROW STATEMENT IS RECORDED AND NOT AN ABORT
 * --------------------------------------------------
 * The first version of this module required every statement to insert at least one
 * row, on the reasoning that a statement which enumerates nothing is the silent
 * no-op this replay exists to prevent. MEASURED on a fresh core database, that
 * requirement cannot be met, and the reason is a property of the migrations
 * themselves rather than of the installation:
 * `20260828093000_seed_admin_permission_grants` grants the WHOLE permission
 * catalogue to SUPER_ADMIN/ADMIN/SECURITY_ADMIN/OPERATIONS_ADMIN with
 * `CROSS JOIN "Permission" ... ON CONFLICT DO NOTHING`. Every later, narrower grant
 * (e.g. `20260830130000_seed_survey_permission_grants`, which grants two survey
 * permissions to SUPER_ADMIN and ADMIN) therefore matches rows that ALREADY EXIST,
 * and `ON CONFLICT DO NOTHING` inserts nothing: affected-rows 0 means "the desired
 * state already holds", not "the enumeration found nothing".
 *
 * So the two cases cannot be told apart by a row count, and the guarantee moves to
 * where it can be checked by NAME: the caller's post-condition (every permission the
 * administrator's role must hold is verified to be granted) plus the aggregate
 * counts below. A statement that really enumerated nothing shows up there as a
 * missing permission, which aborts the transaction.
 */
export async function replayMigrationProvisioning(
  client: ReplayClient,
  bootstrapTenantId: string,
  migrationsDir: string,
): Promise<ReplayReport> {
  const replay = extractMigrationStatements(migrationsDir);
  const verbatim = replay.filter((statement) => !statement.enumeratesTenant);
  const tenantScoped = replay.filter((statement) => statement.enumeratesTenant);

  const report: ReplayReport = {
    statements: replay.length,
    migrations: [...new Set(replay.map((statement) => statement.migration))],
    grants: 0,
    memberships: 0,
    featureGrants: 0,
    skipped: [],
    bootstrapTenantId,
  };

  const record = (statement: MigrationStatement, rows: number): void => {
    if (rows === 0) {
      report.skipped.push({ migration: statement.migration, table: statement.table });
      return;
    }
    if (statement.table === 'RolePermission') report.grants += rows;
    else if (statement.table === 'ModuleRegistrationTenant') report.memberships += rows;
    else report.featureGrants += rows;
  };

  for (const statement of verbatim) {
    record(statement, await client.$executeRawUnsafe(statement.sql));
  }

  if (tenantScoped.length > 0) {
    const before = await countRowsForOtherTenants(client, bootstrapTenantId);

    // `pg_temp` FIRST, so the migration's own `CROSS JOIN "Tenant"` reads the
    // shadow created below while every real target table still resolves in `public`.
    await client.$executeRawUnsafe('SET LOCAL search_path = pg_temp, public');
    await client.$executeRawUnsafe('CREATE TEMPORARY TABLE "Tenant" ("id" text NOT NULL)');
    await client.$executeRawUnsafe('INSERT INTO "Tenant" ("id") VALUES ($1)', bootstrapTenantId);

    const shadow = await client.$queryRawUnsafe<{ rows: number }[]>(
      'SELECT count(*)::int AS rows FROM "Tenant"',
    );
    if (shadow[0]?.rows !== 1) {
      throw new Error(
        `C-1: the tenant shadow read ${String(shadow[0]?.rows)} rows instead of exactly 1 ` +
          `("${bootstrapTenantId}"). Refusing to enumerate a tenant set the operator did not choose.`,
      );
    }

    for (const statement of tenantScoped) {
      record(statement, await client.$executeRawUnsafe(statement.sql));
    }

    const after = await countRowsForOtherTenants(client, bootstrapTenantId);
    if (after.memberships !== before.memberships || after.featureGrants !== before.featureGrants) {
      throw new Error(
        'C-1: the replay changed rows belonging to a tenant other than the bootstrap tenant ' +
          `(memberships ${before.memberships} -> ${after.memberships}, feature grants ` +
          `${before.featureGrants} -> ${after.featureGrants}). Aborting: a bootstrap must never ` +
          "re-enumerate a live installation's tenant set.",
      );
    }

    // Leave the transaction's search_path as it was found, and drop the shadow
    // explicitly: it never outlives this transaction, and nothing later in it may
    // read the shadow instead of the real table.
    await client.$executeRawUnsafe('SET LOCAL search_path = public');
    await client.$executeRawUnsafe('DROP TABLE "Tenant"');
  }

  return report;
}
