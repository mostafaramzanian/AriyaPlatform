/**
 * PHASE SEARCH-CORRESPONDENCE-2: THE OPERATOR'S BACKFILL ENTRY POINT.
 *
 * WHY A CLI. Existing letters were projected with metadata only. Making body text searchable for them is a
 * bulk, provider-billed rewrite of part of the search index, so it belongs to whoever operates the
 * installation — not to an HTTP route (which would put a corpus-wide rewrite, and one embedding call per
 * passage, behind anyone holding a token) and not to a timer (which would repeat it forever).
 *
 * HOW IT RUNS
 * -----------
 *   npx ts-node src/modules/correspondence/letter-search-backfill.cli.ts [flags]
 *   node dist/modules/correspondence/letter-search-backfill.cli.js [flags]
 *
 *   --tenant=<uuid>   only this tenant's letters (default: every tenant)
 *   --batch=<n>       letters per page, capped by the platform projection bound (default 50)
 *   --max=<n>         stop after n letters, for a short observable run (default: no limit)
 *   --dry-run         COUNT what would be written and write nothing
 *
 * IT BOOTS THE SMALLEST GRAPH THAT CAN DO THE WORK. Not `AppModule`: that would start the scheduled-send
 * dispatcher, and a backfill must never send anybody's letter. The module below is the correspondence
 * database, the platform's search-source seam, and the RBAC service the adapter asks about manager and
 * confidentiality entitlements — nothing else.
 *
 * IT USES THE PRODUCTION PATH. The same adapter, the same extractor, the same mapper, the same platform
 * writer and the same idempotent per-passage upsert as a lifecycle write, so a backfill and a letter edit
 * produce identical rows. Running it twice is safe; running it after a partial failure is safe.
 *
 * WHAT IT CANNOT DO. It reads `correspondence_db` only. It cannot see the index, so it cannot report "which
 * letters are missing" — that is `scripts/reconcile-correspondence-letter-search.ts`, the read-only
 * diagnostic, which compares the two databases without printing any letter text.
 *
 * EXIT CODES: 0 the run finished, 1 it failed. Nothing sensitive is printed: no body text, no subject, no
 * snippet — counts, and the flags the operator typed.
 */
import 'reflect-metadata';
import { Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { RbacModule } from '../../auth/rbac/rbac.module';
import { PlatformSearchSourceModule } from '../../platform/search-source/platform-search-source.module';
import { CorrespondencePrismaModule } from './database/correspondence-prisma.module';
import { LetterSearchSourceService } from './letter-search-source.service';

/**
 * The graph this command needs, and nothing more.
 *
 * `LetterSearchSourceService` registers itself with the port on construction, so simply PROVIDING it here is
 * what binds the source; no lifecycle method starts anything, and the process exits when the context closes.
 */
@Module({
  imports: [CorrespondencePrismaModule, PlatformSearchSourceModule, RbacModule],
  providers: [LetterSearchSourceService],
})
class LetterSearchBackfillModule {}

/** Parsed flags. Small and total: an unparseable value is refused rather than guessed at. */
interface BackfillArgs {
  tenantId?: string;
  batchSize?: number;
  maxLetters?: number;
  dryRun: boolean;
}

function parseArgs(argv: readonly string[]): BackfillArgs {
  const args: BackfillArgs = { dryRun: false };

  for (const raw of argv) {
    const [flag, value] = raw.split('=');

    if (flag === '--dry-run') {
      args.dryRun = true;
      continue;
    }

    if (flag === '--tenant') {
      if (!value) throw new Error('--tenant needs a value');
      args.tenantId = value;
      continue;
    }

    if (flag === '--batch' || flag === '--max') {
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed < 1) {
        throw new Error(`${flag} needs a positive number`);
      }
      if (flag === '--batch') args.batchSize = Math.trunc(parsed);
      else args.maxLetters = Math.trunc(parsed);
      continue;
    }

    throw new Error(`unknown flag: ${raw}`);
  }

  return args;
}

async function main(): Promise<void> {
  const logger = new Logger('LetterSearchBackfill');
  const args = parseArgs(process.argv.slice(2));

  const app = await NestFactory.createApplicationContext(LetterSearchBackfillModule, {
    logger: ['error', 'warn', 'log'],
  });

  try {
    const source = app.get(LetterSearchSourceService);

    // Echoed so an operator can see WHICH run a log line belongs to. Never a letter field.
    logger.log(
      `backfill starting: tenant=${args.tenantId ?? 'all'} batch=${args.batchSize ?? 50} ` +
        `max=${args.maxLetters ?? 'none'} dryRun=${args.dryRun}`
    );

    const result = await source.backfill(args);

    logger.log(
      `${args.dryRun ? 'would project' : 'projected'} ${result.passages} passage(s) ` +
        `for ${result.letters} letter(s); completed=${result.completed}`
    );

    if (!result.completed) {
      logger.log('more letters remain: re-run the same command, or raise --max');
    }
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  // The message is the operator's own flag parsing or a database/provider error category; no letter content
  // is ever in it, and the stack is not printed for a plain usage error.
  console.error(
    '[CORRESPONDENCE SEARCH BACKFILL FAILED]',
    error instanceof Error ? error.message : 'unknown error'
  );
  process.exit(1);
});
