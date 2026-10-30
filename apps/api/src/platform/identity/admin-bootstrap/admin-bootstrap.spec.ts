/**
 * PHASE 8.6.1 (C-1) — WHAT THIS MECHANISM MUST REFUSE, AND WHAT IT MUST AGREE WITH.
 *
 * These tests are deliberately OFFLINE: no database is contacted, so they run in
 * the normal unit gate and cannot make a release build depend on an environment.
 * What they pin down is the part a live run cannot state as a contract — the
 * refusals, the credential rules, the seed mirror, and the agreement between the
 * two replay extractors.
 *
 * The live behaviour (a real fresh installation, a real login) is verified in
 * staging and recorded in `docs/reports/PHASE-8.6.1-CONDITIONAL-GO-CLOSURE.md`. A
 * unit test that mocks its way to "looks correct" is exactly what that report is
 * not allowed to rely on.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  BLOG_PERMISSIONS,
  FORBIDDEN_CREDENTIALS,
  REQUIRED_ADMIN_PERMISSIONS,
  ROLE_CATALOGUE,
} from './admin-bootstrap.constants';
import { BootstrapRefusal, loadBootstrapConfig } from './admin-bootstrap.config';
import {
  AdminBootstrapService,
  type BootstrapDb,
  type BootstrapTxClient,
} from './admin-bootstrap.service';
import { extractMigrationStatements, replayMigrationProvisioning, resolveMigrationsDir } from './migration-provisioning';
import { extractSeedReplayStatements } from '../../../../prisma/seed-migration-replay';

const API_ROOT = path.join(__dirname, '..', '..', '..', '..');
const CORE_MIGRATIONS = path.join(API_ROOT, 'prisma', 'core', 'migrations');

/** A minimal, scripted stand-in for the database. Answers match by SQL pattern. */
interface Answer {
  match: RegExp;
  rows?: unknown;
  affected?: number;
}

class ScriptedClient {
  readonly executed: string[] = [];

  constructor(private readonly answers: Answer[]) {}

  private answer(sql: string): Answer | undefined {
    return this.answers.find((candidate) => candidate.match.test(sql));
  }

  async $queryRawUnsafe<T>(sql: string, ...values: unknown[]): Promise<T> {
    void values; // this stand-in answers by SQL text, so bound values are not scripted
    const answer = this.answer(sql);
    if (!answer || answer.rows === undefined) {
      throw new Error(`ScriptedClient: no scripted rows for query: ${sql.slice(0, 80)}`);
    }
    return answer.rows as T;
  }

  async $executeRawUnsafe(sql: string, ...values: unknown[]): Promise<number> {
    void values; // this stand-in answers by SQL text, so bound values are not scripted
    const answer = this.answer(sql);
    this.executed.push(sql);
    // Default: every plain INSERT succeeds and affects exactly one row.
    return answer?.affected ?? 1;
  }

  /** The same client, behind the narrow interface the service declares. */
  asDb(): BootstrapDb {
    const db: BootstrapDb = {
      $queryRawUnsafe: (sql, ...values) => this.$queryRawUnsafe(sql, ...values),
      $executeRawUnsafe: (sql, ...values) => this.$executeRawUnsafe(sql, ...values),
      // The scripted client IS the transaction: a rollback is not simulated here,
      // because atomicity is a property of the database and is asserted against
      // the real one in staging. What this double verifies is the ORDER of the
      // guards and the set of statements the happy path writes.
      $transaction: (fn) => fn(this as unknown as BootstrapTxClient),
    };
    return db;
  }
}

const baseEnv = (overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  ADMIN_BOOTSTRAP_CONFIRM: '1',
  ADMIN_BOOTSTRAP_TENANT_CODE: 'tenant-test-1',
  ADMIN_BOOTSTRAP_EMAIL: 'Ops.Admin@Example.invalid',
  ADMIN_BOOTSTRAP_ALLOWED_HOSTS: 'postgres,localhost',
  ADMIN_BOOTSTRAP_ALLOWED_DBS: 'core_db',
  CORE_DATABASE_URL: 'postgresql://aria_user:secret@postgres:5432/core_db',
  ...overrides,
});

const config = (overrides: NodeJS.ProcessEnv = {}) => loadBootstrapConfig(baseEnv(overrides));

