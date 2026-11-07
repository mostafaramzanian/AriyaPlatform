import { readFileSync } from 'fs';
import { join } from 'path';
import {
  MAX_SEARCH_CONTENT_FIELD_LENGTH,
  MAX_SEARCH_PROJECTION_BATCH,
  MAX_SEARCH_RESULT_TITLE_LENGTH,
  MAX_SEARCH_SNIPPET_FIELDS,
  MAX_SEARCH_SNIPPET_FIELD_LENGTH,
  SEARCH_SOURCE_RELEVANCE,
  validateSearchProjectionRecord,
  validateSearchSourceAuthorizationResult,
  validateSearchSourceDescriptor,
  validateSearchSourceIdentityResult,
  validateSearchSourceRouteTemplate,
  type RegisteredSearchSource,
  type SearchSourceActorContext,
  type SearchSourceAdapter,
} from '../../../platform/search-source/search-source.contract';
import {
  SEARCH_RESULT_IDENTITY_PERSON_ACCOUNT,
  deriveSearchResultIdentity,
  isSearchResultIdentity,
  searchResultIdentityKey,
} from '../../../platform/search-source/result-identity';
import { normalizeForQuery } from '../../../search/persian-normalize';
import { SEARCH_WEIGHT_CLASSES } from '../../../search/search.constants';
import { QUERY_IDENTIFIER_FORMATS } from '../../../search/identifier-domains';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { HR_MODULE_ID } from '../hr.constants';
import type {
  EmployeeDirectoryAccountRow,
  EmployeeDirectorySearchRow,
} from './employees.repository';
import {
  HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_KEY,
  HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_ROUTE_TEMPLATE,
  HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_WEIGHT_CLASS,
  EmployeeDirectorySearchSourceService,
  employeeDirectoryDisplayName,
  employeeDirectorySearchProjection,
  employeeDirectorySnippetFields,
  employeeDirectoryTitle,
} from './employee-directory-search-source.service';

/**
 * PHASE HR-SEARCH-4: the Employee Directory search source, pinned item by item against the
 * P-SEARCH-SOURCE contract it consumes.
 *
 * WHAT THESE TESTS ARE FOR. The adapter is the ONE surface where HR talks to the platform's Global
 * Search, so every claim HR makes about it is asserted against the PLATFORM'S OWN validators and
 * grammars — never against a re-typed expectation. A descriptor that stopped satisfying
 * `validateSearchSourceDescriptor`, a route template the platform would refuse, a projection that grew a
 * fifth field, a title the platform would reject, an authorization answer that mentions an id the
 * platform never asked about: each one fails here, before it can reach a running search.
 *
 * THE PRIVACY ASSERTION IS THE CENTRE OF THIS FILE, AND IT IS ASSERTED IN THE DIRECTION THAT MATTERS. A
 * personnel record is the most personal row HR owns. The fixtures below are passed an OBJECT THAT
 * CARRIES THE PRIVATE COLUMNS — a national code, a home address, a mobile number — and the projection is
 * then asserted, as SERIALIZED TEXT, never to contain any of them. That is stronger than checking that
 * the row type has no such field: it proves the mapper does not spread, so a future `select` that
 * fetched one of those columns still could not put it in the index.
 *
 * THE PORT IS A DOUBLE, THE CONTRACT IS REAL. The port double records what the adapter registers and what
 * it pushes; every shape crossing it is then run through the platform's `validate*` functions, so the
 * fake cannot agree with an adapter that production would refuse.
 *
 * WHAT IS *NOT* PROVEN HERE: that a row reaches `SearchDocument`, that the platform's lexical or vector
 * retrieval finds it, that navigation resolves, or that a real `hr_db` respects the tenant predicate —
 * those belong to `test/persian-record-quality.e2e-spec.ts`, which runs the real cluster.
 */

/** The port, typed exactly as the constructor declares it — no re-typed copy. */
type PortDouble = ConstructorParameters<typeof EmployeeDirectorySearchSourceService>[0];

/**
 * The private values a personnel record really holds, and that no projection may carry.
 *
 * Declared ONCE and shared by the fixture and the assertions, so the two cannot disagree about what was
 * written — the same discipline the e2e suite applies to its attendance note.
 */
const PRIVATE_SENTINELS = {
  nationalCode: '0012345678',
  homeAddress: 'خیابان آزادی، پلاک ۱۲',
  phoneMobile: '09121234567',
  phoneLandline: '02188776655',
  birthDate: '1985-04-12',
  fatherName: 'والد-محرمانه',
  maritalStatus: 'MARRIED',
} as const;

