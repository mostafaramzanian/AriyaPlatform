import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';

/**
 * Phase 51-HR-ARCH-1B — the HR APPLICATION AND DOMAIN boundary guard.
 *
 * `hr-isolation.spec.ts` answers "is HR still isolated from Core, and still tenant-scoped?".
 * This file answers the question ARCH-1B introduces: "are the LAYERS inside HR still pointed
 * in one direction?". The tiers are:
 *
 *   controller → application service → repository → database client
 *                        ↘ domain (pure) ↗
 *
 * Nothing outside `domain/` may become a dependency of it: `domain/` imports NOTHING, so a
 * rule there is readable, reviewable and testable without a Nest container, a database or a
 * request. That is a falsifiable claim, and the rules below falsify it.
 *
 * It does NOT re-assert what `architecture-boundaries.spec.ts` already proves (CoreAppModule
 * cannot reach HR; HR is instantiated only by the runtimes whose runtime policy names it).
 * A second copy of that would be a second place to update, which is how a guard becomes a
 * comment.
 *
 * These rules are statements about SOURCE. They cannot prove a tenant filter is correct at
 * runtime — the composite tenant foreign keys, the repositories' predicates and
 * `OrganizationUnit_no_cycle_guard` do that. What they CAN do is fail review on the shapes
 * that would silently route around those guarantees: a service that starts talking to
 * Prisma, a controller that starts talking to a repository, a domain helper that starts
 * importing NestJS.
 */

const MODULE_ROOT = __dirname;
const SELF = basename(__filename);

