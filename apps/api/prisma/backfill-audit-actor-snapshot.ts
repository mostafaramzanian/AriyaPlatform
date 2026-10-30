/**
 * PHASE 7.13 - BOUNDED, RESUMABLE BACKFILL of `AuditLog."actorIdSnapshot"`.
 *
 * WHY THIS IS NOT IN THE MIGRATION. The migration adds a nullable column and stops there, because
 * a migration that also rewrites every historical row turns a deploy into an unbounded UPDATE
 * under a lock. This script does that repair deliberately, in batches, and can be stopped and
 * restarted at any point.
 *
 * WHAT IT REPAIRS, AND WHAT IT CANNOT. For a row written before this phase,
 * `actorIdSnapshot IS NULL AND userId IS NOT NULL` is the ONLY recoverable case: the relation
 * still names the actor, so the snapshot can be taken from it. A row whose `userId` is already
 * NULL lost its actor before the snapshot existed - there is nothing to copy and no identity is
 * ever invented, so those rows are COUNTED and reported as unrecoverable, never guessed.
 *
 * SAFETY PROPERTIES
 *   * DRY RUN BY DEFAULT - it writes only when `P713_BACKFILL_CONFIRM=1` is set.
 *   * BATCHED by a keyset (`id > cursor`), so no OFFSET scan and no long-running transaction.
 *   * IDEMPOTENT - every UPDATE re-checks `"actorIdSnapshot" IS NULL`, so re-running after a crash
 *     cannot overwrite a snapshot that is already there.
 *   * RESUMABLE - the cursor is printed with every batch; the same WHERE clause finds the rest.
 *   * OBSERVABLE - one line per batch with rows updated, rows left, and elapsed ms.
 *   * TARGETED - it never runs against a URL taken from a `.env` file; the caller must pass
 *     `CORE_DATABASE_URL` explicitly.
 *
 * USAGE (from apps/api):
 *   CORE_DATABASE_URL=... npx ts-node -T prisma/backfill-audit-actor-snapshot.ts
 *   CORE_DATABASE_URL=... P713_BACKFILL_CONFIRM=1 npx ts-node -T prisma/backfill-audit-actor-snapshot.ts
 */
import { PrismaClient } from '../src/generated/core-client';

const url = process.env.CORE_DATABASE_URL ?? '';
if (!url) throw new Error('CORE_DATABASE_URL is required (pass the target cluster explicitly)');

const CONFIRM = process.env.P713_BACKFILL_CONFIRM === '1';
const BATCH = Number(process.env.P713_BATCH ?? '1000');
const SLEEP_MS = Number(process.env.P713_SLEEP_MS ?? '50');

const prisma = new PrismaClient({ datasources: { db: { url } } });

type Candidate = { id: string };
type Counts = { recoverable: number; unrecoverable: number; alreadyDone: number };

async function counts(): Promise<Counts> {
  const [row] = await prisma.$queryRaw<Counts[]>`
    SELECT count(*) FILTER (WHERE "actorIdSnapshot" IS NULL AND "userId" IS NOT NULL)::int AS "recoverable",
           count(*) FILTER (WHERE "actorIdSnapshot" IS NULL AND "userId" IS NULL)::int AS "unrecoverable",
           count(*) FILTER (WHERE "actorIdSnapshot" IS NOT NULL)::int AS "alreadyDone"
      FROM "AuditLog"`;

  return row;
}

async function main(): Promise<void> {
  const before = await counts();

  console.log(
    `${CONFIRM ? 'APPLY' : 'DRY RUN'} batch=${BATCH} sleep=${SLEEP_MS}ms ` +
      `recoverable=${before.recoverable} unrecoverable=${before.unrecoverable} ` +
      `alreadyDone=${before.alreadyDone}`
  );

  let cursor = '';
  let updated = 0;
  let batches = 0;

  for (;;) {
    const batch = await prisma.$queryRaw<Candidate[]>`
      SELECT id FROM "AuditLog"
       WHERE "actorIdSnapshot" IS NULL AND "userId" IS NOT NULL AND id > ${cursor}
       ORDER BY id
       LIMIT ${BATCH}`;

    if (batch.length === 0) break;

    const ids = batch.map((row) => row.id);
    const started = Date.now();

    if (CONFIRM) {
      updated += await prisma.$executeRaw`
        UPDATE "AuditLog" SET "actorIdSnapshot" = "userId"
         WHERE id = ANY(${ids}) AND "actorIdSnapshot" IS NULL`;
    } else {
      updated += ids.length;
    }

    cursor = ids[ids.length - 1];
    batches += 1;

    console.log(
      `batch=${batches} cursor=${cursor} processed=${ids.length} ` +
        `total=${updated} ms=${Date.now() - started}`
    );

    if (SLEEP_MS > 0) await new Promise((resolve) => setTimeout(resolve, SLEEP_MS));
  }

  const after = await counts();

  console.log(
    `\ndone batches=${batches} ${CONFIRM ? 'updated' : 'would update'}=${updated} ` +
      `remaining recoverable=${after.recoverable} unrecoverable=${after.unrecoverable}`
  );

  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error('backfill failed:', err);
  await prisma.$disconnect();
  process.exit(1);
});