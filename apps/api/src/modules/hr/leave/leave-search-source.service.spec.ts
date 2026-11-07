import { Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import {
  MAX_SEARCH_RESULT_TITLE_LENGTH,
  SEARCH_SOURCE_KEY_PATTERN,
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
import type { LeaveRequestSearchRow } from './leave.repository';
import { LEAVE_READ_SCOPES, leaveReadScopes } from './leave-visibility';
import {
  HR_LEAVE_SEARCH_SOURCE_KEY,
  HR_LEAVE_SEARCH_SOURCE_ROUTE_TEMPLATE,
  HR_LEAVE_SEARCH_SOURCE_WEIGHT_CLASS,
  LeaveSearchSourceService,
  leaveRequestPeriodLabel,
  leaveRequestSearchProjection,
  leaveRequestSnippetFields,
  leaveRequestTitle,
} from './leave-search-source.service';

/**
 * PHASE HR-SEARCH-1: HR's leave-request search source, pinned item by item against the
 * P-SEARCH-SOURCE contract it consumes.
 *
 * WHAT THESE TESTS ARE FOR. The adapter is the ONE surface where HR talks to the platform's
 * Global Search, so every claim HR makes about it is asserted against the PLATFORM'S OWN
 * validators and grammars — never against a re-typed expectation. A descriptor that stopped
 * satisfying `validateSearchSourceDescriptor`, a route template the platform would refuse, a
 * projection that grew a field, a title the platform would reject for length, an authorization
 * answer that mentions an id the platform never asked about: each one fails here, before it can
 * reach a running search.
 *
 * THE PORT IS A DOUBLE, THE CONTRACT IS REAL. The port double records what the adapter registers
 * and what it pushes; every shape crossing it is then run through the platform's `validate*`
 * functions, so the fake cannot agree with an adapter that production would refuse.
 *
 * WHAT IS *NOT* PROVEN HERE: that a row reaches `SearchDocument`, that the platform's lexical or
 * vector retrieval finds it, or that navigation resolves — those are
 * `leave-search-source.integration.spec.ts`'s, which runs the REAL registry against them.
 */

/** The port, typed exactly as the constructor declares it — no re-typed copy. */
type PortDouble = ConstructorParameters<typeof LeaveSearchSourceService>[0];

/** The row a search read returns, with only the fields a test cares about overridden. */
function searchRow(over: Partial<LeaveRequestSearchRow> = {}): LeaveRequestSearchRow {
  return {
    id: 'req-1',
    tenantId: 'tenant-a',
    employeeId: 'emp-1',
    status: 'PENDING',
    startDate: new Date('2026-03-01T00:00:00.000Z'),
    endDate: new Date('2026-03-05T00:00:00.000Z'),
    startTime: null,
    endTime: null,
    updatedAt: new Date('2026-03-02T09:30:00.000Z'),
    employee: { employeeCode: 'E-1042' },
    leaveType: { code: 'ANNUAL', name: 'مرخصی استحقاقی' },
    ...over,
  };
}

interface Built {
  readonly service: LeaveSearchSourceService;
  readonly register: jest.Mock;
  readonly project: jest.Mock;
  readonly remove: jest.Mock;
  readonly leave: { findRequestSearchRows: jest.Mock };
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
    // The handle the REAL binding returns: BOUND to the registered key — `project` and
    // `remove` take no source key, which is exactly why the adapter cannot write into
    // another namespace.
    return { descriptor: adapter.descriptor, project, remove };
  });

  const port = { register } as unknown as PortDouble;

  const leave = { findRequestSearchRows: jest.fn().mockResolvedValue(new Map()) };
  const employees = { listByIdentityUserId: jest.fn().mockResolvedValue([]) };
  const employment = { listEmployeeIdsByManager: jest.fn().mockResolvedValue([]) };

  const service = new LeaveSearchSourceService(
    port,
    leave as never,
    employees as never,
    employment as never
  );

  return {
    service,
    register,
    project,
    remove,
    leave,
    employees,
    employment,
    adapter: () => registered as SearchSourceAdapter,
  };
}

/** A row map as `findRequestSearchRows` builds it, for the ids given. */
function rowsById(...rows: LeaveRequestSearchRow[]): Map<string, LeaveRequestSearchRow> {
  return new Map(rows.map((row) => [row.id, row]));
}

