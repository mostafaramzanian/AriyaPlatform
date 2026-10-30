import { Type } from 'class-transformer';
import {
  Allow,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { HR_ISO_DATE_PATTERN } from '../hr.constants';
import { HrPageQueryDto } from './hr-query.dto';
import { TrimmedReason } from './attendance.dto';
import { MISSION_REQUEST_STATUSES } from '../domain/mission-status';
import { MISSION_DURATION_MODES } from '../domain/mission-date-time';
import { MISSION_ROUTING_MODES, MISSION_SELF_APPROVAL_MODES } from '../domain/mission-approval';
import type {
  MissionRequestStatus,
  MissionRoutingMode,
  MissionSelfApprovalMode,
} from '../domain/mission-approval';
import type { MissionDurationMode } from '../domain/mission-options';
import { RULE_ACTION_TYPES } from '../../../rules/rule-action.interface';
import type { RuleNotifyRecipientRole } from '../../../rules/rule-action.interface';
import type {
  RuleActionType,
  RuleApproverResolutionReason,
  RuleCountingBasis,
  RuleFieldType,
  RuleSetStatus,
} from '../../../rules/rule.types';
import type {
  RuleComparisonOperator,
  RuleConditionOperand,
  RuleCountOperator,
} from '../../../rules/rule-condition.interface';

export const MAX_MISSION_DESCRIPTION_LENGTH = 1000;
export const MAX_MISSION_DESTINATION_LENGTH = 200;
export const MAX_MISSION_OPTION_CODE_LENGTH = 64;
export const MAX_MISSION_OPTION_LABEL_LENGTH = 200;
export const MAX_MISSION_POLICY_LABEL_LENGTH = 200;

const DATE_MESSAGE = 'must be a calendar day in YYYY-MM-DD form, e.g. 2026-03-01';

class MissionOptionSelectionDto {
  @IsUUID('4')
  optionGroupId!: string;

  @IsUUID('4')
  missionOptionId!: string;
}

export class CreateMissionRequestDto {
  @IsUUID('4')
  employeeId!: string;

  @Matches(HR_ISO_DATE_PATTERN, { message: `startDate ${DATE_MESSAGE}` })
  startDate!: string;

  @Matches(HR_ISO_DATE_PATTERN, { message: `endDate ${DATE_MESSAGE}` })
  endDate!: string;

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/, {
    message: 'startTime must be HH:MM or HH:MM:SS',
  })
  startTime?: string;

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/, {
    message: 'endTime must be HH:MM or HH:MM:SS',
  })
  endTime?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_MISSION_DESTINATION_LENGTH)
  destination?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_MISSION_DESCRIPTION_LENGTH)
  description?: string;

  @IsArray()
  @ArrayMinSize(0)
  @ValidateNested({ each: true })
  @Type(() => MissionOptionSelectionDto)
  selections!: MissionOptionSelectionDto[];
}

/** The SELF-SERVICE submit — `POST /hr/missions/me`. The subject is the caller's own
 *  linked employee, resolved server-side; `employeeId` is deliberately absent. */
export class CreateMyMissionRequestDto {
  @Matches(HR_ISO_DATE_PATTERN, { message: `startDate ${DATE_MESSAGE}` })
  startDate!: string;

  @Matches(HR_ISO_DATE_PATTERN, { message: `endDate ${DATE_MESSAGE}` })
  endDate!: string;

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/, {
    message: 'startTime must be HH:MM or HH:MM:SS',
  })
  startTime?: string;

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/, {
    message: 'endTime must be HH:MM or HH:MM:SS',
  })
  endTime?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_MISSION_DESTINATION_LENGTH)
  destination?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_MISSION_DESCRIPTION_LENGTH)
  description?: string;

  @IsArray()
  @ArrayMinSize(0)
  @ValidateNested({ each: true })
  @Type(() => MissionOptionSelectionDto)
  selections!: MissionOptionSelectionDto[];
}

export class UpdateMissionRequestDto {
  @IsOptional()
  @Matches(HR_ISO_DATE_PATTERN, { message: `startDate ${DATE_MESSAGE}` })
  startDate?: string;

  @IsOptional()
  @Matches(HR_ISO_DATE_PATTERN, { message: `endDate ${DATE_MESSAGE}` })
  endDate?: string;

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/, {
    message: 'startTime must be HH:MM or HH:MM:SS',
  })
  startTime?: string;

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/, {
    message: 'endTime must be HH:MM or HH:MM:SS',
  })
  endTime?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_MISSION_DESTINATION_LENGTH)
  destination?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_MISSION_DESCRIPTION_LENGTH)
  description?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MissionOptionSelectionDto)
  selections?: MissionOptionSelectionDto[];
}

