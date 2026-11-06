/**
 * PHASE SEARCH-CORRESPONDENCE-2: THE READ-ONLY RECONCILIATION DIAGNOSTIC.
 *
 * WHAT IT ANSWERS, AND WHY THAT QUESTION IS THE HARD ONE
 * ----------------------------------------------------
 * The letter is authoritative in `correspondence_db`; its searchable projection lives in
 * `core_db."SearchDocument"`. There is no distributed transaction between them and this phase does not
 * pretend otherwise, so the only honest guarantee is that a divergence is DETECTABLE. This script is that
 * detector: it reads both databases, derives what the index SHOULD hold from the letters themselves (the same
 * extractor and the same passage arithmetic the adapter uses), and reports every way they disagree.
 *
 * WHAT IT REPORTS
 *   * active eligible letters whose passages are MISSING (never indexed, or lost);
 *   * active letters whose indexed `sourceUpdatedAt` is older than the row it describes (STALE);
 *   * active letters whose projection sits in a DIFFERENT tenant (a tenancy bug and a disclosure risk);
 *   * trashed letters that still hold a projection (harmless - authorization re-reads the row - but visible);
 *   * ORPHAN passages: index rows whose letter no longer exists at all;
 *   * totals, so "does the index match the letters" is a number rather than an impression.
 *
 * WHAT IT NEVER DOES
 *   * it WRITES nothing: no upsert, no delete, no repair (repair is `letter-search-backfill.cli.ts`);
 *   * it prints NO body text, NO subject, NO snippet and NO tenant name - counts, plus a few ENTITY ids so a
 *     finding is actionable;
 *   * it does not join across databases. Two connections, bounded pages, compared in this process: a
 *     cross-database join is impossible in PostgreSQL, and inventing one (a foreign table, a dblink) would
 *     couple two independently owned databases, which is the boundary this architecture is built on.
 *
 * USAGE
 *   npx ts-node scripts/reconcile-correspondence-letter-search.ts [--tenant=<uuid>] [--batch=<n>] [--examples=<n>]
 *
 * EXIT CODES: 0 when the index reconciles, 2 when it does not (a CI-able signal), 1 when the check itself
 * could not run. A divergence is a FINDING, not a crash.
 */
import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { PrismaModule } from '../src/database/prisma.module';
import { PrismaService } from '../src/database/prisma.service';
import { CorrespondencePrismaModule } from '../src/modules/correspondence/database/correspondence-prisma.module';
import { CorrespondencePrismaService } from '../src/modules/correspondence/database/correspondence-prisma.service';
import {
  extractLetterBodyText,
  planLetterSearchChunks,
} from '../src/modules/correspondence/letter-body-text';
import { letterAttachmentSearchText } from '../src/modules/correspondence/letter-attachment-name';
import {
  letterAttachmentPassageId,
  letterChunkEntityId,
  parseLetterPassageId,
} from '../src/modules/correspondence/letter-search-passages';
import { CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY } from '../src/modules/correspondence/letter-search-source.service';

/**
 * The two databases and the environment, and nothing else.
 *
 * `ConfigModule` is imported WITHOUT the app's validator: this command needs two connection strings, not a
 * complete deployable configuration, and refusing to run because an unrelated provider credential is missing
 * would take the diagnostic away exactly when an operator needs it.
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: '.env.local' }),
    PrismaModule,
    CorrespondencePrismaModule,
  ],
})
class ReconcileModule {}

/** One projection row as the diagnostic sees it. NO text column is selected, here or anywhere. */
interface ProjectionRow {
  sourceId: string;
  tenantId: string | null;
  sourceUpdatedAt: Date;
}

/** The attachment-side facts this diagnostic needs. No name is ever PRINTED; it is only tested for blankness. */
interface AttachmentRow {
  id: string;
  letterId: string;
  fileName: string;
}

/**
 * What one letter SHOULD have in the BODY family. `#0` always exists.
 *
 * PHASE SEARCH-CORRESPONDENCE-3 keeps this separate from the attachment family because the two are derived from
 * different facts (the body text vs. the attachment rows) and a finding must say WHICH one diverged.
 */
function expectedBodyPassageIds(letter: { id: string; bodyHtml: string }): string[] {
  const count = Math.max(planLetterSearchChunks(extractLetterBodyText(letter.bodyHtml)).length, 1);

  return Array.from({ length: count }, (_, index) => letterChunkEntityId(letter.id, index));
}

/**
 * What one letter SHOULD have in the ATTACHMENT family — one passage per attachment whose stored display name
 * still yields searchable text, derived through the SAME helper the adapter uses.
 *
 * An attachment whose name sanitizes to nothing is deliberately absent: the adapter does not mint a record for
 * it, so expecting one here would report a permanent false finding.
 */
function expectedAttachmentPassageIds(
  letterId: string,
  attachments: readonly AttachmentRow[]
): string[] {
  return attachments
    .filter((attachment) => letterAttachmentSearchText(attachment.fileName) !== null)
    .map((attachment) => letterAttachmentPassageId(letterId, attachment.id));
}

