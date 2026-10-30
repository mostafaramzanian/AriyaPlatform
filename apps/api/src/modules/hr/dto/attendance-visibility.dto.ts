import { IsBoolean, IsIn, IsOptional, IsUUID } from 'class-validator';

/**
 * Attendance visibility policy DTO — the per-user scope administration contract.
 *
 * WHAT IS DELIBERATELY ABSENT
 * ---------------------------
 *   * `tenantId` — resolved from the request context (`resolveHrActor`);
 *   * `userId` — the governed account arrives as the ROUTE parameter
 *     (`PUT /hr/attendance-visibility-policies/:userId`), never in the body: a body
 *     field would be a second way to name the subject, and the two could disagree;
 *   * `updatedBy` — stamped server-side from the actor, so a caller cannot attribute
 *     its own write to someone else.
 *
 * The global `ValidationPipe` runs with `whitelist` + `forbidNonWhitelisted`, so an
 * attempt to send any of the above is a 400 rather than a silently ignored field.
 */

/** The closed scope vocabulary — mirrors `AttendanceVisibilityScope` in `hr_db`. */
export const ATTENDANCE_VISIBILITY_SCOPES = [
  'SELF',
  'DIRECT_REPORTS',
  'REPORTING_TREE',
  'ORGANIZATION_UNIT',
  'TENANT',
] as const;

export type HrAttendanceVisibilityScope = (typeof ATTENDANCE_VISIBILITY_SCOPES)[number];

/**
 * Writes the ONE policy of an account (`PUT /hr/attendance-visibility-policies/:userId`).
 *
 * `organizationUnitId` is required IFF `scope` is `ORGANIZATION_UNIT` — a rule the
 * service enforces (and `AttendanceVisibilityPolicy_scope_unit_check` enforces in the
 * database), because a DTO cannot express a conditional requirement honestly.
 */
export class UpsertAttendanceVisibilityPolicyDto {
  @IsIn(ATTENDANCE_VISIBILITY_SCOPES)
  scope!: HrAttendanceVisibilityScope;

  @IsOptional()
  @IsUUID('4')
  organizationUnitId?: string;

  @IsOptional()
  @IsBoolean()
  includeDescendants?: boolean;

  @IsOptional()
  @IsBoolean()
  canExport?: boolean;
}