/** The row a search read returns, built from the TYPE so a field it does not declare cannot appear. */
function searchRow(over: Partial<EmployeeDirectorySearchRow> = {}): EmployeeDirectorySearchRow {
  return {
    id: 'emp-1',
    tenantId: 'tenant-a',
    employeeCode: 'E-7001',
    firstName: 'مهسا',
    lastName: 'رضایی',
    positionTitle: 'کارشناس حسابداری',
    organizationUnitName: 'واحد مالی',
    updatedAt: new Date('2026-08-03T08:12:00.000Z'),
    ...over,
  };
}

interface Built {
  readonly service: EmployeeDirectorySearchSourceService;
  readonly register: jest.Mock;
  readonly project: jest.Mock;
  readonly employees: {
    findDirectorySearchRows: jest.Mock;
    findDirectorySearchRowsByOrganizationUnits: jest.Mock;
    findDirectorySearchRowsByPositions: jest.Mock;
    // PHASE HR-SEARCH-5: the identity read. Defaults to "no links", which is the honest default for
    // fixtures that are not about composition, so every case above behaves exactly as it did.
    findDirectorySearchAccountIds: jest.Mock;
  };
  /** The adapter the port received, for direct assertions. */
  readonly adapter: () => SearchSourceAdapter;
}

function build(rows: readonly EmployeeDirectorySearchRow[] = []): Built {
  let registered: SearchSourceAdapter | undefined;

  const project = jest.fn().mockResolvedValue({
    status: 'indexed',
    indexed: rows.length,
    embedded: rows.length,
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

  const employees = {
    findDirectorySearchRows: jest.fn().mockResolvedValue([...rows]),
    findDirectorySearchRowsByOrganizationUnits: jest.fn().mockResolvedValue([...rows]),
    findDirectorySearchRowsByPositions: jest.fn().mockResolvedValue([...rows]),
    findDirectorySearchAccountIds: jest.fn().mockResolvedValue([]),
  };

  const service = new EmployeeDirectorySearchSourceService(port, employees as never);

  return {
    service,
    register,
    project,
    employees,
    adapter: () => registered as SearchSourceAdapter,
  };
}

const READ = [Permissions.HR_EMPLOYEES_READ];
describe('EmployeeDirectorySearchSourceService — the descriptor the platform will accept', () => {
  it('registers exactly once, under the key the brief named', () => {
    const { register } = build();

    expect(register).toHaveBeenCalledTimes(1);
    expect(HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_KEY).toBe('hr.employee-directory');
    expect(build().service.descriptor.key).toBe('hr.employee-directory');
  });

  it("satisfies the platform's own descriptor and route validators", () => {
    const { adapter } = build();

    expect(validateSearchSourceDescriptor(adapter().descriptor)).toEqual({ ok: true });
    expect(validateSearchSourceRouteTemplate(adapter().descriptor.routeTemplate)).toEqual({
      ok: true,
    });
  });

  it('names the HR module, the PRIMARY class and the EXISTING personnel-file route', () => {
    const { service } = build();

    expect(service.descriptor.ownerModuleId).toBe(HR_MODULE_ID);
    expect(SEARCH_WEIGHT_CLASSES).toContain(HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_WEIGHT_CLASS);
    expect(service.descriptor.weightClass).toBe('PRIMARY');
    // `apps/web/src/app/home/hr/employees/[id]/page.tsx` — a real page with a real `:id` segment.
    expect(service.descriptor.routeTemplate).toBe('/home/hr/employees/:id');
    expect(HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_ROUTE_TEMPLATE).toBe('/home/hr/employees/:id');
  });

  /**
   * THE ENTITLEMENT DECLARATION, ASSERTED AS AN ABSENCE.
   *
   * HR has no `employee-directory` feature (`HR_FEATURE` holds `LEAVE` and `MISSION` only, and no Core
   * migration grants an `hr/employee-directory` feature), so a descriptor that named one would gate this
   * source on a subscription no tenancy can hold. The module id — the same one `EmployeesController`
   * declares — is the whole requirement, and this test keeps a future "helpful" addition from silently
   * making the source permanently invisible.
   */
  it('declares the hr module and NO feature, because no directory feature exists', () => {
    const { service } = build();

    expect(service.descriptor.requiredModuleId).toBe(HR_MODULE_ID);
    expect(service.descriptor.requiredModuleId).toBe('hr');
    expect(service.descriptor.requiredFeatureId).toBeUndefined();
  });

  it('declares hr-code and nothing else — the format the owner contract already parses', () => {
    const { service } = build();

    expect(service.descriptor.identifierFormats).toEqual(['hr-code']);
    // Every declared format is one the platform's own parser knows; HR adds no vocabulary here.
    for (const format of service.descriptor.identifierFormats ?? []) {
      expect(QUERY_IDENTIFIER_FORMATS).toContain(format);
    }
  });

  /**
   * PHASE HR-SEARCH-5: the representative role, asserted as a DECLARATION rather than a weight.
   *
   * `RECORD` is the whole claim: when this source and another both present one person, this source's card
   * is the record ABOUT that person and the other may be the person's login. There is no number here to
   * tune, because a tunable role would be a ranking weight wearing a different name.
   */
  it('declares RECORD — a personnel row is a record ABOUT a person, never a login', () => {
    const { service, adapter } = build();

    expect(service.descriptor.identityRepresentation).toBe('RECORD');
    // And the platform's validator accepts exactly that descriptor, so the declaration is not merely a
    // string this file agrees with itself about.
    expect(validateSearchSourceDescriptor(adapter().descriptor)).toEqual({ ok: true });
  });
});

describe('EmployeeDirectorySearchSourceService — the projection allowlist', () => {
  it('is a VALID projection record for the platform', () => {
    const projection = employeeDirectorySearchProjection(searchRow());

    expect(validateSearchProjectionRecord(projection)).toEqual({ ok: true });
    expect(projection.entityId).toBe('emp-1');
    expect(projection.tenantId).toBe('tenant-a');
    expect(projection.sourceUpdatedAt).toEqual(new Date('2026-08-03T08:12:00.000Z'));
  });

  it('is exactly FOUR fields, in the approved order — no fifth, no generic vocabulary', () => {
    const projection = employeeDirectorySearchProjection(searchRow());

    expect(projection.searchContent).toEqual([
      'E-7001',
      'مهسا رضایی',
      'کارشناس حسابداری',
      'واحد مالی',
    ]);
    // NO repeated domain word: §9's named mistake, asserted as an absence rather than promised.
    const text = projection.searchContent.join(' ');
    for (const generic of ['کارمند', 'کارکنان', 'پرسنل', 'دایرکتوری']) {
      expect(text).not.toContain(generic);
    }
  });

  it('never carries a private profile column, even when the row object has one', () => {
    // The cast is the POINT: the object handed in is an over-shaped database row, exactly what a future
    // `select` that fetched a private column would produce, and the mapper must still ignore it.
    const over = {
      ...searchRow(),
      ...PRIVATE_SENTINELS,
      userId: 'user-secret',
      managerEmployeeId: 'emp-boss',
      status: 'ACTIVE',
    } as unknown as EmployeeDirectorySearchRow;

    const serialized = JSON.stringify(employeeDirectorySearchProjection(over));

    for (const sentinel of Object.values(PRIVATE_SENTINELS)) {
      expect(serialized).not.toContain(String(sentinel));
    }
    expect(serialized).not.toContain('user-secret');
    expect(serialized).not.toContain('emp-boss');
    expect(serialized).not.toContain('ACTIVE');
  });

  it('drops an absent name and absent labels instead of inventing one', () => {
    const projection = employeeDirectorySearchProjection(
      searchRow({
        firstName: null,
        lastName: null,
        positionTitle: null,
        organizationUnitName: null,
      })
    );

    expect(projection.searchContent).toEqual(['E-7001', '', '', '']);
    expect(validateSearchProjectionRecord(projection)).toEqual({ ok: true });
  });

  it('composes a name from the halves the file actually holds', () => {
    expect(employeeDirectoryDisplayName(searchRow())).toBe('مهسا رضایی');
    expect(employeeDirectoryDisplayName(searchRow({ firstName: '  مهسا  ' }))).toBe('مهسا رضایی');
    expect(employeeDirectoryDisplayName(searchRow({ firstName: null }))).toBe('رضایی');
    expect(employeeDirectoryDisplayName(searchRow({ firstName: '', lastName: null }))).toBe('');
  });
});
describe('EmployeeDirectorySearchSourceService — the presentation built from the authoritative row', () => {
  it('titles a card with the person AND the code, so two same-name colleagues differ', () => {
    const first = searchRow({ id: 'emp-1', employeeCode: 'E-7001' });
    const second = searchRow({
      id: 'emp-2',
      employeeCode: 'E-7004',
      positionTitle: 'کارشناس فروش',
      organizationUnitName: 'واحد فروش',
    });

    expect(employeeDirectoryTitle(first)).toBe('مهسا رضایی — E-7001');
    expect(employeeDirectoryTitle(second)).toBe('مهسا رضایی — E-7004');
    expect(employeeDirectoryTitle(first)).not.toBe(employeeDirectoryTitle(second));
  });

  it('falls back to the code when the file holds no name, and never to an empty title', () => {
    expect(employeeDirectoryTitle(searchRow({ firstName: null, lastName: null }))).toBe('E-7001');
    expect(
      employeeDirectoryTitle(searchRow({ firstName: null, lastName: null, employeeCode: ' ' }))
    ).toBe('emp-1');
  });

  it('clamps a composed title to the length the platform accepts', () => {
    const title = employeeDirectoryTitle(
      searchRow({ firstName: 'م'.repeat(128), lastName: 'ر'.repeat(128), employeeCode: 'E-9' })
    );

    expect(title.length).toBeLessThanOrEqual(MAX_SEARCH_RESULT_TITLE_LENGTH);
    expect(MAX_SEARCH_RESULT_TITLE_LENGTH).toBe(200);
  });

  it('snippets three bounded fields, in the order that distinguishes two cards', () => {
    const fields = employeeDirectorySnippetFields(searchRow());

    expect(fields).toEqual(['کارشناس حسابداری', 'واحد مالی', 'E-7001']);
    expect(fields.length).toBeLessThanOrEqual(MAX_SEARCH_SNIPPET_FIELDS);
    for (const field of fields) {
      expect(field.length).toBeLessThanOrEqual(MAX_SEARCH_SNIPPET_FIELD_LENGTH);
    }
  });

  it('snippets an over-long label without exceeding the platform bound', () => {
    const fields = employeeDirectorySnippetFields(
      searchRow({ positionTitle: 'ط'.repeat(MAX_SEARCH_CONTENT_FIELD_LENGTH + 50) })
    );

    expect(fields[0].length).toBe(MAX_SEARCH_CONTENT_FIELD_LENGTH);
  });
});

describe('EmployeeDirectorySearchSourceService — authorization', () => {
  it('refuses a tenant-less actor and an empty batch without reading anything', async () => {
    const { service, employees } = build([searchRow()]);

    expect(
      await service.authorize({
        actor: { userId: 'u1', tenantId: null, permissions: READ },
        entityIds: ['emp-1'],
      })
    ).toEqual({ entries: [] });

    expect(
      await service.authorize({
        actor: { userId: 'u1', tenantId: 'tenant-a', permissions: READ },
        entityIds: [],
      })
    ).toEqual({ entries: [] });

    expect(employees.findDirectorySearchRows).not.toHaveBeenCalled();
  });

  it('answers NOTHING for an actor without the directory permission — and reads no row', async () => {
    const { service, employees } = build([searchRow()]);

    expect(
      await service.authorize({
        actor: { userId: 'u1', tenantId: 'tenant-a', permissions: [] },
        entityIds: ['emp-1'],
      })
    ).toEqual({ entries: [] });

    expect(
      await service.authorize({
        actor: {
          userId: 'u1',
          tenantId: 'tenant-a',
          permissions: [Permissions.HR_EMPLOYEES_MANAGE],
        },
        entityIds: ['emp-1'],
      })
    ).toEqual({ entries: [] });

    expect(employees.findDirectorySearchRows).not.toHaveBeenCalled();
  });

  it('authorizes in ONE batched read, under the ACTOR tenant, and answers only asked ids', async () => {
    const { service, employees } = build([searchRow()]);
    employees.findDirectorySearchRows.mockResolvedValue([
      searchRow(),
      // A row the platform never asked about: it must NOT be returned.
      searchRow({ id: 'emp-9', employeeCode: 'E-9999' }),
    ]);

    const result = await service.authorize({
      actor: { userId: 'u1', tenantId: 'tenant-a', permissions: READ },
      entityIds: ['emp-1', 'emp-1', 'emp-missing'],
    });

    expect(
      validateSearchSourceAuthorizationResult(result, ['emp-1', 'emp-1', 'emp-missing'])
    ).toEqual({ ok: true });
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].entityId).toBe('emp-1');
    expect(result.entries[0].title).toBe('مهسا رضایی — E-7001');
    // ONE call for the whole candidate set — never one per candidate.
    expect(employees.findDirectorySearchRows).toHaveBeenCalledTimes(1);
    expect(employees.findDirectorySearchRows).toHaveBeenCalledWith('tenant-a', [
      'emp-1',
      'emp-missing',
    ]);
  });

  it('drops a candidate the tenant read does not return — a stale or foreign id is "nothing"', async () => {
    const { service, employees } = build([]);
    employees.findDirectorySearchRows.mockResolvedValue([]);

    const result = await service.authorize({
      actor: { userId: 'u1', tenantId: 'tenant-a', permissions: READ },
      entityIds: ['emp-of-tenant-b'],
    });

    expect(result).toEqual({ entries: [] });
  });

  it('surfaces an infrastructure failure instead of turning it into an empty answer', async () => {
    const { service, employees } = build([]);
    employees.findDirectorySearchRows.mockRejectedValue(new Error('hr_db is down'));

    await expect(
      service.authorize({
        actor: { userId: 'u1', tenantId: 'tenant-a', permissions: READ },
        entityIds: ['emp-1'],
      })
    ).rejects.toThrow('hr_db is down');
  });
});
/**
 * PHASE HR-SEARCH-5: THE RELEVANCE REFUSAL, asserted through the contract's own seam.
 *
 * THE MEASURED DEFECT: «حقوق کارکنان واحد مالی» returned a personnel card, because the query genuinely
 * resembles the people who work in that unit (0.47 on this corpus) and this source holds no fact about pay.
 * The cases below are the same query, the positive control the phase names, and the adversarial pair that
 * keeps the rule from becoming "any query containing a common word".
 *
 * ASSERTED VIA `normalizeForQuery`, NOT WITH HAND-WRITTEN TOKENS: the advisor receives the platform's
 * normalized query, so a test that fed it raw text would pass while production failed.
 */
