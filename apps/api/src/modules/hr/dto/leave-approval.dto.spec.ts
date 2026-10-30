import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  ApproveLeaveRequestDto,
  MAX_LEAVE_DECISION_REASON_LENGTH,
  RejectLeaveRequestDto,
} from './leave-approval.dto';

/**
 * PHASE 7.20J — THE WIRE CONTRACT OF THE TWO DECISION ROUTES.
 *
 * THE DEFECT THIS FILE PINS DOWN
 * ------------------------------
 * `ApproveLeaveRequestDto.reason` was `reason?: string` — a TYPE-level optional — carrying
 * `@IsString() @MinLength(1) @MaxLength(500)` and **no** `@IsOptional()`. `class-validator` therefore
 * ran those checks against `undefined`, and the global `ValidationPipe` answered
 *
 *   `422 VALIDATION_FAILED ... reason must be a string`
 *
 * for the `{}` that `HrLeaveApprovalView`'s own approve button sends when the manager types no note
 * (`apps/web/src/components/hr/HrLeaveApprovalView.tsx:106-118` calls
 * `approveLeaveRequest(id, {})`; `apps/web/src/lib/hr-leave-approval-api.ts:155-215` sends at most
 * `reason`). The first test below is the one that used to fail; `docs/evidence/phase-7.20f/hr-leave.json`
 * holds the live 422 it produced.
 *
 * WHERE OPTIONALITY IS CLAIMED, AND WHERE IT IS NOT
 * ------------------------------------------------
 * `leave-approval.dto.ts:42-51` and `:67-79` are the module's own statement of the rule — an approval
 * need not say why, a refusal must — and `leave-approval.service.ts:659-670` (`normalizeReason`) is the
 * write path's half of it: a missing reason becomes `NULL` for an approval, and a blank one is refused
 * for a rejection. This file is written to match that contract rather than to widen anything, so
 * `@IsOptional()` belongs on APPROVE ONLY and `RejectLeaveRequestDto` keeps `@MinLength(1)`.
 *
 * The same defect, already diagnosed and fixed for Mission, is the module's precedent
 * (`mission-approval.dto.spec.ts`), and this file mirrors its `check()` helper exactly: the real pipe's
 * behaviour — transform, then validate with the whitelist — with no Nest bootstrap and no database.
 */

/** Runs the real pipe behaviour: transform, then validate with the whitelist. */
async function check<T extends object>(cls: new () => T, payload: Record<string, unknown>) {
  const instance = plainToInstance(cls, payload);
  const errors = await validate(instance, { whitelist: true, forbidNonWhitelisted: true });
  return { instance, failed: errors.map((error) => error.property) };
}

describe('7.20J — approving states nothing and is still a complete request', () => {
  it('accepts the empty body the manager queue’s own approve button sends', async () => {
    const { instance, failed } = await check(ApproveLeaveRequestDto, {});

    expect(failed).toEqual([]);
    // Absent, not an empty string the server would have to interpret — the queue's deliberate shape.
    expect(instance.reason).toBeUndefined();
  });

  it('accepts an explicit null, the value `normalizeReason` maps to no reason', async () => {
    expect((await check(ApproveLeaveRequestDto, { reason: null })).failed).toEqual([]);
  });

  it('carries a stated reason, trimmed, and states the bound from both sides', async () => {
    const stated = await check(ApproveLeaveRequestDto, {
      reason: '  approved, subject to handover  ',
    });
    expect(stated.failed).toEqual([]);
    expect(stated.instance.reason).toBe('approved, subject to handover');

    const atBound = 'a'.repeat(MAX_LEAVE_DECISION_REASON_LENGTH);
    expect((await check(ApproveLeaveRequestDto, { reason: atBound })).failed).toEqual([]);
    expect((await check(ApproveLeaveRequestDto, { reason: `${atBound}a` })).failed).toEqual([
      'reason',
    ]);
  });

  it('still refuses a reason that is not a string', async () => {
    for (const reason of [42, true, ['a'], { note: 'a' }]) {
      expect((await check(ApproveLeaveRequestDto, { reason })).failed).toEqual(['reason']);
    }
  });

  it('still refuses a body field the contract does not declare', async () => {
    // The fix is one `@IsOptional()`: it must not have turned the DTO into an open object, and a body
    // that could name the decider, the step or the outcome is exactly what this class refuses to be.
    for (const field of ['actorId', 'stepId', 'stepOrder', 'status', 'decision', 'requestStatus']) {
      expect((await check(ApproveLeaveRequestDto, { reason: 'ok', [field]: 'x' })).failed).toEqual([
        field,
      ]);
    }
  });
});

describe('7.20J — the mandatory path was not loosened', () => {
  it('requires a non-blank reason to reject, and accepts a stated one', async () => {
    expect((await check(RejectLeaveRequestDto, {})).failed).toEqual(['reason']);
    // `@TrimmedReason()` runs BEFORE the length check, so whitespace is a blank reason — the
    // database's own `IS NOT NULL` CHECK would accept `"   "`, which is why the trimmed bound is the
    // one that matters.
    expect((await check(RejectLeaveRequestDto, { reason: '   ' })).failed).toEqual(['reason']);
    expect((await check(RejectLeaveRequestDto, { reason: 'not this time' })).failed).toEqual([]);
    expect(
      (
        await check(RejectLeaveRequestDto, {
          reason: 'a'.repeat(MAX_LEAVE_DECISION_REASON_LENGTH + 1),
        })
      ).failed
    ).toEqual(['reason']);
    expect((await check(RejectLeaveRequestDto, { reason: 7 })).failed).toEqual(['reason']);
    expect((await check(RejectLeaveRequestDto, { reason: 'ok', actorId: 'x' })).failed).toEqual([
      'actorId',
    ]);
  });
});
