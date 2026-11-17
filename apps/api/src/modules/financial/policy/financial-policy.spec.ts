import { Permissions, PermissionsByDomain } from '../../../auth/rbac/constants/permissions';
import {
  FINANCIAL_POLICY_AREAS,
  FINANCIAL_POLICY_CLASS,
  FINANCIAL_POLICY_DEPENDENCIES,
  FINANCIAL_POLICY_DEPENDENCY,
  FINANCIAL_POLICY_OWNERSHIP_AUTHORITY,
  FINANCIAL_POLICY_OWNERSHIP_KIND,
  FINANCIAL_POLICY_RESOLUTION_PRIORITY,
  FINANCIAL_POLICY_SCOPE_LEVEL,
  FINANCIAL_ROUNDING_POLICIES,
  FINANCIAL_SOURCE_EVENTS,
  areasAwaitingOwnershipDecision,
  bookOverrideAllowed,
  findFinancialPolicyArea,
  findFinancialPolicyDependency,
  findFinancialSourceEvent,
  findFinancialSourceEventsOfType,
  financialPolicyReadiness,
  isCandidatePolicyError,
  FINANCIAL_POLICY_ERROR,
} from './financial-policy';

/**
 * THE TAXONOMY, PROVED FROM ITSELF.
 *
 * These assertions exist because the catalogue is DATA and data drifts: an area added with a
 * typo'd permission would render a control nobody can use, an area that names a dependency code
 * nobody defined would print a blank reason, and a readiness function that could ever answer
 * `READY` while a schema change is missing would be the "green while blocked" failure §8.1
 * forbids. Each test pins one of those.
 */
