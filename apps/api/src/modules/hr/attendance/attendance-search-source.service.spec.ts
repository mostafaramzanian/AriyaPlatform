import {
  MAX_SEARCH_CONTENT_FIELD_LENGTH,
  MAX_SEARCH_RESULT_TITLE_LENGTH,
  validateSearchProjectionRecord,
  validateSearchSourceAuthorizationResult,
  validateSearchSourceDescriptor,
  validateSearchSourceRouteTemplate,
  type RegisteredSearchSource,
  type SearchSourceAdapter,
} from '../../../platform/search-source/search-source.contract';
import { SEARCH_WEIGHT_CLASSES } from '../../../search/search.constants';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { HR_MODULE_ID } from '../hr.constants';
import type { AttendanceSearchRow } from './attendance.repository';
import {
  ATTENDANCE_DOMAIN_TERMS,
  ATTENDANCE_SOURCE_TEXT,
  HR_ATTENDANCE_SEARCH_SOURCE_KEY,
  HR_ATTENDANCE_SEARCH_SOURCE_ROUTE_TEMPLATE,
  HR_ATTENDANCE_SEARCH_SOURCE_WEIGHT_CLASS,
  AttendanceSearchSourceService,
  attendanceDayStateText,
  attendanceRecordSnippetFields,
  attendanceRecordTitle,
  attendanceSearchProjection,
  attendanceSourceText,
} from './attendance-search-source.service';

/**
 * PHASE HR-SEARCH-3: the Attendance search source, pinned item by item against the P-SEARCH-SOURCE
 * contract it consumes.
 *
 * WHAT THESE TESTS ARE FOR. The adapter is the ONE surface where HR talks to the platform's Global
 * Search, so every claim HR makes about it is asserted against the PLATFORM'S OWN validators and
 * grammars — never against a re-typed expectation. A descriptor that stopped satisfying
 * `validateSearchSourceDescriptor`, a route template the platform would refuse, a projection that grew
 * an eighth field or lost the day's state, a title the platform would reject, an authorization answer
 * that mentions an id the platform never asked about: each one fails here, before it can reach a
 * running search.
 *
 * THE PRIVACY ASSERTION IS THE CENTRE OF THIS FILE. An attendance row is the most sensitive record HR
 * has indexed so far: it says when a person came to work and whether the day was corrected. The
 * fixtures below therefore carry a `reason` (a real column, a private note) and exact instants is what
 * the DOMAIN holds — and the projection is asserted, field by field, never to reach either. The type
 * `AttendanceSearchRow` cannot even carry them, so these tests are the executable half of a decision
 * that the repository, the projection and the snippet all make separately.
 *
 * THE PORT IS A DOUBLE, THE CONTRACT IS REAL. The port double records what the adapter registers and
 * what it pushes; every shape crossing it is then run through the platform's `validate*` functions, so
 * the fake cannot agree with an adapter that production would refuse.
 *
 * WHAT IS *NOT* PROVEN HERE: that a row reaches `SearchDocument`, that the platform's lexical or vector
 * retrieval finds it, that navigation resolves, or that a real `hr_db` respects the tenant predicate —
 * those belong to `test/persian-record-quality.e2e-spec.ts`, which runs the real cluster.
 */

/** The port, typed exactly as the constructor declares it — no re-typed copy. */
type PortDouble = ConstructorParameters<typeof AttendanceSearchSourceService>[0];

/**
 * The row a search read returns. Deliberately built from the TYPE rather than from a database row, so
 * a field the type does not declare cannot appear here and then be asserted about.
 */
function searchRow(over: Partial<AttendanceSearchRow> = {}): AttendanceSearchRow {
  return {
    id: 'att-1',
    tenantId: 'tenant-a',
    employeeId: 'emp-1',
    dateKey: '1404/05/12',
    workDate: new Date('2026-08-03T00:00:00.000Z'),
    source: 'DEVICE',
    hasClockOut: false,
    updatedAt: new Date('2026-08-03T08:12:00.000Z'),
    employee: { employeeCode: 'E-1042' },
    ...over,
  };
}