describe('C-1 admin bootstrap — the refusals', () => {
  it('refuses to run without an explicit confirmation', () => {
    const env = baseEnv();
    delete env.ADMIN_BOOTSTRAP_CONFIRM;
    expect(() => loadBootstrapConfig(env)).toThrow(BootstrapRefusal);
    expect(() => loadBootstrapConfig(env)).toThrow(/ADMIN_BOOTSTRAP_CONFIRM/);
  });

  it('refuses a confirmation that is not exactly "1"', () => {
    expect(() => loadBootstrapConfig(baseEnv({ ADMIN_BOOTSTRAP_CONFIRM: 'true' }))).toThrow(
      BootstrapRefusal,
    );
  });

  it('refuses when the destination host is not in the allowlist', () => {
    expect(() =>
      loadBootstrapConfig(
        baseEnv({ CORE_DATABASE_URL: 'postgresql://aria_user:secret@elsewhere:5432/core_db' }),
      ),
    ).toThrow(/elsewhere/);
  });

  it('refuses when the destination database is not in the allowlist', () => {
    expect(() =>
      loadBootstrapConfig(
        baseEnv({ CORE_DATABASE_URL: 'postgresql://aria_user:secret@postgres:5432/live_prod' }),
      ),
    ).toThrow(/live_prod/);
  });

  it('refuses when no allowlist is configured at all — there is no default destination', () => {
    const env = baseEnv();
    delete env.ADMIN_BOOTSTRAP_ALLOWED_HOSTS;
    delete env.ADMIN_BOOTSTRAP_ALLOWED_DBS;
    expect(() => loadBootstrapConfig(env)).toThrow(/ALLOWED_HOSTS/);
  });

  it('refuses a tenant code that is not a slug', () => {
    expect(() =>
      loadBootstrapConfig(baseEnv({ ADMIN_BOOTSTRAP_TENANT_CODE: 'Tenant Test 1' })),
    ).toThrow(/slug/);
  });

  it('refuses an unusable email', () => {
    expect(() => loadBootstrapConfig(baseEnv({ ADMIN_BOOTSTRAP_EMAIL: 'not-an-email' }))).toThrow(
      BootstrapRefusal,
    );
  });

  it('refuses BOTH credential sources at once rather than choosing one', () => {
    expect(() =>
      loadBootstrapConfig(
        baseEnv({
          ADMIN_BOOTSTRAP_PASSWORD: 'a-perfectly-long-password',
          ADMIN_BOOTSTRAP_PASSWORD_FILE: path.join(API_ROOT, 'package.json'),
        }),
      ),
    ).toThrow(/both set/);
  });

  it('refuses the documented DEVELOPMENT seed password even when long enough', () => {
    expect(() =>
      loadBootstrapConfig(baseEnv({ ADMIN_BOOTSTRAP_PASSWORD: FORBIDDEN_CREDENTIALS[0] })),
    ).toThrow(/DEVELOPMENT seed password/);
  });

  it('refuses a short credential, and does not echo it', () => {
    let message = '';
    try {
      loadBootstrapConfig(baseEnv({ ADMIN_BOOTSTRAP_PASSWORD: 'short123' }));
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/at least 12/);
    expect(message).not.toContain('short123');
  });

  it('refuses a password FILE that does not exist rather than generating one', () => {
    expect(() =>
      loadBootstrapConfig(
        baseEnv({ ADMIN_BOOTSTRAP_PASSWORD_FILE: path.join(API_ROOT, 'no-such-secret-file') }),
      ),
    ).toThrow(/does not exist/);
  });

  it('defaults to reset_required when no credential is supplied', () => {
    const parsed = config();
    expect(parsed.credentialSource).toBe('reset_required');
    expect(parsed.credential).toBeNull();
    expect(parsed.email).toBe('ops.admin@example.invalid');
  });
});

