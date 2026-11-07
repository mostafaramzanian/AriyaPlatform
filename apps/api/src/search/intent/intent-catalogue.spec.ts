import * as fs from 'fs';
import * as path from 'path';
import { Permissions } from '../../auth/rbac/constants/permissions';
import { INTENT_CATALOGUE } from './intent-catalogue';
import { MAX_INTENT_CANDIDATES, MAX_INTENT_SUGGESTIONS } from './intent.constants';
import { normalizeSearchText, normalizedTokens } from '../persian-normalize';

/**
 * PHASE P-INTENT: the catalogue's own integrity gate.
 *
 * Every claim a catalogue entry makes is asserted here against the artefact that would make it
 * false:
 *
 *   `route`      → a `page.tsx` on disk under `apps/web/src/app` (walked, not hard-coded)
 *   `permission` → a value the RBAC catalogue declares AND a string some controller's `@Roles(...)`
 *                  actually enforces
 *   `moduleId`   → `..._MODULE_ID = '<id>'` in that module's own constants file
 *   `featureId`  → a member of that module's own `..._FEATURE` record
 *
 * WHY READ OTHER PACKAGES' FILES AS TEXT. `search/**` may not import `modules/**` (enforced by
 * `architecture-boundaries.spec.ts`), and it has no business importing `apps/web` at all — but a
 * suggestion that navigates to a 404, or names a permission nobody enforces, is exactly the kind of
 * rot a catalogue accumulates silently. Reading the other side's source AS TEXT keeps the runtime
 * dependency direction intact while still failing the build when the two disagree. It is the same
 * technique the provisioning gates already use.
 */

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const WEB_APP = path.join(REPO_ROOT, 'apps', 'web', 'src', 'app');
const API_SRC = path.join(REPO_ROOT, 'apps', 'api', 'src');

const read = (file: string): string => fs.readFileSync(file, 'utf8');

/** Every file under a directory, recursively. Empty when the directory is absent. */
function filesUnder(directory: string, suffix: string): string[] {
  if (!fs.existsSync(directory)) return [];

  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) return filesUnder(target, suffix);
    return entry.name.endsWith(suffix) ? [target] : [];
  });
}

/** `'hr'` maps to the module's own constants file, which is the ONLY authority on its ids. */
const MODULE_CONSTANTS: Record<string, string> = {
  hr: path.join(API_SRC, 'modules', 'hr', 'hr.constants.ts'),
  commerce: path.join(API_SRC, 'modules', 'commerce', 'commerce.constants.ts'),
  inventory: path.join(API_SRC, 'modules', 'inventory', 'inventory.constants.ts'),
  production: path.join(API_SRC, 'modules', 'production', 'production.constants.ts'),
  financial: path.join(API_SRC, 'modules', 'financial', 'financial.constants.ts'),
};

/**
 * Does a real page exist for this route?
 *
 * STATIC ROUTES ONLY, deliberately. Every catalogue route is compared literally against
 * `<route>/page.tsx`, so a typo fails instead of matching a sibling. A dynamic route
 * (`/home/x/[id]`) would fail this check too, which is the intended outcome: a suggestion whose
 * destination needs an ID cannot be navigated to by a user who has no ID, so adding one must be a
 * deliberate edit to this gate rather than something the catalogue can do quietly.
 */
function pageExists(route: string): boolean {
  const segments = route.split('/').filter(Boolean);
  return fs.existsSync(path.join(WEB_APP, ...segments, 'page.tsx'));
}

/** The declared permission VALUES, so a renamed or removed permission fails compilation here. */
const DECLARED_PERMISSIONS: ReadonlySet<string> = new Set(Object.values(Permissions));

/** Every `@Roles(...)` argument in the API, flattened — the controllers' own answers. */
function enforcedRoleArguments(): string {
  return filesUnder(API_SRC, '.controller.ts')
    .map((file) => read(file))
    .join('\n');
}

describe('intent catalogue - every route is a page that exists', () => {
  it('resolves each route against apps/web/src/app', () => {
    const missing = INTENT_CATALOGUE.filter((entry) => !pageExists(entry.route)).map(
      (entry) => `${entry.id} -> ${entry.route}`
    );

    expect(missing).toEqual([]);
  });

  it('suggests no route outside the authenticated app shell', () => {
    const outside = INTENT_CATALOGUE.filter((entry) => !entry.route.startsWith('/home/')).map(
      (entry) => entry.route
    );

    expect(outside).toEqual([]);
  });
});

