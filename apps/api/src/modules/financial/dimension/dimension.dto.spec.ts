import 'reflect-metadata';
import { readFileSync } from 'fs';
import { join } from 'path';
import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';
import {
  CreateFinancialDimensionVersionDto,
  FinancialDimensionPayloadDto,
  UpdateFinancialDimensionPayloadDto,
} from './dimension.dto';
import {
  FINANCIAL_DIMENSION_VALUE_KINDS,
  FINANCIAL_MAX_DIMENSION_LEVEL_CEILING,
  FINANCIAL_MAX_DIMENSION_LEVEL_CODE_LENGTH,
  FINANCIAL_MAX_DIMENSION_LEVEL_TITLE_LENGTH,
  FINANCIAL_MIN_DIMENSION_LEVEL_CEILING,
} from './dimension';

/**
 * FS-2B / STAGE 4 — THE DIMENSION WIRE CONTRACT: what the two bodies bound, and what they refuse to bound.
 *
 * The helper runs class-validator with the EXACT options the global `ValidationPipe` uses
 * (`whitelist` + `forbidNonWhitelisted` + `forbidUnknownValues` + implicit conversion), so a forbidden field is
 * refused here exactly as it is in production rather than silently dropped — the pattern `chart.dto.spec.ts` and
 * `check-request.dto.spec.ts` established for this module.
 *
 * WHAT IS PINNED, AND WHAT IS DELIBERATELY NOT
 * --------------------------------------------
 *  1. Every field the plan keeps off the wire is refused on EVERY body, and refused BY NAME: `tenantId`,
 *     `status`, `versionNumber`, `effectiveFrom`, `effectiveTo`, `supersededById`, `id`, `versionId`,
 *     `dimensionConfigurationId`, `createdByUserId`, and — inside a rung — `levelId`/`parentLevelId`. A forbidden
 *     field must be a typed 400, never a value that "took effect" in the caller's head.
 *  2. Column widths are mirrored (`code` 32, `title` 100, `notes` 500) and so are §5.2's two ladder bounds, and
 *     NOTHING MORE is mirrored: no contiguity, no ceiling-covers-the-ladder check, no hierarchy direction, no
 *     identity duplication. Those are statements about a SET and belong to `dimension.ts`; the last test in this
 *     file asserts the DTO restates none of them.
 *  3. `null` and *omitted* are different facts for `levelIdentityId`, `parentOrdinal`, `notes`,
 *     `cloneFromVersionId` and `expectedUpdatedAt`, and both survive validation: the service reads "mint a new
 *     identity" and "keep this one" differently (`?? null`), and "clear the note" differently from "leave it".
 *  4. NO DTO DEFAULTS ANYTHING. `levels` is `undefined` when nobody stated it, not `[]`; `selfHierarchical` and
 *     `isActive` are `undefined`, not `false`/`true`. Those defaults are the REPOSITORY's, applied where the
 *     column can see them — a DTO that pre-filled a value would move a decision into the transport layer.
 *  5. The ladder is validated as a NESTED body, which is the whole reason `levels` is a property of the payload
 *     object rather than a bare array body: an unknown field inside a rung is refused by name rather than
 *     travelling to the service untouched.
 */

/** Every failing property path, nested ones included; a forbidden rung field must NAME itself. */
function failedPaths(errors: ValidationError[], prefix = ''): string[] {
  const paths: string[] = [];
  for (const error of errors) {
    const path = prefix === '' ? error.property : `${prefix}.${error.property}`;
    if (error.constraints && Object.keys(error.constraints).length > 0) paths.push(path);
    for (const child of error.children ?? []) paths.push(...failedPaths([child], path));
  }
  return paths;
}

async function check<T extends object>(cls: new () => T, payload: Record<string, unknown>) {
  const instance = plainToInstance(cls, payload, { enableImplicitConversion: true });
  const errors = await validate(instance, {
    whitelist: true,
    forbidNonWhitelisted: true,
    forbidUnknownValues: true,
  });
  return { instance, failed: failedPaths(errors), errors };
}

