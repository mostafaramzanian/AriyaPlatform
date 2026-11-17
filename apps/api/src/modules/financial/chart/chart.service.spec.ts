import type {
  FinancialAccount,
  FinancialAccountTier,
  FinancialChartOfAccountsConfiguration,
  FinancialConfigurationVersion,
} from '../../../generated/financial-client';
import { FINANCIAL_AUDIT_RESOURCE } from '../financial.constants';
import type { FinancialActor } from '../financial-actor';
import { FINANCIAL_SETTINGS_ERROR } from '../settings/settings';
import { FINANCIAL_CHART_ERROR, FINANCIAL_CHART_ERROR_CODES, FINANCIAL_CHART_SCOPE } from './chart';
import {
  FINANCIAL_CHART_AUDIT_ACTION,
  FINANCIAL_CHART_NOT_FOUND,
  FinancialChartService,
} from './chart.service';
import type { FinancialChartRecord, FinancialChartWrite } from './chart.repository';

/**
 * FS-2A / C2 — THE CHART SERVICE: the act ORDER, proved against a fake repository and a fake gateway.
 *
 * WHY THE ORDER IS THE SUBJECT OF THIS FILE
 * -----------------------------------------
 * Every interesting failure of a versioned chart is an ordering one: editing a version somebody already
 * published, cloning a draft, re-pointing a pin after the draft is gone, writing an account whose parent
 * lives in another version, deactivating a header that still holds live children, overwriting a change
 * another operator made two seconds ago. The repository is FAKED precisely so those rules are examined
 * alone: the SQL is the repository's contract, and the DATABASE facts behind it — the open-draft index,
 * the composite keys, the restricted deletes — are proved in `docs/reports/FS-2A-C2-LAB/` against a
 * disposable PostgreSQL, not here.
 *
 * THE AUDIT ASSERTIONS ARE NOT DECORATION EITHER. The C2 brief requires an event to be TRANSACTIONALLY
 * consistent with the operation it describes, and that requirement is visible exactly here: every
 * mutation BUILDS its payload with the gateway and HANDS IT TO THE REPOSITORY, which writes it inside the
 * same transaction. A test that only checked "an event was built" would pass on an implementation that
 * recorded after the fact; these tests assert the payload travels into the write call, and that a refused
 * act builds none at all.
 *
 * WHAT IS ASSERTED AGAINST C1 RATHER THAN RESTATED: every refusal below is compared with the code
 * `chart.ts` defines and, where the whole chart is judged, with the report `evaluateChartStructure`
 * produces for the same rows — so a rule that drifted in C1 fails HERE too, instead of leaving two
 * documents disagreeing.
 */

const ACTOR: FinancialActor = {
  tenantId: 'tenant-a',
  userId: 'user-1',
  requestId: 'req-1',
  correlationId: 'corr-1',
  ip: null,
  userAgent: null,
};

const NOW = new Date('2026-11-11T08:00:00.000Z');
const VERSION_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const CONFIG_ID = 'bbbbbbbb-0000-4000-8000-000000000001';
const TIER1 = 'cccccccc-0000-4000-8000-000000000001';
const TIER2 = 'cccccccc-1111-4000-8000-000000000001';
const TIER3 = 'cccccccc-2222-4000-8000-000000000001';
const ROOT = 'dddddddd-0000-4000-8000-000000000001';
const CHILD = 'dddddddd-1111-4000-8000-000000000001';
const GRANDCHILD = 'dddddddd-2222-4000-8000-000000000001';
const ROOT_ROW = 'eeeeeeee-0000-4000-8000-000000000001';
const CHILD_ROW = 'eeeeeeee-1111-4000-8000-000000000001';
const GRANDCHILD_ROW = 'eeeeeeee-2222-4000-8000-000000000001';
const PIN_ID = 'ffffffff-0000-4000-8000-000000000001';

/** A version row, so each test states only the field it is about. */
function versionRow(
  overrides: Partial<FinancialConfigurationVersion> = {}
): FinancialConfigurationVersion {
  return {
    // ADR-0007 `§P§17-A` — the Book axis on the fixture, as the TENANT's own version (`null` pair).
    bookLegalEntityId: null,
    bookFramework: null,
    returnToTenantFrom: null,

    id: VERSION_ID,
    tenantId: ACTOR.tenantId,
    scope: FINANCIAL_CHART_SCOPE,
    versionNumber: 1,
    status: 'DRAFT',
    effectiveFrom: null,
    effectiveTo: null,
    supersededById: null,
    notes: null,
    createdByUserId: ACTOR.userId,
    createdAt: NOW,
    updatedAt: NOW,
    validatedAt: null,
    validatedByUserId: null,
    publishedAt: null,
    publishedByUserId: null,
    archivedAt: null,
    archivedByUserId: null,
    // ADR-0007 `§P§17-E` — the approval surface, `null` on a fixture that has not been approved.
    approvedAt: null,
    approvedByUserId: null,
    ...overrides,
  };
}