describe('financial policy — the taxonomy', () => {
  it('holds twelve areas with unique kebab-case keys', () => {
    expect(FINANCIAL_POLICY_AREAS).toHaveLength(12);
    const keys = FINANCIAL_POLICY_AREAS.map((area) => area.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key).toMatch(/^[a-z]+(-[a-z]+)*$/);
  });

  it('gives every area exactly one class, one owner, one scope level and one availability', () => {
    for (const area of FINANCIAL_POLICY_AREAS) {
      expect(FINANCIAL_POLICY_CLASS).toContain(area.policyClass);
      expect(FINANCIAL_POLICY_SCOPE_LEVEL).toContain(area.scopeLevel);
      expect(['LIVE', 'PREVIEW', 'PREPARED']).toContain(area.availability);
      expect(['FINANCIAL', 'ACCOUNTING', 'CORE', 'PLATFORM']).toContain(area.owner);
      expect(area.title.trim().length).toBeGreaterThan(0);
      expect(area.description.trim().length).toBeGreaterThan(0);
    }
  });

  it('never states a book-level policy at tenant scope', () => {
    // §4: the SCOPE is part of the contract, not a display choice. A rounding policy stated
    // tenant-wide would silently become every book's policy.
    for (const area of FINANCIAL_POLICY_AREAS) {
      if (area.policyClass === 'BOOK_ACCOUNTING_POLICY') {
        expect(area.scopeLevel).toBe('BOOK');
      }
      if (area.policyClass === 'SOURCE_EVENT_MAPPING') {
        expect(['SOURCE_EVENT', 'BOOK']).toContain(area.scopeLevel);
      }
    }
  });

  it('resolves every blockedBy code, and refuses duplicates within one area', () => {
    for (const area of FINANCIAL_POLICY_AREAS) {
      expect(new Set(area.blockedBy).size).toBe(area.blockedBy.length);
      for (const code of area.blockedBy) {
        expect({ code, known: findFinancialPolicyDependency(code) !== undefined }).toEqual({
          code,
          known: true,
        });
      }
    }
  });

  it('gives every withheld area at least one reason — and never invents one for a prepared area', () => {
    for (const area of FINANCIAL_POLICY_AREAS) {
      if (area.availability === 'PREVIEW' || area.availability === 'PREPARED') {
        expect({ key: area.key, blocked: area.blockedBy.length > 0 }).toEqual({
          key: area.key,
          blocked: true,
        });
      }
    }
    // The four LIVE editors persist everything they promise, so they name no reason at all.
    for (const area of FINANCIAL_POLICY_AREAS.filter((entry) => entry.availability === 'LIVE')) {
      if (area.key === 'analytical-dimensions') continue; // see below: a DOWNSTREAM dependency
      expect({ key: area.key, blockedBy: area.blockedBy }).toEqual({
        key: area.key,
        blockedBy: [],
      });
    }
  });

  it('keeps the rule matrix honestly blocked: the FINANCIAL half is live, the ACCOUNTING copy is not', () => {
    // §C.1 forbids claiming `RULE_MATRIX_NOT_ACCEPTED` closed because a screen shows rules. The
    // area persists the matrix in Financial's own versioned tables (LIVE), and it still names
    // Accounting's missing durable snapshot (P17_B) as an open dependency.
    const dimensions = findFinancialPolicyArea('analytical-dimensions');
    expect(dimensions?.availability).toBe('LIVE');
    expect(dimensions?.blockedBy).toEqual([
      FINANCIAL_POLICY_DEPENDENCY.P17_B_ACCOUNTING_RULE_MATRIX,
    ]);
  });

  it('gates every area with a permission that really exists', () => {
    const financial = new Set(PermissionsByDomain.FINANCIAL as readonly string[]);
    const all = new Set(Object.values(Permissions) as readonly string[]);
    for (const area of FINANCIAL_POLICY_AREAS) {
      expect({ key: area.key, known: all.has(area.managePermission) }).toEqual({
        key: area.key,
        known: true,
      });
      expect({ key: area.key, financial: financial.has(area.managePermission) }).toEqual({
        key: area.key,
        financial: true,
      });
    }
  });

  it('preserves the existing FS-1 section keys an area points at', () => {
    // The catalogue under this one is the SCREEN; the keys here must be the keys it already has.
    const sectionKeys = new Set([
      'entity-settings',
      'fiscal-calendar',
      'chart-of-accounts',
      'analytical-dimensions',
      'accounting-rules',
      'integrations',
    ]);
    for (const area of FINANCIAL_POLICY_AREAS) {
      if (area.sectionKey === null) continue;
      expect({ key: area.key, section: area.sectionKey }).toEqual({
        key: area.key,
        section: expect.any(String),
      });
      expect(sectionKeys.has(area.sectionKey)).toBe(true);
    }
  });

  it('can never report READY while anything is withheld, and names what holds it', () => {
    const readiness = financialPolicyReadiness();
    // Five PREPARED areas exist, so the only honest verdict is BLOCKED.
    expect(readiness.status).toBe('BLOCKED');
    expect(readiness.fullyConfigured).toBe(false);
    expect(readiness.preparedAreas).toBe(5);
    expect(readiness.previewAreas).toBe(2);
    expect(readiness.liveAreas).toBe(5);
    // The three counts partition the catalogue exactly — no area may be silently uncounted.
    expect(readiness.preparedAreas + readiness.previewAreas + readiness.liveAreas).toBe(
      FINANCIAL_POLICY_AREAS.length
    );
    // `G-5` and `G-8` are the two authorities §8.1 names by name.
    expect(readiness.openDependencies).toContain(
      FINANCIAL_POLICY_DEPENDENCY.FX_AUTHORITY_UNDECIDED
    );
    expect(readiness.openDependencies).toContain(
      FINANCIAL_POLICY_DEPENDENCY.OUTBOX_DELIVERY_STATE_ABSENT
    );
    // …and every declared dependency that some area cites is reported exactly once.
    expect(new Set(readiness.openDependencies).size).toBe(readiness.openDependencies.length);
    expect(readiness.openDependencies.length).toBeGreaterThan(0);
  });

  it('mirrors the Writer rounding vocabulary exactly — no more, no less', () => {
    // `accounting-rounding.ts` implements NONE and LINE and refuses everything else with
    // `ACCOUNTING_ROUNDING_POLICY_UNSUPPORTED`. A third member here would let a mapping be
    // validated that the Writer then refuses at post time.
    expect([...FINANCIAL_ROUNDING_POLICIES]).toEqual(['NONE', 'LINE']);
  });

  it('registers exactly the source event the WP-G acceptance proved, and no invented one', () => {
    // One member, and the triple is the one `apps/api/test/accounting-posting-intent-real.e2e-spec.ts`
    // posted against real PostgreSQL. `CHECK_REQUEST`/`COMPLETED` is deliberately absent: the
    // source has no header amount (`G-3`), and §A forbids inventing an option to fill a dropdown.
    expect(FINANCIAL_SOURCE_EVENTS).toHaveLength(1);
    const event = FINANCIAL_SOURCE_EVENTS[0];
    expect({
      context: event.sourceContext,
      type: event.sourceType,
      state: event.sourceState,
    }).toEqual({ context: 'financial', type: 'CHECK_ISSUE', state: 'ISSUED' });
    expect(event.amountSource).toBe('PERSISTED_ALLOCATION_AMOUNT');
    expect(event.amountOwner).toBe('CheckAllocation.checkAmount');

    expect(findFinancialSourceEvent('financial', 'CHECK_ISSUE', 'ISSUED')?.key).toBe(event.key);
    expect(findFinancialSourceEvent('financial', 'CHECK_REQUEST', 'COMPLETED')).toBeNull();
    // The STATE refusal is distinguishable from the TYPE refusal, which is what the engine needs.
    expect(findFinancialSourceEventsOfType('financial', 'CHECK_ISSUE')).toHaveLength(1);
    expect(findFinancialSourceEventsOfType('financial', 'CHECK_REQUEST')).toHaveLength(0);
  });

  it('separates a candidate fault from a platform-state fault by code', () => {
    // The one code that is NOT the caller's fault: a mapping that is well formed and cannot be
    // stored. A screen that rendered it as a form error would send an editor hunting for a
    // mistake they did not make.
    expect(isCandidatePolicyError(FINANCIAL_POLICY_ERROR.PERSISTENCE_UNAVAILABLE)).toBe(false);
    expect(isCandidatePolicyError(FINANCIAL_POLICY_ERROR.ACCOUNT_UNKNOWN)).toBe(true);
    // Every code is namespaced `POLICY_`: a reader must be able to tell it was not the ledger.
    for (const code of Object.values(FINANCIAL_POLICY_ERROR)) {
      expect(code.startsWith('POLICY_')).toBe(true);
    }
  });

  it('publishes every dependency with a Persian title and what it withholds', () => {
    for (const entry of FINANCIAL_POLICY_DEPENDENCIES) {
      expect(entry.title.trim().length).toBeGreaterThan(0);
      expect(entry.blocks.trim().length).toBeGreaterThan(0);
      expect(typeof entry.ownerDecision).toBe('boolean');
    }
    // The schema proposal is a code decision, not an owner signature: §12.3 forbids fabricating
    // one, and the flag is what a caller reads to know whose move it is.
    expect(
      findFinancialPolicyDependency(FINANCIAL_POLICY_DEPENDENCY.P17_A_FINANCIAL_RULE_PERSISTENCE)
        ?.ownerDecision
    ).toBe(true);
    expect(
      findFinancialPolicyDependency(FINANCIAL_POLICY_DEPENDENCY.EVENT_ACCOUNT_RULE_SCHEMA_ABSENT)
        ?.ownerDecision
    ).toBe(false);
  });

  /**
   * ADR-0007 (ACCEPTED) — tenant→Book inheritance with versioned Book override.
   *
   * These five assertions are the reason the ADR did not need a behaviour change. The ADR grants
   * inheritance; it does not assume it. So the tests below prove the CATALOGUE half of §3.4 — that
   * nothing inherits today — which is what makes every future `INHERITABLE` a deliberate act with a
   * failing test standing between it and the default.
   */
  it('classifies an area only where ADR-0007 names it, and never by engineering', () => {
    // §6's three examples are the only areas the ADR classifies by name.
    expect(
      FINANCIAL_POLICY_AREAS.filter((area) => area.ownershipAuthority === 'ADR_0007_6_NAMED').map(
        (area) => area.key
      )
    ).toEqual(['journal-register-mapping', 'rounding-and-currency', 'adjustment-approval-policy']);
  });

  it('holds every book-level area to BOOK_REQUIRED — no book-level area is inheritable', () => {
    // §6: "managed at Book level and not inherited without an explicit policy". Whether the ADR
    // named the area or the fail-closed rule derived it, a BOOK-scope area is never inherited.
    for (const area of FINANCIAL_POLICY_AREAS.filter((entry) => entry.scopeLevel === 'BOOK')) {
      expect({ key: area.key, kind: area.ownership, authority: area.ownershipAuthority }).toEqual({
        key: area.key,
        kind: 'BOOK_REQUIRED',
        authority: expect.any(String),
      });
      expect(area.ownershipAuthority).not.toBe('ADR_0007_8_PENDING');
    }
    // Exchange-rate authority is the fourth book-level area and is NOT in §6's list of examples:
    // its kind is book-level by derivation, and that provenance is recorded rather than implied.
    expect(findFinancialPolicyArea('exchange-rate-authority')?.ownershipAuthority).toBe(
      'ADR_0007_3_FAIL_CLOSED'
    );
  });

  it('grants no Book override anywhere — inheritance is the exception, refusal is the rule', () => {
    // §3: inheritance is allowed ONLY where the catalogue states it. The kind exists...
    expect(FINANCIAL_POLICY_OWNERSHIP_KIND).toContain('INHERITABLE');
    expect([...FINANCIAL_POLICY_RESOLUTION_PRIORITY]).toEqual([
      'MANDATORY_CONSTRAINT',
      'PUBLISHED_BOOK_OVERRIDE',
      'PUBLISHED_TENANT_CONFIGURATION',
      'FAIL_CLOSED',
    ]);
    // ...and exactly ONE area uses it — the owner's FL-015 grant. Every other area stays fail-closed.
    expect(FINANCIAL_POLICY_AREAS.filter(bookOverrideAllowed).map((area) => area.key)).toEqual([
      'event-account-mapping',
    ]);
    expect(findFinancialPolicyArea('event-account-mapping')).toMatchObject({
      ownership: 'INHERITABLE',
      ownershipAuthority: 'OWNER_DECISION_FL_015',
      scope: 'ACCOUNTING_RULES',
    });
    expect(findFinancialPolicyArea('journal-register-mapping')?.ownership).toBe('BOOK_REQUIRED');
    // MANDATORY is a constraint class, not a way to state an editable area.
    expect(FINANCIAL_POLICY_AREAS.some((area) => area.ownership === 'MANDATORY')).toBe(false);
  });

  it('has no open ownership question once the owner decided FL-015', () => {
    // §8's one open question (the event mapping's level) was answered by the owner in FL-015, with
    // the register binding kept separately BOOK_REQUIRED. An unanswered question would still refuse.
    const pending = areasAwaitingOwnershipDecision();
    expect(pending.map((area) => area.key)).toEqual([]);
    for (const area of pending) {
      expect(area.ownership).toBeNull();
      expect(area.ownershipAuthority).toBe('ADR_0007_8_PENDING');
      expect(bookOverrideAllowed(area)).toBe(false);
    }
    // The worklist is derived, so it can never disagree with the catalogue it came from.
    expect(pending.length).toBe(
      FINANCIAL_POLICY_AREAS.filter((area) => area.ownership === null).length
    );
  });

  it('states an authority for every area, and only for a value it can explain', () => {
    for (const area of FINANCIAL_POLICY_AREAS) {
      expect(FINANCIAL_POLICY_OWNERSHIP_AUTHORITY).toContain(area.ownershipAuthority);
      // A stated kind is never "pending"; a pending area never carries a kind.
      expect(area.ownershipAuthority === 'ADR_0007_8_PENDING').toBe(area.ownership === null);
    }
    // No area claims MANDATORY, which is the guard class rather than a configuration level.
    expect(FINANCIAL_POLICY_AREAS.filter((area) => area.ownership === 'MANDATORY')).toHaveLength(0);
  });
});
