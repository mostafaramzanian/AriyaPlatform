import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

/**
 * STAGE 7 — THE ACCOUNTING MIGRATION AUTHORING GUARD (static, over the REAL baseline file).
 *
 * WHY A SECOND NET EXISTS, AND WHY THIS ONE IS NOT THE PRISMA DRIFT GUARD. `prisma-drift-guard.spec.ts`
 * compares ENUMS ONLY — schema, migration history and generated client — so it cannot see a `CHECK`,
 * a partial index, a foreign key's delete action or the ORDER of statements. Four rules of `09`
 * §B§8.2 are exactly that kind of rule, and each one is a rule a well-meaning later hand-edit could
 * silently break:
 *
 *   M-1  this file contains NO `ALTER TYPE ... ADD VALUE`. Every enum is created whole by
 *        `CREATE TYPE`, so no member can be "newly added" and used in the same batch — the
 *        SQLSTATE 55P04 hazard cannot arise here at all (`08` §F).
 *   M-2  NO transaction-control statement (`BEGIN`/`COMMIT`/`ROLLBACK`) and NO
 *        `CREATE INDEX CONCURRENTLY`. PostgreSQL's DDL transactionality is what makes this baseline
 *        all-or-nothing, and a file-written `COMMIT` destroys it; a concurrent index cannot run
 *        inside Prisma's batch transaction at all (SQLSTATE 25001). The `BEGIN` of the preflight's
 *        own PL/pgSQL body belongs to the DO block, not to the migration, which is why every check
 *        below runs over the text with dollar-quoted regions removed — the exact detector the
 *        `chart-migration-authoring.spec.ts` precedent uses.
 *   M-3  the FIRST statement is the read-only preflight and the LAST is `I-05`, the partial index
 *        that closes the open-draft race. Ordering, not intent: the index is what makes a
 *        duplicate-draft conflict independent of transaction semantics.
 *   M-4  the guard is tested against synthetic counter-cases that MUST be flagged. A guard that has
 *        never seen a violation is a guard nobody has reason to trust.
 *
 * The file's own header names this guard, so the rule and its enforcement are one artifact: a hand
 * that edits the migration is told where the edit will be measured.
 */
const ACCOUNTING_PRISMA = join(__dirname, '..', '..', '..', 'prisma', 'accounting');
const MIGRATIONS = join(ACCOUNTING_PRISMA, 'migrations');
const BASELINE_DIR = '20261113120000_accounting_baseline';
const BASELINE = join(MIGRATIONS, BASELINE_DIR, 'migration.sql');

/**
 * WP-05 STEP B (`FL-024`) — the ONE authorized post-baseline fragment: the Party &
 * AP tables, owned by this database exactly as the user mandate requires. The
 * allowlist is NAMED, not open-ended: any further fragment fails this guard until
 * it is ratified and listed here.
 */
const WP05_PARTY_AP_DIR = '20261116120000_wp05_party_ap';
const WP05_PARTY_AP = join(MIGRATIONS, WP05_PARTY_AP_DIR, 'migration.sql');
/**
 * WP-05 STEP C (`FL-027`) — the second authorized post-baseline fragment: the AR
 * tables, owned by this database exactly as AC-INT-12 requires. Same named-allowlist
 * rule: any further fragment fails this guard until it is ratified and listed here.
 */
const WP05_AR_DIR = '20261116140000_wp05_ar';
const WP05_AR = join(MIGRATIONS, WP05_AR_DIR, 'migration.sql');
/**
 * WP-05 STEP E (`FL-029`) — the third authorized post-baseline fragment: the versioned
 * advance-classification policy table. Reporting classification only — no posting
 * behaviour, no enum change, no data rewrite. Same named-allowlist rule.
 */
const WP05_ADVANCE_DIR = '20261118150000_wp05_advance_classification';
const WP05_ADVANCE = join(MIGRATIONS, WP05_ADVANCE_DIR, 'migration.sql');
/**
 * PHASE 6 — the fourth authorized post-baseline fragment: the treasury subledger
 * (domain §2.4 A11–A14). Enum types are created whole (`CREATE TYPE`), which the
 * fragment rule below permits; no row is written. Same named-allowlist rule.
 */
const P6_TREASURY_DIR = '20261119120000_p6_treasury';
const P6_TREASURY = join(MIGRATIONS, P6_TREASURY_DIR, 'migration.sql');
/**
 * PHASE 7A (`FL-032`) — the fifth authorized post-baseline fragment: the
 * Accounting-owned per-Book tax policy and the computed invoice-line tax
 * snapshots. Enum types are created whole; `TAX_POLICY` is added only via
 * ADD VALUE IF NOT EXISTS and never INSERTed. Same named-allowlist rule.
 */
const P7_TAX_DIR = '20261120100000_p7_tax';
const P7_TAX = join(MIGRATIONS, P7_TAX_DIR, 'migration.sql');
/**
 * PHASE 7B (`FL-033`) — the sixth authorized post-baseline fragment: the
 * Accounting-owned fixed-asset register, per-book valuations, depreciation
 * runs/lines and posting events. Enum types are created whole; the two
 * approval subjects are added only via ADD VALUE IF NOT EXISTS and never
 * INSERTed. Same named-allowlist rule.
 */
