import { readFileSync, readdirSync } from 'fs';
import { join, relative } from 'path';

/**
 * STAGE 7 — THE POSTING-PORT GUARD (the bridge-module rule of `05` §7).
 *
 * THE RULE. A consumer that needs a journal entry posted does not reach into the ledger. It depends
 * on `ACCOUNTING_POSTING_PORT` — the consumer-side interface `10` §E.1.1 names — and its own
 * service. Concretely, a bridge module (any module under `src/modules/<consumer>/…accounting-posting…`)
 * may import the port and ITS OWN code, and must never import the Accounting client, the Accounting
 * Prisma service/module, or any other path under `src/modules/accounting/`. The reason is the one
 * `05` §6 gives for contracts in the other direction: an import of the client makes the consumer a
 * second writer with a second transaction boundary, and the ledger's guarantees (balance, period
 * gate, idempotency, provenance) live inside the ONE writer's transaction, not in the tables.
 *
 * WHY THIS ALSO GUARDS THE ABSENCE OF THE PORT. Stage 7 ships no posting engine and no port
 * binding, so today the guard's measured answer is "nobody names the port, and no consumer touches
 * the ledger". That absence is asserted as a DECLARED list rather than as a hard-coded zero, so the
 * change that ships the port and the first bridge must edit this file in the same review — the
 * moment a consumer claims the port, the count goes 0 → 1 visibly. Both directions are checked: an
 * undeclared consumer fails, and a declared consumer that no longer exists fails.
 *
 * THE DETECTORS ARE TESTED ON COUNTER-CASES (`M-4`'s precedent): a synthetic bridge that imports
 * the client MUST be flagged, and one that imports only the port MUST NOT be.
 */
const API_ROOT = join(__dirname, '..', '..', '..');
const SRC = join(API_ROOT, 'src');

/** The contracted consumer-side token (`10` §E.1.1). */
const POSTING_PORT_TOKEN = 'ACCOUNTING_POSTING_PORT';

/**
 * The declared set of files that name the port. Empty in Stage 7, by scope; in Stage 8 the PORT ITSELF is the one
 * file that names the token — the Accounting-side implementation (`accounting-posting.adapter.ts`) implements the
 * interface without naming the token, and the token stays UNBOUND, so no consumer exists yet. The moment a bridge
 * module claims the port, its path must be added here, and a reviewer sees the count change.
 */
const DECLARED_PORT_CONSUMERS: string[] = [
  'src/modules/accounting/posting/accounting-posting.port.ts',
  /**
   * WP-G — THE FIRST REAL CONSUMER, and the count moved visibly (1 → 2) in the change that introduced it.
   *
   * `FinancialAccountingPostingBridge` is the neutral bridge `05` §7 asks for: it injects the token, maps the
   * source's durable vocabulary onto the port field by field, and imports nothing else from this context. The
   * token is still UNBOUND in every composition root, because `G-3` found no Financial operation that can
   * produce a balanced posting request (no register, no event→account rule, no amount on the check-request
   * header). A consumer existing and a consumer being wired are different facts, and this list records the
   * first without claiming the second.
   */
  'src/bridges/financial-accounting-posting/financial-accounting-posting.bridge.ts',
  /**
   * WP-04 — THE BINDING, and the count moves again (2 → 3). `CheckIssuePostingService` is the first
   * source that satisfies `G-3`, so the bridge module now imports `AccountingModule` and binds
   * `ACCOUNTING_POSTING_PORT` to the ONE adapter by `useExisting`. This file names the token and the
   * adapter class; the adapter itself is still provided by `AccountingModule` — no second writer,
   * and no file in `modules/**` names the token.
   */
  'src/bridges/financial-accounting-posting/financial-accounting-posting.module.ts',
];