describe('C-1 admin bootstrap — the operator_file credential path (PHASE 8.7, NR-4)', () => {
  /**
   * NR-4 / CG-4.1. The defect was reproducible ONLY through the real file reader:
   * a credential file written by Windows PowerShell 5.1 (`Set-Content -Encoding
   * utf8` emits a UTF-8 BOM) produced a credential with a leading U+FEFF, and
   * because the platform hashes that value verbatim while login compares the RAW
   * typed password, the account could never log in. These tests pin the contract
   * that makes that impossible: the value handed to `bcrypt.hash` is the value an
   * operator types.
   */
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-bootstrap-nr4-'));
  const OPERATOR_SECRET = 'Operator-Secret-2026!';

  const write = (name: string, bytes: Buffer | string): string => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, bytes);
    return file;
  };

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('hashes the typed password when the file is written the way Windows PowerShell writes it', () => {
    // `Set-Content -Encoding utf8` on Windows PowerShell 5.1: UTF-8 WITH a BOM,
    // and (with -NoNewline omitted) a CRLF terminator.
    const file = write(
      'winps.txt',
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`${OPERATOR_SECRET}\r\n`, 'utf8')]),
    );

    const parsed = config({ ADMIN_BOOTSTRAP_PASSWORD_FILE: file });

    expect(parsed.credentialSource).toBe('operator_file');
    expect(parsed.credential).toBe(OPERATOR_SECRET);
    expect(parsed.credential?.charCodeAt(0)).not.toBe(0xfeff);
  });

  it('accepts a BOM-free file unchanged (the control case)', () => {
    const file = write('plain.txt', `${OPERATOR_SECRET}\n`);
    expect(config({ ADMIN_BOOTSTRAP_PASSWORD_FILE: file }).credential).toBe(OPERATOR_SECRET);
  });

  it('strips terminators only, so a deliberate leading or trailing space survives', () => {
    const file = write('spaced.txt', ` ${OPERATOR_SECRET} \r\n\r\n`);
    expect(config({ ADMIN_BOOTSTRAP_PASSWORD_FILE: file }).credential).toBe(` ${OPERATOR_SECRET} `);
  });

  it('refuses a non-UTF-8 file instead of hashing a credential nobody can type', () => {
    // Windows PowerShell `-Encoding unicode`: UTF-16LE, which decodes to NULs.
    const file = write('utf16.txt', Buffer.from(OPERATOR_SECRET, 'utf16le'));
    expect(() => config({ ADMIN_BOOTSTRAP_PASSWORD_FILE: file })).toThrow(BootstrapRefusal);
    expect(() => config({ ADMIN_BOOTSTRAP_PASSWORD_FILE: file })).toThrow(/control characters/);
  });

  it('refuses a file holding more than one line', () => {
    const file = write('two-lines.txt', `${OPERATOR_SECRET}\nsecond-line\n`);
    expect(() => config({ ADMIN_BOOTSTRAP_PASSWORD_FILE: file })).toThrow(/control characters/);
  });

  it('refuses an empty file rather than bootstrapping an administrator who cannot log in', () => {
    const file = write('empty.txt', '\r\n');
    expect(() => config({ ADMIN_BOOTSTRAP_PASSWORD_FILE: file })).toThrow(/is empty/);
  });
});

describe('C-1 admin bootstrap — the guard order', () => {
  const lockFree = { match: /pg_try_advisory_xact_lock/, rows: [{ locked: true }] };

  it('refuses a concurrent invocation instead of racing it', async () => {
    const client = new ScriptedClient([
      { match: /pg_try_advisory_xact_lock/, rows: [{ locked: false }] },
    ]);
    const service = new AdminBootstrapService(client.asDb());

    await expect(service.run(config())).rejects.toThrow(/concurrently/);
    // No IDENTITY row was written on the way to the refusal: the only statement
    // that reached the database is the failure record, which is written outside
    // the rolled-back transaction precisely so a refused attempt leaves a trail.
    expect(
      client.executed.filter((sql) => !sql.startsWith('INSERT INTO "AuditLog"')),
    ).toHaveLength(0);
    expect(client.executed.some((sql) => sql.includes('success, reason'))).toBe(true);
  });

  it('refuses an installation that already has an administrator, and never writes an identity', async () => {
    const client = new ScriptedClient([
      lockFree,
      { match: /hierarchy <= 1/, rows: [{ administrators: 2 }] },
    ]);
    const service = new AdminBootstrapService(client.asDb());

    await expect(service.run(config())).rejects.toThrow(/already has 2 administrator/);
    expect(
      client.executed.filter((sql) => !sql.startsWith('INSERT INTO "AuditLog"')),
    ).toHaveLength(0);
  });

  it('refuses to adopt an existing account with the same email', async () => {
    const client = new ScriptedClient([
      lockFree,
      { match: /hierarchy <= 1/, rows: [{ administrators: 0 }] },
      { match: /SELECT id FROM "User" WHERE email/, rows: [{ id: 'existing' }] },
    ]);
    const service = new AdminBootstrapService(client.asDb());

    await expect(service.run(config())).rejects.toThrow(/already exists/);
  });

  it('completes the documented path and writes its audit row in the same transaction', async () => {
    const client = new ScriptedClient([
      lockFree,
      { match: /hierarchy <= 1/, rows: [{ administrators: 0 }] },
      { match: /SELECT id FROM "User" WHERE email/, rows: [] },
      { match: /AS rows FROM "Tenant"/, rows: [{ rows: 1 }] },
      { match: /FROM "Tenant" t WHERE t.code/, rows: [{ id: 'tenant-id-1', users: 0 }] },
      { match: /AS memberships/, rows: [{ memberships: 0, feature_grants: 0 }] },
      {
        match: /SELECT p\.name FROM "RolePermission"/,
        rows: REQUIRED_ADMIN_PERMISSIONS.map((name) => ({ name })),
      },
    ]);
    const service = new AdminBootstrapService(client.asDb());

    const report = await service.run(config());

    expect(report.tenantId).toBe('tenant-id-1');
    expect(report.roleName).toBe('SUPER_ADMIN');
    expect(report.credentialSource).toBe('reset_required');
    expect(report.grants).toBeGreaterThan(0);
    expect(report.memberships).toBeGreaterThan(0);
    expect(report.featureGrants).toBeGreaterThan(0);
    expect(report.auditId).toMatch(/^admin-bootstrap-/);
    expect(report.verifiedPermissions).toEqual([...REQUIRED_ADMIN_PERMISSIONS]);
    expect(client.executed.some((sql) => sql.startsWith('INSERT INTO "AuditLog"'))).toBe(true);
    // The role catalogue, the tenant, the user and its binding were all written.
    expect(client.executed.some((sql) => sql.includes('INSERT INTO "Role" ('))).toBe(true);
    expect(client.executed.some((sql) => sql.includes('INSERT INTO "Tenant"'))).toBe(true);
    expect(client.executed.some((sql) => sql.includes('INSERT INTO "User" ('))).toBe(true);
    expect(client.executed.some((sql) => sql.includes('INSERT INTO "UserRole"'))).toBe(true);
  });
});

