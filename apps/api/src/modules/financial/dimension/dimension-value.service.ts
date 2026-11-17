import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { FinancialPrismaService } from '../database/financial-prisma.service';
import { FinancialAuditGateway } from '../financial-audit.gateway';
import { FINANCIAL_AUDIT_RESOURCE, FINANCIAL_DEFAULT_PAGE_SIZE, FINANCIAL_MAX_PAGE_SIZE } from '../financial.constants';
import type { FinancialActor } from '../financial-actor';
import { FINANCIAL_SETTINGS_AUDIT_ACTION } from '../settings/settings.service';

/**
 * Phase 8C — COST CENTER & PROJECT VALUES (ADR-0009 D1).
 *
 * `FinancialDimensionValue` is the authoritative Cost Center / Project record: values are
 * OPERATIONAL (unversioned) rows hanging off the permanent `levelIdentityId`, exactly as
 * FS-2B's schema comment states ("values are daily operational data"). FS-2B deliberately
 * shipped no route that writes one — this service is that route's owner.
 *
 * THE PARENT RULE (§4.6 rule 2) is decided here because no FK can: the parent LEVEL is
 * version-scoped while values are not. The governing level statement is read from the
 * latest PUBLISHED dimension version that still offers the identity — a value an open
 * ladder no longer offers is REFUSED, the same fail-closed direction posting takes.
 */
export const FINANCIAL_DIMENSION_VALUE_ERROR = {
  IDENTITY_NOT_FOUND: 'FINANCIAL_DIMENSION_IDENTITY_NOT_FOUND',
  LEVEL_NOT_PUBLISHED: 'FINANCIAL_DIMENSION_LEVEL_NOT_PUBLISHED',
  PARENT_MISMATCH: 'FINANCIAL_DIMENSION_VALUE_PARENT_MISMATCH',
  PARENT_FORBIDDEN: 'FINANCIAL_DIMENSION_VALUE_PARENT_FORBIDDEN',
  PARENT_CYCLE: 'FINANCIAL_DIMENSION_VALUE_PARENT_CYCLE',
  PARENT_INACTIVE: 'FINANCIAL_DIMENSION_VALUE_PARENT_INACTIVE',
  DUPLICATE: 'FINANCIAL_DIMENSION_VALUE_DUPLICATE',
  HAS_ACTIVE_CHILDREN: 'FINANCIAL_DIMENSION_VALUE_HAS_CHILDREN',
} as const;