/**
 * The Accounting context's PRIVATE surface: naming any of these from another business module means
 * the consumer reached past the port. The two composition roots and the health graph are NOT
 * consumers — they are the policy-derived wiring (`runtime-policy.spec.ts` derives what each graph
 * imports), so this guard scopes itself to `src/modules/**`, where a consumer would live.
 */
const ACCOUNTING_PRIVATE = [
  'generated/accounting-client',
  'AccountingPrismaService',
  'accounting-prisma.service',
  'accounting-prisma.module',
  'ACCOUNTING_PRISMA_CLIENT',
];

/** A consumer bridge: its own module's accounting-posting glue. */
const BRIDGE_PATH = /-accounting-postings?\//;

const importsOf = (text: string): string[] =>
  [...text.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);

/**
 * The CODE of a source file — comments removed. A file that MENTIONS a symbol in a comment is not
 * a consumer of it, and a guard that cannot tell the two apart punishes documentation: this
 * repository's own headers name the very paths they forbid. Measured on code, so the declaration
 * below counts consumers and not sentences about them.
 */
const codeOf = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

const isAccounting = (file: string): boolean =>
  relative(SRC, file).replace(/\\/g, '/').startsWith('modules/accounting/');

/** The private names a text's CODE reaches for — the whole detector, so fixtures exercise it. */
const privateReaches = (text: string): string[] =>
  ACCOUNTING_PRIVATE.filter((name) => codeOf(text).includes(name));

/** The port a bridge may import, and nothing else from the Accounting context. */
const PORT_IMPORT = /(?:^|\/)accounting\/posting\/accounting-posting\.port$/;

/**
 * Does this import specifier resolve INTO the Accounting context? Both spellings a consumer can
 * write are recognised (a relative path through `../accounting/…` and an alias through
 * `modules/accounting/…`), because a rule that only recognises one of them is a rule with a door
 * left open.
 */
const reachesAccountingContext = (specifier: string): boolean =>
  specifier.includes('/accounting/') || specifier.includes('modules/accounting');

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