describe('EmployeeDirectorySearchSourceService — which queries it refuses', () => {
  const decision = (query: string) =>
    build().adapter().relevance!({ normalizedQuery: normalizeForQuery(query) });

  it('refuses a COMPENSATION question — the unit-qualified form that was measured returning a card', () => {
    expect(decision('حقوق کارکنان واحد مالی')).toBe(SEARCH_SOURCE_RELEVANCE.SUPPRESS);
    expect(decision('حقوق و دستمزد کارکنان')).toBe(SEARCH_SOURCE_RELEVANCE.SUPPRESS);
    expect(decision('فیش حقوقی کارکنان واحد مالی')).toBe(SEARCH_SOURCE_RELEVANCE.SUPPRESS);
  });

  it('allows the queries the phase names as POSITIVE CONTROLS, and every role description', () => {
    for (const query of [
      'کارشناس واحد مالی را پیدا کن',
      'مدیر مالی',
      'کارشناس حسابداری',
      'کارشناس فناوری اطلاعات',
      'سرپرست انبار',
      'مهسا رضایی',
      'E-7001',
    ]) {
      expect(decision(query)).toBe(SEARCH_SOURCE_RELEVANCE.ALLOW);
    }
  });

  it('never answers UNCERTAIN, because at this seam UNCERTAIN means refusal', () => {
    // The platform reads `UNCERTAIN` as a refusal. An advisor that returned it for the queries it merely
    // did not recognise would silence the directory for the whole product, so `ALLOW` is the only honest
    // value for "not proven to be somebody else's question".
    for (const query of [
      '',
      'qqzzxxnomatch',
      'طرز تهیه غذای ساده',
      'آییننامه مرخصی',
      'واحد مالی',
    ]) {
      expect(decision(query)).toBe(SEARCH_SOURCE_RELEVANCE.ALLOW);
    }
  });

  it('keeps «حقوق» (salary) apart from «حقوقی» (legal) — the ambiguity is why the term needs a second word', () => {
    // A legal expert is somebody this directory is the RIGHT answer to; a salary is not.
    expect(decision('کارشناس حقوق')).toBe(SEARCH_SOURCE_RELEVANCE.ALLOW);
    expect(decision('کارشناس حقوقی')).toBe(SEARCH_SOURCE_RELEVANCE.ALLOW);
    // And the pair — the ambiguous term plus a ledger word — is a refusal.
    expect(decision('حقوق کارکنان')).toBe(SEARCH_SOURCE_RELEVANCE.SUPPRESS);
  });

  it('is PURE: the same query answers identically on every call, with no read and no adapter state', () => {
    const { adapter, employees } = build();

    const first = adapter().relevance!({ normalizedQuery: 'حقوق کارکنان' });
    const second = adapter().relevance!({ normalizedQuery: 'حقوق کارکنان' });

    expect(first).toBe(second);
    // The synchronous signature is the guarantee: no statement can be issued from this method at all.
    expect(employees.findDirectorySearchRows).not.toHaveBeenCalled();
    expect(employees.findDirectorySearchAccountIds).not.toHaveBeenCalled();
  });
});
describe('EmployeeDirectorySearchSourceService — the deduplication identity', () => {
  /**
   * A record and its account link, in the shape the identity read returns it.
   *
   * Built from the repository's own row type, so a field that type does not declare cannot be faked here
   * and the two halves of the phase cannot drift about what an identity row is.
   */
  const link = (id: string, userId: string | null): EmployeeDirectoryAccountRow => ({ id, userId });

  const ask = async (
    links: readonly EmployeeDirectoryAccountRow[],
    entityIds: readonly string[] = links.map((row) => row.id),
    actor: SearchSourceActorContext = { userId: 'u1', tenantId: 'tenant-a', permissions: READ }
  ) => {
    const built = build();
    built.employees.findDirectorySearchAccountIds.mockResolvedValue([...links]);

    return { built, result: await built.service.deduplicationIdentities({ actor, entityIds }) };
  };

  it('answers with a PLATFORM-VALID identity for every linked record, and nothing for an unlinked one', async () => {
    const { result } = await ask([link('emp-1', 'acct-a'), link('emp-2', null)]);

    expect(result.assignments).toHaveLength(1);
    expect(result.assignments[0].entityId).toBe('emp-1');
    // The platform's OWN validator, so a shape production would refuse cannot pass here.
    expect(validateSearchSourceIdentityResult(result, ['emp-1', 'emp-2'])).toEqual({ ok: true });
    expect(isSearchResultIdentity(result.assignments[0].identity)).toBe(true);
  });

  it('derives an OPAQUE, tenant-scoped token — the account id never travels', async () => {
    const { result } = await ask([link('emp-1', 'acct-a')]);
    const { identity } = result.assignments[0];

    expect(identity.namespace).toBe(SEARCH_RESULT_IDENTITY_PERSON_ACCOUNT);
    // A digest, not the id: the value is unreadable, so carrying it inside the server-side composition
    // stage cannot become a slow leak of Core account ids.
    expect(identity.value).not.toContain('acct-a');
    expect(JSON.stringify(identity)).not.toContain('acct-a');
  });

  it('derives EXACTLY the token the platform derives — that equality IS the deduplication', async () => {
    const { result } = await ask([link('emp-1', 'acct-a')]);

    // The platform's `USER` path derives its identity from the same three inputs: this namespace, the
    // TRUSTED tenant, and the authoritative account id. Two independently derived tokens matching is the
    // entire mechanism, so it is asserted against a token derived here from exactly those inputs.
    const platformSide = deriveSearchResultIdentity(
      SEARCH_RESULT_IDENTITY_PERSON_ACCOUNT,
      'tenant-a',
      'acct-a'
    );

    expect(searchResultIdentityKey(result.assignments[0].identity)).toBe(
      searchResultIdentityKey(platformSide)
    );
  });

  it('CANNOT deduplicate across tenancies: the same account in another tenant is a different subject', async () => {
    const { result } = await ask([link('emp-1', 'acct-a')], ['emp-1'], {
      userId: 'u1',
      tenantId: 'tenant-b',
      permissions: READ,
    });

    const otherTenant = searchResultIdentityKey(result.assignments[0].identity);
    const thisTenant = searchResultIdentityKey(
      deriveSearchResultIdentity(SEARCH_RESULT_IDENTITY_PERSON_ACCOUNT, 'tenant-a', 'acct-a')
    );

    expect(otherTenant).not.toBe(thisTenant);
  });

  it('omits a blank link and an id this tenancy does not own, instead of inventing one', async () => {
    const { result } = await ask(
      [link('emp-1', null), link('emp-2', '   '), link('emp-3', '')],
      ['emp-1', 'emp-2', 'emp-3', 'emp-of-another-tenant']
    );

    // Absence is the whole answer: the platform reads it as "do not group this one", so a missing link can
    // cost a duplicate card and can never hide a result.
    expect(result.assignments).toEqual([]);
    expect(validateSearchSourceIdentityResult(result, ['emp-1'])).toEqual({ ok: true });
  });

  it('reads the links from the actor tenant, for the asked ids only, ONCE, and trims the value', async () => {
    const { built, result } = await ask([link('emp-1', ' acct-a ')], ['emp-1', 'emp-2', 'emp-1']);

    expect(built.employees.findDirectorySearchAccountIds).toHaveBeenCalledTimes(1);
    // Deduplicated and tenant-scoped: one bounded read for the whole authorized batch, never one per row.
    expect(built.employees.findDirectorySearchAccountIds).toHaveBeenCalledWith('tenant-a', [
      'emp-1',
      'emp-2',
    ]);
    // The trim is what makes a value imported with stray whitespace still match the real account.
    expect(searchResultIdentityKey(result.assignments[0].identity)).toBe(
      searchResultIdentityKey(
        deriveSearchResultIdentity(SEARCH_RESULT_IDENTITY_PERSON_ACCOUNT, 'tenant-a', 'acct-a')
      )
    );
  });

  it('issues no statement at all for a tenant-less actor or an empty id list', async () => {
    const tenantless = await ask([link('emp-1', 'acct-a')], ['emp-1'], {
      userId: 'u1',
      tenantId: null,
      permissions: READ,
    });
    expect(tenantless.result.assignments).toEqual([]);
    expect(tenantless.built.employees.findDirectorySearchAccountIds).not.toHaveBeenCalled();

    const empty = await ask([link('emp-1', 'acct-a')], []);
    expect(empty.result.assignments).toEqual([]);
    expect(empty.built.employees.findDirectorySearchAccountIds).not.toHaveBeenCalled();
  });

  it('surfaces an infrastructure failure instead of reporting "no identities"', async () => {
    const built = build();
    built.employees.findDirectorySearchAccountIds.mockRejectedValue(new Error('hr_db is down'));

    // Same rule as `authorize`: a failed read is not an empty answer. The platform's own handler turns the
    // throw into the safe outcome (this source's results stay visible and ungrouped) and logs the error.
    await expect(
      built.service.deduplicationIdentities({
        actor: { userId: 'u1', tenantId: 'tenant-a', permissions: READ },
        entityIds: ['emp-1'],
      })
    ).rejects.toThrow('hr_db is down');
  });
});
describe('EmployeeDirectorySearchSourceService — lifecycle and reliability', () => {
  it('projects through the registered handle, one document per record', async () => {
    const row = searchRow();
    const { service, project } = build([row]);

    await service.project(row);

    expect(project).toHaveBeenCalledTimes(1);
    const [records] = project.mock.calls[0] as [
      Array<{ entityId: string; searchContent: string[] }>,
    ];
    expect(records).toHaveLength(1);
    expect(records[0].entityId).toBe('emp-1');
    expect(records[0].searchContent).toHaveLength(4);
  });

  it('re-reads the AUTHORITATIVE row rather than trusting the caller copy', async () => {
    const { service, employees, project } = build([]);
    employees.findDirectorySearchRows.mockResolvedValue([
      searchRow({ positionTitle: 'کارشناس ارشد حسابداری' }),
    ]);

    await service.refresh('tenant-a', 'emp-1');

    expect(employees.findDirectorySearchRows).toHaveBeenCalledWith('tenant-a', ['emp-1']);
    const [records] = project.mock.calls[0] as [Array<{ searchContent: string[] }>];
    expect(records[0].searchContent).toContain('کارشناس ارشد حسابداری');
  });

  it('skips a record that is gone, and never invents a removal', async () => {
    const { service, employees, project } = build([]);
    employees.findDirectorySearchRows.mockResolvedValue([]);

    await expect(service.refresh('tenant-a', 'emp-gone')).resolves.toBeUndefined();
    expect(project).not.toHaveBeenCalled();
  });

  it('re-projects the CURRENT holders of a renamed unit and of a renamed position', async () => {
    const holder = searchRow({ id: 'emp-7', organizationUnitName: 'واحد مالی و حسابداری' });
    const { service, employees, project } = build([holder]);

    await service.refreshByOrganizationUnit('tenant-a', 'unit-1');
    await service.refreshByPosition('tenant-a', 'pos-1');

    expect(employees.findDirectorySearchRowsByOrganizationUnits).toHaveBeenCalledWith('tenant-a', [
      'unit-1',
    ]);
    expect(employees.findDirectorySearchRowsByPositions).toHaveBeenCalledWith('tenant-a', [
      'pos-1',
    ]);
    expect(project).toHaveBeenCalledTimes(2);
    const [records] = project.mock.calls[0] as [Array<{ searchContent: string[] }>];
    expect(records[0].searchContent).toContain('واحد مالی و حسابداری');
  });

  it('never throws when the index refuses, when a batch is skipped, or when storage fails', async () => {
    const row = searchRow();

    const refused = build([row]);
    refused.project.mockResolvedValue({ status: 'rejected', code: 'PROJECTION_RECORD_INVALID' });
    await expect(refused.service.project(row)).resolves.toBeUndefined();

    const skipped = build([row]);
    skipped.project.mockResolvedValue({
      status: 'indexed',
      indexed: 0,
      embedded: 0,
      skipped: ['emp-1'],
    });
    await expect(skipped.service.project(row)).resolves.toBeUndefined();

    const failed = build([row]);
    failed.project.mockRejectedValue(new Error('index unavailable'));
    await expect(failed.service.project(row)).resolves.toBeUndefined();
  });

  it('chunks a batch larger than the platform bound instead of being refused whole', async () => {
    const ids = Array.from({ length: MAX_SEARCH_PROJECTION_BATCH + 5 }, (_, at) => `emp-${at}`);
    const rows = ids.map((id) => searchRow({ id }));
    const { service, project, employees } = build(rows);
    employees.findDirectorySearchRows.mockImplementation(
      (_tenant: string, slice: readonly string[]) => rows.filter((row) => slice.includes(row.id))
    );

    await service.refreshMany('tenant-a', ids);

    expect(employees.findDirectorySearchRows).toHaveBeenCalledTimes(2);
    expect(project).toHaveBeenCalledTimes(2);
    for (const call of project.mock.calls as Array<[Array<unknown>]>) {
      expect(call[0].length).toBeLessThanOrEqual(MAX_SEARCH_PROJECTION_BATCH);
    }
    const projected = (project.mock.calls as Array<[Array<unknown>]>).reduce(
      (total, call) => total + call[0].length,
      0
    );
    expect(projected).toBe(ids.length);
  });

  it('does nothing at all for an empty or duplicate-only id list', async () => {
    const { service, employees, project } = build([]);

    await service.refreshMany('tenant-a', []);

    expect(employees.findDirectorySearchRows).not.toHaveBeenCalled();
    expect(project).not.toHaveBeenCalled();
  });
});
/**
 * PHASE HR-SEARCH-4: the LIFECYCLE WIRING, asserted at the call sites rather than assumed.
 *
 * A refresh method that nobody calls is a projection that goes stale silently, and "we wired the hooks" is
 * exactly the kind of claim that survives a review and fails in production. These cases read the four
 * services that change an indexed field and require the call to be there — so deleting one is a red test,
 * not a discovery six months later.
 */
