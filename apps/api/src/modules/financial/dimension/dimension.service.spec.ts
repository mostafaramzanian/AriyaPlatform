import type { FinancialConfigurationVersion } from '../../../generated/financial-client';
import { FINANCIAL_AUDIT_RESOURCE } from '../financial.constants';
import type { FinancialActor } from '../financial-actor';
import { FINANCIAL_SETTINGS_AUDIT_ACTION } from '../settings/settings.service';
import { FINANCIAL_SETTINGS_ERROR } from '../settings/settings';
import { FINANCIAL_DIMENSION_ERROR, FINANCIAL_DIMENSION_SCOPE } from './dimension';
import type { FinancialDimensionPayloadWrite } from './dimension';
import type { FinancialDimensionRecord } from './dimension.repository';
import { FinancialDimensionService } from './dimension.service';

/**
 * FS-2B / STAGE 3 — THE DIMENSION SERVICE: the act ORDER, proved against a fake repository and a fake gateway.
 *
 * WHY THE ORDER IS THE SUBJECT OF THIS FILE
 * -----------------------------------------
 * Every interesting failure of a versioned dimension is an ordering one: opening a second draft for a tenant that
 * already has one, judging a write against the PROSPECTIVE ladder instead of the stored one, letting a replace
 * reach a version somebody already certified, removing a level identity a PUBLISHED chart still requires,
 * overwriting an edit another operator made two seconds ago. The repository is FAKED precisely so those rules are
 * examined alone: the SQL is the repository's contract, and the DATABASE facts behind it — the composite keys, the
 * open-draft index, the `versionScope` CHECK — are the repository spec's declared non-claims and the database
 * lab's subject, not this file's.
 *
 * THE TENANT COMES FROM THE ACTOR, AND NOTHING ELSE. Every assertion here that names a tenant names
 * `ACTOR.tenantId`, and one test states a DIFFERENT tenant inside the request body to prove that the body is not
 * where the authority lives.
 *
 * THE AUDIT ASSERTIONS ARE NOT DECORATION: the brief requires an event to be transactionally consistent with the
 * operation it describes, and that is visible exactly here — a mutation BUILDS its payload with the gateway and
 * HANDS IT TO THE REPOSITORY, which writes it inside the same transaction. A refused act builds NONE.
 *
 * WHAT IS ASSERTED AGAINST THE DOMAIN RATHER THAN RESTATED: every refusal below is compared with the code
 * `dimension.ts` defines — `LEVEL_INVALID`, `LEVEL_DUPLICATE`, `HIERARCHY_CONFLICT`, `LEVEL_KIND_CONFLICT`,
 * `LEVEL_IN_USE`, `VALUE_ORPHANED` — so a rule that drifted in Stage 2 fails HERE too.
 */

const ACTOR: FinancialActor = {
  tenantId: 'tenant-a',
  userId: 'user-1',
  requestId: 'req-1',
  correlationId: 'corr-1',
  ip: null,
  userAgent: null,
};
const OTHER_TENANT = 'tenant-b';
const VERSION_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const SOURCE_ID = 'aaaaaaaa-0000-4000-8000-000000000009';
const CONFIG_ID = 'bbbbbbbb-0000-4000-8000-000000000001';
const IDENTITY_1 = 'cccccccc-0000-4000-8000-000000000001';
const IDENTITY_3 = 'cccccccc-2222-4000-8000-000000000001';
const LEVEL_1 = 'eeeeeeee-0000-4000-8000-000000000001';
const LEVEL_2 = 'eeeeeeee-1111-4000-8000-000000000001';
const NOW = new Date('2026-11-12T08:00:00.000Z');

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
    scope: FINANCIAL_DIMENSION_SCOPE,
    versionNumber: 3,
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
    // `§P§17-E` — unapproved: no evidence, as every real row holds until an approval happens.
    approvedAt: null,
    approvedByUserId: null,
    publishedAt: null,
    publishedByUserId: null,
    archivedAt: null,
    archivedByUserId: null,
    ...overrides,
  };
}

