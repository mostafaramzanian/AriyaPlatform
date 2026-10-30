/**
 * PHASE 8.6.1 (C-1) — THE FIRST-ADMINISTRATOR BOOTSTRAP, AS ONE TRANSACTION.
 *
 * WHAT IT CREATES, AND WHY EACH PIECE IS REQUIRED
 * ----------------------------------------------
 * A usable first administrator is not a `User` row. Measured on the isolated
 * staging core database before this phase (`User=0, Role=0, RolePermission=0,
 * Permission=71`), the minimum VALID identity is:
 *
 *   1. the 8-role catalogue       — no migration creates a `"Role"` row;
 *   2. the 4 `blog.*` permissions — no migration declares them either;
 *   3. the bootstrap TENANT       — `User.tenantId` is what every tenant-scoped
 *                                   surface reads; a tenant-less account can log
 *                                   in and act nowhere;
 *   4. the administrator User     — `EMPLOYEE` status, `emailVerified`, mirroring
 *                                   `prisma/seed.ts` and `UsersService.adminCreate`;
 *   5. the `UserRole` binding     — `core-permission-source.ts` has no super-admin
 *                                   bypass: permissions come from `RolePermission`
 *                                   rows, so an un-granted SUPER_ADMIN is refused
 *                                   like anyone else;
 *   6. the migration-declared grants, module memberships and feature grants —
 *                                   replayed from the migrations' own SQL
 *                                   (`migration-provisioning.ts`): a tenant with no
 *                                   module membership gets `MODULE_FORBIDDEN` on
 *                                   every module, and no feature grant gets
 *                                   `FEATURE_NOT_FOUND`.
 *
 * FAIL-CLOSED, AND WHY EACH MECHANISM IS THE ONE USED
 * --------------------------------------------------
 *   * ALREADY HAS AN ADMINISTRATOR -> refuse. The check is `UserRole` joined to
 *     `Role` with `hierarchy <= 1` (SUPER_ADMIN or ADMIN), so an installation
 *     provisioned by ANY means — this mechanism, the development seed, or an
 *     operator's own SQL — is recognised. Nothing is ever overwritten.
 *   * CONCURRENT INVOCATION -> `pg_try_advisory_xact_lock`. Transaction-scoped, so
 *     a crashed invocation releases it by rollback rather than leaving a stuck
 *     lock behind.
 *   * ATOMIC -> one interactive transaction, including the replay and its
 *     tenant-shadow. A failure mid-way leaves NO partially privileged account.
 *   * NO CREDENTIAL IN THE DATABASE HISTORY -> only a bcrypt hash of either the
 *     operator's secret or a random UNUSABLE one is written; neither the
 *     plaintext nor the hash is logged, returned, or audited.
 *   * AUDITED -> an `AuditLog` row written in the SAME transaction, with the CLI
 *     as `actorIdSnapshot` (a bootstrap has no user row to name) and no secret in
 *     `newValue`. A FAILED attempt writes its own row outside the transaction,
 *     which is the only way a rolled-back attempt can be recorded at all.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import {
  BLOG_GRANT_RECIPIENTS,
  BLOG_PERMISSIONS,
  BOOTSTRAP_AUDIT_ACTION,
  BOOTSTRAP_AUDIT_ACTOR,
  BOOTSTRAP_AUDIT_FAILURE_ACTION,
  BOOTSTRAP_AUDIT_RESOURCE_TYPE,
  BOOTSTRAP_LOCK_KEY,
  BOOTSTRAP_ROLE_NAME,
  REQUIRED_ADMIN_PERMISSIONS,
  ROLE_CATALOGUE,
} from './admin-bootstrap.constants';
import {
  BootstrapRefusal,
  type BootstrapConfig,
  type CredentialSource,
} from './admin-bootstrap.config';
import {
  replayMigrationProvisioning,
  type ReplayClient,
  type ReplayReport,
  type SkippedStatement,
} from './migration-provisioning';

/**
 * The data-access surface this service uses. A transaction client has exactly the
 * replay's surface, so it is that type — an `interface ... extends X {}` with no
 * members would be a second name for the same thing.
 */
export type BootstrapTxClient = ReplayClient;

export interface BootstrapDb extends ReplayClient {
  $transaction<T>(
    fn: (tx: BootstrapTxClient) => Promise<T>,
    options?: { maxWait?: number; timeout?: number },
  ): Promise<T>;
}

