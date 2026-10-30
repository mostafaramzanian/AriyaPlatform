import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, Min, MinLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PRICING_LIMITS } from '../pricing-constants';
import { MONEY_SCALE } from '../pricing-money';
import { MONEY_INPUT_PATTERN } from './pricing-admin.dto';

/**
 * PHASE 8.2: the ADMIN contract that says WHAT a version prices.
 *
 * MONEY ARRIVES AS A STRING — `"1250000.0000"`, matching the `Decimal(18, 4)` column
 * exactly. A JSON number here would put a binary float between an administrator's
 * intention and the price list, and `toMoney` refuses one outright.
 *
 * AN ITEM IS THE PRICE. There is no separate "module" row and "module price" row:
 * `refCode` IS the thing a request selects, and its `unitPrice` is what that
 * selection costs. A code with no item cannot be selected, which is why no estimate
 * can price something nobody priced.
 */

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;
const trimmedList = ({ value }: { value: unknown }) =>
  Array.isArray(value) ? value.map((entry) => (typeof entry === 'string' ? entry.trim() : entry)) : value;

const REF_CODE = PRICING_LIMITS.refCodePattern;

export class UpsertPricingItemDto {
  @ApiProperty({
    description: 'What this row is in the offer',
    enum: ['BASE_PACKAGE', 'MODULE', 'SERVICE', 'SUPPORT'],
  })
  @Transform(upper)
  @IsIn(['BASE_PACKAGE', 'MODULE', 'SERVICE', 'SUPPORT'])
  kind!: 'BASE_PACKAGE' | 'MODULE' | 'SERVICE' | 'SUPPORT';

  @ApiProperty({ description: 'The stable reference code a request selects', example: 'hr', maxLength: 64 })
  @Transform(trim)
  @IsString()
  @Matches(REF_CODE, { message: 'refCode must be a slug-shaped reference code' })
  refCode!: string;

  @ApiProperty({ description: 'Label shown on a quotation', maxLength: 120 })
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  displayName!: string;

  @ApiProperty({ description: 'How this row is charged', enum: ['PERPETUAL', 'SUBSCRIPTION', 'ONE_TIME'] })
  @Transform(upper)
  @IsIn(['PERPETUAL', 'SUBSCRIPTION', 'ONE_TIME'])
  chargeModel!: 'PERPETUAL' | 'SUBSCRIPTION' | 'ONE_TIME';

  @ApiPropertyOptional({
    description: 'Required for SUBSCRIPTION and absent otherwise — the database enforces the pairing.',
    enum: ['MONTHLY', 'ANNUAL'],
  })
  @Transform(upper)
  @IsOptional()
  @IsIn(['MONTHLY', 'ANNUAL'])
  recurrence?: 'MONTHLY' | 'ANNUAL';

  @ApiPropertyOptional({
    description: 'What the quantity means: FLAT is one unit, PER_LICENSED_USER multiplies by the licensed-user count',
    enum: ['FLAT', 'PER_LICENSED_USER'],
    default: 'FLAT',
  })
  @Transform(upper)
  @IsOptional()
  @IsIn(['FLAT', 'PER_LICENSED_USER'])
  quantityBasis?: 'FLAT' | 'PER_LICENSED_USER';

  @ApiProperty({
    description: `Unit price as an exact decimal string, at most ${MONEY_SCALE} decimals`,
    example: '1250000.0000',
  })
  @Transform(trim)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN, { message: 'unitPrice must be an exact decimal string (never a JSON number)' })
  unitPrice!: string;

  @ApiPropertyOptional({ description: 'Licensed users this row already includes', minimum: 0, default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  includedUsers?: number;

  @ApiPropertyOptional({ description: 'Lowest licensed-user count this row is sold at', minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  minUsers?: number;

  @ApiPropertyOptional({ description: 'Highest licensed-user count this row is sold at', minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxUsers?: number;

  @ApiPropertyOptional({ description: "What one unit is, in the operator's words", maxLength: 80 })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(80)
  unitLabel?: string;

  @ApiPropertyOptional({
    description:
      'Reference codes this row requires, from trusted configuration only. Nothing infers a dependency this omits.',
    type: [String],
  })
  @Transform(trimmedList)
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PRICING_LIMITS.maxModules)
  @IsString({ each: true })
  @Matches(REF_CODE, { each: true })
  requiresRefs?: string[];

  @ApiPropertyOptional({ description: 'Display order', default: 0 })
  @IsOptional()
  @IsInt()
  sortOrder?: number;
}