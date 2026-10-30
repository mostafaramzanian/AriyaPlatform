import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PRICING_LIMITS } from '../pricing-constants';
import { MONEY_INPUT_PATTERN, RATE_INPUT_PATTERN } from './pricing-admin.dto';

/**
 * PHASE 8.2: the ADMIN contracts for discounts, taxes, publication and listing.
 *
 * A PERCENT DISCOUNT IS A FRACTION, and the DTO says so in its example (`0.1250` =
 * 12.5%) because the alternative — accepting `12.5` and dividing by a hundred — is a
 * rule nobody can see at the call site. The database enforces the same reading with
 * a CHECK (`PricingDiscount_percent_is_fraction`).
 */

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;
const trimmedList = ({ value }: { value: unknown }) =>
  Array.isArray(value) ? value.map((entry) => (typeof entry === 'string' ? entry.trim() : entry)) : value;

const REF_CODE = PRICING_LIMITS.refCodePattern;
const ISO_INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

export class UpsertPricingDiscountDto {
  @ApiProperty({ description: 'Stable code for this rule', maxLength: 64 })
  @Transform(trim)
  @IsString()
  @Matches(REF_CODE, { message: 'code must be a slug-shaped reference code' })
  code!: string;

  @ApiProperty({ description: 'Label shown on a quotation', maxLength: 120 })
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  displayName!: string;

  @ApiProperty({
    description: 'PERCENT (a fraction: 0.1250 = 12.5%) or FIXED (an amount)',
    enum: ['PERCENT', 'FIXED'],
  })
  @Transform(upper)
  @IsIn(['PERCENT', 'FIXED'])
  kind!: 'PERCENT' | 'FIXED';

  @ApiProperty({ description: 'The fraction or the amount, as an exact decimal string', example: '0.1250' })
  @Transform(trim)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN, { message: 'value must be an exact decimal string' })
  value!: string;

  @ApiPropertyOptional({
    description: 'Which bucket it reduces. ALL means "the same rule applied to each bucket", not one sum.',
    enum: ['ONE_TIME', 'RECURRING', 'ALL'],
    default: 'ALL',
  })
  @Transform(upper)
  @IsOptional()
  @IsIn(['ONE_TIME', 'RECURRING', 'ALL'])
  appliesTo?: 'ONE_TIME' | 'RECURRING' | 'ALL';

  @ApiPropertyOptional({ description: 'Applies only from this licensed-user count', minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  minUsers?: number;

  @ApiPropertyOptional({
    description: 'Restrict to these reference codes; empty means every line in the bucket',
    type: [String],
  })
  @Transform(trimmedList)
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PRICING_LIMITS.maxModules)
  @IsString({ each: true })
  @Matches(REF_CODE, { each: true })
  appliesToRefs?: string[];
}

export class UpsertPricingTaxDto {
  @ApiProperty({ description: 'Stable code for this charge', maxLength: 64 })
  @Transform(trim)
  @IsString()
  @Matches(REF_CODE, { message: 'code must be a slug-shaped reference code' })
  code!: string;

  @ApiProperty({ description: 'Label shown on a quotation', maxLength: 120 })
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  displayName!: string;

  @ApiProperty({
    description: 'The rate as a fraction (0.090000 = 9%), not a percentage. A rate is not an amount.',
    example: '0.090000',
  })
  @Transform(trim)
  @IsString()
  @Matches(RATE_INPUT_PATTERN, { message: 'rate must be an exact decimal fraction' })
  rate!: string;

  @ApiPropertyOptional({
    description: 'Which bucket it applies to',
    enum: ['ONE_TIME', 'RECURRING', 'ALL'],
    default: 'ALL',
  })
  @Transform(upper)
  @IsOptional()
  @IsIn(['ONE_TIME', 'RECURRING', 'ALL'])
  appliesTo?: 'ONE_TIME' | 'RECURRING' | 'ALL';
}

export class PublishPricingVersionDto {
  @ApiPropertyOptional({
    description: "Effective from (ISO 8601), overriding the draft's value",
    example: '2026-11-01T00:00:00.000Z',
  })
  @IsOptional()
  @Matches(ISO_INSTANT_PATTERN, { message: 'effectiveFrom must be an ISO 8601 instant' })
  effectiveFrom?: string;

  @ApiPropertyOptional({
    description: 'Effective to, exclusive (ISO 8601)',
    example: '2027-11-01T00:00:00.000Z',
  })
  @IsOptional()
  @Matches(ISO_INSTANT_PATTERN, { message: 'effectiveTo must be an ISO 8601 instant' })
  effectiveTo?: string;

  @ApiPropertyOptional({ description: 'The approval this publication records', maxLength: 500 })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class ListEstimatesQueryDto {
  @ApiPropertyOptional({ description: 'How many to return (1-100)', minimum: 1, maximum: 100, default: 25 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ description: 'Which source to list', enum: ['PUBLIC', 'INTERNAL'] })
  @Transform(upper)
  @IsOptional()
  @IsIn(['PUBLIC', 'INTERNAL'])
  source?: 'PUBLIC' | 'INTERNAL';
}