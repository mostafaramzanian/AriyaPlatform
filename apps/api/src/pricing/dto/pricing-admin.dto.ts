import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PRICING_LIMITS } from '../pricing-constants';
import { ROUNDING_MODES } from '../pricing-money';

/**
 * PHASE 8.2: the ADMIN contracts that CREATE price lists and versions.
 *
 * Every route consuming these is behind `JwtAuthGuard` and a permission decorator
 * (§9 and §13 of the report), which is why an administrator may name a scope and a
 * tenant here: it is the SUBJECT of the configuration being written, never the
 * tenancy the request runs as. Core reads the latter from the authenticated
 * principal and from nothing else.
 */

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

const REF_CODE = PRICING_LIMITS.refCodePattern;
/** What `PricingItem.unitPrice` can hold: `Decimal(18, 4)`. */
export const MONEY_INPUT_PATTERN = /^-?\d{1,14}(\.\d{1,4})?$/;
/** A rate is a fraction with up to six decimals (`PricingTax.rate`). */
export const RATE_INPUT_PATTERN = /^-?\d{1,2}(\.\d{1,6})?$/;
export const CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/;
const ISO_INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

/**
 * An ISO-8601 instant, as a STRING.
 *
 * A string rather than a `Date`, because `enableImplicitConversion` is on: a `Date`
 * property would accept `"0"`, `""` and `"garbage"` through `new Date()` and store a
 * silent `Invalid Date`. The service parses this and rejects a non-instant with a
 * structured error.
 */
function IsISO8601Safe(): PropertyDecorator {
  return Matches(ISO_INSTANT_PATTERN, { message: 'must be an ISO 8601 instant' });
}

export class CreatePricingCatalogDto {
  @ApiProperty({ description: 'Stable slug for the price list', example: 'aria-erp-standard', maxLength: 64 })
  @Transform(trim)
  @IsString()
  @Matches(REF_CODE, { message: 'code must be a slug-shaped reference code' })
  code!: string;

  @ApiProperty({ description: 'Operator-facing label', maxLength: 120 })
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  displayName!: string;

  @ApiPropertyOptional({
    description: "GLOBAL (the operator's own list) or TENANT (terms negotiated with one tenant)",
    enum: ['GLOBAL', 'TENANT'],
    default: 'GLOBAL',
  })
  @Transform(upper)
  @IsOptional()
  @IsIn(['GLOBAL', 'TENANT'])
  scope?: 'GLOBAL' | 'TENANT';

  @ApiPropertyOptional({
    description:
      'Required for a TENANT-scoped list and absent for GLOBAL — the database enforces the pairing (PricingCatalog_scope_tenant_consistent).',
    maxLength: 64,
  })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tenantId?: string;
}

export class CreatePricingVersionDto {
  @ApiProperty({ description: 'The single currency this version is expressed in', example: 'USD' })
  @Transform(upper)
  @IsString()
  @Matches(CURRENCY_CODE_PATTERN, { message: 'currencyCode must be a three-letter currency code' })
  currencyCode!: string;

  @ApiPropertyOptional({
    description: 'Rounding mode for this version. Recorded in every snapshot it prices.',
    enum: [...ROUNDING_MODES],
    default: 'HALF_UP',
  })
  @IsOptional()
  @IsIn([...ROUNDING_MODES])
  roundingMode?: string;

  @ApiPropertyOptional({
    description: 'Effective from (ISO 8601). Required before publication; a draft may omit it.',
    example: '2026-11-01T00:00:00.000Z',
  })
  @IsOptional()
  @IsISO8601Safe()
  effectiveFrom?: string;

  @ApiPropertyOptional({ description: 'Effective to, exclusive (ISO 8601)', example: '2027-11-01T00:00:00.000Z' })
  @IsOptional()
  @IsISO8601Safe()
  effectiveTo?: string;

  @ApiPropertyOptional({ description: 'Operator note', maxLength: 500 })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}
