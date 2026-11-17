import { readFileSync } from 'fs';
import { join } from 'path';
import { RequestMethod } from '@nestjs/common';
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import type { Request as ExpressRequest } from 'express';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { RequestContextService } from '../../../common/request-context.service';
import { ModuleEntitlementGuard } from '../../../platform/entitlement/module-entitlement.guard';
import {
  FEATURE_REQUIREMENT_KEY,
  MODULE_REQUIREMENT_KEY,
} from '../../../platform/entitlement/entitlement.contract';
import { FINANCIAL_FEATURE, FINANCIAL_MODULE_ID } from '../financial.constants';
import { FinancialSettingsController } from '../settings/settings.controller';
import { findFinancialSettingsSection } from '../settings/settings-sections';
import { FINANCIAL_CONFIGURATION_SCOPES } from '../settings/settings';
import { FinancialChartController, FinancialChartVersionController } from './chart.controller';
import { CreateFinancialChartVersionDto, UpdateFinancialChartPayloadDto } from './chart.dto';
import { FinancialChartService } from './chart.service';

/**
 * FS-2A / C3 — THE CHART OF ACCOUNTS BOUNDARY STATEMENTS.
 *
 * WHY THESE ASSERTIONS EXIST, and the four failure modes they close:
 *
 *  1. THE ROUTE TABLE. §4.4 is a TABLE, so the test is a table: method + path for every
 *     route, discovered from the controllers rather than re-typed, compared against §4.4's
 *     own strings. A route added, renamed or moved fails here — including the tempting
 *     `POST …/accounts/:stableId/reactivate`, which §4.4 does not contain and the service
 *     therefore does not publish (brief §7: no unplanned endpoint).
 *  2. THE GATES. `RolesGuard` is a global `APP_GUARD` and uses `.some(...)`, so a route
 *     added without `@Roles(...)` is reachable by anyone and a route given a SECOND
 *     permission is WIDER than intended. Both directions are asserted, plus the rule that
 *     every gate string is a `Permissions` member: a hand-typed near-miss would look gated
 *     and match nothing.
 *  3. THE PHASE BOUNDARY. No chart route performs a lifecycle transition. `status`,
 *     `versionNumber` and effective dating stay FS-1's, and §4.4.2's dispatch is C4's — so
 *     no path here ends in `validate` / `publish` / `archive`, and the read route for the
 *     structural report calls the NON-throwing report, never `validateStructure`.
 *  4. THE ACTOR. Every handler resolves it and no handler accepts a tenant; and each
 *     handler's DELEGATION is exercised, because the one thing a thin controller can get
 *     wrong is passing the wrong shape on — `writeLadder` must receive the ARRAY, not the
 *     `{ tiers }` wrapper the route validates.
 *
 * The orchestration lives in `chart.service.spec.ts`, the rules in `chart.spec.ts` and the
 * payload bounds in `chart.dto.spec.ts`; none of them is re-asserted here.
 */

interface Route {
  name: string;
  method: RequestMethod;
  path: string;
}

type ControllerClass = new (...args: never[]) => unknown;

/** Every route handler on a controller, discovered rather than hard-coded, with its table row. */
function routesOf(controller: ControllerClass): Route[] {
  const proto = controller.prototype as unknown as Record<string, object>;
  return Object.getOwnPropertyNames(proto)
    .filter((name) => name !== 'constructor' && Reflect.hasMetadata(METHOD_METADATA, proto[name]))
    .map((name) => ({
      name,
      method: Reflect.getMetadata(METHOD_METADATA, proto[name]) as RequestMethod,
      path: Reflect.getMetadata(PATH_METADATA, proto[name]) as string,
    }));
}

const rolesOf = (controller: ControllerClass, name: string): string[] => {
  const proto = controller.prototype as unknown as Record<string, object>;
  return (Reflect.getMetadata('roles', proto[name]) ?? []) as string[];
};

const httpCodeOf = (controller: ControllerClass, name: string): number | undefined => {
  const proto = controller.prototype as unknown as Record<string, object>;
  return Reflect.getMetadata(HTTP_CODE_METADATA, proto[name]) as number | undefined;
};

const basePathOf = (controller: ControllerClass): string =>
  Reflect.getMetadata(PATH_METADATA, controller) as string;

