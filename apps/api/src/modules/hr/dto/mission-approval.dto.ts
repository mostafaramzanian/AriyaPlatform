import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { TrimmedReason } from './attendance.dto';
import { MISSION_REASON_MAX_LENGTH } from '../domain/mission-reason';

/**
 * Phase 55: Mission approval decision DTOs.
 *
 * The decision is the URL, not a body field: the route names whether the step is
 * approved, rejected, or sent back for correction. The body only carries the reason.
 *
 * APPROVAL'S REASON IS OPTIONAL — AND THAT HAS TO BE SAID IN THE DECORATORS, NOT ONLY IN THE TYPE
 * ---------------------------------------------------------------------------------------------
 * `reason?: string` says the FIELD may be absent; it says nothing to `class-validator`. Without
 * `@IsOptional()` the global `ValidationPipe` (`whitelist` + `forbidNonWhitelisted`) ran
 * `@IsString()` against `undefined` and answered `422 VALIDATION_FAILED ... reason must be a string`
 * — so `MissionApprovalPanel`'s own approve button, which sends `{}` when the approver types no
 * note (`MissionApprovalPanel.tsx`, `decide('approve')`), could never complete. The module's own
 * domain contract already says which side is wrong: `validateMissionApprovalReason` treats a
 * missing, empty or whitespace-only reason as *no reason* and refuses only an over-long one
 * (`domain/mission-reason.ts`), and only rejection and correction are mandatory there.
 *
 * So `@IsOptional()` is on APPROVE ONLY, and it is not a loosening: a non-string or an over-long
 * reason is still refused above, and the two mandatory paths below keep `@MinLength(1)` — a blank
 * rejection remains a 422 rather than a stored empty sentence.
 */

export class ApproveMissionRequestDto {
  @IsOptional()
  @TrimmedReason()
  @IsString()
  @MaxLength(MISSION_REASON_MAX_LENGTH)
  reason?: string;
}

export class RejectMissionRequestDto {
  @TrimmedReason()
  @IsString()
  @MinLength(1)
  @MaxLength(MISSION_REASON_MAX_LENGTH)
  reason!: string;
}

export class CorrectMissionRequestDto {
  @TrimmedReason()
  @IsString()
  @MinLength(1)
  @MaxLength(MISSION_REASON_MAX_LENGTH)
  reason!: string;
}