/** Counts plus a bounded sample of ids per finding. */
interface Finding {
  readonly label: string;
  count: number;
  readonly examples: string[];
}

function note(findings: Map<string, Finding>, label: string, id: string, examples: number): void {
  const current = findings.get(label) ?? { label, count: 0, examples: [] };
  current.count += 1;
  if (current.examples.length < examples) current.examples.push(id);
  findings.set(label, current);
}

interface Args {
  tenantId?: string;
  batchSize: number;
  examples: number;
}

function parseArgs(argv: readonly string[]): Args {
  const args: Args = { batchSize: 200, examples: 5 };

  for (const raw of argv) {
    const [flag, value] = raw.split('=');
    const parsed = Number(value);

    if (flag === '--tenant' && value) args.tenantId = value;
    else if (flag === '--batch' && Number.isFinite(parsed) && parsed > 0) args.batchSize = parsed;
    else if (flag === '--examples' && Number.isFinite(parsed) && parsed >= 0)
      args.examples = parsed;
    else throw new Error('usage: [--tenant=<uuid>] [--batch=<n>] [--examples=<n>]');
  }

  return args;
}
/** The letter-side facts this diagnostic needs. No subject, no body: only what the ARITHMETIC needs. */
const LETTER_FIELDS = {
  id: true,
  tenantId: true,
  bodyHtml: true,
  updatedAt: true,
  deletedAt: true,
} as const;

/**
 * PASS 1 — walk the LETTERS and compare each one with its own projection rows.
 *
 * Keyset pagination on `id` (never OFFSET), so a long table does not get quadratically slower and a letter
 * inserted mid-scan cannot shift the window. Every page is ONE statement on the letter side and ONE on the
 * index side: two databases, never a join.
 */
async function reconcileLetters(
  core: PrismaService,
  correspondence: CorrespondencePrismaService,
  args: Args,
  findings: Map<string, Finding>
): Promise<{ letters: number; expected: number; found: number }> {
  let letters = 0;
  let expected = 0;
  let found = 0;
  let cursor: string | undefined;

  for (;;) {
    const page = await correspondence.letter.findMany({
      where: {
        ...(args.tenantId ? { tenantId: args.tenantId } : {}),
        ...(cursor ? { id: { gt: cursor } } : {}),
      },
      select: LETTER_FIELDS,
      orderBy: { id: 'asc' },
      take: args.batchSize,
    });

    if (page.length === 0) break;

    const expectedBody = new Map(page.map((letter) => [letter.id, expectedBodyPassageIds(letter)]));

    // ONE STATEMENT FOR THE WHOLE PAGE'S ATTACHMENTS — the same shape the adapter uses, so a diagnostic run and
    // a projection run cannot disagree about which attachment rows exist.
    const attachments = await correspondence.letterAttachment.findMany({
      where: { letterId: { in: page.map((letter) => letter.id) } },
      select: { id: true, letterId: true, fileName: true },
      orderBy: { id: 'asc' },
    });

    const attachmentsByLetter = new Map<string, AttachmentRow[]>();
    for (const attachment of attachments) {
      const bucket = attachmentsByLetter.get(attachment.letterId);
      if (bucket) bucket.push(attachment);
      else attachmentsByLetter.set(attachment.letterId, [attachment]);
    }

    const expectedAttachments = new Map(
      page.map((letter) => [
        letter.id,
        expectedAttachmentPassageIds(letter.id, attachmentsByLetter.get(letter.id) ?? []),
      ])
    );

    // EVERY ROW OF THESE LETTERS, of BOTH families — not just the expected ids. A stale attachment passage is
    // one whose id is NOT expected any more, so it can only be found by looking at what is actually there and
    // comparing, never by asking for the ids we already know about.
    const rows = await core.$queryRaw<ProjectionRow[]>`
      SELECT "sourceId", "tenantId", "sourceUpdatedAt"
      FROM "SearchDocument"
      WHERE "sourceKey" = ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY}
        AND split_part("sourceId", '#', 1) = ANY(${page.map((letter) => letter.id)})
    `;

    const indexed = new Map(rows.map((row) => [row.sourceId, row]));
    const indexedByLetter = new Map<string, ProjectionRow[]>();
    for (const row of rows) {
      const parent = row.sourceId.split('#')[0];
      const bucket = indexedByLetter.get(parent);
      if (bucket) bucket.push(row);
      else indexedByLetter.set(parent, [row]);
    }

    for (const letter of page) {
      letters += 1;

      const bodyIds = expectedBody.get(letter.id) ?? [];
      const attachmentIds = expectedAttachments.get(letter.id) ?? [];
      const ids = [...bodyIds, ...attachmentIds];
      expected += ids.length;

      const present = ids.filter((id) => indexed.has(id));
      found += present.length;

      const ownRows = indexedByLetter.get(letter.id) ?? [];
      const ownExpected = new Set(ids);

      if (letter.deletedAt !== null) {
        if (ownRows.length > 0)
          note(findings, 'trashed but still indexed', letter.id, args.examples);
        continue;
      }

      if (letter.tenantId === null) {
        // A tenant-less letter has no correspondence scope at all, so it is never projected; a row for one is
        // a finding rather than a gap.
        if (ownRows.length > 0) note(findings, 'tenant-less but indexed', letter.id, args.examples);
        continue;
      }

      if (present.length !== ids.length)
        note(findings, 'missing passages', letter.id, args.examples);

      // THE TWO FAMILIES, REPORTED SEPARATELY: an operator repairing one should not have to re-derive which.
      if (bodyIds.some((id) => !indexed.has(id)))
        note(findings, 'missing body passage', letter.id, args.examples);
      if (attachmentIds.some((id) => !indexed.has(id)))
        note(findings, 'missing attachment passage', letter.id, args.examples);

      // A row this letter should NOT have. For the attachment family that is the ONLY way to see a passage left
      // behind by a detach that did not complete: `fileName` values are never printed, and the id is an internal
      // entity identifier, which is what makes the finding actionable without disclosing anything.
      if (ownRows.some((row) => !ownExpected.has(row.sourceId))) {
        note(findings, 'stale or orphan passage', letter.id, args.examples);
      }

      // A row whose id neither family can parse. It cannot be authorized (the adapter fails closed on it), so it
      // is inert — but it is also unreachable by any withdrawal, which means it needs an operator.
      if (ownRows.some((row) => parseLetterPassageId(row.sourceId) === null)) {
        note(findings, 'invalid passage identity', letter.id, args.examples);
      }

      if (ownRows.some((row) => row.tenantId !== letter.tenantId)) {
        note(findings, 'projection in another tenant', letter.id, args.examples);
      }

      if (ownRows.some((row) => row.sourceUpdatedAt.getTime() < letter.updatedAt.getTime())) {
        note(findings, 'stale projection', letter.id, args.examples);
      }
    }

    cursor = page[page.length - 1].id;
    if (page.length < args.batchSize) break;
  }

  return { letters, expected, found };
}

