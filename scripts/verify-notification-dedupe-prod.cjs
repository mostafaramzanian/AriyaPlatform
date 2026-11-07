#!/usr/bin/env node
/**
 * READ-ONLY production readiness check for migration
 * `20261102000000_notification_dedupe_unique`.
 *
 * This script performs SELECT queries ONLY. It never writes, never applies
 * migrations, and never modifies any row. It exits non-zero with status
 * BLOCKED if the unique index cannot be created safely.
 *
 * Usage (operator provides the production core-DB URL explicitly):
 *   CORE_DATABASE_URL="postgresql://user:pass@prod-host:5432/core_db" \
 *     node scripts/verify-notification-dedupe-prod.cjs
 *
 * Requirements:
 *   - Run from the repository root.
 *   - Requires the generated core Prisma client (apps/api/src/generated/core-client).
 */

const fs = require('fs');
const path = require('path');

const MIGRATION_NAME = '20261102000000_notification_dedupe_unique';
const MIGRATIONS_DIR = path.join(__dirname, '..', 'apps', 'api', 'prisma', 'core', 'migrations');
const EXPECTED_INDEX = 'notification_dedupe_uniq';

function fail(msg) {
  console.error(`FAIL: ${msg}`);
  process.exit(2);
}

const url = process.env.CORE_DATABASE_URL;
if (!url) {
  fail('CORE_DATABASE_URL is not set. Point it at the PRODUCTION core database explicitly.');
}
if (/localhost|127\.0\.0\.1|:15433/.test(url)) {
  fail('CORE_DATABASE_URL points at a local/dev database. Refusing to run against a non-production target.');
}

const { PrismaClient } = require('../apps/api/src/generated/core-client');
const prisma = new PrismaClient({ datasources: { db: { url } } });

async function main() {
  const report = { steps: [], verdict: 'READY' };
  const step = (name, ok, detail) => {
    report.steps.push({ name, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
    if (!ok) report.verdict = 'BLOCKED';
  };

  // 1) Database identity — the operator must eyeball this before trusting any
  //    later check.
  const ident = await prisma.$queryRawUnsafe(
    `SELECT current_database() AS db, current_user AS usr,
            inet_server_addr()::text AS host, inet_server_port() AS port,
            version() AS ver`
  );
  console.log('\n=== DATABASE IDENTITY (operator: CONFIRM THIS IS PRODUCTION) ===');
  console.log(JSON.stringify(ident[0], null, 2), '\n');

  // 2) Duplicate groups — the partial unique index cannot be created while any
  //    exist. If this fails the migration is BLOCKED; resolution policy is a
  //    product decision, never an automatic deletion.
  const dups = await prisma.$queryRawUnsafe(
    `SELECT "userId","sourceType","sourceId",COUNT(*)::int AS c
       FROM "Notification"
      WHERE "sourceType" IS NOT NULL AND "sourceId" IS NOT NULL
      GROUP BY 1,2,3 HAVING COUNT(*) > 1`
  );
  step('duplicate (userId, sourceType, sourceId) groups', dups.length === 0,
    dups.length === 0 ? 'none found' : `${dups.length} group(s): ${JSON.stringify(dups).slice(0, 1000)}`);

  // 3) Index state — already present means the migration was applied elsewhere.
  const idx = await prisma.$queryRawUnsafe(
    `SELECT indexname, indexdef FROM pg_indexes
      WHERE tablename = 'Notification' AND indexname = '${EXPECTED_INDEX}'`
  );
  const idxOk = idx.length === 1 &&
    idx[0].indexdef.includes('UNIQUE INDEX') &&
    idx[0].indexdef.includes('"sourceType" IS NOT NULL');
  step('notification_dedupe_uniq index present with expected definition', idx.length === 0 || idxOk,
    idx.length === 0 ? 'not present (expected before deploy)' : JSON.stringify(idx[0].indexdef));

  // 4) Migration history — is our migration already recorded?
  const mig = await prisma.$queryRawUnsafe(
    `SELECT migration_name, finished_at, rolled_back_at
       FROM _prisma_migrations WHERE migration_name = '${MIGRATION_NAME}'`
  );
  const applied = mig.length === 1 && mig[0].finished_at && !mig[0].rolled_back_at;
  console.log(`INFO  migration ${MIGRATION_NAME}: ${applied ? 'ALREADY APPLIED at ' + mig[0].finished_at : 'not applied yet'}`);

  // 5) Pending migrations — deploy must not drag in anything unrelated.
  const appliedRows = await prisma.$queryRawUnsafe(
    `SELECT migration_name FROM _prisma_migrations WHERE rolled_back_at IS NULL`
  );
  const appliedSet = new Set(appliedRows.map((r) => r.migration_name));
  const onDisk = fs
    .readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  const pending = onDisk.filter((m) => !appliedSet.has(m));
  const unrelated = pending.filter((m) => m !== MIGRATION_NAME);
  step('no unrelated pending migrations', unrelated.length === 0,
    unrelated.length === 0
      ? `only pending: ${pending.join(', ') || 'none'}`
      : `UNRELATED PENDING: ${unrelated.join(', ')} — migrate deploy would apply these too`);

  console.log(`\n=== VERDICT: ${report.verdict} ===`);
  if (report.verdict === 'BLOCKED') {
    console.log(
      'Do NOT run prisma migrate deploy. Resolve the failing checks first; ' +
        'duplicate notifications require a human-approved resolution policy — never auto-delete.'
    );
  }
  await prisma.$disconnect();
  process.exit(report.verdict === 'READY' ? 0 : 1);
}

main().catch(async (e) => {
  console.error('ERROR (read-only check aborted):', e.message);
  try { await prisma.$disconnect(); } catch {}
  process.exit(2);
});
