import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  FINANCIAL_CHART_NATURES,
  FINANCIAL_CHART_SEPARATORS,
  FINANCIAL_MAX_ACCOUNT_CODE_LENGTH,
  FINANCIAL_MAX_ACCOUNT_TIERS,
  FINANCIAL_MAX_TIER_CODE_LENGTH,
  FINANCIAL_MIN_ACCOUNT_TIERS,
} from './chart';

/**
 * FS-2A / C3 — FINANCIAL CHART OF ACCOUNTS: the wire contract of the chart routes.
 *
 * A TRANSPORT BOUNDARY, NOT A SECOND DOMAIN. Every class below answers exactly three questions —
 * is this field present, is it the right KIND, and is it within the width of the column it will
 * land in — and then hands the value to `FinancialChartService`. Not one accounting rule is
 * restated here:
 *
 *   * whether a code is legal is `normalizeAccountCode`'s (C1), which FOLDS Persian digits before
 *     judging, so a DTO `Matches(/^[0-9]+$/)` would have refused «۱۰۱۰» — an input the domain
 *     deliberately accepts. The bound here is the column's width and nothing else;
 *   * whether a ladder is legal (contiguous ordinals from 1, strictly increasing lengths, one
 *     posting-capable rung) is `checkChartLadder`'s;
 *   * whether a tree is legal is `evaluateChartStructure`'s.
 *
 * THE THREE FIELDS DELIBERATELY NOT ON THE WIRE, each for its own reason:
 *
 *   * `tenantId` — `resolveFinancialActor` is the only source, the rule every Financial DTO
 *     follows. The global pipe's `whitelist` + `forbidNonWhitelisted` turns a stated one into a
 *     typed 400 naming the field instead of a silently ignored "isolation" field.
 *   * `tierId` — §4.4.1 lists it on `CreateChartAccountDto`, and C2 DERIVES the tier instead
 *     (`addAccount`: a root is ordinal 1 and a child is its parent's plus one). A client-stated
 *     tier could disagree with the parent chain, which is the one inconsistency the derivation
 *     exists to make impossible; accepting it here and ignoring it would be worse than refusing
 *     it, because the caller would believe it took effect.
 *   * `parentAccountId` — §4.4.1's name for the parent link. The service addresses accounts by
 *     `stableId` (`FinancialAccountIdentity.id`) everywhere — the PATCH route's `:stableId`, the
 *     view's `parentStableId`, C1's `parentStableId` — while the schema's self-FK stores a ROW id
 *     no client ever sees. One name for one identifier: `parentStableId`.
 *
 * WHAT IS NOT ON THE WIRE BECAUSE NO ROUTE OWNS IT (C4 / FS-2B): `status`, `versionNumber`,
 * `effectiveFrom`, `effectiveTo`, `supersededById` — FS-1's four lifecycle routes own the
 * transitions, and this phase leaves `validate`/`publish` untouched. A chart DTO that accepted
 * `status` would be a second way to certify a version, which is exactly the boundary C3 must not
 * cross (brief §7).
 */
/* ------------------------------------------------------------------------------------------------
 * The version payload — §4.4.1's `CreateFinancialChartVersionDto` / `UpdateFinancialChartPayloadDto`
 * ---------------------------------------------------------------------------------------------- */

/**
 * The fields a chart version's payload carries, shared by the create and update bodies.
 *
 * A base class, so the two bodies differ only where they genuinely differ: creation may state a
 * `cloneFromVersionId`, and an update carries the compare-and-set stamp. Splitting the metadata
 * itself would duplicate seven decorators and let the two routes drift.
 */
export class FinancialChartPayloadFieldsDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string | null;

  /** The rung count. 1..6 is §4.3 row 1, and the column's CHECK agrees with it. */
  @IsInt()
  @Min(FINANCIAL_MIN_ACCOUNT_TIERS)
  @Max(FINANCIAL_MAX_ACCOUNT_TIERS)
  tierCount!: number;

  /**
   * The character between code segments. `''` is a LEGAL value — a chart whose codes run
   * together — which is why this is `@IsIn` over the tuple and not a `@MinLength(1)`.
   */
  @IsOptional()
  @IsIn(FINANCIAL_CHART_SEPARATORS)
  separator?: (typeof FINANCIAL_CHART_SEPARATORS)[number];

  /**
   * The PIN: the `ANALYTICAL_DIMENSIONS` version this chart is validated against (§5.8).
   *
   * `null` IS MEANINGFUL AND DIFFERENT FROM OMITTED on the update route: omitted means "leave the
   * pin as it is", `null` means "unpin". The service reads the two differently (`updatePayload`),
   * so the decorators must let both through — hence `@IsOptional()` plus an explicit `@IsUUID()`
   * that is skipped for `null`.
   */
  @IsOptional()
  @IsUUID()
  dimensionVersionId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string | null;
}

/**
 * `POST /financial/settings/chart-of-accounts/versions` — open a `DRAFT` chart version.
 *
 * `cloneFromVersionId` is the OPTIONAL clone of §4.4.1: naming it copies a PUBLISHED version's
 * ladder and accounts into the new draft (§4.7). It is resolved tenant-scoped inside the service
 * — a foreign id is the shared 404, never a 403 — so this class only proves it is a UUID.
 */
export class CreateFinancialChartVersionDto extends FinancialChartPayloadFieldsDto {
  @IsOptional()
  @IsUUID()
  cloneFromVersionId?: string | null;
}

/**
 * `PUT /financial/settings/chart-of-accounts/versions/:id` — replace a `DRAFT`'s payload.
 *
 * `expectedUpdatedAt` is §4.4.1's compare-and-set: the `updatedAt` the client READ. Optional, and
 * omitted means "overwrite knowingly" — the service says so in `updatePayload`. It is validated as
 * an ISO instant because the residue of a malformed stamp must be a 400 naming the field, not an
 * `Invalid Date` compared against a `timestamptz`.
 */
export class UpdateFinancialChartPayloadDto extends FinancialChartPayloadFieldsDto {
  @IsOptional()
  @IsISO8601({ strict: false })
  expectedUpdatedAt?: string | null;
}
/* ------------------------------------------------------------------------------------------------
 * The ladder — §4.4.1's `UpsertChartTiersDto`
 * ---------------------------------------------------------------------------------------------- */

/**
 * One rung, as the ladder route states it.
 *
 * `isPostingCapable` is OPTIONAL and defaults to `true` in the service: a chart none of whose
 * rungs could post would be a chart no document can use, and `checkChartLadder` refuses it — that
 * refusal is the domain's, not this class's.
 */
export class UpsertChartTierDto {
  @IsInt()
  @Min(FINANCIAL_MIN_ACCOUNT_TIERS)
  @Max(FINANCIAL_MAX_ACCOUNT_TIERS)
  ordinal!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(FINANCIAL_MAX_TIER_CODE_LENGTH)
  code!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(100)
  title!: string;

  @IsInt()
  @Min(1)
  @Max(FINANCIAL_MAX_TIER_CODE_LENGTH)
  codeLength!: number;

  @IsOptional()
  @IsBoolean()
  isPostingCapable?: boolean;
}

/**
 * `PUT /financial/chart/:versionId/tiers` — the whole ladder, replaced.
 *
 * WHY THE BODY IS `{ tiers: [...] }` AND NOT A BARE ARRAY, which §4.4.1's field column could be
 * read either way: the global `ValidationPipe` validates the BODY against its metatype, and a body
 * whose metatype is `Array` is not a class it can validate — `whitelist` and
 * `forbidNonWhitelisted` would then silently do nothing for that route, and an unknown field
 * inside a rung would travel to the service untouched. An object with a validated array property
 * keeps the same JSON semantics while keeping both guarantees, and it is the shape every other
 * Financial body uses. The COUNT bound (1..6, §4.3 row 1) is likewise only expressible here,
 * because it belongs to the array and not to the rung.
 */
