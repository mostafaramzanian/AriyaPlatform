import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';

/**
 * ADR-0007 `Â§PÂ§17-A` â€” THE AUTHORING GUARD FOR THE BOOK AXIS AND THE FOUR RULE TABLES.
 *
 * WHY THIS FILE EXISTS. `chart-migration-authoring.spec.ts` established the pattern for FS-2A: the
 * claims a migration file makes are checked by a spec over the REAL file, so that "this migration is
 * enum-only" or "this migration contains no transaction control" is a failing test rather than a
 * sentence in a comment. The two `Â§PÂ§17-A` files make claims of exactly that kind â€” and one of them is
 * the reason there are two files at all â€” so they get the same treatment.
 *
 * WHAT IT CANNOT DO: it is static. It reads SQL. It does not apply it, and it is therefore NOT evidence
 * that the migration works â€” that evidence is the disposable lab under `docs/reports/P17-A-LAB/`. This
 * spec proves the FILES say what the design says; the lab proves PostgreSQL agrees.
 */

// FOUR levels up, not three: this spec lives in `modules/financial/policy/`, one directory deeper than
// `chart-migration-authoring.spec.ts`, which is the file this one copies. Getting that wrong is a real
// failure mode rather than a detail â€” the first run of this spec failed with ENOENT naming
// `src/prisma/financial/migrations/...`, which is exactly the kind of mistake a static guard must not
// make quietly.
const FINANCIAL_PRISMA = join(__dirname, '..', '..', '..', '..', 'prisma', 'financial');
const MIGRATIONS = join(FINANCIAL_PRISMA, 'migrations');
const SCHEMA = join(FINANCIAL_PRISMA, 'schema.prisma');

/** The 55P04 pair, in the order they must run: the member first, its first use one file later. */
const ENUM_DIR = '20261115120000_add_accounting_rules_scope';
const TABLES_DIR = '20261115120100_add_book_axis_and_accounting_rule_tables';

/**
 * `§P§17-E` — the approval surface. A DELIBERATELY DIFFERENT SHAPE from A/B/C, and the difference is the
 * design: A and C are enum-only, B creates tables, and E ALTERs one existing table to add two columns and
 * two `CHECK` constraints while touching nothing else. It is the first `§P§17` migration that may NAME
 * `APPROVED` as a value, because it is a separate transaction from the one that added the member.
 */
const APPROVAL_DIR = '20261117120000_add_version_approval_surface';
/** FL-015 / Migration F — the journal register binding becomes Book-only. */
const BOOK_JOURNAL_DIR = '20261118120000_book_only_journal_binding';

/** The four tables `Â§PÂ§17-A` creates, and NOT one more â€” a fifth would be an unratified addition. */
const RULE_TABLES = [
  'FinancialAccountingRuleConfiguration',
  'FinancialEventAccountMapping',
  'FinancialEventAccountMappingLine',
  'FinancialEventAccountMappingDimension',
].sort();

const stripComments = (sql: string): string => sql.replace(/--[^\n]*/g, '');
const stripDollarQuoted = (sql: string): string =>
  sql.replace(/\$([A-Za-z_0-9]*)\$[\s\S]*?\$\1\$/g, "''");
const executableText = (sql: string): string => stripDollarQuoted(stripComments(sql));

const read = (dir: string): string => readFileSync(join(MIGRATIONS, dir, 'migration.sql'), 'utf8');
const exists = (dir: string): boolean => existsSync(join(MIGRATIONS, dir, 'migration.sql'));

const TRANSACTION_CONTROL = /\b(BEGIN|COMMIT|START\s+TRANSACTION|ROLLBACK)\b/;
const CONCURRENT_INDEX = /CREATE\s+(UNIQUE\s+)?INDEX\s+CONCURRENTLY/i;

/** The body of one `CREATE TABLE "Name" ( ... );` statement, or `null` when it is not there. */
function tableBody(sql: string, table: string): string | null {
  const start = sql.indexOf(`CREATE TABLE "${table}"`);
  if (start < 0) return null;
  const end = sql.indexOf(');', start);
  return end < 0 ? null : sql.slice(start, end + 2);
}

/** The body of a `enum Name { ... }` declaration in `schema.prisma`, comments and all. */
function enumBody(schema: string, name: string): string {
  const start = schema.indexOf(`enum ${name} {`);
  if (start < 0) return '';
  const end = schema.indexOf('}', start);
  return end < 0 ? '' : schema.slice(start, end);
}

