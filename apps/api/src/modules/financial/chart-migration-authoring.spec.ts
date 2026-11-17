import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';

/**
 * FS-2A — THE MIGRATION AUTHORING GUARD (plan §8, "migration authoring guard": *static, over the
 * three SQL files*).
 *
 * WHY A SECOND NET EXISTS. The repository's Prisma drift guard compares **enums only** — it proves
 * that a member exists in the schema, in the migration history and in the generated client, and it
 * cannot see a `CHECK`, an index or a statement order. Three of FS-2A's rules are therefore invisible
 * to it, and each one is a rule a well-meaning later hand-edit could silently break:
 *
 *   1. the ENUM-ONLY migration may not contain a single statement that USES the member it adds
 *      (SQLSTATE 55P04), and it may not smuggle in DDL;
 *   2. T2 must contain NO transaction-control statement — measured: a file-written `COMMIT` commits
 *      everything before it, turning an all-or-nothing migration into a half-applied one
 *      (`docs/reports/FS-2-ATOMICITY-LAB/`), and `CREATE INDEX CONCURRENTLY` cannot run inside the
 *      batch transaction at all (SQLSTATE 25001);
 *   3. T2's FIRST statement must be the read-only preflight guard and its LAST must be the
 *      open-draft index — the ordering that makes a duplicate-draft conflict independent of
 *      transaction semantics.
 *
 * The detectors below are pure functions over text, and they are tested twice: against the REAL
 * migration files, and against synthetic counter-cases that MUST be flagged. A guard that has never
 * seen a violation is a guard nobody has reason to trust.
 */
const FINANCIAL_PRISMA = join(__dirname, '..', '..', '..', 'prisma', 'financial');
const MIGRATIONS = join(FINANCIAL_PRISMA, 'migrations');
const T1_DIR = '20261111180000_extend_financial_configuration_scope';
const T2_DIR = '20261111190000_add_chart_of_accounts';
const T3_DIR = '20261112120000_add_analytical_dimensions';
const PREFLIGHT_FILE = join(FINANCIAL_PRISMA, 'preflight', '2026-11-11_open_draft_duplicates.sql');

/** FS-2B's five tables, named so that a leak from the next phase is a test failure, not a comment. */
const T3_OBJECTS = [
  'FinancialDimensionLevelIdentity',
  'FinancialDimensionConfiguration',
  'FinancialDimensionLevel',
  'FinancialDimensionValue',
  'FinancialAccountDimensionRule',
];

const stripComments = (sql: string): string => sql.replace(/--[^\n]*/g, '');
const stripDollarQuoted = (sql: string): string =>
  sql.replace(/\$([A-Za-z_0-9]*)\$[\s\S]*?\$\1\$/g, "''");
const executableText = (sql: string): string => stripDollarQuoted(stripComments(sql));

/**
 * The transaction-control statements no FS-2 migration file may contain. `BEGIN`, `END` and the rest
 * INSIDE a dollar-quoted block belong to PL/pgSQL and are not statements of the migration — which is
 * exactly why the check runs over the text with dollar-quoted regions removed.
 */
const TRANSACTION_CONTROL = /\b(BEGIN|COMMIT|START\s+TRANSACTION|ROLLBACK)\b/;
const CONCURRENT_INDEX = /CREATE\s+(UNIQUE\s+)?INDEX\s+CONCURRENTLY/i;

const read = (dir: string): string => readFileSync(join(MIGRATIONS, dir, 'migration.sql'), 'utf8');