interface Built {
  readonly service: AttendanceSearchSourceService;
  readonly register: jest.Mock;
  readonly project: jest.Mock;
  readonly attendance: { findSearchRows: jest.Mock };
  readonly policy: { resolve: jest.Mock };
  readonly employees: { listByIdentityUserId: jest.Mock };
  /** The adapter the port received, for direct assertions. */
  readonly adapter: () => SearchSourceAdapter;
}

function build(): Built {
  let registered: SearchSourceAdapter | undefined;

  const project = jest.fn().mockResolvedValue({
    status: 'indexed',
    indexed: 1,
    embedded: 1,
    skipped: [],
  });
  const remove = jest.fn().mockResolvedValue({ status: 'removed', removed: 0 });

  const register = jest.fn((adapter: SearchSourceAdapter): RegisteredSearchSource => {
    registered = adapter;
    // The handle the REAL binding returns: BOUND to the registered key — `project` takes no source key,
    // which is exactly why the adapter cannot write into another namespace.
    return { descriptor: adapter.descriptor, project, remove };
  });

  const port = { register } as unknown as PortDouble;

  const attendance = { findSearchRows: jest.fn().mockResolvedValue(new Map()) };
  const policy = { resolve: jest.fn().mockResolvedValue({ allowedEmployeeIds: null }) };
  const employees = { listByIdentityUserId: jest.fn().mockResolvedValue([]) };

  const service = new AttendanceSearchSourceService(
    port,
    attendance as never,
    policy as never,
    employees as never
  );

  return {
    service,
    register,
    project,
    attendance,
    policy,
    employees,
    adapter: () => registered as SearchSourceAdapter,
  };
}

/** A row map as `findSearchRows` builds it, for the rows given. */
function rowsById(...rows: AttendanceSearchRow[]): Map<string, AttendanceSearchRow> {
  return new Map(rows.map((row) => [row.id, row]));
}

const READ = [Permissions.HR_ATTENDANCE_READ];
const READ_SELF = [Permissions.HR_ATTENDANCE_READ_SELF];

describe('AttendanceSearchSourceService — the descriptor the platform will accept', () => {
  it('registers exactly once, under its own key', () => {
    const { register } = build();

    expect(register).toHaveBeenCalledTimes(1);
    expect(HR_ATTENDANCE_SEARCH_SOURCE_KEY).toBe('hr.attendance-record');
  });

  it('satisfies the platform’s own descriptor validator', () => {
    const { adapter } = build();

    expect(validateSearchSourceDescriptor(adapter().descriptor)).toEqual({ ok: true });
    expect(validateSearchSourceRouteTemplate(adapter().descriptor.routeTemplate)).toEqual({
      ok: true,
    });
  });

  it('names the HR module, the PRIMARY class and the existing attendance workspace', () => {
    const { service } = build();

    expect(service.descriptor.ownerModuleId).toBe(HR_MODULE_ID);
    expect(SEARCH_WEIGHT_CLASSES).toContain(HR_ATTENDANCE_SEARCH_SOURCE_WEIGHT_CLASS);
    expect(service.descriptor.weightClass).toBe('PRIMARY');
    // The EXISTING page. There is no per-record attendance route, so a template with `:id` would point
    // at a destination this product does not have.
    expect(service.descriptor.routeTemplate).toBe('/home/hr/attendance');
    expect(HR_ATTENDANCE_SEARCH_SOURCE_ROUTE_TEMPLATE).toBe('/home/hr/attendance');
  });

  /**
   * THE ENTITLEMENT DECLARATION, ASSERTED AS AN ABSENCE.
   *
   * HR has no `attendance` feature (`HR_FEATURE` holds `LEAVE` and `MISSION`, and no Core migration
   * grants an `hr/attendance` feature), so a descriptor that named one would gate this source on a
   * subscription no tenancy can hold. The module id — the same one `AttendanceController` declares — is
   * the whole requirement, and this test is what keeps a future "helpful" addition from silently making
   * the source invisible.
   */
  it('declares the hr module and NO feature, because no attendance feature exists', () => {
    const { service } = build();

    expect(service.descriptor.requiredModuleId).toBe('hr');
    expect(service.descriptor.requiredFeatureId).toBeUndefined();
  });

  it('declares the ONE identifier format its rows carry, and invents no second', () => {
    const { service } = build();

    expect(service.descriptor.identifierFormats).toEqual(['hr-code']);
  });
});