export class CancelMissionRequestDto {
  @TrimmedReason()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;
}

export class ListMissionRequestsQueryDto extends HrPageQueryDto {
  @IsOptional()
  @IsUUID('4')
  employeeId?: string;

  @IsOptional()
  @IsIn(MISSION_REQUEST_STATUSES)
  status?: MissionRequestStatus;

  @IsOptional()
  @IsIn(MISSION_DURATION_MODES)
  durationMode?: MissionDurationMode;

  @IsOptional()
  @Matches(HR_ISO_DATE_PATTERN, { message: `from ${DATE_MESSAGE}` })
  from?: string;

  @IsOptional()
  @Matches(HR_ISO_DATE_PATTERN, { message: `to ${DATE_MESSAGE}` })
  to?: string;
}

/**
 * The SELF-SERVICE query — `GET /hr/missions/me`. No identity fields: the subject
 * is resolved server-side, so a planted `employeeId`/`userId`/`tenantId` is a 400.
 */
export class ListMyMissionRequestsQueryDto extends HrPageQueryDto {
  @IsOptional()
  @IsIn(MISSION_REQUEST_STATUSES)
  status?: MissionRequestStatus;

  @IsOptional()
  @IsIn(MISSION_DURATION_MODES)
  durationMode?: MissionDurationMode;

  @IsOptional()
  @Matches(HR_ISO_DATE_PATTERN, { message: `from ${DATE_MESSAGE}` })
  from?: string;

  @IsOptional()
  @Matches(HR_ISO_DATE_PATTERN, { message: `to ${DATE_MESSAGE}` })
  to?: string;
}

export class CreateMissionReportDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  content!: string;
}

export class CreateMissionOptionGroupDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_MISSION_OPTION_CODE_LENGTH)
  code!: string;

  @TrimmedReason()
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_MISSION_OPTION_LABEL_LENGTH)
  label!: string;

  @IsOptional()
  @IsBoolean()
  required?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

export class UpdateMissionOptionGroupDto {
  @IsOptional()
  @TrimmedReason()
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_MISSION_OPTION_LABEL_LENGTH)
  label?: string;

  @IsOptional()
  @IsBoolean()
  required?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class CreateMissionOptionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_MISSION_OPTION_CODE_LENGTH)
  code!: string;

  @TrimmedReason()
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_MISSION_OPTION_LABEL_LENGTH)
  label!: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

export class UpdateMissionOptionDto {
  @IsOptional()
  @TrimmedReason()
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_MISSION_OPTION_LABEL_LENGTH)
  label?: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

class MissionApprovalStepDefinitionDto {
  @IsInt()
  @Min(1)
  order!: number;

  @TrimmedReason()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @IsUUID('4')
  approverEmployeeId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  approverRole?: string;

  @IsOptional()
  @IsBoolean()
  required?: boolean;
}

export class CreateMissionApprovalDefinitionDto {
  @TrimmedReason()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @IsIn(MISSION_ROUTING_MODES)
  routingMode!: MissionRoutingMode;

  @IsIn(MISSION_SELF_APPROVAL_MODES)
  selfApprovalMode!: MissionSelfApprovalMode;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MissionApprovalStepDefinitionDto)
  steps!: MissionApprovalStepDefinitionDto[];
}

export class UpdateMissionApprovalDefinitionDto {
  @IsOptional()
  @TrimmedReason()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsIn(MISSION_ROUTING_MODES)
  routingMode?: MissionRoutingMode;

  @IsOptional()
  @IsIn(MISSION_SELF_APPROVAL_MODES)
  selfApprovalMode?: MissionSelfApprovalMode;

  @IsOptional()
  @IsString()
  @IsIn(['ACTIVE', 'INACTIVE', 'DRAFT'])
  status?: 'ACTIVE' | 'INACTIVE' | 'DRAFT';
}

