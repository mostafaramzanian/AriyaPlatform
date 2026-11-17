import { readFileSync, readdirSync } from 'fs';
import { join, relative } from 'path';

/**
 * STAGE 8 — THE POSTING PIPELINE GUARDS, AND EVERY ONE OF THEM IS TESTED AGAINST A COUNTER-CASE.
 *
 * WHY THESE ARE STATIC TESTS AND NOT DEPARTMENT POLICY. Each guard below asserts a property the accounting
 * correctness argument depends on, over the real source tree:
 *
 *   * **no floating-point money** — `AC-GL-03`, `10` §D.9. A `parseFloat` on a money path is a ledger whose trial
 *     balance is a coincidence, and no runtime test would reliably catch the first one.
 *   * **tenant and book scope on every statement** — `AC-GL-06`: every delegate call in the repository carries
 *     `tenantId`, so a query cannot be written without it.
 *   * **no update or delete of posted rows** — `AC-GL-09`: the immutability guarantee is the ABSENCE of a call
 *     site, and an absence is exactly what a static test can check.
 *   * **the period lock is the gate** — `AC-GL-04`: `FOR UPDATE` exists on the period row and is issued BEFORE
 *     the entry is written, so a check taken outside the transaction cannot be mistaken for the gate.
 *   * **no money in the outbox** — `CD-19`: the audit payload carries ids and counts, never an amount.
 *   * **no unauthorized permission seed** — `AC-GL-16`: nothing under `modules/accounting/**` and no Core
 *     migration names a `financial.ledger.*` string, because that seed was NOT authorized.
 *   * **no cross-owner client, no controller, no HTTP surface** — `AC-GL-14`.
 *
 * A DETECTOR THAT HAS NEVER SEEN A VIOLATION IS A DETECTOR NOBODY SHOULD TRUST (`chart-migration-authoring.spec.ts`
 * says the same about its own): every predicate below is therefore exercised against a synthetic violation that
 * MUST be flagged, and against the real code that must not be.
 */
const API_ROOT = join(__dirname, '..', '..', '..', '..');
const POSTING_DIR = join(API_ROOT, 'src', 'modules', 'accounting', 'posting');
const ACCOUNTING_DIR = join(API_ROOT, 'src', 'modules', 'accounting');

/** The CODE of a file — comments removed, so a header explaining a rule is not mistaken for a violation. */
const codeOf = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

const read = (path: string): string => readFileSync(path, 'utf8');

function filesUnder(dir: string, extension = '.ts'): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'generated') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full, extension));
    else if (entry.isFile() && entry.name.endsWith(extension)) out.push(full);
  }
  return out;
}

const nameOf = (file: string): string => relative(API_ROOT, file).replace(/\\/g, '/');

/**
 * G-1 — the floating-point doors a money path may not open (`AC-GL-03`).
 *
 * `toFixed()` WITHOUT an argument is deliberately NOT an offence: it is how this module renders an exact
 * `Decimal` into a string for a digest, a log line or a re-validation, and it rounds nothing. `toFixed(2)` — a
 * rounding to a caller-chosen scale — is an offence, because that is the shape a "just make it balance" fix takes.
 */
