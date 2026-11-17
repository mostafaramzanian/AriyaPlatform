import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { FinancialAuditGateway } from '../financial-audit.gateway';
import type { AuditOutboxPayload } from '../check-request/check-request.repository';
import { FINANCIAL_AUDIT_RESOURCE } from '../financial.constants';
import type { FinancialActor } from '../financial-actor';
import { FINANCIAL_SETTINGS_AUDIT_ACTION } from '../settings/settings.service';
import { FINANCIAL_SETTINGS_ERROR } from '../settings/settings';
import {
  FinancialDimensionRepository,
  notEditableVersion,
  toLevelInput,
} from './dimension.repository';
import type { FinancialDimensionRecord } from './dimension.repository';
import {
  FINANCIAL_DIMENSION_SCOPE,
  assertDimensionPayload,
  assertDimensionVersion,
  checkWriteHierarchy,
  evaluateDimensionVersion,
  orderLevels,
  refuseDimensionRule,
  type FinancialDimensionLevelInput,
  type FinancialDimensionLevelWriteInput,
  type FinancialDimensionPayloadInput,
  type FinancialDimensionPayloadWrite,
  type FinancialDimensionReport,
  type FinancialDimensionValueKind,
} from './dimension';

/**
 * FS-2B — THE DIMENSION VERSION: what a client may do to one, in order.
 *
 * WHAT THIS SERVICE IS RESPONSIBLE FOR, AND WHAT IT MUST NOT DO
 * ------------------------------------------------------------
 * It owns the ORDER of an act: resolve the version tenant-scoped (or 404), refuse the act the current state does
 * not allow (409), normalize and judge the payload with the domain, ask the repository to write it, and record
 * the event. It does not build SQL (the repository does), does not decide syntax (the DTO does), and does not
 * decide which permission the caller holds (the guard does).
 *
 * THE LADDER IS WRITTEN THROUGH THE PAYLOAD (decision D1). Revision 2.4 documents exactly two routes for this
 * scope — `POST|PUT /financial/settings/analytical-dimensions/versions[/:id]` — and no route for levels, values or
 * the rule matrix, so the ladder travels INSIDE the payload those two routes replace, following FS-1's own
 * precedent for a payload that owns a child collection (`entity-settings` → `currencies[]`). A new route would be
 * an API revision 2.4 does not authorize.
 *
 * WHY `rules`, `values` AND `publishedChartReferences` ARE READ EVEN THOUGH NOTHING WRITES THE FIRST TWO: the
 * domain's cross-row rules need real inputs, not empty literals. The values query returns what the table holds
 * (empty today); the chart-reference query returns what PUBLISHED charts pinned to this version hold (empty today
 * for the same documented reason). Handing them `[]` would make those rules unfalsifiable.
 *
 * 404 BEFORE 409, ALWAYS: a version id that resolves to no row of THIS tenant is "not found" even when the
 * caller guessed a real id elsewhere — the two answers must not differ, or the error code itself becomes the
 * cross-tenant oracle the isolation design exists to deny.
 */

/** One level, as the wire sees it. */
export interface FinancialDimensionLevelView {
  levelId: string;
  levelIdentityId: string;
  ordinal: number;
  code: string;
  title: string;
  valueKind: FinancialDimensionValueKind;
  parentLevelId: string | null;
  selfHierarchical: boolean;
  isActive: boolean;
}

/** The payload of an `ANALYTICAL_DIMENSIONS` version, as the wire sees it (decisions D1 and D3). */
export interface FinancialDimensionPayloadView {
  levelCeiling: number;
  notes: string | null;
  levels: FinancialDimensionLevelView[];
}

/** One dimension version, as the wire sees it. */
export interface FinancialDimensionView {
  version: {
    id: string;
    scope: string;
    versionNumber: number;
    status: string;
    notes: string | null;
    createdAt: string;
    updatedAt: string;
    canEdit: boolean;
  };
  payload: FinancialDimensionPayloadView;
}

/** The create body: §5.6's identity-continuity decision needs a source, so creation may clone one. */
export interface FinancialDimensionCreateInput extends FinancialDimensionPayloadInput {
  /** §5.6/§4.7 — carry a previous version's ladder (identities kept) unless `levels` replaces it. */
  cloneFromVersionId?: string | null;
}

