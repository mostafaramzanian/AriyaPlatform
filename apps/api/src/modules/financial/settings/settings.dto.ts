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
  MinLength,
  ValidateNested,
} from 'class-validator';
import { MAX_JALALI_YEAR, MIN_JALALI_YEAR } from '../../../calendar/jalali.util';
import {
  FINANCIAL_CALENDAR_SYSTEMS,
  FINANCIAL_CONFIGURATION_SCOPES,
  FINANCIAL_CONFIGURATION_STATUSES,
  FINANCIAL_CURRENCY_CODE_PATTERN,
  FINANCIAL_CURRENCY_DISPLAY_POLICIES,
  FINANCIAL_EXCHANGE_RATE_ENTRY_MODES,
  FINANCIAL_FISCAL_PERIOD_COUNTS,
  FINANCIAL_MAX_CURRENCIES,
  FINANCIAL_MAX_DECIMAL_PRECISION,
  FINANCIAL_NUMBER_FORMATS,
} from './settings';

/**
 * FS-1 — FINANCIAL SETTINGS: the wire contract of the configuration routes.
 *
 * WHY THE BOUNDS ARE MIRRORED HERE INSTEAD OF BEING LEFT TO THE DATABASE
 * --------------------------------------------------------------------
 * Every maximum below is the width of the column the value lands in (`VARCHAR(200)`,
 * `VARCHAR(500)`), and every closed list is the enum the column uses. Without a DTO bound a
 * long value reaches Postgres and returns as a driver error — a 500 for what is a client
 * mistake, with no field name attached. With the bound here it is a 400 naming the field, and
 * the database constraint stays the last line of defence rather than the only one — the same
 * rule `check-request.dto.ts` states for the request surface.
 *
 * WHAT IS NOT ON THE WIRE: `tenantId` (from `resolveFinancialActor`), `versionNumber`
 * (server-assigned), `status` (the routes own each transition), `effectiveFrom` on anything
 * except the publish route, `effectiveTo`/`supersededById` (written by the publish of a
 * SUCCESSOR and by nothing else), and the `createdBy`/`validatedBy`/`publishedBy` actor
 * columns. The global pipe's `whitelist` + `forbidNonWhitelisted` turns a stated one into a
 * typed refusal naming the field, which is the difference between a configuration API and a
 * way to write somebody else's audit stamp.
 *
 * SCOPE-SPECIFIC ROUTES, NOT A DISCRIMINATED UNION: `/entity-settings/versions` and
 * `/fiscal-calendar/versions` are separate because the two payloads share no field. A union
 * body would need a `scope` discriminator plus a validator that switches on it — three
 * mechanisms where two routes and two classes say the same thing plainly enough that the pipe
 * itself enforces it.
 */

/** One currency the entity works with. `isBase` is optional; the domain requires exactly one. */
export class FinancialCurrencyDto {
  @Matches(FINANCIAL_CURRENCY_CODE_PATTERN, {
    message: 'code must be a three-letter ISO 4217 code (e.g. IRR)',
  })
  code!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(100)
  label!: string;

  @IsOptional()
  @IsBoolean()
  isBase?: boolean;
}

/**
 * The base-financial-configuration payload — the fields an `ENTITY_SETTINGS` version stores.
 *
 * `baseCurrency` and `displayCurrency` are stated as ISO codes and NOT defaulted: «ریال» or
 * «تومان» is the owner's decision (`IRR` / `IRT`), and a default would silently pick one for
 * every tenant that never revisited the screen.
 */
export class FinancialEntitySettingsFieldsDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  legalName!: string;

  @Matches(FINANCIAL_CURRENCY_CODE_PATTERN, {
    message: 'baseCurrency must be a three-letter ISO 4217 code (e.g. IRR)',
  })
  baseCurrency!: string;

  @Matches(FINANCIAL_CURRENCY_CODE_PATTERN, {
    message: 'displayCurrency must be a three-letter ISO 4217 code (e.g. IRR)',
  })
  displayCurrency!: string;

  @IsIn(FINANCIAL_CURRENCY_DISPLAY_POLICIES)
  currencyDisplayPolicy!: (typeof FINANCIAL_CURRENCY_DISPLAY_POLICIES)[number];

  @IsInt()
  @Min(0)
  @Max(FINANCIAL_MAX_DECIMAL_PRECISION)
  decimalPrecision!: number;

  @IsIn(FINANCIAL_NUMBER_FORMATS)
  numberFormat!: (typeof FINANCIAL_NUMBER_FORMATS)[number];

  @IsIn(FINANCIAL_CALENDAR_SYSTEMS)
  calendarSystem!: (typeof FINANCIAL_CALENDAR_SYSTEMS)[number];

  @IsIn(FINANCIAL_EXCHANGE_RATE_ENTRY_MODES)
  exchangeRateEntryMode!: (typeof FINANCIAL_EXCHANGE_RATE_ENTRY_MODES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(200)
  activeBranchName?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(FINANCIAL_MAX_CURRENCIES)
  @ValidateNested({ each: true })
  @Type(() => FinancialCurrencyDto)
  currencies?: FinancialCurrencyDto[];
}

/** The create/update body of a base-configuration version. `notes` belongs to the VERSION. */
export class UpsertFinancialEntitySettingsDto extends FinancialEntitySettingsFieldsDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string | null;
}

/**
 * The fiscal-calendar payload.
 *
 * The year is stated in JALALI components (`1404`, month `1`..`12`, day `1`..`31`) because that
 * is what the owner reads on the screen and what the platform's calendar computes in; the
 * domain then checks the day against `jalaliMonthLength` for THAT year, which is the only
 * honest way to know whether Esfand has 29 or 30 days.
 */
export class FinancialFiscalCalendarFieldsDto {
  @IsInt()
  @Min(MIN_JALALI_YEAR)
  @Max(MAX_JALALI_YEAR)
  fiscalYear!: number;

  @IsInt()
  @Min(1)
  @Max(12)
  startMonth!: number;

  @IsInt()
  @Min(1)
  @Max(31)
  startDay!: number;

  @IsIn(FINANCIAL_FISCAL_PERIOD_COUNTS)
  periodCount!: number;

  @IsOptional()
  @IsBoolean()
  hasAdjustmentPeriod?: boolean;
}

/** The create/update body of a fiscal-calendar version. */
export class UpsertFinancialFiscalCalendarDto extends FinancialFiscalCalendarFieldsDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string | null;
}

/**
 * The publish body: WHEN the version takes effect.
 *
 * `YYYY-MM-DD`, not an instant and not a Jalali string. The column is `DATE`, the domain
 * converts it to UTC midnight, and the same value therefore means the same day in every
 * timezone — see `parseEffectiveDate` for the off-by-one this prevents. A Jalali input is a
 * PRESENTATION concern the web form converts; the contract keeps one unambiguous shape.
 */
export class PublishFinancialConfigurationDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'effectiveFrom must be stated as YYYY-MM-DD',
  })
  effectiveFrom!: string;
}

/** The list filter: an optional scope and an optional status, both closed lists. */
export class ListFinancialConfigurationVersionsQueryDto {
  @IsOptional()
  @IsIn(FINANCIAL_CONFIGURATION_SCOPES)
  scope?: (typeof FINANCIAL_CONFIGURATION_SCOPES)[number];

  @IsOptional()
  @IsIn(FINANCIAL_CONFIGURATION_STATUSES)
  status?: (typeof FINANCIAL_CONFIGURATION_STATUSES)[number];
}

/** The `current` filter: which scope's in-force version is being asked for. */
export class FinancialConfigurationScopeQueryDto {
  @IsIn(FINANCIAL_CONFIGURATION_SCOPES)
  scope!: (typeof FINANCIAL_CONFIGURATION_SCOPES)[number];
}