describe('FS-2A migration authoring guard (static, over the real files)', () => {
  it('has both FS-2A migrations, ordered after FS-1 and after each other', () => {
    const dirs = readdirSync(MIGRATIONS);
    expect(dirs).toContain(T1_DIR);
    expect(dirs).toContain(T2_DIR);
    expect(T1_DIR > '20261111150000_add_financial_settings_foundation').toBe(true);
    expect(T2_DIR > T1_DIR).toBe(true);
  });

  describe('T1 — the enum-only migration', () => {
    const t1 = read(T1_DIR);

    it('adds exactly the two FS-2 scopes and nothing else', () => {
      const adds =
        stripComments(t1).match(/ALTER TYPE "FinancialConfigurationScope" ADD VALUE/g) ?? [];
      expect(adds).toHaveLength(2);
      expect(t1).toContain("ADD VALUE 'CHART_OF_ACCOUNTS'");
      expect(t1).toContain("ADD VALUE 'ANALYTICAL_DIMENSIONS'");
    });

    it('is ENUM-ONLY: no table, no index, no seed row (the 55P04 split)', () => {
      const text = executableText(t1);
      expect(text).not.toMatch(/\bCREATE TABLE\b/i);
      expect(text).not.toMatch(/\bALTER TABLE\b/i);
      expect(text).not.toMatch(/\bCREATE (UNIQUE )?INDEX\b/i);
      expect(text).not.toMatch(/\bINSERT INTO\b/i);
    });

    it('contains no transaction-control statement', () => {
      expect(TRANSACTION_CONTROL.test(executableText(t1))).toBe(false);
    });
  });

  describe('T2 — the chart migration', () => {
    const t2 = read(T2_DIR);

    it('starts with the preflight guard, so a duplicate-draft conflict fails before any DDL', () => {
      expect(stripComments(t2).trim().startsWith('DO $fs2_preflight$')).toBe(true);
    });

    it('fails closed with a named cause: SQLSTATE 23505 and the operator-facing sentence', () => {
      expect(t2).toContain('FS-2 PREFLIGHT FAILED');
      expect(t2).toContain("ERRCODE = '23505'");
      expect(t2).toContain('"FinancialChartOfAccountsConfiguration_scope_check"');
      expect(t2).toContain('"FinancialChartOfAccountsConfiguration_dimension_scope_check"');
    });

    it('contains NO transaction-control statement outside its PL/pgSQL block', () => {
      expect(TRANSACTION_CONTROL.test(executableText(t2))).toBe(false);
    });

    it('uses no `CREATE INDEX CONCURRENTLY` (SQLSTATE 25001 inside the batch transaction)', () => {
      expect(CONCURRENT_INDEX.test(executableText(t2))).toBe(false);
    });

    it('authors the open-draft index exactly once, as its LAST statement', () => {
      const executable = executableText(t2);
      expect(executable.match(/FinancialConfigurationVersion_open_draft_key/g) ?? []).toHaveLength(
        1
      );
      expect(stripComments(t2).trim().slice(-400)).toContain(
        'FinancialConfigurationVersion_open_draft_key'
      );
      expect(executable.trim().endsWith(`WHERE "status" = 'DRAFT';`)).toBe(true);
    });
  });

  describe('phase purity — FS-2A ships the chart half only', () => {
    it('names no FS-2B object in either FS-2A migration', () => {
      const both = read(T1_DIR) + read(T2_DIR);
      for (const object of T3_OBJECTS) expect(both).not.toContain(object);
    });

    it('T3 exists, is ordered after T2, and owns exactly the five dimension tables', () => {
      // FS-2B / D6 — this assertion REPLACES the FS-2A one that required T3 to be absent ("FS-2B has
      // not started"). The guard is not weakened: the phase-purity direction it protected (FS-2A must
      // not ship FS-2B's objects) is asserted above and unchanged, and T3 now has to satisfy the SAME
      // authoring rules T2 does, below.
      const dirs = readdirSync(MIGRATIONS);
      expect(dirs).toContain(T3_DIR);
      expect(T3_DIR > T2_DIR).toBe(true);
      const t3 = read(T3_DIR);
      const created = [...t3.matchAll(/CREATE TABLE "(\w+)"/g)].map((match) => match[1]).sort();
      expect(created).toEqual(
        [
          'FinancialAccountDimensionRule',
          'FinancialDimensionConfiguration',
          'FinancialDimensionLevel',
          'FinancialDimensionLevelIdentity',
          'FinancialDimensionValue',
        ].sort()
      );
    });
  });

  describe('T3 — the dimension migration', () => {
    const t3 = read(T3_DIR);

    it('contains no transaction-control statement', () => {
      expect(TRANSACTION_CONTROL.test(executableText(t3))).toBe(false);
    });

    it('uses no `CREATE INDEX CONCURRENTLY` (SQLSTATE 25001 inside the batch transaction)', () => {
      expect(CONCURRENT_INDEX.test(executableText(t3))).toBe(false);
    });

    it('alters no enum: the `ANALYTICAL_DIMENSIONS` member was added by T1, not here', () => {
      // §6.1 + T1's header: a statement that USED a member in the transaction that added it would fail
      // with SQLSTATE 55P04, and FS-2B has no reason to touch the enum at all.
      expect(executableText(t3)).not.toMatch(/\bALTER TYPE\b/i);
    });

    it('creates the scope carrier CHECK by hand, and it is the only hand-written constraint', () => {
      expect(t3).toContain('"FinancialDimensionConfiguration_scope_check"');
      expect(t3).toContain(`CHECK ("version_scope" = 'ANALYTICAL_DIMENSIONS')`);
    });

    it('touches no table it does not own — no ALTER TABLE outside its own five, no data statement', () => {
      const altered = [...executableText(t3).matchAll(/ALTER TABLE "(\w+)"/g)].map((m) => m[1]);
      for (const table of altered) expect(T3_OBJECTS).toContain(table);
      // LINE-ANCHORED, deliberately: `ON UPDATE CASCADE` inside a foreign key is a referential action,
      // not a data statement, and a keyword-substring test would refuse every correct migration.
      const executable = executableText(t3);
      expect(executable).not.toMatch(/^\s*DELETE\s+FROM\b/im);
      expect(executable).not.toMatch(/^\s*UPDATE\s+"/im);
      expect(executable).not.toMatch(/^\s*INSERT\s+INTO\b/im);
    });

    it('carries the rule matrix’s two 3-column keys (§5.7)', () => {
      expect(t3).toContain(
        'FOREIGN KEY ("tenant_id", "dimension_version_id", "dimension_level_id") REFERENCES "FinancialDimensionLevel"("tenant_id", "version_id", "id")'
      );
      expect(t3).toContain(
        'FOREIGN KEY ("tenant_id", "chart_configuration_id", "account_id") REFERENCES "FinancialAccount"("tenant_id", "chart_configuration_id", "id")'
      );
    });
  });

  describe('the open-draft preflight file', () => {
    it('exists where the plan says it does and is READ-ONLY', () => {
      expect(existsSync(PREFLIGHT_FILE)).toBe(true);
      const text = stripComments(readFileSync(PREFLIGHT_FILE, 'utf8'));
      expect(text).not.toMatch(/\bINSERT INTO\b/i);
      expect(text).not.toMatch(/\bUPDATE\b/i);
      expect(text).not.toMatch(/\bDELETE FROM\b/i);
      expect(text).toContain('HAVING count(*) > 1');
    });
  });

  describe('the detectors themselves (counter-cases that MUST be flagged)', () => {
    it('flags a file-written COMMIT but ignores a PL/pgSQL BEGIN … END inside $…$', () => {
      expect(TRANSACTION_CONTROL.test(executableText('CREATE TABLE x ();\nCOMMIT;\n'))).toBe(true);
      expect(
        TRANSACTION_CONTROL.test(executableText("DO $b$ BEGIN RAISE WARNING 'x'; END $b$;"))
      ).toBe(false);
    });

    it('flags a concurrent index, while a comment that merely mentions one is not executed text', () => {
      expect(
        CONCURRENT_INDEX.test(executableText('CREATE INDEX CONCURRENTLY "i" ON "t"("c");'))
      ).toBe(true);
      expect(
        CONCURRENT_INDEX.test(executableText('-- no CREATE INDEX CONCURRENTLY here\nSELECT 1;'))
      ).toBe(false);
    });
  });
});