/** A file's CODE: comments removed — the header prose NAMES tokens a scan must not count. */
function codeOf(file: string): string {
  return readFileSync(join(__dirname, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

const UUID = '11111111-1111-4111-8111-111111111111';

/** One rung, as the plan states it — the baseline every rung case extends. */
const rung = (overrides: Record<string, unknown> = {}) => ({
  ordinal: 1,
  code: 'CC',
  title: 'مرکز هزینه',
  valueKind: 'COST_CENTER',
  ...overrides,
});

/** A payload that is legal in every respect: the ceiling covers the one rung it states. */
const payload = (overrides: Record<string, unknown> = {}) => ({
  levelCeiling: 2,
  levels: [rung()],
  ...overrides,
});

/** Both bodies, with their own legal minimum — the pair most cases are asserted against. */
const BODIES: Array<[string, new () => object]> = [
  ['Create', CreateFinancialDimensionVersionDto],
  ['Update', UpdateFinancialDimensionPayloadDto],
];

describe('FS-2B / Stage 4 — the dimension version bodies', () => {
  it('shares ONE payload shape between create and update, so the two bodies cannot drift', () => {
    for (const [name, cls] of BODIES) {
      expect({ name, sharedPayload: Object.getPrototypeOf(cls.prototype) }).toEqual({
        name,
        sharedPayload: FinancialDimensionPayloadDto.prototype,
      });
    }
  });

  it('accepts the minimum both routes need: a ceiling, and nothing else', async () => {
    for (const [name, cls] of BODIES) {
      const { instance, failed } = await check(cls, { levelCeiling: 2 });
      expect({ name, failed }).toEqual({ name, failed: [] });
      expect((instance as { levelCeiling: number }).levelCeiling).toBe(2);
    }
  });

  it('accepts `levelCeiling: 0` — an EMPTY ladder is a legitimate configuration (§5.2 / D5)', async () => {
    const { instance, failed } = await check(CreateFinancialDimensionVersionDto, {
      levelCeiling: 0,
    });
    expect(failed).toEqual([]);
    expect(instance.levelCeiling).toBe(0);
  });

  it('requires `levelCeiling`, and bounds it to 0..6 — the six-level ceiling of §5.2', async () => {
    for (const [name, cls] of BODIES) {
      const { failed } = await check(cls, {});
      expect({ name, failed }).toEqual({ name, failed: ['levelCeiling'] });

      for (const levelCeiling of [
        FINANCIAL_MIN_DIMENSION_LEVEL_CEILING,
        FINANCIAL_MAX_DIMENSION_LEVEL_CEILING,
      ]) {
        const legal = await check(cls, { levelCeiling });
        expect({ name, levelCeiling, failed: legal.failed }).toEqual({
          name,
          levelCeiling,
          failed: [],
        });
      }
      for (const levelCeiling of [7, -1, 2.5]) {
        const illegal = await check(cls, { levelCeiling });
        expect({ name, levelCeiling, failed: illegal.failed }).toEqual({
          name,
          levelCeiling,
          failed: ['levelCeiling'],
        });
      }
    }
  });

  it('bounds the LADDER to six rungs — the bound belongs to the array, and it names the array', async () => {
    const rungs = (count: number) =>
      Array.from({ length: count }, (_v, index) =>
        rung({ ordinal: index + 1, code: `${index + 1}` })
      );

    const legal = await check(CreateFinancialDimensionVersionDto, {
      levelCeiling: 6,
      levels: rungs(FINANCIAL_MAX_DIMENSION_LEVEL_CEILING),
    });
    expect(legal.failed).toEqual([]);

    const illegal = await check(CreateFinancialDimensionVersionDto, {
      levelCeiling: 6,
      levels: rungs(FINANCIAL_MAX_DIMENSION_LEVEL_CEILING + 1),
    });
    // Seven rungs cannot all be legal: `ordinal` is bounded to 1..6 as well, so the seventh rung NAMES
    // ITSELF in addition to the array that carries it. Both statements are pinned, neither is inferred.
    expect([...illegal.failed].sort()).toEqual(['levels', 'levels.6.ordinal'].sort());
  });

  it('mirrors the COLUMN widths of a rung, and names the rung that overflows', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ code: 'C'.repeat(FINANCIAL_MAX_DIMENSION_LEVEL_CODE_LENGTH + 1) }, 'levels.0.code'],
      [{ code: '' }, 'levels.0.code'],
      [{ title: 'م'.repeat(FINANCIAL_MAX_DIMENSION_LEVEL_TITLE_LENGTH + 1) }, 'levels.0.title'],
      [{ ordinal: 0 }, 'levels.0.ordinal'],
      [{ ordinal: FINANCIAL_MAX_DIMENSION_LEVEL_CEILING + 1 }, 'levels.0.ordinal'],
      [{ valueKind: 'BRANCH' }, 'levels.0.valueKind'],
    ];
    for (const [override, path] of cases) {
      const { failed } = await check(
        CreateFinancialDimensionVersionDto,
        payload({ levels: [rung(override)] })
      );
      expect({ override, failed }).toEqual({ override, failed: [path] });
    }

    // The bounds are inclusive: the LAST legal width passes, so the case above is a bound and not a guess.
    const boundary = await check(CreateFinancialDimensionVersionDto, {
      levelCeiling: 6,
      levels: [
        rung({
          code: 'C'.repeat(FINANCIAL_MAX_DIMENSION_LEVEL_CODE_LENGTH),
          title: 'م'.repeat(FINANCIAL_MAX_DIMENSION_LEVEL_TITLE_LENGTH),
          ordinal: FINANCIAL_MAX_DIMENSION_LEVEL_CEILING,
        }),
      ],
    });
    expect(boundary.failed).toEqual([]);
  });

  it('accepts every value kind the domain declares, and refuses one it does not', async () => {
    for (const valueKind of FINANCIAL_DIMENSION_VALUE_KINDS) {
      const { failed } = await check(
        CreateFinancialDimensionVersionDto,
        payload({ levels: [rung({ valueKind })] })
      );
      expect({ valueKind, failed }).toEqual({ valueKind, failed: [] });
    }
  });

  it('requires each rung to state its ordinal, code, title and value kind — by name', async () => {
    for (const field of ['ordinal', 'code', 'title', 'valueKind']) {
      const partial = rung();
      delete (partial as Record<string, unknown>)[field];
      const { failed } = await check(
        CreateFinancialDimensionVersionDto,
        payload({ levels: [partial] })
      );
      expect({ field, failed }).toEqual({ field, failed: [`levels.0.${field}`] });
    }
  });
});