describe('HR-SEARCH-1 — the leave-request search source: registration and projection', () => {
  it('registers ONE source, through the port, with a descriptor the platform accepts', () => {
    const { register, adapter } = build();

    expect(register).toHaveBeenCalledTimes(1);

    const descriptor = adapter().descriptor;
    expect(validateSearchSourceDescriptor(descriptor)).toEqual({ ok: true });
    expect(validateSearchSourceAdapter(adapter())).toEqual({ ok: true });

    // Every field, pinned as VALUES: a rename, a re-route or a DROPPED entitlement requirement
    // is a deliberate edit here rather than a silent one.
    expect(descriptor).toEqual({
      key: 'hr.leave-request',
      ownerModuleId: 'hr',
      weightClass: 'PRIMARY',
      routeTemplate: '/home/hr/leave',
      // PHASE SEARCH-ENTITLEMENT: the pair the platform's availability gate asks about. Dropping
      // either field would leave the source searchable for a tenancy that cannot open it, so the
      // pair is pinned as a value and cross-checked against the controller below.
      requiredModuleId: 'hr',
      requiredFeatureId: 'leave',
      // PHASE IDENTIFIER-HARDENING: which identifier this source's rows CARRY. Dropping it would not
      // make the search fail — it would make a query naming an employee code return other employees'
      // requests by similarity again, which is precisely the defect the field exists to prevent.
      identifierFormats: ['hr-code'],
    });
    expect(descriptor.key).toBe(HR_LEAVE_SEARCH_SOURCE_KEY);
    expect(descriptor.routeTemplate).toBe(HR_LEAVE_SEARCH_SOURCE_ROUTE_TEMPLATE);
    expect(descriptor.weightClass).toBe(HR_LEAVE_SEARCH_SOURCE_WEIGHT_CLASS);
  });

  /**
   * PHASE SEARCH-ENTITLEMENT: the search result and the page it navigates to must not disagree
   * about what the tenancy owns.
   *
   * The requirement is therefore compared against the CONTROLLER'S OWN DECLARATION, read from
   * its source file as TEXT — the same technique `intent-catalogue.spec.ts` and the provisioning
   * gates use across a boundary the two files cannot import across. A decorator that changed
   * without this descriptor changing fails here, which is what makes "the result is suppressed
   * exactly when the destination would refuse" a property of the code rather than a promise.
   */
  it('declares the SAME requirement the leave controller declares on its surface', () => {
    const { adapter } = build();
    const descriptor = adapter().descriptor;

    const controller = fs.readFileSync(
      path.join(__dirname, 'leave-requests.controller.ts'),
      'utf8'
    );

    expect(descriptor.requiredModuleId).toBe(HR_MODULE_ID);
    expect(descriptor.requiredFeatureId).toBe(HR_FEATURE.LEAVE);

    // The CONTROLLER must name the same two CONSTANTS this descriptor names — a decorator that
    // hard-coded `'hr'` or `'leave'` could drift from `hr.constants.ts` and this descriptor with
    // it. The decorator names themselves are asserted by `hr-isolation.spec.ts`, which is the
    // file allowed to spell them: `moduleFiles` scans every file in this module, so writing them
    // here would fail that guard.
    expect(controller).toContain('HR_MODULE_ID');
    expect(controller).toContain('HR_FEATURE.LEAVE');
  });

  it('declares NO requirement beyond the ids and its identifier format — the platform decides, HR never does', () => {
    const { adapter } = build();

    // The descriptor's keys are EXACTLY the seven the platform validates: if a future edit tried to
    // express "availability" as anything else (an override, a bypass, a tenant list), the
    // descriptor validator would refuse it at registration and this fails first.
    //
    // `identifierFormats` is the SEVENTH and it is the opposite kind of field: it does not ask the
    // platform for anything, it TELLS it which identifier this source's rows carry, so a recognised
    // employee code can constrain this namespace. It is asserted as a value below, and its effect on
    // the query path is measured in `test/persian-record-quality.e2e-spec.ts`.
    expect(Object.keys(adapter().descriptor).sort()).toEqual([
      'identifierFormats',
      'key',
      'ownerModuleId',
      'requiredFeatureId',
      'requiredModuleId',
      'routeTemplate',
      'weightClass',
    ]);
    expect(adapter().descriptor.identifierFormats).toEqual(['hr-code']);
  });

  it('uses a key the platform grammar accepts, and a weight CLASS the platform defines', () => {
    const { adapter } = build();
    const descriptor = adapter().descriptor;

    expect(SEARCH_SOURCE_KEY_PATTERN.test(descriptor.key)).toBe(true);
    expect(SEARCH_WEIGHT_CLASSES).toContain(descriptor.weightClass);
    expect(SEARCH_WEIGHT_CLASS_FACTORS[descriptor.weightClass]).toBe(1);
  });

  it('names a REAL web route: the template satisfies the platform grammar', () => {
    // The route is the leave workspace HR's navigation already points at (`core-nav.spec.ts`),
    // and it deliberately carries NO `:id`: the leave surface is one page with tabs and has no
    // per-request route, so inventing one here would be a 404 dressed as a result.
    expect(HR_LEAVE_SEARCH_SOURCE_ROUTE_TEMPLATE).toBe('/home/hr/leave');
    expect(validateSearchSourceRouteTemplate(HR_LEAVE_SEARCH_SOURCE_ROUTE_TEMPLATE)).toEqual({
      ok: true,
    });
    expect(HR_LEAVE_SEARCH_SOURCE_ROUTE_TEMPLATE).not.toContain(':id');
  });

  it('a DUPLICATE registration is refused by the platform, not tolerated here', () => {
    // The adapter does not guard against this itself — and must not: the port's `register` is the
    // arbiter (`SearchSourceRegistrationError('SOURCE_DUPLICATE')`), and a second HR source would
    // have to be a second key rather than a silent overwrite.
    const register = jest.fn(() => {
      throw new SearchSourceRegistrationError('SOURCE_DUPLICATE', 'already registered');
    });

    expect(
      () =>
        new LeaveSearchSourceService(
          { register } as unknown as PortDouble,
          { findRequestSearchRows: jest.fn() } as never,
          { listByIdentityUserId: jest.fn() } as never,
          { listEmployeeIdsByManager: jest.fn() } as never
        )
    ).toThrow(SearchSourceRegistrationError);
  });

  it('builds a projection the platform validates, from the four approved fields only', () => {
    const row = searchRow();
    const record = leaveRequestSearchProjection(row);

    expect(validateSearchProjectionRecord(record)).toEqual({ ok: true });
    expect(record).toEqual({
      entityId: 'req-1',
      tenantId: 'tenant-a',
      searchContent: ['مرخصی استحقاقی', 'ANNUAL', 'E-1042', 'PENDING'],
      sourceUpdatedAt: row.updatedAt,
    });
    // The statement is NOT among them, and the record carries no key the platform would refuse.
    expect(record.searchContent).not.toContain('reason');
  });

  it('refuses a projection the platform would refuse (an empty allowlist is not a record)', () => {
    const record: SearchProjectionRecord = {
      ...leaveRequestSearchProjection(searchRow()),
      searchContent: [],
    };

    expect(validateSearchProjectionRecord(record)).toEqual({
      ok: false,
      code: 'PROJECTION_CONTENT_INVALID',
    });
  });

  it('composes the title from the authoritative row and CLAMPS it to the platform bound', () => {
    expect(leaveRequestTitle(searchRow())).toBe('E-1042 — مرخصی استحقاقی');

    // The platform DROPS the whole answer for a title longer than its bound, so the clamp is
    // load-bearing rather than cosmetic.
    const long = searchRow({
      leaveType: { code: 'ANNUAL', name: 'ط'.repeat(400) },
    });
    const title = leaveRequestTitle(long);
    expect(title.length).toBe(MAX_SEARCH_RESULT_TITLE_LENGTH);

    // A row whose labels say nothing still yields a usable title rather than an empty one.
    expect(
      leaveRequestTitle(searchRow({ employee: { employeeCode: ' ' }, leaveType: { code: 'X', name: '' } }))
    ).toBe('req-1');
  });

  it('snippets the period, and appends an HOURLY request’s clock window', () => {
    expect(leaveRequestSnippetFields(searchRow())).toEqual([
      'مرخصی استحقاقی',
      '2026-03-01 – 2026-03-05',
      'PENDING',
    ]);
    expect(leaveRequestPeriodLabel(searchRow({ startDate: new Date('2026-03-01T00:00:00.000Z'), endDate: new Date('2026-03-01T00:00:00.000Z') }))).toBe(
      '2026-03-01'
    );
    expect(
      leaveRequestPeriodLabel(searchRow({ startTime: '08:00', endTime: '12:00' }))
    ).toBe('2026-03-01 – 2026-03-05 08:00–12:00');
  });
});


