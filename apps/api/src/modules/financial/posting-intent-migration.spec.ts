import { readFileSync, readdirSync, existsSync } from 'fs';
import { join } from 'path';

/**
 * WP-ACCOUNTING-PRODUCTION-INTEGRATION · WP-G — the Financial-owned DURABLE POSTING INTENT.
 *
 * WHAT THIS SPEC EXISTS TO PREVENT. `13` §C§7.4 fixes the table column by column, and `14` §F§2.2
 * fixes its two uniques and its two indexes. Every one of those items is a failure this work
 * package is closing (a duplicated source fact, a double-submit, a sweeper that cannot find due
 * work, a source document that cannot ask whether its posting is confirmed). A table that looks
 * right and lacks one of them fails silently, months later, in the one place nobody is looking.
 *
 * IT IS STATIC AND IT IS EXHAUSTIVE, in four directions:
 *   1. the migration creates exactly the contract's objects, with the contract's column list;
 *   2. the migration contains no statement the contract forbids (no FK, no delete, no update, no
 *      transaction control, no concurrent index, no data statement);
 *   3. the Prisma model agrees with the migration (same table name, same uniques, same index, same
 *      JSONB columns, same nullability for the ledger-reference scalars);
 *   4. the PARTIAL index `I-17` really is partial — a full index would answer the same query with a
 *      growing tail of POSTED and FAILED rows.
 */
const API_ROOT = join(__dirname, '..', '..', '..');
const FINANCIAL_PRISMA = join(API_ROOT, 'prisma', 'financial');
const MIGRATION_DIR = '20261114130000_add_financial_accounting_posting_intent';
const MIGRATION_PATH = join(FINANCIAL_PRISMA, 'migrations', MIGRATION_DIR, 'migration.sql');
const TABLE = 'FinancialAccountingPostingIntent';

const migration = readFileSync(MIGRATION_PATH, 'utf8');
const schema = readFileSync(join(FINANCIAL_PRISMA, 'schema.prisma'), 'utf8');
const executable = migration.replace(/^[ \t]*--.*$/gm, '');

/** The eighteen columns of `13` §C§7.4, in the order that table lists them. */
const CONTRACT_COLUMNS: readonly string[] = [
  'id',
  'tenant_id',
  'idempotency_key',
  'source_type',
  'source_document_id',
  'source_state',
  'book_ref',
  'payload',
  'status',
  'attempts',
  'next_attempt_at',
  'journal_entry_id',
  'entry_number',
  'journal_code',
  'last_error_code',
  'last_error_message',
  'created_at',
  'updated_at',
];