/** One rung of the persisted ladder. */
function levelRow(overrides: Partial<FinancialDimensionRecord['levels'][number]> = {}) {
  return {
    id: LEVEL_1,
    tenantId: ACTOR.tenantId,
    dimensionConfigurationId: CONFIG_ID,
    versionId: VERSION_ID,
    levelIdentityId: IDENTITY_1,
    ordinal: 1,
    code: '1',
    title: 'مرکز هزینه',
    valueKind: 'COST_CENTER' as const,
    parentLevelId: null,
    selfHierarchical: false,
    isActive: true,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/** A version loaded whole, as the repository hands it to the service. */
function recordRow(overrides: Partial<FinancialDimensionRecord> = {}): FinancialDimensionRecord {
  return {
    version: versionRow(),
    payload: {
      id: CONFIG_ID,
      tenantId: ACTOR.tenantId,
      versionId: VERSION_ID,
      versionScope: FINANCIAL_DIMENSION_SCOPE,
      levelCeiling: 2,
      notes: null,
      createdAt: NOW,
      updatedAt: NOW,
    },
    levels: [levelRow()],
    ...overrides,
  };
}

/** A body the domain ACCEPTS, so each test states only the field it is about. */
function validInput(
  overrides: Record<string, unknown> = {}
): Parameters<FinancialDimensionService['createDraft']>[1] {
  return {
    levelCeiling: 2,
    notes: null,
    levels: [
      { ordinal: 1, code: '1', title: 'مرکز هزینه', valueKind: 'COST_CENTER' },
      { ordinal: 2, code: '11', title: 'پروژه', valueKind: 'PROJECT', parentOrdinal: 1 },
    ],
    ...overrides,
  } as Parameters<FinancialDimensionService['createDraft']>[1];
}

/* ------------------------------------------------------------------------------------------------
 * The doubles: a repository that RECORDS, and a gateway that ENVELOPES
 * ---------------------------------------------------------------------------------------------- */

interface FakeRepository {
  loadVersion: jest.Mock;
  findVersion: jest.Mock;
  findDraft: jest.Mock;
  createDraft: jest.Mock;
  replacePayload: jest.Mock;
  loadLevelIdentityIds: jest.Mock;
  loadValuesForIdentities: jest.Mock;
  loadPublishedChartReferences: jest.Mock;
}

/**
 * Every method answers with the HONEST empty answer for a tenant that has nothing yet — `null` for a version,
 * `[]` for a list. A double that resolved `undefined` would let a test pass on "nothing was loaded" while
 * claiming "nothing exists", which is the distinction this whole phase is about.
 */
function makeRepository(): FakeRepository {
  return {
    loadVersion: jest.fn().mockResolvedValue(null),
    findVersion: jest.fn().mockResolvedValue(null),
    findDraft: jest.fn().mockResolvedValue(null),
    createDraft: jest.fn(),
    replacePayload: jest.fn().mockResolvedValue(null),
    loadLevelIdentityIds: jest.fn().mockResolvedValue([]),
    loadValuesForIdentities: jest.fn().mockResolvedValue([]),
    loadPublishedChartReferences: jest.fn().mockResolvedValue([]),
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

type DimensionRepositoryDouble = ConstructorParameters<typeof FinancialDimensionService>[0];
type DimensionAuditDouble = ConstructorParameters<typeof FinancialDimensionService>[1];

interface Harness {
  repository: FakeRepository;
  audit: ReturnType<typeof makeAudit>;
  service: FinancialDimensionService;
}

/** The service over fakes, with `loadVersion` already answering with the fixture (or with nothing). */
function harness(record: FinancialDimensionRecord | null = null): Harness {
  const repository = makeRepository();
  repository.loadVersion.mockResolvedValue(record);
  repository.findVersion.mockResolvedValue(record === null ? null : record.version);
  repository.createDraft.mockResolvedValue({ result: record ?? recordRow() });
  repository.replacePayload.mockResolvedValue(record === null ? null : { result: record });
  const audit = makeAudit();
  const service = new FinancialDimensionService(
    repository as unknown as DimensionRepositoryDouble,
    audit as unknown as DimensionAuditDouble
  );
  return { repository, audit, service };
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

/** The payload the service handed the repository to WRITE — the 4th argument of a create. */
function writtenPayload(repository: FakeRepository): FinancialDimensionPayloadWrite {
  expect(repository.createDraft).toHaveBeenCalledTimes(1);
  return repository.createDraft.mock.calls[0][3] as FinancialDimensionPayloadWrite;
}

/* ------------------------------------------------------------------------------------------------
 * createDraft — resolve the tenant, refuse a second draft, judge the ladder, then write
 * ---------------------------------------------------------------------------------------------- */

describe('FinancialDimensionService — createDraft', () => {
  it('refuses a SECOND draft for the tenant with FS-1\u2019s typed 409, naming the draft it found', async () => {
    const { repository, audit, service } = harness();
    repository.findDraft.mockResolvedValue(versionRow());

    const body = await refusalOf(() => service.createDraft(ACTOR, validInput()));

    expect(body).toMatchObject({
      statusCode: 409,
      code: FINANCIAL_SETTINGS_ERROR.DRAFT_EXISTS,
      draftId: VERSION_ID,
      draftVersionNumber: 3,
    });
    expect(repository.findDraft).toHaveBeenCalledWith(ACTOR.tenantId);
    expect(repository.createDraft).not.toHaveBeenCalled();
    expect(audit.buildOutboxPayload).not.toHaveBeenCalled();
  });

  it('authorizes from the ACTOR\u2019s tenant — a tenantId stated in the body is not where the authority lives', async () => {
    const { repository, service } = harness();
    repository.createDraft.mockResolvedValue({ result: recordRow() });

    await service.createDraft(ACTOR, validInput({ tenantId: OTHER_TENANT }));

    expect(repository.findDraft).toHaveBeenCalledWith(ACTOR.tenantId);
    const [tenantId, userId] = repository.createDraft.mock.calls[0] as [string, string];
    expect(tenantId).toBe(ACTOR.tenantId);
    expect(tenantId).not.toBe(OTHER_TENANT);
    expect(userId).toBe(ACTOR.userId);
  });

  it('hands the repository the WHOLE ladder, a freshly minted version id, and returns the PERSISTED view', async () => {
    const { repository, service } = harness();
    repository.createDraft.mockResolvedValue({ result: recordRow() });

    const view = await service.createDraft(ACTOR, validInput());

    const written = writtenPayload(repository);
    expect(written.levelCeiling).toBe(2);
    expect(written.levels.map((level) => level.ordinal)).toEqual([1, 2]);
    expect(repository.createDraft.mock.calls[0][2]).toMatch(/^[0-9a-f-]{36}$/);
    expect(view.version.id).toBe(VERSION_ID);
    expect(view.version.canEdit).toBe(true);
    expect(view.payload.levels.map((level) => level.ordinal)).toEqual([1]);
  });

  it('normalizes the payload before it is written — a stated note is TRIMMED, never stored raw', async () => {
    const { repository, service } = harness();
    repository.createDraft.mockResolvedValue({ result: recordRow() });

    await service.createDraft(ACTOR, validInput({ notes: '  یادداشت  ' }));

    expect(writtenPayload(repository).notes).toBe('یادداشت');
  });

  it('carries a CLONE source\u2019s ladder, KEEPING every identity, when the body states no ladder of its own', async () => {
    const source = recordRow({ version: versionRow({ id: SOURCE_ID, versionNumber: 2 }) });
    const { repository, audit, service } = harness(source);
    repository.createDraft.mockResolvedValue({ result: recordRow() });

    await service.createDraft(ACTOR, { levelCeiling: 1, cloneFromVersionId: SOURCE_ID });

    expect(repository.loadVersion).toHaveBeenCalledWith(ACTOR.tenantId, SOURCE_ID);
    expect(writtenPayload(repository).levels).toEqual([
      {
        levelIdentityId: IDENTITY_1,
        ordinal: 1,
        code: '1',
        title: 'مرکز هزینه',
        valueKind: 'COST_CENTER',
        selfHierarchical: false,
        isActive: true,
      },
    ]);
    expect(auditedAct(audit).newValue).toMatchObject({
      scope: FINANCIAL_DIMENSION_SCOPE,
      sourceVersionId: SOURCE_ID,
      identitiesKept: 1,
    });
  });

  it('replaces a clone source’s ladder with an EMPTY one when the body STATES `levels: []` (F-S5-1)', async () => {
    // THE RULING THIS TEST PINS. An explicitly empty ladder is a ladder the caller STATED. Reading it as «not
    // stated» — the `stated.length > 0` test that used to stand in `cloneLevels` — carried the source's rung
    // instead, which is the one thing the caller had just excluded. §5.8 and `levelCeiling: 0` make the empty
    // ladder a legitimate configuration, so it has to be expressible in ONE call: `POST`, and not `POST` then `PUT`.
    const source = recordRow({ version: versionRow({ id: SOURCE_ID, versionNumber: 2 }) });
    const { repository, audit, service } = harness(source);
    repository.createDraft.mockResolvedValue({ result: recordRow() });

    await service.createDraft(ACTOR, {
      levelCeiling: 0,
      levels: [],
      cloneFromVersionId: SOURCE_ID,
    });

    const written = writtenPayload(repository);
    expect(written.levels).toEqual([]);
    expect(auditedAct(audit).newValue).toMatchObject({
      scope: FINANCIAL_DIMENSION_SCOPE,
      sourceVersionId: SOURCE_ID,
      levels: 0,
      identitiesKept: 0,
    });
  });

  it('reads a stated `levels: null` as an EMPTY ladder — «not stated» has exactly one spelling, `undefined`', async () => {
    // `null` is not omission and it is not a third meaning: the DTO accepts it (`@IsOptional()`), the domain
    // normalizes it to `[]`, and this test is what makes that a contract rather than an accident of `?? []`.
    const source = recordRow({ version: versionRow({ id: SOURCE_ID }) });
    const { repository, service } = harness(source);
    repository.createDraft.mockResolvedValue({ result: recordRow() });

    await service.createDraft(ACTOR, {
      levelCeiling: 0,
      levels: null,
      cloneFromVersionId: SOURCE_ID,
    });

    expect(writtenPayload(repository).levels).toEqual([]);
  });

  it('replaces a clone source’s ladder WHOLESALE when the body states a non-empty one — no source rung is carried', async () => {
    const source = recordRow({ version: versionRow({ id: SOURCE_ID }) });
    const { repository, service } = harness(source);
    repository.createDraft.mockResolvedValue({ result: recordRow() });

    await service.createDraft(ACTOR, {
      levelCeiling: 2,
      cloneFromVersionId: SOURCE_ID,
      levels: [
        { ordinal: 1, code: 'B', title: 'شعبه', valueKind: 'BANK' },
        { ordinal: 2, code: 'P', title: 'پروژه', valueKind: 'PROJECT', parentOrdinal: 1 },
      ],
    });

    const written = writtenPayload(repository);
    // The two rungs are EXACTLY what was stated, plus the two defaults the domain applies at the write boundary
    // (`selfHierarchical: false`, `isActive: true`) — and nothing of the source's ladder is in it.
    expect(written.levels).toEqual([
      {
        ordinal: 1,
        code: 'B',
        title: 'شعبه',
        valueKind: 'BANK',
        selfHierarchical: false,
        isActive: true,
      },
      {
        ordinal: 2,
        code: 'P',
        title: 'پروژه',
        valueKind: 'PROJECT',
        parentOrdinal: 1,
        selfHierarchical: false,
        isActive: true,
      },
    ]);
    // And they are NEW levels: a rung the caller did not name an identity for mints one, so the source's
    // COST_CENTER identity is nowhere near this write.
    expect(written.levels.map((level) => level.levelIdentityId)).toEqual([undefined, undefined]);
  });

  it('answers the shared 404 for a clone source that is not this tenant\u2019s, and opens no version', async () => {
    const { repository, service } = harness(null);

    const body = await refusalOf(() =>
      service.createDraft(ACTOR, { levelCeiling: 0, cloneFromVersionId: SOURCE_ID })
    );

    expect(body).toMatchObject({ statusCode: 404, versionId: SOURCE_ID });
    expect(repository.createDraft).not.toHaveBeenCalled();
  });

  it('refuses a ceiling outside 0..6 as a 400 naming the FIELD, and writes nothing', async () => {
    const { repository, audit, service } = harness();

    const body = await refusalOf(() => service.createDraft(ACTOR, validInput({ levelCeiling: 7 })));

    expect(body).toMatchObject({
      statusCode: 400,
      code: FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID,
      field: 'levelCeiling',
    });
    expect(repository.createDraft).not.toHaveBeenCalled();
    expect(audit.buildOutboxPayload).not.toHaveBeenCalled();
  });

  it('refuses a clone that keeps an identity while CHANGING its kind — §5.6\u2019s relabelling rule', async () => {
    const source = recordRow({ version: versionRow({ id: SOURCE_ID }) });
    const { repository, service } = harness(source);

    const body = await refusalOf(() =>
      service.createDraft(
        ACTOR,
        validInput({
          cloneFromVersionId: SOURCE_ID,
          levels: [
            {
              ordinal: 1,
              code: '1',
              title: 'شعبه',
              valueKind: 'BANK',
              levelIdentityId: IDENTITY_1,
            },
          ],
        })
      )
    );

    expect(body).toMatchObject({
      statusCode: 409,
      code: FINANCIAL_DIMENSION_ERROR.LEVEL_KIND_CONFLICT,
    });
    expect(repository.createDraft).not.toHaveBeenCalled();
  });

  it('refuses a ladder that is not CONTIGUOUS from 1, before any write', async () => {
    const { repository, service } = harness();

    const body = await refusalOf(() =>
      service.createDraft(
        ACTOR,
        validInput({
          levelCeiling: 3,
          levels: [
            { ordinal: 1, code: '1', title: 'مرکز هزینه', valueKind: 'COST_CENTER' },
            { ordinal: 3, code: '111', title: 'سطح سوم', valueKind: 'FREE' },
          ],
        })
      )
    );

    expect(body).toMatchObject({ statusCode: 409, code: FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID });
    expect(repository.createDraft).not.toHaveBeenCalled();
  });

  it('refuses two rungs that keep the SAME identity — §4.5\u2019s duplicate, mirrored as a refusal', async () => {
    const { repository, service } = harness();

    const body = await refusalOf(() =>
      service.createDraft(
        ACTOR,
        validInput({
          levels: [
            {
              ordinal: 1,
              code: '1',
              title: 'مرکز هزینه',
              valueKind: 'COST_CENTER',
              levelIdentityId: IDENTITY_1,
            },
            {
              ordinal: 2,
              code: '11',
              title: 'پروژه',
              valueKind: 'PROJECT',
              levelIdentityId: IDENTITY_1,
            },
          ],
        })
      )
    );

    expect(body).toMatchObject({
      statusCode: 409,
      code: FINANCIAL_DIMENSION_ERROR.LEVEL_DUPLICATE,
    });
    expect(repository.createDraft).not.toHaveBeenCalled();
  });

  it('refuses a hierarchy a write cannot mean — a level that names its own ordinal as its parent', async () => {
    const { repository, service } = harness();

    const body = await refusalOf(() =>
      service.createDraft(
        ACTOR,
        validInput({
          levels: [
            { ordinal: 1, code: '1', title: 'مرکز هزینه', valueKind: 'COST_CENTER' },
            { ordinal: 2, code: '11', title: 'پروژه', valueKind: 'PROJECT', parentOrdinal: 2 },
          ],
        })
      )
    );

    expect(body).toMatchObject({
      statusCode: 409,
      code: FINANCIAL_DIMENSION_ERROR.HIERARCHY_CONFLICT,
    });
    expect(repository.createDraft).not.toHaveBeenCalled();
  });

  it('refuses a ceiling SHALLOWER than the ladder it must cover', async () => {
    const { repository, service } = harness();

    const body = await refusalOf(() => service.createDraft(ACTOR, validInput({ levelCeiling: 1 })));

    expect(body).toMatchObject({ statusCode: 409, code: FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID });
    expect(repository.createDraft).not.toHaveBeenCalled();
  });

  it('accepts an EMPTY ladder beside a ceiling of 0 — §5.8\u2019s tenant with no analytical needs', async () => {
    const { repository, service } = harness();
    repository.createDraft.mockResolvedValue({ result: recordRow() });

    await service.createDraft(ACTOR, { levelCeiling: 0 });

    expect(writtenPayload(repository).levels).toEqual([]);
    expect(writtenPayload(repository).levelCeiling).toBe(0);
  });

  it('audits the create ONCE with the CREATE action, and hands that SAME payload to the write', async () => {
    const { repository, audit, service } = harness();
    repository.createDraft.mockResolvedValue({ result: recordRow() });

    await service.createDraft(ACTOR, validInput());

    expect(auditedAct(audit)).toMatchObject({
      action: FINANCIAL_SETTINGS_AUDIT_ACTION.CREATE,
      resource: FINANCIAL_AUDIT_RESOURCE.SETTINGS,
    });
    expect(repository.createDraft.mock.calls[0][4]).toBe(
      audit.buildOutboxPayload.mock.results[0].value
    );
  });
});

/* ------------------------------------------------------------------------------------------------
 * updatePayload — a DRAFT's payload, replaced only while it is still a draft
 * ---------------------------------------------------------------------------------------------- */

describe('FinancialDimensionService — updatePayload', () => {
  it('answers the shared 404 for a version that is not this tenant\u2019s, and replaces nothing', async () => {
    const { repository, service } = harness(null);

    const body = await refusalOf(() => service.updatePayload(ACTOR, VERSION_ID, validInput()));

    expect(body).toMatchObject({ statusCode: 404, versionId: VERSION_ID });
    expect(repository.replacePayload).not.toHaveBeenCalled();
  });

  it('refuses to edit a version that is no longer a DRAFT — FS-1\u2019s code, with nothing changed', async () => {
    const { repository, audit, service } = harness(
      recordRow({ version: versionRow({ status: 'PUBLISHED' }) })
    );

    const body = await refusalOf(() => service.updatePayload(ACTOR, VERSION_ID, validInput()));

    expect(body).toMatchObject({
      statusCode: 409,
      code: FINANCIAL_SETTINGS_ERROR.NOT_EDITABLE,
      status: 'PUBLISHED',
    });
    expect(repository.replacePayload).not.toHaveBeenCalled();
    expect(audit.buildOutboxPayload).not.toHaveBeenCalled();
  });

  it('judges the PROSPECTIVE ladder before the transaction opens, so a refusal has nothing to undo', async () => {
    const { repository, service } = harness(recordRow());

    const body = await refusalOf(() =>
      service.updatePayload(
        ACTOR,
        VERSION_ID,
        validInput({
          levels: [
            { ordinal: 1, code: '1', title: 'مرکز هزینه', valueKind: 'COST_CENTER' },
            { ordinal: 3, code: '111', title: 'سطح سوم', valueKind: 'FREE' },
          ],
        })
      )
    );

    expect(body).toMatchObject({ statusCode: 409, code: FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID });
    expect(repository.loadVersion).toHaveBeenCalledTimes(1);
    expect(repository.replacePayload).not.toHaveBeenCalled();
  });

  it('passes the PARSED compare-and-set stamp, and answers 404 when the race was lost', async () => {
    const { repository, service } = harness(recordRow());
    repository.replacePayload.mockResolvedValue(null);

    const body = await refusalOf(() =>
      service.updatePayload(
        ACTOR,
        VERSION_ID,
        validInput({ expectedUpdatedAt: '2026-11-12T10:00:00.000Z' })
      )
    );

    expect(body).toMatchObject({ statusCode: 404 });
    const [tenantId, versionId, , stamp] = repository.replacePayload.mock.calls[0] as [
      string,
      string,
      FinancialDimensionPayloadWrite,
      Date,
    ];
    expect(tenantId).toBe(ACTOR.tenantId);
    expect(versionId).toBe(VERSION_ID);
    expect(stamp).toEqual(new Date('2026-11-12T10:00:00.000Z'));
  });

  it('sends NO stamp when the caller states none — last-writer-wins, knowingly', async () => {
    const { repository, service } = harness(recordRow());

    await service.updatePayload(ACTOR, VERSION_ID, validInput());

    expect(repository.replacePayload.mock.calls[0][3]).toBeNull();
  });

  it('refuses a MALFORMED stamp as a typed 409 naming the field, without touching the version', async () => {
    const { repository, service } = harness(recordRow());

    const body = await refusalOf(() =>
      service.updatePayload(ACTOR, VERSION_ID, validInput({ expectedUpdatedAt: 'دیروز' }))
    );

    expect(body).toMatchObject({
      statusCode: 409,
      code: FINANCIAL_SETTINGS_ERROR.VERSION_CONFLICT,
      field: 'expectedUpdatedAt',
    });
    expect(repository.replacePayload).not.toHaveBeenCalled();
  });

  it('refuses REMOVING a level identity a PUBLISHED chart REQUIRES — the real reference read decides it', async () => {
    const { repository, service } = harness(recordRow());
    repository.loadPublishedChartReferences.mockResolvedValue([
      { levelIdentityId: IDENTITY_1, requirement: 'REQUIRED' },
    ]);

    const body = await refusalOf(() =>
      service.updatePayload(ACTOR, VERSION_ID, validInput({ levelCeiling: 0, levels: [] }))
    );

    expect(repository.loadPublishedChartReferences).toHaveBeenCalledWith(
      ACTOR.tenantId,
      VERSION_ID
    );
    expect(body).toMatchObject({ statusCode: 409, code: FINANCIAL_DIMENSION_ERROR.LEVEL_IN_USE });
    expect(repository.replacePayload).not.toHaveBeenCalled();
  });

  it('asks the database about the values of the identities the write KEEPS, instead of assuming an empty list', async () => {
    const { repository, service } = harness(recordRow());

    await service.updatePayload(
      ACTOR,
      VERSION_ID,
      validInput({
        levelCeiling: 1,
        levels: [
          {
            ordinal: 1,
            code: '1',
            title: 'مرکز هزینه',
            valueKind: 'COST_CENTER',
            levelIdentityId: IDENTITY_1,
          },
        ],
      })
    );

    expect(repository.loadValuesForIdentities).toHaveBeenCalledWith(ACTOR.tenantId, [IDENTITY_1]);
    expect(repository.replacePayload).toHaveBeenCalledTimes(1);
  });

  it('audits the replacement with BOTH shapes, and sends no lifecycle field through a content operation', async () => {
    const { repository, audit, service } = harness(recordRow());

    await service.updatePayload(ACTOR, VERSION_ID, validInput());

    expect(auditedAct(audit)).toMatchObject({
      action: FINANCIAL_SETTINGS_AUDIT_ACTION.UPDATE,
      resource: FINANCIAL_AUDIT_RESOURCE.SETTINGS,
      resourceId: VERSION_ID,
      oldValue: { levelCeiling: 2, levels: 1 },
      newValue: { levelCeiling: 2, levels: 2 },
    });
    const written = repository.replacePayload.mock.calls[0][2] as FinancialDimensionPayloadWrite;
    expect(Object.keys(written).sort()).toEqual(['levelCeiling', 'levels', 'notes']);
  });
});

/* ------------------------------------------------------------------------------------------------
 * get — the payload a client reads, in the SAME shape the version view has
 * ---------------------------------------------------------------------------------------------- */

describe('FinancialDimensionService — get', () => {
  it('returns a persisted version as a view, with `canEdit` read from its STATUS', async () => {
    const { service } = harness(recordRow());

    const view = await service.get(ACTOR, VERSION_ID);

    expect(view.version).toMatchObject({
      id: VERSION_ID,
      scope: FINANCIAL_DIMENSION_SCOPE,
      versionNumber: 3,
      status: 'DRAFT',
      canEdit: true,
    });
    expect(view.payload.levelCeiling).toBe(2);
    expect(view.payload.levels[0]).toMatchObject({
      levelId: LEVEL_1,
      levelIdentityId: IDENTITY_1,
      ordinal: 1,
      code: '1',
      valueKind: 'COST_CENTER',
      isActive: true,
    });
  });

  it('reports a version that is no longer a draft as NOT editable', async () => {
    const { service } = harness(recordRow({ version: versionRow({ status: 'VALIDATED' }) }));

    await expect(service.get(ACTOR, VERSION_ID)).resolves.toMatchObject({
      version: { status: 'VALIDATED', canEdit: false },
    });
  });

  it('answers the shared 404 for a version id that is not this tenant\u2019s', async () => {
    const { service } = harness(null);

    const body = await refusalOf(() => service.get(ACTOR, VERSION_ID));

    expect(body).toMatchObject({ statusCode: 404, versionId: VERSION_ID });
  });
});

/* ------------------------------------------------------------------------------------------------
 * structuralReport — the rules run over AUTHORITATIVE rows, and a read never writes
 * ---------------------------------------------------------------------------------------------- */

describe('FinancialDimensionService — structuralReport', () => {
  it('reads the AUTHORITATIVE rows — the ladder, the values and the published references — and writes NOTHING', async () => {
    const { repository, audit, service } = harness(recordRow());

    await service.structuralReport(ACTOR, VERSION_ID);

    expect(repository.loadValuesForIdentities).toHaveBeenCalledWith(ACTOR.tenantId, [IDENTITY_1]);
    expect(repository.loadPublishedChartReferences).toHaveBeenCalledWith(
      ACTOR.tenantId,
      VERSION_ID
    );
    expect(repository.createDraft).not.toHaveBeenCalled();
    expect(repository.replacePayload).not.toHaveBeenCalled();
    expect(audit.buildOutboxPayload).not.toHaveBeenCalled();
  });

  it('reports the SCOPE and the owning version number, in the same shape a chart report has', async () => {
    const { service } = harness(recordRow());

    const report = await service.structuralReport(ACTOR, VERSION_ID);

    expect(report.scope).toBe(FINANCIAL_DIMENSION_SCOPE);
    expect(report.versionNumber).toBe(3);
    expect(report.blocking).toEqual([]);
  });

  it('REPORTS a blocking LEVEL_IN_USE instead of throwing — a read is not a gate', async () => {
    const { repository, service } = harness(recordRow({ levels: [levelRow({ isActive: false })] }));
    repository.loadPublishedChartReferences.mockResolvedValue([
      { levelIdentityId: IDENTITY_1, requirement: 'REQUIRED' },
    ]);

    const report = await service.structuralReport(ACTOR, VERSION_ID);

    expect(report.blocking.map((violation) => violation.code)).toContain(
      FINANCIAL_DIMENSION_ERROR.LEVEL_IN_USE
    );
  });

  it('carries VALUE_ORPHANED as a WARNING when a stored value names an identity this version does not list', async () => {
    const { repository, service } = harness(recordRow());
    repository.loadValuesForIdentities.mockResolvedValue([
      {
        id: LEVEL_2,
        levelIdentityId: IDENTITY_3,
        code: '9',
        title: 'شعبه شمال',
        parentValueId: null,
        isActive: true,
      },
    ]);

    const report = await service.structuralReport(ACTOR, VERSION_ID);

    expect(report.warnings.map((violation) => violation.code)).toEqual([
      FINANCIAL_DIMENSION_ERROR.VALUE_ORPHANED,
    ]);
    expect(report.blocking).toEqual([]);
  });

  it('answers the shared 404 for a version that is not this tenant\u2019s', async () => {
    const { repository, service } = harness(null);

    const body = await refusalOf(() => service.structuralReport(ACTOR, VERSION_ID));

    expect(body).toMatchObject({ statusCode: 404, versionId: VERSION_ID });
    expect(repository.loadValuesForIdentities).not.toHaveBeenCalled();
  });
});