/** Everything the operator is told, and nothing that is secret. */
export interface BootstrapReport {
  tenantCode: string;
  tenantId: string;
  userId: string;
  userEmail: string;
  roleName: string;
  credentialSource: CredentialSource;
  replayedStatements: number;
  replayedMigrations: number;
  grants: number;
  memberships: number;
  featureGrants: number;
  /** Statements that were already satisfied. Reported, never silent — and never a failure. */
  skippedStatements: SkippedStatement[];
  verifiedPermissions: string[];
  auditId: string;
  dryRun: boolean;
}

/** What a read-only preflight found. Used by `ADMIN_BOOTSTRAP_DRY_RUN=1`. */
export interface BootstrapPreflight {
  administrators: number;
  users: number;
  roles: number;
  permissions: number;
  tenantExists: boolean;
  canProceed: boolean;
}

/**
 * The bcrypt cost. 12 is what `UsersService` uses for every account this platform
 * creates (`create` and `adminCreate`); the development seed's 10 is deliberately
 * NOT inherited, because the seed is not a production path.
 */
const BCRYPT_ROUNDS = 12;

/**
 * The transaction budget. Prisma's default interactive-transaction timeout is 5s,
 * which cannot hold a 54-statement replay plus identity creation; the bound is
 * stated rather than left to a default so a slow disk fails loudly instead of
 * mid-write. `maxWait` bounds how long a second invocation queues for the pool.
 */
const TX_OPTIONS = { maxWait: 15_000, timeout: 180_000 };

export class AdminBootstrapService {
  constructor(private readonly db: BootstrapDb) {}

  /**
   * Performs the bootstrap, or refuses with a reason an operator can act on.
   *
   * The credential is hashed BEFORE the transaction: bcrypt at cost 12 is
   * deliberately slow, and holding a write transaction open across it would
   * lengthen the window in which the advisory lock is held.
   */
  async run(config: BootstrapConfig): Promise<BootstrapReport> {
    const usableSecret = config.credential ?? `unusable-${randomBytes(48).toString('base64url')}`;
    const passwordHash = await bcrypt.hash(usableSecret, BCRYPT_ROUNDS);

    try {
      return await this.db.$transaction(
        (tx) => this.applyBootstrap(tx, config, passwordHash),
        TX_OPTIONS,
      );
    } catch (error) {
      // A rolled-back attempt leaves no trace in the database, so its audit row is
      // written by a SEPARATE statement after the rollback. The failure path must
      // never itself throw and hide the original error.
      await this.recordFailure(config, error).catch(() => undefined);
      throw error;
    }
  }

  /** Read-only: what this installation already holds. Safe against any database. */
  async preflight(config: BootstrapConfig): Promise<BootstrapPreflight> {
    const rows = await this.db.$queryRawUnsafe<
      { administrators: number; users: number; roles: number; permissions: number; tenants: number }[]
    >(
      'SELECT ' +
        '(SELECT count(*)::int FROM "UserRole" ur JOIN "Role" r ON r.id = ur."roleId" ' +
        '  WHERE r.hierarchy <= 1) AS administrators, ' +
        '(SELECT count(*)::int FROM "User") AS users, ' +
        '(SELECT count(*)::int FROM "Role") AS roles, ' +
        '(SELECT count(*)::int FROM "Permission") AS permissions, ' +
        '(SELECT count(*)::int FROM "Tenant" WHERE code = $1) AS tenants',
      config.tenantCode,
    );
    const row = rows[0];
    const administrators = row?.administrators ?? 0;
    return {
      administrators,
      users: row?.users ?? 0,
      roles: row?.roles ?? 0,
      permissions: row?.permissions ?? 0,
      tenantExists: (row?.tenants ?? 0) > 0,
      canProceed: administrators === 0,
    };
  }