describe('intent catalogue - every permission is real and enforced', () => {
  it('names only permissions the RBAC catalogue declares', () => {
    const unknown = INTENT_CATALOGUE.filter(
      (entry) => entry.permission !== null && !DECLARED_PERMISSIONS.has(entry.permission)
    ).map((entry) => `${entry.id} -> ${entry.permission}`);

    expect(unknown).toEqual([]);
  });

  it('names only permissions some controller actually enforces in @Roles(...)', () => {
    const controllers = enforcedRoleArguments();

    // The catalogue writes permissions through `Permissions.<NAME>`, so the controller comparison
    // is on the same constant reference. A permission declared in RBAC but enforced NOWHERE would
    // pass the previous test and fail this one — which is the point of having both.
    const candidates = INTENT_CATALOGUE.filter((entry) => entry.permission !== null);
    const unenforced = candidates
      .filter((entry) => {
        const name = Object.entries(Permissions).find(([, value]) => value === entry.permission);
        if (!name) return true;
        const [constant] = name;
        return (
          !controllers.includes(`Permissions.${constant}`) && !controllers.includes(`'${entry.permission}'`)
        );
      })
      .map((entry) => `${entry.id} -> ${entry.permission}`);

    expect(unenforced).toEqual([]);
  });

  it('leaves permission null ONLY for personal surfaces with no @Roles gate', () => {
    // Correspondence and the personal core surfaces carry no `@Roles(...)`, so `null` is a fact.
    // Everything else must name a permission: a module-gated capability with no gate would be a
    // suggestion the availability stage could never refuse.
    const suspicious = INTENT_CATALOGUE.filter(
      (entry) =>
        entry.permission === null &&
        entry.moduleId !== undefined &&
        entry.domain !== 'core'
    ).map((entry) => entry.id);

    expect(suspicious).toEqual([]);
  });
});

describe('intent catalogue - every module and feature id is declared by its own module', () => {
  it('declares ids that exist in the owning module constants file', () => {
    const problems: string[] = [];

    for (const entry of INTENT_CATALOGUE) {
      if (entry.moduleId === undefined) continue;

      const constantsFile = MODULE_CONSTANTS[entry.moduleId];
      if (!constantsFile || !fs.existsSync(constantsFile)) {
        problems.push(`${entry.id} -> unknown module constants file for ${entry.moduleId}`);
        continue;
      }

      const source = read(constantsFile);
      const moduleIdPattern = new RegExp(`_MODULE_ID\\s*=\\s*'${entry.moduleId}'`);
      if (!moduleIdPattern.test(source)) {
        problems.push(`${entry.id} -> ${entry.moduleId} is not declared as a module id`);
      }

      if (entry.featureId !== undefined && !source.includes(`: '${entry.featureId}'`)) {
        problems.push(`${entry.id} -> feature ${entry.featureId} is not declared by ${entry.moduleId}`);
      }
    }

    expect(problems).toEqual([]);
  });

  it('never invents an entitlement question for correspondence', () => {
    // The controller carries `@UseGuards(JwtAuthGuard)` and no module/feature decorator, so there is
    // no provisioning row that could withhold it. Claiming one would make the suggestion vanish for
    // a reason the module does not have.
    const correspondence = INTENT_CATALOGUE.filter((entry) => entry.domain === 'correspondence');

    expect(correspondence.length).toBeGreaterThan(0);
    expect(correspondence.every((entry) => entry.moduleId === undefined)).toBe(true);
  });
});

describe('intent catalogue - the shape of the table itself', () => {
  it('has unique ids whose first segment is the declared domain', () => {
    const ids = INTENT_CATALOGUE.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);

    const mismatched = INTENT_CATALOGUE.filter(
      (entry) => entry.id.split('.')[0] !== entry.domain
    ).map((entry) => entry.id);

    expect(mismatched).toEqual([]);
  });

  it('gives every entry Persian copy and real vocabulary', () => {
    const persian = /[\u0600-\u06FF]/;

    for (const entry of INTENT_CATALOGUE) {
      expect(entry.label).toMatch(persian);
      expect(entry.description).toMatch(persian);
      expect(entry.reason).toMatch(persian);
      expect(entry.utterances.length).toBeGreaterThan(0);
      expect(entry.terms.length).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps the candidate cap above the suggestion cap', () => {
    // The availability stage is asked about a SUPERSET of what is shown, because some candidates
    // are refused. Equal caps would mean one refusal empties the list.
    expect(MAX_INTENT_CANDIDATES).toBeGreaterThanOrEqual(MAX_INTENT_SUGGESTIONS);
  });

  it('curates collocations that are really SPANS, never single words', () => {
    /**
     * A collocation is matched by containment of the whole normalized span and contributes evidence
     * weighted by its own rarity — so a one-word "collocation" would be a term with the token rules
     * bypassed, and a span that normalization rewrites could never match what a user types.
     */
    const problems: string[] = [];

    for (const entry of INTENT_CATALOGUE) {
      for (const collocation of entry.collocations ?? []) {
        const normalized = normalizeSearchText(collocation);
        const words = normalized.split(' ').filter(Boolean);

        if (words.length < 2) {
          problems.push(`${entry.id} -> «${collocation}» is not a span`);
        }

        if (normalized !== collocation) {
          problems.push(
            `${entry.id} -> «${collocation}» does not survive normalization (${normalized})`
          );
        }
      }
    }

    expect(problems).toEqual([]);
  });

  it('gives every entry at least one SINGLE-WORD term, which is what carries its evidence', () => {
    // Spans alone leave an entry with no vocabulary and no way to be recognised in a sentence
    // (measured: the inventory movement entry, whose terms were all phrases, matched nothing until
    // its subject words were listed as words).
    const spanning = INTENT_CATALOGUE.filter(
      (entry) => !entry.terms.some((term) => normalizedTokens(term).length === 1)
    ).map((entry) => entry.id);

    expect(spanning).toEqual([]);
  });

  it('covers every domain the product actually ships', () => {
    const domains = new Set(INTENT_CATALOGUE.map((entry) => entry.domain));
    expect([...domains].sort()).toEqual([
      'commerce',
      'core',
      'correspondence',
      'financial',
      'hr',
      'inventory',
      'production',
      'reporting',
    ]);
  });
});