/** The update body: the whole draft payload, plus the optional compare-and-set stamp. */
export interface FinancialDimensionUpdateInput extends FinancialDimensionPayloadInput {
  expectedUpdatedAt?: string | null;
}

@Injectable()
export class FinancialDimensionService {
  constructor(
    private readonly repository: FinancialDimensionRepository,
    private readonly audit: FinancialAuditGateway
  ) {}

  /**
   * Opens a `DRAFT` dimension version (§4.4's create route — "the identical pair" of the chart's).
   *
   * ONE OPEN DRAFT PER (tenant, scope), by FS-1's rule: checked here for the readable message and enforced by the
   * partial unique index T2 authored, which covers this scope too. The ladder is validated as a WHOLE — §5.4's
   * rules are statements about a set — and the identities a caller states are KEPT while the rest are minted by
   * the repository.
   */
  async createDraft(
    actor: FinancialActor,
    input: FinancialDimensionCreateInput
  ): Promise<FinancialDimensionView> {
    await this.assertNoOpenDraft(actor);

    const normalized = this.normalizedPayload(input);
    /**
     * PRESENCE IS ASKED OF THE INPUT, NOT OF THE NORMALIZED PAYLOAD (F-S5-1). By the time the domain has judged
     * the ladder it is an ARRAY, so "the caller stated no ladder" and "the caller stated an empty one" have
     * become one fact — the very conflation this fixes. `undefined` therefore stays `undefined` and reaches
     * `cloneLevels` as «nothing was stated»; `[]` — and `null`, which the DTO accepts and the domain normalizes
     * to `[]` — reaches it as a ladder the caller DID state, empty.
     */
    const statedLevels = input.levels === undefined ? undefined : normalized.levels;
    const source = await this.optionalCloneSource(actor, input.cloneFromVersionId ?? null);
    const levels =
      source === null ? [...normalized.levels] : this.cloneLevels(source, statedLevels);

    // The PROSPECTIVE version, judged before anything is written: §5.6's kind-continuity rule needs what the
    // source said about each identity, which is exactly what `previousKindByIdentityId` carries.
    refuseIfBlocking({
      tenantId: actor.tenantId,
      versionNumber: 0, // assigned inside the transaction; no §5.4 rule reads it
      levelCeiling: normalized.levelCeiling,
      levels: toProspectiveLevels(levels),
      previousKindByIdentityId: source === null ? undefined : kindByIdentity(source),
    });

    const versionId = randomUUID();
    const payload: FinancialDimensionPayloadWrite = { ...normalized, levels };
    const written = await this.repository.createDraft(
      actor.tenantId,
      actor.userId,
      versionId,
      payload,
      this.audit.buildOutboxPayload(actor, {
        action: FINANCIAL_SETTINGS_AUDIT_ACTION.CREATE,
        resource: FINANCIAL_AUDIT_RESOURCE.SETTINGS,
        resourceId: versionId,
        newValue: {
          scope: FINANCIAL_DIMENSION_SCOPE,
          sourceVersionId: source === null ? null : source.version.id,
          levelCeiling: payload.levelCeiling,
          levels: levels.length,
          identitiesKept: levels.filter((level) => level.levelIdentityId !== undefined).length,
        },
      })
    );
    return toDimensionView(written.result);
  }

  /**
   * Replaces a `DRAFT`'s payload and ladder — metadata, structure and the ceiling in ONE act.
   *
   * THE ORDER IS THE CONTRACT, and it is the same one §4.4.2 gives the chart's publish: NORMALIZE (400 for a
   * shape), CHECK THE HIERARCHY (409 for a write that cannot mean anything), JUDGE THE PROSPECTIVE VERSION
   * (409 for a rule of §5.4), and only then WRITE. A refusal therefore happens before the transaction opens, so
   * there is nothing to undo and nothing to forget to undo.
   */
  async updatePayload(
    actor: FinancialActor,
    versionId: string,
    input: FinancialDimensionUpdateInput
  ): Promise<FinancialDimensionView> {
    const record = await this.requireVersion(actor, versionId);
    assertDraft(record.version.status);

    const normalized = this.normalizedPayload(input);
    await this.assertProspective(actor, versionId, normalized, record);

    const written = await this.repository.replacePayload(
      actor.tenantId,
      versionId,
      normalized,
      parseInstant(input.expectedUpdatedAt ?? null, 'expectedUpdatedAt'),
      this.audit.buildOutboxPayload(actor, {
        action: FINANCIAL_SETTINGS_AUDIT_ACTION.UPDATE,
        resource: FINANCIAL_AUDIT_RESOURCE.SETTINGS,
        resourceId: versionId,
        oldValue: { levelCeiling: record.payload.levelCeiling, levels: record.levels.length },
        newValue: { levelCeiling: normalized.levelCeiling, levels: normalized.levels.length },
      })
    );
    if (written === null) throw missingVersion(versionId);
    return toDimensionView(written.result);
  }