export class UpsertChartTiersDto {
  @IsArray()
  @ArrayMinSize(FINANCIAL_MIN_ACCOUNT_TIERS)
  @ArrayMaxSize(FINANCIAL_MAX_ACCOUNT_TIERS)
  @ValidateNested({ each: true })
  @Type(() => UpsertChartTierDto)
  tiers!: UpsertChartTierDto[];
}
/* ------------------------------------------------------------------------------------------------
 * Accounts — §4.4.1's `CreateChartAccountDto` / `UpdateChartAccountDto`
 * ---------------------------------------------------------------------------------------------- */

/**
 * `POST /financial/chart/:versionId/accounts` — mint an identity and place an account.
 *
 * `nature` IS OPTIONAL AND MUST STAY OPTIONAL: §4.3 row 7 sets the nature on the tier-1 ancestor
 * and INHERITS it below, so a client that omits it for a child receives its ancestor's — the rule
 * applied rather than restated. A client that STATES one still reaches C1 and is refused with
 * `FINANCIAL_CHART_NATURE_CONFLICT` if it disagrees, and the service answers 400 when there is no
 * ancestor to inherit from (a tier-1 account). Making the field required here would break the
 * inheritance path; dropping it would break the conflict path. Both are live behaviours with
 * tests, and this class's job is to let both through unchanged.
 *
 * `code` is bounded by its column's width and NOT by a digit pattern — `normalizeAccountCode`
 * folds Persian digits first, and a transport pattern would refuse «۱۰۱۰» before the domain ever
 * saw it.
 */
export class CreateChartAccountDto {
  @IsString()
  @MinLength(1)
  @MaxLength(FINANCIAL_MAX_ACCOUNT_CODE_LENGTH)
  code!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  /** The parent, by IDENTITY (`FinancialAccountIdentity.id`); `null`/omitted places a root. */
  @IsOptional()
  @IsUUID()
  parentStableId?: string | null;

  @IsOptional()
  @IsIn(FINANCIAL_CHART_NATURES)
  nature?: (typeof FINANCIAL_CHART_NATURES)[number];

  @IsOptional()
  @IsBoolean()
  isPosting?: boolean;

  @IsOptional()
  @IsBoolean()
  isControl?: boolean;

  @IsOptional()
  @IsBoolean()
  isAggregate?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string | null;
}

/**
 * `PATCH /financial/chart/:versionId/accounts/:stableId` — edit the mutable fields.
 *
 * EVERY FIELD IS OPTIONAL, and that is the PATCH contract: the service applies each STATED field
 * and leaves the rest alone (`updateAccount` builds the prospective row from the current one).
 * `null` is MEANINGFUL for exactly two of them — `parentStableId` detaches to a root and `notes`
 * clears — and those two are the only ones whose TYPE includes `null`. `@IsOptional()` follows
 * class-validator's own rule, so a stated `null` on a boolean or on the nature is skipped here as
 * well; the SERVICE refuses it by name (`normalizeNature`, `normalizeSeparator`), which is the only
 * place "no nature" can be refused, because it is an accounting fact rather than a shape.
 */
export class UpdateChartAccountDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(FINANCIAL_MAX_ACCOUNT_CODE_LENGTH)
  code?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsUUID()
  parentStableId?: string | null;

  @IsOptional()
  @IsIn(FINANCIAL_CHART_NATURES)
  nature?: (typeof FINANCIAL_CHART_NATURES)[number];

  @IsOptional()
  @IsBoolean()
  isPosting?: boolean;

  @IsOptional()
  @IsBoolean()
  isControl?: boolean;

  @IsOptional()
  @IsBoolean()
  isAggregate?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string | null;
}