/** A file's CODE: comments removed — the header prose NAMES tokens a scan must not count. */
function codeOf(file: string): string {
  return readFileSync(join(__dirname, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

/** A tenant-scoped request stub: the actor comes from the request context, never from headers. */
class RequestStub {
  headers: Record<string, string> = { 'user-agent': 'jest' };
  user = { sub: 'user-chart-1' };
  ip = '127.0.0.1';
}

const ACTOR = { tenantId: 'tenant-chart', userId: 'user-chart-1' };

describe('the chart routes — §4.4’s table, exactly', () => {
  const asRows = (controller: ControllerClass): string[] =>
    routesOf(controller)
      .map((route) => `${RequestMethod[route.method]} ${route.path}`)
      .sort();

  it('hangs the two VERSION routes under the settings surface, and the content under its own', () => {
    // §4.4 puts the version pair where FS-1's other scope-specific pairs live, and tiers and
    // accounts on a root of their own: they are COLLECTIONS with their own addressing, not
    // payload scalars.
    expect(basePathOf(FinancialChartVersionController)).toBe(
      'financial/settings/chart-of-accounts'
    );
    expect(basePathOf(FinancialChartController)).toBe('financial/chart');
  });

  it('declares exactly the two version routes of §4.4', () => {
    expect(asRows(FinancialChartVersionController)).toEqual(
      ['POST versions', 'PUT versions/:id'].sort()
    );
    expect(
      routesOf(FinancialChartVersionController)
        .map((route) => route.name)
        .sort()
    ).toEqual(['create', 'update']);
  });

  it('declares exactly the six content routes of §4.4 — and no seventh', () => {
    expect(asRows(FinancialChartController)).toEqual(
      [
        'GET :versionId',
        'GET :versionId/validation',
        'PUT :versionId/tiers',
        'POST :versionId/accounts',
        'PATCH :versionId/accounts/:stableId',
        'POST :versionId/accounts/:stableId/deactivate',
      ].sort()
    );
    // NO LIST ROUTE and NO REACTIVATION ROUTE: `listVersions` and `reactivateAccount` exist in
    // the service and stay unexposed, because §4.4's table has neither. An endpoint invented
    // onto the wire is the one thing a phase boundary cannot absorb silently.
    for (const route of asRows(FinancialChartController)) {
      expect(route).not.toMatch(/reactivate/i);
    }
  });

  it('answers 201 for the two creations and 200 for the deactivation — nothing else sets a code', () => {
    // The two creations mint a row. The deactivation does NOT: it flips a flag on an existing
    // row, so `POST`'s default 201 would be a lie about what happened.
    expect(httpCodeOf(FinancialChartVersionController, 'create')).toBe(201);
    expect(httpCodeOf(FinancialChartController, 'createAccount')).toBe(201);
    expect(httpCodeOf(FinancialChartController, 'deactivateAccount')).toBe(200);
    const pairs: Array<[ControllerClass, Route]> = [
      ...routesOf(FinancialChartVersionController).map(
        (route) => [FinancialChartVersionController, route] as [ControllerClass, Route]
      ),
      ...routesOf(FinancialChartController).map(
        (route) => [FinancialChartController, route] as [ControllerClass, Route]
      ),
    ];
    const withDefaultCode = pairs
      .filter(([, route]) => ['create', 'createAccount', 'deactivateAccount'].includes(route.name))
      .map(([, route]) => route.name);
    expect(withDefaultCode.sort()).toEqual(['create', 'createAccount', 'deactivateAccount'].sort());
    for (const [controller, route] of pairs) {
      if (withDefaultCode.includes(route.name)) continue;
      expect({ route: route.name, code: httpCodeOf(controller, route.name) }).toEqual({
        route: route.name,
        code: undefined,
      });
    }
  });

  it("asserts the FS-1 routes still exist at their unchanged paths, plus WP-03's approve", () => {
    // THE API CONTRACT ASSERTION of the plan’s §8. FS-2A is the only phase that adds routes to
    // the Financial tab, so the tab’s existing contract is pinned here: adding FS-2 must not
    // move, rename or drop one route FS-1 published. WP-03 step 5 then added exactly ONE more —
    // `approve`, the act `§P§17-C/E` made storable — and the pin grows by that row and no other.
    expect(basePathOf(FinancialSettingsController)).toBe('financial/settings');
    expect(asRows(FinancialSettingsController)).toEqual(
      [
        'GET sections',
        'GET current',
        'GET versions',
        'GET versions/:id',
        'POST entity-settings/versions',
        'PUT entity-settings/versions/:id',
        'POST fiscal-calendar/versions',
        'PUT fiscal-calendar/versions/:id',
        'POST versions/:id/validate',
        'POST versions/:id/approve',
        'POST versions/:id/publish',
        'POST versions/:id/archive',
      ].sort()
    );
  });

  it('never publishes a route named `configurations` — the endpoint that never existed', () => {
    // The review’s second finding was a documented endpoint that no code implemented. One
    // assertion is what prevents the repeat, on EVERY route the tab now carries.
    const paths = [
      ...routesOf(FinancialSettingsController),
      ...routesOf(FinancialChartVersionController),
      ...routesOf(FinancialChartController),
    ].map((route) => route.path);
    expect(paths.length).toBeGreaterThanOrEqual(19);
    expect(paths.filter((path) => path.includes('configurations'))).toEqual([]);
  });
});

describe('the chart routes — who may act', () => {
  const READ_UNION = [
    Permissions.FINANCIAL_SETTINGS_READ,
    Permissions.FINANCIAL_CHART_MANAGE,
    Permissions.FINANCIAL_SETTINGS_MANAGE,
  ];

  const allRoutes = (): Array<[ControllerClass, Route]> => [
    ...routesOf(FinancialChartVersionController).map(
      (route) => [FinancialChartVersionController, route] as [ControllerClass, Route]
    ),
    ...routesOf(FinancialChartController).map(
      (route) => [FinancialChartController, route] as [ControllerClass, Route]
    ),
  ];

  it('leaves NO route ungated — `RolesGuard` is global, so an ungated route is an open one', () => {
    for (const [controller, route] of allRoutes()) {
      expect({ route: route.name, roles: rolesOf(controller, route.name) }).not.toEqual({
        route: route.name,
        roles: [],
      });
      expect(rolesOf(controller, route.name).length).toBeGreaterThan(0);
    }
  });

  it('gates both VERSION routes on exactly `financial.settings.manage` — the lifecycle remit', () => {
    // §4.4.1: opening a version and replacing its payload are LIFECYCLE acts, so they carry the
    // remit that owns the lifecycle — not `chart.manage`. A chart-only editor therefore works
    // INSIDE a draft somebody with lifecycle rights opened, and can never publish it.
    for (const name of ['create', 'update']) {
      expect({ name, roles: rolesOf(FinancialChartVersionController, name) }).toEqual({
        name,
        roles: [Permissions.FINANCIAL_SETTINGS_MANAGE],
      });
    }
    // ...and one permission per route, because `.some(...)` means a second entry could only
    // WIDEN the gate.
    expect(rolesOf(FinancialChartVersionController, 'create')).toHaveLength(1);
    expect(rolesOf(FinancialChartVersionController, 'update')).toHaveLength(1);
  });

  it('gates every CONTENT write on exactly `financial.chart.manage` — the section remit', () => {
    for (const name of ['writeLadder', 'createAccount', 'updateAccount', 'deactivateAccount']) {
      expect({ name, roles: rolesOf(FinancialChartController, name) }).toEqual({
        name,
        roles: [Permissions.FINANCIAL_CHART_MANAGE],
      });
    }
  });

  it('opens the two READS to the three-remit union, and never narrows it', () => {
    // `RolesGuard` asks “does the caller hold ANY of these”, so a SHORTER list would lock out a
    // holder of the very remit the section advertises. The union is asserted EXACTLY, in order,
    // for both read routes.
    for (const name of ['get', 'validation']) {
      expect({ name, roles: rolesOf(FinancialChartController, name) }).toEqual({
        name,
        roles: READ_UNION,
      });
    }
    expect(READ_UNION).toContain(Permissions.FINANCIAL_SETTINGS_READ);
    // A check-request remit must never reach the chart: reading cheques is not configuring
    // books, and FS-1 drew that line for the whole settings surface.
    for (const permission of READ_UNION) {
      expect(permission.startsWith('financial.check.')).toBe(false);
    }
  });

  it('draws every gate from the Permissions constants rather than a literal', () => {
    // A hand-typed `'financial.chart.manag'` would still be metadata, still look gated, and
    // match no permission — failing closed but invisibly, as a 403 nobody can explain.
    const known = new Set<string>(Object.values(Permissions));
    for (const [controller, route] of allRoutes()) {
      for (const permission of rolesOf(controller, route.name)) {
        expect({ route: route.name, permission, known: known.has(permission) }).toEqual({
          route: route.name,
          permission,
          known: true,
        });
      }
    }
  });
});

describe('the chart routes — the chain around them', () => {
  it('declares the module and the module’s existing feature once, on each class', () => {
    // NO NEW ENTITLEMENT, the same statement FS-1 made: whether a tenant may hold Financial is
    // already answered by the module entitlement, and WHO inside it may configure the books is
    // RBAC. A `financial/chart` ModuleFeature row would be a second answer to the first
    // question and would break `test/seed-conformance.e2e-spec.ts`’s pinned feature list.
    for (const controller of [FinancialChartVersionController, FinancialChartController]) {
      expect(Reflect.getMetadata(MODULE_REQUIREMENT_KEY, controller)).toBe(FINANCIAL_MODULE_ID);
      expect(Reflect.getMetadata(FEATURE_REQUIREMENT_KEY, controller)).toEqual({
        moduleId: FINANCIAL_MODULE_ID,
        featureId: FINANCIAL_FEATURE.CHECK_REQUEST,
      });
    }
  });

  it('carries the whole guard chain, entitlement outside authentication', () => {
    for (const controller of [FinancialChartVersionController, FinancialChartController]) {
      const guards = (Reflect.getMetadata(GUARDS_METADATA, controller) ?? []) as unknown[];
      expect(guards).toContain(ModuleEntitlementGuard);
      expect(guards).toContain(JwtAuthGuard);
    }
    // ORDER, from the source: the entitlement is declared first and the authentication last, so
    // the platform decides “may this tenant hold Financial” before anyone is authenticated —
    // the chain FS-1 established, copied rather than re-designed.
    const source = codeOf('chart.controller.ts');
    expect(source.indexOf('@UseGuards(ModuleEntitlementGuard)')).toBeGreaterThan(-1);
    expect(source.indexOf('@UseGuards(ModuleEntitlementGuard)')).toBeLessThan(
      source.indexOf('@UseGuards(JwtAuthGuard)')
    );
    // Declared ONCE per class: two @Controller roots, two chains, five decorator lines each.
    expect(source.match(/@Controller\(/g) ?? []).toHaveLength(2);
  });
});

describe('the chart routes — the handler hands the right shape on', () => {
  const VERSION_ID = '11111111-1111-4111-8111-111111111111';
  const STABLE_ID = '22222222-2222-4222-8222-222222222222';

  let chart: Record<string, jest.Mock>;
  let versions: FinancialChartVersionController;
  let content: FinancialChartController;
  let request: RequestStub;

  beforeEach(async () => {
    chart = {
      createDraft: jest.fn().mockResolvedValue({}),
      updatePayload: jest.fn().mockResolvedValue({}),
      get: jest.fn().mockResolvedValue({}),
      structuralReport: jest.fn().mockResolvedValue({}),
      writeLadder: jest.fn().mockResolvedValue({}),
      addAccount: jest.fn().mockResolvedValue({}),
      updateAccount: jest.fn().mockResolvedValue({}),
      deactivateAccount: jest.fn().mockResolvedValue({}),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [FinancialChartVersionController, FinancialChartController],
      providers: [{ provide: FinancialChartService, useValue: chart }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(ModuleEntitlementGuard)
      .useValue({ canActivate: () => true })
      .compile();

    versions = moduleRef.get(FinancialChartVersionController);
    content = moduleRef.get(FinancialChartController);
    request = new RequestStub();
  });

  /**
   * The tenant context, set INSIDE each test and never in a `beforeEach`:
   * `RequestContextService.set` uses `AsyncLocalStorage.enterWith`, whose store belongs to the
   * frame that wrote it — a `beforeEach` frame is not the frame the handler runs in, so setting it
   * there would look correct and resolve nothing. `check-request.controller.spec.ts` sets it the
   * same way, for the same reason.
   */
  const tenantContext = () =>
    RequestContextService.set({
      requestId: 'req-chart-1',
      correlationId: 'corr-chart-1',
      startTime: Date.now(),
      tenantId: ACTOR.tenantId,
    });

  /** The actor every route must pass on: tenant and user from the CONTEXT, never from the wire. */
  const expectedActor = () =>
    expect.objectContaining({
      tenantId: ACTOR.tenantId,
      userId: ACTOR.userId,
      requestId: 'req-chart-1',
      correlationId: 'corr-chart-1',
      userAgent: 'jest',
    });

  const asRequest = () => request as unknown as ExpressRequest;

  it('resolves the ACTOR in every handler — no service call can receive a raw request', () => {
    const code = codeOf('chart.controller.ts');
    const handlerCount = (code.match(/async \w+\(/g) ?? []).length;
    expect(handlerCount).toBe(8);
    expect((code.match(/resolveFinancialActor\(req\)/g) ?? []).length).toBe(handlerCount);
    // ...and the actor is the ONLY source of the tenant: no route accepts one.
    expect(code).not.toMatch(/@RequiresTenant|req\.(query|params|body)\.tenantId/);
  });

  it('fails CLOSED when the request was not resolved to a tenant', async () => {
    RequestContextService.set({
      requestId: 'req-chart-2',
      correlationId: 'corr-chart-2',
      startTime: Date.now(),
      tenantId: null,
    });
    const body = new CreateFinancialChartVersionDto();
    body.title = 'کدینگ';
    body.tierCount = 3;
    await expect(versions.create(asRequest(), body)).rejects.toThrow(/tenant context|Forbidden/i);
    expect(chart.createDraft).not.toHaveBeenCalled();
  });

  it('opens a draft with the actor and the body, unchanged', async () => {
    tenantContext();
    const body = new CreateFinancialChartVersionDto();
    body.title = 'کدینگ حسابداری';
    body.tierCount = 3;
    // `''` is legal and must survive the boundary unchanged — it means “no separator”.
    body.separator = '';
    await versions.create(asRequest(), body);
    expect(chart.createDraft).toHaveBeenCalledWith(expectedActor(), body);
    expect(chart.createDraft.mock.calls[0][1].separator).toBe('');
  });

  it('replaces a payload with the actor, the PATH id and the body', async () => {
    tenantContext();
    const body = new UpdateFinancialChartPayloadDto();
    body.title = 'کدینگ';
    body.tierCount = 4;
    body.expectedUpdatedAt = '2026-01-01T00:00:00.000Z';
    await versions.update(asRequest(), VERSION_ID, body);
    expect(chart.updatePayload).toHaveBeenCalledWith(expectedActor(), VERSION_ID, body);
  });

  it('reads one version, and the report, with the actor and the PATH id', async () => {
    tenantContext();
    await content.get(asRequest(), VERSION_ID);
    expect(chart.get).toHaveBeenCalledWith(expectedActor(), VERSION_ID);
    await content.validation(asRequest(), VERSION_ID);
    expect(chart.structuralReport).toHaveBeenCalledWith(expectedActor(), VERSION_ID);
  });

  it('UNWRAPS the ladder: the service receives the ARRAY, not the `{ tiers }` body', async () => {
    tenantContext();
    const body = {
      tiers: [{ ordinal: 1, code: '1', title: 'دارایی', codeLength: 1 }],
    };
    await content.writeLadder(asRequest(), VERSION_ID, body);
    expect(chart.writeLadder).toHaveBeenCalledWith(expectedActor(), VERSION_ID, body.tiers);
    // The identity, not a copy: a wrapper leaked into the service call would change the
    // signature the service spec pins.
    expect(chart.writeLadder.mock.calls[0][2]).toBe(body.tiers);
  });

  it('places, edits and deactivates an account by IDENTITY', async () => {
    tenantContext();
    const created = { code: '1101', title: 'موجودی نقد و بانک' };
    await content.createAccount(asRequest(), VERSION_ID, created);
    expect(chart.addAccount).toHaveBeenCalledWith(expectedActor(), VERSION_ID, created);

    const patch = { title: 'موجودی نقد' };
    await content.updateAccount(asRequest(), VERSION_ID, STABLE_ID, patch);
    expect(chart.updateAccount).toHaveBeenCalledWith(expectedActor(), VERSION_ID, STABLE_ID, patch);

    await content.deactivateAccount(asRequest(), VERSION_ID, STABLE_ID);
    expect(chart.deactivateAccount).toHaveBeenCalledWith(expectedActor(), VERSION_ID, STABLE_ID);
  });

  it('pipes every PATH parameter through `ParseUUIDPipe` — a malformed id is a 400, not a query', () => {
    // `ParseUUIDPipe` runs at the boundary: seven path parameters exist across the eight
    // handlers (`updateAccount` and `deactivateAccount` each carry two), and every one is parsed.
    const code = codeOf('chart.controller.ts');
    expect((code.match(/new ParseUUIDPipe\(\)/g) ?? []).length).toBe(9);
  });
});

describe('the chart routes — the phase boundary', () => {
  const source = () => codeOf('chart.controller.ts');

  it('publishes NO lifecycle route: `validate`, `publish` and `archive` stay FS-1’s', () => {
    // §4.4.2’s dispatch is C4’s. A lifecycle route here would be a second certification path
    // outside the lifecycle, which is precisely what C3 must not build — so the assertion is on
    // both the PATH and the HANDLER NAME.
    for (const route of [
      ...routesOf(FinancialChartVersionController),
      ...routesOf(FinancialChartController),
    ]) {
      expect({ name: route.name, path: route.path }).toEqual(
        expect.objectContaining({
          name: expect.not.stringMatching(/validate|publish|archive|transition/i),
          path: expect.not.stringMatching(/validate|publish|archive|reactivate/i),
        })
      );
    }
  });

  it('maps the structural-report read to the NON-throwing report, never to the gate', () => {
    // A report that refuses is not a report: the screen that shows «خطاهای ساختاری» must render
    // a chart full of violations, including the pin blockers. `validateStructure` — the refusing
    // gate — exists in the service, is exercised by `chart.service.spec.ts`, and is deliberately
    // NOT published by any route.
    const code = source();
    // Comments are stripped by `codeOf`, so the header prose that NAMES the gate does not count.
    expect(code).not.toContain('validateStructure');
    expect(code).toMatch(/structuralReport\(resolveFinancialActor\(req\), versionId\)/);
  });

  it('reaches the database through NOTHING but the service', () => {
    // The controller's whole vocabulary is Nest, the auth decorators, the actor resolver, the
    // DTOs and the service. A repository handle here would put the act order on the wire.
    const code = source();
    expect(code).not.toMatch(/chart\.repository|PrismaClient|prisma\.|finance_db/);
    const imports = [...code.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1]);
    expect(imports.sort()).toEqual(
      [
        '@nestjs/common',
        'express',
        '../../../auth/guards/jwt-auth.guard',
        '../../../auth/decorators/roles.decorator',
        '../../../auth/rbac/constants/permissions',
        '../../../platform/entitlement/module-entitlement.guard',
        '../../../platform/entitlement/entitlement.contract',
        '../financial.constants',
        '../financial-actor',
        './chart.dto',
        './chart.service',
        './chart.service',
      ].sort()
    );
  });

  it('keeps FS-1’s lifecycle vocabulary off the chart’s wire', () => {
    // `status`, `versionNumber` and the effective dates belong to the transitions FS-1 owns. The
    // controller must not even mention them (the DTOs assert the same for the bodies).
    const code = source();
    expect(code).not.toMatch(/versionNumber|effectiveFrom|effectiveTo|supersededById|\bstatus\b/);
  });
});
describe('the settings catalogue, read by the chart phase', () => {
  it('flips the chart section to ACTIVE with the `CHART_OF_ACCOUNTS` scope', () => {
    // THE CATALOGUE SPECIFICATION OF THE PLAN’S §8 — “the two settings sections flip to `ACTIVE`” —
    // of which this is the chart half (the dimensions half is FS-2B’s). C3 is the phase that may
    // make the flip, because it is the phase that gives the section an EDITOR: a persisted route set
    // that writes real version, ladder and account rows.
    const section = findFinancialSettingsSection('chart-of-accounts');
    expect(section).toBeDefined();
    expect(section?.state).toBe('ACTIVE');
    expect(section?.scope).toBe('CHART_OF_ACCOUNTS');
    expect(section?.managePermission).toBe(Permissions.FINANCIAL_CHART_MANAGE);
  });

  it('states a readiness the ROUTES agree with, in both directions', () => {
    const section = findFinancialSettingsSection('chart-of-accounts');

    // (1) The section’s remit is the one the content routes carry: the catalogue and the boundary
    // cannot disagree about WHO edits the chart.
    for (const name of ['writeLadder', 'createAccount', 'updateAccount', 'deactivateAccount']) {
      expect(rolesOf(FinancialChartController, name)).toEqual([section?.managePermission]);
    }

    // (2) The scope is one FS-1’s lifecycle can address, which is what `ACTIVE` + a scope claims.
    expect([...FINANCIAL_CONFIGURATION_SCOPES]).toContain(section?.scope);

    // (3) WHAT `ACTIVE` DOES NOT CLAIM, asserted rather than promised in prose: the section is live
    // as an EDITOR, while its CERTIFICATION is C4’s (§4.4.2’s dispatch) and FS-2B’s (a payload to
    // pin to). No route here certifies, which is why the section’s summary renders the structural
    // REPORT — blockers included — instead of a “certified” badge.
    const paths = routesOf(FinancialChartController).map((route) => route.path);
    expect(paths.filter((path) => /validate|publish|archive/.test(path))).toEqual([]);
  });
});