  /** One version — 404 when it is not this tenant's. */
  async get(actor: FinancialActor, versionId: string): Promise<FinancialDimensionView> {
    return toDimensionView(await this.requireVersion(actor, versionId));
  }

  /**
   * §6.1's report for a dimension version — READ-ONLY, in the same shape a chart report has.
   *
   * IT IS NOT A ROUTE: revision 2.4 assigns this scope no read route of its own, and the settings surface's
   * `GET …/versions/:id` is where a client reads the payload (decision D3). The method exists so the rules run
   * over AUTHORITATIVE rows — here and in the specs — instead of over a literal.
   */
  async structuralReport(
    actor: FinancialActor,
    versionId: string
  ): Promise<FinancialDimensionReport> {
    const record = await this.requireVersion(actor, versionId);
    const levels = orderLevels(record.levels.map(toLevelInput));
    const identityIds = levels
      .map((level) => level.levelIdentityId)
      .filter((id): id is string => id !== null);
    const [values, references] = await Promise.all([
      this.repository.loadValuesForIdentities(actor.tenantId, identityIds),
      this.repository.loadPublishedChartReferences(actor.tenantId, versionId),
    ]);

    return evaluateDimensionVersion({
      tenantId: actor.tenantId,
      versionNumber: record.version.versionNumber,
      levelCeiling: record.payload.levelCeiling,
      levels,
      rules: [],
      values,
      publishedChartReferences: references,
      requiredLevelIdentityIds: references
        .filter((reference) => reference.requirement === 'REQUIRED')
        .map((reference) => reference.levelIdentityId),
    });
  }

  /** Loads a version of THIS tenant, or 404 — never "forbidden", never another tenant's row. */
  private async requireVersion(
    actor: FinancialActor,
    versionId: string
  ): Promise<FinancialDimensionRecord> {
    const record = await this.repository.loadVersion(actor.tenantId, versionId);
    if (record === null) throw missingVersion(versionId);
    return record;
  }

  /** One open draft per scope: a second would make "the draft" ambiguous for every reader. */
  private async assertNoOpenDraft(actor: FinancialActor): Promise<void> {
    const draft = await this.repository.findDraft(actor.tenantId);
    if (draft === null) return;
    throw new ConflictException({
      statusCode: 409,
      code: FINANCIAL_SETTINGS_ERROR.DRAFT_EXISTS,
      draftId: draft.id,
      draftVersionNumber: draft.versionNumber,
      message: 'An open draft already exists for this scope; finish or archive it first.',
    });
  }

  /** Normalizes the payload (400 on a shape) and refuses a hierarchy the write cannot mean (409). */
  private normalizedPayload(input: FinancialDimensionPayloadInput): FinancialDimensionPayloadWrite {
    const payload = assertDimensionPayload(input);
    const hierarchy = checkWriteHierarchy(payload.levels);
    if (hierarchy.length > 0) refuseDimensionRule(hierarchy[0], { blocking: hierarchy });
    return payload;
  }