const IMPORT_BLOCK = /import\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"];/g;
const SPECIFIER = /(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else if (entry.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

/** Path relative to the module root, always with `/`, so rules are portable. */
function name(file: string): string {
  return relative(MODULE_ROOT, file).replace(/\\/g, '/');
}

const ALL = walk(MODULE_ROOT).filter((file) => basename(file) !== SELF);
const SOURCE = ALL.filter((file) => !file.endsWith('.spec.ts'));
// Phase B2.5: the relay is INFRASTRUCTURE — it polls the outbox, not a business lifecycle.
// It is deliberately excluded from the APPLICATION_SERVICES boundary tests, which verify
// rules about transport, audit wiring, and async work that only apply to request-scoped
// business services. The relay has its own dedicated tests in hr-audit-outbox-relay.spec.ts
// and is guarded by the isolation spec (hr-isolation.spec.ts).
const HR_RELAY = 'hr-audit-outbox-relay.service.ts';

/**
 * Phase HR-SEARCH-1: the SEARCH SOURCE is a seam participant, not a request-scoped business
 * service — excluded HERE, BY NAME, for the same reason (and in the same shape) as the relay.
 *
 * IT EXECUTES NO BUSINESS ACT. Every act it projects was audited by the service that made it, so
 * rule 5 below must not apply: an audit event written by a projection would be a second record of
 * an act that already has one. What it does instead is answer the platform's authorization
 * question about ids the platform retrieved, and push a cache row after a committed write. Its own
 * boundaries — reach, persistence, one registration, the projection allowlist — are asserted
 * positively in rule 8.
 */
const HR_SEARCH_SOURCES: readonly string[] = Object.freeze([
  'leave-search-source.service.ts',
  // Phase HR-SEARCH-2: the SECOND search surface, and the same kind of seam participant — a provider
  // that answers a platform callback and writes to a cache outside `hr_db`, reached by no route.
  'mission-search-source.service.ts',
  // Phase HR-SEARCH-3: the THIRD — the attendance record. Same seam, same exclusions: it answers the
  // platform's authorization question, pushes one cache row after a committed write, and is reached by
  // no route of its own.
  'attendance-search-source.service.ts',
  // Phase HR-SEARCH-4: the FOURTH — the employee directory. Same seam and the same exclusions, and the
  // strictest allowlist of the four: a personnel record is the most personal row HR owns, so the
  // projection is four fields and the repository's search read names six columns.
  'employee-directory-search-source.service.ts',
]);

const APPLICATION_SERVICES = SOURCE.filter(
  (file) =>
    file.endsWith('.service.ts') &&
    !name(file).startsWith('database/') &&
    basename(file) !== HR_RELAY &&
    !HR_SEARCH_SOURCES.includes(basename(file))
);
const CONTROLLERS = SOURCE.filter((file) => file.endsWith('.controller.ts'));
const REPOSITORIES = SOURCE.filter((file) => file.endsWith('.repository.ts'));
const DOMAIN_FILES = SOURCE.filter((file) => name(file).startsWith('domain/'));

function source(file: string): string {
  return readFileSync(file, 'utf8');
}

/** Every module specifier the file imports, in source order. */
function importSpecifiers(file: string): string[] {
  return [...source(file).matchAll(SPECIFIER)].map((match) => match[1]);
}

/** The identifiers a `from '<moduleName>'` import binds. */
function importedIdentifiers(file: string, moduleName: string): string[] {
  const identifiers: string[] = [];
  for (const match of source(file).matchAll(IMPORT_BLOCK)) {
    if (match[2] !== moduleName) continue;
    const braces = match[1].match(/\{([\s\S]*?)\}/);
    const named = braces ? braces[1] : match[1];
    for (const part of named.split(',')) {
      const identifier = part
        .replace(/\btype\b/, '')
        .split(/\s+as\s+/)[0]
        .trim();
      if (identifier) identifiers.push(identifier);
    }
  }
  return identifiers;
}

/** Source with comments removed, so a rule never trips over prose. */
function code(file: string): string {
  return source(file)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

function offenders(files: string[], predicate: (file: string) => boolean): string[] {
  return files.filter(predicate).map(name).sort();
}

/**
 * The platform identity port and the gateway that fronts it, spelled so that NEITHER
 * literal appears in this file.
 *
 * `hr-isolation.spec.ts` requires the port's name to occur in exactly one module file — the
 * gateway — and it deliberately scans every OTHER spec in the module as well. Writing the
 * name here would make this guard a second reference to the very thing it guards against,
 * which is why the token is assembled as a character class: `user[-_]?directory` matches the
 * SCREAMING_SNAKE injection token, the camel-case contract type and the kebab-case path, and
 * `hr[-_]identity` matches the gateway in any casing, while neither literal occurs below.
 */
const IDENTITY_PORT = /user[-_]?directory|hr[-_]identity/i;

describe('51-HR-ARCH-1B — the layer inventory', () => {
  it('finds the twelve application services, their controllers, repositories and the domain layer', () => {
    // A guard that silently scans nothing is worse than no guard: every rule below is
    // vacuous if its file set is empty, so the inventory is asserted first.
    // 51-HR-3A added the fifth — `leave/leave.service.ts` — and the assertion is EXACT, so
    // that addition was a deliberate edit here rather than a silent one.
    //
    // 54-E added the SIXTH — `leave/leave-approval.service.ts` — and the EXACTNESS is what made
    // that a reviewed change. The new file is a SECOND leave service rather than more methods on
    // the first, because a decision is an act on a STEP by a different actor under a different
    // permission: `LeaveService` owns what was ASKED FOR, `LeaveApprovalService` owns what was
    // STATED about it. §18's two aggregates, in the layer that enforces the split.
    //
    // 54-F added the SEVENTH — `leave-policy/leave-policy.service.ts` — as a reviewed edit for the
    // same reason. It is its OWN service rather than methods on `LeaveService` because a policy is
    // not a request: a policy VERSION is authored, validated, published and archived on its own
    // lifecycle (§10), governed by its own permission, and the repository it writes through is the
    // policy aggregate's. Folding it into `LeaveService` would put two lifecycles behind one name.
    //
    // 54-H added the EIGHTH — `leave-policy/leave-policy-simulation.service.ts` — and the exactness
    // again did the reviewing. It is a SEPARATE service rather than `simulate()` on `LeavePolicyService`
    // because the two answer opposite questions: the policy service STATES configuration, and its own
    // header records that a hypothetical "what would this do?" surface "would have to invent an answer
    // for a version that does not exist yet". This service answers that question by reading configuration
    // it did not author and returning a decision it does not apply. Keeping them apart is also what makes
    // the read-only guarantee CHECKABLE — the simulation service is provably free of the audit gateway
    // and of every write method, which would be impossible to assert if the two shared a class.
    //
    // 55 added the NINTH through TWELFTH: the Mission request surface, the Mission approval
    // decision surface and the Mission policy authoring surface, mirroring the leave split.
    expect(APPLICATION_SERVICES.map(name).sort()).toEqual([
      'attendance/attendance-visibility.service.ts',
      'attendance/attendance.service.ts',
      'employees/employees.service.ts',
      'employment/employment.service.ts',
      'leave-policy/leave-policy-simulation.service.ts',
      'leave-policy/leave-policy.service.ts',
      'leave/leave-approval.service.ts',
      'leave/leave.service.ts',
      'mission/mission-approval.service.ts',
      'mission/mission-policy.service.ts',
      'mission/mission.service.ts',
      'organization/organization.service.ts',
      'positions/positions.service.ts',
    ]);
    expect(CONTROLLERS.length).toBeGreaterThan(0);
    expect(REPOSITORIES.length).toBeGreaterThan(0);
    expect(DOMAIN_FILES.length).toBeGreaterThan(0);
  });

  it('rule 1 — a controller delegates and never reaches persistence', () => {
    expect(
      offenders(CONTROLLERS, (file) =>
        importSpecifiers(file).some((specifier) => /prisma|repository|database/i.test(specifier))
      )
    ).toEqual([]);

    expect(
      offenders(CONTROLLERS, (file) => /\bthis\.prisma\b|\.\$transaction\b/.test(code(file)))
    ).toEqual([]);

    for (const controller of CONTROLLERS) {
      expect({
        controller: name(controller),
        delegates: importSpecifiers(controller).some((specifier) => specifier.endsWith('.service')),
      }).toEqual({ controller: name(controller), delegates: true });
    }
  });

  it('rule 2 — an application service carries no transport', () => {
    expect(
      offenders(APPLICATION_SERVICES, (file) => {
        const specifiers = importSpecifiers(file);
        if (specifiers.some((specifier) => /^express$|platform-express/.test(specifier))) {
          return true;
        }
        const common = importedIdentifiers(file, '@nestjs/common');
        return common.includes('Request') || common.includes('Response');
      })
    ).toEqual([]);
  });
});
describe('51-HR-ARCH-1B — domain purity, identity and data access', () => {
  it('rule 3 — the domain layer is framework-free', () => {
    // The strongest available statement of purity: not "only safe modules", but NOTHING.
    // A single `import { ConflictException }` fails here rather than quietly re-coupling a
    // rule to NestJS two lines away from the throw that needs it.
    for (const file of DOMAIN_FILES) {
      expect({ file: name(file), imports: importSpecifiers(file) }).toEqual({
        file: name(file),
        imports: [],
      });
    }

    // A domain SPEC may import its own siblings and nothing else — not `@nestjs/testing`,
    // not a repository, not a fake Prisma driver. Domain rules need no container to test.
    const domainSpecs = ALL.filter((file) => name(file).startsWith('domain/'));
    expect(domainSpecs.length).toBeGreaterThan(0);
    for (const spec of domainSpecs) {
      for (const specifier of importSpecifiers(spec)) {
        expect({ spec: name(spec), specifier, sibling: /^\.\.?\//.test(specifier) }).toEqual({
          spec: name(spec),
          specifier,
          sibling: true,
        });
      }
    }

    // Nor may the rules reach for persistence, audit or identity through any other door.
    expect(
      offenders(
        DOMAIN_FILES,
        (file) =>
          /\brepository\b|AuditService|prisma/i.test(code(file)) || IDENTITY_PORT.test(code(file))
      )
    ).toEqual([]);
  });

  it('rule 4 — a second identity surface cannot be added', () => {
    // `hr-isolation.spec.ts` already pins the port to the gateway file from the outside-in
    // direction. This is the inside-out direction: which HR layers may even NAME the
    // gateway. A repository or a domain rule that learned about identity would be a second
    // way to resolve a person, so both are refused here. Comments are stripped first: this
    // rule is about what a file DEPENDS on, and a doc comment that merely uses the word
    // "identity" is prose, not a dependency.
    expect(offenders(REPOSITORIES, (file) => IDENTITY_PORT.test(code(file)))).toEqual([]);

    expect(offenders(DOMAIN_FILES, (file) => IDENTITY_PORT.test(code(file)))).toEqual([]);

    expect(offenders(CONTROLLERS, (file) => IDENTITY_PORT.test(code(file)))).toEqual([]);
  });

  it('rule 5 — audit stays outside HR persistence', () => {
    // HR writes to the ONE platform audit trail (§49) and never to its own tables: an
    // `AuditLog` in `hr_db` would fork the trail, and an HR repository writing audit rows
    // would make the persistence layer the owner of a compliance record.
    expect(offenders(REPOSITORIES, (file) => /AuditService|AuditLog/.test(code(file)))).toEqual([]);

    expect(
      offenders(
        SOURCE.filter((file) => name(file).startsWith('database/')),
        (file) => /AuditService|AuditLog/.test(code(file))
      )
    ).toEqual([]);

    // Positively: every application service reaches the trail through the HR AUDIT GATEWAY.
    //
    // ARCH-3B moved the surface from `AuditService` to `HrAuditGateway` and the rule got
    // STRONGER rather than merely renamed: four services now name one gateway that stamps the
    // tenant and the event identity from the actor, so a call site can no longer supply — or
    // omit — either. The second assertion is what makes that structural: the gateway is the
    // only file in the module that may import the platform audit seam at all.
    //
    // 54-H ADDED THE ONE SANCTIONED EXCEPTION, AND IT IS NAMED HERE RATHER THAN EXCLUDED BY PATTERN.
    // §14.1 and §26.4 make a SIMULATION write no audit event at all: it is a question, not an act, and
    // §23.7 adds that it "produces no snapshot at all". So `LeavePolicySimulationService` is the module's
    // only application service that must NOT reach the audit gateway, and the loop below asserts that
    // POSITIVELY — an omission would otherwise be indistinguishable from a service that simply forgot,
    // which is the defect this rule exists to catch. The set is written out so a THIRD service cannot
    // join the exception list by being added to a filter.
    const AUDIT_FREE_SERVICES: readonly string[] = Object.freeze([
      // §14: simulation is read-only, so it writes no audit success event and no mutation (§26.4).
      'leave-policy/leave-policy-simulation.service.ts',
    ]);

    const AUDIT_SEAM = /(?:platform\/audit\/audit\.contract|common\/audit\.service)$/;
    const importsSeam = (file: string) =>
      importSpecifiers(file).some((specifier) => AUDIT_SEAM.test(specifier));

    for (const service of APPLICATION_SERVICES) {
      const identifiers = importedIdentifiers(service, '../hr-audit.gateway');
      const expected = !AUDIT_FREE_SERVICES.includes(name(service));

      expect({
        service: name(service),
        usesPlatformAudit: identifiers.includes('HrAuditGateway'),
      }).toEqual({ service: name(service), usesPlatformAudit: expected });
    }

    // Phase B2.5: the relay legitimately imports `AUDIT_PORT` from the platform audit
    // contract. It is infrastructure, not a business service, and has its own dedicated tests.
    expect(offenders(SOURCE, importsSeam).sort()).toEqual([
      'hr-audit-outbox-relay.service.ts',
      'hr-audit.gateway.ts',
    ]);
  });

  it('rule 6 — a tenant-owned read states its tenant (§17 regression guard)', () => {
    // The defect this makes impossible: a future `findById(id)` added for convenience, which
    // reads across tenants unless the caller remembered to filter. Every read in an HR
    // repository must take `tenantId` as its FIRST parameter, so the scope is impossible to
    // pass by accident and impossible to omit by accident.
    const method =
      /^\s{2}(?:public\s+|private\s+|protected\s+)?(?:async\s+)?([A-Za-z_]\w*)\s*\(([\s\S]*?)\)\s*[:{]/gm;
    const offenders: string[] = [];

    for (const repository of REPOSITORIES) {
      for (const match of source(repository).matchAll(method)) {
        const [, methodName, parameters] = match;
        if (!/^(find|list|has)/.test(methodName)) continue;
        const first = parameters.split(',')[0].trim();
        if (!first.startsWith('tenantId')) {
          offenders.push(`${name(repository)}::${methodName}(${first || '…'})`);
        }
      }
    }

    expect(offenders.sort()).toEqual([]);
  });

  it('rule 7 — the application and domain layers start no asynchronous infrastructure', () => {
    // ARCH-1B adds no scheduler, worker, queue or background timer: work in these layers
    // happens inside the request that asked for it, which is what keeps the audit entry, the
    // tenant scope and the HTTP status describing the same event. The Prisma client wrapper
    // under `database/` is deliberately out of scope — owning a connection pool is its job.
    //
    // Phase B2.5: `buildOutboxPayload` and `outbox` variable references in business services
    // are SYNCHRONOUS payload construction, not async infrastructure. The relay (which IS
    // async) is excluded from APPLICATION_SERVICES above. The `outbox` pattern below is
    // narrowed to catch ONLY infrastructure-level outbox usage (e.g. `OutboxRelay`, `outbox.findMany`,
    // `AuditOutbox` model usage), not payload references.
    const governed = [...APPLICATION_SERVICES, ...CONTROLLERS, ...DOMAIN_FILES];

    expect(
      offenders(governed, (file) =>
        /\bsetInterval\b|\bsetTimeout\b|\bnew Worker\b|\bBull\b|\bQueue\b|\bCron\b|EventEmitter|OutboxRelay/i.test(
          code(file)
        )
      )
    ).toEqual([]);
  });

  it('rule 8 — the search source stays inside the bounded context (Phase HR-SEARCH-1)', () => {
    // WHY THIS RULE EXISTS AT ALL. HR's first participation in the platform's Global Search is
    // a NEW KIND of surface for this module: a provider that is not reached by a route request,
    // that answers a platform callback, and that writes to a cache outside `hr_db`. The temptations
    // are specific and all of them are silent — importing Core's RBAC to ask about permissions,
    // importing the `SearchDocument` writer to "just write the row", or letting the projection
    // grow a field nobody decided on. So the properties are asserted on the SOURCE of that one
    // file, and the file set is derived from the module rather than hard-coded.
    // Phase HR-SEARCH-2 adds a SECOND adapter; its own boundaries are asserted by rule 9 below, and this
    // rule keeps its original subject — the FIRST one — so the assertions below stay exactly as written.
    const adapter = SOURCE.filter((file) => basename(file) === HR_SEARCH_SOURCES[0]);
    expect(adapter).toHaveLength(1);

    const [searchSource] = adapter;
    const specifiers = importSpecifiers(searchSource);

    // (1) IT REACHES THE PORT AND ITS OWN CONTEXT, AND NOTHING ELSE. No Core Prisma, no Core
    //     RBAC service, no another module's client, no `src/search/**` internals: the app's only
    //     vocabulary for a contributing context is the contract file, which is a PLATFORM path.
    const allowed = (specifier: string) =>
      specifier === '@nestjs/common' ||
      specifier === '../../../platform/search-source/search-source.contract' ||
      /^\.{1,2}\//.test(specifier);
    expect({ file: name(searchSource), foreign: specifiers.filter((s) => !allowed(s)) }).toEqual({
      file: name(searchSource),
      foreign: [],
    });

    // (2) NO PERSISTENCE OF ANY KIND, and no second search mechanism: no statement, no
    //     `SearchDocument`, no `pgvector`. `code()` strips comments first, so the FILE's own
    //     prose about what it refuses to do cannot satisfy the rule for it.
    expect(code(searchSource)).not.toMatch(/this\.prisma|SearchDocument|tsvector|vector\(/i);

    // (3) ONE REGISTRATION, FROM THE CONSTRUCTOR, with the key the DECLARED descriptor names —
    //     a second `register` call would be a second source, and `SearchSourceService.register`
    //     throws on a duplicate key, i.e. at boot.
    const body = code(searchSource);
    expect(body.match(/\.register\(/g) ?? []).toHaveLength(1);
    expect(body).toMatch(/key:\s*HR_LEAVE_SEARCH_SOURCE_KEY/);

    // (4) THE ALLOWLIST IS FALSIFIABLE: the adapter's CODE cannot name the request's stated
    //     reason, so the one field HR's privacy decision EXCLUDES cannot be projected by an edit
    //     that merely adds an argument — it would have to add the word first, which is a review.
    expect(body).not.toMatch(/\breason\b/i);

    // (5) ...and POSITIVELY, the projection is the four approved fields. Asserted as the whole
    //     array, so removing one is as deliberate as adding one.
    expect(body).toMatch(
      /searchContent:\s*\[\s*row\.leaveType\.name,\s*row\.leaveType\.code,\s*row\.employee\.employeeCode,\s*row\.status,?\s*\]/
    );
  });

  it('rule 9 — the MISSION search source keeps the same boundaries, and its own allowlist (HR-SEARCH-2)', () => {
    // WHY A SECOND RULE RATHER THAN WIDENING RULE 8. Rule 8's positive assertions are about LEAVE's
    // allowlist and its `reason` exclusion; a mission adapter would have to satisfy leave's regexes to
    // pass them, which is exactly the kind of conflation that makes a guard stop meaning anything. So
    // the SHARED boundaries are re-stated against the second file and the privacy assertions are
    // MISSION's own.
    const adapter = SOURCE.filter((file) => basename(file) === HR_SEARCH_SOURCES[1]);
    expect(adapter).toHaveLength(1);

    const [searchSource] = adapter;
    const specifiers = importSpecifiers(searchSource);

    // (1) THE PORT AND ITS OWN CONTEXT, AND NOTHING ELSE — the same allowed set rule 8 states.
    const allowed = (specifier: string) =>
      specifier === '@nestjs/common' ||
      specifier === '../../../platform/search-source/search-source.contract' ||
      /^\.{1,2}\//.test(specifier);
    expect({ file: name(searchSource), foreign: specifiers.filter((s) => !allowed(s)) }).toEqual({
      file: name(searchSource),
      foreign: [],
    });

    // (2) NO PERSISTENCE, NO `SearchDocument`, NO `pgvector`. Comments are stripped first, so the file's
    //     own prose about what it refuses to do cannot satisfy the rule for it.
    const body = code(searchSource);
    expect(body).not.toMatch(/this\.prisma|SearchDocument|tsvector|vector\(/i);

    // (3) ONE REGISTRATION, FROM THE CONSTRUCTOR, under THIS source's key.
    expect(body.match(/\.register\(/g) ?? []).toHaveLength(1);
    expect(body).toMatch(/key:\s*HR_MISSION_SEARCH_SOURCE_KEY/);

    // (4) THE PRIVACY DECISION IS FALSIFIABLE: the adapter's CODE cannot name the destination, the stated
    //     description or either decision reason, so the fields HR EXCLUDES cannot be projected by an edit
    //     that merely adds an argument — it would have to add the word first, which is a review.
    expect(body).not.toMatch(/\bdestination\b/i);
    expect(body).not.toMatch(/\bdescription\b/i);
    expect(body).not.toMatch(/\b(rejection|correction)Reason\b/);

    // (5) ...and POSITIVELY, the projection is the six approved fields, in the approved order. Asserted as
    //     the whole array, so removing one is as deliberate as adding one.
    expect(body).toMatch(
      /searchContent:\s*\[\s*row\.employee\.employeeCode,\s*missionTypeText\(row\),\s*row\.durationMode,\s*row\.locationType,\s*row\.engagementType,\s*row\.status,?\s*\]/
    );

    // (6) THE EXCLUSION IS ALSO STRUCTURAL, in the repository rather than in the adapter: the search READ
    //     selects its columns, and the SEARCH ROW TYPE cannot carry the four private ones.
    const repository = SOURCE.filter((file) => name(file) === 'mission/mission.repository.ts');
    expect(repository).toHaveLength(1);
    const repositoryCode = code(repository[0]);

    expect(repositoryCode).toMatch(/async findRequestSearchRows\(\s*tenantId: string,/);

    const selectFrom = repositoryCode.indexOf('REQUEST_SEARCH_SELECT =');
    const select = repositoryCode.slice(
      selectFrom,
      repositoryCode.indexOf('} as const;', selectFrom)
    );
    expect(select).not.toMatch(/\bdestination\b|\bdescription\b|Reason\b/);
    expect(select).toMatch(/optionSelections/);
    expect(select).toMatch(/employeeCode/);

    const rowFrom = repositoryCode.indexOf('export interface MissionRequestSearchRow');
    const rowType = repositoryCode.slice(rowFrom, repositoryCode.indexOf('@Injectable()', rowFrom));
    expect(rowType).not.toMatch(/\bdestination\b|\bdescription\b|Reason\b/);
  });

  it('rule 10 — the ATTENDANCE search source keeps the same boundaries, and a stricter allowlist (HR-SEARCH-3)', () => {
    // WHY A THIRD RULE RATHER THAN WIDENING RULES 8 AND 9. Those assertions are about LEAVE's `reason`
    // and MISSION's four free-text columns; an attendance adapter would have to satisfy their regexes to
    // pass them, which is the conflation that makes a guard stop meaning anything. So the SHARED
    // boundaries are re-stated against the third file, and the privacy assertions are ATTENDANCE's own —
    // and they are STRICTER, because this row's clock is as sensitive as its prose: the instants a person
    // entered and left are excluded exactly like the operator's correction note.
    const adapter = SOURCE.filter((file) => basename(file) === HR_SEARCH_SOURCES[2]);
    expect(adapter).toHaveLength(1);

    const [searchSource] = adapter;
    const specifiers = importSpecifiers(searchSource);

    // (1) THE PORT AND ITS OWN CONTEXT, AND NOTHING ELSE — the same allowed set rules 8 and 9 state.
    const allowed = (specifier: string) =>
      specifier === '@nestjs/common' ||
      specifier === '../../../platform/search-source/search-source.contract' ||
      /^\.{1,2}\//.test(specifier);
    expect({ file: name(searchSource), foreign: specifiers.filter((s) => !allowed(s)) }).toEqual({
      file: name(searchSource),
      foreign: [],
    });

    // (2) NO PERSISTENCE, NO `SearchDocument`, NO `pgvector`. Comments are stripped first, so the file's
    //     own prose about what it refuses to do cannot satisfy the rule for it.
    const body = code(searchSource);
    expect(body).not.toMatch(/this\.prisma|SearchDocument|tsvector|vector\(/i);

    // (3) ONE REGISTRATION, FROM THE CONSTRUCTOR, under THIS source's key.
    expect(body.match(/\.register\(/g) ?? []).toHaveLength(1);
    expect(body).toMatch(/key:\s*HR_ATTENDANCE_SEARCH_SOURCE_KEY/);

    // (4) THE PRIVACY DECISION IS FALSIFIABLE, IN BOTH DIRECTIONS THE ROW HAS. The adapter's CODE cannot
    //     name the correction note (`reason`) or the opening instant (`clockIn`), so each excluded field
    //     would have to be added as a WORD first — which is a review, not an accident. `hasClockOut` is
    //     deliberately not matched by the `clockIn` pattern: the day's STATE is the one clock-derived
    //     fact this projection is allowed to carry, and it is a boolean rather than an instant.
    expect(body).not.toMatch(/\breason\b/i);
    expect(body).not.toMatch(/\bclockIn\b/);

    // (5) ...and POSITIVELY, the projection is the seven approved fields, in the approved order. Asserted
    //     as the whole array, so removing one is as deliberate as adding one. The two Persian fields are
    //     function calls on purpose: they are the product's OWN vocabulary, held in one place and used
    //     by both the index text and the snippet.
    expect(body).toMatch(
      /searchContent:\s*\[\s*row\.employee\.employeeCode,\s*row\.dateKey,\s*attendanceWorkDateKey\(row\.workDate\),\s*row\.source,\s*attendanceSourceText\(row\),\s*attendanceDayStateText\(row\),\s*ATTENDANCE_DOMAIN_TERMS,?\s*\]/
    );

    // (6) THE EXCLUSION IS ALSO STRUCTURAL, in the repository rather than in the adapter: the search READ
    //     selects its columns, and the SEARCH ROW TYPE cannot carry the private ones.
    const repository = SOURCE.filter(
      (file) => name(file) === 'attendance/attendance.repository.ts'
    );
    expect(repository).toHaveLength(1);
    const repositoryCode = code(repository[0]);

    expect(repositoryCode).toMatch(/async findSearchRows\(\s*tenantId: string,/);

    const selectFrom = repositoryCode.indexOf('SEARCH_SELECT =');
    const select = repositoryCode.slice(
      selectFrom,
      repositoryCode.indexOf('} as const;', selectFrom)
    );
    // The note and the opening instant are never FETCHED...
    expect(select).not.toMatch(/\breason\b|\bclockIn\b/);
    // ...while `clockOut` IS read, and only to be reduced to the day's state. It is the one deliberate
    // exception, and it is asserted as an exception rather than left to memory.
    expect(select).toMatch(/clockOut: true/);
    expect(select).toMatch(/employeeCode/);

    const rowFrom = repositoryCode.indexOf('export interface AttendanceSearchRow');
    const rowType = repositoryCode.slice(
      rowFrom,
      repositoryCode.indexOf('function toSearchRow(', rowFrom)
    );
    expect(rowType).not.toMatch(/\breason\b|\bclockIn\b|\bclockOut\b/);
    // The state travels as the boolean, which is the whole point of the mapper below it.
    expect(rowType).toMatch(/hasClockOut: boolean/);

    // (7) AND NO GENERIC SPREAD. `{ ...row }` would copy whatever the `select` includes tomorrow, which
    //     is exactly how a privacy decision leaks: the projection is built field by field, in one
    //     function, from a row type that cannot hold the excluded columns.
    const mapperFrom = repositoryCode.indexOf('function toSearchRow(');
    const mapper = repositoryCode.slice(
      mapperFrom,
      repositoryCode.indexOf('@Injectable()', mapperFrom)
    );
    expect(mapperFrom).toBeGreaterThan(-1);
    expect(mapper).not.toMatch(/\.\.\.row/);
    expect(mapper).toMatch(/hasClockOut: row\.clockOut !== null/);
  });

  it('rule 11 — the EMPLOYEE DIRECTORY search source keeps the same boundaries, and the strictest allowlist (HR-SEARCH-4)', () => {
    // WHY A FOURTH RULE RATHER THAN WIDENING RULES 8–10. Their positive assertions are about leave's
    // `reason`, mission's four free-text columns and attendance's clock instants; a directory adapter
    // would have to satisfy those regexes to pass them, which is the conflation that makes a guard stop
    // meaning anything. So the SHARED boundaries are re-stated against the fourth file, and the privacy
    // assertions are the DIRECTORY's own — and they are the strictest of the four, because a personnel
    // record is the most personal row HR owns: the excluded columns are not "fields we forgot" but the
    // nine private profile columns, the Core login link and the manager edge.
    const adapter = SOURCE.filter((file) => basename(file) === HR_SEARCH_SOURCES[3]);
    expect(adapter).toHaveLength(1);

    const [searchSource] = adapter;
    const specifiers = importSpecifiers(searchSource);

    // (1) THE PORT AND ITS OWN CONTEXT, AND NOTHING ELSE — the same allowed set rules 8–10 state.
    const allowed = (specifier: string) =>
      specifier === '@nestjs/common' ||
      specifier === '../../../platform/search-source/search-source.contract' ||
      /^\.{1,2}\//.test(specifier);
    expect({ file: name(searchSource), foreign: specifiers.filter((s) => !allowed(s)) }).toEqual({
      file: name(searchSource),
      foreign: [],
    });

    // (2) NO PERSISTENCE, NO `SearchDocument`, NO `pgvector`. Comments are stripped first, so the file's
    //     own prose about what it refuses to do cannot satisfy the rule for it.
    const body = code(searchSource);
    expect(body).not.toMatch(/this\.prisma|SearchDocument|tsvector|vector\(/i);

    // (3) ONE REGISTRATION, FROM THE CONSTRUCTOR, under THIS source's key.
    expect(body.match(/\.register\(/g) ?? []).toHaveLength(1);
    expect(body).toMatch(/key:\s*HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_KEY/);

    // (4) THE PRIVACY DECISION IS FALSIFIABLE, IN EVERY DIRECTION THE ROW HAS. The adapter's CODE cannot
    //     name a single private profile column, the Core login link or the manager edge, so each excluded
    //     field would have to be added as a WORD first — which is a review, not an accident.
    for (const excluded of [
      'nationalCode',
      'homeAddress',
      'phoneMobile',
      'phoneLandline',
      'birthDate',
      'fatherName',
      'motherName',
      'maritalStatus',
      'educationDegree',
      'managerEmployeeId',
    ]) {
      expect(body).not.toContain(excluded);
    }

    // (5) ...and POSITIVELY, the projection is the FOUR approved fields, in the approved order. Asserted
    //     as the whole array, so removing one is as deliberate as adding one. The name is a FUNCTION
    //     CALL on purpose: the personnel name is composed from two columns in one place, and the same
    //     function feeds the title, so what is indexed and what is shown cannot disagree.
    expect(body).toMatch(
      /searchContent:\s*\[\s*row\.employeeCode,\s*employeeDirectoryDisplayName\(row\),\s*row\.positionTitle \?\? '',\s*row\.organizationUnitName \?\? '',?\s*\]/
    );

    // (6) NO REPEATED GENERIC VOCABULARY. The other three HR sources carry a curated subject phrase
    //     because their rows have no catalogue text of their own; a personnel record is MADE of catalogue
    //     text. §9 names appending «کارمند» to every document as the mistake, so the adapter is asserted
    //     not to hold such a constant at all — a helper that reintroduced one would have to be named
    //     first.
    expect(body).not.toMatch(/DOMAIN_TERMS|کارمند|کارکنان|پرسنل/);

    // (7) THE EXCLUSION IS ALSO STRUCTURAL, in the repository rather than in the adapter: the directory
    //     search READ selects its columns, and the SEARCH ROW TYPE cannot carry the private ones.
    const repository = SOURCE.filter((file) => name(file) === 'employees/employees.repository.ts');
    expect(repository).toHaveLength(1);
    const repositoryCode = code(repository[0]);

    expect(repositoryCode).toMatch(/async findDirectorySearchRows\(\s*tenantId: string,/);
    expect(repositoryCode).toMatch(/async findDirectorySearchRowsByOrganizationUnits\(/);
    expect(repositoryCode).toMatch(/async findDirectorySearchRowsByPositions\(/);

    const readFrom = repositoryCode.indexOf('private async directorySearchRows(');
    expect(readFrom).toBeGreaterThan(-1);
    const read = repositoryCode.slice(
      readFrom,
      repositoryCode.indexOf('async findDirectorySearchRows(', readFrom)
    );

    // The nine private profile columns and the Core link are never FETCHED...
    expect(read).not.toMatch(
      /nationalCode|homeAddress|phoneMobile|phoneLandline|birthDate|fatherName|motherName|maritalStatus|educationDegree|userId/
    );
    // ...while the four approved fields ARE, inside allowlisting `select`s.
    expect(read).toMatch(/employeeCode: true/);
    expect(read).toMatch(/profile: \{ select: \{ firstName: true, lastName: true \} \}/);
    expect(read).toMatch(/organizationUnit: \{ select: \{ name: true \} \}/);
    expect(read).toMatch(/position: \{ select: \{ title: true \} \}/);
    // The CURRENT assignment: a closed interval must never supply a stale unit or position.
    expect(read).toMatch(/endDate: null/);

    const rowFrom = repositoryCode.indexOf('export interface EmployeeDirectorySearchRow');
    expect(rowFrom).toBeGreaterThan(-1);
    const rowType = repositoryCode.slice(
      rowFrom,
      repositoryCode.indexOf('function toDirectorySearchRow(', rowFrom)
    );
    expect(rowType).not.toMatch(
      /nationalCode|homeAddress|phoneMobile|birthDate|managerEmployeeId|userId|status/
    );
    expect(rowType).toMatch(/employeeCode: string/);
    expect(rowType).toMatch(/organizationUnitName: string \| null/);

    // (8) AND NO GENERIC SPREAD. `{ ...row }` would copy whatever the `select` includes tomorrow, which
    //     is exactly how a privacy decision leaks: the mapper is built field by field, in one function,
    //     from a row type that cannot hold the excluded columns.
    const mapperFrom = repositoryCode.indexOf('function toDirectorySearchRow(');
    const mapper = repositoryCode.slice(
      mapperFrom,
      repositoryCode.indexOf('@Injectable()', mapperFrom)
    );
    expect(mapper).not.toMatch(/\.\.\.row/);
    expect(mapper).toMatch(/firstName: row\.profile\?\.firstName \?\? null/);

    // (9) PHASE HR-SEARCH-5: THE IDENTITY READ IS A SECOND, TWO-COLUMN READ — proved here, in the file that
    //     owns every statement, rather than trusted to a comment.
    //
    //     The alternative (widening the directory search read) would have put the Core account link inside
    //     the row type the PROJECTION consumes, and assertion (7) above would have had to be relaxed to let
    //     it through. Keeping the two reads apart is what lets a personnel row's allowlist stay the strictest
    //     in the module while composition still gets the one fact it compares.
    const accountFrom = repositoryCode.indexOf('async findDirectorySearchAccountIds(');
    expect(accountFrom).toBeGreaterThan(-1);
    const accountRead = repositoryCode.slice(accountFrom);

    // Exactly two columns, both named: a metadata read, never a publication one.
    expect(accountRead).toMatch(/select: \{ id: true, userId: true \}/);
    // Tenant-scoped like every other statement here, so another tenancy's id is ABSENT rather than answered.
    expect(accountRead).toMatch(/where: \{ tenantId, id: \{ in: /);
    // And it is NOT the directory read: the search read still cannot name the account link at all.
    expect(read).not.toContain('userId');

    // (10) ...AND THE REFUSAL VOCABULARY IS NOT IN THIS FILE, which is what keeps rule (6) an assertion
    //      about the PUBLISHED projection rather than a rule about words the source happens to recognise.
    //      The adapter WIRES the policy; the policy and its vocabulary live in their own tested module, so a
    //      refusal can never become a document.
    const policy = SOURCE.filter(
      (file) => name(file) === 'employees/employee-directory-search-relevance.ts'
    );
    expect(policy).toHaveLength(1);

    const policyCode = code(policy[0]);
    expect(policyCode).toMatch(/employeeDirectorySearchRelevance/);
    // The advisor is PURE and synchronous by signature: nothing async, no client, no clock can creep in.
    expect(policyCode).not.toMatch(/await |async |this\.prisma|Date\.|Math\.random/);
    // And it is genuinely wired: the adapter delegates to it — one import, one call — instead of deciding
    // for itself. Two references, named exactly, so a second decision site would be a red test.
    expect(body.match(/employeeDirectorySearchRelevance/g) ?? []).toHaveLength(2);
  });
});
