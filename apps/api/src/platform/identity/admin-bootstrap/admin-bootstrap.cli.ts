/**
 * PHASE 8.6.1 (C-1) — THE OPERATOR'S ENTRY POINT.
 *
 * `node dist/platform/identity/admin-bootstrap/admin-bootstrap.cli.js`
 * (`npm run admin:bootstrap`, or `docker exec` inside the API container — the
 * command ships INSIDE the image, unlike the development seed, which is exactly
 * the difference R-1 was about).
 *
 * WHY A CLI AND NOT AN HTTP ENDPOINT
 * ----------------------------------
 * A first-user endpoint is a public endpoint that mints privileged identities,
 * and every protection it could carry (a one-time token, an IP allowlist, a
 * "is-empty" precondition) is a protection an attacker gets to attack. This
 * mechanism requires the deployment's own environment and database access, so its
 * trust boundary is the operator's shell and the database credential — not the
 * network. Nothing is exposed publicly, and nothing is created automatically:
 * `ADMIN_BOOTSTRAP_CONFIRM=1` is the operator saying "yes, now".
 *
 * USAGE (the whole of it; see docs/DEPLOYMENT.md for the runbook)
 * -------------------------------------------------------------
 *   ADMIN_BOOTSTRAP_CONFIRM=1 \
 *   ADMIN_BOOTSTRAP_TENANT_CODE=tenant-test-1 \
 *   ADMIN_BOOTSTRAP_EMAIL=ops@example.invalid \
 *   ADMIN_BOOTSTRAP_ALLOWED_HOSTS=postgres \
 *   ADMIN_BOOTSTRAP_ALLOWED_DBS=core_db \
 *   ADMIN_BOOTSTRAP_PASSWORD_FILE=/run/secrets/bootstrap_admin_password \
 *     node dist/platform/identity/admin-bootstrap/admin-bootstrap.cli.js
 *
 *   ... ADMIN_BOOTSTRAP_DRY_RUN=1 ...   # read-only: reports what the installation holds
 *
 * With NO credential variable at all, the account is created with a random,
 * unusable secret and the operator establishes the real credential through
 * `POST /auth/forgot-password` -> `POST /auth/reset-password`. That is the
 * recommended mode: no credential ever enters the environment.
 *
 * EXIT CODES: 0 success, 3 refused (a guard said no), 4 failed (anything else).
 * The two are worth distinguishing in a script: a refusal is an operator error,
 * a failure needs investigating.
 */
import { PrismaClient } from '../../../generated/core-client';
import { AdminBootstrapService, type BootstrapDb } from './admin-bootstrap.service';
import { BOOTSTRAP_EXIT } from './admin-bootstrap.constants';
import { BootstrapRefusal, loadBootstrapConfig } from './admin-bootstrap.config';

const prisma = new PrismaClient();

const print = (line: string): void => {
  console.log(line);
};

const printError = (line: string): void => {
  console.error(line);
};

async function main(): Promise<number> {
  const config = loadBootstrapConfig();

  // Prisma's `$transaction` overload set is wider than the structural surface this
  // module declares (it also accepts an array of operations and an isolation
  // level). The cast is the one place that difference is bridged, and it is
  // deliberate rather than incidental.
  const service = new AdminBootstrapService(prisma as unknown as BootstrapDb);

  print(`target host/db: ${config.targetHost}/${config.targetDatabase}`);
  print(`tenant code:    ${config.tenantCode}`);
  print(`admin email:    ${config.email}`);
  print(`credential:     ${config.credentialSource}`);
  print(`migrations dir: ${config.migrationsDir}`);

  if (config.dryRun) {
    const preflight = await service.preflight(config);
    print('--- DRY RUN (no writes) ---');
    print(`existing administrators: ${preflight.administrators}`);
    print(`users=${preflight.users} roles=${preflight.roles} permissions=${preflight.permissions}`);
    print(`tenant "${config.tenantCode}" exists: ${preflight.tenantExists}`);
    print(`can proceed: ${preflight.canProceed}`);
    return preflight.canProceed ? BOOTSTRAP_EXIT.ok : BOOTSTRAP_EXIT.refused;
  }

  const report = await service.run(config);
  print('--- BOOTSTRAP COMPLETE ---');
  print(`tenant:      ${report.tenantCode} (${report.tenantId})`);
  print(`administrator: ${report.userEmail} (${report.userId}) as ${report.roleName}`);
  print(
    `replayed: ${report.replayedStatements} statement(s) from ${report.replayedMigrations} ` +
      `migration(s) -> grants=${report.grants} memberships=${report.memberships} ` +
      `featureGrants=${report.featureGrants}`,
  );
  print(`verified permissions: ${report.verifiedPermissions.length}`);
  if (report.skippedStatements.length > 0) {
    // Not an error: these are the migration grants the installation already
    // satisfied (the whole-catalogue grant in `20260828093000` covers most of
    // them). Printed so the count is never a silent number in a report.
    print(
      `already satisfied: ${report.skippedStatements.length} replayed statement(s) ` +
        `(${[...new Set(report.skippedStatements.map((s) => s.migration))].length} migration(s))`,
    );
  }
  print(`audit row:    ${report.auditId}`);
  if (report.credentialSource === 'reset_required') {
    print(
      'NEXT STEP: the administrator has no usable password. Run the platform password-reset ' +
        'flow (POST /auth/forgot-password) to establish one.',
    );
  } else {
    print('NEXT STEP: sign in with the credential you supplied; it was never written or logged.');
  }
  return BOOTSTRAP_EXIT.ok;
}

main()
  .then(async (code) => {
    await prisma.$disconnect();
    process.exitCode = code;
  })
  .catch(async (error: unknown) => {
    const refusal = error instanceof BootstrapRefusal;
    printError(`${refusal ? 'REFUSED' : 'FAILED'}: ${error instanceof Error ? error.message : String(error)}`);
    await prisma.$disconnect().catch(() => undefined);
    process.exitCode = refusal ? BOOTSTRAP_EXIT.refused : BOOTSTRAP_EXIT.failed;
  });