describe('attendanceSearchProjection — the allowlist, and what it refuses', () => {
  it('projects exactly seven fields, and the platform accepts every one of them', () => {
    const projection = attendanceSearchProjection(searchRow());

    expect(validateSearchProjectionRecord(projection)).toEqual({ ok: true });
    expect(projection.searchContent).toHaveLength(7);
    // The order is the order a reader would say it: whose day, which day (both spellings), where the
    // row came from, what state the day is in, and the register's subject words.
    expect(projection.searchContent).toEqual([
      'E-1042',
      '1404/05/12',
      '2026-08-03',
      'DEVICE',
      ATTENDANCE_SOURCE_TEXT.DEVICE,
      'روز باز خروج ثبت‌نشده',
      ATTENDANCE_DOMAIN_TERMS,
    ]);
  });

  it('carries the identity the platform needs, and no clock', () => {
    const row = searchRow({ hasClockOut: true, source: 'MANUAL' });
    const projection = attendanceSearchProjection(row);

    expect(projection.entityId).toBe(row.id);
    expect(projection.tenantId).toBe(row.tenantId);
    expect(projection.sourceUpdatedAt).toBe(row.updatedAt);
    // A CLOSED day and a corrected day both change the INDEXED text, which is why `clockOut` and
    // `adjust` refresh this document.
    expect(projection.searchContent).toContain(ATTENDANCE_SOURCE_TEXT.MANUAL);
    expect(projection.searchContent).toContain('روز بسته خروج ثبت‌شده');
  });

  /**
   * THE PRIVACY ASSERTION. The row TYPE cannot carry the correction note or an instant, so this test
   * states the second half of the same decision: nothing in the projected text looks like a time of
   * day, and the vocabulary contains no word for a verdict this record does not hold.
   */
  it('contains no time of day and no verdict word the record cannot support', () => {
    const text = attendanceSearchProjection(searchRow()).searchContent.join(' ');

    // No `08:12`-shaped value: the instants are not indexed, in any spelling.
    expect(text).not.toMatch(/\d{1,2}:\d{2}/);
    // No verdict vocabulary. Each of these words would make a query about a CALCULATION retrieve a row
    // that cannot answer it — the false confidence §4 forbids.
    for (const forbidden of ['تأخیر', 'غیبت', 'اضافه‌کار', 'شیفت']) {
      expect(text).not.toContain(forbidden);
    }
  });

  it('names no fact for a code it does not recognise, rather than guessing one', () => {
    expect(attendanceSourceText(searchRow({ source: 'IMPORTED' }))).toBe('');
    // The day's state is still stated: `hasClockOut` is the whole fact, and there is no third state.
    expect(attendanceDayStateText(searchRow({ hasClockOut: true }))).toBe('روز بسته خروج ثبت‌شده');
  });
});

describe('attendanceRecordTitle / attendanceRecordSnippetFields — presentation from the row', () => {
  it('titles the result with the person and the day, bounded by the platform’s limit', () => {
    const title = attendanceRecordTitle(searchRow());

    expect(title).toBe('E-1042 — 1404/05/12');
    expect(title.length).toBeLessThanOrEqual(MAX_SEARCH_RESULT_TITLE_LENGTH);

    const long = attendanceRecordTitle(
      searchRow({ employee: { employeeCode: `E-${'9'.repeat(400)}` } })
    );
    expect(long.length).toBe(MAX_SEARCH_RESULT_TITLE_LENGTH);
  });

  it('falls back to the id when a row somehow has neither code nor day', () => {
    // An empty title is REFUSED by the platform, so the fallback is a correctness requirement.
    expect(
      attendanceRecordTitle(searchRow({ employee: { employeeCode: '  ' }, dateKey: '' }))
    ).toBe('att-1');
  });

  it('snippets the three facts the person’s own page shows, each bounded', () => {
    const fields = attendanceRecordSnippetFields(searchRow());

    expect(fields).toEqual(['1404/05/12', 'دستگاه حضور و غیاب', 'روز باز خروج ثبت‌نشده']);
    for (const field of fields) {
      expect(field.length).toBeLessThanOrEqual(MAX_SEARCH_CONTENT_FIELD_LENGTH);
    }
  });
});

