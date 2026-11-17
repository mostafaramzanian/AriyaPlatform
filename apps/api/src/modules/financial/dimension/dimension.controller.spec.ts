import { readFileSync } from 'fs';
import { join } from 'path';
import { ExecutionContext, ForbiddenException, RequestMethod } from '@nestjs/common';
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { Request as ExpressRequest } from 'express';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { RolesGuard } from '../../../auth/rbac/guards/roles.guard';
import { RequestContextService } from '../../../common/request-context.service';
import { PermissionSource } from '../../../platform/auth/permission-source.contract';
import { ModuleEntitlementGuard } from '../../../platform/entitlement/module-entitlement.guard';
import {
  FEATURE_REQUIREMENT_KEY,
  MODULE_REQUIREMENT_KEY,
} from '../../../platform/entitlement/entitlement.contract';
import { FINANCIAL_FEATURE, FINANCIAL_MODULE_ID } from '../financial.constants';
import { FinancialSettingsController } from '../settings/settings.controller';
import { FINANCIAL_SETTINGS_TAB_PERMISSIONS } from '../settings/settings-sections';
import { FinancialDimensionController } from './dimension.controller';
import {
  CreateFinancialDimensionVersionDto,
  UpdateFinancialDimensionPayloadDto,
} from './dimension.dto';
import { FinancialDimensionService } from './dimension.service';

/**
 * FS-2B / STAGE 4 — THE DIMENSION VERSION BOUNDARY STATEMENTS.
 *
 * WHY THESE ASSERTIONS EXIST, and the four failure modes they close:
 *
 *  1. THE ROUTE TABLE. §4.4 is a TABLE, so the test is a table: method + path for every route, discovered from
 *     the controller rather than re-typed. A route added, renamed or moved fails here — including the tempting
 *     `POST .../levels` or `POST .../versions/:id/publish`, neither of which §4.4 contains and neither of which
 *     this stage may publish (decisions D1/D5, and the C4 dispatch is FS-1's).
 *  2. THE GATES. `RolesGuard` is a global `APP_GUARD` and uses `.some(...)`, so a route added without
 *     `@Roles(...)` is reachable by anyone and a route given a second permission is WIDER than intended. Both
 *     directions are asserted, plus the rule that every gate string is a `Permissions` member, plus the split
 *     decision D2 states: the version PAIR carries the LIFECYCLE remit (`financial.settings.manage`) while the
 *     section's own `financial.dimensions.manage` is what the Settings Center advertises — and is therefore NOT
 *     a gate here.
 *  3. THE GUARD CHAIN, EXERCISED. Metadata is not authorization, so the REAL `RolesGuard` is run over the REAL
 *     decorators (`roles.guard.spec.ts`'s harness: a real `Reflector`, the permission port stubbed) for four
 *     callers — the lifecycle remit, the section remit, nothing at all, and no authenticated principal. The same
 *     guard instance then reads a version through `financial.dimensions.manage` alone, which is D2's read union
 *     proven on the route that serves it.
 *  4. THE ACTOR. Every handler resolves it, no handler accepts a tenant, `:id` is parsed as a UUID (so a
 *     malformed id is a 400 rather than a database round-trip), and each handler's DELEGATION is exercised —
 *     because the one thing a thin controller can get wrong is passing the wrong shape on.
 *
 * The orchestration lives in `dimension.service.spec.ts`, the SQL contract in `dimension.repository.spec.ts`,
 * the rules in `dimension.spec.ts` and the payload bounds in `dimension.dto.spec.ts`; none is re-asserted here.
 */

interface Route {
  name: string;
  method: RequestMethod;
  path: string;
}

type ControllerClass = new (...args: never[]) => unknown;

/** Every route handler on a controller, discovered rather than hard-coded. */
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

const DIMENSION_SOURCE = codeOf('dimension.controller.ts');
const HANDLERS = routesOf(FinancialDimensionController).map((route) => route.name);

