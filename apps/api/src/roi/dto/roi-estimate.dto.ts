import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ROI_ACTIVITY_GROUPS,
  ROI_COST_CATEGORIES,
  ROI_DEFAULT_EVALUATION_YEARS,
  ROI_INPUT_CONFIDENCE,
  ROI_LIMITS,
} from '../roi-constants';
import { ROI_OTHER_BENEFIT_BASES } from '../roi-input';
import { ROI_CURRENCY_PATTERN, ROI_HOURS_PATTERN, ROI_MONEY_PATTERN, ROI_RATE_PATTERN } from '../roi-money';

/**
 * PHASE 8.3 §4/§13: the ROI REQUEST CONTRACT.
 *
 * THIS FILE IS THE PUBLIC PERIMETER. The bootstrap's global `ValidationPipe` runs with
 * `whitelist: true` and `forbidNonWhitelisted: true`, so a field that is not declared here is a 422
 * rather than a value somebody quietly ignored — which makes the DTO the place where "what may a
 * visitor send?" is answered once, in a form a reviewer can read.
 *
 * WHAT IS NOT IN IT, ON PURPOSE:
 *   - no amount that could be a PRICE. `implementationCost.oneTimeAmount` exists only under
 *     `source: CUSTOMER_ESTIMATE`, where the response labels it as the customer's own estimate, and
 *     `source: VERIFIED_PRICE` refuses any amount at all — the number then comes from the published
 *     price list through the adapter. A caller cannot overwrite an authoritative price (§8/§13);
 *   - no catalogue code, no tenant, no user id: the price list is server configuration, exactly as
 *     PHASE 8.2 established;
 *   - no discount, tax or currency-conversion field. This engine converts nothing (§5);
 *   - no name, email or telephone number. §9 forbids collecting personal data this feature has no
 *     use for, and a calculation needs none.
 *
 * EVERY MONEY FIELD IS A DECIMAL STRING, not a number: `"1250"` or `"1250.5"`. A JS float cannot
 * hold `0.1 + 0.2`, and a business case is not where that should be discovered. `@Matches` refuses
 * the wire shape early; `roi-money.ts` refuses it again, exactly, for a caller that reaches the
 * service directly.
 */

export class RoiOrganizationDto {
  @ApiPropertyOptional({ description: 'The size band the public form already collects', maxLength: 20 })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  companySize?: string;