/**
 * PASS 2 — walk the INDEX rows and report the ones whose letter does not exist.
 *
 * A row can outlive its letter only if a hard delete happened outside this module's lifecycle (the module's
 * own delete path withdraws the projection). It is still worth detecting: an orphan row is retrievable by
 * nothing — authorization re-reads the parent and finds none — but it is stale content held in the shared
 * store, and the operator should be able to see it.
 */
async function reconcileOrphans(
  core: PrismaService,
  correspondence: CorrespondencePrismaService,
  args: Args,
  findings: Map<string, Finding>
): Promise<number> {
  let orphans = 0;
  let cursor: string | undefined;

  for (;;) {
    const rows = await core.$queryRaw<Array<{ sourceId: string }>>`
      SELECT "sourceId"
      FROM "SearchDocument"
      WHERE "sourceKey" = ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY}
        AND "sourceId" > ${cursor ?? ''}
      ORDER BY "sourceId"
      LIMIT ${args.batchSize}
    `;

    if (rows.length === 0) break;

    const parents = [
      ...new Set(rows.map((row) => row.sourceId.split('#')[0]).filter((id) => id.length > 0)),
    ];

    const existing = await correspondence.letter.findMany({
      where: { id: { in: parents } },
      select: { id: true },
    });

    const alive = new Set(existing.map((letter) => letter.id));

    for (const parent of parents) {
      if (alive.has(parent)) continue;
      orphans += 1;
      note(findings, 'orphan passage (letter is gone)', parent, args.examples);
    }

    cursor = rows[rows.length - 1].sourceId;
    if (rows.length < args.batchSize) break;
  }

  return orphans;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));

  const app = await NestFactory.createApplicationContext(ReconcileModule, {
    logger: ['error', 'warn'],
  });

  try {
    const core = app.get(PrismaService);
    const correspondence = app.get(CorrespondencePrismaService);

    const findings = new Map<string, Finding>();
    const letters = await reconcileLetters(core, correspondence, args, findings);
    const orphans = await reconcileOrphans(core, correspondence, args, findings);

    console.log('\n=== CORRESPONDENCE LETTER SEARCH RECONCILIATION (read-only) ===');
    console.log(`letters scanned   : ${letters.letters}`);
    console.log(`passages expected : ${letters.expected}`);
    console.log(`passages found    : ${letters.found}`);
    console.log(`orphan parents    : ${orphans}`);

    if (findings.size === 0) {
      console.log(
        'findings          : NONE - every active eligible letter reconciles with the index'
      );
      return 0;
    }

    console.log('findings          :');
    for (const finding of [...findings.values()].sort((a, b) => a.label.localeCompare(b.label))) {
      const examples = finding.examples.length > 0 ? `  e.g. ${finding.examples.join(', ')}` : '';
      console.log(`  ${finding.label.padEnd(30)} ${String(finding.count).padStart(6)}${examples}`);
    }

    console.log(
      '\nREPAIR: npm run search:backfill:correspondence (idempotent), then re-run this check.'
    );

    return 2;
  } finally {
    await app.close();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    console.error(
      '[RECONCILIATION FAILED]',
      error instanceof Error ? error.message : 'unknown error'
    );
    process.exit(1);
  });
