import { BadRequestException } from '@nestjs/common';

import { resolvePasswordResetIdentifier } from './password-reset-identifier';

/**
 * WHICH MAILBOX THE RESET CODE GOES TO — the one decision both reset routes make from their body.
 *
 * WHAT THESE TESTS PIN:
 *  1. `{ email }` — the body every existing caller sends — still means the email channel, verbatim
 *     and trimmed. This is the compatibility promise of the whole change;
 *  2. `{ phone }` means the SMS channel, and the value is CANONICALISED here, so no later step has to
 *     remember to do it (and the account lookup and the gateway are then given the same string);
 *  3. the two refusals a client can trigger are 400s with a sentence, not a silent fallback: both
 *     identifiers at once is ambiguous, and neither is not a request at all;
 *  4. an undialable number is refused BEFORE anything is sent — otherwise the endpoint would answer
 *     "we sent it" about a number it could never have reached.
 */
describe('resolvePasswordResetIdentifier', () => {
  it('reads a plain email body exactly as it always did', () => {
    expect(resolvePasswordResetIdentifier({ email: '  User@Example.com  ' })).toEqual({
      channel: 'email',
      value: 'User@Example.com',
    });
  });

  it.each([
    ['09123456789', '+989123456789'],
    ['9123456789', '+989123456789'],
    ['۰۰۹۸۹۱۲۳۴۵۶۷۸۹', '+989123456789'],
  ])('canonicalises the mobile number %s before anyone else sees it', (typed, canonical) => {
    expect(resolvePasswordResetIdentifier({ phone: typed })).toEqual({
      channel: 'sms',
      value: canonical,
    });
  });

  it('refuses a body that names both mailboxes', () => {
    expect(() => resolvePasswordResetIdentifier({ email: 'a@b.ir', phone: '09123456789' })).toThrow(
      BadRequestException
    );
  });

  it('refuses a body that names neither', () => {
    expect(() => resolvePasswordResetIdentifier({})).toThrow(BadRequestException);
    expect(() => resolvePasswordResetIdentifier({ email: '   ', phone: '  ' })).toThrow(
      BadRequestException
    );
  });

  it('refuses a number that is not dialable, before anything is sent', () => {
    expect(() => resolvePasswordResetIdentifier({ phone: '12345' })).toThrow(BadRequestException);
  });
});