describe('authorize — the batched question, answered from the actor and hr_db', () => {
  const ask = (
    actor: { userId?: string; tenantId?: string | null; permissions?: string[] },
    ids: string[]
  ) =>
    ({
      actor: { userId: 'user-1', tenantId: 'tenant-a', permissions: [], ...actor },
      entityIds: ids,
    }) as {
      actor: { userId: string; tenantId: string | null; permissions: string[] };
      entityIds: string[];
    };

  it('answers nothing without a tenant, or without ids — and reads nothing to say so', async () => {
    const { service, attendance } = build();

    await expect(
      service.authorize(ask({ tenantId: null, permissions: READ }, ['att-1']))
    ).resolves.toEqual({ entries: [] });
    await expect(service.authorize(ask({ permissions: READ }, []))).resolves.toEqual({
      entries: [],
    });
    expect(attendance.findSearchRows).not.toHaveBeenCalled();
  });

  /**
   * FAIL-CLOSED BEFORE THE READ. A caller holding neither attendance permission must not even cause a
   * row to be fetched: the question is answered from the permission set the PLATFORM resolved.
   */
  it('reads nothing for an actor whose permissions open no attendance scope', async () => {
    const { service, attendance } = build();

    await expect(
      service.authorize(ask({ permissions: ['hr.leave.read', 'hr.mission.read'] }, ['att-1']))
    ).resolves.toEqual({ entries: [] });
    expect(attendance.findSearchRows).not.toHaveBeenCalled();
  });

  it('opens the tenant-wide register with `.read` when no policy narrows it', async () => {
    const built = build();
    built.attendance.findSearchRows.mockResolvedValue(
      rowsById(searchRow({ id: 'att-1' }), searchRow({ id: 'att-2', employeeId: 'emp-2' }))
    );

    const result = await built.service.authorize(
      ask({ permissions: READ }, ['att-1', 'att-2', 'att-1'])
    );

    // Deduplicated, in requested order — a repeated id must not be able to fail the whole answer.
    expect(result.entries.map((entry) => entry.entityId)).toEqual(['att-1', 'att-2']);
    expect(result.entries[0].title).toBe('E-1042 — 1404/05/12');
    expect(result.entries[0].timestamp).toEqual(searchRow().updatedAt);
    // The answer is what the platform will validate, not merely what a test expects.
    expect(validateSearchSourceAuthorizationResult(result, ['att-1', 'att-2', 'att-1'])).toEqual({
      ok: true,
    });
  });

  /**
   * THE SHARED POLICY. A `.read` holder whose `AttendanceVisibilityPolicy` is `SELF` is narrowed to the
   * linked employee ids by `AttendanceVisibilityService.resolve` — the SAME call the register page makes
   * — and search must inherit that answer rather than the broad grant.
   */
  it('narrows a `.read` holder to the set the visibility policy resolved', async () => {
    const built = build();
    built.policy.resolve.mockResolvedValue({ allowedEmployeeIds: ['emp-1'] });
    built.attendance.findSearchRows.mockResolvedValue(
      rowsById(searchRow({ id: 'att-1' }), searchRow({ id: 'att-2', employeeId: 'emp-2' }))
    );

    const result = await built.service.authorize(ask({ permissions: READ }, ['att-1', 'att-2']));

    expect(result.entries.map((entry) => entry.entityId)).toEqual(['att-1']);
  });

  it('answers nothing when the policy resolves to nobody, without reading rows', async () => {
    const built = build();
    built.policy.resolve.mockResolvedValue({ allowedEmployeeIds: [] });

    await expect(built.service.authorize(ask({ permissions: READ }, ['att-1']))).resolves.toEqual({
      entries: [],
    });
    expect(built.attendance.findSearchRows).not.toHaveBeenCalled();
  });
});

