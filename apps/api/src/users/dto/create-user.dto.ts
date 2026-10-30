import { Transform } from 'class-transformer';
import { IsEmail, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

/**
 * Admin creation of a Core account — used by HR onboarding, where the
 * registrar provisions the login and hands the credentials to the person.
 *
 * `tenantId` is deliberately ABSENT: the account belongs to the ACTOR'S
 * tenant, resolved server-side from the request context — a caller-supplied
 * tenant is never trusted.
 *
 * `password` is optional: when omitted the service generates a strong
 * temporary secret and returns it ONCE in the response, so the registrar can
 * hand it over without ever storing it in this request.
 */
export class CreateUserDto {
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password?: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(80)
  firstName?: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(80)
  lastName?: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Matches(/^[+()\d\s-]{0,20}$/, { message: 'Phone number format is invalid' })
  phone?: string;
}
