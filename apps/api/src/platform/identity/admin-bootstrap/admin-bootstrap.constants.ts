/**
 * PHASE 8.6.1 (C-1) — THE FIRST-ADMINISTRATOR BOOTSTRAP: THE DECLARED DATA.
 *
 * WHY THIS MODULE EXISTS AT ALL (measured, not assumed)
 * ----------------------------------------------------
 * Phase 8.6 (R-1) established that a fresh installation of this release has NO
 * supported way to create its first administrator:
 *
 *   * `prisma/seed.ts` refuses to run with `NODE_ENV=production`, requires the
 *     E2E harness opt-ins, and is NOT in the runtime image (Dockerfile.backend
 *     copies only `prisma/core|cms|...|migrations`, never `prisma/seed.ts`);
 *   * `POST /auth/register` refuses self-registration outright
 *     (`auth.service.ts` -> ForbiddenException), and the refusal is CORRECT — a
 *     self-registered account has no tenant membership and could not mint a
 *     usable token anyway;
 *   * nothing else in this repository writes a `"Role"` or a `"Tenant"` row.
 *
 * Measured state of the isolated staging core database after `migrate deploy` and
 * before this phase: `User=0, Role=0, RolePermission=0, Tenant=1` (created by
 * hand in Phase 8.5.1 for public lead intake), `ModuleRegistrationTenant=0,
 * ModuleFeatureGrant=0, Permission=71`. So "create a User row" is not the task:
 * without the role catalogue, the tenant, the migration-declared grants and the
 * module entitlements, a fresh install has an account that can log in and
 * authorise NOTHING. This module produces the minimum VALID identity, then
 * proves it.
 *
 * WHAT IS DECLARED HERE, AND WHY IT IS NOT A NEW SOURCE OF TRUTH
 * -------------------------------------------------------------
 * Two things are data rather than behaviour: the role catalogue (8 roles with
 * their hierarchy) and the four `blog.*` permissions. Both are mirrored VERBATIM
 * from `prisma/seed.ts` — the only artefact in this repository that has ever
 * produced a working installation, and the one the seed-conformance E2E gate
 * asserts. They are mirrored rather than re-invented because a second,
 * differently-shaped role catalogue would give two installations that disagree
 * about what `ADMIN` means. `admin-bootstrap.spec.ts` asserts this mirror
 * against `prisma/seed.ts` itself, so the copy cannot drift in silence.
 *
 * Everything else — every permission, every grant, every module membership and
 * every feature entitlement — is read out of the migrations at run time by
 * `migration-provisioning.ts`. There is deliberately no second copy of the grant
 * set: a new permission declared in a migration is picked up by the next
 * bootstrap run.
 */

/** The environment variable a bootstrap invocation is identified by. */
export const BOOTSTRAP_CONFIRM_ENV = 'ADMIN_BOOTSTRAP_CONFIRM';

/**
 * The 8 roles, exactly as `prisma/seed.ts` declares them (ids included: an
 * installation seeded before this phase carries these ids, and a bootstrap must
 * converge on that installation rather than fork a second role catalogue).
 */
export const ROLE_CATALOGUE = [
  { id: 'super-admin-role', name: 'SUPER_ADMIN', displayName: 'Super Admin', hierarchy: 0 },
  { id: 'admin-role', name: 'ADMIN', displayName: 'Admin', hierarchy: 1 },
  { id: 'security-admin-role', name: 'SECURITY_ADMIN', displayName: 'Security Administrator', hierarchy: 2 },
  { id: 'ops-admin-role', name: 'OPERATIONS_ADMIN', displayName: 'Operations Administrator', hierarchy: 3 },
  { id: 'partner-role', name: 'PARTNER', displayName: 'Partner', hierarchy: 10 },
  { id: 'customer-role', name: 'CUSTOMER', displayName: 'Customer', hierarchy: 11 },
  { id: 'employee-role', name: 'EMPLOYEE', displayName: 'Employee', hierarchy: 12 },
  { id: 'visitor-role', name: 'VISITOR', displayName: 'Visitor', hierarchy: 100 },
] as const;

/**
 * The role the first administrator receives. `SUPER_ADMIN` is the lowest
 * hierarchy, and `admin.system.settings` (which every commercial and pricing
 * administrative route requires) is granted to it by the migration-set replay —
 * NOT by convention and not by a wildcard: `core-permission-source.ts` has no
 * super-admin bypass, so an un-granted SUPER_ADMIN is refused like anyone else.
 * The bootstrap's own post-condition check asserts the grant.
 */