describe('EmployeeDirectorySearchSourceService — the lifecycle wiring', () => {
  const read = (relative: string) => readFileSync(join(__dirname, relative), 'utf8');

  it('refreshes the projection from every personnel-record write', () => {
    const service = read('./employees.service.ts');

    // One private helper owns the guard, so a service without the index still works...
    expect(service).toContain('private async refreshSearchProjection(');
    expect(service).toContain('this.directorySearch?.refresh(tenantId, employeeId)');
    // ...and it is called by create, update AND setStatus — three call sites, no fourth surface.
    expect(service.match(/await this\.refreshSearchProjection\(/g) ?? []).toHaveLength(3);
  });

  it('refreshes the CURRENT ASSIGNMENT from all three employment writes', () => {
    const employment = read('../employment/employment.service.ts');

    // openInterval (transfer/promotion), terminate and rehire — the three acts that change the open
    // interval, and therefore the position title and the unit name the projection carries.
    expect(
      employment.match(/this\.directorySearch\?\.refresh\(actor\.tenantId, employeeId\)/g) ?? []
    ).toHaveLength(3);
  });

  it('refreshes the affected colleagues when a catalogue label changes', () => {
    const organization = read('../organization/organization.service.ts');
    const positions = read('../positions/positions.service.ts');

    expect(organization).toContain(
      'this.directorySearch?.refreshByOrganizationUnit(actor.tenantId, unit.id)'
    );
    expect(positions).toContain(
      'this.directorySearch?.refreshByPosition(actor.tenantId, position.id)'
    );
  });

  it('registers the source as a PROVIDER, exactly once', () => {
    const module = read('../hr.module.ts');

    // Declared once as a provider (the 4-space indentation inside `providers: [...]`) and nowhere else:
    // no second registration, and no export — no other module has a reason to drive this projection.
    expect(module.match(/^\s{4}EmployeeDirectorySearchSourceService,$/gm) ?? []).toHaveLength(1);
    expect(module).toContain(
      "import { EmployeeDirectorySearchSourceService } from './employees/employee-directory-search-source.service';"
    );
    expect(module).not.toContain('exports: [\n    EmployeeDirectorySearchSourceService');
  });
});