/*
 * ---------------------------------------------------------------------------
 * The policy version's `configuration`: the Rule Engine's own `RuleSetVersion`
 * ---------------------------------------------------------------------------
 *
 * WHY THIS IS A CLASS TREE AND NOT `unknown`
 * -----------------------------------------
 * `configuration` was declared `unknown` with NO validation decorator. Under the global
 * `ValidationPipe` (`whitelist` + `forbidNonWhitelisted`, `main.ts:27-33`) a property with no
 * metadata is an UNKNOWN property, so the pipe answered `422 ... configuration: property
 * configuration should not exist` for every document — the product's own configuration screen
 * included. `unknown` is a TypeScript type, and TypeScript does not run in the pipe.
 *
 * The document is not an opaque blob either, so `@IsObject()` alone would be the wrong repair: its
 * shape is DECLARED (the Web client types it as `MissionRuleSetVersion`; the panel's create form
 * builds exactly it), and a boundary that accepts `{ anything: true }` at create only moves the
 * refusal down to validate. These classes state the document's STRUCTURE — which keys exist, what
 * type each holds, which closed vocabulary each belongs to — so an unknown key at ANY depth is
 * refused by the same pipe that used to refuse the whole document.
 *
 * WHAT THE BOUNDARY DELIBERATELY DOES NOT DECIDE
 * ---------------------------------------------
 * `validateRuleSetVersion` (`src/rules/core/rule-validator.ts`) stays the authority on everything
 * needing the declared catalogue or cross-field reasoning: operator/field-type pairing,
 * `enumValues` present exactly for `enum`, a collection's `maxSize`/`itemFields`, operand
 * magnitude, duplicate rule ids and §12.3 conflicts. Restating any of that here would create a
 * second, weaker engine that could disagree with the one `validateVersion` runs — the defect this
 * block removes must not be traded for another. Hence: no rule-count floor (`rules: []` is a
 * document the engine may accept and the DOMAIN judges at validate), no identifier grammar, no
 * length bound on a version string.
 *
 * The tuples below are typed as the FROZEN unions, so widening a union in `rule.types.ts` breaks
 * this file's build instead of silently refusing the new member at runtime. Only vocabularies the
 * spec exports as values (`RULE_ACTION_TYPES`) are imported rather than restated.
 */

/** Mirrors `RuleSetStatus` (§10.3): the document's own lifecycle label. */
const RULE_SET_STATUSES: readonly RuleSetStatus[] = Object.freeze([
  'DRAFT',
  'VALIDATED',
  'PUBLISHED',
  'ARCHIVED',
]);

/** Mirrors `RuleFieldType` (§8.3): `collection` is declared alongside the five scalars. */
const RULE_FIELD_TYPES: readonly RuleFieldType[] = Object.freeze([
  'string',
  'number',
  'boolean',
  'date',
  'enum',
  'collection',
]);

/** Mirrors `RuleComparisonOperator` (§8.2). Which field TYPE admits which operator is NOT here. */
const RULE_COMPARISON_OPERATORS: readonly RuleComparisonOperator[] = Object.freeze([
  'equals',
  'notEquals',
  'in',
  'notIn',
  'greaterThan',
  'greaterThanOrEqual',
  'lessThan',
  'lessThanOrEqual',
  'isEmpty',
  'isNotEmpty',
  'dateBefore',
  'dateAfter',
  'dateBetween',
]);

/** Mirrors `RuleCountOperator` (§8.4). */
const RULE_COUNT_OPERATORS: readonly RuleCountOperator[] = Object.freeze([
  'greaterThan',
  'greaterThanOrEqual',
  'lessThan',
  'lessThanOrEqual',
]);

/** Mirrors `RuleCountingBasis` (§16.1). */
const RULE_COUNTING_BASES: readonly RuleCountingBasis[] = Object.freeze([
  'REQUEST_COUNT',
  'DAY_COUNT',
]);

/** Mirrors `RuleApproverResolutionReason` (§17.3). */
const RULE_APPROVER_RESOLUTION_REASONS: readonly RuleApproverResolutionReason[] = Object.freeze([
  'PRIMARY',
  'SUBSTITUTE',
  'UNAVAILABLE',
]);

/** Mirrors `RuleNotifyRecipientRole` (§9.4). */
const RULE_NOTIFY_RECIPIENT_ROLES: readonly RuleNotifyRecipientRole[] = Object.freeze([
  'EMPLOYEE',
  'MANAGER',
  'HR_ADMIN',
]);

/**
 * One declared fact (`RuleFieldCatalogueEntry`, §8.3/§8.4).
 *
 * `enumValues`, `maxSize` and `itemFields` are optional HERE because one class states the whole
 * catalogue vocabulary; which of them a given `type` may carry is a cross-field question and stays
 * with the engine (`ENUM_DECLARATION_INVALID`, `COLLECTION_DECLARATION_INVALID`). A nested
 * collection inside `itemFields` is refused by that same engine check, so this class is reused for
 * the one-level-deep list rather than inventing a second, narrower one.
 */