  /**
   * The PROSPECTIVE version, judged against §5.4 BEFORE anything is written — with the stored version's values,
   * the PUBLISHED charts that depend on it, and this write's own removals as the three cross-row inputs.
   */
  private async assertProspective(
    actor: FinancialActor,
    versionId: string,
    payload: FinancialDimensionPayloadWrite,
    record: FinancialDimensionRecord
  ): Promise<void> {
    const prospective = toProspectiveLevels(payload.levels, record);
    const identityIds = prospective
      .map((level) => level.levelIdentityId)
      .filter((id): id is string => id !== null);
    const [values, references] = await Promise.all([
      this.repository.loadValuesForIdentities(actor.tenantId, identityIds),
      this.repository.loadPublishedChartReferences(actor.tenantId, versionId),
    ]);

    const kept = (identityId: string, activeOnly: boolean): boolean =>
      prospective.some(
        (level) => level.levelIdentityId === identityId && (!activeOnly || level.isActive)
      );

    refuseIfBlocking({
      tenantId: actor.tenantId,
      versionNumber: record.version.versionNumber,
      levelCeiling: payload.levelCeiling,
      levels: prospective,
      previousKindByIdentityId: kindByIdentity(record),
      values,
      publishedChartReferences: references,
      requiredLevelIdentityIds: references
        .filter((reference) => reference.requirement === 'REQUIRED')
        .map((reference) => reference.levelIdentityId),
      levelRemoval: {
        removed: record.levels
          .filter((row) => !kept(row.levelIdentityId, false))
          .map((row) => row.levelIdentityId),
        deactivated: record.levels
          .filter((row) => row.isActive && !kept(row.levelIdentityId, true))
          .map((row) => row.levelIdentityId),
      },
    });
  }

  /** The clone source, or `null`; a foreign, absent or non-dimension id is the shared 404. */
  private async optionalCloneSource(
    actor: FinancialActor,
    cloneFromVersionId: string | null
  ): Promise<FinancialDimensionRecord | null> {
    if (cloneFromVersionId === null) return null;
    const source = await this.repository.loadVersion(actor.tenantId, cloneFromVersionId);
    if (source === null) throw missingVersion(cloneFromVersionId);
    return source;
  }

  /**
   * §5.6's clone: the source's LADDER is carried, and every level KEEPS ITS IDENTITY unless the caller states a
   * replacement ladder. Carrying the identity is what makes "rename, recode, re-ordinal" cost nothing to the
   * values and the history that point at it — and it is why a clone never has to rewrite a value.
   *
   * THE TEST IS PRESENCE, NOT LENGTH (F-S5-1, owner ruling). An OMITTED `levels` means «inherit the source»; a
   * stated `levels` — `[]` included, and `null`, which the DTO accepts and the domain normalizes to `[]` — means
   * «replace it, wholesale, with exactly this». An empty ladder is a legitimate configuration (§5.8, and
   * `levelCeiling: 0` is a ceiling the DTO accepts), so reading it as «not stated» made one reachable state
   * inexpressible in a single call: cloning into an empty ladder required a second `PUT`. The length test that
   * stood here conflated precisely those two inputs.
   */
  private cloneLevels(
    source: FinancialDimensionRecord,
    stated: readonly FinancialDimensionLevelWriteInput[] | undefined
  ): FinancialDimensionLevelWriteInput[] {
    if (stated !== undefined) return [...stated];
    const ordinalById = new Map(source.levels.map((row) => [row.id, row.ordinal]));
    return source.levels.map((row) => ({
      levelIdentityId: row.levelIdentityId,
      ordinal: row.ordinal,
      code: row.code,
      title: row.title,
      valueKind: row.valueKind,
      ...(row.parentLevelId === null
        ? {}
        : { parentOrdinal: ordinalById.get(row.parentLevelId) ?? null }),
      selfHierarchical: row.selfHierarchical,
      isActive: row.isActive,
    }));
  }
}

/* ------------------------------------------------------------------------------------------------
 * Projections and the refusals every act shares
 * ---------------------------------------------------------------------------------------------- */

/**
 * The write's levels as the DOMAIN reads them: `id` is a per-call key derived from the ordinal, so a
 * `parentOrdinal` can be expressed as the `parentLevelId` a stored row would carry, and a level that already
 * exists keeps its REAL row id (so a prospective hierarchy is judged in the same id space as the stored one).
 *
 * THE SYNTHETIC KEY IS LOCAL TO THIS CALL and never persisted: the domain uses it to answer "is this parent one
 * of OUR levels, and does it sit above its child", which is what the stored ladder answers with real row ids.
 */
