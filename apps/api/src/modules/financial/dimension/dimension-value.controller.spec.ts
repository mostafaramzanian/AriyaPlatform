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
import { FinancialDimensionValueController } from './dimension-value.controller';
import { FinancialDimensionValueService } from './dimension-value.service';

/**
 * PHASE 8C / WP-15 — THE DIMENSION-VALUE BOUNDARY STATEMENTS.
 *
 * WHY THIS FILE EXISTS AT ALL: `financial-isolation.spec.ts` failed its on-disk controller
 * list because this controller arrived in the module (Phase 8C) with no entry anywhere — no
 * manifest, and no spec of its own. The guard was right to fire; the repair is this review,
 * not a bigger number. Everything below is re-read from the REAL decorators and run through
 * the REAL `RolesGuard`, the harness `dimension.controller.spec.ts` established.
 *
 * WHAT IT PINS, and the failure each pin closes:
 *
 *  1. THE ROUTE TABLE. Values are OPERATIONAL data hanging off a permanent level identity
 *     (ADR-0009 D1), so the surface is CRUD over a value plus an activate/deactivate route —
 *     not a version lifecycle. A `publish` or `archive` path here would be a second lifecycle
 *     owner, so their absence is asserted rather than assumed.
 *  2. THE GATES. Reads are the union D2 gives the settings tab (`financial.settings.read` and
 *     `financial.dimensions.manage`); writes are `financial.dimensions.manage` ALONE. A write
 *     route that also accepted the read remit would let a settings reader mutate operational
 *     master data — the widening `RolesGuard`'s `.some(...)` makes possible and silent.
 *  3. THE GUARD CHAIN, EXERCISED. Metadata is not authorization: the real guard runs over the
 *     real decorators for four callers (read remit, manage remit, nothing, no principal).
 *  4. THE ACTOR. Every handler resolves it from the request context; no route accepts a
 *     tenant, a book or an owner id from the wire, and both path ids are UUID-parsed, so a
 *     cross-tenant id is a not-found in the service rather than a 500 in the database.
 *
 * The rules live in `dimension-value.service.ts` and are that file's contract; this spec
 * asserts only what the transport promises.
 */

interface Route {
  name: string;
  method: RequestMethod;
  path: string;
}

type ControllerClass = new (...args: never[]) => unknown;

/** Every route handler, discovered rather than hard-coded. */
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

const rolesOf = (name: string): string[] =>
  (Reflect.getMetadata(
    'roles',
    (FinancialDimensionValueController.prototype as unknown as Record<string, object>)[name]
  ) ?? []) as string[];

