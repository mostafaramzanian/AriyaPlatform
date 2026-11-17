import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * STAGE 7 — THE POSTING-WRITER GUARD (`AC-ARCH-05`: *exactly one writer for journal rows*).
 *
 * WHY THE COUNT IS THE CONTRACT. The ledger's integrity argument does not rest on the tables: it
 * rests on the claim that ONE code path writes journal rows, that it is the path which enforces
 * balance (`INV-01`), the period gate (`DR-04`), the provenance rule (`INV-L7`) and idempotency
 * (`U-08`/`U-09`). A second writer — a "quick fix", a report that back-fills a line, a helper that
 * inserts a balancing row — would bypass every one of those rules while the schema still looked
 * correct, and nothing in the database could detect it: the row is legal. So the count is asserted
 * statically, and the assertion is a DECLARATION rather than a magic number, so the first writer an
 * honest change adds cannot land invisibly.
 *
 * WHAT "A WRITER" IS, MEASURED. A call site that calls a mutating Prisma method on one of the
 * JOURNAL-FAMILY models — the tables that constitute the ledger of record. `accounting_approval`,
 * `accounting_outbox` and the configuration tables are deliberately NOT in that family: they are
 * workflow and transport state, not the ledger, and `10` §E.3 records the sweeper and the outbox as
 * separate writers by design.
 *
 * STAGE 7 SCOPE, STATED SO THE NUMBER IS NOT A SURPRISE: this stage ships the schema, the one
 * baseline migration, the datasource declaration and the module skeleton — and NO posting engine.
 * `DECLARED_JOURNAL_WRITERS` is therefore EMPTY, and the guard asserts the measured set equals that
 * declaration in BOTH directions: a writer outside it fails, and a declared writer that no longer
 * writes files fails too. The posting engine's change adds its file here, and a reviewer sees the
 * count go 0 → 1.
 */
const API_ROOT = join(__dirname, '..', '..', '..');

/** The mutating Prisma methods. A read never appears here, which is the point. */
const MUTATORS = ['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'];

/** The journal family: the tables whose rows ARE the ledger (`14` §F§2.1). */
const JOURNAL_MODELS = [
  'accounting_journal',
  'accounting_journal_entry',
  'accounting_journal_line',
  'accounting_journal_line_dimension',
  'accounting_posting_batch',
  'accounting_posting_result',
  'accounting_reversal',
  'accounting_adjustment',
  'accounting_opening_balance_document',
  'accounting_opening_balance_line',
  'accounting_ledger_balance_projection',
];

/** The one declaration this guard compares the repository against. */
const DECLARED_JOURNAL_WRITERS: string[] = [
  'src/modules/accounting/posting/accounting-posting.repository.ts',
];

/**
 * THE DELEGATES OF THOSE TABLES — and why BOTH spellings are measured.
 *
 * MEASUREMENT CORRECTION, STAGE 8, RECORDED RATHER THAN SILENTLY PATCHED. Stage 7's detector was armed on the
 * TABLE names (`accounting_journal_entry`) and every one of its counter-cases was written in that spelling — but
 * Prisma's client never emits a table name: it emits the camel-case DELEGATE (`journalEntry`). Measured against
 * the real repository on 2026-11-14, the detector therefore reported **zero** writers while a writer could exist
 * in plain sight, and the guard passed by finding nothing. Adding the delegate spelling is what makes the
 * declaration below meaningful: the count this guard exists to display goes 0 → 1 for a real reason.
 */
const JOURNAL_DELEGATES: string[] = [
  'journal',
  'journalEntry',
  'journalLine',
  'journalLineDimension',
  'postingBatch',
  'postingResult',
  'reversal',
  'adjustment',
  'openingBalanceDocument',
  'openingBalanceLine',
  'ledgerBalanceProjection',
];

/**
 * The CODE of a source file — comments removed. A commented-out call is not a writer, and a header
 * that explains the rule with an example must not be mistaken for a violation of it. The very
 * header of this file names `create` on journal models; measuring code keeps that honest.
 */
const codeOf = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

const journalWriteCall = (model: string, mutator: string): RegExp =>
  new RegExp(`\\.\\s*${model}\\s*\\.\\s*${mutator}\\s*\\(`, 'g');

