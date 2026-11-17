import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsIn,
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
  FINANCIAL_DIMENSION_VALUE_KINDS,
  FINANCIAL_MAX_DIMENSION_LEVEL_CEILING,
  FINANCIAL_MAX_DIMENSION_LEVEL_CODE_LENGTH,
  FINANCIAL_MAX_DIMENSION_LEVEL_TITLE_LENGTH,
  FINANCIAL_MIN_DIMENSION_LEVEL_CEILING,
} from './dimension';

/**
 * FS-2B — THE DIMENSION WIRE CONTRACT, for the two routes §4.4 gives this scope.
 *
 * A TRANSPORT BOUNDARY, NOT A SECOND DOMAIN. Every class here answers three questions — is this field present,
 * is it the right KIND, and is it within the width of the column it will land in — and then hands the value to
 * `FinancialDimensionService`. Not one rule of §5.4 is restated:
 *
 *   * whether a ladder is contiguous, whether a ceiling covers it, whether two levels share an identity, whether
 *     a hierarchy is stated twice or backwards: all of that is `dimension.ts`'s, because those are statements
 *     about a SET, which no decorator can express;
 *   * whether a version may be edited at all is the SERVICE's (`assertDraft`), and the domain never reads a status.
 *
 * THE LADDER IS A NESTED ARRAY INSIDE THE PAYLOAD (decision D1). `levels` travels in the same body the two
 * version routes already replace, because revision 2.4 documents no route of its own for levels — and because
 * FS-1 gates on it: `entity-settings` already replaces its `currencies[]` the same way.
 *
 * WHAT IS DELIBERATELY NOT ON THE WIRE:
 *   * `tenantId` — `resolveFinancialActor` is the only source, the rule every Financial DTO follows. The global
 *     pipe's `whitelist` + `forbidNonWhitelisted` turns a stated one into a typed 400 naming the field;
 *   * `status`, `versionNumber`, `effectiveFrom`, `effectiveTo`, `supersededById` — FS-1's four lifecycle routes
 *     own the transitions. A dimension DTO that accepted `status` would be a second way to certify a version,
 *     which is the boundary this phase must not cross;
 *   * `levelId`, and therefore `parentLevelId` — a NEW level has no row id, so the write addresses its parent by
 *     the ORDINAL of another level in the same payload (decision D8). `ordinal` is how the ladder is addressed
 *     everywhere else, and it is the only name a client can know before the rows exist.
 */

/**
 * One level, as a DRAFT write states it.
 *
 * EVERY WIDTH HERE IS ITS COLUMN'S: `code` is `VarChar(32)`, `title` is `VarChar(100)`, and `ordinal` is bounded
 * by §5.2's six-level ceiling. The DOMAIN bounds them too — the pipe runs first, and a value that reached the
 * service by another road must be refused the same way.
 */
export class FinancialDimensionLevelDto {
  /**
   * The PERMANENT identity to keep (§5.6's clone question). Omitted or `null` MINTS a new identity, which is what
   * «این سطح تازه است (شناسه جدید، فهرست مقادیر خالی)» means on the clone screen.
   */
  @IsOptional()
  @IsUUID()
  levelIdentityId?: string | null;

  @IsInt()
  @Min(1)
  @Max(FINANCIAL_MAX_DIMENSION_LEVEL_CEILING)
  ordinal!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(FINANCIAL_MAX_DIMENSION_LEVEL_CODE_LENGTH)
  code!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(FINANCIAL_MAX_DIMENSION_LEVEL_TITLE_LENGTH)
  title!: string;

  @IsIn(FINANCIAL_DIMENSION_VALUE_KINDS)
  valueKind!: (typeof FINANCIAL_DIMENSION_VALUE_KINDS)[number];

  /** The parent level, by the ordinal of another level IN THIS PAYLOAD. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(FINANCIAL_MAX_DIMENSION_LEVEL_CEILING)
  parentOrdinal?: number | null;

  @IsOptional()
  @IsBoolean()
  selfHierarchical?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

/**
 * The `ANALYTICAL_DIMENSIONS` payload, shared by the create and update bodies.
 *
 * A BASE CLASS, so the two bodies differ only where they genuinely differ: creation may name a
 * `cloneFromVersionId`, and an update carries the compare-and-set stamp. Splitting the payload itself would have
 * meant two definitions of one shape drifting apart.
 *
 * `levelCeiling` IS REQUIRED AND MAY BE `0` (§5.2, decision D5): an empty ladder is a legitimate configuration —
 * §5.8 says so in its own row — and a floor of 1 would have made "this tenant has no analytical needs"
 * unrepresentable.
 */
export class FinancialDimensionPayloadDto {
  @IsInt()
  @Min(FINANCIAL_MIN_DIMENSION_LEVEL_CEILING)
  @Max(FINANCIAL_MAX_DIMENSION_LEVEL_CEILING)
  levelCeiling!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string | null;

  /**
   * THE WHOLE LADDER, REPLACED WHOLESALE. The count bound (≤ 6) is expressed HERE rather than on the rung,
   * because it belongs to the ARRAY — and the array is a property of a validated object rather than a bare body
   * for the reason `chart.dto.ts` records: the global pipe cannot validate a body whose metatype is `Array`, so
   * `whitelist` and `forbidNonWhitelisted` would silently stop protecting that route.
   *
   * THIS FIELD IS PRESENCE-SENSITIVE (F-S5-1), and the sentence above is the contract, read exactly: on the
   * create body a clone resolves it as OMITTED — «carry the source version's ladder, keeping every identity»;
   * `[]` — «replace that ladder with an EMPTY one», the configuration §5.8 allows and `levelCeiling: 0` states;
   * a non-empty array — «replace it with exactly this». NOTHING HERE DEFAULTS IT: no `[]`, no coercion, and the
   * service asks the BODY rather than the normalized payload, because a default would erase the difference this
   * field's two readings depend on.
   *
   * `null` is ACCEPTED, and it is not omission. `@IsOptional()` lets it through, and the domain normalizes it to
   * `[]` — so it means an EMPTY LADDER, exactly as `[]` does, on both routes. «Not stated» has one spelling on
   * this wire, and it is `undefined`: a field that is absent. The field's TypeScript type is the DTO's, and the
   * domain's own input widens nothing to accommodate it — this paragraph is the acceptance, and the service and
   * DTO specs pin both readings.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(FINANCIAL_MAX_DIMENSION_LEVEL_CEILING)
  @ValidateNested({ each: true })
  @Type(() => FinancialDimensionLevelDto)
  levels?: FinancialDimensionLevelDto[];
}

/** `POST /financial/settings/analytical-dimensions/versions` — open a `DRAFT`. */
export class CreateFinancialDimensionVersionDto extends FinancialDimensionPayloadDto {
  /**
   * §5.6's clone: carry a previous version's ladder, keeping every level's identity, unless `levels` replaces it.
   * Resolved tenant-scoped by the service — a foreign or absent id is the shared 404, never a 403.
   */
  @IsOptional()
  @IsUUID()
  cloneFromVersionId?: string | null;
}

/**
 * `PUT /financial/settings/analytical-dimensions/versions/:id` — replace a `DRAFT`'s payload.
 *
 * `expectedUpdatedAt` is §6.3's compare-and-set: optional, and always sent by the UI. A caller that omits it
 * accepts last-writer-wins knowingly; a caller that sends it can never overwrite a change it did not see.
 */
export class UpdateFinancialDimensionPayloadDto extends FinancialDimensionPayloadDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  expectedUpdatedAt?: string | null;
}