/** A file's CODE: comments removed — the header prose NAMES tokens a scan must not count. */
const SOURCE = readFileSync(join(__dirname, 'dimension-value.controller.ts'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

const HANDLERS = routesOf(FinancialDimensionValueController).map((route) => route.name);
const asRows = (): string[] =>
  routesOf(FinancialDimensionValueController)
    .map((route) => `${RequestMethod[route.method]} ${route.path === '/' ? '' : route.path}`.trim())
    .sort();
describe('the dimension-value routes — operational values, not a lifecycle', () => {
  it('mounts under the values URL space, next to the versioned dimension scope', () => {
    expect(Reflect.getMetadata(PATH_METADATA, FinancialDimensionValueController)).toBe(
      'financial/dimension-values'
    );
  });

  it('declares exactly the five value routes — list, read, create, update, activate', () => {
    expect(asRows()).toEqual(
      ['GET', 'GET :id', 'POST level/:levelIdentityId', 'PATCH :id', 'POST :id/active'].sort()
    );
    expect([...HANDLERS].sort()).toEqual(['create', 'get', 'list', 'setActive', 'update']);
  });

  it('performs NO version lifecycle transition — validate, approve, publish, archive are absent', () => {
    for (const verb of ['validate', 'approve', 'publish', 'archive', 'supersede']) {
      expect({
        verb,
        present: new RegExp(`['"\`][^'"\`]*${verb}`, 'i').test(SOURCE),
      }).toEqual({ verb, present: false });
    }
    // ...and it decides no status: the versioned aggregate's columns stay FS-1/FS-2B's.
    expect(SOURCE).not.toMatch(/versionNumber|effectiveFrom|effectiveTo/);
  });

  it('answers 201 for the creation and lets every other route keep 200', () => {
    const proto = FinancialDimensionValueController.prototype as unknown as Record<string, object>;
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto['create'])).toBe(201);
    expect((SOURCE.match(/@HttpCode\(/g) ?? []).length).toBe(1);
  });
});

describe('the dimension-value routes — the gates on them', () => {
  it('leaves NO route ungated — `RolesGuard` is global, so an ungated route is an open one', () => {
    expect(HANDLERS.filter((name) => rolesOf(name).length === 0)).toEqual([]);
  });

  it('gates the reads on the settings-tab union D2 defines, in that order', () => {
    for (const name of ['list', 'get']) {
      expect({ name, roles: rolesOf(name) }).toEqual({
        name,
        roles: [Permissions.FINANCIAL_SETTINGS_READ, Permissions.FINANCIAL_DIMENSIONS_MANAGE],
      });
    }
  });

  it('gates EVERY write on `financial.dimensions.manage` ALONE — a read remit is not a write remit', () => {
    for (const name of ['create', 'update', 'setActive']) {
      expect({ name, roles: rolesOf(name) }).toEqual({
        name,
        roles: [Permissions.FINANCIAL_DIMENSIONS_MANAGE],
      });
    }
  });

  it('draws every gate from the Permissions constants rather than a literal', () => {
    // A hand-typed `'financial.dimensions.manag'` would still be metadata, still look gated,
    // and match no permission — failing closed but invisibly, as a 403 nobody can explain.
    const known = new Set<string>(Object.values(Permissions));
    for (const name of HANDLERS) {
      for (const permission of rolesOf(name)) {
        expect({ name, permission, known: known.has(permission) }).toEqual({
          name,
          permission,
          known: true,
        });
      }
    }
  });

  it('declares the module and its EXISTING feature once, on the class — no new entitlement', () => {
    expect(Reflect.getMetadata(MODULE_REQUIREMENT_KEY, FinancialDimensionValueController)).toBe(
      FINANCIAL_MODULE_ID
    );
    expect(
      Reflect.getMetadata(FEATURE_REQUIREMENT_KEY, FinancialDimensionValueController)
    ).toEqual({ moduleId: FINANCIAL_MODULE_ID, featureId: FINANCIAL_FEATURE.CHECK_REQUEST });
  });

  it('carries the whole guard chain, entitlement outside authentication', () => {
    const guards = (Reflect.getMetadata(GUARDS_METADATA, FinancialDimensionValueController) ??
      []) as unknown[];
    expect(guards).toContain(ModuleEntitlementGuard);
    expect(guards).toContain(JwtAuthGuard);
    // ORDER, from the source: the platform decides "may this tenant hold Financial" before
    // anyone is authenticated.
    expect(SOURCE.indexOf('@UseGuards(ModuleEntitlementGuard)')).toBeGreaterThan(-1);
    expect(SOURCE.indexOf('@UseGuards(ModuleEntitlementGuard)')).toBeLessThan(
      SOURCE.indexOf('@UseGuards(JwtAuthGuard)')
    );
  });
});

/** A context whose handler is the REAL prototype method, so the REAL `@Roles()` metadata is read. */
function contextFor(handler: string, user: unknown): ExecutionContext {
  const proto = FinancialDimensionValueController.prototype as unknown as Record<string, unknown>;
  return {
    getHandler: () => proto[handler],
    getClass: () => FinancialDimensionValueController,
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

describe('the dimension-value routes — the REAL RolesGuard, over the REAL decorators', () => {
  const USER = { sub: 'user-dim-value-1' };

  it('lets a settings READER read, and refuses that reader EVERY write', async () => {
    const { guard } = realGuard([Permissions.FINANCIAL_SETTINGS_READ]);
    for (const name of ['list', 'get']) {
      await expect(guard.canActivate(contextFor(name, USER))).resolves.toBe(true);
    }
    for (const name of ['create', 'update', 'setActive']) {
      await expect(guard.canActivate(contextFor(name, USER))).rejects.toThrow(ForbiddenException);
    }
  });

  it('lets the SECTION remit read AND write — it is the editor remit for operational values', async () => {
    const { guard, source } = realGuard([Permissions.FINANCIAL_DIMENSIONS_MANAGE]);
    for (const name of HANDLERS) {
      await expect(guard.canActivate(contextFor(name, USER))).resolves.toBe(true);
    }
    expect(source.getEffectivePermissions).toHaveBeenCalledWith(USER.sub, null);
  });

  it('refuses a caller with NO permissions, and one holding only an unrelated remit', async () => {
    await expect(realGuard([]).guard.canActivate(contextFor('list', USER))).rejects.toThrow(
      ForbiddenException
    );
    await expect(
      realGuard([Permissions.FINANCIAL_CHECK_MANAGE]).guard.canActivate(contextFor('create', USER))
    ).rejects.toThrow(ForbiddenException);
  });

  it('fails CLOSED when there is no authenticated principal, without asking the port', async () => {
    const { guard, source } = realGuard([Permissions.FINANCIAL_DIMENSIONS_MANAGE]);
    for (const user of [undefined, null, {}]) {
      await expect(guard.canActivate(contextFor('create', user))).rejects.toThrow(
        ForbiddenException
      );
    }
    expect(source.getEffectivePermissions).not.toHaveBeenCalled();
  });
});

/** A tenant-scoped request stub: the actor comes from the request context, never from headers. */
class RequestStub {
  headers: Record<string, string> = { 'user-agent': 'jest' };
  user = { sub: 'user-dim-value-1' };
  ip = '127.0.0.1';
}

const ACTOR = { tenantId: 'tenant-dim-value', userId: 'user-dim-value-1' };
const VALUE_ID = '22222222-2222-4222-8222-222222222222';
const LEVEL_ID = '33333333-3333-4333-8333-333333333333';

const VIEW = {
  id: VALUE_ID,
  levelIdentityId: LEVEL_ID,
  code: 'CC-100',
  title: 'Operations',
  parentValueId: null,
  isActive: true,
  externalRef: null,
  createdAt: '2026-11-17T00:00:00.000Z',
  updatedAt: '2026-11-17T00:00:00.000Z',
};

describe('the dimension-value routes — the actor, the ids, and what reaches the service', () => {
  let values: Record<string, jest.Mock>;
  let controller: FinancialDimensionValueController;
  let request: RequestStub;

  beforeEach(async () => {
    values = {
      list: jest.fn().mockResolvedValue({ items: [VIEW], total: 1, page: 1, pageSize: 20 }),
      get: jest.fn().mockResolvedValue(VIEW),
      create: jest.fn().mockResolvedValue(VIEW),
      update: jest.fn().mockResolvedValue(VIEW),
      setActive: jest.fn().mockResolvedValue({ ...VIEW, isActive: false }),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [FinancialDimensionValueController],
      providers: [{ provide: FinancialDimensionValueService, useValue: values }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(ModuleEntitlementGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = moduleRef.get(FinancialDimensionValueController);
    request = new RequestStub();
  });

  /** Set INSIDE each test: `enterWith`'s store belongs to the frame that wrote it. */
  const tenantContext = () =>
    RequestContextService.set({
      requestId: 'req-dim-value-1',
      correlationId: 'corr-dim-value-1',
      startTime: Date.now(),
      tenantId: ACTOR.tenantId,
    });

  const expectedActor = () =>
    expect.objectContaining({
      tenantId: ACTOR.tenantId,
      userId: ACTOR.userId,
      requestId: 'req-dim-value-1',
      correlationId: 'corr-dim-value-1',
      userAgent: 'jest',
    });

  const asRequest = () => request as unknown as ExpressRequest;

  it('resolves the ACTOR in every handler — no service call can receive a raw request', () => {
    expect(HANDLERS).toHaveLength(5);
    expect((SOURCE.match(/resolveFinancialActor\(req\)/g) ?? []).length).toBe(HANDLERS.length);
    // ...and the actor is the ONLY source of the tenant: no route accepts one off the wire.
    expect(SOURCE).not.toMatch(/@RequiresTenant|req\.(query|params|body)\.tenantId/);
  });

  it('parses BOTH path ids as UUIDs — a malformed id is a 400, not a database round-trip', () => {
    expect(SOURCE).toContain("@Param('id', new ParseUUIDPipe())");
    expect(SOURCE).toContain("@Param('levelIdentityId', new ParseUUIDPipe())");
  });

  it('holds NO database handle: no Prisma, no repository, no rule in the transport layer', () => {
    expect(SOURCE).not.toMatch(/\b(Prisma|prisma)\b/);
    expect(SOURCE).not.toMatch(/Repository/);
    for (const token of ['FINANCIAL_DIMENSION_VALUE_ERROR', 'governingLevel', 'assertParent']) {
      expect({ token, present: SOURCE.includes(token) }).toEqual({ token, present: false });
    }
  });

  it('fails CLOSED when the request was not resolved to a tenant', async () => {
    RequestContextService.set({
      requestId: 'req-dim-value-2',
      correlationId: 'corr-dim-value-2',
      startTime: Date.now(),
      tenantId: null,
    });
    await expect(
      controller.create(asRequest(), LEVEL_ID, { code: 'CC-1', title: 'X' })
    ).rejects.toThrow(/tenant context|Forbidden/i);
    expect(values.create).not.toHaveBeenCalled();
  });

  it('lists with the actor, the optional level filter and the pagination DEFAULTS', async () => {
    tenantContext();
    await expect(controller.list(asRequest(), {})).resolves.toEqual({
      items: [VIEW],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    expect(values.list).toHaveBeenCalledWith(expectedActor(), undefined, 1, 20, false);
  });

  it('passes the level filter and `includeInactive` through exactly as the query spells them', async () => {
    tenantContext();
    await controller.list(asRequest(), {
      levelIdentityId: LEVEL_ID,
      page: 2,
      pageSize: 50,
      includeInactive: 'true',
    });
    expect(values.list).toHaveBeenCalledWith(expectedActor(), LEVEL_ID, 2, 50, true);
  });

  it('reads one value under the `{ value }` envelope, scoped by the actor', async () => {
    tenantContext();
    await expect(controller.get(asRequest(), VALUE_ID)).resolves.toEqual({ value: VIEW });
    expect(values.get).toHaveBeenCalledWith(expectedActor(), VALUE_ID);
  });

  it('creates under the LEVEL identity from the PATH, not from the body', async () => {
    tenantContext();
    const body = { code: 'CC-200', title: 'Field Ops' };
    await expect(controller.create(asRequest(), LEVEL_ID, body)).resolves.toEqual({ value: VIEW });
    expect(values.create).toHaveBeenCalledWith(expectedActor(), LEVEL_ID, body);
    // The identity, not a copy: a wrapper leaked into the service call would change the
    // signature the service's own reader pins.
    expect(values.create.mock.calls[0][2]).toBe(body);
  });

  it('updates and activates with the path id and the actor — never a client-supplied tenant', async () => {
    tenantContext();
    const patch = { title: 'Renamed' };
    await expect(controller.update(asRequest(), VALUE_ID, patch)).resolves.toEqual({ value: VIEW });
    expect(values.update).toHaveBeenCalledWith(expectedActor(), VALUE_ID, patch);

    tenantContext();
    await expect(controller.setActive(asRequest(), VALUE_ID, { active: false })).resolves.toEqual({
      value: { ...VIEW, isActive: false },
    });
    expect(values.setActive).toHaveBeenCalledWith(expectedActor(), VALUE_ID, false);
  });
});