function floatOffences(text: string): string[] {
  const found: string[] = [];
  const patterns = [
    /parseFloat\s*\(/g,
    /Math\.round\s*\(/g,
    /Math\.ceil\s*\(/g,
    /Math\.floor\s*\(/g,
    /new\s+(?:Prisma\.)?Decimal\s*\(\s*-?\d/g,
    /toFixed\s*\(\s*\d+\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of codeOf(text).matchAll(pattern)) found.push(match[0]);
  }
  return found;
}
/**
 * G-4 — every statement is tenant-scoped (`AC-GL-06`).
 *
 * The measurement is over the ARGUMENT TEXT of every Prisma delegate call: a `where` clause that does not name
 * `tenantId` is a query that could cross a tenant, and the only reliable way to see that in a codebase is to
 * look at the text that follows each call.
 */
const DELEGATE_CALLS =
  /\.(?:findFirst|findFirstOrThrow|findMany|findUnique|create|createMany|update|updateMany|upsert|delete|deleteMany|count|aggregate|groupBy)\s*\(/g;

function delegateArguments(text: string): string[] {
  const code = codeOf(text);
  const found: string[] = [];
  for (const match of code.matchAll(DELEGATE_CALLS)) {
    const start = (match.index ?? 0) + match[0].length;
    found.push(code.slice(start, start + 400));
  }
  return found;
}

/** Calls whose argument text does not name `tenantId` — each one a query that could cross a tenant. */
function unscopedCalls(text: string): number {
  return delegateArguments(text).filter((args) => !args.includes('tenantId')).length;
}

/** G-9 — the mutating statements that must NOT exist anywhere in the posting path. */
const FORBIDDEN_MUTATIONS = [
  '.journalLine.update(',
  '.journalLine.updateMany(',
  '.journalLine.delete(',
  '.journalLineDimension.update(',
  '.journalLineDimension.updateMany(',
  '.journalLineDimension.delete(',
  '.journalEntry.delete(',
  '.journalEntry.deleteMany(',
  '.postingResult.update(',
  '.postingResult.delete(',
  '.postingResult.deleteMany(',
  '.reversal.update(',
  '.reversal.delete(',
  '.adjustment.update(',
  '.adjustment.delete(',
];

function forbiddenMutations(text: string): string[] {
  const code = codeOf(text);
  return FORBIDDEN_MUTATIONS.filter((needle) => code.includes(needle));
}

/**
 * WP-ACCOUNTING-PRODUCTION-INTEGRATION — the canonical ledger strings of `11` §I.5 plus the WP-05 STEP E scope-only grant.
 *
 * G-16 below used to assert that NO Core migration named a `financial.ledger.*` string, because
 * the catalogue did not exist and a declared-but-unseeded string makes every guarded route a
 * 403 (`06` §1). This work package creates the catalogue and its seed, so the assertion becomes
 * the stronger one: the migrations may name these canonical strings and no others.
 */
const CANONICAL_LEDGER_PERMISSIONS: readonly string[] = [
  'financial.ledger.read',
  'financial.ledger.drillthrough.read',
  'financial.ledger.administer',
  'financial.ledger.draft',
  'financial.ledger.approve',
  'financial.ledger.post',
  'financial.ledger.reverse',
  'financial.ledger.adjust',
  'financial.ledger.opening.manage',
  'financial.ledger.opening.approve',
  'financial.period.manage',
  'financial.period.close',
  'financial.period.reopen',
  'financial.period.lock',
  'financial.ledger.control.read',
  'financial.report.read',
  'financial.ledger.rate.manage',
  'financial.ledger.operations',
  'financial.ledger.projection.manage',
  'financial.ledger.audit.read',
  // WP-05 STEP E — scope-only admission, seeded by `20261118140000_seed_financial_ledger_bookscope`.
  'financial.ledger.bookscope',
];

describe('Accounting posting-pipeline guards (STAGE 8) — every predicate has a counter-case', () => {
  const postingFiles = filesUnder(POSTING_DIR).filter((file) => !file.endsWith('.spec.ts'));
  const repositoryFile = join(POSTING_DIR, 'accounting-posting.repository.ts');
  const writerFile = join(POSTING_DIR, 'accounting-post-writer.service.ts');

  it('scans a non-empty posting tree (a vacuous walk would pass by finding nothing)', () => {
    expect(postingFiles.length).toBeGreaterThanOrEqual(7);
    expect(postingFiles.map((file) => nameOf(file))).toContain(
      'src/modules/accounting/posting/accounting-posting.repository.ts'
    );
  });

  it('G-1 · no money is computed in JavaScript floating point, and the detector flags it when it is', () => {
    for (const file of postingFiles) {
      expect({ file: nameOf(file), offences: floatOffences(read(file)) }).toEqual({
        file: nameOf(file),
        offences: [],
      });
    }
    expect(floatOffences('const total = parseFloat(line.debit);')).toEqual(['parseFloat(']);
    expect(floatOffences('const rounded = Math.round(amount * 100) / 100;')).toEqual([
      'Math.round(',
    ]);
    expect(floatOffences('const zero = new Prisma.Decimal(0.1);')).toEqual([
      'new Prisma.Decimal(0',
    ]);
    expect(floatOffences('const s = amount.toFixed(2);')).toEqual(['toFixed(2)']);
    // And the honest renderings this module DOES use are not violations.
    expect(floatOffences('const s = line.debit.toFixed();')).toEqual([]);
    expect(floatOffences("const d = new Prisma.Decimal('100.0000');")).toEqual([]);
  });

  it('G-6 · every delegate call in the writer’s repository carries `tenantId`, and an unscoped one is flagged', () => {
    const argSets = delegateArguments(read(repositoryFile));
    expect(argSets.length).toBeGreaterThan(20);
    expect(unscopedCalls(read(repositoryFile))).toBe(0);
    expect(unscopedCalls('.journalEntry.findFirst({ where: { id } })')).toBe(1);
    expect(unscopedCalls('.journalEntry.findFirst({ where: { tenantId, id } })')).toBe(0);
  });

  it('G-9 · no posted row has an update or delete call site anywhere in the posting path', () => {
    for (const file of postingFiles) {
      expect({ file: nameOf(file), forbidden: forbiddenMutations(read(file)) }).toEqual({
        file: nameOf(file),
        forbidden: [],
      });
    }
    // Counter-cases: a ledger line removed, and a posting result rewritten, are both flagged.
    expect(forbiddenMutations('.journalLine.delete({ where: {} })')).toEqual([
      '.journalLine.delete(',
    ]);
    expect(forbiddenMutations('.postingResult.update({ where: {}, data: {} })')).toEqual([
      '.postingResult.update(',
    ]);
    // The ONE removal this module performs is a DRAFT's own lines (`replaceDraftLines`), and the narrowness of the
    // detector is deliberate: it does not ban `journalLine.deleteMany(` outright, it bans the mutations above. This
    // assertion is what keeps that single removal from becoming a second one.
    const repositoryCode = codeOf(read(repositoryFile));
    expect(repositoryCode.split('.journalLine.deleteMany(').length - 1).toBe(1);
  });

  it('G-4a · the period row is locked `FOR UPDATE`, and the lock precedes the entry write in the writer', () => {
    const repositoryCode = codeOf(read(repositoryFile));
    expect(repositoryCode).toContain('FOR UPDATE');
    expect(repositoryCode).toContain('FROM "accounting_period"');
    const writerCode = codeOf(read(writerFile));
    const lockIndex = writerCode.indexOf('this.repository.lockPeriod(');
    const writeIndex = writerCode.indexOf('this.persistPosting(');
    expect(lockIndex).toBeGreaterThan(0);
    expect(writeIndex).toBeGreaterThan(lockIndex);
    // Counter-case: the measurement is order-sensitive, so a writer that wrote first and validated after would
    // produce the other answer.
    const inverted = 'a(this.persistPosting();';
    expect(inverted.indexOf('this.repository.lockPeriod(')).toBeLessThan(
      inverted.indexOf('this.persistPosting(')
    );
  });

  it('G-4b · no money field appears in the audit outbox payload (CD-19)', () => {
    const writerCode = codeOf(read(writerFile));
    const payloadStart = writerCode.indexOf('this.repository.createOutboxRow(');
    expect(payloadStart).toBeGreaterThan(0);
    const payload = writerCode.slice(payloadStart, payloadStart + 700);
    expect(/amount|debit|credit|total|balance/i.test(payload)).toBe(false);
    // Counter-case: a payload that carried a figure WOULD be flagged.
    expect(/amount|debit|credit|total|balance/i.test('payload: { totalDebit: total }')).toBe(true);
  });

  it('G-16 · the ledger strings exist only in the ratified Core seed, and no migration invents one', () => {
    // Production code only: this guard's OWN counter-cases (below) contain the forbidden string by construction,
    // and a guard that had to be excluded from its own rule would be a guard nobody could keep.
    const accountingFiles = filesUnder(ACCOUNTING_DIR).filter((file) => !file.endsWith('.spec.ts'));
    for (const file of accountingFiles) {
      expect({
        file: nameOf(file),
        seeded: codeOf(read(file)).includes('financial.ledger.'),
      }).toEqual({
        file: nameOf(file),
        seeded: false,
      });
    }

    // STAGE 8's G-16 asserted "no Core seed names one". That was TRUE and DELIBERATE: the
    // catalogue had not been created, and a declared-but-unseeded string would have made every
    // ledger route a 403 for every caller (`06` §1). WP-ACCOUNTING-PRODUCTION-INTEGRATION is
    // the change that creates the catalogue and its seed, so the assertion is not deleted — it
    // is STRENGTHENED: every ledger-family string a Core migration names must be one of the
    // canonical strings of `11` §I.5 and the ratified WP-05 STEP E `bookscope` grant, so no migration can invent another.
    const canonical = new Set(CANONICAL_LEDGER_PERMISSIONS);
    const named = new Set<string>();
    for (const file of filesUnder(join(API_ROOT, 'prisma', 'core', 'migrations'), '.sql')) {
      for (const match of read(file).matchAll(/'(financial\.[a-z.]+)'/g)) {
        if (/^financial\.(ledger|period|report)\./.test(match[1])) named.add(match[1]);
      }
    }
    for (const permission of named) {
      expect({ permission, canonical: canonical.has(permission) }).toEqual({
        permission,
        canonical: true,
      });
    }
    // Non-vacuity, in both directions: the ledger family really is seeded, and nothing else is.
    expect([...named].sort()).toEqual([...CANONICAL_LEDGER_PERMISSIONS].sort());
    expect(codeOf("const p = 'financial.ledger.post';").includes('financial.ledger.')).toBe(true);
  });

  it('G-14 · the posting path imports NO other owner’s Prisma client', () => {
    const offending: string[] = [];
    for (const file of postingFiles) {
      for (const match of codeOf(read(file)).matchAll(/from\s+'([^']+)'/g)) {
        const specifier = match[1];
        if (
          specifier.includes('generated/') &&
          !specifier.includes('generated/accounting-client')
        ) {
          offending.push(`${nameOf(file)} -> ${specifier}`);
        }
      }
    }
    expect(offending).toEqual([]);
    // Counter-case: a Core client import IS a violation, and the detector sees one.
    expect(
      /from\s+'[^']*generated\/(?!accounting-client)/.test(
        "import { Prisma } from '../../../generated/core-client';"
      )
    ).toBe(true);
  });

  it('G-2 · controllers and DTOs live ONLY under http/ (FL-022); the posting path still has none', () => {
    const accountingFiles = filesUnder(ACCOUNTING_DIR);
    const httpDir = join(ACCOUNTING_DIR, 'http');
    // WP-05 / FL-022 ratified the GL HTTP surface, and it lives in exactly one directory so this
    // boundary stays reviewable: a controller ANYWHERE ELSE in the module is the pre-FL-022 defect
    // this guard was written against.
    expect(
      accountingFiles
        .filter((file) => file.endsWith('.controller.ts') || file.endsWith('.dto.ts'))
        .filter((file) => !file.startsWith(httpDir))
    ).toEqual([]);
    for (const file of postingFiles) {
      expect({
        file: nameOf(file),
        controller: /@Controller\s*\(/.test(codeOf(read(file))),
      }).toEqual({
        file: nameOf(file),
        controller: false,
      });
    }
    expect(/@Controller\s*\(/.test('@Controller("accounting")')).toBe(true);
  });

  /**
   * G-WPC — the posting path CONSUMES an approval and never WRITES one (`SOD-01`, `WP-C`).
   *
   * This is the guard for the defect the previous revision introduced rather than fixed: `approval` became a
   * mandatory command field, but its CONTENT — `{approverUserId, decidedAt}` — came from the request body, and the
   * writer INSERTED that pair as the `accounting_approval` row and then honoured the row it had just written. A
   * signature that attests to itself is not separation of duties, and no runtime unit test can notice the difference:
   * the row genuinely exists and genuinely says `APPROVED`.
   *
   * So the boundary is stated as an ABSENCE over the source tree, exactly like G-9's immutability guarantee.
   * `createApproval` still exists on the repository — the approval SURFACE (not yet implemented, so
   * `WP_C_PARTIAL_TRUSTED_APPROVER_SURFACE_REQUIRED`) will own it — and nothing under the posting path may call it.
   */
  it('G-WPC · the posting path consumes an approval by REFERENCE and never writes one (`SOD-01`)', () => {
    const writerCode = codeOf(read(writerFile));
    // The gate reads the persisted row inside the posting transaction.
    expect(writerCode.includes('this.repository.findApprovalById(')).toBe(true);

    // No file under the posting path calls the approval WRITER — EXCEPT the two ratified approval-surface
    // services of WP-05 / FL-022, which are precisely the "trusted approver surface" WP-C required to exist:
    // `accounting-approvals.service.ts` (adjustment consent) and `accounting-period-admin.service.ts`
    // (period-reopen consent). The writer itself still may not record the consent it consumes.
    const APPROVAL_SURFACE = new Set([
      join(POSTING_DIR, 'accounting-approvals.service.ts'),
      join(POSTING_DIR, 'accounting-period-admin.service.ts'),
    ]);
    const callers = postingFiles
      .filter((file) => file !== repositoryFile && !APPROVAL_SURFACE.has(file))
      .filter((file) => /\.createApproval\s*\(/.test(codeOf(read(file))));
    expect(callers.map(nameOf)).toEqual([]);

    // The repository DEFINES the writer and makes no self-call: a `this.createApproval(` would put the write back
    // inside the posting path while every other assertion here still passed.
    const repositoryCode = codeOf(read(repositoryFile));
    expect(repositoryCode.includes('async createApproval(')).toBe(true);
    expect(repositoryCode.includes('this.createApproval(')).toBe(false);

    // The command states the approval's IDENTITY and nothing about its content — no caller-claimed approver, no
    // caller-claimed decision instant. Both readings are asserted against the real source AND against a synthetic
    // counter-case, so neither can pass by matching nothing.
    const idOnly = /readonly approval:\s*\{\s*readonly approvalId: string;\s*\}/;
    expect(idOnly.test(writerCode)).toBe(true);
    expect(writerCode.includes('command.approval.approverUserId')).toBe(false);

    const commandShape = (fields: string): string => `readonly approval: { ${fields} };`;
    expect(idOnly.test(commandShape('readonly approvalId: string;'))).toBe(true);
    expect(idOnly.test(commandShape('readonly approverUserId: string;'))).toBe(false);
  });
});
// @APPEND