describe('the dimension routes — §4.4’s pair, exactly', () => {
  const asRows = (controller: ControllerClass): string[] =>
    routesOf(controller)
      .map((route) => `${RequestMethod[route.method]} ${route.path}`)
      .sort();

  it('hangs the version pair under the settings surface, where FS-1’s other scope pairs live', () => {
    expect(basePathOf(FinancialDimensionController)).toBe(
      'financial/settings/analytical-dimensions'
    );
  });

  it('declares exactly the two version routes — and no third', () => {
    expect(asRows(FinancialDimensionController)).toEqual(
      ['POST versions', 'PUT versions/:id'].sort()
    );
    expect([...HANDLERS].sort()).toEqual(['create', 'update']);
    // NO ROUTE FOR LEVELS, VALUES OR RULES (D1/D5): the ladder travels inside the payload PUT, and the
    // matrix has no wire at all. A path segment other than `versions` would be a route the plan does not own.
    for (const route of routesOf(FinancialDimensionController)) {
      expect(route.path.replace('versions', '').replace('/:id', '')).toBe('');
    }
  });

  it('performs NO lifecycle transition — validate, publish and archive stay FS-1’s four routes', () => {
    for (const verb of ['validate', 'publish', 'archive', 'supersede', 'approve', 'activate']) {
      expect({
        verb,
        present: new RegExp(`['"\`][^'"\`]*${verb}`, 'i').test(DIMENSION_SOURCE),
      }).toEqual({
        verb,
        present: false,
      });
    }
    // ...and it does not re-implement the dispatch either: no status is written, read or decided here.
    expect(DIMENSION_SOURCE).not.toMatch(/status|versionNumber|effectiveFrom|effectiveTo/);
  });

  it('answers 201 for the creation and lets the update keep 200 — nothing else sets a code', () => {
    expect(httpCodeOf(FinancialDimensionController, 'create')).toBe(201);
    expect(httpCodeOf(FinancialDimensionController, 'update')).toBeUndefined();
    expect((DIMENSION_SOURCE.match(/@HttpCode\(/g) ?? []).length).toBe(1);
  });
});

describe('the dimension routes — the gates on them', () => {
  it('leaves NO route ungated — `RolesGuard` is global, so an ungated route is an open one', () => {
    const ungated = HANDLERS.filter(
      (name) => rolesOf(FinancialDimensionController, name).length === 0
    );
    expect(ungated).toEqual([]);
  });

  it('gates BOTH routes on exactly `financial.settings.manage` — the LIFECYCLE remit of §4.4.1', () => {
    for (const name of HANDLERS) {
      expect({ name, roles: rolesOf(FinancialDimensionController, name) }).toEqual({
        name,
        roles: [Permissions.FINANCIAL_SETTINGS_MANAGE],
      });
    }
  });

  it('does NOT gate a write route on the SECTION remit — D2 keeps the two remits apart on purpose', () => {
    // The section's own permission is what the Settings Center advertises for the editor surface. If it
    // also opened a version, the plan's two sentences would collapse into one and the split would be
    // decorative: a level-6 ceiling a section editor cannot publish is the whole point of the seam.
    for (const name of HANDLERS) {
      expect({
        name,
        sectionRemitIsAGate: rolesOf(FinancialDimensionController, name).includes(
          Permissions.FINANCIAL_DIMENSIONS_MANAGE
        ),
      }).toEqual({ name, sectionRemitIsAGate: false });
    }
    // ...while the READ union that serves the version really does carry it (D2), so the split is a
    // different OBLIGATION and not an omission.
    expect(FINANCIAL_SETTINGS_TAB_PERMISSIONS).toContain(Permissions.FINANCIAL_DIMENSIONS_MANAGE);
  });

  it('draws every gate from the Permissions constants rather than a literal', () => {
    // A hand-typed `'financial.dimensions.manag'` would still be metadata, still look gated, and match no
    // permission — failing closed but invisibly, as a 403 nobody can explain.
    const known = new Set<string>(Object.values(Permissions));
    for (const name of HANDLERS) {
      for (const permission of rolesOf(FinancialDimensionController, name)) {
        expect({ name, permission, known: known.has(permission) }).toEqual({
          name,
          permission,
          known: true,
        });
      }
    }
  });

  it('declares the module and the module’s EXISTING feature once, on the class — no new entitlement', () => {
    expect(Reflect.getMetadata(MODULE_REQUIREMENT_KEY, FinancialDimensionController)).toBe(
      FINANCIAL_MODULE_ID
    );
    expect(Reflect.getMetadata(FEATURE_REQUIREMENT_KEY, FinancialDimensionController)).toEqual({
      moduleId: FINANCIAL_MODULE_ID,
      featureId: FINANCIAL_FEATURE.CHECK_REQUEST,
    });
  });

  it('carries the whole guard chain, entitlement outside authentication', () => {
    const guards = (Reflect.getMetadata(GUARDS_METADATA, FinancialDimensionController) ??
      []) as unknown[];
    expect(guards).toContain(ModuleEntitlementGuard);
    expect(guards).toContain(JwtAuthGuard);
    // ORDER, from the source: the entitlement is declared first and the authentication last, so the
    // platform decides “may this tenant hold Financial” before anyone is authenticated.
    expect(DIMENSION_SOURCE.indexOf('@UseGuards(ModuleEntitlementGuard)')).toBeGreaterThan(-1);
    expect(DIMENSION_SOURCE.indexOf('@UseGuards(ModuleEntitlementGuard)')).toBeLessThan(
      DIMENSION_SOURCE.indexOf('@UseGuards(JwtAuthGuard)')
    );
  });
});

/** A context whose handler is the REAL prototype method, so the REAL `@Roles()` metadata is read. */
function contextFor(controller: ControllerClass, handler: string, user: unknown): ExecutionContext {
  const proto = controller.prototype as unknown as Record<string, unknown>;
  return {
    getHandler: () => proto[handler],
    getClass: () => controller,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

/** The REAL guard over the REAL decorators, with only the permission port stubbed. */
function realGuard(permissions: string[]) {
  const source = { getEffectivePermissions: jest.fn().mockResolvedValue(permissions) };
  return {
    guard: new RolesGuard(new Reflector(), source as unknown as PermissionSource),
    source,
  };
}

describe('the dimension routes — the REAL RolesGuard, over the REAL decorators', () => {
  const USER = { sub: 'user-dim-1' };

  it('lets the LIFECYCLE remit through both write routes', async () => {
    const { guard, source } = realGuard([Permissions.FINANCIAL_SETTINGS_MANAGE]);
    for (const name of HANDLERS) {
      await expect(
        guard.canActivate(contextFor(FinancialDimensionController, name, USER))
      ).resolves.toBe(true);
    }
    expect(source.getEffectivePermissions).toHaveBeenCalledWith(USER.sub, null);
  });

  it('refuses the SECTION remit on both write routes — a read remit is not a write remit', async () => {
    const { guard } = realGuard([Permissions.FINANCIAL_DIMENSIONS_MANAGE]);
    for (const name of HANDLERS) {
      await expect(
        guard.canActivate(contextFor(FinancialDimensionController, name, USER))
      ).rejects.toThrow(ForbiddenException);
    }
  });

  it('refuses a caller with NO permissions, and a caller with an unrelated one', async () => {
    const none = realGuard([]);
    await expect(
      none.guard.canActivate(contextFor(FinancialDimensionController, 'create', USER))
    ).rejects.toThrow(ForbiddenException);

    const unrelated = realGuard([Permissions.FINANCIAL_ACCOUNTING_RULES_MANAGE]);
    await expect(
      unrelated.guard.canActivate(contextFor(FinancialDimensionController, 'update', USER))
    ).rejects.toThrow(ForbiddenException);
  });

  it('fails CLOSED when there is no authenticated principal, without asking the port', async () => {
    const { guard, source } = realGuard([Permissions.FINANCIAL_SETTINGS_MANAGE]);
    for (const user of [undefined, null, {}]) {
      await expect(
        guard.canActivate(contextFor(FinancialDimensionController, 'create', user))
      ).rejects.toThrow(ForbiddenException);
    }
    expect(source.getEffectivePermissions).not.toHaveBeenCalled();
  });

  it('reads a version through `financial.dimensions.manage` ALONE — D2’s read union, on the route that serves it', async () => {
    const { guard } = realGuard([Permissions.FINANCIAL_DIMENSIONS_MANAGE]);
    for (const name of ['sections', 'current', 'list', 'get']) {
      await expect(
        guard.canActivate(contextFor(FinancialSettingsController, name, USER))
      ).resolves.toBe(true);
    }
  });

  it('refuses a caller with no permissions at all on the version read — the union widens nothing else', async () => {
    const { guard } = realGuard([]);
    await expect(
      guard.canActivate(contextFor(FinancialSettingsController, 'get', USER))
    ).rejects.toThrow(ForbiddenException);
  });
});

/** A tenant-scoped request stub: the actor comes from the request context, never from headers. */
class RequestStub {
  headers: Record<string, string> = { 'user-agent': 'jest' };
  user = { sub: 'user-dim-1' };
  ip = '127.0.0.1';
}

const ACTOR = { tenantId: 'tenant-dim', userId: 'user-dim-1' };

describe('the dimension routes — the actor, the id, and what reaches the service', () => {
  const VERSION_ID = '11111111-1111-4111-8111-111111111111';

  let dimension: Record<string, jest.Mock>;
  let controller: FinancialDimensionController;
  let request: RequestStub;

  beforeEach(async () => {
    dimension = {
      createDraft: jest.fn().mockResolvedValue({}),
      updatePayload: jest.fn().mockResolvedValue({}),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [FinancialDimensionController],
      providers: [{ provide: FinancialDimensionService, useValue: dimension }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(ModuleEntitlementGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = moduleRef.get(FinancialDimensionController);
    request = new RequestStub();
  });

  /**
   * The tenant context, set INSIDE each test and never in a `beforeEach`: `RequestContextService.set` uses
   * `AsyncLocalStorage.enterWith`, whose store belongs to the frame that wrote it — a `beforeEach` frame is not
   * the frame the handler runs in. `chart.controller.spec.ts` sets it the same way, for the same reason.
   */
  const tenantContext = () =>
    RequestContextService.set({
      requestId: 'req-dim-1',
      correlationId: 'corr-dim-1',
      startTime: Date.now(),
      tenantId: ACTOR.tenantId,
    });

  /** The actor every route must pass on: tenant and user from the CONTEXT, never from the wire. */
  const expectedActor = () =>
    expect.objectContaining({
      tenantId: ACTOR.tenantId,
      userId: ACTOR.userId,
      requestId: 'req-dim-1',
      correlationId: 'corr-dim-1',
      userAgent: 'jest',
    });

  const asRequest = () => request as unknown as ExpressRequest;

  it('resolves the ACTOR in every handler — no service call can receive a raw request', () => {
    expect(HANDLERS).toHaveLength(2);
    const resolutions = DIMENSION_SOURCE.match(/resolveFinancialActor\(req\)/g) ?? [];
    expect(resolutions.length).toBe(HANDLERS.length);
    // ...and the actor is the ONLY source of the tenant: no route accepts one, and none reads it off the wire.
    expect(DIMENSION_SOURCE).not.toMatch(/@RequiresTenant|req\.(query|params|body)\.tenantId/);
  });

  it('parses `:id` as a UUID — a malformed id is a 400, not a database round-trip', () => {
    expect(DIMENSION_SOURCE).toContain("@Param('id', new ParseUUIDPipe())");
  });

  it('holds NO database handle: no Prisma, no repository, no domain rule in the transport layer', () => {
    expect(DIMENSION_SOURCE).not.toMatch(/\b(Prisma|prisma)\b/);
    expect(DIMENSION_SOURCE).not.toMatch(/Repository/);
    for (const token of [
      'checkLadder',
      'checkHierarchy',
      'assertDimensionPayload',
      'FINANCIAL_DIMENSION_ERROR',
    ]) {
      expect({ token, present: DIMENSION_SOURCE.includes(token) }).toEqual({
        token,
        present: false,
      });
    }
  });

  it('fails CLOSED when the request was not resolved to a tenant', async () => {
    RequestContextService.set({
      requestId: 'req-dim-2',
      correlationId: 'corr-dim-2',
      startTime: Date.now(),
      tenantId: null,
    });
    const body = new CreateFinancialDimensionVersionDto();
    body.levelCeiling = 2;
    await expect(controller.create(asRequest(), body)).rejects.toThrow(/tenant context|Forbidden/i);
    expect(dimension.createDraft).not.toHaveBeenCalled();
  });

  it('opens a draft with the actor and the body, unchanged, under the `{ version }` envelope', async () => {
    tenantContext();
    const created = {
      version: { id: VERSION_ID },
      payload: { levelCeiling: 0, notes: null, levels: [] },
    };
    dimension.createDraft.mockResolvedValue(created);

    const body = new CreateFinancialDimensionVersionDto();
    body.levelCeiling = 0;

    await expect(controller.create(asRequest(), body)).resolves.toEqual({ version: created });
    expect(dimension.createDraft).toHaveBeenCalledWith(expectedActor(), body);
    // The identity, not a copy: a wrapper leaked into the service call would change the signature the
    // service spec pins.
    expect(dimension.createDraft.mock.calls[0][1]).toBe(body);
  });

  it('replaces a payload with the actor, the PATH id and the body, under the same envelope', async () => {
    tenantContext();
    const replaced = {
      version: { id: VERSION_ID },
      payload: { levelCeiling: 6, notes: null, levels: [] },
    };
    dimension.updatePayload.mockResolvedValue(replaced);

    const body = new UpdateFinancialDimensionPayloadDto();
    body.levelCeiling = 6;
    body.expectedUpdatedAt = '2026-11-12T00:00:00.000Z';

    await expect(controller.update(asRequest(), VERSION_ID, body)).resolves.toEqual({
      version: replaced,
    });
    expect(dimension.updatePayload).toHaveBeenCalledWith(expectedActor(), VERSION_ID, body);
  });
});
