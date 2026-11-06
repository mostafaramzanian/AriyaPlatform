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
 *   --dry-run         COUNT what would be written and write nothing (reads no file)
 *   --no-content      PHASE SEARCH-CORRESPONDENCE-4: skip attachment CONTENT extraction entirely, which restores
 *                     exactly the pre-content behaviour (metadata, body and file names only, no file read). It
 *                     exists for the operator whose object store is not reachable from where this runs.
 *
 * IT BOOTS THE SMALLEST GRAPH THAT CAN DO THE WORK. Not `AppModule`: that would start the scheduled-send
 * dispatcher, and a backfill must never send anybody's letter. The module below is the correspondence
 * database, the platform's search-source seam, the RBAC service the adapter asks about manager and
 * confidentiality entitlements, and — since PHASE SEARCH-CORRESPONDENCE-4 — the approved storage abstraction,
 * which is the ONLY way this command is allowed to read an attachment's bytes.
 *
 * IT USES THE PRODUCTION PATH. The same adapter, the same extractor, the same mappers, the same platform
 * writer and the same idempotent per-passage upsert as a lifecycle write, so a backfill and a letter edit
 * produce identical rows. Running it twice is safe; running it after a partial failure is safe.
 *
 * WHAT IT CANNOT DO. It reads `correspondence_db` and (for content) the object store. It cannot see the index,
 * so it cannot report "which letters are missing" — that is `scripts/reconcile-correspondence-letter-search.ts`,
 * the read-only diagnostic, which compares the two databases without printing any letter text.
 *
 * EXIT CODES: 0 the run finished, 1 it failed. Nothing sensitive is printed: no body text, no subject, no
 * snippet, no file name, no storage key and no extracted text — counts, categories and the flags the operator
 * typed.
 */
import 'reflect-metadata';
import { Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { RbacModule } from '../../auth/rbac/rbac.module';
import { PlatformSearchSourceModule } from '../../platform/search-source/platform-search-source.module';
import { StorageModule } from '../../storage/storage.module';
import { UserDirectoryModule } from '../../platform/user-directory/user-directory.module';
import { CorrespondencePrismaModule } from './database/correspondence-prisma.module';
import { LetterSearchSourceService } from './letter-search-source.service';

/**
 * The graph this command needs, and nothing more.
 *
 * `LetterSearchSourceService` registers itself with the port on construction, so simply PROVIDING it here is
 * what binds the source; no lifecycle method starts anything, and the process exits when the context closes.
 * `StorageModule` is imported because the content family cannot be rebuilt without it — and because the
 * adapter treats it as OPTIONAL, leaving it out would silently produce a run that projects three families and
 * reports nothing about the fourth.
 *
 * PHASE SEARCH-CORRESPONDENCE-7 adds `UserDirectoryModule`, for the same "leaving it out would silently produce a
 * run that projects every family EXCEPT one" reason: the sender's and the recipients' display names are resolved
 * through the platform identity port, and a backfill run without that port would rebuild every other token of every
 * letter while quietly DROPPING the names a lifecycle write had already written — an index that is worse than the
 * one it replaced. The module pulls Core's Prisma client, which `RbacModule` already pulls for the permission
 * checks this adapter has always made, so no new dependency class enters the graph.
 */
@Module({
  imports: [
    CorrespondencePrismaModule,
    PlatformSearchSourceModule,
    RbacModule,
    StorageModule,
    UserDirectoryModule,
  ],
  providers: [LetterSearchSourceService],
})
class LetterSearchBackfillModule {}

/** Parsed flags. Small and total: an unparseable value is refused rather than guessed at. */
interface BackfillArgs {
  tenantId?: string;
  batchSize?: number;
  maxLetters?: number;
  dryRun: boolean;
  extractContent: boolean;
}

function parseArgs(argv: readonly string[]): BackfillArgs {
  const args: BackfillArgs = { dryRun: false, extractContent: true };

  for (const raw of argv) {
    const [flag, value] = raw.split('=');

    if (flag === '--dry-run') {
      args.dryRun = true;
      continue;
    }

    // PHASE SEARCH-CORRESPONDENCE-4: an explicit OPT-OUT. The default is to include the content family, because
    // a run that silently skipped it would leave a corpus that looks complete and is not.
    if (flag === '--no-content') {
      args.extractContent = false;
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

    // Echoed so an operator can see WHICH run a log line belongs to. Never a letter field, a file name or a key.
    logger.log(
      `backfill starting: tenant=${args.tenantId ?? 'all'} batch=${args.batchSize ?? 50} ` +
        `max=${args.maxLetters ?? 'none'} dryRun=${args.dryRun} content=${args.extractContent}`
    );

    const result = await source.backfill(args);

    logger.log(
      `${args.dryRun ? 'would project' : 'projected'} ${result.passages} passage(s) ` +
        `for ${result.letters} letter(s); completed=${result.completed}`
    );

    // THE CONTENT FAMILY, COUNTED SEPARATELY AND IN ATTACHMENTS RATHER THAN PASSAGES — the number an operator
    // needs in order to know how many FILES were read, which is the run's real cost. A dry run can only count
    // the ELIGIBLE ones (it reads nothing), and says so instead of quoting a passage count it never measured.
    logger.log(
      args.dryRun
        ? `content: ${result.contentEligible} attachment(s) eligible for extraction (dry run reads no file)`
        : `content: ${result.contentIndexed} file(s) content-indexed, ${result.contentSkipped} not extracted`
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
