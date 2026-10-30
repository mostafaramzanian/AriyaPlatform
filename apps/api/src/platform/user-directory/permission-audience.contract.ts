/**
 * Phase RT-4.2: the PERMISSION-AUDIENCE port.
 *
 * WHY A SEPARATE PORT AND NOT `UserDirectoryContract`
 * -------------------------------------------------
 * The user directory deliberately answers only PERSON questions (profile, tenant
 * membership) — its contract documents that it must never enumerate accounts by
 * authority. The question an extracted module sometimes has is the inverse: "which
 * users in MY tenant hold permission X?" — needed to reach the real approvers a
 * permission-scoped workflow names, where no explicit assignment row exists.
 *
 * That question is a narrow READ of Core's own RBAC graph (UserRole → Role →
 * Permission), exposed here as a port so the module depends on a token, never on
 * Core's Prisma client — the same isolation the user directory established.
 *
 * WHAT IT MUST NEVER GROW INTO
 * ----------------------------
 * It returns userIds and nothing else: no roles, no permission lists, no profiles,
 * no status semantics. A consumer still applies its own workflow semantics (actor
 * exclusion, tenant scope, dedupe). It answers "who holds this permission in this
 * tenant" — never "who SHOULD act", which remains the workflow's decision.
 */
export const PERMISSION_AUDIENCE = 'PermissionAudienceContract' as const;

export interface PermissionAudienceContract {
  /**
   * The userIds in `tenantId` holding `permissionName` through a role binding —
   * the same graph `getUserPermissions` traverses per-user, reversed. Only
   * accounts whose status is an EMPLOYEE-class status are returned; VISITOR/
   * LEAD/CUSTOMER/PARTNER-class identities are not operational approvers. An
   * empty array is a real answer ("nobody holds it"), never a broadcast hint.
   */
  userIdsWithPermission(tenantId: string, permissionName: string): Promise<string[]>;
}