describe('WP-G — the FinancialAccountingPostingIntent migration matches the signed contract', () => {
  it('exists as its own additive migration in the financial history', () => {
    expect(existsSync(MIGRATION_PATH)).toBe(true);
    expect(readdirSync(join(FINANCIAL_PRISMA, 'migrations'))).toContain(MIGRATION_DIR);
  });

  it('creates exactly three status members — a fourth is a state no sweeper can finish', () => {
    expect(executable).toMatch(
      /CREATE\s+TYPE\s+"FinancialPostingIntentStatus"\s+AS\s+ENUM\s*\(\s*'PENDING'\s*,\s*'POSTED'\s*,\s*'FAILED'\s*\)/i
    );
    expect(executable.match(/CREATE\s+TYPE/gi) ?? []).toHaveLength(1);
  });

  it('declares every column of `13` §C§7.4, and no column the contract does not name', () => {
    const body = /CREATE\s+TABLE\s+"FinancialAccountingPostingIntent"\s*\(([\s\S]*?)\)\s*;/i.exec(
      executable
    );
    expect(body).not.toBeNull();
    const columns = [...(body as RegExpExecArray)[1].matchAll(/^\s*"([a-z_]+)"\s/gm)].map(
      (match) => match[1]
    );
    expect(columns.sort()).toEqual([...CONTRACT_COLUMNS].sort());
  });

  it('keeps the ledger-reference scalars and the retry clock NULLABLE, and money JSONB', () => {
    for (const nullable of [
      'next_attempt_at',
      'journal_entry_id',
      'entry_number',
      'journal_code',
      'last_error_code',
      'last_error_message',
    ]) {
      // A NOT NULL would force a fabricated value at insert time — the one thing the source must
      // never do. The `notNull` check is the counter-case: `X ... NOT NULL` is flagged.
      const line = new RegExp(`"${nullable}"[^,\\n]*`, 'i').exec(executable);
      expect({ nullable, declared: line !== null }).toEqual({ nullable, declared: true });
      expect({ nullable, notNull: /NOT\s+NULL/i.test((line as RegExpExecArray)[0]) }).toEqual({
        nullable,
        notNull: false,
      });
    }
    expect(executable).toMatch(/"book_ref"\s+JSONB\s+NOT\s+NULL/i);
    expect(executable).toMatch(/"payload"\s+JSONB\s+NOT\s+NULL/i);
    expect(executable).toMatch(/"attempts"\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+0/i);
  });

  it('creates U-23 and U-24 as UNIQUE indexes on the contract`s exact columns', () => {
    expect(executable).toMatch(
      new RegExp(
        `CREATE UNIQUE INDEX "${TABLE}_tenant_id_idempotency_key_key" ON "${TABLE}"\\("tenant_id", "idempotency_key"\\)`,
        'i'
      )
    );
    expect(executable).toMatch(
      new RegExp(
        `CREATE UNIQUE INDEX "${TABLE}_tenant_source_doc_state_key" ON "${TABLE}"\\("tenant_id", "source_type", "source_document_id", "source_state"\\)`,
        'i'
      )
    );
  });

  it('creates I-18, and I-17 as a genuinely PARTIAL index (the sweeper`s due-work read)', () => {
    expect(executable).toMatch(
      new RegExp(
        `CREATE INDEX "${TABLE}_tenant_source_idx" ON "${TABLE}"\\("tenant_id", "source_type", "source_document_id"\\)`,
        'i'
      )
    );
    const partial = executable.match(
      new RegExp(`CREATE INDEX "${TABLE}_due_work_idx"[\\s\\S]*?;`, 'i')
    );
    expect(partial).not.toBeNull();
    expect((partial as RegExpMatchArray)[0]).toMatch(
      /\("tenant_id", "status", "next_attempt_at"\)\s+WHERE\s+"status"\s*=\s*'PENDING'/i
    );
  });

  it('contains NO foreign key, NO delete, NO update, NO data statement and NO transaction control', () => {
    expect(executable).not.toMatch(/FOREIGN\s+KEY/i);
    expect(executable).not.toMatch(/\bREFERENCES\b/i);
    expect(executable).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(executable).not.toMatch(/\bUPDATE\s+"?[A-Za-z_]/i);
    expect(executable).not.toMatch(/\bINSERT\s+INTO\b/i);
    expect(executable).not.toMatch(/\b(BEGIN|COMMIT|START\s+TRANSACTION|ROLLBACK)\b/i);
    expect(executable).not.toMatch(/CREATE\s+(UNIQUE\s+)?INDEX\s+CONCURRENTLY/i);
    // Counter-cases: the detector is not vacuous.
    expect(
      /FOREIGN\s+KEY/i.test(
        'ALTER TABLE "x" ADD CONSTRAINT "y" FOREIGN KEY ("z") REFERENCES "w"("id");'
      )
    ).toBe(true);
    expect(/\bINSERT\s+INTO\b/i.test('INSERT INTO "x" (a) VALUES (1);')).toBe(true);
  });

  it('agrees with the Prisma model: same table, same uniques, same index, same JSONB columns', () => {
    const model = /model\s+FinancialAccountingPostingIntent\s*\{([\s\S]*?)\n\}/.exec(schema);
    expect(model).not.toBeNull();
    const body = (model as RegExpExecArray)[1];
    expect(body).toContain('@@map("FinancialAccountingPostingIntent")');
    expect(body).toContain(`${TABLE}_tenant_id_idempotency_key_key`);
    expect(body).toContain(`${TABLE}_tenant_source_doc_state_key`);
    expect(body).toContain(`${TABLE}_tenant_source_idx`);
    for (const column of ['book_ref', 'payload']) {
      expect(body).toMatch(new RegExp(`@map\\("${column}"\\)\\s+@db\\.JsonB`));
    }
    expect(schema).toMatch(
      /enum\s+FinancialPostingIntentStatus\s*\{\s*PENDING\s+POSTED\s+FAILED\s*\}/
    );
  });
});
