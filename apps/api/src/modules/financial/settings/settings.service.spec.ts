import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { FINANCIAL_AUDIT_RESOURCE } from '../financial.constants';
import { FINANCIAL_CHART_ERROR } from '../chart/chart';
import type { FinancialActor } from '../financial-actor';
import { FinancialSettingsService, FINANCIAL_SETTINGS_AUDIT_ACTION } from './settings.service';
import type { FinancialConfigurationVersionWithPayload } from './settings.repository';

/**
 * FS-1 — FINANCIAL SETTINGS: the lifecycle ORDER, proved against a fake repository.
 *
 * WHY THE ORDER IS THE SUBJECT OF THIS FILE
 * ---------------------------------------
 * Every interesting failure of a versioned configuration is an ordering one: editing a version
 * somebody already validated, publishing a successor dated before its predecessor, archiving the
 * version in force, opening a second draft. The repository is faked precisely so those rules are
 * examined alone — the SQL itself is the repository's contract, and the database constraints
 * (the `in_force` partial index and the `(tenant, scope, version_number)` unique key — both made
 * BOOK-AWARE by ADR-0007 `§P§17-A`, so they now cover `book_legal_entity_id` and `book_framework` too)
 * are what back
 * them in production.
 *
 * The audit assertions are not decoration either: "every state change is on the trail, stamped
 * with the tenant of the ACTOR" is the property the platform relies on, so each act below checks
 * the resource, the action verb and the before/after pair.
 */

const ACTOR: FinancialActor = {
  tenantId: 'tenant-a',
  userId: 'user-1',
  requestId: 'req-1',
  ip: null,
  userAgent: null,
};

const VERSION_ID = '11111111-1111-4111-8111-111111111111';
const SETTINGS_ID = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-11-01T00:00:00.000Z');

/** A fully-formed version row, so each test states only the field it is about. */
function row(
  overrides: Partial<FinancialConfigurationVersionWithPayload> = {}
): FinancialConfigurationVersionWithPayload {
  return {
    // ADR-0007 `§P§17-A` — the Book axis on the fixture, as the TENANT's own version (`null` pair).
    bookLegalEntityId: null,
    bookFramework: null,
    returnToTenantFrom: null,
    // FL-015 — no ACCOUNTING_RULES payload on an FS-1 fixture.
    accountingRulePayloads: [],

    id: VERSION_ID,
    tenantId: ACTOR.tenantId,
    scope: 'ENTITY_SETTINGS',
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
    // ADR-0007 `§P§17-E` — the approval surface, on the fixture as `null`: a version that has not been
    // approved carries no evidence, which is what every real row holds until an approval happens.
    approvedAt: null,
    approvedByUserId: null,
    publishedAt: null,
    publishedByUserId: null,
    archivedAt: null,
    archivedByUserId: null,
    entitySettings: {
      id: SETTINGS_ID,
      tenantId: ACTOR.tenantId,
      versionId: VERSION_ID,
      legalName: 'شرکت نمونه',
      baseCurrency: 'IRR',
      displayCurrency: 'IRR',
      currencyDisplayPolicy: 'BASE_UNIT',
      decimalPrecision: 0,
      numberFormat: 'PERSIAN_DIGITS',
      calendarSystem: 'JALALI',
      exchangeRateEntryMode: 'MANUAL',
      activeBranchName: null,
      createdAt: NOW,
      updatedAt: NOW,
      currencies: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          tenantId: ACTOR.tenantId,
          entitySettingsId: SETTINGS_ID,
          code: 'IRR',
          label: 'ریال',
          isBase: true,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
    },
    fiscalCalendar: null,
    // FS-2B / D3 — the version view's dimension arm. The relation is an ARRAY in the repository's
    // include (the child carries the 3-column scope key), so "no payload for this scope" is `[]`,
    // which is exactly what a non-dimension version loads.
    dimensionPayloads: [],
    ...overrides,
  };
}

/** A fiscal-calendar row, for the tests that need the other scope. */
function calendarRow(
  overrides: Partial<FinancialConfigurationVersionWithPayload> = {}
): FinancialConfigurationVersionWithPayload {
  return row({
    scope: 'FISCAL_CALENDAR',
    entitySettings: null,
    fiscalCalendar: {
      id: '44444444-4444-4444-8444-444444444444',
      tenantId: ACTOR.tenantId,
      versionId: VERSION_ID,
      fiscalYear: 1404,
      startMonth: 1,
      startDay: 1,
      periodCount: 12,
      hasAdjustmentPeriod: false,
      createdAt: NOW,
      updatedAt: NOW,
    },
    ...overrides,
  });
}

