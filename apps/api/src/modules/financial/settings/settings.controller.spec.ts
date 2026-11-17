import { readFileSync } from 'fs';
import { join } from 'path';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import {
  FEATURE_REQUIREMENT_KEY,
  MODULE_REQUIREMENT_KEY,
} from '../../../platform/entitlement/entitlement.contract';
import { FINANCIAL_FEATURE, FINANCIAL_MODULE_ID } from '../financial.constants';
import { FinancialSettingsController } from './settings.controller';
import { FINANCIAL_SETTINGS_TAB_PERMISSIONS } from './settings-sections';

/**
 * FS-1 — FINANCIAL SETTINGS: the boundary statements on the configuration routes.
 *
 * CHECKED HERE, deliberately: (1) no route is ungated — `RolesGuard` is a global APP_GUARD, so
 * what can break silently is a route added without `@Roles(...)`; (2) the READ routes carry the
 * eight-remit union and the WRITE routes carry exactly `financial.settings.manage`, because
 * `.some(...)` means a longer list WIDENS a gate and never narrows it; (3) the entitlement
 * declaration comes from the constants, once, on the class; (4) every handler resolves the
 * ACTOR — no service call can receive a raw request.
 *
 * The lifecycle orchestration lives in `settings.service.spec.ts` and the payload rules in
 * `settings.spec.ts`; neither is re-asserted here.
 */
describe('FinancialSettingsController', () => {
  const proto = FinancialSettingsController.prototype as unknown as Record<string, object>;

  /** Every route handler on the controller, discovered rather than hard-coded. */
  const handlers = (): string[] =>
    Object.getOwnPropertyNames(FinancialSettingsController.prototype).filter(
      (name) => name !== 'constructor' && Reflect.hasMetadata(METHOD_METADATA, proto[name])
    );

  const rolesOf = (handler: string): string[] | undefined =>
    Reflect.getMetadata('roles', proto[handler]);

  const WRITE_HANDLERS = [
    'createEntitySettings',
    'updateEntitySettings',
    'createFiscalCalendar',
    'updateFiscalCalendar',
    'validate',
    'approve',
    'publish',
    'archive',
  ];

  const READ_HANDLERS = ['sections', 'current', 'list', 'get'];

  it('declares exactly the twelve routes of the configuration surface', () => {
    expect(handlers().sort()).toEqual([...WRITE_HANDLERS, ...READ_HANDLERS].sort());
  });

  it('leaves NO route ungated', () => {
    const ungated = handlers().filter((name) => {
      const roles = rolesOf(name);
      return !Array.isArray(roles) || roles.length === 0;
    });
    expect(ungated).toEqual([]);
  });

  it('gates every WRITE route on exactly `financial.settings.manage`', () => {
    for (const name of WRITE_HANDLERS) {
      expect({ name, roles: rolesOf(name) }).toEqual({
        name,
        roles: [Permissions.FINANCIAL_SETTINGS_MANAGE],
      });
    }
  });

  it('opens every READ route to the eight-remit union and to nothing narrower', () => {
    for (const name of READ_HANDLERS) {
      const roles = rolesOf(name) ?? [];
      for (const permission of FINANCIAL_SETTINGS_TAB_PERMISSIONS) {
        expect({ name, permission, present: roles.includes(permission) }).toEqual({
          name,
          permission,
          present: true,
        });
      }
    }
  });

  it('draws every gate from the Permissions constants rather than a literal', () => {
    // A hand-typed `'financial.settings.manag'` would still be metadata, still look gated, and
    // match no permission — failing closed but invisibly, as a 403 nobody can explain.
    const known = new Set<string>(Object.values(Permissions));
    for (const name of handlers()) {
      for (const permission of rolesOf(name) ?? []) {
        expect({ name, permission, known: known.has(permission) }).toEqual({
          name,
          permission,
          known: true,
        });
      }
    }
  });

  it('declares the module and the module’s existing feature once, on the class', () => {
    // NO NEW ENTITLEMENT: the feature id is the one the Financial module already declares, which
    // is why this route group adds no ModuleFeature row and leaves the seed-conformance list
    // untouched.
    expect(Reflect.getMetadata(MODULE_REQUIREMENT_KEY, FinancialSettingsController)).toBe(
      FINANCIAL_MODULE_ID
    );
    expect(Reflect.getMetadata(FEATURE_REQUIREMENT_KEY, FinancialSettingsController)).toEqual({
      moduleId: FINANCIAL_MODULE_ID,
      featureId: FINANCIAL_FEATURE.CHECK_REQUEST,
    });
  });

  it('resolves the ACTOR in every handler — no service call receives a raw request', () => {
    const source = readFileSync(join(__dirname, 'settings.controller.ts'), 'utf8');
    const resolutions = source.match(/resolveFinancialActor\(req\)/g) ?? [];
    expect(resolutions.length).toBe(handlers().length);
    // ...and the actor is the ONLY source of the tenant: no route accepts one.
    expect(source).not.toMatch(/@RequiresTenant|req\.query\.tenantId|req\.params\.tenantId/);
  });
});