const P7B_FIXED_ASSETS_DIR = '20261121000000_p7b_fixed_assets';
const P7B_FIXED_ASSETS = join(MIGRATIONS, P7B_FIXED_ASSETS_DIR, 'migration.sql');
/**
 * PHASE 8 (`FL-034`) — the seventh authorized post-baseline fragment: the
 * Accounting-owned inventory valuation engine (per-book policy, runs/lines,
 * FIFO cost layers, layer consumption, valuation balances, GRNI accruals) and
 * the opaque `purchase_line_id` on AP invoice lines. Enum types are created
 * whole; the two approval subjects are added only via ADD VALUE IF NOT
 * EXISTS and never INSERTed. Same named-allowlist rule.
 */
const P8_INVENTORY_DIR = '20261122000000_p8_inventory_valuation';
const P8_INVENTORY = join(MIGRATIONS, P8_INVENTORY_DIR, 'migration.sql');
/**
 * PHASE 8 follow-up — layers/consumptions/accruals are created by immediate
 * movement posting before any run captures them; their run links become
 * nullable provenance (`ALTER COLUMN ... DROP NOT NULL` only, no new objects,
 * no data rewrite). Same named-allowlist rule.
 */
const P8_NULLABLE_RUNS_DIR = '20261122120000_p8_nullable_run_links';
const P8_SNAPSHOT_IDENTITY_DIR = '20261122130000_p8_balance_snapshot_identity';
const P8_SNAPSHOT_IDENTITY = join(MIGRATIONS, P8_SNAPSHOT_IDENTITY_DIR, 'migration.sql');
/**
 * PHASE 8A (`AC-INT-08`) — the eighth authorized post-baseline fragment: the
 * durable integration inbox for source-owned inventory movement events.
 * One new table plus its indexes; no enum, no row write, no alteration of
 * existing objects. Same named-allowlist rule.
 */
const P8A_INBOX_DIR = '20261123120000_p8a_integration_inbox';
const P8A_INBOX = join(MIGRATIONS, P8A_INBOX_DIR, 'migration.sql');
/**
 * PHASE 8A (`AC-INT-10`) — the ninth authorized post-baseline fragment: the
 * cumulative GRNI↔AP invoice-line match register plus the accrual's matched
 * counters and the `PARTIALLY_MATCHED` status member. Same named-allowlist rule.
 */
const P8A_GRNI_MATCH_DIR = '20261124120000_p8a_grni_matching';
const P8A_GRNI_MATCH = join(MIGRATIONS, P8A_GRNI_MATCH_DIR, 'migration.sql');
/**
 * PHASE 8A (`AC-INT-10` follow-through) — the tenth authorized post-baseline
 * fragment: purchase returns. Cumulative `returnedQuantity`/`returnedAmount`
 * counters on the GRNI register, the `RETURNED` enum member via the guarded
 * ADD VALUE pattern, the optional `supplierClaimAccountId` policy column, the
 * per-book financial return-effect register and the supplier credit-note
 * register. Same named-allowlist rule.
 */
const P8A_PURCHASE_RETURNS_DIR = '20261125090000_p8a_purchase_returns';
const P8A_PURCHASE_RETURNS = join(MIGRATIONS, P8A_PURCHASE_RETURNS_DIR, 'migration.sql');
/**
 * PHASE 8A (`AC-INT-08` reliability) — the eleventh authorized post-baseline
 * fragment: per-book delivery records for integration inbox events, freezing
 * the recipient set (policy id/version, valuation method, chart version) at
 * first processing. One new table plus its indexes and a Restrict FK to the
 * inbox; no enum, no row write, no alteration of existing objects. Same
 * named-allowlist rule.
 */
const P8A_INBOX_BOOK_DIR = '20261126120000_p8a_inbox_book_delivery';
const P8A_INBOX_BOOK = join(MIGRATIONS, P8A_INBOX_BOOK_DIR, 'migration.sql');
/**
 * PHASE 8B PREREQUISITE (WP-15, F15-02) — the authorized PRE-STEP fragment: the THREE enum
 * types `20261127120000_p8b_landed_cost` types its columns with and never created. It sorts
 * immediately before that migration (110000 < 120000) because a later migration cannot repair
 * a reference that is earlier in the chain. It is idempotent by catalogue probe, so it is a
 * no-op on any database where the types already exist and the missing step on a fresh one.
 */
const P8B_ENUM_PREREQ_DIR = '20261127110000_p8b_landed_cost_enum_prerequisites';
const P8B_ENUM_PREREQ = join(MIGRATIONS, P8B_ENUM_PREREQ_DIR, 'migration.sql');
/**
 * PHASE 8B (`AC-COST-01`) — the twelfth authorized post-baseline fragment:
 * landed cost. Tenant category catalogue, book-scoped versioned policy,
 * document lifecycle, deterministic per-receipt allocation register and the
 * purchase-return reversal register. Six new tables plus their indexes, four
 * new enums created whole; no row write, no alteration of existing objects.
 * Same named-allowlist rule.
 */