describe('authorize — the identity link, the stale id and the outage', () => {
  const ask = (
    actor: { userId?: string; tenantId?: string | null; permissions?: string[] },
    ids: string[]
  ) =>
    ({
      actor: { userId: 'user-1', tenantId: 'tenant-a', permissions: [], ...actor },
      entityIds: ids,
    }) as {
      actor: { userId: string; tenantId: string | null; permissions: string[] };
      entityIds: string[];
    };

  /** `.read.self` is defined BY the identity link — never by the tenant, never by a policy row. */
  it('gives a `.read.self` caller exactly the employees linked to their account', async () => {
    const built = build();
    built.employees.listByIdentityUserId.mockResolvedValue([{ id: 'emp-1' }]);
    built.attendance.findSearchRows.mockResolvedValue(
      rowsById(searchRow({ id: 'att-1' }), searchRow({ id: 'att-2', employeeId: 'emp-2' }))
    );

    const result = await built.service.authorize(ask({ permissions: READ_SELF }, ['att-1', 'att-2']));

    expect(result.entries.map((entry) => entry.entityId)).toEqual(['att-1']);
    expect(built.employees.listByIdentityUserId).toHaveBeenCalledWith('tenant-a', 'user-1');
    // The register path is not consulted at all: this actor holds no register grant.
    expect(built.policy.resolve).not.toHaveBeenCalled();
  });

  it('answers nothing for a `.read.self` caller linked to no personnel record', async () => {
    const built = build();
    built.employees.listByIdentityUserId.mockResolvedValue([]);

    await expect(
      built.service.authorize(ask({ permissions: READ_SELF }, ['att-1']))
    ).resolves.toEqual({ entries: [] });
    expect(built.attendance.findSearchRows).not.toHaveBeenCalled();
  });

  it('omits a stale projection id rather than inventing a row', async () => {
    const built = build();
    built.attendance.findSearchRows.mockResolvedValue(rowsById(searchRow({ id: 'att-1' })));

    const result = await built.service.authorize(ask({ permissions: READ }, ['att-1', 'gone']));

    expect(result.entries.map((entry) => entry.entityId)).toEqual(['att-1']);
  });

  /**
   * AN INFRASTRUCTURE FAILURE IS NOT AN EMPTY ANSWER. The repository error propagates so the platform's
   * registry can log it by source key and drop THIS source while every other source keeps answering —
   * the distinction §31 requires, and a `try/catch` here would erase it.
   */
  it('propagates an hr_db failure instead of answering "nothing found"', async () => {
    const built = build();
    built.attendance.findSearchRows.mockRejectedValue(new Error('hr_db is unavailable'));

    await expect(built.service.authorize(ask({ permissions: READ }, ['att-1']))).rejects.toThrow(
      'hr_db is unavailable'
    );
  });
});

describe('project / refresh — the projection is a cache, never a business result', () => {
  it('pushes the allowlist through the handle, and reports nothing of its own', async () => {
    const built = build();

    await built.service.project(searchRow());

    expect(built.project).toHaveBeenCalledTimes(1);
    const [records] = built.project.mock.calls[0] as [unknown[]];
    expect(records).toHaveLength(1);
    expect(validateSearchProjectionRecord(records[0])).toEqual({ ok: true });
  });

  it('swallows a refusal, a skip and a storage failure — the committed row is the truth', async () => {
    const refused = build();
    refused.project.mockResolvedValue({ status: 'rejected', code: 'CONTENT_INVALID' });
    await expect(refused.service.project(searchRow())).resolves.toBeUndefined();

    const skipped = build();
    skipped.project.mockResolvedValue({
      status: 'indexed',
      indexed: 0,
      embedded: 0,
      skipped: ['att-1'],
    });
    await expect(skipped.service.project(searchRow())).resolves.toBeUndefined();

    const broken = build();
    broken.project.mockRejectedValue(new Error('index is down'));
    await expect(broken.service.project(searchRow())).resolves.toBeUndefined();
  });

  /**
   * `refresh` RE-READS the row — the lifecycle hooks call it after a write, and `source`, the day's
   * state and the employee code are all editable — so a caller never has to know which fields the
   * projection carries.
   */
  it('re-reads the row under the tenant before projecting it', async () => {
    const built = build();
    built.attendance.findSearchRows.mockResolvedValue(rowsById(searchRow({ id: 'att-9' })));

    await built.service.refresh('tenant-a', 'att-9');

    expect(built.attendance.findSearchRows).toHaveBeenCalledWith('tenant-a', ['att-9']);
    expect(built.project).toHaveBeenCalledTimes(1);
  });

  it('projects nothing when the row is gone, and still does not throw', async () => {
    const built = build();

    await expect(built.service.refresh('tenant-a', 'gone')).resolves.toBeUndefined();

    expect(built.project).not.toHaveBeenCalled();
  });
});