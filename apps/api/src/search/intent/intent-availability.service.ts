import { Inject, Injectable, Logger } from '@nestjs/common';
import { PermissionService } from '../../auth/rbac/services/permission.service';
import {
  ENTITLEMENT_PORT,
  type EntitlementPort,
} from '../../platform/entitlement/entitlement.contract';
import type { IntentAvailabilityPort, IntentDefinition } from './intent.types';

/**
 * PHASE P-INTENT: "may THIS actor reach THIS capability?" — the only question asked after scoring.
 *
 * TWO GATES, IN THE PLATFORM'S OWN ORDER, AND NEITHER IS RE-DERIVED HERE
 * --------------------------------------------------------------------
 * 1. RBAC — the permission is the string the DESTINATION CONTROLLER enforces in its `@Roles(...)`,
 *    copied into the catalogue entry. Asking `PermissionService` about that exact string means the
 *    suggestion and the route cannot disagree: if RBAC is changed, the suggestion disappears.
 * 2. ENTITLEMENT — the same `ENTITLEMENT_PORT` the route's `@RequiresModule`/`@RequiresFeature`
 *    guard consults. A capability the tenant was never sold, or had switched off, is not suggested.
 *
 * WHY NOTHING IS CACHED HERE. Entitlement is a per-tenant fact that an operator can change while a
 * user is signed in, and a cache would make a freshly granted feature invisible until it expired —
 * the failure mode where the admin console says "granted" and the product says "not found". The
 * stage is bounded by `MAX_INTENT_CANDIDATES` (six), so at most six of each decision per search is
 * a cost that buys correctness.
 *
 * FAIL CLOSED, ALWAYS. An exception from RBAC or from the registry answers `false` rather than
 * propagating: a suggestion that leads into a 403, or into an entitlement refusal screen, is worse
 * than no suggestion, and a resolver that threw would take the whole search request down with it.
 */
@Injectable()
export class IntentAvailabilityService implements IntentAvailabilityPort {
  private readonly logger = new Logger(IntentAvailabilityService.name);

  constructor(
    private readonly permissions: PermissionService,
    @Inject(ENTITLEMENT_PORT) private readonly entitlement: EntitlementPort
  ) {}

  async isAvailable(definition: IntentDefinition, userId: string): Promise<boolean> {
    // 1. RBAC. `null` is a real value: the destination is a personal surface with no `@Roles(...)`
    //    at all, so authentication is the only gate and there is no question to ask.
    if (definition.permission !== null) {
      try {
        const granted = await this.permissions.userHasPermission(userId, definition.permission);
        if (!granted) return false;
      } catch (error) {
        this.logger.warn(
          `Intent permission check failed for ${definition.id} - withholding the suggestion: ${
            error instanceof Error ? error.message : 'unknown error'
          }`
        );
        return false;
      }
    }

    // 2. ENTITLEMENT. Absent `moduleId` means the destination is not module-gated (see
    //    `IntentDefinition.moduleId`), so there is no provisioning row to consult.
    if (definition.moduleId !== undefined) {
      try {
        const decision = await this.entitlement.decide({
          moduleId: definition.moduleId,
          ...(definition.featureId === undefined ? {} : { featureId: definition.featureId }),
        });

        if (!decision.ok) return false;
      } catch (error) {
        this.logger.warn(
          `Intent entitlement decision failed for ${definition.id} - withholding the suggestion: ${
            error instanceof Error ? error.message : 'unknown error'
          }`
        );
        return false;
      }
    }

    return true;
  }
}