const P8B_LANDED_COST_DIR = '20261127120000_p8b_landed_cost';
const P8B_LANDED_COST = join(MIGRATIONS, P8B_LANDED_COST_DIR, 'migration.sql');
/**
 * PHASE 8B (`AC-COST-01` follow-through) — the thirteenth authorized fragment:
 * the durable receipt-target set on the landed-cost document. One additive
 * nullable column; no row write. Same named-allowlist rule.
 */
const P8B_LANDED_COST_TARGETS_DIR = '20261127140000_p8b_landed_cost_targets';
const P8B_LANDED_COST_TARGETS = join(
  MIGRATIONS,
  P8B_LANDED_COST_TARGETS_DIR,
  'migration.sql'
);
/**
 * PHASE 8B — the fourteenth authorized fragment: landed-cost approval
 * subject types for the shared maker-checker enum. Additive enum values only
 * (`ADD VALUE IF NOT EXISTS`), no row write — same named-allowlist rule.
 */
const P8B_LANDED_COST_SUBJECTS_DIR = '20261127160000_p8b_landed_cost_approval_subjects';
const P8B_LANDED_COST_SUBJECTS = join(
  MIGRATIONS,
  P8B_LANDED_COST_SUBJECTS_DIR,
  'migration.sql'
);
/**
 * PHASE 8C (`ADR-0009`) — the fifteenth authorized fragment: the Book-scoped
 * cost-allocation engine's four tables plus the two approval subject types and
 * the partial live-claim unique index. Additive only.
 */
const P8C_COST_ALLOCATION_DIR = '20261128120000_p8c_cost_allocation';
const P8C_COST_ALLOCATION = join(
  MIGRATIONS,
  P8C_COST_ALLOCATION_DIR,
  'migration.sql'
);
const P8D_BUDGET_DIR = '20261129120000_p8d_budget_commitment';
const P8D_BUDGET = join(MIGRATIONS, P8D_BUDGET_DIR, 'migration.sql');
const AUTHORIZED_DIRS = [
  BASELINE_DIR,
  WP05_PARTY_AP_DIR,
  WP05_AR_DIR,
  WP05_ADVANCE_DIR,
  P6_TREASURY_DIR,
  P7_TAX_DIR,
  P7B_FIXED_ASSETS_DIR,
  P8_INVENTORY_DIR,
  P8_NULLABLE_RUNS_DIR,
  P8_SNAPSHOT_IDENTITY_DIR,
  P8A_INBOX_DIR,
  P8A_GRNI_MATCH_DIR,
  P8A_PURCHASE_RETURNS_DIR,
  P8A_INBOX_BOOK_DIR,
  P8B_ENUM_PREREQ_DIR,
  P8B_LANDED_COST_DIR,
  P8B_LANDED_COST_TARGETS_DIR,
  P8B_LANDED_COST_SUBJECTS_DIR,
  P8C_COST_ALLOCATION_DIR,
  P8D_BUDGET_DIR,
].sort();

/** The signed shape of this baseline (`14` §F§2.1 / `09` §B§8.2). */
const TABLE_COUNT = 22;
const ENUM_TYPE_COUNT = 11;
const UNIQUE_INDEX_COUNT = 21;
const PLAIN_INDEX_COUNT = 9;
const PARTIAL_INDEX_COUNT = 2;
const CHECK_CLAUSE_COUNT = 13;
const FOREIGN_KEY_COUNT = 19;

/**
 * `14` §F§4: `Cascade` ONLY on the three draft-qualified rows (`R-08`, `R-09`, `R-14`); every
 * other foreign key is `Restrict`. Asserted as an EXACT set in both directions, so a new
 * `CASCADE` is a failure and a lost one is too.
 */
const CASCADE_FOREIGN_KEYS = [
  'accounting_journal_line_entry_id_fkey',
  'accounting_journal_line_dimension_line_id_fkey',
  'accounting_opening_balance_line_document_id_fkey',
];

/** The two partial indexes Prisma cannot declare, and the only two hand-written indexes. */
const I05 = 'accounting_journal_entry_i05_open_draft_idx';
const I08 = 'accounting_posting_result_i08_sweeper_idx';

/** `I-01` and `I-02`, with the column ORDER the acceptance criterion names. */
const I01_COLUMNS = '("tenant_id", "book_id", "account_identity_id", "period_id")';
const I02_COLUMNS = '("tenant_id", "period_id", "account_identity_id")';

const stripComments = (sql: string): string => sql.replace(/--[^\n]*/g, '');
const stripDollarQuoted = (sql: string): string =>
  sql.replace(/\$([A-Za-z_0-9]*)\$[\s\S]*?\$\1\$/g, "''");
const executableText = (sql: string): string => stripDollarQuoted(stripComments(sql));

/** Statements of an executable text, so "first" and "last" are measured, never assumed. */
const statements = (sql: string): string[] =>
  executableText(sql)
    .split(';')
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);

/**
 * The statements no Accounting migration file may contain. `BEGIN`, `END` and the rest INSIDE a
 * dollar-quoted block belong to PL/pgSQL and are not statements of the migration.
 */
const TRANSACTION_CONTROL = /\b(BEGIN|COMMIT|START\s+TRANSACTION|ROLLBACK)\b/;
const CONCURRENT_INDEX = /CREATE\s+(UNIQUE\s+)?INDEX\s+CONCURRENTLY/i;
const ALTER_TYPE = /\bALTER\s+TYPE\b/i;

