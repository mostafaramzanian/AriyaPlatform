import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { FINANCIAL_AMOUNT_SOURCE, type FinancialAmountSource } from './financial-policy';

/**
 * THE WIRE CONTRACT of the policy routes.
 *
 * WHY THE BOUNDS ARE HERE AND NOT IN THE SERVICE. Every maximum is the width of the value the
 * engine will hold, and every closed list is an enum the domain uses. Without a bound, a long
 * string or a typo'd amount source reaches the engine and comes back as a 500 with no field
 * name; with it, the answer is a 400 naming the field — the rule `settings.dto.ts` states.
 *
 * WHAT IS NOT ON THE WIRE: `tenantId` (from `resolveFinancialActor`), any actor id, any
 * configuration version id, and any "publish" or "persist" instruction. There is no field a
 * caller could set to make a simulation real, which is the point of §A.4's prohibition.
 */

/** A uuid, in the only shape the engine compares against `@db.Uuid` columns. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `YYYY-MM-DD` — the column is `DATE`, so a day is what the contract carries. */
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** An exact decimal, never a float literal. The engine's arithmetic is on strings. */
const DECIMAL = /^-?\d+(\.\d+)?$/;
/** ISO 4217. */
const CURRENCY = /^[A-Z]{3}$/;

/** One dimension triple a line states. `levelOrdinal` is optional: the published level states it. */
export class PolicyDimensionDto {
  @Matches(UUID, { message: 'levelIdentityId must be a uuid' })
  levelIdentityId!: string;

  @Matches(UUID, { message: 'valueId must be a uuid' })
  valueId!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(6)
  levelOrdinal?: number;
}

/** One side of a mapping. The side is stated; it is never inferred from the account nature. */
export class PolicyMappingLineDto {
  @IsIn(['DEBIT', 'CREDIT'])
  role!: 'DEBIT' | 'CREDIT';

  @Matches(UUID, { message: 'accountIdentityId must be a uuid' })
  accountIdentityId!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => PolicyDimensionDto)
  dimensions?: PolicyDimensionDto[];
}

/** The rounding policy a mapping declares, when it declares one (§D). */
export class PolicyRoundingDto {
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  policy!: string;

  @Matches(CURRENCY, { message: 'currencyCode must be a three-letter ISO 4217 code' })
  currencyCode!: string;

  @IsOptional()
  @Matches(UUID, { message: 'differenceAccountIdentityId must be a uuid' })
  differenceAccountIdentityId?: string | null;
}

/** The overview's reference day. Optional: today, in UTC, when omitted. */
export class FinancialPolicyOverviewQueryDto {
  @IsOptional()
  @Matches(DAY, { message: 'asOf must be stated as YYYY-MM-DD' })
  asOf?: string;
}

/**
 * The candidate mapping, plus the two facts a DRY RUN needs that a rule does not carry: the day
 * and the document's own amount and currency.
 */
export class ValidateEventAccountMappingDto {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  schemaVersion!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(64)
  sourceContext!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(64)
  sourceType!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(64)
  sourceState!: string;

  @Matches(UUID, { message: 'journalId must be the register uuid the posting enters' })
  journalId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  ruleVersion!: string;

  @IsIn(FINANCIAL_AMOUNT_SOURCE)
  amountSource!: FinancialAmountSource;

  @Matches(DAY, { message: 'effectiveFrom must be stated as YYYY-MM-DD' })
  effectiveFrom!: string;

  @IsOptional()
  @Matches(DAY, { message: 'effectiveTo must be stated as YYYY-MM-DD or null' })
  effectiveTo?: string | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => PolicyRoundingDto)
  rounding?: PolicyRoundingDto | null;

  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(24)
  @ValidateNested({ each: true })
  @Type(() => PolicyMappingLineDto)
  lines!: PolicyMappingLineDto[];

  @Matches(DAY, { message: 'businessDate must be stated as YYYY-MM-DD' })
  businessDate!: string;

  @Matches(DECIMAL, { message: 'amount must be an exact decimal string' })
  amount!: string;

  @Matches(CURRENCY, { message: 'documentCurrencyCode must be a three-letter ISO 4217 code' })
  documentCurrencyCode!: string;
}