describe('FS-2B / Stage 4 — what the dimension bodies refuse', () => {
  /** Fields the plan keeps OFF the wire: the tenant, the lifecycle, ownership, and row identity. */
  const FORBIDDEN_ON_TOP: string[] = [
    'tenantId',
    'status',
    'versionNumber',
    'effectiveFrom',
    'effectiveTo',
    'supersededById',
    'validatedAt',
    'publishedAt',
    'archivedAt',
    'id',
    'versionId',
    'dimensionConfigurationId',
    'createdByUserId',
    'levelId',
    'levelIdentityId',
    'parentOrdinal',
  ];

  it('refuses every off-the-wire field on BOTH bodies, by NAME — a typed 400, never a silent drop', async () => {
    for (const [name, cls] of BODIES) {
      for (const field of FORBIDDEN_ON_TOP) {
        const { failed } = await check(cls, { levelCeiling: 1, [field]: UUID });
        expect({ name, field, failed }).toEqual({ name, field, failed: [field] });
      }
    }
  });

  it('refuses an off-the-wire field INSIDE a rung — the nested body is validated, not passed through', async () => {
    for (const field of [
      'tenantId',
      'levelId',
      'parentLevelId',
      'dimensionConfigurationId',
      'versionId',
      'id',
    ]) {
      const { failed } = await check(CreateFinancialDimensionVersionDto, {
        levelCeiling: 1,
        levels: [rung({ [field]: UUID })],
      });
      expect({ field, failed }).toEqual({ field, failed: [`levels.0.${field}`] });
    }
  });

  it('lets `null` through every optional field, and still BOUNDS what is sent', async () => {
    const nulls = await check(CreateFinancialDimensionVersionDto, {
      levelCeiling: 2,
      notes: null,
      cloneFromVersionId: null,
      levels: [
        rung({
          levelIdentityId: null,
          parentOrdinal: null,
          selfHierarchical: null,
          isActive: null,
        }),
      ],
    });
    expect(nulls.failed).toEqual([]);

    const cases: Array<[Record<string, unknown>, string]> = [
      [{ levels: [rung({ levelIdentityId: 'not-a-uuid' })] }, 'levels.0.levelIdentityId'],
      [{ levels: [rung({ parentOrdinal: 0 })] }, 'levels.0.parentOrdinal'],
      [{ notes: 'ن'.repeat(501) }, 'notes'],
      [{ cloneFromVersionId: 'not-a-uuid' }, 'cloneFromVersionId'],
    ];
    for (const [override, path] of cases) {
      const { failed } = await check(CreateFinancialDimensionVersionDto, {
        levelCeiling: 2,
        ...override,
      });
      expect({ override, failed }).toEqual({ override, failed: [path] });
    }

    // The compare-and-set stamp is FS-1's wire form: a bounded STRING, because the update body is JSON
    // and the SERVICE turns it into an instant.
    const long = await check(UpdateFinancialDimensionPayloadDto, {
      levelCeiling: 2,
      expectedUpdatedAt: 'x'.repeat(41),
    });
    expect(long.failed).toEqual(['expectedUpdatedAt']);
    const legal = await check(UpdateFinancialDimensionPayloadDto, {
      levelCeiling: 2,
      expectedUpdatedAt: '2026-11-12T00:00:00.000Z',
    });
    expect(legal.failed).toEqual([]);
  });

  it('keeps OMITTED distinct from `null` — “mint a new identity” and “keep this one” are different facts', async () => {
    const omitted = await check(CreateFinancialDimensionVersionDto, {
      levelCeiling: 2,
      levels: [rung()],
    });
    expect(omitted.instance.notes).toBeUndefined();
    expect(omitted.instance.cloneFromVersionId).toBeUndefined();
    expect(omitted.instance.levels?.[0].levelIdentityId).toBeUndefined();
    expect(omitted.instance.levels?.[0].parentOrdinal).toBeUndefined();

    const stated = await check(CreateFinancialDimensionVersionDto, {
      levelCeiling: 2,
      notes: null,
      levels: [rung({ levelIdentityId: null, parentOrdinal: null })],
    });
    expect(stated.instance.notes).toBeNull();
    expect(stated.instance.levels?.[0].levelIdentityId).toBeNull();
    expect(stated.instance.levels?.[0].parentOrdinal).toBeNull();
  });

  it('DEFAULTS nothing: an absent `levels`, `selfHierarchical` or `isActive` stays absent', async () => {
    // The defaults (`selfHierarchical ?? false`, `isActive ?? true`) are the REPOSITORY's, applied where
    // the column can see them. A DTO that pre-filled either would move a decision into the transport layer.
    const { instance } = await check(CreateFinancialDimensionVersionDto, {
      levelCeiling: 2,
      levels: [rung()],
    });
    expect(instance.levels).toHaveLength(1);
    expect(instance.levels?.[0].selfHierarchical).toBeUndefined();
    expect(instance.levels?.[0].isActive).toBeUndefined();

    const empty = await check(CreateFinancialDimensionVersionDto, { levelCeiling: 0 });
    expect(empty.instance.levels).toBeUndefined();
  });
});