/** Hand-written constraints, class by class (`14` §F§5.1). */
const ADD_CHECK = /ALTER TABLE "(\w+)" ADD CONSTRAINT "([^"]+)" CHECK \(/g;
const ADD_FOREIGN_KEY = /ALTER TABLE "(\w+)" ADD CONSTRAINT "([^"]+)" FOREIGN KEY/g;
const DELETE_ACTION = /ON DELETE (CASCADE|RESTRICT)/g;
const CREATE_TYPE = /CREATE TYPE "([^"]+)" AS ENUM \(/g;
const CREATE_TABLE = /CREATE TABLE "(\w+)"/g;
const CREATE_UNIQUE_INDEX = /CREATE UNIQUE INDEX "([^"]+)"/g;
const CREATE_INDEX = /CREATE INDEX "([^"]+)"/g;

const matchesOf = (regex: RegExp, text: string): RegExpMatchArray[] => [...text.matchAll(regex)];
const read = (file: string): string => readFileSync(file, 'utf8');
const baseline = read(BASELINE);
const executable = executableText(baseline);
const statementsOfBaseline = statements(baseline);

describe('Accounting migration authoring guard (static, over the real baseline)', () => {
  it('ships the signed baseline plus exactly the REVIEWED fragments, and nothing else', () => {
    const dirs = readdirSync(MIGRATIONS, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(dirs).toEqual(AUTHORIZED_DIRS);
    expect(read(join(MIGRATIONS, 'migration_lock.toml'))).toContain('postgresql');
  });

  /**
   * THE PRE-STEP'S OWN REVIEW (WP-15 / F15-02). A migration earns its line in
   * `AUTHORIZED_DIRS`, so its claims are RE-READ from the files rather than restated: it
   * creates exactly the gap `p8b_landed_cost` leaves, its members are the Prisma enums in
   * their declared order, and running it against a database that already has the types
   * writes nothing.
   */
  describe('the p8b enum prerequisites', () => {
    const prerequisite = read(P8B_ENUM_PREREQ);
    const landedCost = read(P8B_LANDED_COST);

    it('sorts IMMEDIATELY before the migration that needs it, with nothing in between', () => {
      expect(P8B_ENUM_PREREQ_DIR < P8B_LANDED_COST_DIR).toBe(true);
      expect(
        AUTHORIZED_DIRS.filter((dir) => dir > P8B_ENUM_PREREQ_DIR && dir < P8B_LANDED_COST_DIR)
      ).toEqual([]);
    });

    it('creates EXACTLY the types the landed-cost migration uses but never creates', () => {
      const used = [
        ...new Set(matchesOf(/"\w+" "(LandedCost\w+)"/g, landedCost).map((match) => match[1])),
      ].sort();
      const createdThere = new Set(matchesOf(CREATE_TYPE, landedCost).map((match) => match[1]));
      expect(used).toEqual([
        'LandedCostDocumentStatus',
        'LandedCostMethod',
        'LandedCostPolicyStatus',
        'LandedCostTaxTreatment',
      ]);
      // THE GAP, in one statement: what `p8b` USES minus what `p8b` CREATES must be exactly
      // what this file creates. An extra type is an unreviewed object; a missing one is the
      // SQLSTATE 42704 this migration exists to prevent.
      expect(used.filter((name) => !createdThere.has(name))).toEqual(
        matchesOf(CREATE_TYPE, prerequisite)
          .map((match) => match[1])
          .sort()
      );
    });

    it('declares each member exactly as the Prisma schema declares it, in the same order', () => {
      const schema = read(
        join(__dirname, '..', '..', '..', 'prisma', 'accounting', 'schema.prisma')
      )
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      const schemaEnums: Record<string, string[]> = {};
      for (const match of matchesOf(/enum\s+(\w+)\s*\{([^}]*)\}/g, schema)) {
        schemaEnums[match[1]] = match[2]
          .split(/[\s,]+/)
          .map((value) => value.trim())
          .filter(Boolean);
      }
      const sqlEnums = matchesOf(
        /CREATE TYPE "(LandedCost\w+)" AS ENUM \(([^)]*)\)/g,
        prerequisite
      );
      expect(sqlEnums.map((match) => match[1]).sort()).toEqual([
        'LandedCostDocumentStatus',
        'LandedCostMethod',
        'LandedCostTaxTreatment',
      ]);
      for (const match of sqlEnums) {
        const values = match[2]
          .split(',')
          .map((value) => value.trim().replace(/^'|'$/g, ''));
        // ORDER is asserted here, unlike the drift guard's symmetric difference: an enum's sort
        // order is what `ORDER BY status` returns, so a re-ordered member is a real change.
        expect({ name: match[1], values }).toEqual({
          name: match[1],
          values: schemaEnums[match[1]],
        });
      }
    });

    it('is idempotent — three catalogue probes, no ADD VALUE, no transaction control, no write', () => {
      expect((prerequisite.match(/IF NOT EXISTS \(/g) ?? []).length).toBe(3);
      expect((prerequisite.match(/FROM pg_type/g) ?? []).length).toBe(3);
      expect(prerequisite).not.toMatch(ALTER_TYPE);
      expect(executableText(prerequisite)).not.toMatch(/(INSERT|UPDATE|DELETE|DROP|TRUNCATE)\b/i);
      expect(executableText(prerequisite)).not.toMatch(TRANSACTION_CONTROL);
    });
  });

  describe.each([
    {
      name: 'WP-05 Party/AP',
      path: WP05_PARTY_AP,
      tables: [
        'accounting_party',
        'accounting_ap_invoice',
        'accounting_ap_invoice_line',
        'accounting_ap_payment',
        'accounting_ap_allocation',
      ],
    },
    {
      name: 'WP-05 AR',
      path: WP05_AR,
      tables: [
        'accounting_ar_invoice',
        'accounting_ar_invoice_line',
        'accounting_ar_receipt',
        'accounting_ar_allocation',
      ],
    },
    {
      name: 'WP-05 advance classification',
      path: WP05_ADVANCE,
      tables: ['accounting_advance_classification_policy'],
    },
    {
      name: 'Phase 6 treasury',
      path: P6_TREASURY,
      tables: [
        'accounting_treasury_account',
        'accounting_treasury_payment',
        'accounting_treasury_receipt',
        'accounting_treasury_transfer',
        'accounting_treasury_check',
        'accounting_treasury_check_event',
        'accounting_bank_statement',
        'accounting_bank_statement_line',
        'accounting_bank_reconciliation',
        'accounting_petty_fund',
        'accounting_petty_voucher',
      ],
    },
    {
      name: 'Phase 7A tax',
      path: P7_TAX,
      tables: [
        'accounting_tax_policy',
        'accounting_tax_code',
        'accounting_ap_invoice_line_tax',
        'accounting_ar_invoice_line_tax',
      ],
    },
    {
      name: 'Phase 7B fixed assets',
      path: P7B_FIXED_ASSETS,
      tables: [
        'accounting_fixed_asset_category',
        'accounting_fixed_asset',
        'accounting_fixed_asset_book',
        'accounting_fixed_asset_depreciation_run',
        'accounting_fixed_asset_depreciation_line',
        'accounting_fixed_asset_event',
      ],
    },
    {
      name: 'Phase 8 inventory valuation',
      path: P8_INVENTORY,
      tables: [
        'accounting_inventory_policy',
        'accounting_inventory_valuation_run',
        'accounting_inventory_valuation_run_line',
        'accounting_inventory_cost_layer',
        'accounting_inventory_cost_consumption',
        'accounting_inventory_valuation_balance',
        'accounting_grni_accrual',
      ],
    },
    {
      name: 'Phase 8A integration inbox',
      path: P8A_INBOX,
      tables: ['accounting_integration_inbox'],
    },
    {
      name: 'Phase 8A GRNI matching',
      path: P8A_GRNI_MATCH,
      tables: ['accounting_grni_match'],
    },
    {
      name: 'Phase 8A purchase returns',
      path: P8A_PURCHASE_RETURNS,
      tables: ['accounting_purchase_return', 'accounting_ap_credit_note'],
    },
    {
      name: 'Phase 8A inbox per-book delivery',
      path: P8A_INBOX_BOOK,
      tables: ['accounting_integration_inbox_book'],
    },
    {
      name: 'Phase 8B landed cost receipt targets',
      path: P8B_LANDED_COST_TARGETS,
      tables: [],
    },
    {
      name: 'Phase 8B landed cost approval subjects',
      path: P8B_LANDED_COST_SUBJECTS,
      tables: [],
    },
    {
      name: 'Phase 8C cost allocation',
      path: P8C_COST_ALLOCATION,
      tables: [
        'accounting_cost_allocation_policy',
        'accounting_cost_allocation_policy_target',
        'accounting_cost_allocation_run',
        'accounting_cost_allocation_run_claim',
        'accounting_cost_allocation_run_line',
      ],
    },
    {
      name: 'Phase 8D budget commitment',
      path: P8D_BUDGET,
      tables: [
        'accounting_budget_plan',
        'accounting_budget_version',
        'accounting_budget_line',
        'accounting_budget_line_dimension',
        'accounting_budget_period_allocation',
        'accounting_budget_control_policy',
        'accounting_budget_control_account',
        'accounting_budget_commitment',
        'accounting_budget_commitment_dimension',
        'accounting_budget_commitment_event',
        'accounting_budget_exception',
        'accounting_budget_transfer',
      ],
    },
    {
      name: 'Phase 8B landed cost',
      path: P8B_LANDED_COST,
      tables: [
        'accounting_landed_cost_category',
        'accounting_landed_cost_policy',
        'accounting_landed_cost_document',
        'accounting_landed_cost_line',
        'accounting_landed_cost_allocation',
        'accounting_landed_cost_reversal',
      ],
    },
  ])('post-baseline fragment $name — the same authoring rules apply to it', ({ path, tables }) => {
    const fragment = read(path);
    const fragmentExecutable = executableText(fragment);
    it('extends enums only via ADD VALUE IF NOT EXISTS, and writes no row that could use them (55P04 cannot fire)', () => {
      // M-1's hazard is a value added AND used in one batch. Each fragment only adds
      // its approval subject types and never INSERTs, so the batch is safe —
      // but a bare `ADD VALUE` without the idempotent guard, or any INSERT, fails.
      const statements = executableText(fragment)
        .split(';')
        .map((statement) => statement.trim())
        .filter(Boolean);
      for (const statement of statements.filter((s) => ALTER_TYPE.test(s))) {
        expect(statement).toMatch(/ALTER TYPE "\w+" ADD VALUE IF NOT EXISTS/);
      }
      expect(statements.some((s) => /\bINSERT\s+INTO\b/i.test(s))).toBe(false);
    });
    it('contains no transaction control and no concurrent index (M-2)', () => {
      expect(TRANSACTION_CONTROL.test(fragmentExecutable)).toBe(false);
      expect(CONCURRENT_INDEX.test(fragmentExecutable)).toBe(false);
    });
    it('creates its tables', () => {
      for (const table of tables) {
        expect(fragmentExecutable).toContain(`CREATE TABLE "${table}"`);
      }
    });
  });

  describe('owner-ratified Phase 8 balance-snapshot identity', () => {
    it('contains exactly the three approved DDL statements and no data rewrite or uniqueness removal', () => {
      expect(statements(read(P8_SNAPSHOT_IDENTITY)).map((s) => s.replace(/\s+/g, ' '))).toEqual([
        'ALTER TABLE "accounting_inventory_valuation_run_line" ALTER COLUMN "movementId" DROP NOT NULL',
        'ALTER TABLE "accounting_inventory_valuation_run_line" ADD CONSTRAINT "inventory_run_line_real_movement_ck" CHECK ( "movementId" IS NOT NULL OR ("kind" = \'BALANCE_SNAPSHOT\' AND "sourceType" = \'VALUATION_BALANCE\') )',
        'CREATE UNIQUE INDEX "inventory_run_snapshot_scope_key" ON "accounting_inventory_valuation_run_line" ("tenantId", "bookId", "runId", "itemId", "warehouseId") WHERE "kind" = \'BALANCE_SNAPSHOT\'',
      ]);
    });
  });

  describe('M-1 — every enum is created whole, so no member can be "newly added"', () => {
    it('contains no `ALTER TYPE` statement', () => {
      expect(ALTER_TYPE.test(executable)).toBe(false);
    });

    it('creates all eleven enum types with `CREATE TYPE ... AS ENUM`', () => {
      const types = matchesOf(CREATE_TYPE, executable).map((match) => match[1]);
      expect(types).toHaveLength(ENUM_TYPE_COUNT);
      expect(new Set(types).size).toBe(ENUM_TYPE_COUNT);
      // Non-vacuity: the detector must actually read the members, not merely count declarations.
      expect(baseline).toContain(
        `CREATE TYPE "EntryStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'POSTED', 'REVERSED', 'VOID');`
      );
    });
  });

  describe('M-2 — the file itself contains no transaction control and no concurrent index', () => {
    it('contains no `BEGIN`/`COMMIT`/`ROLLBACK` outside the preflight DO block', () => {
      // The preflight's PL/pgSQL body DOES begin and end — that is the block's own syntax, removed
      // by `stripDollarQuoted` exactly as the precedent removes `$fs2_*$` bodies.
      expect(baseline).toContain('$accounting_preflight$');
      expect(TRANSACTION_CONTROL.test(executable)).toBe(false);
    });

    it('uses no `CREATE INDEX CONCURRENTLY` (SQLSTATE 25001 inside the batch transaction)', () => {
      expect(CONCURRENT_INDEX.test(executable)).toBe(false);
    });
  });
});
describe('M-3 — the read-only preflight is FIRST and `I-05` is LAST', () => {
  it('starts with the preflight guard, so the wrong target fails before any DDL', () => {
    expect(stripComments(baseline).trim().startsWith('DO $accounting_preflight$')).toBe(true);
  });

  it('the preflight is READ-ONLY and fails closed with a named cause', () => {
    const body =
      (baseline.match(/\$accounting_preflight\$([\s\S]*?)\$accounting_preflight\$/) ?? [])[1] ?? '';
    expect(body.length).toBeGreaterThan(0);
    // Qualified / line-anchored forms, deliberately: the block's own RAISE messages legitimately
    // contain the words CREATE and UPDATE, and a bare keyword test would refuse a correct file.
    expect(body).not.toMatch(/\bCREATE\s+TABLE\b/i);
    expect(body).not.toMatch(/\bALTER\s+TABLE\b/i);
    expect(body).not.toMatch(/\bINSERT\s+INTO\b/i);
    expect(body).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(body).not.toMatch(/\bDROP\s+(TABLE|INDEX|TYPE|SCHEMA|DATABASE)\b/i);
    expect([...body.matchAll(/RAISE\s+EXCEPTION/g)]).toHaveLength(5);
    expect(body).toContain("IF v_database <> 'accounting_db' THEN");
    expect(body).toContain('pg_control_system()');
    // The recorded refusal set: dev + the FS-2B stage-6 lab, and NOT the attested lab.
    expect(body).toContain('7696399482676613158');
    expect(body).toContain('7707209978796007462');
    expect(body).not.toContain('7707376529877082150');
  });

  it('authors `I-08` then `I-05`, so the index that closes the draft race is the LAST statement', () => {
    const last = statementsOfBaseline[statementsOfBaseline.length - 1];
    const secondToLast = statementsOfBaseline[statementsOfBaseline.length - 2];
    expect(last).toContain(I05);
    expect(secondToLast).toContain(I08);
    expect([...executable.matchAll(new RegExp(I05, 'g'))]).toHaveLength(1);
    expect([...executable.matchAll(new RegExp(I08, 'g'))]).toHaveLength(1);
    expect(last).toContain(`WHERE "status" <> 'POSTED'`);
    expect(secondToLast).toContain(`WHERE "status" IN ('PENDING', 'REJECTED')`);
  });
});