const ENTITY_INPUT = {
  legalName: '  شرکت نمونه  ',
  baseCurrency: 'IRR',
  displayCurrency: 'IRR',
  currencyDisplayPolicy: 'BASE_UNIT' as const,
  decimalPrecision: 0,
  numberFormat: 'PERSIAN_DIGITS' as const,
  calendarSystem: 'JALALI' as const,
  exchangeRateEntryMode: 'MANUAL' as const,
};

function build() {
  const repository = {
    listVersions: jest.fn().mockResolvedValue([]),
    findVersion: jest.fn().mockResolvedValue(null),
    findInForce: jest.fn().mockResolvedValue(null),
    findOpenPublished: jest.fn().mockResolvedValue(null),
    findDraft: jest.fn().mockResolvedValue(null),
    createEntitySettingsVersion: jest.fn(),
    createFiscalCalendarVersion: jest.fn(),
    replaceEntitySettingsPayload: jest.fn(),
    replaceFiscalCalendarPayload: jest.fn(),
    stampTransition: jest.fn(),
    publish: jest.fn(),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  /**
   * FS-2A / C4 — the CHART SLICE, as the lifecycle sees it: two callables and nothing else.
   *
   * The fake is this small on purpose. `settings.service.ts` is allowed to know that a scope MAY
   * have a certification gate and a publish gate; it is not allowed to know what either checks. A
   * double with a rule in it would be a second implementation of §4.3 living in FS-1's spec file —
   * the drift this plan exists to remove — so the chart's own rules are proved in
   * `chart.service.spec.ts` and against a real database in the e2e suite, and what is proved HERE is
   * only this: WHEN the lifecycle asks, and WHAT it does with the answer.
   */
  const chart = {
    assertCertifiable: jest.fn().mockResolvedValue(undefined),
    publishGate: jest.fn((): jest.Mock => jest.fn().mockResolvedValue(undefined)),
  };
  const service = new FinancialSettingsService(repository as never, audit as never, chart as never);
  return { repository, audit, chart, service };
}

/** The response body of a refusal, whatever its class — `getResponse()` is the contract. */
async function refusalBody(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await promise;
  } catch (error) {
    const refusal = error as BadRequestException | ConflictException | NotFoundException;
    return refusal.getResponse() as Record<string, unknown>;
  }
  throw new Error('expected the service to refuse, and it did not');
}

