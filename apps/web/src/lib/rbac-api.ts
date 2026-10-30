import { coreGet, corePost } from './core-http';

/**
 * Phase 49B: read-only client for the existing `GET /rbac` contract.
 *
 * Response shape verified against the running Core API:
 * { userId, roles: [{ id, name, displayName, description, hierarchy }],
 *   permissions: string[], highestRole: Role | null }
 *
 * Permissions are consumed for presentation only — the backend remains the
 * authorization authority and its 403 responses stay decisive.
 */

export interface CoreRole {
  id: string;
  name: string;
  displayName: string;
  description?: string | null;
  hierarchy: number;
}

export interface CoreRbacSummary {
  userId: string;
  roles: CoreRole[];
  permissions: string[];
  highestRole: CoreRole | null;
}

export async function fetchMyRbac(): Promise<CoreRbacSummary> {
  const raw = await coreGet<Partial<CoreRbacSummary>>('/rbac');

  return {
    userId: typeof raw?.userId === 'string' ? raw.userId : '',
    roles: Array.isArray(raw?.roles) ? raw.roles : [],
    permissions: Array.isArray(raw?.permissions)
      ? raw.permissions.filter((p): p is string => typeof p === 'string')
      : [],
    highestRole: raw?.highestRole ?? null,
  };
}

/**
 * The roles THIS session may hand out (`GET /rbac/roles/assignable`), for the HR create
 * form's «سطح دسترسی اولیه» field.
 *
 * The route's own gate is `admin.roles.assign`, not `admin.roles.read`: what a caller may
 * ASSIGN is a different question from what it may LIST, and the assignable set is the only
 * honest source for a picker whose selection is later sent to `POST /rbac/assign-role`.
 * Callers must not issue this request without the grant — it would be a guaranteed 403.
 */
export async function fetchAssignableRoles(): Promise<CoreRole[]> {
  const raw = await coreGet<Partial<CoreRole>[]>('/rbac/roles/assignable');
  if (!Array.isArray(raw)) return [];

  return raw
    .filter((role): role is CoreRole => typeof role?.id === 'string')
    .map((role) => ({
      id: role.id,
      name: typeof role.name === 'string' ? role.name : '',
      displayName: typeof role.displayName === 'string' ? role.displayName : role.name ?? '',
      description: role.description ?? null,
      hierarchy: typeof role.hierarchy === 'number' ? role.hierarchy : 0,
    }));
}

/**
 * Grants one role to one Core user (`POST /rbac/assign-role`), gated on
 * `admin.roles.assign` server-side. HR deliberately owns no roles — an employee's
 * personnel record and their login's entitlements are separate lifecycles — so this
 * assignment happens AFTER the employee exists and only through Core's own RBAC surface.
 */
export async function assignCoreRole(userId: string, roleId: string): Promise<void> {
  await corePost('/rbac/assign-role', { userId, roleId });
}