describe('the signed DDL inventory', () => {
  it('creates 22 tables, every one of them named for its owner', () => {
    const tables = matchesOf(CREATE_TABLE, executable).map((match) => match[1]);
    expect(tables).toHaveLength(TABLE_COUNT);
    expect(new Set(tables).size).toBe(TABLE_COUNT);
    for (const table of tables) expect(table.startsWith('accounting_')).toBe(true);
  });

  it('declares 21 standalone unique indexes, 9 plain indexes and exactly 2 partial ones', () => {
    const unique = matchesOf(CREATE_UNIQUE_INDEX, executable).map((match) => match[1]);
    // `CREATE_INDEX` also reads the two partial ones (they are written `CREATE INDEX … WHERE`),
    // so the signed 9 is asserted on the difference — measured, never assumed.
    const plain = matchesOf(CREATE_INDEX, executable).map((match) => match[1]);
    expect(unique).toHaveLength(UNIQUE_INDEX_COUNT);
    expect(plain).toHaveLength(PLAIN_INDEX_COUNT + PARTIAL_INDEX_COUNT);
    const partial = [
      // STATEMENT-SCOPED (`[^;]*?`): a `[\s\S]*?` cannot cross a statement boundary, or the first
      // unique index would swallow the next index's `WHERE` and report a phantom partial index.
      ...executable.matchAll(/CREATE (?:UNIQUE )?INDEX "([^"]+)"[^;]*?WHERE /g),
    ].map((match) => match[1]);
    expect(partial).toHaveLength(PARTIAL_INDEX_COUNT);
    expect(partial).toEqual([I08, I05]);
    expect(plain.filter((name) => !partial.includes(name))).toHaveLength(PLAIN_INDEX_COUNT);
    expect(unique.filter((name) => plain.includes(name))).toEqual([]);
  });

  it('writes `I-01` and `I-02` with the column ORDER the acceptance criterion names', () => {
    expect(executable).toContain(
      `CREATE INDEX "accounting_journal_line_tenant_id_book_id_account_identity__idx" ON "accounting_journal_line"${I01_COLUMNS};`
    );
    expect(executable).toContain(
      `CREATE INDEX "accounting_journal_line_tenant_id_period_id_account_identit_idx" ON "accounting_journal_line"${I02_COLUMNS};`
    );
  });

  it('carries the 13 hand-written CHECK clauses, named, one clause per statement', () => {
    const checks = matchesOf(ADD_CHECK, executable);
    expect(checks).toHaveLength(CHECK_CLAUSE_COUNT);
    const names = checks.map((match) => match[2]).sort();
    expect(names).toEqual(
      [
        'accounting_approval_separation_of_duties_check',
        'accounting_exchange_rate_positive_check',
        'accounting_fiscal_year_range_check',
        'accounting_journal_entry_provenance_check',
        'accounting_journal_line_credit_non_negative_check',
        'accounting_journal_line_debit_non_negative_check',
        'accounting_journal_line_rate_snapshot_check',
        'accounting_journal_line_single_side_check',
        'accounting_opening_balance_document_difference_check',
        'accounting_opening_balance_line_credit_non_negative_check',
        'accounting_opening_balance_line_debit_non_negative_check',
        'accounting_opening_balance_line_single_side_check',
        'accounting_period_range_check',
      ].sort()
    );
  });

  it('declares 19 foreign keys and never a cross-row equality the contract refuses', () => {
    expect(matchesOf(ADD_FOREIGN_KEY, executable)).toHaveLength(FOREIGN_KEY_COUNT);
    // `INV-15`'s cross-row equality is NOT a check here, and is not claimed (`19` §P§13.6).
    expect(executable).not.toMatch(/CHECK \([\s\S]*?"period_id"[\s\S]*?period/i);
  });
});