  @ApiPropertyOptional({ description: 'Departments, sites or business units in scope', minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(ROI_LIMITS.maxDepartments)
  departments?: number;

  @ApiPropertyOptional({ description: 'How many systems are being evaluated for consolidation', minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(ROI_LIMITS.maxSystemCosts)
  systemsUnderEvaluation?: number;

  @ApiPropertyOptional({ description: 'Module slugs under consideration', type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ROI_LIMITS.maxModules)
  @IsString({ each: true })
  @Matches(ROI_LIMITS.refCodePattern, { each: true, message: 'each module must be a slug-shaped code' })
  modules?: string[];

  @ApiPropertyOptional({ description: 'Annual transaction volume, when the customer knows it', minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(ROI_LIMITS.maxErrorCount)
  annualTransactionVolume?: number;
}

export class RoiLaborProcessDto {
  @ApiProperty({ description: 'Stable slug for this process; unique in the request', maxLength: 64 })
  @IsString()
  @Matches(ROI_LIMITS.refCodePattern, { message: 'code must be a slug-shaped reference code' })
  code!: string;

  @ApiPropertyOptional({ description: "The customer's own label for the process; display only", maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  label?: string;

  @ApiProperty({ description: 'Which closed activity group this process belongs to', enum: ROI_ACTIVITY_GROUPS })
  @IsIn([...ROI_ACTIVITY_GROUPS])
  activityGroup!: (typeof ROI_ACTIVITY_GROUPS)[number];

  @ApiProperty({ description: 'People who spend time on this process', minimum: 0 })
  @IsInt()
  @Min(0)
  @Max(ROI_LIMITS.maxPeoplePerProcess)
  peopleInvolved!: number;

  @ApiProperty({ description: 'Hours per person per month, as a decimal string', example: '18' })
  @IsString()
  @Matches(ROI_HOURS_PATTERN, {
    message: 'hoursPerPersonPerMonth must be a non-negative decimal with up to 2 decimals',
  })
  hoursPerPersonPerMonth!: string;

  @ApiProperty({ description: 'Realisable share of those hours, as a decimal fraction', example: '0.25' })
  @IsString()
  @Matches(ROI_RATE_PATTERN, { message: 'realizableSavingsRate must be a decimal fraction such as 0.25' })
  realizableSavingsRate!: string;

  @ApiProperty({ description: 'Loaded hourly labour cost, as a decimal string', example: '850000' })
  @IsString()
  @Matches(ROI_MONEY_PATTERN, { message: 'loadedHourlyCost must be an exact decimal amount' })
  loadedHourlyCost!: string;

  @ApiProperty({ description: "Where the customer's figures came from", enum: ROI_INPUT_CONFIDENCE })
  @IsIn([...ROI_INPUT_CONFIDENCE])
  confidence!: (typeof ROI_INPUT_CONFIDENCE)[number];
}

export class RoiSystemCostDto {
  @ApiProperty({ description: 'Stable slug for this system; unique in the request', maxLength: 64 })
  @IsString()
  @Matches(ROI_LIMITS.refCodePattern, { message: 'code must be a slug-shaped reference code' })
  code!: string;

  @ApiPropertyOptional({ description: "The customer's own label; display only", maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  label?: string;

  @ApiProperty({ description: 'What kind of recurring cost this is', enum: ROI_COST_CATEGORIES })
  @IsIn([...ROI_COST_CATEGORIES])
  category!: (typeof ROI_COST_CATEGORIES)[number];

  @ApiProperty({ description: 'Annual cost as a decimal string', example: '42000000' })
  @IsString()
  @Matches(ROI_MONEY_PATTERN, { message: 'annualAmount must be an exact decimal amount' })
  annualAmount!: string;

  @ApiProperty({
    description: 'Share of this cost the customer expects to stop paying (1 = retired, 0 = retained)',
    example: '1',
  })
  @IsString()
  @Matches(ROI_RATE_PATTERN, { message: 'avoidableRate must be a decimal fraction such as 1 or 0.4' })
  avoidableRate!: string;

  @ApiProperty({ description: "Where the customer's figure came from", enum: ROI_INPUT_CONFIDENCE })
  @IsIn([...ROI_INPUT_CONFIDENCE])
  confidence!: (typeof ROI_INPUT_CONFIDENCE)[number];
}

/**
 * §4D — rework. NOTE THE ABSENCE OF A DEFAULT: `avoidableReworkRate` is REQUIRED, and the service
 * refuses a rework block that states neither a total annual cost nor the two figures that produce
 * one. There is no "assume 20% fewer errors" here, because that would be a productivity claim.
 */
export class RoiReworkDto {
  @ApiPropertyOptional({ description: 'Which declared system cost these errors belong to', maxLength: 64 })
  @IsOptional()
  @IsString()
  @Matches(ROI_LIMITS.refCodePattern, { message: 'systemCode must be a slug-shaped reference code' })
  systemCode?: string;

  @ApiPropertyOptional({ description: 'Total annual rework cost, as a decimal string', example: '9000000' })
  @IsOptional()
  @IsString()
  @Matches(ROI_MONEY_PATTERN, { message: 'currentAnnualReworkCost must be an exact decimal amount' })
  currentAnnualReworkCost?: string;

  @ApiPropertyOptional({ description: 'Annual error count, when the cost is derived instead', minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(ROI_LIMITS.maxErrorCount)
  currentAnnualErrorCount?: number;

  @ApiPropertyOptional({ description: 'Average financial impact per error, as a decimal string', example: '1500000' })
  @IsOptional()
  @IsString()
  @Matches(ROI_MONEY_PATTERN, { message: 'averageImpactPerError must be an exact decimal amount' })
  averageImpactPerError?: string;

  @ApiProperty({ description: 'Share of that rework the customer expects to avoid', example: '0.6' })
  @IsString()
  @Matches(ROI_RATE_PATTERN, { message: 'avoidableReworkRate must be a decimal fraction such as 0.6' })
  avoidableReworkRate!: string;

  @ApiProperty({ description: "Where the customer's figure came from", enum: ROI_INPUT_CONFIDENCE })
  @IsIn([...ROI_INPUT_CONFIDENCE])
  confidence!: (typeof ROI_INPUT_CONFIDENCE)[number];
}

export class RoiOtherBenefitDto {
  @ApiProperty({ description: 'Stable slug for this benefit; unique in the request', maxLength: 64 })
  @IsString()
  @Matches(ROI_LIMITS.refCodePattern, { message: 'code must be a slug-shaped reference code' })
  code!: string;

  @ApiPropertyOptional({ description: "The customer's own label; display only", maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  label?: string;

  @ApiProperty({ description: 'What kind of benefit this is', enum: ROI_OTHER_BENEFIT_BASES })
  @IsIn([...ROI_OTHER_BENEFIT_BASES])
  basis!: (typeof ROI_OTHER_BENEFIT_BASES)[number];

  @ApiProperty({ description: 'Annual amount as a decimal string', example: '12000000' })
  @IsString()
  @Matches(ROI_MONEY_PATTERN, { message: 'annualAmount must be an exact decimal amount' })
  annualAmount!: string;

  @ApiProperty({ description: "Where the customer's figure came from", enum: ROI_INPUT_CONFIDENCE })
  @IsIn([...ROI_INPUT_CONFIDENCE])
  confidence!: (typeof ROI_INPUT_CONFIDENCE)[number];
}

/**
 * What Aria is asked to price — the SAME shape PHASE 8.2's public estimate accepts, and deliberately
 * without a catalogue code or a tenant: the price list is server configuration, so a caller cannot
 * name one, and there is no field here that could carry a price if it tried.
 */
export class RoiPricingSelectionDto {
  @ApiProperty({ description: 'The base package reference code', example: 'core', maxLength: 64 })
  @IsString()
  @Matches(ROI_LIMITS.refCodePattern, { message: 'packageCode must be a slug-shaped reference code' })
  packageCode!: string;

  @ApiPropertyOptional({ description: 'Selected module reference codes', type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ROI_LIMITS.maxModules)
  @IsString({ each: true })
  @Matches(ROI_LIMITS.refCodePattern, { each: true, message: 'each moduleCode must be a slug-shaped reference code' })
  moduleCodes?: string[];

  @ApiPropertyOptional({ description: 'Selected professional-service reference codes', type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ROI_LIMITS.maxModules)
  @IsString({ each: true })
  @Matches(ROI_LIMITS.refCodePattern, { each: true, message: 'each serviceCode must be a slug-shaped reference code' })
  serviceCodes?: string[];

  @ApiPropertyOptional({ description: 'Support-level reference code', maxLength: 64 })
  @IsOptional()
  @IsString()
  @Matches(ROI_LIMITS.refCodePattern, { message: 'supportCode must be a slug-shaped reference code' })
  supportCode?: string;

  @ApiProperty({ description: 'How many users the customer would license', minimum: 1 })
  @IsInt()
  @Min(1)
  @Max(ROI_LIMITS.maxPeoplePerProcess)
  licensedUsers!: number;

  @ApiPropertyOptional({ description: 'The contract term the recurring total is projected over, in months' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(ROI_LIMITS.maxEvaluationPeriodYears * 12)
  contractMonths?: number;
}

/** The three answers a caller may give about the commercial cost (see the file comment). */
export const ROI_COST_BASIS_SOURCES = ['NONE', 'CUSTOMER_ESTIMATE', 'VERIFIED_PRICE'] as const;

export class RoiImplementationCostDto {
  @ApiProperty({
    description:
      'NONE = no commercial cost is in scope; CUSTOMER_ESTIMATE = the caller states its own figure; VERIFIED_PRICE = ask Aria to price a configuration from the published price list',
    enum: ROI_COST_BASIS_SOURCES,
  })
  @IsIn([...ROI_COST_BASIS_SOURCES])
  source!: (typeof ROI_COST_BASIS_SOURCES)[number];

  @ApiPropertyOptional({
    description:
      'One-time cost as a decimal string. Permitted ONLY with source CUSTOMER_ESTIMATE, and labelled as the customer\'s own estimate in the response.',
    example: '2500000000',
  })
  @IsOptional()
  @IsString()
  @Matches(ROI_MONEY_PATTERN, { message: 'oneTimeAmount must be an exact decimal amount' })
  oneTimeAmount?: string;

  @ApiPropertyOptional({
    description:
      "The platform's recurring charge per year, as a decimal string. Permitted ONLY with source CUSTOMER_ESTIMATE. State it once: it may not also appear under recurringCosts.",
    example: '400000000',
  })
  @IsOptional()
  @IsString()
  @Matches(ROI_MONEY_PATTERN, { message: 'annualRecurringAmount must be an exact decimal amount' })
  annualRecurringAmount?: string;

  @ApiPropertyOptional({
    description:
      "The same charge per MONTH, as a decimal string. Mutually exclusive with annualRecurringAmount, and normalised to annual by exactly one multiplication.",
    example: '33000000',
  })
  @IsOptional()
  @IsString()
  @Matches(ROI_MONEY_PATTERN, { message: 'monthlyRecurringAmount must be an exact decimal amount' })
  monthlyRecurringAmount?: string;

  @ApiPropertyOptional({
    description: 'Required with source VERIFIED_PRICE, and refused with any other source.',
    type: RoiPricingSelectionDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => RoiPricingSelectionDto)
  pricingSelection?: RoiPricingSelectionDto;
}

/**
 * §4F — the recurring costs the customer expects to KEEP paying, other than the platform agreement,
 * which is stated once in `implementationCost`.
 *
 * SUBSCRIPTION AND SUPPORT ARE ABSENT ON PURPOSE. They are the platform's own recurring charge; a
 * second field for them would be a second way to subtract the same money, and the strongest form of
 * that rule is a contract where the double count cannot be written down at all.
 *
 * EVERY NAME CARRIES ITS PERIOD, and the pairs are mutually exclusive: stating hosting both monthly
 * and annually is `ROI_PERIOD_AMBIGUOUS` rather than a guess about which one was meant. A monthly
 * figure is normalised to annual by exactly one multiplication.
 */
export class RoiRecurringCostsDto {
  @ApiPropertyOptional({ description: 'Monthly hosting cost as a decimal string', example: '2000000' })
  @IsOptional()
  @IsString()
  @Matches(ROI_MONEY_PATTERN, { message: 'hostingMonthlyAmount must be an exact decimal amount' })
  hostingMonthlyAmount?: string;

  @ApiPropertyOptional({ description: 'Annual hosting cost as a decimal string', example: '24000000' })
  @IsOptional()
  @IsString()
  @Matches(ROI_MONEY_PATTERN, { message: 'hostingAnnualAmount must be an exact decimal amount' })
  hostingAnnualAmount?: string;

  @ApiPropertyOptional({ description: 'Monthly operational administration cost as a decimal string' })
  @IsOptional()
  @IsString()
  @Matches(ROI_MONEY_PATTERN, { message: 'operationalAdminMonthlyAmount must be an exact decimal amount' })
  operationalAdminMonthlyAmount?: string;

  @ApiPropertyOptional({ description: 'Annual operational administration cost as a decimal string' })
  @IsOptional()
  @IsString()
  @Matches(ROI_MONEY_PATTERN, { message: 'operationalAdminAnnualAmount must be an exact decimal amount' })
  operationalAdminAnnualAmount?: string;

  @ApiPropertyOptional({ description: 'Any other annual recurring cost, as a decimal string' })
  @IsOptional()
  @IsString()
  @Matches(ROI_MONEY_PATTERN, { message: 'otherAnnualAmount must be an exact decimal amount' })
  otherAnnualAmount?: string;
}

/**
 * One scenario's own rate, when the caller has a better number than the configured spread.
 *
 * PROVIDING THIS IS THE EXPLICIT FORM OF "do not present a savings percentage as product
 * performance" (§6): the multiplication is the caller's, the response records it as
 * `CALLER_SUPPLIED_SCENARIO_RATE`, and the rate it applies to is still the caller's own.
 */
export class RoiScenarioOverrideDto {
  @ApiPropertyOptional({
    description: 'Factor applied to the caller\'s own realisable rates for this scenario',
    example: '0.5',
  })
  @IsOptional()
  @IsString()
  @Matches(ROI_RATE_PATTERN, { message: 'laborSavingsRateMultiplier must be a decimal fraction such as 0.5' })
  laborSavingsRateMultiplier?: string;
}

export class RoiScenarioOverridesDto {
  @ApiPropertyOptional({ type: RoiScenarioOverrideDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RoiScenarioOverrideDto)
  conservative?: RoiScenarioOverrideDto;

  @ApiPropertyOptional({ type: RoiScenarioOverrideDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RoiScenarioOverrideDto)
  expected?: RoiScenarioOverrideDto;

  @ApiPropertyOptional({ type: RoiScenarioOverrideDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RoiScenarioOverrideDto)
  optimistic?: RoiScenarioOverrideDto;
}

/** The ROOT contract. `implementationCost` is the only REQUIRED block, and its `source` decides. */
export class RoiEstimateDto {
  @ApiProperty({ description: 'The currency the estimate is reported in', example: 'USD' })
  @IsString()
  @Matches(ROI_CURRENCY_PATTERN, { message: 'currencyCode must be a three-letter currency code' })
  currencyCode!: string;

  @ApiPropertyOptional({
    description: `The evaluation period in whole years (default ${ROI_DEFAULT_EVALUATION_YEARS})`,
    minimum: ROI_LIMITS.minEvaluationPeriodYears,
    maximum: ROI_LIMITS.maxEvaluationPeriodYears,
  })
  @IsOptional()
  @IsInt()
  @Min(ROI_LIMITS.minEvaluationPeriodYears)
  @Max(ROI_LIMITS.maxEvaluationPeriodYears)
  evaluationPeriodYears?: number;

  @ApiPropertyOptional({ type: RoiOrganizationDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RoiOrganizationDto)
  organization?: RoiOrganizationDto;

  @ApiPropertyOptional({ type: [RoiLaborProcessDto], maxItems: ROI_LIMITS.maxLaborProcesses })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ROI_LIMITS.maxLaborProcesses)
  @ValidateNested({ each: true })
  @Type(() => RoiLaborProcessDto)
  laborProcesses?: RoiLaborProcessDto[];

  @ApiPropertyOptional({ type: [RoiSystemCostDto], maxItems: ROI_LIMITS.maxSystemCosts })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ROI_LIMITS.maxSystemCosts)
  @ValidateNested({ each: true })
  @Type(() => RoiSystemCostDto)
  systemCosts?: RoiSystemCostDto[];

  @ApiPropertyOptional({ type: RoiReworkDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RoiReworkDto)
  rework?: RoiReworkDto;

  @ApiPropertyOptional({ type: [RoiOtherBenefitDto], maxItems: ROI_LIMITS.maxLaborProcesses })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ROI_LIMITS.maxLaborProcesses)
  @ValidateNested({ each: true })
  @Type(() => RoiOtherBenefitDto)
  otherAnnualBenefits?: RoiOtherBenefitDto[];

  @ApiProperty({ type: RoiImplementationCostDto })
  @ValidateNested()
  @Type(() => RoiImplementationCostDto)
  implementationCost!: RoiImplementationCostDto;

  @ApiPropertyOptional({
    type: RoiRecurringCostsDto,
    description: 'OMITTING THIS WITHHOLDS THE FULL ROI: an undeclared cost stream is not a zero one',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => RoiRecurringCostsDto)
  recurringCosts?: RoiRecurringCostsDto;

  @ApiPropertyOptional({ type: RoiScenarioOverridesDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RoiScenarioOverridesDto)
  scenarioOverrides?: RoiScenarioOverridesDto;

  @ApiPropertyOptional({
    description:
      'Required to be true when two labour processes claim savings in the same activity group; without it that request is refused as a probable double count',
  })
  @IsOptional()
  @IsBoolean()
  overlappingLaborAcknowledged?: boolean;
}

/**
 * The PUBLIC contract. It is the same class on purpose: unlike PHASE 8.2's estimate — where the
 * internal form may name a catalogue code and the public one may not — an ROI request has nothing
 * internal to hide, because it can never name a price list, a tenant or a user in the first place.
 * Keeping the two names distinct leaves room for an internal variant later without changing the
 * public shape, and it is what the controller imports.
 */
export class PublicRoiEstimateDto extends RoiEstimateDto {}