describe('C-1 admin bootstrap — it agrees with the artefacts it mirrors', () => {
  const seedSource = fs.readFileSync(path.join(API_ROOT, 'prisma', 'seed.ts'), 'utf8');

  it('mirrors the role catalogue of prisma/seed.ts exactly', () => {
    for (const role of ROLE_CATALOGUE) {
      const line = `id: '${role.id}', name: '${role.name}', displayName: '${role.displayName}', hierarchy: ${role.hierarchy}`;
      expect(seedSource).toContain(line);
    }
  });

  it('mirrors the blog permissions and their grant id prefixes of prisma/seed.ts', () => {
    for (const permission of BLOG_PERMISSIONS) {
      expect(seedSource).toContain(
        `id: '${permission.id}', name: '${permission.name}', displayName: '${permission.displayName}'`,
      );
    }
    // The seed's grant row ids are built as `admin-${p.id}` / `super-admin-${p.id}`.
    expect(seedSource).toContain('`admin-${p.id}`');
    expect(seedSource).toContain('`super-admin-${p.id}`');
  });

  it('extracts the SAME statement set as prisma/seed-migration-replay.ts', () => {
    const normalise = (sql: string) => sql.replace(/\s+/g, ' ').trim();
    const mine = extractMigrationStatements(CORE_MIGRATIONS).map(
      (s) => `${s.migration}|${s.table}|${s.enumeratesTenant}|${normalise(s.sql)}`,
    );
    const theirs = extractSeedReplayStatements(CORE_MIGRATIONS).map(
      (s) => `${s.migration}|${s.table}|${s.enumeratesTenant}|${normalise(s.sql)}`,
    );

    // Both must be non-empty (an empty set would make this assertion vacuous).
    expect(mine.length).toBeGreaterThan(0);
    expect(mine).toEqual(theirs);
  });

  it('replays into exactly the three declared tables', () => {
    const tables = new Set(extractMigrationStatements(CORE_MIGRATIONS).map((s) => s.table));
    expect([...tables].sort()).toEqual([
      'ModuleFeatureGrant',
      'ModuleRegistrationTenant',
      'RolePermission',
    ]);
  });

  it('pins the operator command the CLI header and the runbook both document', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(API_ROOT, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };

    // `npm run admin:bootstrap` is the command the CLI's header, DEPLOYMENT.md and the
    // release report name. It must run the BUILT artifact: the release image starts
    // from `dist`, so a script pointing at `src` would work only in a dev checkout —
    // which is the shape of the R-1 defect (a mechanism that exists in the repo and
    // not in the artifact).
    expect(manifest.scripts['admin:bootstrap']).toBe(
      'node dist/platform/identity/admin-bootstrap/admin-bootstrap.cli.js',
    );
    expect(manifest.scripts['admin:bootstrap:dev']).toBe(
      'ts-node src/platform/identity/admin-bootstrap/admin-bootstrap.cli.ts',
    );
  });

  it('resolves the Core migrations directory the build actually ships', () => {
    const resolved = resolveMigrationsDir({}, API_ROOT);
    expect(resolved).toBe(CORE_MIGRATIONS);
    expect(fs.existsSync(path.join(resolved, '20261030120000_commercial_documents'))).toBe(true);
  });
});