describe('financial settings service — create', () => {
  it('creates a draft from the NORMALIZED payload and audits it on the settings resource', async () => {
    const { repository, audit, service } = build();
    repository.createEntitySettingsVersion.mockResolvedValue(row());

    const view = await service.createEntitySettings(ACTOR, ENTITY_INPUT, '  یادداشت  ');

    expect(repository.createEntitySettingsVersion).toHaveBeenCalledWith(
      ACTOR.tenantId,
      ACTOR.userId,
      expect.objectContaining({
        legalName: 'شرکت نمونه',
        currencies: [{ code: 'IRR', label: 'IRR', isBase: true }],
      }),
      'یادداشت'
    );
    expect(view.status).toBe('DRAFT');
    expect(view.entitySettings?.legalName).toBe('شرکت نمونه');
    expect(view.canValidate).toBe(true);
    expect(view.canPublish).toBe(false);
    expect(audit.record).toHaveBeenCalledWith(
      ACTOR,
      expect.objectContaining({
        action: FINANCIAL_SETTINGS_AUDIT_ACTION.CREATE,
        resource: FINANCIAL_AUDIT_RESOURCE.SETTINGS,
        resourceId: VERSION_ID,
      })
    );
  });

  it('refuses a SECOND open draft of the same scope and writes nothing', async () => {
    const { repository, audit, service } = build();
    repository.findDraft.mockResolvedValue(row());

    const body = await refusalBody(service.createEntitySettings(ACTOR, ENTITY_INPUT, null));

    expect(body).toMatchObject({ statusCode: 409, draftId: VERSION_ID });
    expect(repository.createEntitySettingsVersion).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('refuses an invalid payload BEFORE touching the database', async () => {
    const { repository, service } = build();
    await expect(
      service.createEntitySettings(ACTOR, { ...ENTITY_INPUT, baseCurrency: 'irr' }, null)
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(repository.createEntitySettingsVersion).not.toHaveBeenCalled();
  });

  it('creates the fiscal scope through its own writer, with the same audit shape', async () => {
    const { repository, audit, service } = build();
    repository.createFiscalCalendarVersion.mockResolvedValue(calendarRow());

    const view = await service.createFiscalCalendar(
      ACTOR,
      { fiscalYear: 1404, startMonth: 1, startDay: 1, periodCount: 12 },
      null
    );

    expect(view.scope).toBe('FISCAL_CALENDAR');
    expect(view.fiscalCalendar).toEqual({
      fiscalYear: 1404,
      startMonth: 1,
      startDay: 1,
      periodCount: 12,
      hasAdjustmentPeriod: false,
    });
    expect(repository.createFiscalCalendarVersion).toHaveBeenCalledWith(
      ACTOR.tenantId,
      ACTOR.userId,
      {
        fiscalYear: 1404,
        startMonth: 1,
        startDay: 1,
        periodCount: 12,
        hasAdjustmentPeriod: false,
      },
      null
    );
    expect(audit.record).toHaveBeenCalledTimes(1);
  });
});

describe('financial settings service — read', () => {
  it('projects a row into the wire shape with ISO days and server-decided affordances', async () => {
    const { service } = build();
    const published = row({
      status: 'PUBLISHED',
      effectiveFrom: new Date('2026-11-12T00:00:00.000Z'),
      publishedAt: NOW,
    });
    const { repository } = build();
    const service2 = new FinancialSettingsService(
      { ...repository, listVersions: jest.fn().mockResolvedValue([published]) } as never,
      { record: jest.fn() } as never,
      { assertCertifiable: jest.fn(), publishGate: jest.fn() } as never
    );

    const [view] = await service2.list(ACTOR, {});

    expect(view.effectiveFrom).toBe('2026-11-12');
    expect(view.effectiveTo).toBeNull();
    expect(view.publishedAt).toBe('2026-11-01T00:00:00.000Z');
    // PUBLISHED can only be archived — and only when it is not the version in force, which the
    // archive act re-checks.
    expect(view.canValidate).toBe(false);
    expect(view.canApprove).toBe(false);
    expect(view.canPublish).toBe(false);
    expect(view.canArchive).toBe(true);
    // WP-FINANCIAL-CONFIGURATION added `configuration-overview`, so the catalogue is FOURTEEN —
    // the number lives here as well as in `settings-sections.spec.ts` on purpose: two independent
    // suites failing together is how a silent change to the surface gets noticed.
    expect(service.sections()).toHaveLength(14);
  });

  it('answers 404 for an id that is not this tenant’s, and for one that does not exist', async () => {
    const { repository, service } = build();
    repository.findVersion.mockResolvedValue(null);

    const body = await refusalBody(service.get(ACTOR, VERSION_ID));

    expect(body).toMatchObject({ statusCode: 404, id: VERSION_ID });
    // The isolation predicate is the tenant, not the id alone.
    // FL-015: the default (undefined) Book scope is the Tenant scope (NULL, NULL).
    expect(repository.findVersion).toHaveBeenCalledWith(ACTOR.tenantId, VERSION_ID, undefined);
  });

  it('reports "nothing in force" as null rather than an error', async () => {
    const { repository, service } = build();
    repository.findInForce.mockResolvedValue(null);
    await expect(service.current(ACTOR, 'ENTITY_SETTINGS')).resolves.toBeNull();
  });
});

describe('financial settings service — the draft-only edit rule', () => {
  it('replaces a DRAFT payload and audits the before/after pair', async () => {
    const { repository, audit, service } = build();
    repository.findVersion.mockResolvedValue(row());
    repository.replaceEntitySettingsPayload.mockResolvedValue(row({ notes: 'نشست دوم' }));

    const view = await service.updateEntitySettingsDraft(
      ACTOR,
      VERSION_ID,
      ENTITY_INPUT,
      'نشست دوم'
    );

    expect(repository.replaceEntitySettingsPayload).toHaveBeenCalledWith(
      ACTOR.tenantId,
      VERSION_ID,
      expect.objectContaining({ legalName: 'شرکت نمونه' }),
      'نشست دوم'
    );
    expect(view.notes).toBe('نشست دوم');
    expect(audit.record).toHaveBeenCalledWith(
      ACTOR,
      expect.objectContaining({
        action: FINANCIAL_SETTINGS_AUDIT_ACTION.UPDATE,
        oldValue: expect.objectContaining({ status: 'DRAFT', notes: null }),
        newValue: expect.objectContaining({ notes: 'نشست دوم' }),
      })
    );
  });

  it('refuses to edit a VALIDATED version — a correction is a new version', async () => {
    const { repository, service } = build();
    repository.findVersion.mockResolvedValue(row({ status: 'VALIDATED' }));

    const body = await refusalBody(
      service.updateEntitySettingsDraft(ACTOR, VERSION_ID, ENTITY_INPUT, null)
    );

    expect(body).toMatchObject({ statusCode: 409, status: 'VALIDATED' });
    expect(repository.replaceEntitySettingsPayload).not.toHaveBeenCalled();
  });

  it('refuses the wrong scope’s route for a version of the other scope', async () => {
    const { repository, service } = build();
    repository.findVersion.mockResolvedValue(calendarRow());

    const body = await refusalBody(
      service.updateEntitySettingsDraft(ACTOR, VERSION_ID, ENTITY_INPUT, null)
    );

    expect(body).toMatchObject({ statusCode: 400, field: 'id' });
    expect(repository.replaceEntitySettingsPayload).not.toHaveBeenCalled();
  });
});

describe('financial settings service — validate, publish, archive', () => {
  it('stamps VALIDATED with the actor and the moment', async () => {
    const { repository, service } = build();
    repository.findVersion.mockResolvedValue(row());
    repository.stampTransition.mockResolvedValue(
      row({ status: 'VALIDATED', validatedAt: NOW, validatedByUserId: ACTOR.userId })
    );

    await expect(service.validate(ACTOR, VERSION_ID)).resolves.toMatchObject({
      status: 'VALIDATED',
      // VALIDATED no longer reaches PUBLISHED directly: approval is the only door (WP-03 step 5).
      canApprove: true,
      canPublish: false,
    });
    expect(repository.stampTransition).toHaveBeenCalledWith(
      ACTOR.tenantId,
      VERSION_ID,
      'VALIDATED',
      { validatedAt: expect.any(Date), validatedByUserId: ACTOR.userId },
      undefined
    );
  });

  it('refuses to validate a version that is already published', async () => {
    const { repository, service } = build();
    repository.findVersion.mockResolvedValue(row({ status: 'PUBLISHED', effectiveFrom: NOW }));

    const body = await refusalBody(service.validate(ACTOR, VERSION_ID));

    expect(body).toMatchObject({ statusCode: 409, from: 'PUBLISHED', to: 'VALIDATED' });
  });

  it('stamps APPROVED with a SECOND person and the moment, and audits it', async () => {
    const { repository, audit, service } = build();
    // `row()` carries `createdByUserId: ACTOR.userId`, so the approver must be somebody else.
    const approver: FinancialActor = { ...ACTOR, userId: 'user-2' };
    repository.findVersion.mockResolvedValue(row({ status: 'VALIDATED' }));
    repository.stampTransition.mockResolvedValue(
      row({ status: 'APPROVED', approvedAt: NOW, approvedByUserId: approver.userId })
    );

    const view = await service.approve(approver, VERSION_ID);

    expect(repository.stampTransition).toHaveBeenCalledWith(
      ACTOR.tenantId,
      VERSION_ID,
      'APPROVED',
      { approvedAt: expect.any(Date), approvedByUserId: 'user-2' },
      undefined
    );
    expect(view.status).toBe('APPROVED');
    expect(view.approvedAt).toBe('2026-11-01T00:00:00.000Z');
    expect(view.approvedByUserId).toBe('user-2');
    expect(view.canPublish).toBe(true);
    expect(audit.record).toHaveBeenCalledWith(
      approver,
      expect.objectContaining({ action: FINANCIAL_SETTINGS_AUDIT_ACTION.APPROVE })
    );
  });

  it('refuses a self-approval with the four-eyes code, BEFORE the write', async () => {
    const { repository, audit, service } = build();
    repository.findVersion.mockResolvedValue(row({ status: 'VALIDATED' }));

    const body = await refusalBody(service.approve(ACTOR, VERSION_ID));

    expect(body).toMatchObject({
      statusCode: 400,
      code: 'FINANCIAL_SETTINGS_SELF_APPROVAL',
    });
    expect(repository.stampTransition).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('refuses approval by a machine actor — the approver must be identifiable', async () => {
    const { repository, audit, service } = build();
    repository.findVersion.mockResolvedValue(
      row({ status: 'VALIDATED', createdByUserId: 'user-1' })
    );

    const body = await refusalBody(service.approve({ ...ACTOR, userId: null }, VERSION_ID));

    expect(body).toMatchObject({
      statusCode: 403,
      code: 'FINANCIAL_SETTINGS_APPROVER_REQUIRED',
    });
    expect(repository.stampTransition).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('refuses to approve a DRAFT — approval comes after validation, never instead of it', async () => {
    const { repository, service } = build();
    repository.findVersion.mockResolvedValue(row({ status: 'DRAFT', createdByUserId: 'user-9' }));

    const body = await refusalBody(service.approve({ ...ACTOR, userId: 'user-2' }, VERSION_ID));

    expect(body).toMatchObject({ statusCode: 409, from: 'DRAFT', to: 'APPROVED' });
    expect(repository.stampTransition).not.toHaveBeenCalled();
  });

  it('refuses to publish a VALIDATED version — the provisional edge is gone', async () => {
    const { repository, service } = build();
    repository.findVersion.mockResolvedValue(row({ status: 'VALIDATED' }));

    const body = await refusalBody(service.publish(ACTOR, VERSION_ID, '2026-11-12'));

    expect(body).toMatchObject({ statusCode: 409, from: 'VALIDATED', to: 'PUBLISHED' });
    expect(repository.publish).not.toHaveBeenCalled();
  });

  it('publishes an APPROVED version on the stated day, in UTC, and audits it', async () => {
    const { repository, audit, service } = build();
    repository.findVersion.mockResolvedValue(row({ status: 'APPROVED' }));
    repository.publish.mockResolvedValue(
      row({
        status: 'PUBLISHED',
        effectiveFrom: new Date('2026-11-12T00:00:00.000Z'),
        publishedAt: NOW,
      })
    );

    const view = await service.publish(ACTOR, VERSION_ID, '2026-11-12');

    expect(repository.publish).toHaveBeenCalledWith(
      ACTOR.tenantId,
      VERSION_ID,
      new Date('2026-11-12T00:00:00.000Z'),
      ACTOR.userId,
      expect.any(Date)
    );
    expect(view.effectiveFrom).toBe('2026-11-12');
    expect(audit.record).toHaveBeenCalledWith(
      ACTOR,
      expect.objectContaining({
        action: FINANCIAL_SETTINGS_AUDIT_ACTION.PUBLISH,
        newValue: expect.objectContaining({ status: 'PUBLISHED', effectiveFrom: '2026-11-12' }),
      })
    );
  });

  it('refuses a successor dated on or before the version it replaces', async () => {
    const { repository, service } = build();
    repository.findVersion.mockResolvedValue(row({ status: 'APPROVED' }));
    repository.findOpenPublished.mockResolvedValue(
      row({
        id: '55555555-5555-4555-8555-555555555555',
        status: 'PUBLISHED',
        effectiveFrom: new Date('2026-11-12T00:00:00.000Z'),
      })
    );

    for (const day of ['2026-11-12', '2026-11-01']) {
      const body = await refusalBody(service.publish(ACTOR, VERSION_ID, day));
      expect(body).toMatchObject({
        statusCode: 409,
        code: 'FINANCIAL_SETTINGS_EFFECTIVE_DATE_INVALID',
        field: 'effectiveFrom',
      });
    }
    expect(repository.publish).not.toHaveBeenCalled();
  });

  it('refuses to archive the version in force, and archives a superseded one', async () => {
    const { repository, service } = build();
    repository.findVersion.mockResolvedValue(
      row({ status: 'PUBLISHED', effectiveFrom: NOW, effectiveTo: null })
    );
    const inForce = await refusalBody(service.archive(ACTOR, VERSION_ID));
    expect(inForce).toMatchObject({ statusCode: 409, code: 'FINANCIAL_SETTINGS_IN_FORCE' });
    expect(repository.stampTransition).not.toHaveBeenCalled();

    repository.findVersion.mockResolvedValue(
      row({
        status: 'PUBLISHED',
        effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
        effectiveTo: NOW,
        supersededById: '66666666-6666-4666-8666-666666666666',
      })
    );
    repository.stampTransition.mockResolvedValue(row({ status: 'ARCHIVED' }));

    await expect(service.archive(ACTOR, VERSION_ID)).resolves.toMatchObject({
      status: 'ARCHIVED',
      canArchive: false,
    });
    expect(repository.stampTransition).toHaveBeenCalledWith(
      ACTOR.tenantId,
      VERSION_ID,
      'ARCHIVED',
      { archivedAt: expect.any(Date), archivedByUserId: ACTOR.userId },
      undefined
    );
  });
});

/**
 * FS-2A / C4 — §4.4.2's SCOPE DISPATCH: the lifecycle now asks the chart slice at exactly two
 * moments, and these tests pin both.
 *
 * WHAT IS PROVED HERE AND WHAT IS NOT. What is proved is the WIRING: that `validate` asks the
 * chart's certification gate before it stamps anything, that `publish` hands a gate to the
 * repository to run INSIDE its transaction, that a refusal from either one leaves no stamp, no
 * audit event and no call to the other, and that the two FS-1 scopes are asked nothing at all.
 * What is NOT proved here — and must not be, or this file would be a second implementation of the
 * chart's rules — is what the gate actually checks; that lives in `chart.service.spec.ts` (pure
 * unit, the domain's twenty codes) and in `test/financial-chart-lifecycle.e2e-spec.ts`, which runs
 * the same refusal against a real PostgreSQL database and reads the rows back.
 */
describe('financial settings service — FS-2A / C4 §4.4.2 scope dispatch', () => {
  /** A chart version row: the chart scope carries neither of FS-1's payload relations. */
  const chartRow = (overrides: Partial<FinancialConfigurationVersionWithPayload> = {}) =>
    row({ scope: 'CHART_OF_ACCOUNTS', entitySettings: null, ...overrides });

  const PIN_REFUSAL = new ConflictException({
    statusCode: 409,
    code: FINANCIAL_CHART_ERROR.DIMENSION_PIN_REQUIRED,
    message: 'This chart version names no analytical dimension version (تفصیلی شناور).',
  });

  it('asks the chart gate to certify a CHART_OF_ACCOUNTS version, and stamps only after it agrees', async () => {
    const { repository, chart, service } = build();
    repository.findVersion.mockResolvedValue(chartRow());
    repository.stampTransition.mockResolvedValue(chartRow({ status: 'VALIDATED' }));

    await expect(service.validate(ACTOR, VERSION_ID)).resolves.toMatchObject({
      status: 'VALIDATED',
    });

    expect(chart.assertCertifiable).toHaveBeenCalledWith(ACTOR, VERSION_ID);
    // ORDER IS THE PROPERTY: the gate is consulted BEFORE the row is stamped, so a refusal cannot
    // leave a VALIDATED row behind.
    expect(chart.assertCertifiable.mock.invocationCallOrder[0]).toBeLessThan(
      repository.stampTransition.mock.invocationCallOrder[0]
    );
  });

  it('leaves a refused certify with NO stamp, NO audit event and the version still DRAFT', async () => {
    const { repository, audit, chart, service } = build();
    repository.findVersion.mockResolvedValue(chartRow());
    chart.assertCertifiable.mockRejectedValue(PIN_REFUSAL);

    const body = await refusalBody(service.validate(ACTOR, VERSION_ID));

    expect(body).toMatchObject({
      statusCode: 409,
      code: FINANCIAL_CHART_ERROR.DIMENSION_PIN_REQUIRED,
    });
    expect(repository.stampTransition).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('asks NOTHING of the chart slice for the two FS-1 scopes', async () => {
    const { repository, chart, service } = build();
    repository.findVersion.mockResolvedValue(row());
    repository.stampTransition.mockResolvedValue(row({ status: 'VALIDATED' }));

    await service.validate(ACTOR, VERSION_ID);
    expect(chart.assertCertifiable).not.toHaveBeenCalled();

    repository.findVersion.mockResolvedValue(calendarRow());
    repository.stampTransition.mockResolvedValue(calendarRow({ status: 'VALIDATED' }));
    await service.validate(ACTOR, VERSION_ID);
    expect(chart.assertCertifiable).not.toHaveBeenCalled();
  });

  it('hands the chart publish gate to the repository as the SIXTH argument, and never decides it itself', async () => {
    const { repository, chart, service } = build();
    repository.findVersion.mockResolvedValue(chartRow({ status: 'APPROVED' }));
    const gate = jest.fn().mockResolvedValue(undefined);
    chart.publishGate.mockReturnValue(gate);
    repository.publish.mockResolvedValue(
      chartRow({ status: 'PUBLISHED', effectiveFrom: new Date('2026-11-12T00:00:00.000Z') })
    );

    await service.publish(ACTOR, VERSION_ID, '2026-11-12');

    expect(chart.publishGate).toHaveBeenCalledWith(ACTOR, VERSION_ID);
    // The gate travels as a FUNCTION: the service never calls the chart's certification gate on the
    // publish path, because a decision taken here would be taken in another transaction.
    expect(chart.assertCertifiable).not.toHaveBeenCalled();
    const args = repository.publish.mock.calls[0];
    expect(args).toHaveLength(6);
    expect(args[5]).toBe(gate);
    expect(typeof args[5]).toBe('function');
  });

  it('lets the gate refuse INSIDE the transaction — nothing is written and nothing is audited', async () => {
    const { repository, audit, chart, service } = build();
    repository.findVersion.mockResolvedValue(chartRow({ status: 'APPROVED' }));
    chart.publishGate.mockReturnValue(jest.fn().mockRejectedValue(PIN_REFUSAL));

    // The fake models `$transaction`: the gate runs first, and a throw from it aborts the body
    // before the first write — the property `settings.repository.ts` implements.
    const steps: string[] = [];
    repository.publish.mockImplementation(
      async (
        _tenantId: string,
        _id: string,
        _day: Date,
        _userId: string | null,
        _publishedAt: Date,
        gate?: (tx: unknown) => Promise<void>
      ) => {
        steps.push('transaction-opened');
        if (gate) await gate('tx-client');
        steps.push('write');
        return chartRow({ status: 'PUBLISHED' });
      }
    );

    const body = await refusalBody(service.publish(ACTOR, VERSION_ID, '2026-11-12'));

    expect(body).toMatchObject({
      statusCode: 409,
      code: FINANCIAL_CHART_ERROR.DIMENSION_PIN_REQUIRED,
    });
    expect(steps).toEqual(['transaction-opened']);
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('runs the gate with the transaction client, before the transaction writes', async () => {
    const { repository, chart, service } = build();
    repository.findVersion.mockResolvedValue(chartRow({ status: 'APPROVED' }));
    const gate = jest.fn().mockResolvedValue(undefined);
    chart.publishGate.mockReturnValue(gate);

    const steps: string[] = [];
    repository.publish.mockImplementation(
      async (
        _tenantId: string,
        _id: string,
        _day: Date,
        _userId: string | null,
        _publishedAt: Date,
        passed?: (tx: unknown) => Promise<void>
      ) => {
        steps.push('transaction-opened');
        if (passed) await passed('tx-client');
        steps.push('write');
        return chartRow({
          status: 'PUBLISHED',
          effectiveFrom: new Date('2026-11-12T00:00:00.000Z'),
        });
      }
    );

    await service.publish(ACTOR, VERSION_ID, '2026-11-12');

    // The client the repository is committing with is the client the gate must read with: that is
    // the whole difference between §4.4.2's re-assertion and an earlier, unrelated check.
    expect(gate).toHaveBeenCalledWith('tx-client');
    expect(steps).toEqual(['transaction-opened', 'write']);
  });

  it('keeps the FS-1 publish call exactly five arguments wide for a scope with no gate', async () => {
    const { repository, chart, service } = build();
    repository.findVersion.mockResolvedValue(row({ status: 'APPROVED' }));
    repository.publish.mockResolvedValue(row({ status: 'PUBLISHED', effectiveFrom: NOW }));

    await service.publish(ACTOR, VERSION_ID, '2026-11-12');

    // `undefined` would still be a sixth argument to every reader and every assertion; the call
    // FS-1 made before this phase is preserved literally.
    expect(repository.publish.mock.calls[0]).toHaveLength(5);
    expect(chart.publishGate).not.toHaveBeenCalled();
  });

  it('does not build the chart gate when an earlier FS-1 rule already refuses the publish', async () => {
    const { repository, chart, service } = build();
    repository.findVersion.mockResolvedValue(chartRow({ status: 'APPROVED' }));
    repository.findOpenPublished.mockResolvedValue(
      chartRow({
        id: '55555555-5555-4555-8555-555555555555',
        status: 'PUBLISHED',
        effectiveFrom: new Date('2026-11-12T00:00:00.000Z'),
      })
    );

    const body = await refusalBody(service.publish(ACTOR, VERSION_ID, '2026-11-12'));

    // The effective-date rule is FS-1's and it runs first: no transaction is opened, so there is
    // nothing for a gate to be inside.
    expect(body).toMatchObject({
      statusCode: 409,
      code: 'FINANCIAL_SETTINGS_EFFECTIVE_DATE_INVALID',
    });
    expect(chart.publishGate).not.toHaveBeenCalled();
    expect(repository.publish).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------------------------------------ *
 * FS-2B / STAGE 4 — THE VERSION READ ARM (decision D3), proved on the version the API serves
 * ------------------------------------------------------------------------------------------------ */

const DIM_CONFIG_ID = '55555555-5555-4555-8555-555555555555';
const LEVEL_ID = '33333333-3333-4333-8333-333333333333';
const IDENTITY_ID = '44444444-4444-4444-8444-444444444444';

/** A dimension version row with its payload and ONE rung — the arm's subject, and nothing else. */
function dimensionRow(
  overrides: Partial<FinancialConfigurationVersionWithPayload> = {}
): FinancialConfigurationVersionWithPayload {
  return row({
    scope: 'ANALYTICAL_DIMENSIONS',
    entitySettings: null,
    dimensionPayloads: [
      {
        id: DIM_CONFIG_ID,
        tenantId: ACTOR.tenantId,
        versionId: VERSION_ID,
        versionScope: 'ANALYTICAL_DIMENSIONS',
        levelCeiling: 2,
        notes: 'یادداشت',
        createdAt: NOW,
        updatedAt: NOW,
        levels: [
          {
            id: LEVEL_ID,
            tenantId: ACTOR.tenantId,
            dimensionConfigurationId: DIM_CONFIG_ID,
            versionId: VERSION_ID,
            levelIdentityId: IDENTITY_ID,
            ordinal: 1,
            code: 'CC',
            title: 'مرکز هزینه',
            valueKind: 'COST_CENTER',
            parentLevelId: null,
            selfHierarchical: false,
            isActive: true,
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
      },
    ],
    ...overrides,
  });
}

/** FS-1's wire keys, written out: the additive arm is the ONLY difference `dimension` may make. */
const FS1_VERSION_KEYS = [
  'approvedAt',
  'approvedByUserId',
  'archivedAt',
  'canApprove',
  'canArchive',
  'canPublish',
  'canValidate',
  'createdAt',
  'effectiveFrom',
  'effectiveTo',
  'entitySettings',
  'fiscalCalendar',
  'id',
  'notes',
  'publishedAt',
  'scope',
  'status',
  'supersededById',
  'updatedAt',
  'validatedAt',
  'versionNumber',
].sort();

describe('FS-2B / Stage 4 — the version read arm (D3)', () => {
  it('keeps EVERY FS-1 field and adds exactly one key for a version of another scope', async () => {
    const { repository, service } = build();
    repository.findVersion.mockResolvedValue(row());

    const view = await service.get(ACTOR, VERSION_ID);

    // Field for field: nothing was moved, renamed or dropped, and `dimension` is the ONLY addition.
    // FL-015 adds four ADDITIVE keys (Book scope, return day, author, accounting-rules arm); none
    // renames or replaces an FS-1 key, and all four are `null` for an FS-1 version.
    expect(Object.keys(view).sort()).toEqual(
      [
        ...FS1_VERSION_KEYS,
        'dimension',
        'book',
        'returnToTenantFrom',
        'createdByUserId',
        'accountingRules',
      ].sort()
    );
    expect(view.book).toBeNull();
    expect(view.accountingRules).toBeNull();
    expect(view.entitySettings?.baseCurrency).toBe('IRR');
    expect(view.fiscalCalendar).toBeNull();
    // A configuration version that has no dimension payload says so, rather than omitting the key and
    // leaving a client to guess whether it was absent or unknown.
    expect(view.dimension).toBeNull();
  });

  it('carries the treated payload for a DIMENSION version: ceiling, note, and the ladder in ordinal order', async () => {
    const { repository, service } = build();
    repository.findVersion.mockResolvedValue(dimensionRow());

    const view = await service.get(ACTOR, VERSION_ID);

    expect(view.dimension).toEqual({
      levelCeiling: 2,
      notes: 'یادداشت',
      levels: [
        {
          levelId: LEVEL_ID,
          levelIdentityId: IDENTITY_ID,
          ordinal: 1,
          code: 'CC',
          title: 'مرکز هزینه',
          valueKind: 'COST_CENTER',
          parentLevelId: null,
          selfHierarchical: false,
          isActive: true,
        },
      ],
    });
    // The ladder is the ONE the include loaded (ordered by ordinal) — this projection does not re-sort,
    // so the order the domain judges is the order the client receives.
    expect(view.dimension?.levels.map((level) => level.ordinal)).toEqual([1]);
  });

  it('exposes NO persistence detail through the arm — the tenant and the joins stay behind it', async () => {
    const { repository, service } = build();
    repository.findVersion.mockResolvedValue(dimensionRow());

    const view = await service.get(ACTOR, VERSION_ID);
    const arm = view.dimension;

    expect(Object.keys(arm ?? {}).sort()).toEqual(['levelCeiling', 'levels', 'notes']);
    expect(Object.keys(arm?.levels[0] ?? {}).sort()).toEqual([
      'code',
      'isActive',
      'levelId',
      'levelIdentityId',
      'ordinal',
      'parentLevelId',
      'selfHierarchical',
      'title',
      'valueKind',
    ]);
    expect(JSON.stringify(arm)).not.toMatch(
      /tenantId|tenant_id|versionScope|dimensionConfigurationId|createdAt|updatedAt|createdByUserId/
    );
  });

  it('answers `dimension: null` — not a fabricated empty payload — when the payload row is absent', async () => {
    // A dimension version whose payload row does not exist is a state the schema permits (the FK runs
    // from the payload to the version, not the other way). The read must say ABSENT, because
    // `{ levelCeiling: 0, levels: [] }` would be a configuration nobody stated.
    const { repository, service } = build();
    repository.findVersion.mockResolvedValue(dimensionRow({ dimensionPayloads: [] }));

    const view = await service.get(ACTOR, VERSION_ID);

    expect(view.scope).toBe('ANALYTICAL_DIMENSIONS');
    expect(view.dimension).toBeNull();
  });

  it('answers the SAME 404 for a version of another tenant and for one that does not exist', async () => {
    const { repository, service } = build();
    // The isolation predicate is the tenant: a foreign tenant's id is not found by this tenant's read,
    // so the answer cannot be used to infer that the row exists somewhere.
    repository.findVersion.mockResolvedValue(null);

    const body = await refusalBody(service.get(ACTOR, VERSION_ID));

    expect(body).toEqual({
      statusCode: 404,
      code: 'FINANCIAL_SETTINGS_VERSION_NOT_FOUND',
      id: VERSION_ID,
      message: 'That configuration version does not exist.',
    });
    // FL-015: the default (undefined) Book scope is the Tenant scope (NULL, NULL).
    expect(repository.findVersion).toHaveBeenCalledWith(ACTOR.tenantId, VERSION_ID, undefined);
  });
});
