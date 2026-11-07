import { Logger } from '@nestjs/common';
import { Permissions } from '../../auth/rbac/constants/permissions';
import type { PermissionService } from '../../auth/rbac/services/permission.service';
import type { EntitlementPort } from '../../platform/entitlement/entitlement.contract';
import { IntentAvailabilityService } from './intent-availability.service';
import { INTENT_CATALOGUE } from './intent-catalogue';
import type { IntentDefinition } from './intent.types';

/**
 * PHASE SEARCH-ENTITLEMENT: the availability stage of INTENT DISCOVERY, pinned.
 *
 * WHY THIS FILE EXISTS AT ALL, GIVEN THE BEHAVIOUR IS NOT NEW. The record-search half of Global
 * Search had NO entitlement gate and gained one in this phase; the INTENT half already had the
 * same two-stage gate. A capability that is correct and UNPINNED is one refactor away from being
 * incorrect, and this phase asks specifically that leave-related intents be suppressed for an
 * unprovisioned tenancy — so the behaviour that already satisfies that requirement is asserted
 * here rather than assumed, twice over:
 *
 *   1. the CATALOGUE's leave entries DECLARE `hr` + `leave` (asserted against the real table), so
 *      the stage has a requirement to ask about; and
 *   2. the SERVICE refuses a suggestion whose feature the tenancy does not hold, whose module is
 *      not enabled, whose permission the actor lacks, and whose registry call throws.
 *
 * The two ports are DOUBLES — the stage's whole job is to ask them and turn the answers into a
 * boolean — but the catalogue is the REAL table, so a dropped `featureId` on an entry fails here.
 */
describe('IntentAvailabilityService', () => {
  const leaveIntent: IntentDefinition = {
    id: 'hr.leave.create',
    domain: 'hr',
    moduleId: 'hr',
    featureId: 'leave',
    permission: Permissions.HR_LEAVE_READ_SELF,
    route: '/home/hr/leave',
    label: 'ثبت درخواست مرخصی',
    description: 'ثبت درخواست مرخصی از همین صفحه.',
    reason: 'درخواست مرخصی از همین صفحه ثبت میشود.',
    utterances: ['ثبت درخواست مرخصی'],
    terms: ['مرخصی'],
    priority: 10,
  };

  /** A capability with NO module — a personal surface: authentication is the only gate. */
  const directoryIntent: IntentDefinition = {
    ...leaveIntent,
    id: 'core.directory.search',
    domain: 'core',
    moduleId: undefined,
    featureId: undefined,
    permission: null,
  };

  let permissions: { userHasPermission: jest.Mock };
  let entitlement: { decide: jest.Mock };
  let service: IntentAvailabilityService;

  beforeEach(() => {
    permissions = { userHasPermission: jest.fn().mockResolvedValue(true) };
    entitlement = { decide: jest.fn().mockResolvedValue({ ok: true }) };

    service = new IntentAvailabilityService(
      permissions as unknown as PermissionService,
      entitlement as unknown as EntitlementPort
    );

    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());
  describe('the catalogue declares what the stage asks about', () => {
    it('every HR leave intent names the hr module AND the leave feature', () => {
      const leaveIntents = INTENT_CATALOGUE.filter((entry) => entry.id.includes('leave'));

      // A vacuous pass would be worse than no test: the catalogue must actually contain these.
      expect(leaveIntents.length).toBeGreaterThan(0);

      for (const entry of leaveIntents) {
        expect(entry.moduleId).toBe('hr');
        expect(entry.featureId).toBe('leave');
      }
    });

    it('the REPORTING leave intent is gated the same way, not by the module alone', () => {
      const reporting = INTENT_CATALOGUE.find((entry) => entry.id === 'reporting.hr.leave');

      expect(reporting?.moduleId).toBe('hr');
      expect(reporting?.featureId).toBe('leave');
    });
  });

  describe('the two gates, in the platform’s own order', () => {
    it('withholds a suggestion whose FEATURE the tenancy does not hold', async () => {
      entitlement.decide.mockResolvedValue({ ok: false, failure: 'FEATURE_NOT_GRANTED' });

      await expect(service.isAvailable(leaveIntent, 'user-1')).resolves.toBe(false);

      // The FEATURE question, WITH its module — never a bare feature id.
      expect(entitlement.decide).toHaveBeenCalledWith({ moduleId: 'hr', featureId: 'leave' });
    });

    it('withholds a suggestion whose MODULE is not enabled', async () => {
      entitlement.decide.mockResolvedValue({ ok: false, failure: 'MODULE_DISABLED' });

      await expect(service.isAvailable(leaveIntent, 'user-1')).resolves.toBe(false);
    });

    it('shows the suggestion when BOTH gates allow it', async () => {
      await expect(service.isAvailable(leaveIntent, 'user-1')).resolves.toBe(true);
    });

    it('asks RBAC FIRST and never reaches the registry when the permission is missing', async () => {
      permissions.userHasPermission.mockResolvedValue(false);

      await expect(service.isAvailable(leaveIntent, 'user-1')).resolves.toBe(false);
      expect(permissions.userHasPermission).toHaveBeenCalledWith(
        'user-1',
        Permissions.HR_LEAVE_READ_SELF
      );
      expect(entitlement.decide).not.toHaveBeenCalled();
    });

    it('asks NO entitlement question for a surface with no module', async () => {
      await expect(service.isAvailable(directoryIntent, 'user-1')).resolves.toBe(true);

      // `permission: null` and no `moduleId`: authentication is the only gate, and inventing a
      // condition here would withhold a capability that has none.
      expect(permissions.userHasPermission).not.toHaveBeenCalled();
      expect(entitlement.decide).not.toHaveBeenCalled();
    });
  });

  describe('fail closed, always', () => {
    it('withholds the suggestion when the registry THROWS', async () => {
      entitlement.decide.mockRejectedValue(new Error('core_db is down'));

      await expect(service.isAvailable(leaveIntent, 'user-1')).resolves.toBe(false);
    });

    it('withholds the suggestion when the permission read THROWS', async () => {
      permissions.userHasPermission.mockRejectedValue(new Error('rbac cache unavailable'));

      await expect(service.isAvailable(leaveIntent, 'user-1')).resolves.toBe(false);
    });
  });

});