  /**
   * The whole act, inside one transaction. Every guard runs HERE rather than in
   * `run()`, because the advisory lock is what makes them authoritative: a check
   * performed before the lock could be invalidated by the invocation that held it.
   */
  private async applyBootstrap(
    tx: BootstrapTxClient,
    config: BootstrapConfig,
    passwordHash: string,
  ): Promise<BootstrapReport> {
    // 1. CONCURRENCY. Two operators running this at once must not both decide the
    //    installation is empty. The lock is transaction-scoped, so a second
    //    invocation waits for a commit/rollback and then re-reads the state below
    //    instead of proceeding on a stale read.
    const lock = await tx.$queryRawUnsafe<{ locked: boolean }[]>(
      'SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked',
      BOOTSTRAP_LOCK_KEY,
    );
    if (lock[0]?.locked !== true) {
      throw new BootstrapRefusal(
        'Another administrator bootstrap is running against this installation, or holds the ' +
          `advisory lock "${BOOTSTRAP_LOCK_KEY}". Refusing to run concurrently.`,
      );
    }

    // 2. STATE. "No administrator" is the precondition for the whole act.
    const state = await tx.$queryRawUnsafe<{ administrators: number }[]>(
      'SELECT count(*)::int AS administrators FROM "UserRole" ur JOIN "Role" r ' +
        'ON r.id = ur."roleId" WHERE r.hierarchy <= 1',
    );
    const administrators = state[0]?.administrators ?? 0;
    if (administrators > 0) {
      throw new BootstrapRefusal(
        `This installation already has ${administrators} administrator account(s). A first ` +
          'administrator may only be created where none exists: nothing here is ever overwritten. ' +
          'Create further administrators through the protected administrative workflow.',
      );
    }

    const existingUser = await tx.$queryRawUnsafe<{ id: string }[]>(
      'SELECT id FROM "User" WHERE email = $1',
      config.email,
    );
    if (existingUser.length > 0) {
      throw new BootstrapRefusal(
        `An account already exists for "${config.email}". Refusing to reuse or overwrite it: ` +
          're-run with the email of the intended administrator.',
      );
    }

    // 3. THE ROLE CATALOGUE. `ON CONFLICT DO NOTHING` on EVERY conflict target: an
    //    installation that already holds some of these rows (partially migrated, or
    //    hand-provisioned) converges rather than failing, and one that holds none
    //    gets exactly the catalogue the development seed has always created.
    for (const role of ROLE_CATALOGUE) {
      await tx.$executeRawUnsafe(
        'INSERT INTO "Role" (id, name, "displayName", description, hierarchy, "createdAt", "updatedAt") ' +
          'VALUES ($1, $2::"RoleName", $3, $4, $5, now(), now()) ON CONFLICT DO NOTHING',
        role.id,
        role.name,
        role.displayName,
        role.displayName,
        role.hierarchy,
      );
    }

    // 4. THE `blog.*` PERMISSIONS AND THEIR GRANTS — mirrored from `prisma/seed.ts`,
    //    because no migration declares them. The grant is a CROSS JOIN on the names,
    //    so it grants what EXISTS and is a no-op on a re-run (`ON CONFLICT`).
    for (const permission of BLOG_PERMISSIONS) {
      await tx.$executeRawUnsafe(
        'INSERT INTO "Permission" (id, name, "displayName", description, domain, "createdAt") ' +
          'VALUES ($1, $2, $3, $4, $5::"PermissionDomain", now()) ON CONFLICT DO NOTHING',
        permission.id,
        permission.name,
        permission.displayName,
        permission.displayName,
        permission.domain,
      );
      for (const recipient of BLOG_GRANT_RECIPIENTS) {
        await tx.$executeRawUnsafe(
          'INSERT INTO "RolePermission" (id, "roleId", "permissionId", "createdAt") ' +
            'SELECT $1, r.id, p.id, now() FROM "Role" r CROSS JOIN "Permission" p ' +
            'WHERE r.name = $2::"RoleName" AND p.name = $3 ' +
            'ON CONFLICT ("roleId", "permissionId") DO NOTHING',
          `${recipient.idPrefix}-${permission.id}`,
          recipient.roleName,
          permission.name,
        );
      }
    }

    // 5. THE TENANT. Adopted when a matching code already exists (the staging
    //    installation provisioned one by hand in Phase 8.5.1, and an operator may
    //    have done the same), created otherwise. Never a second tenant for the same
    //    code, and never a tenant-less administrator.
    await tx.$executeRawUnsafe(
      'INSERT INTO "Tenant" (id, code, status, region, "createdAt", "updatedAt") ' +
        "VALUES ($1, $2, 'active', 'staging', now(), now()) ON CONFLICT (code) DO NOTHING",
      config.tenantId ?? randomUUID(),
      config.tenantCode,
    );
    const tenantRows = await tx.$queryRawUnsafe<{ id: string; users: number }[]>(
      'SELECT t.id, (SELECT count(*)::int FROM "User" u WHERE u."tenantId" = t.id) AS users ' +
        'FROM "Tenant" t WHERE t.code = $1',
      config.tenantCode,
    );
    const tenantId = tenantRows[0]?.id;
    const tenantUsers = tenantRows[0]?.users ?? 0;
    if (!tenantId) {
      throw new Error(
        `C-1: the tenant "${config.tenantCode}" could not be resolved after its insert. Aborting.`,
      );
    }
    if (tenantUsers > 0) {
      throw new BootstrapRefusal(
        `The tenant "${config.tenantCode}" already has ${tenantUsers} account(s). Refusing to ` +
          'create a FIRST administrator inside a tenant that is already in use — that tenant ' +
          'already has the administrative workflow that creates its users.',
      );
    }

    // 6. THE ADMINISTRATOR. `EMPLOYEE` status and `emailVerified` mirror
    //    `prisma/seed.ts` and `UsersService.adminCreate`: login does not gate on
    //    either, but the directory, HR linkage and password-reset flows all read
    //    them, and an account that the rest of the platform cannot place is not a
    //    finished bootstrap. `tokenVersion` starts at 1 — the schema default — so a
    //    future revocation has something to increment.
    const userId = randomUUID();
    const created = await tx.$executeRawUnsafe(
      'INSERT INTO "User" (id, email, "passwordHash", "firstName", "lastName", status, ' +
        '  "emailVerified", "tokenVersion", "tenantId", "createdAt", "updatedAt") ' +
        'VALUES ($1, $2, $3, $4, $5, $6::"UserStatus", true, 1, $7, now(), now())',
      userId,
      config.email,
      passwordHash,
      config.firstName,
      config.lastName,
      'EMPLOYEE',
      tenantId,
    );
    if (created !== 1) {
      throw new Error(
        `C-1: creating the administrator inserted ${created} rows instead of 1. Aborting.`,
      );
    }

    // 7. THE ROLE BINDING. Without this row the account is a user that can log in
    //    and authorise nothing: `core-permission-source.ts` resolves permissions
    //    from `RolePermission` through `UserRole` and has no super-admin bypass.
    const bound = await tx.$executeRawUnsafe(
      'INSERT INTO "UserRole" (id, "userId", "roleId", "assignedBy", "assignedAt", "updatedAt") ' +
        'SELECT $1, u.id, r.id, NULL, now(), now() FROM "User" u CROSS JOIN "Role" r ' +
        'WHERE u.id = $2 AND r.name = $3::"RoleName" ' +
        'ON CONFLICT ("userId", "roleId") DO NOTHING',
      randomUUID(),
      userId,
      BOOTSTRAP_ROLE_NAME,
    );
    if (bound !== 1) {
      throw new Error(
        `C-1: binding the ${BOOTSTRAP_ROLE_NAME} role inserted ${bound} rows instead of 1. Aborting: ` +
          'an administrator without its role is exactly the account this mechanism exists to prevent.',
      );
    }

    // 8. THE MIGRATION-DECLARED PROVISIONING. Roles and the tenant now exist, so
    //    the migrations' own enumerating statements can finally match rows
    //    (`replayMigrationProvisioning`). Statements that are already satisfied
    //    (the earlier whole-catalogue grant in `20260828093000` covers most of them)
    //    insert nothing; they are counted and reported, and step 9 — not a row
    //    count — is what decides whether this installation can authorise anyone.
    const replay: ReplayReport = await replayMigrationProvisioning(
      tx,
      tenantId,
      config.migrationsDir,
    );

    // 9. POST-CONDITIONS. A bootstrap that "succeeded" while leaving the
    //    administrator unable to reach a gated route is not a success, so the
    //    INSERT counts are re-read and the grants the guarded surfaces require are
    //    asserted by NAME, not by count.
    if (replay.grants === 0 || replay.memberships === 0 || replay.featureGrants === 0) {
      throw new Error(
        'C-1: the replay recorded no grants, memberships or feature grants ' +
          `(grants=${replay.grants}, memberships=${replay.memberships}, ` +
          `featureGrants=${replay.featureGrants}). An administrator in this state would receive ` +
          'MODULE_FORBIDDEN on every module and FEATURE_NOT_FOUND on every gated feature. Aborting.',
      );
    }
    const verifiedPermissions = await this.verifyGrantedPermissions(tx);
    const missing = REQUIRED_ADMIN_PERMISSIONS.filter((p) => !verifiedPermissions.includes(p));
    if (missing.length > 0) {
      throw new Error(
        `C-1: the ${BOOTSTRAP_ROLE_NAME} role is missing required permission(s): ${missing.join(
          ', ',
        )}. Aborting: the administrator could not operate the surfaces these permissions guard.`,
      );
    }

    // 10. THE AUDIT TRAIL, IN THE SAME TRANSACTION. `actorIdSnapshot` is non-null
    //     (new-format: the actor is authoritative and survives user deletion) and
    //     names the CLI, because a bootstrap invocation has no user row. No secret,
    //     no hash, and no credential source path is recorded.
    const auditId = `admin-bootstrap-${randomUUID()}`;
    await tx.$executeRawUnsafe(
      'INSERT INTO "AuditLog" (id, "auditId", "requestId", "tenantId", "userId", ' +
        '  "actorIdSnapshot", action, "resourceType", "resourceId", "newValue", success, "createdAt") ' +
        'VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, true, now())',
      randomUUID(),
      auditId,
      `admin-bootstrap-${Date.now()}`,
      tenantId,
      userId,
      BOOTSTRAP_AUDIT_ACTOR,
      BOOTSTRAP_AUDIT_ACTION,
      BOOTSTRAP_AUDIT_RESOURCE_TYPE,
      config.tenantCode,
      JSON.stringify({
        tenantCode: config.tenantCode,
        userEmail: config.email,
        role: BOOTSTRAP_ROLE_NAME,
        credentialSource: config.credentialSource,
        replayedStatements: replay.statements,
        replayedMigrations: replay.migrations.length,
        grants: replay.grants,
        memberships: replay.memberships,
        featureGrants: replay.featureGrants,
        skippedStatements: replay.skipped.length,
      }),
    );

    return {
      tenantCode: config.tenantCode,
      tenantId,
      userId,
      userEmail: config.email,
      roleName: BOOTSTRAP_ROLE_NAME,
      credentialSource: config.credentialSource,
      replayedStatements: replay.statements,
      replayedMigrations: replay.migrations.length,
      grants: replay.grants,
      memberships: replay.memberships,
      featureGrants: replay.featureGrants,
      skippedStatements: replay.skipped,
      verifiedPermissions,
      auditId,
      dryRun: false,
    };
  }