describe('HR-SEARCH-1 — the leave-request search source: the authorization question', () => {
  const actor = (
    permissions: readonly string[],
    over: Partial<{ userId: string; tenantId: string | null }> = {}
  ) => ({ userId: 'user-1', tenantId: 'tenant-a', permissions, ...over });

  const REGISTER = [Permissions.HR_LEAVE_READ];
  const SELF = [Permissions.HR_LEAVE_READ_SELF];
  const TEAM = [Permissions.HR_LEAVE_READ_TEAM];

  it('answers NOTHING for a tenant-less actor or an empty id list, without any read', async () => {
    const tenantless = build();
    await expect(
      tenantless.service.authorize({
        actor: actor(REGISTER, { tenantId: null }),
        entityIds: ['req-1'],
      })
    ).resolves.toEqual({ entries: [] });
    expect(tenantless.leave.findRequestSearchRows).not.toHaveBeenCalled();

    const empty = build();
    await expect(
      empty.service.authorize({ actor: actor(REGISTER), entityIds: [] })
    ).resolves.toEqual({ entries: [] });
    expect(empty.leave.findRequestSearchRows).not.toHaveBeenCalled();
  });

  it('returns NOTHING for an actor holding none of the three leave permissions, before reading', async () => {
    const built = build();
    built.leave.findRequestSearchRows.mockResolvedValue(rowsById(searchRow()));

    // `hr.leave.manage` is NOT a read: a caller who may restate a request is not thereby a caller
    // who may find every request, and no new permission is invented for search.
    const result = await built.service.authorize({
      actor: actor([Permissions.HR_LEAVE_MANAGE, Permissions.HR_LEAVE_APPROVE]),
      entityIds: ['req-1'],
    });

    expect(result).toEqual({ entries: [] });
    expect(built.leave.findRequestSearchRows).not.toHaveBeenCalled();
    expect(built.employees.listByIdentityUserId).not.toHaveBeenCalled();
    expect(built.employment.listEmployeeIdsByManager).not.toHaveBeenCalled();
  });

  it('REGISTER scope: sees the tenant’s requests, and resolves NO employee set at all', async () => {
    const built = build();
    built.leave.findRequestSearchRows.mockResolvedValue(
      rowsById(searchRow({ id: 'other', employeeId: 'emp-2' }))
    );

    const result = await built.service.authorize({
      actor: actor(REGISTER),
      entityIds: ['other'],
    });

    expect(result.entries).toEqual([
      {
        entityId: 'other',
        title: 'E-1042 — مرخصی استحقاقی',
        snippetFields: ['مرخصی استحقاقی', '2026-03-01 – 2026-03-05', 'PENDING'],
        timestamp: new Date('2026-03-02T09:30:00.000Z'),
      },
    ]);
    // ONE row read for the whole batch, and the register needs no identity resolution: an actor
    // who reads the register is measured by their permission, not by their own personnel record.
    expect(built.leave.findRequestSearchRows).toHaveBeenCalledTimes(1);
    expect(built.leave.findRequestSearchRows).toHaveBeenCalledWith('tenant-a', ['other']);
    expect(built.employees.listByIdentityUserId).not.toHaveBeenCalled();
    expect(built.employment.listEmployeeIdsByManager).not.toHaveBeenCalled();
  });

  it('SELF scope: the actor’s OWN request is returned, and another employee’s is NOT', async () => {
    const built = build();
    built.employees.listByIdentityUserId.mockResolvedValue([{ id: 'emp-1' }]);
    built.leave.findRequestSearchRows.mockResolvedValue(
      rowsById(
        searchRow({ id: 'mine', employeeId: 'emp-1' }),
        searchRow({ id: 'theirs', employeeId: 'emp-2' })
      )
    );

    const result = await built.service.authorize({
      actor: actor(SELF),
      entityIds: ['mine', 'theirs'],
    });

    // The same tenant is NOT the same visibility: `hr.leave.read.self` reaches one's own records.
    expect(result.entries.map((entry) => entry.entityId)).toEqual(['mine']);
    expect(built.employees.listByIdentityUserId).toHaveBeenCalledWith('tenant-a', 'user-1');
    expect(built.employment.listEmployeeIdsByManager).not.toHaveBeenCalled();
  });

  it('TEAM scope: a direct report is returned, a stranger is NOT', async () => {
    const built = build();
    built.employees.listByIdentityUserId.mockResolvedValue([{ id: 'emp-manager' }]);
    built.employment.listEmployeeIdsByManager.mockResolvedValue(['emp-report']);
    built.leave.findRequestSearchRows.mockResolvedValue(
      rowsById(
        searchRow({ id: 'report', employeeId: 'emp-report' }),
        searchRow({ id: 'stranger', employeeId: 'emp-stranger' }),
        searchRow({ id: 'mine', employeeId: 'emp-manager' })
      )
    );

    const result = await built.service.authorize({
      actor: actor(TEAM),
      entityIds: ['report', 'stranger', 'mine'],
    });

    // The reporting line is the SCOPE, read from the authoritative manager edges — the same call
    // `LeaveService.listTeam` makes, through the SAME helper, so the two cannot drift apart.
    expect(result.entries.map((entry) => entry.entityId)).toEqual(['report', 'mine']);
    expect(built.employment.listEmployeeIdsByManager).toHaveBeenCalledWith('tenant-a', [
      'emp-manager',
    ]);
  });

  it('an UNLINKED account fails closed: nothing readable, and no row is even read', async () => {
    const built = build();
    built.employees.listByIdentityUserId.mockResolvedValue([]);

    const result = await built.service.authorize({
      actor: actor([...SELF, ...TEAM]),
      entityIds: ['req-1'],
    });

    expect(result).toEqual({ entries: [] });
    expect(built.leave.findRequestSearchRows).not.toHaveBeenCalled();
    // An empty manager list costs no second read either.
    expect(built.employment.listEmployeeIdsByManager).not.toHaveBeenCalled();
  });

  it('an actor with no Core account (empty userId) resolves to NOBODY, not to the register', async () => {
    const built = build();
    built.employees.listByIdentityUserId.mockResolvedValue([{ id: 'emp-1' }]);

    const result = await built.service.authorize({
      actor: actor([...SELF, ...TEAM], { userId: '' }),
      entityIds: ['req-1'],
    });

    expect(result).toEqual({ entries: [] });
    expect(built.employees.listByIdentityUserId).not.toHaveBeenCalled();
    expect(built.leave.findRequestSearchRows).not.toHaveBeenCalled();
  });

  it('NEVER returns another tenant’s row: the reader is asked for the ACTOR’S tenant alone', async () => {
    const built = build();
    // The repository — and the tenant predicate inside it, which `hr-isolation.spec.ts` rule 7
    // requires — is what makes a cross-tenant candidate unrepresentable: asking as tenant-b can
    // only ever produce tenant-b's rows.
    built.leave.findRequestSearchRows.mockImplementation(async (tenantId: string) =>
      tenantId === 'tenant-a' ? rowsById(searchRow()) : new Map<string, LeaveRequestSearchRow>()
    );

    const mine = await built.service.authorize({
      actor: actor(REGISTER, { tenantId: 'tenant-a' }),
      entityIds: ['req-1'],
    });
    const theirs = await built.service.authorize({
      actor: actor(REGISTER, { tenantId: 'tenant-b' }),
      entityIds: ['req-1'],
    });

    expect(mine.entries).toHaveLength(1);
    expect(theirs).toEqual({ entries: [] });
    expect(built.leave.findRequestSearchRows).toHaveBeenCalledWith('tenant-b', ['req-1']);
  });

  it('drops a stale projection, a deleted row and an unauthorized row alike', async () => {
    const built = build();
    built.employees.listByIdentityUserId.mockResolvedValue([{ id: 'emp-1' }]);
    built.leave.findRequestSearchRows.mockResolvedValue(rowsById(searchRow({ id: 'mine' })));

    const result = await built.service.authorize({
      actor: actor(SELF),
      entityIds: ['mine', 'deleted', 'not-linked'],
    });

    expect(result.entries.map((entry) => entry.entityId)).toEqual(['mine']);
  });

  it('answers a duplicated id ONCE — a duplicate would invalidate the whole answer', async () => {
    const built = build();
    built.leave.findRequestSearchRows.mockResolvedValue(rowsById(searchRow()));

    const result = await built.service.authorize({
      actor: actor(REGISTER),
      entityIds: ['req-1', 'req-1'],
    });

    expect(result.entries).toHaveLength(1);
    expect(validateSearchSourceAuthorizationResult(result, ['req-1', 'req-1'])).toEqual({
      ok: true,
    });
  });

  it('does NOT swallow a repository failure — the platform’s fail-closed path owns it', async () => {
    const built = build();
    built.leave.findRequestSearchRows.mockRejectedValue(new Error('hr_db down'));

    // A throw makes the platform drop EVERY candidate from this source and log it under the
    // source key. Converting it into an empty answer here would turn an outage into "no results"
    // and would hide that the question could not be answered at all.
    await expect(
      built.service.authorize({ actor: actor(REGISTER), entityIds: ['req-1'] })
    ).rejects.toThrow('hr_db down');
  });

  it('does NOT swallow a scope-resolution failure either', async () => {
    const built = build();
    built.employees.listByIdentityUserId.mockRejectedValue(new Error('employees down'));

    await expect(
      built.service.authorize({ actor: actor(SELF), entityIds: ['req-1'] })
    ).rejects.toThrow('employees down');
  });

  it('the permission → scope mapping is the ONE mapping `@Roles` already carries', () => {
    // The three strings are HR's EXISTING permissions, in the order the register's reads are
    // ordered; an unknown or empty set opens nothing.
    expect(leaveReadScopes([Permissions.HR_LEAVE_READ])).toEqual(['REGISTER']);
    expect(leaveReadScopes([Permissions.HR_LEAVE_READ_SELF])).toEqual(['LINKED']);
    expect(leaveReadScopes([Permissions.HR_LEAVE_READ_TEAM])).toEqual(['TEAM']);
    expect(leaveReadScopes([Permissions.HR_LEAVE_READ, Permissions.HR_LEAVE_READ_TEAM])).toEqual([
      'REGISTER',
      'TEAM',
    ]);
    expect(leaveReadScopes([Permissions.HR_LEAVE_MANAGE])).toEqual([]);
    expect(leaveReadScopes([])).toEqual([]);
    expect(LEAVE_READ_SCOPES).toEqual(['REGISTER', 'LINKED', 'TEAM']);
  });

});