describe('Accounting posting-port guard — a consumer bridge imports the port, never the ledger (05 §7)', () => {
  const files = sourceFiles(SRC);

  it('scans a non-empty source tree (a vacuous walk would pass by finding nothing)', () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it('no business module outside `modules/accounting/**` reaches the Accounting private surface', () => {
    const moduleFiles = files.filter(
      (file) =>
        relative(SRC, file).replace(/\\/g, '/').startsWith('modules/') && !isAccounting(file)
    );
    // Non-vacuity: the walk really visited the business tree.
    expect(moduleFiles.length).toBeGreaterThan(20);
    const violations = moduleFiles
      .map((file) => ({
        file: relative(SRC, file).replace(/\\/g, '/'),
        reached: privateReaches(readFileSync(file, 'utf8')),
      }))
      .filter((entry) => entry.reached.length > 0);
    expect(violations).toEqual([]);
  });

  it('measures the port consumers against the DECLARATION, in both directions', () => {
    const measured = files
      .filter((file) => codeOf(readFileSync(file, 'utf8')).includes(POSTING_PORT_TOKEN))
      .map((file) => relative(API_ROOT, file).replace(/\\/g, '/'))
      .sort();
    expect(measured).toEqual([...DECLARED_PORT_CONSUMERS].sort());
  });

  it('every discovered bridge imports the port and never the client', () => {
    /**
     * WP-04 — THE ONE BINDING MODULE, BY NAME. `useExisting` must name the adapter class, and the
     * module that binds the port must import `AccountingModule`; those two specifiers are legal
     * HERE and nowhere else, so they are declared rather than pattern-matched.
     */
    const BINDING_MODULE =
      'bridges/financial-accounting-posting/financial-accounting-posting.module.ts';
    const BINDING_EXTRA_IMPORTS = new Set([
      '../../modules/accounting/accounting.module',
      '../../modules/accounting/posting/accounting-posting.adapter',
    ]);
    const bridges = files.filter((file) =>
      BRIDGE_PATH.test(relative(SRC, file).replace(/\\/g, '/'))
    );
    for (const bridge of bridges) {
      const text = readFileSync(bridge, 'utf8');
      const name = relative(SRC, bridge).replace(/\\/g, '/');
      expect({ name, reached: privateReaches(text) }).toEqual({ name, reached: [] });
      const allowed = name === BINDING_MODULE ? BINDING_EXTRA_IMPORTS : new Set<string>();
      const accountingImports = importsOf(text).filter(reachesAccountingContext);
      for (const specifier of accountingImports) {
        if (allowed.has(specifier)) continue;
        expect(PORT_IMPORT.test(specifier)).toBe(true);
      }
    }
  });

  describe('the detectors themselves (counter-cases that MUST be flagged)', () => {
    const bridgeImporting = (specifier: string): string => `import { x } from '${specifier}';\n`;

    it('flags a bridge that imports the generated client, the service, the module or the token', () => {
      expect(privateReaches(bridgeImporting('../../../generated/accounting-client'))).toEqual([
        'generated/accounting-client',
      ]);
      expect(
        privateReaches(
          "import { AccountingPrismaService } from '../../accounting/database/accounting-prisma.service';"
        )
      ).toEqual(['AccountingPrismaService', 'accounting-prisma.service']);
      expect(
        privateReaches(bridgeImporting('../../accounting/database/accounting-prisma.module'))
      ).toEqual(['accounting-prisma.module']);
      expect(privateReaches('const x = ACCOUNTING_PRISMA_CLIENT;')).toEqual([
        'ACCOUNTING_PRISMA_CLIENT',
      ]);
    });

    it('does NOT flag a bridge that imports only the port interface', () => {
      const text = bridgeImporting('../../accounting/posting/accounting-posting.port');
      expect(privateReaches(text)).toEqual([]);
      const accountingImports = importsOf(text).filter(reachesAccountingContext);
      expect(accountingImports).toEqual(['../../accounting/posting/accounting-posting.port']);
      for (const specifier of accountingImports) expect(PORT_IMPORT.test(specifier)).toBe(true);
    });

    it('flags a bridge that imports a sibling accounting path that is NOT the port', () => {
      const text = bridgeImporting('../../accounting/accounting.module');
      const accountingImports = importsOf(text).filter(reachesAccountingContext);
      expect(accountingImports).toEqual(['../../accounting/accounting.module']);
      expect(accountingImports.some((specifier) => PORT_IMPORT.test(specifier))).toBe(false);
      expect(reachesAccountingContext('./journal.repository')).toBe(false);
    });

    it('reads the alias spelling too, so an import through `modules/accounting/…` cannot slip past', () => {
      expect(
        reachesAccountingContext('../modules/accounting/posting/accounting-posting.port')
      ).toBe(true);
      expect(PORT_IMPORT.test('../modules/accounting/posting/accounting-posting.port')).toBe(true);
      expect(PORT_IMPORT.test('modules/accounting/accounting.constants')).toBe(false);
    });

    it('does NOT flag a file that merely DOCUMENTS the forbidden path, and does flag code', () => {
      // This repository's own headers name the paths they forbid (`runtime-datasources.ts`
      // announces the port; `health-tokens.ts` explains the token). A detector that punished
      // documentation would have to be turned off in the files that explain the rule.
      expect(privateReaches('// never import generated/accounting-client here')).toEqual([]);
      expect(privateReaches('/* uses ACCOUNTING_PRISMA_CLIENT? no. */')).toEqual([]);
      expect(
        privateReaches("const client = require('../../../generated/accounting-client');")
      ).toEqual(['generated/accounting-client']);
      expect(codeOf('// ACCOUNTING_POSTING_PORT\nconst x = 1;')).not.toContain(POSTING_PORT_TOKEN);
      expect(codeOf('const x = ACCOUNTING_POSTING_PORT;')).toContain(POSTING_PORT_TOKEN);
    });
  });
});
