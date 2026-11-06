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
import { letterDateSearchText } from '../src/modules/correspondence/letter-date-text';
import {
  letterArchivePassageId,
  letterAttachmentPassageId,
  letterChunkEntityId,
  // PHASE SEARCH-CORRESPONDENCE-11: the OFFICIAL-DATE family, judged by the SAME helper the adapter projects
  // with, so a diagnostic run and a projection run cannot disagree about whether a letter names a date.
  letterDatePassageId,
  parseLetterContentPassageId,
  parseLetterPassageId,
} from '../src/modules/correspondence/letter-search-passages';
import { attachmentContentEligibility } from '../src/modules/correspondence/attachment-text-extraction';
import {
  SUPPORTED_ATTACHMENT_CONTENT_MIME_TYPES,
  attachmentContentByteCeiling,
  extractAttachmentContent,
} from '../src/modules/correspondence/attachment-text-extraction';
import { isDefinitiveExtractionFailure } from '../src/modules/correspondence/letter-search-source.service';
import { StorageModule } from '../src/storage/storage.module';
import type { IStorageProvider } from '../src/storage/i-storage.provider';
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
    // PHASE SEARCH-CORRESPONDENCE-4: bound so the OPT-IN deep content check can read an attachment through the
    // approved abstraction. The default run never touches it; importing the module does not open a connection,
    // and the structural checks above stay file-free.
    StorageModule,
  ],
})
class ReconcileModule {}

/** One projection row as the diagnostic sees it. NO text column is selected, here or anywhere. */
interface ProjectionRow {
  sourceId: string;
  tenantId: string | null;
  sourceUpdatedAt: Date;
}

/**
 * The attachment-side facts this diagnostic needs. No name is ever PRINTED; it is only tested for blankness.
 *
 * PHASE SEARCH-CORRESPONDENCE-4 adds the two columns that decide CONTENT eligibility. They are read for exactly
 * that question and are never printed either: an operator sees counts and entity ids, not file metadata.
 */
interface AttachmentRow {
  id: string;
  letterId: string;
  fileName: string;
  mimeType: string;
  size: number;
}

/**
 * Is this attachment's content supposed to be in the index at all?
 *
 * THE SAME FUNCTION THE ADAPTER USES, deliberately: a diagnostic that re-implemented the rule would disagree
 * with the projection on the day either changed, and the disagreement would look like a data defect.
 */