describe('HR-SEARCH-1 — the leave-request search source: the projection lifecycle', () => {
  const firstRecord = (project: jest.Mock): SearchProjectionRecord => {
    const [records] = project.mock.calls[0] as [SearchProjectionRecord[]];
    return records[0];
  };

  it('pushes ONE validated record through the BOUND handle', async () => {
    const built = build();
    const row = searchRow();

    await built.service.project(row);

    expect(built.project).toHaveBeenCalledTimes(1);
    expect(validateSearchProjectionRecord(firstRecord(built.project))).toEqual({ ok: true });
    expect(firstRecord(built.project).entityId).toBe(row.id);
    expect(firstRecord(built.project).sourceUpdatedAt).toBe(row.updatedAt);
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
    expect(error).toHaveBeenCalledWith(expect.stringContaining('req-1'));
    error.mockRestore();
  });

  it('a SKIPPED record is WARNED about, never silently dropped', async () => {
    const built = build();
    built.project.mockResolvedValue({ status: 'indexed', indexed: 0, embedded: 0, skipped: ['req-1'] });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await built.service.project(searchRow());

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('req-1'));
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
    built.leave.findRequestSearchRows.mockResolvedValue(rowsById(searchRow({ status: 'APPROVED' })));

    await built.service.refresh('tenant-a', 'req-1');

    expect(built.leave.findRequestSearchRows).toHaveBeenCalledWith('tenant-a', ['req-1']);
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
    built.leave.findRequestSearchRows.mockRejectedValue(new Error('hr_db down'));
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await expect(built.service.refresh('tenant-a', 'req-1')).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('hr_db down'));
    error.mockRestore();
  });

  it('NEVER calls `remove`: `hr_db` deletes no leave request, so no removal path exists', async () => {
    const built = build();

    await built.service.project(searchRow());
    await built.service.refresh('tenant-a', 'req-1');

    expect(built.remove).not.toHaveBeenCalled();
  });
});