const allJournalWriteCalls =
  /\.\s*([A-Za-z][A-Za-z_]*)\s*\.\s*(create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(/g;

/** Every call site in a source text's CODE that writes a journal-family row — in EITHER spelling. */
function journalWrites(text: string): string[] {
  const found: string[] = [];
  for (const match of codeOf(text).matchAll(allJournalWriteCalls)) {
    const [, model, mutator] = match;
    if (!MUTATORS.includes(mutator)) continue;
    if (!JOURNAL_MODELS.includes(model) && !JOURNAL_DELEGATES.includes(model)) continue;
    found.push(`${model}.${mutator}`);
  }
  return found;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'generated' || entry.name === 'node_modules') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('Accounting posting-writer guard — exactly one writer for journal rows (AC-ARCH-05)', () => {
  const files = sourceFiles(join(API_ROOT, 'src'));

  it('scans a non-empty source tree (a vacuous walk would pass by finding nothing)', () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it('measures the repository against the DECLARATION, in both directions', () => {
    const measured = files
      .filter((file) => journalWrites(readFileSync(file, 'utf8')).length > 0)
      .map((file) => relative(API_ROOT, file).replace(/\\/g, '/'))
      .sort();
    expect(measured).toEqual([...DECLARED_JOURNAL_WRITERS].sort());
  });

  it('names only files that exist, so a stale declaration cannot excuse a missing writer', () => {
    for (const declared of DECLARED_JOURNAL_WRITERS) {
      const file = join(API_ROOT, declared.replace(/\//g, '\\'));
      expect({ declared, exists: statSync(file, { throwIfNoEntry: false }) !== undefined }).toEqual({
        declared,
        exists: true,
      });
    }
  });

  it('never arms the detector on a read, so the count is about writes only', () => {
    const reads = [
      '.accounting_journal_entry.findMany(',
      '.accounting_journal_entry.findUnique(',
      '.accounting_journal_entry.count(',
      '.accounting_journal_line.aggregate(',
    ];
    for (const read of reads) expect(journalWrites(read)).toEqual([]);
  });

  describe('the detector itself (counter-cases that MUST be flagged)', () => {
    it('flags every mutating method on every journal-family model', () => {
      expect(journalWrites('.accounting_journal_entry.create({ data: {} })')).toEqual([
        'accounting_journal_entry.create',
      ]);
      expect(journalWrites('.accounting_journal_line.createMany({ data: [] })')).toEqual([
        'accounting_journal_line.createMany',
      ]);
      expect(journalWrites('.accounting_journal_line.updateMany({ where: {}, data: {} })')).toEqual([
        'accounting_journal_line.updateMany',
      ]);
      expect(
        journalWrites('.accounting_reversal.upsert({ where: {}, create: {}, update: {} })')
      ).toEqual(['accounting_reversal.upsert']);
      expect(journalWrites('.accounting_journal_entry.delete({ where: {} })')).toEqual([
        'accounting_journal_entry.delete',
      ]);
    });

    it('is not armed by the workflow tables, which are not the ledger', () => {
      expect(journalWrites('.accounting_approval.create({ data: {} })')).toEqual([]);
      expect(journalWrites('.accounting_outbox.create({ data: {} })')).toEqual([]);
      expect(journalWrites('.accounting_period.update({ where: {}, data: {} })')).toEqual([]);
      expect(
        journalWrites('.accounting_currency.upsert({ where: {}, create: {}, update: {} })')
      ).toEqual([]);
    });

    it('reads the model and the method independently, so neither half can be faked', () => {
      expect(journalWrites('.accounting_journal_entry.findMany(')).toEqual([]);
      expect(journalWrites('.accounting_currency.create(')).toEqual([]);
      expect(journalWrites('accounting_journal_entry.create(')).toEqual([]);
      for (const model of [...JOURNAL_MODELS, ...JOURNAL_DELEGATES]) {
        for (const mutator of MUTATORS) {
          expect(journalWriteCall(model, mutator).test(`.${model}.${mutator}(`)).toBe(true);
        }
      }
    });

    it('is armed on the CAMEL-CASE delegate, which is the spelling Prisma actually emits (STAGE 8 correction)', () => {
      // The counter-case for the measurement correction recorded above: Stage 7's detector could not see any of
      // these, and a guard that cannot see the real spelling is a guard that reports zero for a repository full
      // of writers.
      expect(journalWrites('.journalEntry.create({ data: {} })')).toEqual(['journalEntry.create']);
      expect(journalWrites('.journalLine.createMany({ data: [] })')).toEqual(['journalLine.createMany']);
      expect(journalWrites('.postingResult.updateMany({ where: {}, data: {} })')).toEqual([
        'postingResult.updateMany',
      ]);
      expect(journalWrites('.ledgerBalanceProjection.upsert({ where: {}, create: {}, update: {} })')).toEqual([
        'ledgerBalanceProjection.upsert',
      ]);
      expect(journalWrites('.reversal.create({ data: {} })')).toEqual(['reversal.create']);
      // And a non-journal delegate with the same shape is still not a writer.
      expect(journalWrites('.outbox.create({ data: {} })')).toEqual([]);
      expect(journalWrites('.accountingPeriod.update({ where: {}, data: {} })')).toEqual([]);
    });

    it('does not count a commented-out writer, and does count the same line as code', () => {
      // A commented-out write is not a write, and a header that explains the rule with an example
      // must not read as a violation. The line below is the same text in both directions.
      const line = '.accounting_journal_entry.create({ data: {} })';
      expect(journalWrites(`// ${line}`)).toEqual([]);
      expect(journalWrites(`/* ${line} */`)).toEqual([]);
      expect(journalWrites(line)).toEqual(['accounting_journal_entry.create']);
    });
  });
});

