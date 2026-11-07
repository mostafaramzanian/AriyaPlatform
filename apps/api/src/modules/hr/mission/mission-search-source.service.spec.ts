import { Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import {
  MAX_SEARCH_CONTENT_FIELD_LENGTH,
  MAX_SEARCH_RESULT_TITLE_LENGTH,
  SearchSourceRegistrationError,
  validateSearchProjectionRecord,
  validateSearchSourceAdapter,
  validateSearchSourceAuthorizationResult,
  validateSearchSourceDescriptor,
  validateSearchSourceRouteTemplate,
  type RegisteredSearchSource,
  type SearchProjectionRecord,
  type SearchSourceAdapter,
} from '../../../platform/search-source/search-source.contract';
import {
  SEARCH_WEIGHT_CLASSES,
  SEARCH_WEIGHT_CLASS_FACTORS,
} from '../../../search/search.constants';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { HR_FEATURE, HR_MODULE_ID } from '../hr.constants';
import type { MissionRequestSearchRow } from './mission.repository';
import {
  HR_MISSION_SEARCH_SOURCE_KEY,
  HR_MISSION_SEARCH_SOURCE_ROUTE_TEMPLATE,
  HR_MISSION_SEARCH_SOURCE_WEIGHT_CLASS,
  MissionSearchSourceService,
  missionRequestPeriodLabel,
  missionRequestSearchProjection,
  missionRequestSnippetFields,
  missionRequestTitle,
  missionTypeText,
} from './mission-search-source.service';

/**
 * PHASE HR-SEARCH-2: the Mission search source, pinned item by item against the P-SEARCH-SOURCE
 * contract it consumes.
 *
 * WHAT THESE TESTS ARE FOR. The adapter is the ONE surface where HR talks to the platform's Global
 * Search, so every claim HR makes about it is asserted against the PLATFORM'S OWN validators and
 * grammars — never against a re-typed expectation. A descriptor that stopped satisfying
 * `validateSearchSourceDescriptor`, a route template the platform would refuse, a projection that grew
 * a seventh field, a title the platform would reject, an authorization answer that mentions an id the
 * platform never asked about: each one fails here, before it can reach a running search.
 *
 * THE PORT IS A DOUBLE, THE CONTRACT IS REAL. The port double records what the adapter registers and
 * what it pushes; every shape crossing it is then run through the platform's `validate*` functions, so
 * the fake cannot agree with an adapter that production would refuse.
 *
 * WHAT IS *NOT* PROVEN HERE: that a row reaches `SearchDocument`, that the platform's lexical or vector
 * retrieval finds it, or that navigation resolves — those are
 * `mission-search-source.integration.spec.ts`'s, which runs the REAL registry against them.
 */

/** The port, typed exactly as the constructor declares it — no re-typed copy. */
type PortDouble = ConstructorParameters<typeof MissionSearchSourceService>[0];

/** The row a search read returns, with only the fields a test cares about overridden. */
function searchRow(over: Partial<MissionRequestSearchRow> = {}): MissionRequestSearchRow {
  return {
    id: 'mis-1',
    tenantId: 'tenant-a',
    employeeId: 'emp-1',
    status: 'IN_APPROVAL',
    durationMode: 'DAILY',
    locationType: 'OUT_OF_CITY',
    engagementType: 'NON_PROJECT',
    startDate: new Date('2026-03-01T00:00:00.000Z'),
    endDate: new Date('2026-03-05T00:00:00.000Z'),
    startTime: null,
    endTime: null,
    updatedAt: new Date('2026-03-02T09:30:00.000Z'),
    employee: { employeeCode: 'E-1042' },
    optionSelections: [
      {
        optionGroup: { code: 'DURATION', label: 'مدت مأموریت' },
        option: { code: 'DAILY', label: 'روزانه' },
      },
      {
        optionGroup: { code: 'LOCATION', label: 'محل مأموریت' },
        option: { code: 'OUT_OF_CITY', label: 'خارج از شهر' },
      },
      {
        optionGroup: { code: 'ENGAGEMENT', label: 'نوع همکاری' },
        option: { code: 'NON_PROJECT', label: 'غیرپروژهای' },
      },
    ],
    ...over,
  };
}

interface Built {
  readonly service: MissionSearchSourceService;
  readonly register: jest.Mock;
  readonly project: jest.Mock;
  readonly remove: jest.Mock;
  readonly mission: { findRequestSearchRows: jest.Mock };
  readonly employees: { listByIdentityUserId: jest.Mock };
  readonly employment: { listEmployeeIdsByManager: jest.Mock };
  /** The adapter the port received, for direct assertions. */
  readonly adapter: () => SearchSourceAdapter;
}

function build(): Built {
  let registered: SearchSourceAdapter | undefined;

  const project = jest.fn().mockResolvedValue({
    status: 'indexed',
    indexed: 1,
    embedded: 0,
    skipped: [],
  });
  const remove = jest.fn().mockResolvedValue({ status: 'removed', removed: 0 });

  const register = jest.fn((adapter: SearchSourceAdapter): RegisteredSearchSource => {
    registered = adapter;
    // The handle the REAL binding returns: BOUND to the registered key — `project` and `remove` take no
    // source key, which is exactly why the adapter cannot write into another namespace.
    return { descriptor: adapter.descriptor, project, remove };
  });

  const port = { register } as unknown as PortDouble;

  const mission = { findRequestSearchRows: jest.fn().mockResolvedValue(new Map()) };
  const employees = { listByIdentityUserId: jest.fn().mockResolvedValue([]) };
  const employment = { listEmployeeIdsByManager: jest.fn().mockResolvedValue([]) };

  const service = new MissionSearchSourceService(
    port,
    mission as never,
    employees as never,
    employment as never
  );

  return {
    service,
    register,
    project,
    remove,
    mission,
    employees,
    employment,
    adapter: () => registered as SearchSourceAdapter,
  };
}

/** A row map as `findRequestSearchRows` builds it, for the rows given. */
function rowsById(...rows: MissionRequestSearchRow[]): Map<string, MissionRequestSearchRow> {
  return new Map(rows.map((row) => [row.id, row]));
}

/** The first (and only) projection record a call received. */
function firstRecord(project: jest.Mock): SearchProjectionRecord {
  return project.mock.calls[0][0][0] as SearchProjectionRecord;
}

describe('HR-SEARCH-2 — the mission-request search source: registration', () => {
  it('registers ONE source, through the port, with a descriptor the platform accepts', () => {
    const { register, adapter } = build();

    expect(register).toHaveBeenCalledTimes(1);

    const descriptor = adapter().descriptor;
    expect(validateSearchSourceDescriptor(descriptor)).toEqual({ ok: true });
    expect(validateSearchSourceAdapter(adapter())).toEqual({ ok: true });

    // Every field, pinned as VALUES: a rename, a re-route or a DROPPED entitlement requirement is a
    // deliberate edit here rather than a silent one.
    expect(descriptor).toEqual({
      key: 'hr.mission-request',
      ownerModuleId: 'hr',
      weightClass: 'PRIMARY',
      routeTemplate: '/home/hr/missions',
      // PHASE SEARCH-ENTITLEMENT: the pair the availability gate asks about. Dropping either field would
      // leave the source searchable for a tenancy that cannot open it.
      requiredModuleId: 'hr',
      requiredFeatureId: 'mission',
      // PHASE IDENTIFIER-HARDENING: which identifier this source rows carry. Dropping it would not make
      // the search fail — it would make a query naming an employee code return other employees MISSION
      // REQUESTS by similarity, which is precisely the defect the field exists to prevent, on a new
      // table.
      identifierFormats: ['hr-code'],
    });
    expect(descriptor.key).toBe(HR_MISSION_SEARCH_SOURCE_KEY);
    expect(descriptor.routeTemplate).toBe(HR_MISSION_SEARCH_SOURCE_ROUTE_TEMPLATE);
    expect(descriptor.weightClass).toBe(HR_MISSION_SEARCH_SOURCE_WEIGHT_CLASS);
  });

  it('declares the SAME requirement the mission controller declares on its surface', () => {
    const { adapter } = build();
    const descriptor = adapter().descriptor;

    const controller = fs.readFileSync(path.join(__dirname, 'mission.controller.ts'), 'utf8');

    expect(descriptor.requiredModuleId).toBe(HR_MODULE_ID);
    expect(descriptor.requiredFeatureId).toBe(HR_FEATURE.MISSION);
    expect(HR_FEATURE.MISSION).toBe('mission');

    // The CONTROLLER must name the same two CONSTANTS this descriptor names — a decorator that
    // hard-coded `hr` or `mission` could drift from `hr.constants.ts` and this descriptor with it.
    expect(controller).toContain('HR_MODULE_ID');
    expect(controller).toContain('HR_FEATURE.MISSION');
  });

  it('names a route the platform accepts AND a page that exists', () => {
    const { adapter } = build();
    const route = adapter().descriptor.routeTemplate;

    expect(validateSearchSourceRouteTemplate(route)).toEqual({ ok: true });

    // NO INVENTED ROUTE: the template must address a page that really exists in the web app. The path is
    // relative to THIS file, the same cross-boundary technique `intent-catalogue.spec.ts` uses.
    const page = path.join(__dirname, '../../../../../web/src/app/home/hr/missions/page.tsx');
    expect(fs.existsSync(page)).toBe(true);
    expect(fs.readFileSync(page, 'utf8')).toContain('HrMissionWorkspaceView');
  });

  it('declares a weight class the platform knows, and NOT a numeric weight', () => {
    const { adapter } = build();

    expect(SEARCH_WEIGHT_CLASSES).toContain(adapter().descriptor.weightClass);
    expect(SEARCH_WEIGHT_CLASS_FACTORS[adapter().descriptor.weightClass]).toBe(1);
    expect(Object.keys(adapter().descriptor)).not.toContain('weight');
  });
});

describe('HR-SEARCH-2 — the mission-request search source: the projection allowlist', () => {
  it('projects the platform shape, and the platform accepts it', () => {
    const record = missionRequestSearchProjection(searchRow());

    expect(validateSearchProjectionRecord(record)).toEqual({ ok: true });
    expect(Object.keys(record).sort()).toEqual([
      'entityId',
      'searchContent',
      'sourceUpdatedAt',
      'tenantId',
    ]);
    // Exactly SIX fields, always — the shape does not vary with a tenant option catalogue.
    expect(record.searchContent).toHaveLength(6);
    expect(record.entityId).toBe('mis-1');
    expect(record.tenantId).toBe('tenant-a');
    expect(record.sourceUpdatedAt).toEqual(new Date('2026-03-02T09:30:00.000Z'));
  });

  it('carries the six APPROVED fields — the allowlist, asserted as a whole', () => {
    const record = missionRequestSearchProjection(searchRow());

    expect(record.searchContent).toEqual([
      'E-1042',
      missionTypeText(searchRow()),
      'DAILY',
      'OUT_OF_CITY',
      'NON_PROJECT',
      'IN_APPROVAL',
    ]);
  });

  it('carries the TENANT catalogue labels — the mission "type" a Persian query can match', () => {
    const type = missionTypeText(searchRow());

    expect(type).toContain('مدت مأموریت');
    expect(type).toContain('روزانه');
    expect(type).toContain('محل مأموریت');
    expect(type).toContain('خارج از شهر');
    expect(type).toContain('نوع همکاری');
  });

  it('NEVER carries the destination, the description or a decision reason', () => {
    const record = missionRequestSearchProjection(searchRow());
    const text = record.searchContent.join(' ');

    // The exclusion is enforced by the ROW TYPE (see `MissionRequestSearchRow`) — those four columns are
    // not even selectable — so this assertion is the second line of defence: a projection that silently
    // started carrying personal prose.
    expect(text).not.toContain('destination');
    expect(text).not.toContain('description');
    expect(text).not.toContain('reason');
    expect(text).not.toContain('مرخصی');
  });

  it('bounds the mission type inside the platform field limit, whatever the catalogue holds', () => {
    const many = Array.from({ length: 40 }, (_, index) => ({
      optionGroup: { code: `G${index}`, label: 'گروه '.repeat(20) },
      option: { code: `O${index}`, label: 'گزینه '.repeat(20) },
    }));

    const row = searchRow({ optionSelections: many });

    expect(missionTypeText(row).length).toBeLessThanOrEqual(MAX_SEARCH_CONTENT_FIELD_LENGTH);
    expect(validateSearchProjectionRecord(missionRequestSearchProjection(row))).toEqual({
      ok: true,
    });
  });

  it('a row with NO option selections still projects a valid, six-field record', () => {
    const row = searchRow({ optionSelections: [] });
    const record = missionRequestSearchProjection(row);

    expect(missionTypeText(row)).toBe('');
    expect(record.searchContent).toHaveLength(6);
    expect(validateSearchProjectionRecord(record)).toEqual({ ok: true });
  });

  it('title, snippet and period are read from the AUTHORITATIVE row', () => {
    const row = searchRow();

    expect(missionRequestTitle(row)).toBe(`E-1042 — ${missionTypeText(row)}`);
    expect(missionRequestSnippetFields(row)).toEqual([
      missionTypeText(row),
      '2026-03-01 – 2026-03-05',
      'IN_APPROVAL',
    ]);
    expect(missionRequestPeriodLabel(row)).toBe('2026-03-01 – 2026-03-05');
  });

  it('an HOURLY request states its hour window; a one-day request names ONE day', () => {
    expect(
      missionRequestPeriodLabel(
        searchRow({
          durationMode: 'HOURLY',
          startDate: new Date('2026-03-01T00:00:00.000Z'),
          endDate: new Date('2026-03-01T00:00:00.000Z'),
          startTime: '08:00',
          endTime: '12:00',
        })
      )
    ).toBe('2026-03-01 08:00–12:00');
  });

  it('a title is BOUNDED — the platform refuses the whole answer for a longer one', () => {
    const long = missionRequestTitle(searchRow({ employee: { employeeCode: 'E'.repeat(400) } }));

    expect(long.length).toBeLessThanOrEqual(MAX_SEARCH_RESULT_TITLE_LENGTH);
  });

  it('a title is never EMPTY: with no code and no catalogue it falls back to the id', () => {
    const title = missionRequestTitle(
      searchRow({ employee: { employeeCode: '  ' }, optionSelections: [] })
    );

    expect(title).toBe('mis-1');
    expect(title.trim().length).toBeGreaterThan(0);
  });
});

describe('HR-SEARCH-2 — the mission-request search source: authorization', () => {
  const actor = (
    permissions: readonly string[],
    over: Partial<{ userId: string; tenantId: string | null }> = {}
  ) => ({ userId: 'user-1', tenantId: 'tenant-a', permissions, ...over });

  const REGISTER = [Permissions.HR_MISSION_READ];
  const SELF = [Permissions.HR_MISSION_READ_SELF];
  const TEAM = [Permissions.HR_MISSION_READ_TEAM];

  it('a tenant-less actor and an empty id list cost NO read and answer nothing', async () => {
    const built = build();

    expect(
      await built.adapter().authorize({ actor: actor(REGISTER, { tenantId: null }), entityIds: ['mis-1'] })
    ).toEqual({ entries: [] });
    expect(
      await built.adapter().authorize({ actor: actor(REGISTER), entityIds: [] })
    ).toEqual({ entries: [] });

    expect(built.mission.findRequestSearchRows).not.toHaveBeenCalled();
    expect(built.employees.listByIdentityUserId).not.toHaveBeenCalled();
  });

  it('an actor with NO Mission permission reads NOTHING, and asks NO row question', async () => {
    const built = build();

    const answer = await built.adapter().authorize({
      actor: actor([Permissions.HR_LEAVE_READ]),
      entityIds: ['mis-1'],
    });

    expect(answer).toEqual({ entries: [] });
    expect(built.mission.findRequestSearchRows).not.toHaveBeenCalled();
  });

  it('answers with the AUTHORITATIVE title, snippet and timestamp for a readable row', async () => {
    const built = build();
    const row = searchRow();
    built.mission.findRequestSearchRows.mockResolvedValue(rowsById(row));

    const answer = await built.adapter().authorize({
      actor: actor(REGISTER),
      entityIds: ['mis-1'],
    });

    // ONE batched read for the whole candidate set — never one query per candidate.
    expect(built.mission.findRequestSearchRows).toHaveBeenCalledTimes(1);
    expect(built.mission.findRequestSearchRows).toHaveBeenCalledWith('tenant-a', ['mis-1']);

    expect(validateSearchSourceAuthorizationResult(answer, ['mis-1'])).toEqual({ ok: true });
    expect(answer.entries).toEqual([
      {
        entityId: 'mis-1',
        title: missionRequestTitle(row),
        snippetFields: missionRequestSnippetFields(row),
        timestamp: row.updatedAt,
      },
    ]);
  });

  it('an id that is ABSENT (another tenant, or gone) is simply not returned', async () => {
    const built = build();
    built.mission.findRequestSearchRows.mockResolvedValue(rowsById(searchRow({ id: 'mis-1' })));

    const answer = await built.adapter().authorize({
      actor: actor(REGISTER),
      entityIds: ['mis-1', 'mis-other-tenant'],
    });

    expect(answer.entries.map((entry) => entry.entityId)).toEqual(['mis-1']);
    expect(validateSearchSourceAuthorizationResult(answer, ['mis-1', 'mis-other-tenant'])).toEqual({
      ok: true,
    });
  });

  it('a DUPLICATED candidate id is deduplicated — a repeat cannot make the whole answer invalid', async () => {
    const built = build();
    built.mission.findRequestSearchRows.mockResolvedValue(rowsById(searchRow()));

    const answer = await built.adapter().authorize({
      actor: actor(REGISTER),
      entityIds: ['mis-1', 'mis-1'],
    });

    expect(answer.entries).toHaveLength(1);
    expect(validateSearchSourceAuthorizationResult(answer, ['mis-1', 'mis-1'])).toEqual({ ok: true });
  });

  it('SELF reaches the actor own employee only — a colleague request is refused', async () => {
    const built = build();
    built.employees.listByIdentityUserId.mockResolvedValue([{ id: 'emp-1' }]);
    built.mission.findRequestSearchRows.mockResolvedValue(
      rowsById(searchRow({ id: 'mis-1', employeeId: 'emp-1' }), searchRow({ id: 'mis-2', employeeId: 'emp-2' }))
    );

    const answer = await built.adapter().authorize({
      actor: actor(SELF),
      entityIds: ['mis-1', 'mis-2'],
    });

    expect(answer.entries.map((entry) => entry.entityId)).toEqual(['mis-1']);
    expect(built.employees.listByIdentityUserId).toHaveBeenCalledWith('tenant-a', 'user-1');
  });

  it('TEAM adds the direct reports, and still refuses everybody else', async () => {
    const built = build();
    built.employees.listByIdentityUserId.mockResolvedValue([{ id: 'emp-1' }]);
    built.employment.listEmployeeIdsByManager.mockResolvedValue(['emp-3']);
    built.mission.findRequestSearchRows.mockResolvedValue(
      rowsById(
        searchRow({ id: 'mis-1', employeeId: 'emp-1' }),
        searchRow({ id: 'mis-3', employeeId: 'emp-3' }),
        searchRow({ id: 'mis-9', employeeId: 'emp-9' })
      )
    );

    const answer = await built.adapter().authorize({
      actor: actor(TEAM),
      entityIds: ['mis-1', 'mis-3', 'mis-9'],
    });

    expect(built.employment.listEmployeeIdsByManager).toHaveBeenCalledWith('tenant-a', ['emp-1']);
    expect(answer.entries.map((entry) => entry.entityId)).toEqual(['mis-1', 'mis-3']);
  });

  it('an account linked to NO employee record reaches not even its own requests', async () => {
    const built = build();
    built.employees.listByIdentityUserId.mockResolvedValue([]);

    const answer = await built.adapter().authorize({
      actor: actor(SELF),
      entityIds: ['mis-1'],
    });

    expect(answer).toEqual({ entries: [] });
    expect(built.mission.findRequestSearchRows).not.toHaveBeenCalled();
  });

  it('answers in the REQUESTED order, whatever order the map holds', async () => {
    const built = build();
    built.mission.findRequestSearchRows.mockResolvedValue(
      rowsById(searchRow({ id: 'mis-b' }), searchRow({ id: 'mis-a' }))
    );

    const answer = await built.adapter().authorize({
      actor: actor(REGISTER),
      entityIds: ['mis-a', 'mis-b'],
    });

    expect(answer.entries.map((entry) => entry.entityId)).toEqual(['mis-a', 'mis-b']);
  });
});

describe('HR-SEARCH-2 — the mission-request search source: projection lifecycle', () => {
  it('pushes ONE record per request, through the handle, in the platform shape', async () => {
    const built = build();

    await built.service.project(searchRow());

    expect(built.project).toHaveBeenCalledTimes(1);
    expect(validateSearchProjectionRecord(firstRecord(built.project))).toEqual({ ok: true });
    expect(firstRecord(built.project).entityId).toBe('mis-1');
  });

  it('is IDEMPOTENT: the same row twice is the same record twice', async () => {
    const built = build();
    const row = searchRow();

    await built.service.project(row);
    await built.service.project(row);

    expect(built.project).toHaveBeenCalledTimes(2);
    expect(built.project.mock.calls[0]).toEqual(built.project.mock.calls[1]);
  });

  it('a REFUSED projection is reported and SWALLOWED — the committed write stands', async () => {
    const built = build();
    built.project.mockResolvedValue({ status: 'rejected', code: 'PROJECTION_SHAPE_INVALID' });
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await expect(built.service.project(searchRow())).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('mis-1'));
    error.mockRestore();
  });

  it('a SKIPPED record is WARNED about, never silently dropped', async () => {
    const built = build();
    built.project.mockResolvedValue({ status: 'indexed', indexed: 0, embedded: 0, skipped: ['mis-1'] });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await built.service.project(searchRow());

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('mis-1'));
    warn.mockRestore();
  });

  it('a storage failure never escapes the adapter', async () => {
    const built = build();
    built.project.mockRejectedValue(new Error('index down'));
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await expect(built.service.project(searchRow())).resolves.toBeUndefined();

    expect(error).toHaveBeenCalledWith(expect.stringContaining('index down'));
    error.mockRestore();
  });

  it('refresh RE-READS the row, so a decision that changed `status` is projected as written', async () => {
    const built = build();
    built.mission.findRequestSearchRows.mockResolvedValue(rowsById(searchRow({ status: 'APPROVED' })));

    await built.service.refresh('tenant-a', 'mis-1');

    expect(built.mission.findRequestSearchRows).toHaveBeenCalledWith('tenant-a', ['mis-1']);
    expect(firstRecord(built.project).searchContent).toContain('APPROVED');
  });

  it('refresh on a row that is GONE logs and projects nothing — no removal is invented', async () => {
    const built = build();
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await built.service.refresh('tenant-a', 'gone');

    expect(built.project).not.toHaveBeenCalled();
    expect(built.remove).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('gone'));
    warn.mockRestore();
  });

  it('refresh never throws when the read itself fails', async () => {
    const built = build();
    built.mission.findRequestSearchRows.mockRejectedValue(new Error('hr_db down'));
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await expect(built.service.refresh('tenant-a', 'mis-1')).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('hr_db down'));
    error.mockRestore();
  });

  it('NEVER calls `remove`: `hr_db` deletes no mission request, so no removal path exists', async () => {
    const built = build();

    await built.service.project(searchRow());
    await built.service.refresh('tenant-a', 'mis-1');

    expect(built.remove).not.toHaveBeenCalled();
  });
});