function isContentEligible(attachment: AttachmentRow): boolean {
  return attachmentContentEligibility({
    mimeType: attachment.mimeType,
    size: attachment.size,
  }).eligible;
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

/**
 * What one letter SHOULD have in the PERSONAL-ARCHIVE family — one passage per entry that still names a folder.
 *
 * PHASE SEARCH-CORRESPONDENCE-7. TWO REASONS FOR `null`, and both are states this domain reaches on purpose rather
 * than defensive branches: an entry that was UNARCHIVED keeps its row with `removedAt` stamped ("a visible state,
 * not a forgotten history"), and an entry filed at the ROOT has no folder name at all. Neither can be projected, so
 * expecting a passage for one would report a permanent false finding.
 *
 * NOTHING IS PRINTED FROM THIS FUNCTION: the folder name decides an answer and never reaches a log line.
 */
interface ArchiveRow {
  id: string;
  letterId: string;
  folderId: string | null;
  removedAt: Date | null;
  folder: { name: string } | null;
}

function archiveEntryIsProjected(entry: ArchiveRow): boolean {
  if (entry.removedAt !== null) return false;
  if (entry.folderId === null) return false;
  return (entry.folder?.name.trim() ?? '').length > 0;
}

function expectedArchivePassageIds(letterId: string, entries: readonly ArchiveRow[]): string[] {
  return entries
    .filter((entry) => archiveEntryIsProjected(entry))
    .map((entry) => letterArchivePassageId(letterId, entry.id));
}

/**
 * What one letter SHOULD have in the OFFICIAL-DATE family — exactly one passage when it states a date, and none
 * when it does not.
 *
 * PHASE SEARCH-CORRESPONDENCE-11. The test is `letterDateSearchText`, NOT `letter.letterDate !== null`: the
 * projection refuses to mint a record for a value that is not a usable instant, and a diagnostic that asked a
 * SLIGHTLY different question would report a correct projection as missing. The date is never PRINTED here, and
 * never compared against what is stored in the index: this pass reads no text column at all (see `ProjectionRow`),
 * so its only question is whether the row whose id says "this letter's date" is present.
 */
function expectedDatePassageIds(letter: { id: string; letterDate: Date | null }): string[] {
  return letterDateSearchText(letter.letterDate) === null ? [] : [letterDatePassageId(letter.id)];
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
  /**
   * PHASE SEARCH-CORRESPONDENCE-4: whether to run the DEEP content check, which reads attachment bytes.
   *
   * OFF BY DEFAULT, and that is a deliberate departure from "run everything": the structural checks below need
   * no file at all, so a diagnostic that reached into the object store every time would be both slower and a
   * different kind of tool. The deep check is opt-in, bounded, and read-only.
   */
  content: boolean;
  /** How many eligible attachments the deep check will read in one run. Ignored without `--content`. */
  maxAttachments: number;
}

function parseArgs(argv: readonly string[]): Args {
  const args: Args = { batchSize: 200, examples: 5, content: false, maxAttachments: 25 };

  for (const raw of argv) {
    const [flag, value] = raw.split('=');
    const parsed = Number(value);

    if (flag === '--tenant' && value) args.tenantId = value;
    else if (flag === '--content') args.content = true;
    else if (flag === '--batch' && Number.isFinite(parsed) && parsed > 0) args.batchSize = parsed;
    else if (flag === '--max' && Number.isFinite(parsed) && parsed >= 0)
      args.maxAttachments = parsed;
    else if (flag === '--examples' && Number.isFinite(parsed) && parsed >= 0)
      args.examples = parsed;
    else
      throw new Error(
        'usage: [--tenant=<uuid>] [--batch=<n>] [--examples=<n>] [--content] [--max=<n>]'
      );
  }

  return args;
}
/** The letter-side facts this diagnostic needs. No subject, no body: only what the ARITHMETIC needs. */
const LETTER_FIELDS = {
  id: true,
  tenantId: true,
  bodyHtml: true,
  // PHASE SEARCH-CORRESPONDENCE-11: read for ONE question — does this letter state an official date, and
  // therefore should its date passage exist? Nothing is printed from it, exactly as nothing is printed from
  // `bodyHtml`, and it is read through the same `letterDateSearchText` the projection uses.
  letterDate: true,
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
      select: { id: true, letterId: true, fileName: true, mimeType: true, size: true },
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

    // PHASE SEARCH-CORRESPONDENCE-7: the PERSONAL-ARCHIVE side, in the SAME statement-per-page shape. Every user's
    // entry is read, because the projection writes a passage for every entry that names a folder — the narrowing to
    // "only my own" happens at authorization, not here, and a diagnostic that read only one user's entries would
    // report a colleague's correct passage as an orphan.
    const archives = await correspondence.letterArchive.findMany({
      where: { letterId: { in: page.map((letter) => letter.id) } },
      select: {
        id: true,
        letterId: true,
        folderId: true,
        removedAt: true,
        folder: { select: { name: true } },
      },
      orderBy: { id: 'asc' },
    });

    const archivesByLetter = new Map<string, ArchiveRow[]>();
    for (const entry of archives) {
      const bucket = archivesByLetter.get(entry.letterId);
      if (bucket) bucket.push(entry as ArchiveRow);
      else archivesByLetter.set(entry.letterId, [entry as ArchiveRow]);
    }

    const expectedArchives = new Map(
      page.map((letter) => [
        letter.id,
        expectedArchivePassageIds(letter.id, archivesByLetter.get(letter.id) ?? []),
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
      const archiveIds = expectedArchives.get(letter.id) ?? [];
      // PHASE SEARCH-CORRESPONDENCE-11: the FIFTH family, derived from the letter's own row and from nothing
      // else — which is why it is computed here rather than from a map of related reads.
      const dateIds = expectedDatePassageIds(letter);
      const ids = [...bodyIds, ...attachmentIds, ...archiveIds, ...dateIds];
      expected += ids.length;

      const present = ids.filter((id) => indexed.has(id));
      found += present.length;

      const ownRows = indexedByLetter.get(letter.id) ?? [];
      const ownExpected = new Set(ids);
      const ownAttachments = attachmentsByLetter.get(letter.id) ?? [];
      const attachmentsOnLetter = new Map(ownAttachments.map((row) => [row.id, row]));

      // PHASE SEARCH-CORRESPONDENCE-4: the CONTENT family is expected to be PRESENT, not to have a derivable
      // count. How many windows a file needs is a fact about its TEXT, and this pass deliberately reads no file
      // — so a content row is not "stale or orphan" merely by existing, and the content-specific checks below
      // judge it instead. Without this, every correctly indexed content passage would be reported as a defect.
      const contentRows: Array<{ attachmentId: string; chunkIndex: number }> = [];

      for (const row of ownRows) {
        const passage = parseLetterContentPassageId(row.sourceId);
        if (!passage || passage.letterId !== letter.id) continue;

        ownExpected.add(row.sourceId);
        contentRows.push({ attachmentId: passage.attachmentId, chunkIndex: passage.chunkIndex });
      }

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
      // PHASE SEARCH-CORRESPONDENCE-7: the fourth family, with its own label for the same reason — a missing folder
      // passage is repaired by re-projecting THIS letter, and an operator needs to know that is what is wrong.
      if (archiveIds.some((id) => !indexed.has(id)))
        note(findings, 'missing archive passage', letter.id, args.examples);
      // PHASE SEARCH-CORRESPONDENCE-11: the fifth family, with its own label for the same reason — a missing date
      // passage is repaired by re-projecting THIS letter, and an operator should not have to guess that from a
      // generic count. A letter with NO date contributes no id here, so this can never fire for a draft.
      if (dateIds.some((id) => !indexed.has(id)))
        note(findings, 'missing date passage', letter.id, args.examples);

      // ---- the CONTENT family (PHASE SEARCH-CORRESPONDENCE-4) -------------------------------------------------
      //
      // THREE CHECKS, EACH A CERTAIN DEFECT RATHER THAN A GUESS. None of them can be satisfied by reading the
      // file, and none of them needs to be: each describes a state the projection cannot legitimately produce.
      if (contentRows.some((row) => !attachmentsOnLetter.has(row.attachmentId))) {
        note(findings, 'content passage for detached file', letter.id, args.examples);
      }

      if (
        contentRows.some((row) => {
          const attachment = attachmentsOnLetter.get(row.attachmentId);
          return attachment !== undefined && !isContentEligible(attachment);
        })
      ) {
        note(findings, 'content indexed for ineligible file', letter.id, args.examples);
      }

      // A gap: the indices present for one attachment must be exactly 0..n-1. The projection writes a
      // contiguous run by construction, so a gap means a partial write or a partial withdrawal — never a
      // legitimate state.
      const indicesByAttachment = new Map<string, number[]>();
      for (const row of contentRows) {
        const bucket = indicesByAttachment.get(row.attachmentId) ?? [];
        bucket.push(row.chunkIndex);
        indicesByAttachment.set(row.attachmentId, bucket);
      }

      for (const indices of indicesByAttachment.values()) {
        const sorted = [...indices].sort((a, b) => a - b);
        if (sorted[0] !== 0 || sorted.some((value, index) => value !== index)) {
          note(findings, 'content passage gap', letter.id, args.examples);
          break;
        }
      }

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

/**
 * PASS 3 (OPT-IN) — the DEEP content check: re-read the file and compare WHAT IT WOULD PRODUCE with what is
 * actually indexed.
 *
 * WHY IT COMPARES WINDOW COUNTS AND NOT TEXT. The indexed `searchText` has been through the platform's ONE
 * normalizer, and this diagnostic deliberately does not import that pipeline — so a character-level comparison
 * would report a difference on every row for a reason that is not a defect. The window COUNT is the fact that
 * survives normalization: the projection writes one row per window, so a file whose text needs three windows
 * and has two rows is drifted, and it is drifted for a reason an operator can act on (the object changed, or a
 * write was lost).
 *
 * IT IS BOUNDED BY `--max` AND IT NEVER PRINTS CONTENT. No filename, no storage key, no text, no snippet: counts
 * and entity ids, exactly like every other finding this script produces.
 */
async function reconcileContentDrift(
  core: PrismaService,
  correspondence: CorrespondencePrismaService,
  storage: IStorageProvider,
  args: Args,
  findings: Map<string, Finding>
): Promise<{ checked: number; unreadable: number }> {
  let checked = 0;
  let unreadable = 0;
  let cursor: string | undefined;

  while (checked < args.maxAttachments) {
    const page = await correspondence.letterAttachment.findMany({
      where: {
        ...(cursor ? { id: { gt: cursor } } : {}),
        mimeType: { in: [...SUPPORTED_ATTACHMENT_CONTENT_MIME_TYPES] },
      },
      // PHASE SEARCH-CORRESPONDENCE-7: `fileName` is SELECTED here, and its absence was a real defect rather than a
      // stylistic gap: the deep check passes the name to `extractAttachmentContent`, which uses it to refuse a file
      // whose declared type and extension disagree, and the column was never read — so the check ran with
      // `undefined` and silently skipped that comparison. No tsconfig includes `scripts/`, which is why the type
      // error never surfaced. One column, and the check now compares what the projection compared.
      select: {
        id: true,
        letterId: true,
        fileName: true,
        mimeType: true,
        size: true,
        storageKey: true,
      },
      orderBy: { id: 'asc' },
      take: Math.min(args.batchSize, args.maxAttachments - checked),
    });

    if (page.length === 0) break;

    for (const attachment of page) {
      checked += 1;

      const indexed = await core.$queryRaw<Array<{ sourceId: string }>>`
        SELECT "sourceId"
        FROM "SearchDocument"
        WHERE "sourceKey" = ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY}
          AND "sourceId" LIKE ${`${attachment.letterId}#c${attachment.id}_%`}
      `;

      let expected: number;

      try {
        const bytes = await storage.readObject(attachment.storageKey, {
          // PHASE SEARCH-CORRESPONDENCE-5: the same per-format ceiling the projection uses, so the deep check reads
          // what the write path would have read — a PDF is not judged by the text family's byte bound.
          maxBytes: attachmentContentByteCeiling(attachment.mimeType),
        });
        const extraction = await extractAttachmentContent({
          mimeType: attachment.mimeType,
          bytes,
          fileName: attachment.fileName,
        });

        if (!extraction.extracted) {
          // A definitive no-text outcome with rows in the index is a DRIFT the projection cannot produce; an
          // unreadable/over-limit one is a state, and counted rather than reported as a defect.
          const definitive = isDefinitiveExtractionFailure(extraction.reason);
          if (definitive && indexed.length > 0) {
            note(findings, 'content indexed but unextractable', attachment.id, args.examples);
          } else if (!definitive) {
            unreadable += 1;
          }
          continue;
        }

        expected = planLetterSearchChunks(extraction.text).length;
      } catch {
        // The object store could not answer. That is not evidence of drift, so it is counted, not reported.
        unreadable += 1;
        continue;
      }

      if (expected !== indexed.length) {
        note(findings, 'content drift (window count)', attachment.id, args.examples);
      }
    }

    cursor = page[page.length - 1].id;
    if (page.length < args.batchSize) break;
  }

  return { checked, unreadable };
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

    // THE DEEP CHECK IS OPT-IN AND BOUNDED. Without `--content` this diagnostic reads no file at all, which is
    // what makes it safe to run while an incident is being investigated.
    let content = { checked: 0, unreadable: 0 };
    if (args.content) {
      const storage = app.get<IStorageProvider>('IStorageProvider');
      content = await reconcileContentDrift(core, correspondence, storage, args, findings);
    }

    console.log('\n=== CORRESPONDENCE LETTER SEARCH RECONCILIATION (read-only) ===');
    console.log(`letters scanned   : ${letters.letters}`);
    console.log(`passages expected : ${letters.expected}`);
    console.log(`passages found    : ${letters.found}`);
    console.log(`orphan parents    : ${orphans}`);
    console.log(
      args.content
        ? `content deep check: ${content.checked} file(s) re-read, ${content.unreadable} unreadable`
        : 'content deep check: skipped (pass --content to re-read eligible files)'
    );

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