class MissionRuleFieldDto {
  @IsString()
  @MinLength(1)
  name!: string;

  @IsIn(RULE_FIELD_TYPES)
  type!: RuleFieldType;

  /** §8.3: an `enum`'s members. */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMinSize(1)
  enumValues?: string[];

  /** §8.4: a collection's hard maximum of records. */
  @IsOptional()
  @IsInt()
  @Min(1)
  maxSize?: number;

  /** §8.4: a collection's item shape. */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MissionRuleFieldDto)
  itemFields?: MissionRuleFieldDto[];
}

/** `{ count: { over, where?, op, value } }` — the aggregate node (`RuleCountSpec`, §8.4). */
class MissionRuleCountDto {
  /** The collection's declared name. Whether it EXISTS in the catalogue is the engine's verdict. */
  @IsString()
  @MinLength(1)
  over!: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MissionRuleConditionDto)
  where?: MissionRuleConditionDto[];

  @IsIn(RULE_COUNT_OPERATORS)
  op!: RuleCountOperator;

  @IsNumber()
  value!: number;
}

/**
 * One condition node (`RuleConditionNode`, §8/§8.1).
 *
 * ONE CLASS FOR THE WHOLE UNION, WITH EVERY KIND OPTIONAL AND THE OPERAND `@Allow()`ed:
 *
 *   * `all` / `any` — lists of nodes;
 *   * `not` — a single node;
 *   * `count` — the count spec;
 *   * `field` + `op` + optional `value` — one comparison.
 *
 * The union is stated as optional keys because `class-validator` validates one class per value, and
 * a node's KIND is a cross-key question (a node carrying both `all` and `field`; an operandless
 * `isEmpty` that carries a `value`) that the engine answers with `CONDITION_NODE_INVALID` /
 * `OPERAND_FORBIDDEN` / `UNKNOWN_CONDITION_KEY`. `@Allow()` is what keeps `value` out of the
 * whitelist's way: an operand is a scalar, a list, or a `[from, to]` day pair, its pairing with the
 * chosen operator belongs to the engine (§8.3), and pinning it to one TS shape here would refuse
 * documents the engine accepts.
 */
class MissionRuleConditionDto {
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MissionRuleConditionDto)
  all?: MissionRuleConditionDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MissionRuleConditionDto)
  any?: MissionRuleConditionDto[];

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => MissionRuleConditionDto)
  not?: MissionRuleConditionDto;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => MissionRuleCountDto)
  count?: MissionRuleCountDto;

  @IsOptional()
  @IsString()
  @MinLength(1)
  field?: string;

  @IsOptional()
  @IsIn(RULE_COMPARISON_OPERATORS)
  op?: RuleComparisonOperator;

  @Allow()
  value?: RuleConditionOperand;
}

/**
 * One typed outcome (`RuleAction`, §9).
 *
 * Same discipline as the condition node: `type` is the closed vocabulary the spec exports as a
 * value (`RULE_ACTION_TYPES`), and the parameters of all seven types are declared once, as optional.
 * A parameter that does not belong to the declared `type` — an `AUTO_APPROVE` carrying a
 * `stepOrder` — is the engine's `UNKNOWN_ACTION_PARAMETER`, not this class's guess.
 */
class MissionRuleActionDto {
  @IsIn(RULE_ACTION_TYPES)
  type!: RuleActionType;

  /** `REQUIRED_APPROVAL_STEP` and `STEP_ACTIVATION` (§9, §17). */
  @IsOptional()
  @IsInt()
  @Min(1)
  stepOrder?: number;

  /** `REQUIRED_APPROVAL_STEP` and `APPROVER_RESOLUTION` (§9, §17.3). */
  @IsOptional()
  @IsString()
  @MinLength(1)
  approverRuleRef?: string;

  /** `AUTO_REJECT` (§9): a machine code, never a sentence. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  reasonCode?: string;

  /** `LIMIT_REFUSAL` (§16.7). */
  @IsOptional()
  @IsString()
  @MinLength(1)
  limitRef?: string;

  @IsOptional()
  @IsIn(RULE_COUNTING_BASES)
  countingBasis?: RuleCountingBasis;

  @IsOptional()
  @IsInt()
  @Min(1)
  maximum?: number;

  @IsOptional()
  @Matches(HR_ISO_DATE_PATTERN, { message: `windowStart ${DATE_MESSAGE}` })
  windowStart?: string;