export interface FinancialDimensionValueView {
  id: string;
  levelIdentityId: string;
  code: string;
  title: string;
  parentValueId: string | null;
  isActive: boolean;
  externalRef: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FinancialDimensionValueInput {
  code: string;
  title: string;
  parentValueId?: string | null;
  externalRef?: string | null;
}

const toView = (row: {
  id: string;
  levelIdentityId: string;
  code: string;
  title: string;
  parentValueId: string | null;
  isActive: boolean;
  externalRef: string | null;
  createdAt: Date;
  updatedAt: Date;
}): FinancialDimensionValueView => ({
  id: row.id,
  levelIdentityId: row.levelIdentityId,
  code: row.code,
  title: row.title,
  parentValueId: row.parentValueId,
  isActive: row.isActive,
  externalRef: row.externalRef,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

@Injectable()
export class FinancialDimensionValueService {
  constructor(
    private readonly prisma: FinancialPrismaService,
    private readonly audit: FinancialAuditGateway
  ) {}

  async list(
    actor: FinancialActor,
    levelIdentityId: string | undefined,
    page: number,
    pageSize: number,
    includeInactive: boolean
  ): Promise<{ items: FinancialDimensionValueView[]; total: number; page: number; pageSize: number }> {
    const size = Math.min(pageSize || FINANCIAL_DEFAULT_PAGE_SIZE, FINANCIAL_MAX_PAGE_SIZE);
    const where = {
      tenantId: actor.tenantId,
      ...(levelIdentityId ? { levelIdentityId } : {}),
      ...(includeInactive ? {} : { isActive: true }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.financialDimensionValue.findMany({
        where,
        orderBy: [{ levelIdentityId: 'asc' }, { code: 'asc' }],
        skip: (page - 1) * size,
        take: size,
      }),
      this.prisma.financialDimensionValue.count({ where }),
    ]);
    return { items: rows.map(toView), total, page, pageSize: size };
  }

  async get(actor: FinancialActor, id: string): Promise<FinancialDimensionValueView> {
    const row = await this.prisma.financialDimensionValue.findFirst({
      where: { tenantId: actor.tenantId, id },
    });
    if (!row) throw new NotFoundException('Dimension value not found.');
    return toView(row);
  }

  /**
   * The level statement that governs THIS IDENTITY, from the latest PUBLISHED version
   * offering it. Returns null when no published ladder offers the identity — creation is
   * then refused rather than minting a value posting could never use.
   */
  private async governingLevel(tenantId: string, levelIdentityId: string) {
    const levels = await this.prisma.financialDimensionLevel.findMany({
      where: {
        tenantId,
        levelIdentityId,
        isActive: true,
        dimensionConfiguration: { version: { status: 'PUBLISHED' } },
      },
      orderBy: { versionId: 'desc' },
      include: { dimensionConfiguration: { select: { version: { select: { effectiveFrom: true } } } } },
    });
    if (levels.length === 0) return null;
    levels.sort((a, b) =>
      (b.dimensionConfiguration.version.effectiveFrom?.getTime() ?? 0) -
      (a.dimensionConfiguration.version.effectiveFrom?.getTime() ?? 0)
    );
    return levels[0];
  }

  /**
   * §4.6 rule 2: WHERE may a value's parent live? Self-hierarchical level → the SAME
   * identity. Chained level → the parent LEVEL's identity. Neither → no parent allowed.
   */
  private async assertParent(
    actor: FinancialActor,
    level: { selfHierarchical: boolean; parentLevelId: string | null; levelIdentityId: string },
    parentValueId: string | null,
    selfId: string | null
  ): Promise<void> {
    if (parentValueId === null) return;
    if (!level.selfHierarchical && !level.parentLevelId) {
      throw new BadRequestException(FINANCIAL_DIMENSION_VALUE_ERROR.PARENT_FORBIDDEN);
    }
    const parent = await this.prisma.financialDimensionValue.findFirst({
      where: { tenantId: actor.tenantId, id: parentValueId },
      include: { levelIdentity: { select: { levels: { select: { id: true } } } } },
    });
    if (!parent) throw new BadRequestException(FINANCIAL_DIMENSION_VALUE_ERROR.PARENT_MISMATCH);
    if (!parent.isActive) throw new BadRequestException(FINANCIAL_DIMENSION_VALUE_ERROR.PARENT_INACTIVE);
    if (level.selfHierarchical) {
      if (parent.levelIdentityId !== level.levelIdentityId) {
        throw new BadRequestException(FINANCIAL_DIMENSION_VALUE_ERROR.PARENT_MISMATCH);
      }
      if (selfId && parentValueId === selfId) {
        throw new BadRequestException(FINANCIAL_DIMENSION_VALUE_ERROR.PARENT_CYCLE);
      }
      // WALK THE CHAIN: self-hierarchy must stay a tree, never a ring.
      let cursor: string | null = parentValueId;
      const seen = new Set<string>([selfId ?? '']);
      for (let depth = 0; cursor && depth < 64; depth++) {
        if (seen.has(cursor)) throw new BadRequestException(FINANCIAL_DIMENSION_VALUE_ERROR.PARENT_CYCLE);
        seen.add(cursor);
        const row: { parentValueId: string | null } | null = await this.prisma.financialDimensionValue.findUnique({
          where: { tenantId_id: { tenantId: actor.tenantId, id: cursor } },
          select: { parentValueId: true },
        });
        cursor = row?.parentValueId ?? null;
      }
    } else {
      // parent level's identity is decided by the parent LEVEL row of the same version.
      const parentLevel = await this.prisma.financialDimensionLevel.findFirst({
        where: { tenantId: actor.tenantId, id: level.parentLevelId! },
        select: { levelIdentityId: true },
      });
      if (!parentLevel || parent.levelIdentityId !== parentLevel.levelIdentityId) {
        throw new BadRequestException(FINANCIAL_DIMENSION_VALUE_ERROR.PARENT_MISMATCH);
      }
    }
  }

  async create(
    actor: FinancialActor,
    levelIdentityId: string,
    input: FinancialDimensionValueInput
  ): Promise<FinancialDimensionValueView> {
    const identity = await this.prisma.financialDimensionLevelIdentity.findFirst({
      where: { tenantId: actor.tenantId, id: levelIdentityId },
    });
    if (!identity) throw new NotFoundException(FINANCIAL_DIMENSION_VALUE_ERROR.IDENTITY_NOT_FOUND);
    const level = await this.governingLevel(actor.tenantId, levelIdentityId);
    if (!level) throw new ForbiddenException(FINANCIAL_DIMENSION_VALUE_ERROR.LEVEL_NOT_PUBLISHED);
    const parentValueId = input.parentValueId ?? null;
    await this.assertParent(actor, level, parentValueId, null);
    let row;
    try {
      row = await this.prisma.financialDimensionValue.create({
        data: {
          tenantId: actor.tenantId,
          levelIdentityId,
          code: input.code,
          title: input.title,
          parentValueId,
          externalRef: input.externalRef ?? null,
        },
      });
    } catch (error) {
      if (typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002') {
        throw new ConflictException(FINANCIAL_DIMENSION_VALUE_ERROR.DUPLICATE);
      }
      throw error;
    }
    await this.audit.record(actor, {
      action: FINANCIAL_SETTINGS_AUDIT_ACTION.CREATE,
      resource: FINANCIAL_AUDIT_RESOURCE.SETTINGS,
      resourceId: row.id,
      newValue: { levelIdentityId, code: input.code, title: input.title, parentValueId },
    });
    return toView(row);
  }

  async update(
    actor: FinancialActor,
    id: string,
    input: Partial<FinancialDimensionValueInput>
  ): Promise<FinancialDimensionValueView> {
    const existing = await this.prisma.financialDimensionValue.findFirst({
      where: { tenantId: actor.tenantId, id },
    });
    if (!existing) throw new NotFoundException('Dimension value not found.');
    const level = await this.governingLevel(actor.tenantId, existing.levelIdentityId);
    const parentValueId = input.parentValueId === undefined ? existing.parentValueId : input.parentValueId;
    if (level) await this.assertParent(actor, level, parentValueId, id);
    else if (parentValueId !== existing.parentValueId) {
      throw new ForbiddenException(FINANCIAL_DIMENSION_VALUE_ERROR.LEVEL_NOT_PUBLISHED);
    }
    let row;
    try {
      row = await this.prisma.financialDimensionValue.update({
        where: { tenantId_id: { tenantId: actor.tenantId, id } },
        data: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.externalRef !== undefined ? { externalRef: input.externalRef } : {}),
          parentValueId,
        },
      });
    } catch (error) {
      if (typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002') {
        throw new ConflictException(FINANCIAL_DIMENSION_VALUE_ERROR.DUPLICATE);
      }
      throw error;
    }
    await this.audit.record(actor, {
      action: FINANCIAL_SETTINGS_AUDIT_ACTION.UPDATE,
      resource: FINANCIAL_AUDIT_RESOURCE.SETTINGS,
      resourceId: row.id,
      oldValue: { title: existing.title, parentValueId: existing.parentValueId },
      newValue: { title: row.title, parentValueId: row.parentValueId },
    });
    return toView(row);
  }

  async setActive(actor: FinancialActor, id: string, active: boolean): Promise<FinancialDimensionValueView> {
    const existing = await this.prisma.financialDimensionValue.findFirst({
      where: { tenantId: actor.tenantId, id },
    });
    if (!existing) throw new NotFoundException('Dimension value not found.');
    if (!active) {
      const activeChildren = await this.prisma.financialDimensionValue.count({
        where: { tenantId: actor.tenantId, parentValueId: id, isActive: true },
      });
      if (activeChildren > 0) {
        throw new ConflictException(FINANCIAL_DIMENSION_VALUE_ERROR.HAS_ACTIVE_CHILDREN);
      }
    }
    const row = await this.prisma.financialDimensionValue.update({
      where: { tenantId_id: { tenantId: actor.tenantId, id } },
      data: { isActive: active },
    });
    await this.audit.record(actor, {
      action: FINANCIAL_SETTINGS_AUDIT_ACTION.UPDATE,
      resource: FINANCIAL_AUDIT_RESOURCE.SETTINGS,
      resourceId: row.id,
      oldValue: { isActive: existing.isActive },
      newValue: { isActive: row.isActive },
    });
    return toView(row);
  }
}