/**
 * THE REPLAY'S 0-ROW RULE, ON A TEMPORARY MIGRATIONS DIRECTORY.
 *
 * The first version of the replay aborted whenever a replayed statement inserted no
 * rows. MEASURED against a fresh core database, that rule is unsatisfiable, because
 * `20260828093000_seed_admin_permission_grants` already granted the whole permission
 * catalogue to SUPER_ADMIN/ADMIN/… with `ON CONFLICT DO NOTHING` — so a later,
 * narrower grant (the survey one, for example) matches rows that already exist and
 * inserts nothing. Affected-rows 0 therefore means "already true".
 *
 * These two tests pin the replacement rule: a 0-row statement is REPORTED (never
 * silently dropped) and does not abort; a statement that does insert rows is counted
 * as a grant. What must still stop a bootstrap is the caller's post-condition — the
 * administrator's role really holding every required permission — which is asserted
 * in the service, not here.
 */
describe('replayMigrationProvisioning — a 0-row statement is reported, not fatal', () => {
  /**
   * One migration carrying one statement per replayed table — the extractor refuses a
   * directory that has lost a table, so a fixture with a single table would be testing
   * the wrong rule.
   */
  const migrationSql =
    'INSERT INTO "RolePermission" (id, "roleId", "permissionId")\n' +
    'SELECT gen_random_uuid()::text, r.id, p.id\n' +
    'FROM "Role" r\n' +
    'CROSS JOIN "Permission" p\n' +
    "WHERE r.name = 'SUPER_ADMIN' AND p.name IN ('admin.surveys.manage')\n" +
    'ON CONFLICT ("roleId", "permissionId") DO NOTHING;\n' +
    '\n' +
    'INSERT INTO "ModuleRegistrationTenant" ("id", "tenantId", "moduleCode")\n' +
    "VALUES ('mrt-1', 'tenant-under-test', 'surveys')\n" +
    'ON CONFLICT DO NOTHING;\n' +
    '\n' +
    'INSERT INTO "ModuleFeatureGrant" ("id", "tenantId", "moduleCode", "featureCode")\n' +
    "VALUES ('mfg-1', 'tenant-under-test', 'surveys', 'surveys.participation')\n" +
    'ON CONFLICT DO NOTHING;\n';

  const migrationsDir = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-861-replay-'));
    const migration = path.join(dir, '20260830130000_seed_a_permission_grant');
    fs.mkdirSync(migration, { recursive: true });
    fs.writeFileSync(path.join(migration, 'migration.sql'), migrationSql, 'utf8');
    return dir;
  };

  /** The answers the replay's own tenant-shadow bookkeeping needs, then the statements. */
  const answers = (rolePermissionRows: number): Answer[] => [
    { match: /AS memberships/, rows: [{ memberships: 0, feature_grants: 0 }] },
    { match: /count\(\*\)::int AS rows FROM "Tenant"/, rows: [{ rows: 1 }] },
    { match: /INSERT INTO "RolePermission"/, affected: rolePermissionRows },
    { match: /INSERT INTO "ModuleRegistrationTenant"/, affected: 1 },
    { match: /INSERT INTO "ModuleFeatureGrant"/, affected: 1 },
  ];

  it('records the statement as already satisfied instead of aborting the transaction', async () => {
    const client = new ScriptedClient(answers(0));

    const report = await replayMigrationProvisioning(
      client,
      'tenant-under-test',
      migrationsDir(),
    );

    expect({
      statements: report.statements,
      grants: report.grants,
      memberships: report.memberships,
      featureGrants: report.featureGrants,
    }).toEqual({ statements: 3, grants: 0, memberships: 1, featureGrants: 1 });
    expect(report.skipped).toEqual([
      { migration: '20260830130000_seed_a_permission_grant', table: 'RolePermission' },
    ]);
    // It was still EXECUTED: "already satisfied" is a fact about the database, not a
    // reason to skip the statement and hope.
    expect(
      client.executed.filter((sql) => sql.includes('INSERT INTO "RolePermission"')),
    ).toHaveLength(1);
  });

  it('counts a statement that does insert rows, and reports nothing as skipped', async () => {
    const client = new ScriptedClient(answers(2));

    const report = await replayMigrationProvisioning(
      client,
      'tenant-under-test',
      migrationsDir(),
    );

    expect({ grants: report.grants, skipped: report.skipped }).toEqual({
      grants: 2,
      skipped: [],
    });
  });
});


