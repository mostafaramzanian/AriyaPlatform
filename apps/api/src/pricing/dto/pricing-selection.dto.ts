import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PRICING_LIMITS } from '../pricing-constants';

/**
 * PHASE 8.2: the contracts that ASK for a price.
 *
 * THERE IS NO AMOUNT IN EITHER OF THEM. A selection carries references, a user
 * count, a currency and a term — never a price, a discount, a tax or a total — so a
 * caller has nothing to forge: the amounts come from the version the server chose.
 * The bootstrap's global pipe runs with `whitelist: true` and
 * `forbidNonWhitelisted: true`, so an extra `unitPrice` in the body is a 422 rather
 * than a value that is quietly ignored (§8 and §13 of the 8.2 report).
 *
 * `licensedUsers` AND `contractMonths` ARE INTEGERS, deliberately. They are COUNTS:
 * a JS number is the right type for "how many" and the wrong type for "how much",
 * and the amounts they multiply live on the server.
 */

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

/** The same shape `PricingItem_ref_code_format` enforces in the database. */
const REF_CODE = PRICING_LIMITS.refCodePattern;
/** ISO-4217-shaped. Which codes EXIST is a database fact, checked on the server. */
export const CURRENCY_INPUT_PATTERN = /^[A-Z]{3}$/;

export class PricingSelectionDto {
  @ApiProperty({ description: 'The base package reference code', example: 'core', maxLength: 64 })
  @Transform(trim)
  @IsString()
  @Matches(REF_CODE, { message: 'packageCode must be a slug-shaped reference code' })
  packageCode!: string;

  @ApiPropertyOptional({
    description: 'Selected module reference codes',
    type: [String],
    maxItems: PRICING_LIMITS.maxModules,
  })
  @Transform(({ value }) =>
    Array.isArray(value) ? value.map((entry) => (typeof entry === 'string' ? entry.trim() : entry)) : value,
  )
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PRICING_LIMITS.maxModules)
  @IsString({ each: true })
  @Matches(REF_CODE, { each: true, message: 'each moduleCode must be a slug-shaped reference code' })
  moduleCodes?: string[];

  @ApiPropertyOptional({
    description: 'Selected professional-service reference codes',
    type: [String],
    maxItems: PRICING_LIMITS.maxServices,
  })
  @Transform(({ value }) =>
    Array.isArray(value) ? value.map((entry) => (typeof entry === 'string' ? entry.trim() : entry)) : value,
  )
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PRICING_LIMITS.maxServices)
  @IsString({ each: true })
  @Matches(REF_CODE, { each: true, message: 'each serviceCode must be a slug-shaped reference code' })
  serviceCodes?: string[];

  @ApiPropertyOptional({ description: 'Support-level reference code', maxLength: 64 })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @Matches(REF_CODE, { message: 'supportCode must be a slug-shaped reference code' })
  supportCode?: string;

  @ApiProperty({
    description: 'How many users the customer will license',
    minimum: PRICING_LIMITS.minLicensedUsers,
    maximum: PRICING_LIMITS.maxLicensedUsers,
  })
  @IsInt()
  @Min(PRICING_LIMITS.minLicensedUsers)
  @Max(PRICING_LIMITS.maxLicensedUsers)
  licensedUsers!: number;

  @ApiProperty({ description: 'The currency the customer wants to be quoted in', example: 'USD' })
  @Transform(upper)
  @IsString()
  @Matches(CURRENCY_INPUT_PATTERN, { message: 'currencyCode must be a three-letter currency code' })
  currencyCode!: string;

  @ApiPropertyOptional({
    description: 'The contract term the recurring total is projected over, in months',
    minimum: PRICING_LIMITS.minContractMonths,
    maximum: PRICING_LIMITS.maxContractMonths,
    default: 12,
  })
  @IsOptional()
  @IsInt()
  @Min(PRICING_LIMITS.minContractMonths)
  @Max(PRICING_LIMITS.maxContractMonths)
  contractMonths?: number;
}

/**
 * The PUBLIC contract. NOTE WHAT IS ABSENT: no catalogue code — a caller cannot
 * choose which price list prices it, because the server names that from
 * configuration — and no tenant, so a caller cannot choose whose terms apply. Both
 * absences are properties of the type, not of a check somebody could delete.
 */
export class PublicEstimateDto extends PricingSelectionDto {}

/** The INTERNAL contract: the same selection, plus the price list to price it from. */
export class InternalEstimateDto extends PricingSelectionDto {
  @ApiProperty({ description: 'The price list to price this selection from', maxLength: 64 })
  @Transform(trim)
  @IsString()
  @Matches(REF_CODE, { message: 'catalogCode must be a slug-shaped reference code' })
  catalogCode!: string;

  @ApiPropertyOptional({ description: 'The lead this estimate is being prepared for', maxLength: 64 })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(64)
  leadReference?: string;
}