describe('Â§PÂ§17-A migration authoring guard (static, over the real files)', () => {
  it('has both migrations, and their order is A then B', () => {
    expect(exists(ENUM_DIR)).toBe(true);
    expect(exists(TABLES_DIR)).toBe(true);
    const dirs = readdirSync(MIGRATIONS);
    expect(dirs).toContain(ENUM_DIR);
    expect(dirs).toContain(TABLES_DIR);
    expect(TABLES_DIR > ENUM_DIR).toBe(true);
    // Both sort after every migration they depend on: the version table (FS-1) and FS-2A/FS-2B's keys.
    expect(ENUM_DIR > '20261114130000_add_financial_accounting_posting_intent').toBe(true);
  });

  describe('A â€” the enum-only migration (the 55P04 split)', () => {
    const a = read(ENUM_DIR);

    it('adds exactly the ACCOUNTING_RULES member and nothing else', () => {
      const adds =
        stripComments(a).match(/ALTER TYPE "FinancialConfigurationScope" ADD VALUE/g) ?? [];
      expect(adds).toHaveLength(1);
      expect(a).toContain("ADD VALUE 'ACCOUNTING_RULES'");
    });

    it('is ENUM-ONLY: no table, no index, no row, and the member appears only in the ADD VALUE', () => {
      const text = executableText(a);
      expect(text).not.toMatch(/\bCREATE TABLE\b/i);
      expect(text).not.toMatch(/\bALTER TABLE\b/i);
      expect(text).not.toMatch(/\bCREATE (UNIQUE )?INDEX\b/i);
      expect(text).not.toMatch(/\bINSERT INTO\b/i);
      expect(text).not.toMatch(/\bDELETE\s+FROM\b/i);
      expect(text).not.toMatch(/\bUPDATE\s+"?\w+"?\s+SET\b/i);
      /**
       * THE MEMBER IS NAMED ONCE, AND ONLY BY THE STATEMENT THAT ADDS IT. The 55P04 rule forbids USING
       * `ACCOUNTING_RULES` in the transaction that adds it, so an occurrence count of exactly one â€” the
       * `ADD VALUE` itself â€” is the checkable form of "this file does not use it". An earlier version of
       * this assertion simply forbade the string and failed against the correct file: the `ADD VALUE`
       * statement necessarily contains it.
       */
      expect([...text.matchAll(/'ACCOUNTING_RULES'/g)]).toHaveLength(1);
      expect(text).toContain(
        'ALTER TYPE "FinancialConfigurationScope" ADD VALUE \'ACCOUNTING_RULES\''
      );
    });

    it('contains no transaction-control statement and no CONCURRENTLY index', () => {
      expect(TRANSACTION_CONTROL.test(executableText(a))).toBe(false);
      expect(CONCURRENT_INDEX.test(executableText(a))).toBe(false);
    });
  });

  describe('B â€” the Book axis and the four rule tables', () => {
    const b = read(TABLES_DIR);

    it('starts with the preflight guard, so its prerequisites are checked before any DDL', () => {
      /**
       * READ AT THE RIGHT LAYER. `executableText` COLLAPSES dollar-quoted blocks â€” that is exactly what
       * makes the "no transaction control" check work, since PL/pgSQL's own `BEGIN`/`END` live inside
       * one. So the guard's tag is invisible there and the assertion must run over comment-stripped text
       * with the block INTACT. The first version of this test asserted the wrong tag and the second read
       * the wrong layer; both failed against a correct file, which is the useful part of this comment.
       */
      expect(stripComments(b).trim().startsWith('DO $p17_preflight$')).toBe(true);
      // And the guard really is the first STATEMENT: comments removed, it precedes every DDL statement.
      const executable = stripComments(b);
      expect(executable.indexOf('DO $p17_preflight$')).toBeLessThan(
        executable.indexOf('ALTER TABLE "FinancialConfigurationVersion"')
      );
      expect(executable.indexOf('DO $p17_preflight$')).toBeLessThan(
        executable.indexOf('CREATE TABLE "FinancialAccountingRuleConfiguration"')
      );
    });

    it('creates exactly the four tables, and no others', () => {
      const created = [...stripComments(b).matchAll(/CREATE TABLE "(\w+)"/g)]
        .map((match) => match[1])
        .sort();
      expect(created).toEqual(RULE_TABLES);
    });

    it('AMENDMENT A2: none of the four tables carries a Book column', () => {
      for (const table of RULE_TABLES) {
        const body = tableBody(stripComments(b), table);
        expect(body).not.toBeNull();
        expect(body).not.toContain('book_legal_entity_id');
        expect(body).not.toContain('book_framework');
      }
    });

    it('adds the Book axis to the version table as three additive columns', () => {
      const text = stripComments(b);
      expect(text).toContain('ADD COLUMN "book_legal_entity_id" UUID');
      expect(text).toContain('ADD COLUMN "book_framework" VARCHAR(64)');
      expect(text).toContain('ADD COLUMN "return_to_tenant_from" DATE');
    });

    it('recreates the three version keys book-aware, with NULLS NOT DISTINCT', () => {
      const text = stripComments(b);
      expect([...text.matchAll(/NULLS NOT DISTINCT/g)]).toHaveLength(3);
      for (const name of [
        'FinancialConfigurationVersion_tenantId_scope_versionNumber_key',
        'FinancialConfigurationVersion_in_force_key',
        'FinancialConfigurationVersion_open_draft_key',
      ]) {
        expect(text).toContain(`DROP INDEX "${name}"`);
      }
      expect(text).toContain('"FinancialConfigurationVersion_versionNumber_book_key"');
    });

    it('keeps the three-column strengthening of the dimension-value reference', () => {
      const text = stripComments(b);
      expect(text).toContain('"FinancialEventAccMappingDim_value_fkey"');
      expect(text).toContain('FOREIGN KEY ("tenant_id", "level_identity_id", "value_id")');
      expect(text).toContain(
        'REFERENCES "FinancialDimensionValue"("tenant_id", "level_identity_id", "id")'
      );
    });

    it('contains no transaction control, no CONCURRENTLY index, and no data statement', () => {
      const text = executableText(b);
      expect(TRANSACTION_CONTROL.test(text)).toBe(false);
      expect(CONCURRENT_INDEX.test(text)).toBe(false);
      expect(text).not.toMatch(/\bINSERT INTO\b/i);
      // `ON DELETE CASCADE` is a FOREIGN KEY clause and must NOT be read as a data statement â€” which is
      // what `\bDELETE\b` did: it failed against the correct file. The patterns below name the statements.
      expect(text).not.toMatch(/\bDELETE\s+FROM\b/i);
      expect(text).not.toMatch(/\bUPDATE\s+"?\w+"?\s+SET\b/i);
    });
  });

  describe('the schema must not lag the migration (the drift this repository already suffered)', () => {
    const schema = readFileSync(SCHEMA, 'utf8');

    it('declares ACCOUNTING_RULES inside the scope enum, not merely in a comment', () => {
      const body = enumBody(schema, 'FinancialConfigurationScope');
      expect(body).not.toBe('');
      const members = body
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '' && !line.startsWith('///') && !line.startsWith('enum'))
        .filter((line) => line !== '}');
      expect(members).toContain('ACCOUNTING_RULES');
      expect(members).toEqual(
        expect.arrayContaining([
          'ENTITY_SETTINGS',
          'FISCAL_CALENDAR',
          'CHART_OF_ACCOUNTS',
          'ANALYTICAL_DIMENSIONS',
          'ACCOUNTING_RULES',
        ])
      );
    });

    it('declares the four rule tables and the Book axis so the client can represent them', () => {
      for (const table of RULE_TABLES) {
        expect(schema).toContain(`model ${table} {`);
      }
      expect(schema).toContain('bookLegalEntityId');
      expect(schema).toContain('bookFramework');
      expect(schema).toContain('returnToTenantFrom');
    });
  });
});