  @IsOptional()
  @Matches(HR_ISO_DATE_PATTERN, { message: `windowEnd ${DATE_MESSAGE}` })
  windowEnd?: string;

  /** `APPROVER_RESOLUTION` (§17.3). */
  @IsOptional()
  @IsIn(RULE_APPROVER_RESOLUTION_REASONS)
  resolutionReason?: RuleApproverResolutionReason;

  /** `NOTIFY` (§9.4). */
  @IsOptional()
  @IsString()
  @MinLength(1)
  templateRef?: string;

  @IsOptional()
  @IsIn(RULE_NOTIFY_RECIPIENT_ROLES)
  recipientRole?: RuleNotifyRecipientRole;
}

/** One declarative rule (`RuleSpec`, §8–§9): identity, ranking and typed content. */
class MissionRuleSpecDto {
  @IsString()
  @MinLength(1)
  id!: string;

  /** The rule's OWN revision label (§10.1) — a string, so the form echoes the row's version. */
  @IsString()
  @MinLength(1)
  version!: string;

  @IsString()
  @MinLength(1)
  name!: string;

  @IsInt()
  priority!: number;

  @IsObject()
  @ValidateNested()
  @Type(() => MissionRuleConditionDto)
  condition!: MissionRuleConditionDto;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MissionRuleActionDto)
  actions!: MissionRuleActionDto[];
}

/**
 * The stored document: an immutable `RuleSetVersion` (§10.6) — the field catalogue it was authored
 * against, the rules, and its own lifecycle label.
 *
 * `supersedes` and the effective window are declared because they are members of the STORED
 * document and the engine validates both, even though the product's create form does not offer
 * them. `effectiveFrom`/`effectiveTo` are calendar days and are checked as such: a day is
 * `YYYY-MM-DD` by the frozen type (`RuleCalendarDay`), so a malformed one is refused at the same
 * boundary as every other shape claim instead of being stored and later read by a report renderer.
 */
export class MissionRuleSetVersionDto {
  @IsString()
  @MinLength(1)
  ruleSetId!: string;

  /** The set version string (§10.1). Bounded by the engine; stated as a string here. */
  @IsString()
  @MinLength(1)
  version!: string;

  @IsIn(RULE_SET_STATUSES)
  status!: RuleSetStatus;

  /** §10.6: the payload schema the version was authored in. */
  @IsInt()
  @Min(1)
  schemaVersion!: number;

  /** §8.3: the declared fact catalogue. May be empty — the engine judges whether that is enough. */
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MissionRuleFieldDto)
  fields!: MissionRuleFieldDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MissionRuleSpecDto)
  rules!: MissionRuleSpecDto[];

  /** §10.2: the version string this one was derived from, when it was derived. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  supersedes?: string | null;

  /** §11: inclusive first calendar day this version applies from. */
  @IsOptional()
  @Matches(HR_ISO_DATE_PATTERN, { message: `effectiveFrom ${DATE_MESSAGE}` })
  effectiveFrom?: string | null;

  /** §11: inclusive last calendar day this version applies to. */
  @IsOptional()
  @Matches(HR_ISO_DATE_PATTERN, { message: `effectiveTo ${DATE_MESSAGE}` })
  effectiveTo?: string | null;
}

/*
 * THE CREATE CONTRACT. `configuration` is now the typed document above, so the request carries
 * exactly what `MissionPolicyVersionPanel.buildCreateInput` builds, what the Web client's
 * `CreateMissionPolicyVersionInput` declares, and what the column stores — and the global pipe keeps
 * the property instead of refusing it as unknown.
 *
 * Nothing else moved: the version is still born DRAFT by the SERVER, `status` inside the document is
 * the document's own label, and `ruleSetId` still falls back to the frozen `hr.mission.approval`
 * rule set when the body omits it.
 */
export class CreateMissionPolicyVersionDto {
  @IsInt()
  @Min(1)
  version!: number;

  @TrimmedReason()
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_MISSION_POLICY_LABEL_LENGTH)
  label!: string;

  @IsOptional()
  @IsString()
  ruleSetId?: string;

  /** The typed rule-set version document (RuleSetVersion), stated in full above. */
  @IsObject()
  @ValidateNested()
  @Type(() => MissionRuleSetVersionDto)
  configuration!: MissionRuleSetVersionDto;
}

export class PublishMissionPolicyVersionDto {
  @IsOptional()
  @IsString()
  ruleSetId?: string;
}