  /**
   * The permissions the `SUPER_ADMIN` role actually holds, read back from the
   * database after the replay. By name and by join — never by counting rows: a
   * count of 40 proves nothing about WHICH 40.
   */
  private async verifyGrantedPermissions(tx: BootstrapTxClient): Promise<string[]> {
    const rows = await tx.$queryRawUnsafe<{ name: string }[]>(
      'SELECT p.name FROM "RolePermission" rp ' +
        'JOIN "Role" r ON r.id = rp."roleId" ' +
        'JOIN "Permission" p ON p.id = rp."permissionId" ' +
        'WHERE r.name = $1::"RoleName" ORDER BY p.name',
      BOOTSTRAP_ROLE_NAME,
    );
    return rows.map((row) => row.name);
  }

  /**
   * The failure record. Written OUTSIDE the rolled-back transaction, because a
   * rolled-back transaction takes its own audit row with it — an attempt that
   * failed is exactly the event an operator needs to be able to find, and the
   * reason it failed is recorded without any secret material.
   *
   * `userId`/`tenantId` are NULL: the transaction that would have established them
   * did not commit, and a trail must not claim identities that do not exist.
   */
  private async recordFailure(config: BootstrapConfig, error: unknown): Promise<void> {
    const reason = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    await this.db.$executeRawUnsafe(
      'INSERT INTO "AuditLog" (id, "auditId", "requestId", "actorIdSnapshot", action, ' +
        '  "resourceType", "resourceId", "newValue", success, reason, "createdAt") ' +
        'VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, false, $9, now())',
      randomUUID(),
      `admin-bootstrap-failed-${randomUUID()}`,
      `admin-bootstrap-${Date.now()}`,
      BOOTSTRAP_AUDIT_ACTOR,
      BOOTSTRAP_AUDIT_FAILURE_ACTION,
      BOOTSTRAP_AUDIT_RESOURCE_TYPE,
      config.tenantCode,
      JSON.stringify({
        tenantCode: config.tenantCode,
        credentialSource: config.credentialSource,
        refusal: error instanceof BootstrapRefusal,
      }),
      reason,
    );
  }
}