function toProspectiveLevels(
  levels: readonly FinancialDimensionLevelWriteInput[],
  stored?: FinancialDimensionRecord
): FinancialDimensionLevelInput[] {
  const idByOrdinal = new Map((stored?.levels ?? []).map((row) => [row.ordinal, row.id]));
  const keyOf = (ordinal: number): string => idByOrdinal.get(ordinal) ?? `write-${ordinal}`;
  return levels.map((level) => ({
    id: keyOf(level.ordinal),
    levelIdentityId: level.levelIdentityId ?? null,
    ordinal: level.ordinal,
    code: level.code,
    title: level.title,
    valueKind: level.valueKind,
    parentLevelId:
      level.parentOrdinal === undefined || level.parentOrdinal === null
        ? null
        : keyOf(level.parentOrdinal),
    selfHierarchical: level.selfHierarchical === true,
    isActive: level.isActive !== false,
  }));
}

/** What the version SAYS about each identity — §5.6's kind-continuity operand. */
function kindByIdentity(
  record: FinancialDimensionRecord
): ReadonlyMap<string, FinancialDimensionValueKind> {
  const map = new Map<string, FinancialDimensionValueKind>();
  for (const row of record.levels) map.set(row.levelIdentityId, row.valueKind);
  return map;
}

/**
 * The report as a refusal: `assertDimensionVersion` throws the first blocking violation with the complete report
 * attached, and returns silently when nothing blocks. It is named here so the service reads as its own order —
 * refuse, then write — rather than as a domain call whose throwing behaviour the reader has to remember.
 */
function refuseIfBlocking(input: Parameters<typeof assertDimensionVersion>[0]): void {
  assertDimensionVersion(input);
}

/**
 * A non-draft cannot be edited — FS-1's code, because it is FS-1's rule.
 *
 * THIS IS THE READABLE REFUSAL, NOT THE GUARANTEE (F-S5-2a). It answers a caller standing in front of a version
 * that has ALREADY left `DRAFT`, before a transaction opens. The guarantee is the repository's conditional
 * write, which re-checks the same status as part of the mutation — a version can leave `DRAFT` after this read.
 * Both build their refusal with `notEditableVersion`, so the two layers cannot drift into two answers.
 */
function assertDraft(status: string): void {
  if (status === 'DRAFT') return;
  throw notEditableVersion(status);
}

/** The shared 404 for a version that is not this tenant's, is not this scope's, or does not exist. */
function missingVersion(versionId: string): NotFoundException {
  return new NotFoundException({
    statusCode: 404,
    versionId,
    message: 'No such configuration version.',
  });
}

/** An optional ISO instant for the compare-and-set — `null` when absent, 409 when present and malformed. */
function parseInstant(value: string | null, field: string): Date | null {
  if (value === null || value.trim().length === 0) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new ConflictException({
      statusCode: 409,
      code: FINANCIAL_SETTINGS_ERROR.VERSION_CONFLICT,
      field,
      message: `${field} must be an ISO instant; "${value}" is not.`,
    });
  }
  return parsed;
}

/** The version and its payload, as the wire sees them — levels by ordinal, as the domain orders them. */
function toDimensionView(record: FinancialDimensionRecord): FinancialDimensionView {
  return {
    version: {
      id: record.version.id,
      scope: record.version.scope,
      versionNumber: record.version.versionNumber,
      status: record.version.status,
      notes: record.version.notes ?? null,
      createdAt: record.version.createdAt.toISOString(),
      updatedAt: record.version.updatedAt.toISOString(),
      canEdit: record.version.status === 'DRAFT',
    },
    payload: {
      levelCeiling: record.payload.levelCeiling,
      notes: record.payload.notes ?? null,
      levels: orderLevels(record.levels.map(toLevelInput)).map((level) => ({
        levelId: level.id as string,
        levelIdentityId: level.levelIdentityId as string,
        ordinal: level.ordinal,
        code: level.code,
        title: level.title,
        valueKind: level.valueKind,
        parentLevelId: level.parentLevelId,
        selfHierarchical: level.selfHierarchical,
        isActive: level.isActive,
      })),
    },
  };
}

/** The audit payload type this service builds through the gateway — re-exported for the specs. */
export type { AuditOutboxPayload };
