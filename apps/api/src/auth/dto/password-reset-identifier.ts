import { BadRequestException } from '@nestjs/common';

import { canonicalPhone } from '../../common/phone-identity';

/**
 * WHICH MAILBOX THE RESET CODE IS GOING TO — the one question both reset routes have to answer
 * before they can do anything.
 *
 * The recovery screen offers two channels (the approved redesign's own switcher): the official email
 * address, and the mobile number on the account. The wire carries the choice implicitly — the field
 * that is filled IS the channel — so this module is the single place that turns the pair into a
 * decision, and the single place that can refuse it. Keeping it here means the controller stays a
 * router and the service stays a business rule.
 *
 * WHY THE CROSS-FIELD RULE IS NOT IN THE DTO. `class-validator` validates one property at a time,
 * and `@IsOptional()` on a field skips every other validator registered on it — a "exactly one of"
 * decorator sharing a property with `@IsOptional()` would be skipped in precisely the case it exists
 * for (neither field sent). Each field's SHAPE is still the framework's job (`@IsEmail`,
 * `@Matches`); the choice between them is this function's, which is why it is unit-tested directly.
 */
export type PasswordResetIdentifier =
  { channel: 'email'; value: string } | { channel: 'sms'; value: string };

export interface PasswordResetIdentifierInput {
  email?: string;
  phone?: string;
}

/**
 * The identifier the request asked for, with every refusal stated in the platform's own words.
 *
 * A VALUE THAT CANNOT BE A NUMBER IS REFUSED HERE, not passed down: `phone` is shape-checked by the
 * DTO, and `canonicalPhone` is the stricter gate the recovery path itself needs (a number that does
 * not reduce to 8–15 digits cannot own a mailbox). Refusing it as a 400 keeps the recovery endpoint
 * from answering "we sent it" about a number it could never have sent anything to.
 */
export function resolvePasswordResetIdentifier(
  input: PasswordResetIdentifierInput
): PasswordResetIdentifier {
  const email = input.email?.trim() ?? '';
  const phone = input.phone?.trim() ?? '';

  if (email.length > 0 && phone.length > 0) {
    throw new BadRequestException('Provide either an email address or a mobile number, not both');
  }

  if (email.length > 0) {
    return { channel: 'email', value: email };
  }

  if (phone.length > 0) {
    const canonical = canonicalPhone(phone);
    if (!canonical) {
      throw new BadRequestException('The mobile number is not dialable');
    }
    return { channel: 'sms', value: canonical };
  }

  throw new BadRequestException('An email address or a mobile number is required');
}