/**
 * Â§PÂ§17-C â€” THE SAME GUARD, FOR THE LIFECYCLE MIGRATION.
 *
 * Migration C adds `APPROVED` to `FinancialConfigurationVersionStatus` and, like Migration A, it is
 * enum-only for a measured reason: PostgreSQL refuses to USE a value that `ALTER TYPE ... ADD VALUE`
 * added in the same transaction (SQLSTATE 55P04), and Prisma Migrate applies one file as one
 * transaction. The claims below are therefore the same claims A makes, checked against the REAL file:
 * one statement, nothing else, the member named only by the statement that adds it, and the schema
 * declaring the same five members in the same order.
 */
const LIFECYCLE_DIR = '20261116120000_add_approved_version_status';

describe('Â§PÂ§17-C migration authoring guard (static, over the real file)', () => {
  const c = read(LIFECYCLE_DIR);
  /**
   * The schema's TEXT, read here rather than shared with the block above: `schema` there is scoped to a
   * nested `describe`, and reaching into it from a top-level block is the kind of implicit coupling that
   * fails only when somebody reorders the file.
   */
  const schema = readFileSync(SCHEMA, 'utf8');

  it('exists, and sorts after every migration it depends on', () => {
    expect(exists(LIFECYCLE_DIR)).toBe(true);
    const dirs = readdirSync(MIGRATIONS);
    expect(dirs).toContain(LIFECYCLE_DIR);
    // After the enum it extends, after both Â§PÂ§17-A files, and last of all â€” a later position would
    // change which state a fresh database can hold when the API starts.
    expect(LIFECYCLE_DIR > ENUM_DIR).toBe(true);
    expect(LIFECYCLE_DIR > TABLES_DIR).toBe(true);
    // It is no longer the last migration in the folder: `§P§17-E` follows it, and the assertion that
    // "the newest one is this one" moved to that block. What stays true here is its position RELATIVE to
    // the migrations it depends on, which is the claim the `AFTER 'VALIDATED'` anchor actually needs.
    expect(
      [...dirs]
        .sort()
        .filter((d) => d.startsWith('2026'))
        .pop()
    ).toBe(BOOK_JOURNAL_DIR);
  });

  it('is ENUM-ONLY: no table, no index, no row, and no destructive statement', () => {
    const text = executableText(c);
    expect(text).not.toMatch(/\bCREATE TABLE\b/i);
    expect(text).not.toMatch(/\bALTER TABLE\b/i);
    expect(text).not.toMatch(/\bCREATE (UNIQUE )?INDEX\b/i);
    expect(text).not.toMatch(/\bINSERT INTO\b/i);
    expect(text).not.toMatch(/\bUPDATE\s+"?\w+"?\s+SET\b/i);
    // "no data deletion or destructive rewrite": named explicitly, because these are the statements
    // whose absence is the claim.
    expect(text).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(text).not.toMatch(/\bDROP\s+(TABLE|TYPE|INDEX|CONSTRAINT|COLUMN)\b/i);
    expect(text).not.toMatch(/\bTRUNCATE\b/i);
    // The four Â§PÂ§17-A tables are not touched at all.
    for (const table of RULE_TABLES) {
      expect(text).not.toContain(table);
    }
  });

  it('adds exactly one member, positioned AFTER VALIDATED rather than appended', () => {
    const adds =
      stripComments(c).match(/ALTER TYPE "FinancialConfigurationVersionStatus" ADD VALUE/g) ?? [];
    expect(adds).toHaveLength(1);
    /**
     * POSITION IS THE CLAIM, so it is asserted as position. PostgreSQL's physical enum order is what
     * `<`, `>` and `ORDER BY` compare on, and the lifecycle runs VALIDATED -> APPROVED -> PUBLISHED;
     * a plain `ADD VALUE 'APPROVED';` would store the right set in an order where an appended member
     * sorts LAST, after ARCHIVED.
     */
    expect(c).toContain(
      "ALTER TYPE \"FinancialConfigurationVersionStatus\" ADD VALUE 'APPROVED' AFTER 'VALIDATED';"
    );
    expect(executableText(c)).not.toMatch(/ADD VALUE 'APPROVED'\s*;/);
  });

  it('USES the new member nowhere: it is named once executably, and only by its own ADD VALUE', () => {
    // The 55P04 rule in checkable form, exactly as Migration A's guard states it. The preflight
    // mentions the label inside a dollar-quoted block, which `executableText` collapses â€” so a count
    // of one over the executable text means the ADD VALUE is the only statement that names it.
    const text = executableText(c);
    expect([...text.matchAll(/'APPROVED'/g)]).toHaveLength(1);
    // ...and the raw file names it twice, the second being the read-only preflight that compares
    // catalog NAMES (`pg_enum.enumlabel`), never a value of the enum type.
    expect([...c.matchAll(/'APPROVED'/g)].length).toBeGreaterThan(1);
    expect(c).toContain("e.enumlabel = 'APPROVED'");
  });

  it('is guarded by a preflight that runs FIRST and refuses an unexpected value set', () => {
    /**
     * READ AT THE RIGHT LAYER — the lesson Migration B's guard records one `describe` above.
     * `executableText` COLLAPSES dollar-quoted blocks (which is what makes the "no transaction control"
     * check work, since PL/pgSQL's own `BEGIN`/`END` live inside one), so the guard's TAG is invisible
     * there and "the guard comes first" has to be asserted over comment-stripped text with the block
     * INTACT. Writing it the other way failed against a correct file — the same mistake, made twice, in
     * the file that documents it.
     */
    const guarded = stripComments(c);
    expect(guarded.trim().startsWith('DO $p17c_preflight$')).toBe(true);
    expect(guarded.indexOf('DO $p17c_preflight$')).toBeLessThan(
      guarded.indexOf('ALTER TYPE "FinancialConfigurationVersionStatus"')
    );
    // It refuses a missing predecessor, a re-run, and â€” the point of the third condition â€” an
    // enum whose member set is not exactly the four the `AFTER 'VALIDATED'` anchor depends on.
    expect(c).toContain(
      "RAISE EXCEPTION 'P17-C preflight: type FinancialConfigurationVersionStatus does not exist;"
    );
    expect(c).toContain('this migration is already applied.');
    expect(c).toContain(
      "IS DISTINCT FROM ARRAY['DRAFT', 'VALIDATED', 'PUBLISHED', 'ARCHIVED']::text[]"
    );
  });

  it('contains no transaction-control statement and no CONCURRENTLY index', () => {
    expect(TRANSACTION_CONTROL.test(executableText(c))).toBe(false);
    expect(CONCURRENT_INDEX.test(executableText(c))).toBe(false);
  });

  it('declares the same five members, in the same order, in schema.prisma', () => {
    const values = enumBody(schema, 'FinancialConfigurationVersionStatus')
      .replace(/\/\/\/[^\n]*/g, '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && line !== 'enum FinancialConfigurationVersionStatus {');
    expect(values).toEqual(['DRAFT', 'VALIDATED', 'APPROVED', 'PUBLISHED', 'ARCHIVED']);
    /**
     * PROVENANCE, ASSERTED RATHER THAN INFERRED: the schema says which migration added the member.
     * Read from the text BEFORE the enum, because that is where a Prisma doc comment lives — the first
     * version of this assertion searched the enum BODY and could not have passed for any file, however
     * correct. The window is bounded so the claim stays about this enum's own comment rather than about
     * any line anywhere in a 2000-line schema.
     */
    const beforeEnum = schema.slice(
      0,
      schema.indexOf('enum FinancialConfigurationVersionStatus {')
    );
    expect(beforeEnum.slice(-3000)).toContain(LIFECYCLE_DIR);
  });
});

/**
 * `§P§17-E` — THE APPROVAL SURFACE GUARD.
 *
 * WHAT IS DIFFERENT ABOUT THIS BLOCK: the three above check that a migration does NOT do something
 * (create a table, use a member, touch the rules). This one checks that it DOES — that two columns arrive,
 * that two named constraints arrive, and that the four-eyes rule is expressed in the database rather than
 * in a comment about the service. The absence claims are still here, because E is the first `§P§17`
 * migration that alters an existing table, and an `ALTER` is where a destructive statement would hide.
 */
describe('§P§17-E migration authoring guard (static, over the real file)', () => {
  const e = read(APPROVAL_DIR);
  const text = executableText(e);
  const schema = readFileSync(SCHEMA, 'utf8');

  it('exists, sorts after the three migrations it depends on, and only Migration F follows it', () => {
    expect(exists(APPROVAL_DIR)).toBe(true);
    expect(APPROVAL_DIR > TABLES_DIR).toBe(true);
    expect(APPROVAL_DIR > LIFECYCLE_DIR).toBe(true);
    const ordered = [...readdirSync(MIGRATIONS)].sort().filter((d) => d.startsWith('2026'));
    expect(ordered.slice(-2)).toEqual([APPROVAL_DIR, BOOK_JOURNAL_DIR]);
  });

  it('is ADDITIVE: no destructive statement, no data statement, no new table, no new index', () => {
    expect(text).not.toMatch(/\bDROP\s+(TABLE|TYPE|INDEX|CONSTRAINT|COLUMN)\b/i);
    expect(text).not.toMatch(/\bCREATE TABLE\b/i);
    expect(text).not.toMatch(/\bCREATE (UNIQUE )?INDEX\b/i);
    expect(text).not.toMatch(/\bINSERT INTO\b/i);
    expect(text).not.toMatch(/\bUPDATE\s+"?\w+"?\s+SET\b/i);
    expect(text).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(text).not.toMatch(/\bTRUNCATE\b/i);
    // The four `§P§17-A` tables are not named at all: an approval surface that altered them would be
    // changing the rule payloads, which is a different change with a different lab.
    for (const table of RULE_TABLES) {
      expect(text).not.toContain(table);
    }
  });

  it('adds exactly two columns, in one ALTER TABLE, and both are nullable', () => {
    const alters = [...text.matchAll(/ALTER TABLE "(\w+)"/g)].map((m) => m[1]);
    // Three ALTER TABLE statements, every one of them on the version table: one for the columns and one
    // per constraint. A fourth, or a different table, would be an unratified edit.
    expect(alters).toHaveLength(3);
    expect(new Set(alters)).toEqual(new Set(['FinancialConfigurationVersion']));
    expect([...stripComments(e).matchAll(/ADD COLUMN/g)]).toHaveLength(2);
    expect(e).toContain('ADD COLUMN "approved_at" TIMESTAMPTZ(6)');
    expect(e).toContain('ADD COLUMN "approved_by_user_id" TEXT');
    /**
     * NULLABLE IS THE CLAIM, and it is asserted as absence: every existing row must read as unapproved, so
     * neither column may be `NOT NULL` and neither may carry a `DEFAULT`. A defaulted approval time would
     * manufacture evidence — the exact failure mode `APPROVER_SURFACE_ABSENT` was recorded for.
     */
    /**
     * The absence is asserted on the COLUMN DEFINITIONS, not on the whole file: the evidence `CHECK`
     * legitimately contains `IS NOT NULL` — that is the very thing that makes an APPROVED row carry both
     * facts — so a file-wide search would confuse a predicate OVER the column with the column's own
     * nullability.
     */
    const columnClauses = [...text.matchAll(/ADD COLUMN\s+"\w+"\s+[^,;]+/g)].map((m) =>
      m[0].replace(/\s+/g, ' ').trim()
    );
    expect(columnClauses).toEqual([
      'ADD COLUMN "approved_at" TIMESTAMPTZ(6)',
      'ADD COLUMN "approved_by_user_id" TEXT',
    ]);
    for (const clause of columnClauses) {
      expect(clause).not.toMatch(/NOT NULL/i);
      expect(clause).not.toMatch(/\bDEFAULT\b/i);
    }
    expect(text).not.toMatch(/approved_at\s+TIMESTAMPTZ\(6\)\s+NOT NULL/i);
    expect(text).not.toMatch(/approved_by_user_id\s+TEXT\s+NOT NULL/i);
  });

  it('adds exactly two CHECK constraints, under the names the schema comment claims', () => {
    expect([...text.matchAll(/ADD CONSTRAINT "(\w+)"/g)].map((m) => m[1])).toEqual([
      'FinancialConfigurationVersion_approved_evidence_check',
      'FinancialConfigurationVersion_approved_four_eyes_check',
    ]);
    expect(e).toContain(
      "CHECK (status <> 'APPROVED' OR (approved_at IS NOT NULL AND approved_by_user_id IS NOT NULL))"
    );
    expect(e).toContain(
      'CHECK (approved_by_user_id IS NULL OR created_by_user_id IS NULL OR approved_by_user_id <> created_by_user_id)'
    );
    // No `NOT VALID`: a constraint added without validating existing rows would not prove the precondition
    // the preflight proves, and the two must not be substituted for each other.
    expect(text).not.toMatch(/NOT VALID/i);
  });

  it('makes four-eyes a DATABASE fact, and writes the comparison NULL-safe', () => {
    /**
     * Anchored on the DDL, not on the first mention of the name: the name occurs in the file's own comment
     * header first, and slicing from THAT would inspect prose about the constraint instead of the constraint.
     */
    const at = text.indexOf(
      'ADD CONSTRAINT "FinancialConfigurationVersion_approved_four_eyes_check"'
    );
    expect(at).toBeGreaterThan(-1);
    const constraint = text.slice(at, at + 400);
    expect(constraint).toContain('approved_by_user_id IS NULL OR created_by_user_id IS NULL');
    expect(constraint).toContain('<> created_by_user_id');
    /**
     * WHY THE EXPLICIT NULLS AND NOT A BARE `<>`. A bare comparison would ALSO pass for every row whose
     * approver is `NULL` — a `CHECK` that evaluates to `NULL` is not a violation — but it would pass by
     * accident of three-valued logic and would read as a rule about rows that carry both actors, when the
     * rows it governs are the ones that carry neither. The explicit form states which rows are out of
     * scope, and it keeps meaning the same thing if a later tightening makes the columns `NOT NULL`.
     */
  });

  it('USES the APPROVED label as a VALUE — legal here precisely because this is a separate migration', () => {
    /**
     * THE CONTRAST WITH C IS THE POINT. C's guard asserts `APPROVED` is used nowhere (SQLSTATE 55P04); this
     * file must use it, because a `CHECK` describing the approved state is a statement about a value of the
     * enum type. Both guards are correct, and the difference between them is the transaction.
     */
    expect(text).toContain("'APPROVED'");
    expect(text).not.toMatch(/ADD VALUE/i);
    // The preflight compares catalog NAMES (`pg_enum.enumlabel`), never a value of the type — the same
    // read-only form Migration C's preflight uses.
    expect(e).toContain("e.enumlabel = 'APPROVED'");
  });

  it('is guarded by a preflight that runs FIRST and refuses each unmet precondition by name', () => {
    const guarded = stripComments(e);
    expect(guarded.trim().startsWith('DO $p17e_preflight$')).toBe(true);
    expect(guarded.indexOf('DO $p17e_preflight$')).toBeLessThan(
      guarded.indexOf('ALTER TABLE "FinancialConfigurationVersion"')
    );
    // (a) the settings foundation, (b) Migration C's member, (c) a re-run, (d) the creator column the
    // four-eyes comparison needs, (e) an APPROVED row that has no evidence to validate against.
    expect(e).toContain('has not been applied.');
    expect(e).toContain('this migration is already applied.');
    expect(e).toContain('so the four-eyes constraint could not be evaluated');
    expect(e).toContain('row(s) are in APPROVED with no approval evidence');
  });

  /**
   * THE TWO ASSERTIONS BELOW EXIST BECAUSE THE LAB FOUND A DEFECT THE REST OF THIS BLOCK MISSED, and the
   * miss is worth recording: the first version of the file above was written in several pieces, and one
   * piece landed INSIDE the `DO` block — the three `ALTER TABLE` statements and the section comments were
   * spliced between the guard's `SELECT count(*)` and its closing tag. Every assertion that existed then
   * still passed: the file started with `DO $p17e_preflight$`, the guard appeared before the first
   * `ALTER TABLE`, and all five refusal sentences were present. What was broken was the STRUCTURE, and
   * `executableText` — which strips dollar-quoted blocks — quietly reduced the DDL to nothing rather than
   * failing loudly. PostgreSQL was less forgiving: `psql` refused the file with `syntax error at or near
   * "ALTER"`. So the guard now checks the shape of the guard, not only the order of its keywords.
   */
  it('keeps the preflight a GUARD: the block is CLOSED before the first ALTER, and holds no DDL', () => {
    const guarded = stripComments(e);
    const open = guarded.indexOf('DO $p17e_preflight$');
    const close = guarded.indexOf('$p17e_preflight$;', open);
    expect(open).toBeGreaterThanOrEqual(0);
    expect(close).toBeGreaterThan(open);
    const body = guarded.slice(open, close);
    expect(body).not.toMatch(/ALTER TABLE/i);
    expect(body).not.toMatch(/ADD COLUMN|ADD CONSTRAINT/i);
    // The tag opens once and closes once. A spliced file carries a stray tag, and `executableText` would
    // then swallow the DDL instead of reporting it.
    expect([...e.matchAll(/\$p17e_preflight\$/g)]).toHaveLength(2);
    // Which means the three statements really are OUTSIDE the guard, where PostgreSQL can run them.
    expect([...executableText(e).matchAll(/ALTER TABLE/g)]).toHaveLength(3);
  });

  it('does not read the columns it is about to add, because they do not exist when it runs', () => {
    const guarded = stripComments(e);
    const open = guarded.indexOf('DO $p17e_preflight$');
    const close = guarded.indexOf('$p17e_preflight$;', open);
    const body = guarded.slice(open, close);
    /**
     * A PL/pgSQL body that mentions `approved_at` cannot be planned on a database where that column is
     * about to be created by the same file — the preflight would fail with "column does not exist" and
     * take its own five diagnoses down with it. The correct predicate is stated over the STATUS alone,
     * which is TIGHTER than it looks: at guard time no row can carry evidence, so "in APPROVED" and "in
     * APPROVED with no evidence" are the same set.
     */
    /**
     * The names DO occur inside the guard, and must: condition (c) asks the catalogue whether either column
     * exists yet, which is the only way to diagnose a re-run instead of failing on a duplicate column. What
     * may not occur is a REFERENCE to them as columns of the table — so the string literals are removed
     * first, and what remains must be free of the names.
     */
    const withoutLiterals = body.replace(/'[^']*'/g, "''");
    expect(withoutLiterals).not.toContain('approved_at');
    expect(withoutLiterals).not.toContain('approved_by_user_id');
    // ...and the one place they are named is the catalogue probe, as literals rather than as identifiers.
    expect(body).toContain("column_name IN ('approved_at', 'approved_by_user_id')");
    expect(body).toContain("WHERE status = 'APPROVED'");
    const predicate = body.indexOf("WHERE status = 'APPROVED'");
    /**
     * The count runs BEFORE the refusal it justifies. Searching FORWARD from the predicate is what makes
     * this a claim about clause (e)'s own `RAISE EXCEPTION` — clause (a) raises much earlier in the block,
     * and its refusal is about the table rather than about this row count.
     */
    expect(body.indexOf('RAISE EXCEPTION', predicate)).toBeGreaterThan(predicate);
    expect(body.slice(predicate)).toContain('IF offenders > 0 THEN');
  });

  it('contains no transaction-control statement and no CONCURRENTLY index', () => {
    expect(TRANSACTION_CONTROL.test(text)).toBe(false);
    expect(CONCURRENT_INDEX.test(text)).toBe(false);
  });

  it('declares the two columns in schema.prisma and names both constraints in its comment', () => {
    expect(schema).toContain('approvedAt       DateTime? @map("approved_at") @db.Timestamptz(6)');
    expect(schema).toContain('approvedByUserId String?   @map("approved_by_user_id") @db.Text');
    /**
     * PROVENANCE, ASSERTED RATHER THAN INFERRED — the same windowed read the C block uses, anchored on the
     * MAPPED column name rather than on `approvedAt`, because the schema may legitimately carry that word
     * in another model and the claim here is about this column's own comment.
     */
    const beforeColumns = schema.slice(0, schema.indexOf('@map("approved_at")'));
    expect(beforeColumns.slice(-4000)).toContain(APPROVAL_DIR);
    expect(beforeColumns.slice(-4000)).toContain(
      'FinancialConfigurationVersion_approved_evidence_check'
    );
    expect(beforeColumns.slice(-4000)).toContain(
      'FinancialConfigurationVersion_approved_four_eyes_check'
    );
  });
});

/**
 * FL-015 / MIGRATION F — the register binding becomes a Book-only fact. Static guard over the real
 * file: it relaxes exactly one column, adds exactly one trigger, refuses on a preflight, and destroys
 * nothing. The runtime behaviour is proved on PostgreSQL by the two-Book E2E.
 */
describe('FL-015 Migration F authoring guard (static, over the real file)', () => {
  const f = read(BOOK_JOURNAL_DIR);
  const text = executableText(f);

  it('is the newest migration and sorts after the approval surface', () => {
    expect(BOOK_JOURNAL_DIR > APPROVAL_DIR).toBe(true);
    expect(
      [...readdirSync(MIGRATIONS)]
        .sort()
        .filter((d) => d.startsWith('2026'))
        .pop()
    ).toBe(BOOK_JOURNAL_DIR);
  });

  it('relaxes only journal_id, adds the trigger and a preflight, and destroys nothing', () => {
    expect(text).toMatch(
      /ALTER TABLE "FinancialEventAccountMapping" ALTER COLUMN "journal_id" DROP NOT NULL/
    );
    expect(text).toMatch(/CREATE TRIGGER "FinancialEventAccountMapping_journal_scope_trg"/);
    expect(f).toMatch(/FINANCIAL_EVENT_MAPPING_TENANT_JOURNAL_FORBIDDEN/);
    expect(f).toMatch(/FINANCIAL_EVENT_MAPPING_BOOK_JOURNAL_REQUIRED/);
    expect(f).toMatch(/MIGRATION_F_PREFLIGHT/);
    expect(text).not.toMatch(/\bDROP\s+(TABLE|INDEX|CONSTRAINT|COLUMN)\b/i);
    expect(text).not.toMatch(/\b(DELETE\s+FROM|TRUNCATE|UPDATE\s+")/i);
    expect(text).not.toMatch(/NOT VALID/);
  });
});