export const BOOTSTRAP_ROLE_NAME = 'SUPER_ADMIN' as const;

/**
 * The four `blog.*` permissions, mirrored verbatim from `prisma/seed.ts` ("Create
 * blog permissions"). They are the ONE part of the permission catalogue that no
 * migration declares, so a bootstrap that skipped them would leave the CMS
 * administration surface ungrantable on a fresh install.
 */
export const BLOG_PERMISSIONS = [
  { id: 'blog-read', name: 'blog.read', displayName: 'Read Blog', domain: 'BLOG' },
  { id: 'blog-write', name: 'blog.write', displayName: 'Write Blog', domain: 'BLOG' },
  { id: 'blog-publish', name: 'blog.publish', displayName: 'Publish Blog', domain: 'BLOG' },
  { id: 'blog-delete', name: 'blog.delete', displayName: 'Delete Blog', domain: 'BLOG' },
] as const;

/**
 * The roles the seed grants `blog.*` to, and the row-id prefix it uses for each
 * (`admin-blog-read`, `super-admin-blog-read`, ...). Mirrored for the same reason
 * the catalogue is.
 */
export const BLOG_GRANT_RECIPIENTS = [
  { roleName: 'ADMIN', idPrefix: 'admin' },
  { roleName: 'SUPER_ADMIN', idPrefix: 'super-admin' },
] as const;

/**
 * The minimum credential length this mechanism will accept.
 *
 * `RegisterDto` accepts 8; a bootstrap hands out full platform ownership, so it
 * holds the higher bar rather than inheriting the lower one. The password is
 * never generated by default and never written anywhere: with no
 * operator-supplied secret the account is created with an unusable random
 * credential, and the operator must establish a real one through the platform's
 * own `POST /auth/forgot-password` -> `POST /auth/reset-password` flow.
 */
export const MIN_BOOTSTRAP_CREDENTIAL_LENGTH = 12;

/**
 * The documented development credential in `prisma/seed.ts`
 * (`E2E_SUPERADMIN_PASSWORD || 'ChangeMe123!'`). A bootstrap REFUSES it: the one
 * password an attacker already knows must never be settable on a real
 * installation, and silently accepting it here would be exactly the kind of "it
 * works" that hides a compromised install.
 */
export const FORBIDDEN_CREDENTIALS = ['ChangeMe123!'] as const;

/**
 * The advisory-lock key that makes concurrent bootstrap invocations safe.
 * Hashed by the database (`hashtext`) rather than here, so the lock stays a
 * plain constant an operator can grep for.
 */
export const BOOTSTRAP_LOCK_KEY = 'aria.admin-bootstrap.first-administrator';

/** The `AuditLog.action` this mechanism writes on success. */
export const BOOTSTRAP_AUDIT_ACTION = 'admin_bootstrap_completed' as const;

/** The `AuditLog.action` this mechanism writes (outside the transaction) on failure. */
export const BOOTSTRAP_AUDIT_FAILURE_ACTION = 'admin_bootstrap_failed' as const;

/**
 * The audit trail's `resourceType`, and the non-null `actorIdSnapshot` that marks
 * the row as new-format (see the `AuditLog.actorIdSnapshot` note in the Core
 * schema): the bootstrap's actor is a CLI invocation, which has no user row, and a
 * row that named no actor would defeat the trail's purpose.
 */
export const BOOTSTRAP_AUDIT_RESOURCE_TYPE = 'identity' as const;
export const BOOTSTRAP_AUDIT_ACTOR = 'system:admin-bootstrap' as const;

/**
 * The permissions the first administrator MUST hold when the bootstrap finishes.
 * Each one is asserted against the database as a post-condition: these are the
 * grants the commercial-document, pricing and CMS surfaces are actually guarded
 * by, so a fresh install that cannot reach them is not "bootstrapped" — merely
 * populated.
 */
export const REQUIRED_ADMIN_PERMISSIONS = [
  'admin.system.read',
  'admin.system.settings',
  'admin.users.read',
  'blog.read',
  'blog.write',
] as const;

/**
 * Exit codes. Distinct codes rather than one, because an operator scripting a
 * fresh install must be able to tell "you have not confirmed the act" from "this
 * installation already has an administrator" without parsing prose.
 */
export const BOOTSTRAP_EXIT = {
  ok: 0,
  refused: 3,
  failed: 4,
} as const;