describe('delete semantics (`14` §F§4)', () => {
  it('uses `Cascade` on exactly the three draft-qualified rows and `Restrict` everywhere else', () => {
    const actions = [
      // STATEMENT-SCOPED, for the same reason as the partial-index detector above.
      ...executable.matchAll(
        /ADD CONSTRAINT "([^"]+)" FOREIGN KEY[^;]*?ON DELETE (CASCADE|RESTRICT)/g
      ),
    ];
    expect(actions).toHaveLength(FOREIGN_KEY_COUNT);
    const cascaded = actions
      .filter((match) => match[2] === 'CASCADE')
      .map((match) => match[1])
      .sort();
    expect(cascaded).toEqual([...CASCADE_FOREIGN_KEYS].sort());
  });
});

describe('ADDITIVE ONLY — the baseline creates, and never rewrites', () => {
  it('contains no destructive or data-moving statement', () => {
    expect(executable).not.toMatch(/\bDROP\s+(TABLE|INDEX|TYPE|SCHEMA|CONSTRAINT|COLUMN)\b/i);
    expect(executable).not.toMatch(/^\s*DELETE\s+FROM\b/im);
    expect(executable).not.toMatch(/^\s*UPDATE\s+"/im);
    expect(executable).not.toMatch(/^\s*INSERT\s+INTO\b/im);
    expect(executable).not.toMatch(
      /CREATE\s+(OR\s+REPLACE\s+)?(FUNCTION|PROCEDURE|TRIGGER|VIEW|EXTENSION)\b/i
    );
    expect(executable).not.toMatch(/\bCREATE\s+SCHEMA\b/i);
    expect(executable).not.toMatch(/\bALTER\s+TABLE\b[\s\S]*?\b(DROP|ALTER)\s+COLUMN\b/i);
  });

  it('touches no other owner: every `ALTER TABLE` is an `ADD CONSTRAINT` on an accounting table', () => {
    const altered = [...executable.matchAll(/ALTER TABLE "(\w+)"/g)].map((match) => match[1]);
    expect(altered).toHaveLength(CHECK_CLAUSE_COUNT + FOREIGN_KEY_COUNT);
    for (const table of altered) expect(table.startsWith('accounting_')).toBe(true);
    expect([...executable.matchAll(/ALTER TABLE "\w+" ADD CONSTRAINT /g)]).toHaveLength(
      CHECK_CLAUSE_COUNT + FOREIGN_KEY_COUNT
    );
  });

  it('names no other owner’s database', () => {
    for (const other of [
      'core_db',
      'cms_db',
      'hr_db',
      'commerce_db',
      'finance_db',
      'inventory_db',
      'qc_db',
    ]) {
      expect(executable).not.toContain(other);
    }
    expect(baseline).toContain('accounting_db');
  });
});

/**
 * M-4 — THE COUNTER-CASES. Each detector below is proved on a synthetic input that MUST be
 * flagged and on one that MUST NOT, because the failure mode of a static guard is not "it saw
 * nothing" but "it could not have seen anything".
 */
describe('the detectors themselves (counter-cases that MUST be flagged)', () => {
  it('flags a file-written COMMIT and a ROLLBACK, but ignores a PL/pgSQL BEGIN … END', () => {
    expect(TRANSACTION_CONTROL.test(executableText('CREATE TABLE x ();\nCOMMIT;\n'))).toBe(true);
    expect(TRANSACTION_CONTROL.test(executableText('BEGIN;\nSELECT 1;\nROLLBACK;\n'))).toBe(true);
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

  it('flags `ALTER TYPE` in any spelling that could mutate an enum', () => {
    expect(ALTER_TYPE.test(executableText(`ALTER TYPE "EntryStatus" ADD VALUE 'X';`))).toBe(true);
    expect(ALTER_TYPE.test(executableText('-- ALTER TYPE is forbidden\nSELECT 1;'))).toBe(false);
  });

  it('measures statement order, so a preflight moved below the DDL is flagged', () => {
    const moved = 'CREATE TABLE "t" ("id" UUID);\nDO $p$ BEGIN END $p$;';
    expect(statements(moved)[0]).toContain('CREATE TABLE');
    expect(stripComments(moved).trim().startsWith('DO $p$')).toBe(false);
    expect(statements('DO $p$ BEGIN END $p$;')).toHaveLength(1);
  });

  it('reads a foreign key and its delete action, so a wrong action cannot hide', () => {
    const detect = (sql: string): string[] => [...sql.matchAll(ADD_FOREIGN_KEY)].map((m) => m[2]);
    const readsDelete = (sql: string): string[] =>
      [...sql.matchAll(DELETE_ACTION)].map((m) => m[1]);
    expect(
      detect(
        'ALTER TABLE "accounting_book" ADD CONSTRAINT "accounting_book_legal_entity_id_fkey" FOREIGN KEY ("legal_entity_id") REFERENCES "accounting_legal_entity"("id") ON DELETE RESTRICT;'
      )
    ).toEqual(['accounting_book_legal_entity_id_fkey']);
    expect(readsDelete('... ON DELETE CASCADE;')).toEqual(['CASCADE']);
    expect(detect('CREATE TABLE "accounting_book" ("id" UUID);')).toEqual([]);
  });

  it('reads a CHECK class, so an invented constraint is a failure rather than an extra', () => {
    const names = (sql: string): string[] => [...sql.matchAll(ADD_CHECK)].map((m) => m[2]);
    expect(
      names(
        'ALTER TABLE "accounting_journal_line" ADD CONSTRAINT "accounting_journal_line_invented_check" CHECK ("debit" >= 0);'
      )
    ).toEqual(['accounting_journal_line_invented_check']);
    expect(names('CREATE TABLE "accounting_journal_line" ("id" UUID);')).toEqual([]);
  });
});