describe('the dimension DTO restates nothing that is not a transport fact', () => {
  it('declares EXACTLY the thirteen fields of the two bodies — nothing added, nothing dropped', () => {
    const declared = [...codeOf('dimension.dto.ts').matchAll(/^ {2}([a-zA-Z]+)[!?]?:/gm)].map(
      (m) => m[1]
    );
    expect([...new Set(declared)].sort()).toEqual(
      [
        'cloneFromVersionId',
        'code',
        'expectedUpdatedAt',
        'isActive',
        'levelCeiling',
        'levelIdentityId',
        'levels',
        'notes',
        'ordinal',
        'parentOrdinal',
        'selfHierarchical',
        'title',
        'valueKind',
      ].sort()
    );
  });

  it('names no domain judgment — the set-level rules live in `dimension.ts`, and only there', () => {
    const code = codeOf('dimension.dto.ts');
    for (const token of [
      'checkLadder',
      'checkHierarchy',
      'checkChain',
      'checkKindContinuity',
      'checkLevelCeiling',
      'checkWriteHierarchy',
      'checkLevelInUse',
      'checkValueDuplicate',
      'checkValueParents',
      'assertDimensionPayload',
      'assertDimensionVersion',
      'evaluateDimensionVersion',
      'deepestOrdinalFrom',
      'FINANCIAL_DIMENSION_ERROR',
      'FINANCIAL_DIMENSION_REQUIREMENTS',
    ]) {
      expect({ token, present: code.includes(token) }).toEqual({ token, present: false });
    }
  });

  it('accepts no lifecycle field — the four transitions belong to FS-1’s routes, not to this body', () => {
    const code = codeOf('dimension.dto.ts');
    for (const token of [
      'status',
      'versionNumber',
      'effectiveFrom',
      'effectiveTo',
      'supersededById',
      'validatedAt',
      'publishedAt',
      'archivedAt',
    ]) {
      expect({ token, present: new RegExp(`\\b${token}\\b`).test(code) }).toEqual({
        token,
        present: false,
      });
    }
  });

  it('states the ceiling as a RANGE and the ladder as a COUNT — contiguity is not a transport fact', async () => {
    // `levelCeiling: 6` with the single rung 6 is a NON-CONTIGUOUS ladder, and it passes the pipe: the
    // ladder's contiguity is §5.4's judgment, made where the whole SET is visible.
    const { failed } = await check(CreateFinancialDimensionVersionDto, {
      levelCeiling: 6,
      levels: [rung({ ordinal: 6, code: '6' })],
    });
    expect(failed).toEqual([]);
  });
});
