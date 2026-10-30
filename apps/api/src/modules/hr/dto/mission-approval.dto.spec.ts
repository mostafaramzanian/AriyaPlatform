import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { MISSION_REASON_MAX_LENGTH } from '../domain/mission-reason';
import {
  ApproveMissionRequestDto,
  CorrectMissionRequestDto,
  RejectMissionRequestDto,
} from './mission-approval.dto';

/**
 * PHASE 7.5 — THE WIRE CONTRACT OF THE THREE DECISION ROUTES.
 *
 * THE DEFECT THIS FILE PINS DOWN
 * -----------------------------
 * `ApproveMissionRequestDto.reason` is `reason?: string` — a TYPE-level optional. It carried
 * `@IsString()` with no `@IsOptional()`, so `class-validator` ran that check against `undefined`
 * and the global `ValidationPipe` answered
 *
 *   `422 VALIDATION_FAILED ... reason must be a string`
 *
 * for the `{}` that `MissionApprovalPanel`'s own «تأیید مرحله» button sends when the approver types
 * no note. Approving a Mission in the product's own UI was impossible; the act only completed when
 * some client invented a reason. The first test below is the one that used to fail.
 *
 * WHERE OPTIONALITY IS CLAIMED — AND WHERE IT IS NOT
 * ------------------------------------------------
 * `domain/mission-reason.ts` is the module's own statement of the rule, and this file is written to
 * match it rather than to widen anything: `validateMissionApprovalReason` treats missing, empty and
 * whitespace-only reasons as NO reason and refuses only an over-long one, while rejection and
 * correction are mandatory (`validateMissionMandatoryReason`). So `@IsOptional()` is added on
 * APPROVE ONLY, and the two mandatory paths keep `@MinLength(1)` — a blank rejection is still a 422
 * rather than a stored empty sentence.
 */

/** Runs the real pipe behaviour — transform, then validate with the whitelist. */
async function check<T extends object>(cls: new () => T, payload: Record<string, unknown>) {
  const instance = plainToInstance(cls, payload);
  const errors = await validate(instance, { whitelist: true, forbidNonWhitelisted: true });
  return { instance, failed: errors.map((error) => error.property) };
}

describe('7.5 — approving states nothing and is still a complete request', () => {
  it('accepts the empty body the panel’s own approve button sends', async () => {
    const { instance, failed } = await check(ApproveMissionRequestDto, {});

    expect(failed).toEqual([]);
    // Absent, not an empty string the server would have to interpret — the panel's deliberate shape.
    expect(instance.reason).toBeUndefined();
  });

  it('accepts an explicit null, the value the domain function itself treats as “no reason”', async () => {
    expect((await check(ApproveMissionRequestDto, { reason: null })).failed).toEqual([]);
  });

  it('carries a stated reason, trimmed, and states the bound from both sides', async () => {
    const stated = await check(ApproveMissionRequestDto, { reason: '  موافقت شد  ' });
    expect(stated.failed).toEqual([]);
    expect(stated.instance.reason).toBe('موافقت شد');

    const atBound = 'د'.repeat(MISSION_REASON_MAX_LENGTH);
    expect((await check(ApproveMissionRequestDto, { reason: atBound })).failed).toEqual([]);
    expect((await check(ApproveMissionRequestDto, { reason: `${atBound}د` })).failed).toEqual([
      'reason',
    ]);
  });

  it('still refuses a reason that is not a string', async () => {
    for (const reason of [42, true, ['a'], { note: 'a' }]) {
      expect((await check(ApproveMissionRequestDto, { reason })).failed).toEqual(['reason']);
    }
  });

  it('still refuses a body field the contract does not declare', async () => {
    // The fix is one `@IsOptional()`: it must not have turned the DTO into an open object.
    for (const field of ['actorId', 'stepId', 'status', 'decision']) {
      expect(
        (await check(ApproveMissionRequestDto, { reason: 'ok', [field]: 'x' })).failed
      ).toEqual([field]);
    }
  });
});

describe('7.5 — the mandatory paths were not loosened', () => {
  it('requires a non-blank reason to reject or to send back for correction', async () => {
    for (const cls of [RejectMissionRequestDto, CorrectMissionRequestDto]) {
      expect((await check(cls, {})).failed).toEqual(['reason']);
      // `@TrimmedReason()` runs BEFORE the length check, so whitespace is a blank reason — the
      // database's own `IS NOT NULL` CHECK would accept `"   "`, which is why the trimmed bound is the
      // one that matters.
      expect((await check(cls, { reason: '   ' })).failed).toEqual(['reason']);
      expect((await check(cls, { reason: 'دلیل' })).failed).toEqual([]);
      expect(
        (await check(cls, { reason: 'د'.repeat(MISSION_REASON_MAX_LENGTH + 1) })).failed
      ).toEqual(['reason']);
      expect((await check(cls, { reason: 7 })).failed).toEqual(['reason']);
      expect((await check(cls, { reason: 'ok', actorId: 'x' })).failed).toEqual(['actorId']);
    }
  });
});