/** The typed payload. UNPINNED by default — FS-2A's only legal state. */
function payloadRow(
  overrides: Partial<FinancialChartOfAccountsConfiguration> = {}
): FinancialChartOfAccountsConfiguration {
  return {
    id: CONFIG_ID,
    tenantId: ACTOR.tenantId,
    versionId: VERSION_ID,
    versionScope: FINANCIAL_CHART_SCOPE,
    title: 'کدینگ حسابداری آزمون',
    description: null,
    tierCount: 3,
    separator: '.',
    dimensionVersionId: null,
    dimensionScope: 'ANALYTICAL_DIMENSIONS',
    notes: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function tierRow(
  id: string,
  ordinal: number,
  code: string,
  codeLength: number,
  isPostingCapable: boolean
): FinancialAccountTier {
  return {
    id,
    tenantId: ACTOR.tenantId,
    chartConfigurationId: CONFIG_ID,
    ordinal,
    code,
    title: `سطح ${ordinal}`,
    codeLength,
    isPostingCapable,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

/** The ONE ladder every fixture shares: 1, 2 and 4 digits — accounts carry `1`, `11`, `1101`. */
function ladder(): FinancialAccountTier[] {
  return [
    tierRow(TIER1, 1, '1', 1, false),
    tierRow(TIER2, 2, '11', 2, true),
    tierRow(TIER3, 3, 'M', 4, true),
  ];
}

function accountRow(
  id: string,
  identityId: string,
  code: string,
  tierId: string,
  parentRowId: string | null,
  flags: {
    nature?: 'DEBIT' | 'CREDIT';
    isPosting?: boolean;
    isControl?: boolean;
    isAggregate?: boolean;
    isActive?: boolean;
    /** The STORED materialised path — `1.11.` for a tier-2 account whose parent is `1`. */
    codePath?: string;
  } = {}
): FinancialAccount {
  return {
    id,
    tenantId: ACTOR.tenantId,
    chartConfigurationId: CONFIG_ID,
    tierId,
    accountIdentityId: identityId,
    code,
    title: `حساب ${code}`,
    parentAccountId: parentRowId,
    nature: flags.nature ?? 'DEBIT',
    isPosting: flags.isPosting ?? false,
    isControl: flags.isControl ?? false,
    isAggregate: flags.isAggregate ?? false,
    isActive: flags.isActive ?? true,
    codePath: flags.codePath ?? `${code}.`,
    notes: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

/** A clean chart: a header and one POSTING leaf, on a 1-2-4 ladder, unpinned. */
function chart(overrides: Partial<FinancialChartRecord> = {}): FinancialChartRecord {
  return {
    version: versionRow(),
    payload: payloadRow(),
    tiers: ladder(),
    accounts: [
      accountRow(ROOT_ROW, ROOT, '1', TIER1, null, { isAggregate: true, codePath: '1.' }),
      accountRow(CHILD_ROW, CHILD, '11', TIER2, ROOT_ROW, {
        isPosting: true,
        codePath: '1.11.',
      }),
    ],
    pin: null,
    // FS-2B — the pin's payload measurement travels ON the resolved record (§4.6 rule 4 became a real
    // lookup). A fixture that states no pin states it explicitly rather than leaving it undefined.
    pinHasDimensionPayload: false,
    ...overrides,
  };
}

/** The same chart with a tier-3 leaf, so a re-code has a SUBTREE to move. */
function chartWithSubtree(overrides: Partial<FinancialChartRecord> = {}): FinancialChartRecord {
  return chart({
    accounts: [
      accountRow(ROOT_ROW, ROOT, '1', TIER1, null, { isAggregate: true, codePath: '1.' }),
      accountRow(CHILD_ROW, CHILD, '11', TIER2, ROOT_ROW, {
        isAggregate: true,
        codePath: '1.11.',
      }),
      accountRow(GRANDCHILD_ROW, GRANDCHILD, '1101', TIER3, CHILD_ROW, {
        isPosting: true,
        codePath: '1.11.1101.',
      }),
    ],
    ...overrides,
  });
}

/* ------------------------------------------------------------------------------------------------
 * The fakes — one repository and one gateway, and NO database
 * ---------------------------------------------------------------------------------------------- */

interface FakeRepository {
  loadChart: jest.Mock;
  listChartVersions: jest.Mock;
  findVersion: jest.Mock;
  resolveDimensionVersion: jest.Mock;
  loadRuleLevelIdentityIds: jest.Mock;
  createDraft: jest.Mock;
  replacePayload: jest.Mock;
  writeLadder: jest.Mock;
  createAccount: jest.Mock;
  updateAccount: jest.Mock;
  setAccountActive: jest.Mock;
}

function makeRepository(): FakeRepository {
  return {
    loadChart: jest.fn(),
    listChartVersions: jest.fn().mockResolvedValue([]),
    findVersion: jest.fn().mockResolvedValue(null),
    resolveDimensionVersion: jest.fn().mockResolvedValue(null),
    loadRuleLevelIdentityIds: jest.fn().mockResolvedValue([]),
    createDraft: jest.fn(),
    replacePayload: jest.fn(),
    writeLadder: jest.fn(),
    createAccount: jest.fn(),
    updateAccount: jest.fn(),
    setAccountActive: jest.fn(),
  };
}

/**
 * FS-2B — the DIMENSION repository, as a fake: the chart service's SECOND repository, held for ONE reason
 * (§4.7 step 2's compatibility check on a clone — the level identities the TARGET dimension version
 * defines).
 *
 * IT ANSWERS. Decision D4's condition forbids standing in for this list with a literal `[]`, and a double
 * that never resolved would be that same failure wearing a jest mock. An empty list is a REAL answer here,
 * so the tests that move a pin state it explicitly rather than letting an unfired stub stand in for data.
 */
function makeDimensions() {
  return {
    loadLevelIdentityIds: jest.fn().mockResolvedValue([]),
  };
}

/** The gateway's ONE method the service uses; the returned payload carries the ACT for inspection. */
function makeAudit() {
  let sequence = 0;
  return {
    buildOutboxPayload: jest.fn((actor: FinancialActor, act: Record<string, unknown>) => {
      sequence += 1;
      return { tenantId: actor.tenantId, auditId: `audit-${sequence}`, payload: act };
    }),
  };
}

function written(chartRecord: FinancialChartRecord): FinancialChartWrite<FinancialChartRecord> {
  return { status: 'written', value: chartRecord };
}

type ChartRepositoryDouble = ConstructorParameters<typeof FinancialChartService>[0];
type ChartAuditDouble = ConstructorParameters<typeof FinancialChartService>[1];
type ChartDimensionsDouble = ConstructorParameters<typeof FinancialChartService>[2];

interface Harness {
  repository: FakeRepository;
  audit: ReturnType<typeof makeAudit>;
  dimensions: ReturnType<typeof makeDimensions>;
  service: FinancialChartService;
}

/** The service over fakes, with `loadChart` already answering with the fixture. */
function harness(chartRecord: FinancialChartRecord | null): Harness {
  const repository = makeRepository();
  repository.loadChart.mockResolvedValue(chartRecord);
  const audit = makeAudit();
  const dimensions = makeDimensions();
  const service = new FinancialChartService(
    repository as unknown as ChartRepositoryDouble,
    audit as unknown as ChartAuditDouble,
    dimensions as unknown as ChartDimensionsDouble
  );
  return { repository, audit, dimensions, service };
}

/** The refusal body, read exactly the way the platform's exception filter reads it. */
async function refusalOf(run: () => Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await run();
  } catch (error) {
    const response = (error as { getResponse?: () => unknown }).getResponse?.();
    if (typeof response === 'object' && response !== null) {
      return response as Record<string, unknown>;
    }
    throw error;
  }
  throw new Error('Expected a refusal, and the call returned instead.');
}

/** The ACT the service handed to the gateway on its single call. */
function auditedAct(audit: ReturnType<typeof makeAudit>): Record<string, unknown> {
  expect(audit.buildOutboxPayload).toHaveBeenCalledTimes(1);
  return audit.buildOutboxPayload.mock.calls[0][1];
}

describe('FS-2A / C2 — the chart service', () => {
  describe('the 404 vocabulary: the version code is FS-1s, the account code is separate', () => {
    it("leaves C1's twenty codes untouched", () => {
      // The closure of §4.3's rules is C1's, and this phase adds no member to it: a 404 is an ABSENCE,
      // not a rule violation, and folding one in would silently invalidate C1's completeness assertion.
      expect(FINANCIAL_CHART_ERROR_CODES).toHaveLength(20);
      expect(Object.values(FINANCIAL_CHART_NOT_FOUND)).not.toContain(
        FINANCIAL_CHART_ERROR.TIER_MISMATCH
      );
      expect(FINANCIAL_CHART_NOT_FOUND.VERSION).toBe('FINANCIAL_SETTINGS_VERSION_NOT_FOUND');
    });
  });

  describe('read paths', () => {
    it("lists the actor tenant's versions with the counts the list route needs", async () => {
      const { repository, service } = harness(null);
      repository.listChartVersions.mockResolvedValue([
        { version: versionRow(), payload: payloadRow(), accountCount: 2, tierCount: 3 },
      ]);

      const rows = await service.listVersions(ACTOR, { status: 'DRAFT' });

      expect(repository.listChartVersions).toHaveBeenCalledWith(ACTOR.tenantId, {
        status: 'DRAFT',
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        title: 'کدینگ حسابداری آزمون',
        tierCount: 3,
        accountCount: 2,
        version: { id: VERSION_ID, status: 'DRAFT', canEdit: true },
      });
    });

    it('returns the whole chart, server-sorted by ordinals and codes, with per-rung counts', async () => {
      const { service } = harness(chart());

      const view = await service.get(ACTOR, VERSION_ID);

      expect(view.version.id).toBe(VERSION_ID);
      expect(view.payload).toMatchObject({
        tierCount: 3,
        separator: '.',
        dimensionVersionId: null,
      });
      expect(view.pin).toBeNull();
      expect(view.tiers.map((tier) => [tier.ordinal, tier.code, tier.title])).toEqual([
        [1, '1', 'سطح 1'],
        [2, '11', 'سطح 2'],
        [3, 'M', 'سطح 3'],
      ]);
      expect(view.tiers.map((tier) => tier.accountCount)).toEqual([1, 1, 0]);
      expect(view.accounts.map((account) => account.stableId)).toEqual([ROOT, CHILD]);
      expect(view.accounts[1]).toMatchObject({
        code: '11',
        tierOrdinal: 2,
        tierCode: '11',
        parentStableId: ROOT,
        codePath: '1.11.',
        isPosting: true,
      });
    });

    it("answers a foreign tenant's id and an absent id with the SAME 404 (no oracle)", async () => {
      const foreign = harness(null);
      const absent = harness(null);

      const foreignBody = await refusalOf(() => foreign.service.get(ACTOR, VERSION_ID));
      const absentBody = await refusalOf(() => absent.service.get(ACTOR, 'no-such-id'));

      expect(foreignBody.statusCode).toBe(404);
      expect(foreignBody.code).toBe(FINANCIAL_CHART_NOT_FOUND.VERSION);
      expect(absentBody.code).toBe(foreignBody.code);
      expect(absentBody.message).toBe(foreignBody.message);
    });

    it('renders the structural report WITHOUT ever refusing — and a clean unpinned chart is blocked by exactly ONE fact: the pin', async () => {
      const { service } = harness(chart());

      const report = await service.structuralReport(ACTOR, VERSION_ID);

      expect(report.scope).toBe(FINANCIAL_CHART_SCOPE);
      expect(report.versionNumber).toBe(1);
      // ONE fact, and it is §5.8's: the draft names no dimension version. Nothing about the ladder, the
      // codes, the nature, the flags or the tree blocks — which is the whole claim of §4.3.
      expect(report.blocking.map((violation) => violation.code)).toEqual([
        FINANCIAL_CHART_ERROR.DIMENSION_PIN_REQUIRED,
      ]);
      expect(report.warnings).toEqual([]);
      expect(report.blockingCount).toBe(1);
      expect(report.canCertify).toBe(false);
    });

    it("validateStructure refuses with C1's first code and the COMPLETE report attached", async () => {
      // A tier-3 account over a TWO-rung ladder: the ladder is short by one and the account has no rung.
      const { service } = harness(chartWithSubtree({ tiers: ladder().slice(0, 2) }));

      const body = await refusalOf(() => service.validateStructure(ACTOR, VERSION_ID));

      expect(body.statusCode).toBe(409);
      expect(body.scope).toBe(FINANCIAL_CHART_SCOPE);
      expect(body.versionNumber).toBe(1);
      const blocking = body.blocking as { code: string; stableId?: string }[];
      expect(blocking.some((violation) => violation.stableId === GRANDCHILD)).toBe(true);
      // The FIRST code of the body is the refusal's own code: one answer, not two.
      expect(body.code).toBe(blocking[0].code);
      expect(body.code).toBe(FINANCIAL_CHART_ERROR.TIER_INVALID);
      // And the pin refusal travels with it: §4.4.2's validate refuses on the whole report, not on one rule.
      expect(blocking.map((violation) => violation.code)).toContain(
        FINANCIAL_CHART_ERROR.DIMENSION_PIN_REQUIRED
      );
    });
  });

  describe('creating a draft', () => {
    it('writes a DRAFT in ONE call, normalized, with the audit row handed to the SAME write', async () => {
      const { repository, audit, service } = harness(null);
      repository.createDraft.mockResolvedValue(written(chart()));

      const view = await service.createDraft(ACTOR, {
        title: '  کدینگ ۱۴۰۵  ',
        description: '   ',
        tierCount: 3,
      });

      expect(repository.createDraft).toHaveBeenCalledTimes(1);
      const [tenantId, userId, versionId, payload, clone, outbox] = repository.createDraft.mock
        .calls[0] as [string, string, string, Record<string, unknown>, unknown, unknown];
      // The tenant and the actor come from the resolved actor, never from the request.
      expect(tenantId).toBe(ACTOR.tenantId);
      expect(userId).toBe(ACTOR.userId);
      // The version id is minted BEFORE the write, so the audit row inside the transaction can name it.
      expect(versionId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
      );
      expect(payload).toEqual({
        title: 'کدینگ ۱۴۰۵',
        description: null,
        tierCount: 3,
        separator: '.',
        dimensionVersionId: null,
        notes: null,
      });
      expect(clone).toBeNull();
      // THE TRANSACTIONAL-AUDIT CONTRACT as this layer can state it: the payload the gateway built is the
      // argument the repository writes inside its transaction — not a second, independent call.
      expect(outbox).toEqual({
        tenantId: ACTOR.tenantId,
        auditId: expect.stringMatching(/^audit-/),
        payload: auditedAct(audit),
      });
      expect(auditedAct(audit)).toMatchObject({
        action: FINANCIAL_CHART_AUDIT_ACTION.CREATE,
        resource: FINANCIAL_AUDIT_RESOURCE.SETTINGS,
        resourceId: versionId,
        newValue: { versionId, sourceVersionId: null, identitiesMinted: 0 },
      });
      expect(view.version.id).toBe(VERSION_ID);
    });

    it('refuses a ladder size outside 1..6 and a separator that is not one of the three BEFORE any write', async () => {
      const { repository, service } = harness(null);

      const size = await refusalOf(() => service.createDraft(ACTOR, { title: 'x', tierCount: 7 }));
      const separator = await refusalOf(() =>
        service.createDraft(ACTOR, { title: 'x', tierCount: 2, separator: '/' })
      );

      expect(size).toMatchObject({ statusCode: 400, code: FINANCIAL_SETTINGS_ERROR.INVALID });
      expect(separator).toMatchObject({ statusCode: 400, field: 'separator' });
      expect(repository.createDraft).not.toHaveBeenCalled();
    });

    it("refuses another tenant's clone source with the shared 404 and writes nothing", async () => {
      const { repository, service } = harness(null);

      const body = await refusalOf(() =>
        service.createDraft(ACTOR, { title: 'x', tierCount: 2, cloneFromVersionId: VERSION_ID })
      );

      expect(body.statusCode).toBe(404);
      expect(body.code).toBe(FINANCIAL_CHART_NOT_FOUND.VERSION);
      expect(repository.createDraft).not.toHaveBeenCalled();
    });
  });

  describe('cloning', () => {
    it('refuses a DRAFT source: only a PUBLISHED chart is cloned (§4.4.1)', async () => {
      const { repository, service } = harness(chart());

      const body = await refusalOf(() => service.clone(ACTOR, VERSION_ID, { title: 'نسخه ۲' }));

      expect(body).toMatchObject({
        statusCode: 409,
        code: FINANCIAL_SETTINGS_ERROR.TRANSITION,
        status: 'DRAFT',
      });
      expect(repository.createDraft).not.toHaveBeenCalled();
    });

    it('maps identity → identity, mints NOTHING, and hands over the codePaths computed in memory (§4.7)', async () => {
      const source = chartWithSubtree({ version: versionRow({ status: 'PUBLISHED' }) });
      const { repository, audit, service } = harness(source);
      repository.createDraft.mockResolvedValue(written(chart()));

      await service.clone(ACTOR, VERSION_ID, { title: 'کدینگ ۱۴۰۵', notes: 'بازچینش کدها' });

      const [, , , payload, clone, outbox] = repository.createDraft.mock.calls[0] as [
        string,
        string,
        string,
        Record<string, unknown>,
        { sourceVersionId: string; codePathByStableId: Record<string, string> },
        Record<string, unknown>,
      ];
      // The ladder's size and the separator are the SOURCE's; the name and the note are the operator's.
      expect(payload).toMatchObject({
        title: 'کدینگ ۱۴۰۵',
        notes: 'بازچینش کدها',
        tierCount: 3,
        separator: '.',
      });
      // §4.7 step 5's "computed in memory": every path built by `buildCodePath` over the source's chains.
      expect(clone.sourceVersionId).toBe(VERSION_ID);
      expect(clone.codePathByStableId).toEqual({
        [ROOT]: '1.',
        [CHILD]: '1.11.',
        [GRANDCHILD]: '1.11.1101.',
      });
      // §4.7 step 8's event names the source, the new version and the pin decision.
      expect(outbox).toEqual({
        tenantId: ACTOR.tenantId,
        auditId: expect.stringMatching(/^audit-/),
        payload: expect.objectContaining({
          action: FINANCIAL_CHART_AUDIT_ACTION.CLONE,
          newValue: expect.objectContaining({
            sourceVersionId: VERSION_ID,
            clonedTiers: 3,
            clonedAccounts: 3,
            identitiesMinted: 0,
            pinResolved: null,
          }),
        }),
      });
      expect(auditedAct(audit).action).toBe('chart.clone');
    });

    it("refuses a stated pin that is not this tenant's ANALYTICAL_DIMENSIONS version, before anything is written", async () => {
      const source = chartWithSubtree({ version: versionRow({ status: 'PUBLISHED' }) });
      const { repository, service } = harness(source);
      repository.resolveDimensionVersion.mockResolvedValue(null);

      const body = await refusalOf(() =>
        service.clone(ACTOR, VERSION_ID, { title: 'نسخه ۲', dimensionVersionId: PIN_ID })
      );

      expect(body.statusCode).toBe(409);
      expect(body.code).toBe(FINANCIAL_CHART_ERROR.DIMENSION_VERSION_INVALID);
      expect(repository.resolveDimensionVersion).toHaveBeenCalledWith(ACTOR.tenantId, PIN_ID);
      expect(repository.createDraft).not.toHaveBeenCalled();
    });
  });

  describe('replacing a draft payload (the compare-and-set of §6.3)', () => {
    it('parses the presented stamp, writes through ONE call, and records the changed fields', async () => {
      const { repository, audit, service } = harness(chart());
      repository.replacePayload.mockResolvedValue(written(chart()));

      const view = await service.updatePayload(ACTOR, VERSION_ID, {
        title: '  کدینگ ۱۴۰۵  ',
        tierCount: 3,
        expectedUpdatedAt: NOW.toISOString(),
      });

      const [tenantId, versionId, expected, payload, outbox] = repository.replacePayload.mock
        .calls[0] as [string, string, Date, Record<string, unknown>, unknown];
      expect(tenantId).toBe(ACTOR.tenantId);
      expect(versionId).toBe(VERSION_ID);
      // The stamp travels as a DATE, so the compare-and-set compares instants rather than strings.
      expect(expected).toEqual(NOW);
      expect(payload).toEqual({
        title: 'کدینگ ۱۴۰۵',
        description: null,
        tierCount: 3,
        separator: '.',
        dimensionVersionId: null,
        notes: null,
      });
      expect(outbox).toEqual({
        tenantId: ACTOR.tenantId,
        auditId: expect.stringMatching(/^audit-/),
        payload: expect.objectContaining({ action: FINANCIAL_CHART_AUDIT_ACTION.UPDATE_PAYLOAD }),
      });
      expect(auditedAct(audit).changedFields).toEqual(['title']);
      expect(view.version.id).toBe(VERSION_ID);
    });

    it('refuses a STALE stamp with the typed 409 that names BOTH instants', async () => {
      const later = new Date('2026-11-11T09:00:00.000Z');
      const { repository, service } = harness(chart());
      repository.replacePayload.mockResolvedValue({ status: 'conflict' });
      repository.findVersion.mockResolvedValue(versionRow({ updatedAt: later }));

      const body = await refusalOf(() =>
        service.updatePayload(ACTOR, VERSION_ID, {
          title: 'کدینگ ۱۴۰۵',
          tierCount: 3,
          expectedUpdatedAt: NOW.toISOString(),
        })
      );

      expect(body).toMatchObject({
        statusCode: 409,
        code: FINANCIAL_SETTINGS_ERROR.VERSION_CONFLICT,
        versionId: VERSION_ID,
        expectedUpdatedAt: NOW.toISOString(),
        currentUpdatedAt: later.toISOString(),
      });
    });

    it("answers a version that is another tenant's (or has since vanished) with the 404, not the conflict", async () => {
      const { repository, service } = harness(chart());
      repository.replacePayload.mockResolvedValue({ status: 'missing' });

      const body = await refusalOf(() =>
        service.updatePayload(ACTOR, VERSION_ID, { title: 'x', tierCount: 3 })
      );

      expect(body.statusCode).toBe(404);
      expect(body.code).toBe(FINANCIAL_CHART_NOT_FOUND.VERSION);
    });

    it('refuses an edit of a version that is no longer a DRAFT, before any write', async () => {
      const published = chart({ version: versionRow({ status: 'PUBLISHED' }) });
      const { repository, service } = harness(published);

      const body = await refusalOf(() =>
        service.updatePayload(ACTOR, VERSION_ID, { title: 'x', tierCount: 3 })
      );

      expect(body).toMatchObject({
        statusCode: 409,
        code: FINANCIAL_SETTINGS_ERROR.NOT_EDITABLE,
        status: 'PUBLISHED',
      });
      expect(repository.replacePayload).not.toHaveBeenCalled();
    });

    it("refuses a payload whose ladder size contradicts the rungs, with C1's TIER_INVALID", async () => {
      const { repository, service } = harness(chart());

      const body = await refusalOf(() =>
        service.updatePayload(ACTOR, VERSION_ID, { title: 'x', tierCount: 4 })
      );

      expect(body.code).toBe(FINANCIAL_CHART_ERROR.TIER_INVALID);
      expect(repository.replacePayload).not.toHaveBeenCalled();
    });

    it('refuses a malformed stamp as a 400 rather than comparing it', async () => {
      const { repository, service } = harness(chart());

      const body = await refusalOf(() =>
        service.updatePayload(ACTOR, VERSION_ID, {
          title: 'x',
          tierCount: 3,
          expectedUpdatedAt: 'not-a-date',
        })
      );

      expect(body).toMatchObject({ statusCode: 400, field: 'expectedUpdatedAt' });
      expect(repository.replacePayload).not.toHaveBeenCalled();
    });
  });

  describe('writing the ladder', () => {
    it('accepts a shorter ladder when no account sits on the removed rung, and records it in the event', async () => {
      const { repository, audit, service } = harness(chart());
      repository.writeLadder.mockResolvedValue(written(chart({ tiers: ladder().slice(0, 2) })));

      await service.writeLadder(ACTOR, VERSION_ID, [
        { ordinal: 2, code: '11', title: 'کل', codeLength: 2, isPostingCapable: true },
        { ordinal: 1, code: '1', title: 'گروه', codeLength: 1, isPostingCapable: false },
      ]);

      const [tenantId, versionId, writes, outbox] = repository.writeLadder.mock.calls[0] as [
        string,
        string,
        { ordinal: number }[],
        unknown,
      ];
      expect(tenantId).toBe(ACTOR.tenantId);
      expect(versionId).toBe(VERSION_ID);
      // The order of the REQUEST does not matter; the ladder's own order is what travels.
      expect(writes.map((tier) => tier.ordinal)).toEqual([1, 2]);
      expect(outbox).toEqual({
        tenantId: ACTOR.tenantId,
        auditId: expect.stringMatching(/^audit-/),
        payload: expect.objectContaining({ action: FINANCIAL_CHART_AUDIT_ACTION.UPDATE_LADDER }),
      });
      expect(auditedAct(audit).newValue).toMatchObject({
        ladder: [{ ordinal: 1 }, { ordinal: 2 }],
      });
    });

    it("refuses removing a rung that still holds accounts, with C1's TIER_IN_USE", async () => {
      const { repository, service } = harness(chartWithSubtree());

      const body = await refusalOf(() =>
        service.writeLadder(ACTOR, VERSION_ID, [
          { ordinal: 1, code: '1', title: 'گروه', codeLength: 1, isPostingCapable: false },
          { ordinal: 2, code: '11', title: 'کل', codeLength: 2, isPostingCapable: true },
        ])
      );

      expect(body.code).toBe(FINANCIAL_CHART_ERROR.TIER_IN_USE);
      expect(repository.writeLadder).not.toHaveBeenCalled();
    });

    it("refuses a gap in the ordinals with C1's TIER_INVALID", async () => {
      const { repository, service } = harness(chart());

      const body = await refusalOf(() =>
        service.writeLadder(ACTOR, VERSION_ID, [
          { ordinal: 1, code: '1', title: 'گروه', codeLength: 1, isPostingCapable: false },
          { ordinal: 3, code: 'M', title: 'معین', codeLength: 4, isPostingCapable: true },
        ])
      );

      expect(body.code).toBe(FINANCIAL_CHART_ERROR.TIER_INVALID);
      expect(repository.writeLadder).not.toHaveBeenCalled();
    });

    it('refuses a rung whose code is blank, as a 400, before C1 is consulted', async () => {
      const { repository, service } = harness(chart());

      const body = await refusalOf(() =>
        service.writeLadder(ACTOR, VERSION_ID, [
          { ordinal: 1, code: '   ', title: 'گروه', codeLength: 1 },
        ])
      );

      expect(body).toMatchObject({ statusCode: 400, field: 'code' });
      expect(repository.writeLadder).not.toHaveBeenCalled();
    });
  });

  describe('adding an account', () => {
    it('derives the tier, mints both ids, computes the codePath and records ONE chart.account.create event', async () => {
      const { repository, audit, service } = harness(chart());
      repository.createAccount.mockResolvedValue(written(chart()));

      await service.addAccount(ACTOR, VERSION_ID, {
        code: '۱۲',
        title: '  بانکها  ',
        parentStableId: ROOT,
        nature: 'DEBIT',
        isPosting: true,
      });

      const [tenantId, versionId, userId, write, outbox] = repository.createAccount.mock
        .calls[0] as [
        string,
        string,
        string,
        {
          accountId: string;
          stableId: string;
          tierOrdinal: number;
          parentStableId: string | null;
          code: string;
          title: string;
          codePath: string;
        },
        unknown,
      ];
      expect(tenantId).toBe(ACTOR.tenantId);
      expect(versionId).toBe(VERSION_ID);
      expect(userId).toBe(ACTOR.userId);
      // §4.3 row 2: the tier is the PARENT's plus one — never a client-stated field.
      expect(write.tierOrdinal).toBe(2);
      expect(write.parentStableId).toBe(ROOT);
      // §7.6: Persian digits are accepted and normalised; the title is trimmed.
      expect(write.code).toBe('12');
      expect(write.title).toBe('بانکها');
      // §4.7 step 5's path computation: the chain `['1','12']` becomes `1.12.`.
      expect(write.codePath).toBe('1.12.');
      // BOTH ids are minted here, so C1 judged the id the identity row actually receives.
      expect(write.stableId).toMatch(/^[0-9a-f-]{36}$/);
      expect(write.accountId).toMatch(/^[0-9a-f-]{36}$/);
      expect(outbox).toEqual({
        tenantId: ACTOR.tenantId,
        auditId: expect.stringMatching(/^audit-/),
        payload: expect.objectContaining({
          action: FINANCIAL_CHART_AUDIT_ACTION.ACCOUNT_CREATE,
          resourceId: VERSION_ID,
        }),
      });
      expect(auditedAct(audit).newValue).toMatchObject({
        stableId: write.stableId,
        accountId: write.accountId,
        code: '12',
        tierOrdinal: 2,
        codePath: '1.12.',
      });
    });

    it('creates a tier-1 account at ordinal 1, with no parent, on a 4-digit-max ladder', async () => {
      const { repository, service } = harness(chart());
      repository.createAccount.mockResolvedValue(written(chart()));

      await service.addAccount(ACTOR, VERSION_ID, {
        code: '2',
        title: 'بستانکار',
        nature: 'CREDIT',
      });

      const write = repository.createAccount.mock.calls[0][3] as {
        tierOrdinal: number;
        parentStableId: string | null;
        codePath: string;
      };
      expect(write.tierOrdinal).toBe(1);
      expect(write.parentStableId).toBeNull();
      expect(write.codePath).toBe('2.');
    });

    it('inherits the nature from the tier-1 ancestor when the caller omits it (§4.3 row 7)', async () => {
      const creditRoot = chart({
        accounts: [
          accountRow(ROOT_ROW, ROOT, '1', TIER1, null, {
            isAggregate: true,
            nature: 'CREDIT',
            codePath: '1.',
          }),
        ],
      });
      const { repository, service } = harness(creditRoot);
      repository.createAccount.mockResolvedValue(written(chart()));

      await service.addAccount(ACTOR, VERSION_ID, {
        code: '11',
        title: 'حساب کل',
        parentStableId: ROOT,
      });

      const write = repository.createAccount.mock.calls[0][3] as { nature: string };
      expect(write.nature).toBe('CREDIT');
    });

    it('refuses an omitted nature on a TIER-1 account, where there is nothing to inherit', async () => {
      const { repository, service } = harness(chart());

      const body = await refusalOf(() =>
        service.addAccount(ACTOR, VERSION_ID, { code: '9', title: 'بیطرف' })
      );

      expect(body).toMatchObject({ statusCode: 400, field: 'nature' });
      expect(repository.createAccount).not.toHaveBeenCalled();
    });

    it("refuses a parent this version does not hold, with C1's TIER_MISMATCH", async () => {
      const { repository, service } = harness(chart());

      const body = await refusalOf(() =>
        service.addAccount(ACTOR, VERSION_ID, {
          code: '12',
          title: 'x',
          parentStableId: 'not-an-account',
          nature: 'DEBIT',
        })
      );

      expect(body.code).toBe(FINANCIAL_CHART_ERROR.TIER_MISMATCH);
      expect(repository.createAccount).not.toHaveBeenCalled();
    });

    it("refuses a malformed code as a 400 and a DUPLICATE code as C1's CODE_DUPLICATE", async () => {
      const { repository, service } = harness(chart());

      const malformed = await refusalOf(() =>
        service.addAccount(ACTOR, VERSION_ID, { code: '11a', title: 'x', nature: 'DEBIT' })
      );
      const duplicate = await refusalOf(() =>
        service.addAccount(ACTOR, VERSION_ID, {
          code: '11',
          title: 'تکراری',
          parentStableId: ROOT,
          nature: 'DEBIT',
        })
      );

      expect(malformed).toMatchObject({
        statusCode: 400,
        code: FINANCIAL_CHART_ERROR.CODE_FORMAT,
        field: 'code',
      });
      expect(duplicate.code).toBe(FINANCIAL_CHART_ERROR.CODE_DUPLICATE);
      expect(repository.createAccount).not.toHaveBeenCalled();
    });

    it("refuses a posting account at a rung the ladder marks NON-posting, with C1's TIER_MISMATCH", async () => {
      const { repository, service } = harness(chart());

      const body = await refusalOf(() =>
        service.addAccount(ACTOR, VERSION_ID, {
          code: '3',
          title: 'گروه',
          nature: 'DEBIT',
          isPosting: true,
        })
      );

      expect(body.code).toBe(FINANCIAL_CHART_ERROR.TIER_MISMATCH);
      expect(repository.createAccount).not.toHaveBeenCalled();
    });

    it("refuses a child under a POSTING parent, with C1's aggregate/posting pair", async () => {
      const { repository, service } = harness(chart());

      const body = await refusalOf(() =>
        service.addAccount(ACTOR, VERSION_ID, {
          code: '1101',
          title: 'زیر حساب',
          parentStableId: CHILD,
          nature: 'DEBIT',
        })
      );

      expect(body.code).toBe(FINANCIAL_CHART_ERROR.AGGREGATE_CONFLICT);
      expect(repository.createAccount).not.toHaveBeenCalled();
    });

    it("flags every control account in FS-2A, with C1's CONTROL_NEEDS_DIMENSION", async () => {
      const { repository, service } = harness(chart());

      const body = await refusalOf(() =>
        service.addAccount(ACTOR, VERSION_ID, {
          code: '12',
          title: 'کنترلی',
          parentStableId: ROOT,
          nature: 'DEBIT',
          isControl: true,
        })
      );

      expect(body.code).toBe(FINANCIAL_CHART_ERROR.CONTROL_NEEDS_DIMENSION);
      expect(repository.createAccount).not.toHaveBeenCalled();
    });

    it('BUILDS NO AUDIT EVENT when the act is refused — nothing was written, so nothing is recorded', async () => {
      const { audit, service } = harness(chart());

      await refusalOf(() =>
        service.addAccount(ACTOR, VERSION_ID, { code: '11a', title: 'x', nature: 'DEBIT' })
      );

      expect(audit.buildOutboxPayload).not.toHaveBeenCalled();
    });
  });

  describe('editing an account', () => {
    it('writes a title-only edit WITHOUT touching any codePath, and records exactly what changed', async () => {
      const { repository, audit, service } = harness(chart());
      repository.updateAccount.mockResolvedValue(written(chart()));

      await service.updateAccount(ACTOR, VERSION_ID, CHILD, { title: '  موجودی نقد  ' });

      const [tenantId, versionId, stableId, patch, outbox] = repository.updateAccount.mock
        .calls[0] as [string, string, string, Record<string, unknown>, unknown];
      expect(tenantId).toBe(ACTOR.tenantId);
      expect(versionId).toBe(VERSION_ID);
      expect(stableId).toBe(CHILD);
      // A title is not part of an address: no `codePath`, and no descendant map, travel with it.
      expect(patch).toEqual({ title: 'موجودی نقد' });
      expect(patch).not.toHaveProperty('codePath');
      expect(patch).not.toHaveProperty('descendantCodePaths');
      expect(outbox).toEqual({
        tenantId: ACTOR.tenantId,
        auditId: expect.stringMatching(/^audit-/),
        payload: expect.objectContaining({ action: FINANCIAL_CHART_AUDIT_ACTION.ACCOUNT_UPDATE }),
      });
      expect(auditedAct(audit).changedFields).toEqual(['title']);
    });

    it('re-codes a LEAF and computes its new path with buildCodePath', async () => {
      const { repository, service } = harness(chart());
      repository.updateAccount.mockResolvedValue(written(chart()));

      await service.updateAccount(ACTOR, VERSION_ID, CHILD, { code: '۱۲' });

      const patch = repository.updateAccount.mock.calls[0][3] as {
        code?: string;
        codePath?: string;
        descendantCodePaths?: Record<string, string>;
      };
      expect(patch.code).toBe('12');
      expect(patch.codePath).toBe('1.12.');
      expect(patch.descendantCodePaths).toBeUndefined();
    });

    it('REFUSES re-coding an account that still has children — C1s prefix rule, recorded as a finding', async () => {
      // The re-cut of a whole subtree is not an act this service offers: a parent's new code cannot keep
      // its children's prefixes, so C1 refuses it. The consequence — that the subtree `codePath` rewrite
      // §4.4.1 describes cannot fire while this rule holds — is stated in the C2 report rather than
      // worked around here.
      const { repository, service } = harness(chartWithSubtree());

      const body = await refusalOf(() =>
        service.updateAccount(ACTOR, VERSION_ID, CHILD, { code: '12' })
      );

      expect(body.code).toBe(FINANCIAL_CHART_ERROR.CODE_FORMAT);
      expect(repository.updateAccount).not.toHaveBeenCalled();
    });

    it("refuses a re-parent across tiers and a re-parent under this account's own descendant, both as C1s CYCLE", async () => {
      const { repository, service } = harness(chartWithSubtree());

      const acrossTiers = await refusalOf(() =>
        service.updateAccount(ACTOR, VERSION_ID, GRANDCHILD, { parentStableId: ROOT })
      );
      const loop = await refusalOf(() =>
        service.updateAccount(ACTOR, VERSION_ID, CHILD, { parentStableId: GRANDCHILD })
      );

      expect(acrossTiers.code).toBe(FINANCIAL_CHART_ERROR.CYCLE);
      expect(loop.code).toBe(FINANCIAL_CHART_ERROR.CYCLE);
      expect(repository.updateAccount).not.toHaveBeenCalled();
    });

    it("refuses flipping a parent into a POSTING account, with C1's aggregate/posting pair", async () => {
      const { repository, service } = harness(chartWithSubtree());

      const body = await refusalOf(() =>
        service.updateAccount(ACTOR, VERSION_ID, CHILD, { isPosting: true })
      );

      expect(body.code).toBe(FINANCIAL_CHART_ERROR.AGGREGATE_CONFLICT);
      expect(repository.updateAccount).not.toHaveBeenCalled();
    });

    it('answers an identity this version does not hold with the account 404 — foreign and absent alike', async () => {
      const foreign = harness(chart());
      const absent = harness(chart());

      const foreignBody = await refusalOf(() =>
        foreign.service.updateAccount(ACTOR, VERSION_ID, 'not-here', { title: 'x' })
      );
      const absentBody = await refusalOf(() =>
        absent.service.updateAccount(ACTOR, VERSION_ID, 'also-not-here', { title: 'x' })
      );

      expect(foreignBody).toMatchObject({
        statusCode: 404,
        code: FINANCIAL_CHART_NOT_FOUND.ACCOUNT,
        versionId: VERSION_ID,
      });
      expect(absentBody.message).toBe(foreignBody.message);
      expect(foreign.repository.updateAccount).not.toHaveBeenCalled();
    });
  });

  describe('deactivating and reactivating', () => {
    it("refuses deactivating a header with ACTIVE descendants, with C1's HAS_CHILDREN", async () => {
      const { repository, service } = harness(chart());

      const body = await refusalOf(() => service.deactivateAccount(ACTOR, VERSION_ID, ROOT));

      expect(body.code).toBe(FINANCIAL_CHART_ERROR.HAS_CHILDREN);
      expect(body.activeDescendantCount).toBe(1);
      expect(repository.setAccountActive).not.toHaveBeenCalled();
    });

    it('ALLOWS it when the only descendants are already INACTIVE — the count is of ACTIVE ones', async () => {
      const dormant = chart({
        accounts: [
          accountRow(ROOT_ROW, ROOT, '1', TIER1, null, { isAggregate: true, codePath: '1.' }),
          accountRow(CHILD_ROW, CHILD, '11', TIER2, ROOT_ROW, {
            isPosting: true,
            isActive: false,
            codePath: '1.11.',
          }),
        ],
      });
      const { repository, audit, service } = harness(dormant);
      repository.setAccountActive.mockResolvedValue(written(dormant));

      await service.deactivateAccount(ACTOR, VERSION_ID, ROOT);

      const [, , stableId, isActive, outbox] = repository.setAccountActive.mock.calls[0] as [
        string,
        string,
        string,
        boolean,
        unknown,
      ];
      expect(stableId).toBe(ROOT);
      expect(isActive).toBe(false);
      expect(outbox).toEqual({
        tenantId: ACTOR.tenantId,
        auditId: expect.stringMatching(/^audit-/),
        payload: expect.objectContaining({
          action: FINANCIAL_CHART_AUDIT_ACTION.ACCOUNT_DEACTIVATE,
          changedFields: ['isActive'],
        }),
      });
      expect(auditedAct(audit).newValue).toMatchObject({ stableId: ROOT, isActive: false });
    });

    it('is IDEMPOTENT: a second deactivation writes nothing and records nothing', async () => {
      const inactive = chart({
        accounts: [
          accountRow(ROOT_ROW, ROOT, '1', TIER1, null, {
            isAggregate: true,
            isActive: false,
            codePath: '1.',
          }),
          accountRow(CHILD_ROW, CHILD, '11', TIER2, ROOT_ROW, {
            isPosting: true,
            codePath: '1.11.',
          }),
        ],
      });
      const { repository, audit, service } = harness(inactive);

      const view = await service.deactivateAccount(ACTOR, VERSION_ID, ROOT);

      expect(repository.setAccountActive).not.toHaveBeenCalled();
      expect(audit.buildOutboxPayload).not.toHaveBeenCalled();
      expect(view.accounts[0].isActive).toBe(false);
    });

    it('reactivates ONE account and records chart.account.reactivate', async () => {
      const inactive = chart({
        accounts: [
          accountRow(ROOT_ROW, ROOT, '1', TIER1, null, { isAggregate: true, codePath: '1.' }),
          accountRow(CHILD_ROW, CHILD, '11', TIER2, ROOT_ROW, {
            isPosting: true,
            isActive: false,
            codePath: '1.11.',
          }),
        ],
      });
      const { repository, audit, service } = harness(inactive);
      repository.setAccountActive.mockResolvedValue(written(inactive));

      await service.reactivateAccount(ACTOR, VERSION_ID, CHILD);

      expect(repository.setAccountActive.mock.calls[0][3]).toBe(true);
      expect(auditedAct(audit).action).toBe(FINANCIAL_CHART_AUDIT_ACTION.ACCOUNT_REACTIVATE);
    });

    it('is IDEMPOTENT the other way too: reactivating an ACTIVE account writes nothing', async () => {
      const { repository, audit, service } = harness(chart());

      await service.reactivateAccount(ACTOR, VERSION_ID, CHILD);

      expect(repository.setAccountActive).not.toHaveBeenCalled();
      expect(audit.buildOutboxPayload).not.toHaveBeenCalled();
    });

    it('refuses an unknown identity with the account 404', async () => {
      const { repository, service } = harness(chart());

      const body = await refusalOf(() => service.deactivateAccount(ACTOR, VERSION_ID, 'not-here'));

      expect(body).toMatchObject({
        statusCode: 404,
        code: FINANCIAL_CHART_NOT_FOUND.ACCOUNT,
      });
      expect(repository.setAccountActive).not.toHaveBeenCalled();
    });

    it('reactivates a child whose ANCESTOR is inactive — no §4.3 rule forbids it, and this phase invents none', async () => {
      // The gap is deliberate and documented (the service's own note, and the C2 report's open points):
      // §4.3 says nothing about an active account beneath an inactive ancestor, so no code is invented for
      // it. This test PINS the current behaviour so a later phase cannot change it silently.
      const torn = chart({
        accounts: [
          accountRow(ROOT_ROW, ROOT, '1', TIER1, null, {
            isAggregate: true,
            isActive: false,
            codePath: '1.',
          }),
          accountRow(CHILD_ROW, CHILD, '11', TIER2, ROOT_ROW, {
            isPosting: true,
            isActive: false,
            codePath: '1.11.',
          }),
        ],
      });
      const { repository, service } = harness(torn);
      repository.setAccountActive.mockResolvedValue(written(torn));

      await service.reactivateAccount(ACTOR, VERSION_ID, CHILD);

      expect(repository.setAccountActive).toHaveBeenCalledTimes(1);
      expect(repository.setAccountActive.mock.calls[0][3]).toBe(true);
    });
  });

  describe('determinism', () => {
    it('produces the SAME report for the same rows supplied in a different order', async () => {
      const forwards = chartWithSubtree();
      const backwards = chartWithSubtree({
        tiers: [...ladder()].reverse(),
        accounts: [...chartWithSubtree().accounts].reverse(),
      });

      const first = await harness(forwards).service.structuralReport(ACTOR, VERSION_ID);
      const second = await harness(backwards).service.structuralReport(ACTOR, VERSION_ID);

      // Byte-identical: the projection orders the ladder and the accounts itself (`orderTiers`,
      // `orderAccounts`), so nothing downstream depends on the order a query happened to return.
      expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    });
  });
});
