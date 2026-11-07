import { IsEmail, IsOptional, IsString, Matches } from 'class-validator';

/**
 * The recovery screen's request: the mailbox the code should go to.
 *
 * TWO CHANNELS, ONE ROUTE. The approved redesign draws a switcher between the official email address
 * and the mobile number on the account, and both are the same request — "post a six-digit code to a
 * mailbox I own". So the body carries whichever identifier the person chose, and the rule that
 * exactly one of them is present lives in `password-reset-identifier.ts` (with the reason it cannot
 * live here: `@IsOptional()` suppresses every other validator on a property, including a
 * cross-field one).
 *
 * WHAT THE FRAMEWORK STILL OWNS is each field's SHAPE. `phone` accepts the separators a person
 * actually types — spaces, dashes, parentheses, a leading plus — and both numeral systems, because
 * the design's own placeholder is written in Persian digits («۰۹۱۲XXXXXXX») and a form that refused
 * what its own placeholder shows would be a trap. `canonicalPhone` then decides whether the value is
 * dialable at all; this pattern only rejects obvious junk before the service is reached.
 *
 * `email` REMAINS THE FIRST FIELD, AND `{ email }` REMAINS A COMPLETE BODY: every existing client of
 * this endpoint sends exactly that, and the email channel is the one a deployment always has (see
 * `LoginSurfaceRecoveryView`, which offers the SMS channel only when a gateway is configured).
 */
export const PASSWORD_RESET_PHONE_PATTERN = /^[+()\-\s\d۰-۹٠-٩]{8,20}$/;

export class ForgotPasswordDto {
  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsString()
  @Matches(PASSWORD_RESET_PHONE_PATTERN, { message: 'phone must be a dialable number' })
  phone?: string;
}
