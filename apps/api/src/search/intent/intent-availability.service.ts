/**
 * PHASE P-INTENT (committed in PHASE SEARCH-14): the availability stage.
 *
 * THE ONE QUESTION: "may THIS ACTOR reach THIS destination?" — asked only about a candidate that
 * ALREADY matched the query, and asked in the destination's own terms. Two independent answers,
 * both of which must be yes, and each read from the seam that already owns it:
 *
 *   1. ENTITLEMENT — when the entry declares `moduleId`, the platform's `ENTITLEMENT_PORT` decides
 *      whether THIS TENANCY may use that module/feature. The port is the same token a route's
 *      `@RequiresModule`/`@RequiresFeature` guard consults (`ModuleEntitlementGuard`), so a
 *      suggestion cannot outlive the tenancy's entitlement to what it points at. `EntitlementRequest`
 *      carries no tenant ON PURPOSE (see its own comment) — the port resolves that from the request
 *      context, which is why nothing here passes one.
 *
 *   2. RBAC — when the entry declares a `permission`, the actor must hold it. It is asked through
 *      `PermissionSource`, the SAME port `RolesGuard` and `SearchService.scope` ask, at the same
 *      trust level (`claims = null`, i.e. "Core is the authority"), so a suggestion and the route
 *      it names cannot disagree about what the caller holds. A `null` permission means the
 *      destination carries no `@Roles(...)` gate at all — authentication is then the only gate, and
 *      asking the RBAC catalogue would invent a condition.
 *
 * WHY ENTITLEMENT IS ASKED FIRST. It is the coarser question and the answer does not depend on the
 * actor, so a tenant without the module pays no permission lookup at all; and when both would
 * refuse, the refusal that is a property of the TENANCY is the honest one to report.
 *
 * FAIL-CLOSED, LIKE THE SEAMS IT ASKS. `PermissionSource` returns an empty list rather than
 * throwing, and the entitlement port returns a decision; an unexpected error here is still
 * caught and answered `false`, because a suggestion that appears when availability is UNKNOWN is
 * exactly the defect this stage exists to prevent. The consequence of a wrong `false` is the
 * visible, honest one: the capability is discoverable from the nav instead.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { PermissionSource } from '../../platform/auth/permission-source.contract';
import {
  ENTITLEMENT_PORT,
  type EntitlementPort,
} from '../../platform/entitlement/entitlement.contract';
import type { IntentAvailabilityPort, IntentDefinition } from './intent.types';

@Injectable()
export class IntentAvailabilityService implements IntentAvailabilityPort {
  private readonly logger = new Logger(IntentAvailabilityService.name);

  constructor(
    private readonly permissions: PermissionSource,
    @Inject(ENTITLEMENT_PORT) private readonly entitlement: EntitlementPort
  ) {}

  async isAvailable(definition: IntentDefinition, userId: string): Promise<boolean> {
    try {
      if (definition.moduleId !== undefined) {
        const decision = await this.entitlement.decide({
          moduleId: definition.moduleId,
          featureId: definition.featureId,
        });

        if (!decision.ok) {
          // The CODE is logged and the failure is not explained to the caller: which tenancy is
          // entitled to what is operator-facing information, and the caller's suggestion list is
          // not the place for it. `INTENT_UNAVAILABLE` is not a wire code — nothing is reported.
          this.logger.debug(`Intent ${definition.id} withheld by entitlement: ${decision.failure}`);
          return false;
        }
      }

      if (definition.permission === null) return true;

      const held = await this.permissions.getEffectivePermissions(userId, null);
      return held.includes(definition.permission);
    } catch (error) {
      // An availability stage that cannot answer must NOT default to yes.
      this.logger.warn(
        `Intent availability check failed for ${definition.id} - withholding the suggestion: ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
      return false;
    }
  }
}
