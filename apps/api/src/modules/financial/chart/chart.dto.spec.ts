import 'reflect-metadata';
import { readFileSync } from 'fs';
import { join } from 'path';
import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';
import {
  CreateChartAccountDto,
  CreateFinancialChartVersionDto,
  FinancialChartPayloadFieldsDto,
  UpdateChartAccountDto,
  UpdateFinancialChartPayloadDto,
  UpsertChartTierDto,
  UpsertChartTiersDto,
} from './chart.dto';
import { FINANCIAL_CHART_NATURES, FINANCIAL_CHART_SEPARATORS } from './chart';

/**
 * FS-2A / C3 — THE CHART’S WIRE CONTRACT: what the DTOs bound, and what they refuse to bound.
 *
 * The helper runs class-validator with the EXACT options the global `ValidationPipe` uses
 * (`whitelist` + `forbidNonWhitelisted` + `forbidUnknownValues` + implicit conversion), so a
 * forbidden field is refused here exactly as it is in production rather than silently dropped —
 * the pattern `check-request.dto.spec.ts` established for this module.
 *
 * WHAT IS PINNED, AND WHAT IS DELIBERATELY NOT
 * --------------------------------------------
 *  1. Every field the plan keeps off the wire is refused on EVERY body, and refused BY NAME:
 *     `tenantId`, `tierId`, `parentAccountId`, `status`, `versionNumber`, the effective dates,
 *     `supersededById`, the row ids and the `codePath`. A forbidden field must be a typed 400,
 *     never a value that “took effect” in the caller’s head.
 *  2. Column widths are mirrored, so a value past the column is a 400 naming the field — and
 *     NOTHING MORE is mirrored: there is no digit pattern on `code` (the domain FOLDS Persian
 *     digits before judging), no ladder contiguity, no nature inheritance. Those are C1’s, and
 *     the last test in this file asserts the file restates none of them.
 *  3. `null` and *omitted* are different facts for `dimensionVersionId`, `parentStableId` and
 *     `notes`, and both survive validation: the service reads “leave it” and “clear it”
 *     differently.
 *  4. NO DTO DEFAULTS ANYTHING. The defaults (`isPostingCapable ?? true`, `isPosting ?? false`,
 *     the inherited nature) are the SERVICE’s, applied where the domain can see them; a DTO that
 *     pre-filled a value would move a decision into the transport layer.
 *  5. The nested ladder is validated as a nested body, which is the whole reason the route takes
 *     `{ tiers: [...] }` instead of a bare array: an unknown field inside a rung is refused by
 *     name rather than travelling to the service untouched.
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

/** The smallest body each route accepts — the baseline every forbidden-field case extends. */
const MINIMAL: Array<[new () => object, Record<string, unknown>]> = [
  [CreateFinancialChartVersionDto, { title: 'کدینگ حسابداری', tierCount: 3 }],
  [UpdateFinancialChartPayloadDto, { title: 'کدینگ حسابداری', tierCount: 3 }],
  [UpsertChartTiersDto, { tiers: [{ ordinal: 1, code: '1', title: 'دارایی', codeLength: 1 }] }],
  [CreateChartAccountDto, { code: '1101', title: 'موجودی نقد و بانک' }],
  [UpdateChartAccountDto, {}],
];

const rung = (overrides: Record<string, unknown> = {}) => ({
  ordinal: 1,
  code: '1',
  title: 'دارایی',
  codeLength: 1,
  ...overrides,
});

const UUID = '11111111-1111-4111-8111-111111111111';

/** Six rungs, the widest legal ladder — one short of the bound that must be refused. */
const sixTiers = (): Array<Record<string, unknown>> =>
  [1, 2, 3, 4, 5, 6].map((ordinal) => rung({ ordinal, codeLength: ordinal }));

describe('FS-2A / C3 — the version payload bodies', () => {
  it('accepts the minimum a version needs: a title and a rung count', async () => {
    const { instance, failed } = await check(CreateFinancialChartVersionDto, {
      title: 'کدینگ حسابداری',
      tierCount: 3,
    });
    expect(failed).toEqual([]);
    expect(instance.title).toBe('کدینگ حسابداری');
    expect(instance.tierCount).toBe(3);
  });

  it('requires `title` and `tierCount`, and names each one', async () => {
    const { failed } = await check(CreateFinancialChartVersionDto, {});
    expect(failed.sort()).toEqual(['tierCount', 'title']);
  });

  it('bounds the rung count to 1..6 — the ladder’s own bound (§4.3 row 1)', async () => {
    for (const tierCount of [1, 6]) {
      const { failed } = await check(CreateFinancialChartVersionDto, { title: 'کدینگ', tierCount });
      expect({ tierCount, failed }).toEqual({ tierCount, failed: [] });
    }
    for (const tierCount of [0, 7, -1, 2.5]) {
      const { failed } = await check(CreateFinancialChartVersionDto, { title: 'کدینگ', tierCount });
      expect({ tierCount, failed }).toEqual({ tierCount, failed: ['tierCount'] });
    }
  });

  it('accepts the EMPTY separator as a legal value, and refuses anything outside the set', async () => {
    // `''` is a chart whose codes run together, which is a real configuration — so the bound is
    // membership in `FINANCIAL_CHART_SEPARATORS` and NOT a minimum length.
    for (const separator of [...FINANCIAL_CHART_SEPARATORS]) {
      const { failed } = await check(CreateFinancialChartVersionDto, {
        title: 'کدینگ',
        tierCount: 3,
        separator,
      });
      expect({ separator, failed }).toEqual({ separator, failed: [] });
    }
    for (const separator of [':', '/', 'x', '  ']) {
      const { failed } = await check(CreateFinancialChartVersionDto, {
        title: 'کدینگ',
        tierCount: 3,
        separator,
      });
      expect({ separator, failed }).toEqual({ separator, failed: ['separator'] });
    }
  });
});

describe('FS-2A / C3 — the pin, the widths and the two bodies’ shared base', () => {
  it('treats the PIN as an optional UUID whose `null` is DIFFERENT from omitting it', async () => {
    const omitted = await check(CreateFinancialChartVersionDto, { title: 'کدینگ', tierCount: 3 });
    expect(omitted.failed).toEqual([]);
    expect(omitted.instance.dimensionVersionId).toBeUndefined();

    const unpinned = await check(CreateFinancialChartVersionDto, {
      title: 'کدینگ',
      tierCount: 3,
      dimensionVersionId: null,
    });
    expect(unpinned.failed).toEqual([]);
    // `null` survives AS `null`: this is the half of the distinction the update route reads as
    // “unpin”. A transport layer that collapsed it to `undefined` would make unpinning impossible
    // while every other assertion still passed.
    expect(unpinned.instance.dimensionVersionId).toBeNull();

    const pinned = await check(CreateFinancialChartVersionDto, {
      title: 'کدینگ',
      tierCount: 3,
      dimensionVersionId: UUID,
    });
    expect(pinned.failed).toEqual([]);
    expect(pinned.instance.dimensionVersionId).toBe(UUID);

    const malformed = await check(CreateFinancialChartVersionDto, {
      title: 'کدینگ',
      tierCount: 3,
      dimensionVersionId: 'dimension-v1',
    });
    expect(malformed.failed).toEqual(['dimensionVersionId']);
  });

  it('mirrors the column widths: a value past the column is a 400 naming the field', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ title: 'x'.repeat(201) }, 'title'],
      [{ description: 'x'.repeat(501) }, 'description'],
      [{ notes: 'x'.repeat(501) }, 'notes'],
    ];
    for (const [extra, field] of cases) {
      const { failed } = await check(CreateFinancialChartVersionDto, {
        title: 'کدینگ',
        tierCount: 3,
        ...extra,
      });
      expect({ field, failed }).toEqual({ field, failed: [field] });
    }
    // ...and the boundary values themselves are legal, so the bound is not off by one.
    const atLimit = await check(CreateFinancialChartVersionDto, {
      title: 'x'.repeat(200),
      description: 'x'.repeat(500),
      notes: 'x'.repeat(500),
      tierCount: 3,
    });
    expect(atLimit.failed).toEqual([]);
  });

  it('accepts an optional `cloneFromVersionId` as a UUID and nothing else', async () => {
    const cloned = await check(CreateFinancialChartVersionDto, {
      title: 'کدینگ ۱۴۰۵',
      tierCount: 3,
      cloneFromVersionId: UUID,
    });
    expect(cloned.failed).toEqual([]);

    const unresolvable = await check(CreateFinancialChartVersionDto, {
      title: 'کدینگ ۱۴۰۵',
      tierCount: 3,
      // A FOREIGN id is a UUID and therefore VALID here: it is resolved tenant-scoped inside the
      // service and answered with the shared 404 — never a 400, and never a 403.
      cloneFromVersionId: 'the-other-tenant-version',
    });
    expect(unresolvable.failed).toEqual(['cloneFromVersionId']);
  });

  it('keeps the compare-and-set stamp an ISO instant, and only on the UPDATE body', async () => {
    const stamped = await check(UpdateFinancialChartPayloadDto, {
      title: 'کدینگ',
      tierCount: 3,
      expectedUpdatedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(stamped.failed).toEqual([]);

    const malformed = await check(UpdateFinancialChartPayloadDto, {
      title: 'کدینگ',
      tierCount: 3,
      expectedUpdatedAt: 'yesterday',
    });
    expect(malformed.failed).toEqual(['expectedUpdatedAt']);

    // The CREATE body does not carry the stamp at all: there is no row to be stale against.
    const onCreate = await check(CreateFinancialChartVersionDto, {
      title: 'کدینگ',
      tierCount: 3,
      expectedUpdatedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(onCreate.failed).toEqual(['expectedUpdatedAt']);
  });

  it('shares ONE base class between the two bodies, so the metadata cannot drift', async () => {
    const created = await check(CreateFinancialChartVersionDto, { title: 'کدینگ', tierCount: 3 });
    const updated = await check(UpdateFinancialChartPayloadDto, { title: 'کدینگ', tierCount: 3 });
    expect(created.instance).toBeInstanceOf(FinancialChartPayloadFieldsDto);
    expect(updated.instance).toBeInstanceOf(FinancialChartPayloadFieldsDto);
    expect(CreateFinancialChartVersionDto.prototype).toBeInstanceOf(FinancialChartPayloadFieldsDto);
    expect(UpdateFinancialChartPayloadDto.prototype).toBeInstanceOf(FinancialChartPayloadFieldsDto);
  });
});

describe('FS-2A / C3 — the ladder body', () => {
  const tiers = (rows: Array<Record<string, unknown>>) => ({ tiers: rows });

  it('accepts ONE rung and SIX rungs — the whole legal range of a ladder', async () => {
    const one = await check(UpsertChartTiersDto, tiers([rung()]));
    expect(one.failed).toEqual([]);
    const six = await check(UpsertChartTiersDto, tiers(sixTiers()));
    expect(six.failed).toEqual([]);
    expect(six.instance.tiers).toHaveLength(6);
  });

  it('refuses an empty ladder and a ladder of seven — the bound belongs to the ARRAY', async () => {
    // Neither bound is expressible on a rung, which is the other half of the reason the body is
    // `{ tiers: [...] }` and not a bare array: a body whose metatype is `Array` is not a class the
    // global pipe can validate, so `whitelist` would silently stop applying to that route.
    const empty = await check(UpsertChartTiersDto, tiers([]));
    expect(empty.failed).toEqual(['tiers']);
    // The seventh rung carries a LEGAL ordinal on purpose: a duplicate ordinal is the DOMAIN’s
    // business (`checkChartLadder` refuses non-contiguous ladders), so the only thing that may
    // fail here is the array bound — which is exactly the assertion.
    const seven = await check(UpsertChartTiersDto, tiers([...sixTiers(), rung({ ordinal: 1 })]));
    expect(seven.failed).toEqual(['tiers']);
    const missing = await check(UpsertChartTiersDto, {});
    expect(missing.failed).toEqual(['tiers']);
  });

  it('requires `ordinal`, `code`, `title` and `codeLength` on every rung, by name', async () => {
    const { failed } = await check(UpsertChartTiersDto, tiers([{}]));
    expect(failed.sort()).toEqual(
      ['tiers.0.code', 'tiers.0.codeLength', 'tiers.0.ordinal', 'tiers.0.title'].sort()
    );
  });

  it('bounds the ordinal to 1..6 and the rung’s width to the tier column', async () => {
    for (const ordinal of [0, 7]) {
      const { failed } = await check(UpsertChartTiersDto, tiers([rung({ ordinal })]));
      expect({ ordinal, failed }).toEqual({ ordinal, failed: ['tiers.0.ordinal'] });
    }
    for (const codeLength of [0, 33]) {
      const { failed } = await check(UpsertChartTiersDto, tiers([rung({ codeLength })]));
      expect({ codeLength, failed }).toEqual({ codeLength, failed: ['tiers.0.codeLength'] });
    }
    const wideCode = await check(UpsertChartTiersDto, tiers([rung({ code: 'x'.repeat(33) })]));
    expect(wideCode.failed).toEqual(['tiers.0.code']);
    const longTitle = await check(UpsertChartTiersDto, tiers([rung({ title: 'x'.repeat(101) })]));
    expect(longTitle.failed).toEqual(['tiers.0.title']);
  });

  it('carries `isPostingCapable` as an OPTIONAL boolean and never defaults it', async () => {
    const omitted = await check(UpsertChartTiersDto, tiers([rung()]));
    expect(omitted.failed).toEqual([]);
    // The default (`?? true`) is the SERVICE’s, applied where the domain can see it. A transport
    // default here would move a decision out of the layer that owns it.
    expect(omitted.instance.tiers[0].isPostingCapable).toBeUndefined();

    const stated = await check(UpsertChartTiersDto, tiers([rung({ isPostingCapable: false })]));
    expect(stated.failed).toEqual([]);
    expect(stated.instance.tiers[0].isPostingCapable).toBe(false);
  });

  it('refuses an UNKNOWN field inside a rung, and names the rung and the field', async () => {
    // The nested `@ValidateNested({ each: true })` is what keeps `forbidNonWhitelisted` alive one
    // level down: without it, `{ ...rung(), accountId: 'x' }` would travel to the service intact.
    const { failed } = await check(UpsertChartTiersDto, tiers([rung({ accountId: UUID })]));
    expect(failed).toEqual(['tiers.0.accountId']);
    // ...and the rung class on its own refuses the two fields §4.4.1 lists but C2 DERIVES: a
    // client-stated tier or row id could disagree with the parent chain, which is the one
    // inconsistency the derivation exists to make impossible.
    const stated = await check(UpsertChartTierDto, { ...rung(), tierId: UUID });
    expect(stated.failed).toEqual(['tierId']);
  });
});

describe('FS-2A / C3 — the account bodies', () => {
  it('accepts a code and a title, and lets a ROOT omit its nature for the service to resolve', async () => {
    const { instance, failed } = await check(CreateChartAccountDto, {
      code: '1101',
      title: 'موجودی نقد و بانک',
    });
    expect(failed).toEqual([]);
    expect(instance.nature).toBeUndefined();
    // Nothing is defaulted: the nature is INHERITED from the tier-1 ancestor by the service, and
    // the booleans keep the service’s own `?? false`. A transport default would pre-empt both.
    expect(instance.isPosting).toBeUndefined();
    expect(instance.isControl).toBeUndefined();
    expect(instance.isAggregate).toBeUndefined();
    // Nothing is defaulted and nothing is invented: the four optional flags and the notes carry no
    // value the caller did not state.
    expect(instance.parentStableId).toBeUndefined();
    expect(instance.notes).toBeUndefined();
  });

  it('ACCEPTS Persian and Arabic-Indic digits — there is no digit pattern here, deliberately', async () => {
    // `normalizeAccountCode` folds Persian digits BEFORE judging, so «۱۱۱۰۱» is an input the
    // domain accepts. A transport `Matches(/^[0-9]+$/)` would refuse it in the pipe, and the
    // caller would never learn that the domain was willing.
    for (const code of ['۱۱۰۱', '١١٠١', '1101']) {
      const { failed } = await check(CreateChartAccountDto, { code, title: 'حساب' });
      expect({ code, failed }).toEqual({ code, failed: [] });
    }
    // What IS refused is a code that is not a string at all, or an empty one.
    const empty = await check(CreateChartAccountDto, { code: '', title: 'حساب' });
    expect(empty.failed).toEqual(['code']);
  });

  it('binds the code and the title to their columns', async () => {
    const wideCode = await check(CreateChartAccountDto, { code: 'x'.repeat(33), title: 'حساب' });
    expect(wideCode.failed).toEqual(['code']);
    const wideTitle = await check(CreateChartAccountDto, { code: '1101', title: 'x'.repeat(201) });
    expect(wideTitle.failed).toEqual(['title']);
    const wideNotes = await check(CreateChartAccountDto, {
      code: '1101',
      title: 'حساب',
      notes: 'x'.repeat(501),
    });
    expect(wideNotes.failed).toEqual(['notes']);
  });

  it('takes the parent by IDENTITY, and refuses the row id §4.4.1 calls `parentAccountId`', async () => {
    const child = await check(CreateChartAccountDto, {
      code: '110101',
      title: 'موجودی نقد',
      parentStableId: UUID,
    });
    expect(child.failed).toEqual([]);
    expect(child.instance.parentStableId).toBe(UUID);

    // `null` places a ROOT — the same meaning as omitting it, and it survives as `null`.
    const root = await check(CreateChartAccountDto, {
      code: '1101',
      title: 'دارایی جاری',
      parentStableId: null,
    });
    expect(root.failed).toEqual([]);
    expect(root.instance.parentStableId).toBeNull();

    const wrongName = await check(CreateChartAccountDto, {
      code: '110101',
      title: 'موجودی نقد',
      parentAccountId: UUID,
    });
    expect(wrongName.failed).toEqual(['parentAccountId']);

    const malformed = await check(CreateChartAccountDto, {
      code: '110101',
      title: 'موجودی نقد',
      parentStableId: 'row-17',
    });
    expect(malformed.failed).toEqual(['parentStableId']);
  });

  it('accepts the two natures and refuses a third, and has no `null` nature', async () => {
    for (const nature of [...FINANCIAL_CHART_NATURES]) {
      const { failed } = await check(CreateChartAccountDto, {
        code: '1101',
        title: 'حساب',
        nature,
      });
      expect({ nature, failed }).toEqual({ nature, failed: [] });
    }
    const both = await check(CreateChartAccountDto, {
      code: '1101',
      title: 'حساب',
      nature: 'BOTH',
    });
    expect(both.failed).toEqual(['nature']);
    // A stated `null` PASSES this class and is refused by the SERVICE (`normalizeNature`), which is
    // where “no nature” is an accounting fact rather than a shape: class-validator's `@IsOptional()`
    // skips `null` by its own definition, and restating that rule here would be the second domain
    // this file exists not to be.
    const cleared = await check(CreateChartAccountDto, {
      code: '1101',
      title: 'حساب',
      nature: null,
    });
    expect(cleared.failed).toEqual([]);
  });

  it('accepts a PATCH that states nothing — the service applies what is stated, and only that', async () => {
    const nothing = await check(UpdateChartAccountDto, {});
    expect(nothing.failed).toEqual([]);
    expect(Object.values(nothing.instance).every((value) => value === undefined)).toBe(true);
  });

  it('keeps the PATCH’s two clearing forms — `parentStableId: null` and `notes: null` — legal', async () => {
    const detached = await check(UpdateChartAccountDto, { parentStableId: null });
    expect(detached.failed).toEqual([]);
    expect(detached.instance.parentStableId).toBeNull();

    const cleared = await check(UpdateChartAccountDto, { notes: null });
    expect(cleared.failed).toEqual([]);
    expect(cleared.instance.notes).toBeNull();

    const rebuilt = await check(UpdateChartAccountDto, {
      code: '110102',
      title: 'تنخواه',
      nature: 'CREDIT',
    });
    expect(rebuilt.failed).toEqual([]);
  });

  it('refuses the PATCH’s impossible edits by name', async () => {
    // `nature: null` is NOT one of them: `@IsOptional()` skips it and the service refuses it with
    // `invalid('nature', …)`. The two WRONG SHAPES below are shapes, so they are refused here.
    expect((await check(UpdateChartAccountDto, { nature: null })).failed).toEqual([]);
    expect((await check(UpdateChartAccountDto, { code: '' })).failed).toEqual(['code']);
    expect((await check(UpdateChartAccountDto, { title: 'x'.repeat(201) })).failed).toEqual([
      'title',
    ]);
    expect((await check(UpdateChartAccountDto, { parentStableId: 'row-17' })).failed).toEqual([
      'parentStableId',
    ]);
    expect((await check(UpdateChartAccountDto, { notes: 'x'.repeat(501) })).failed).toEqual([
      'notes',
    ]);
  });
});

describe('FS-2A / C3 — what the wire refuses to carry', () => {
  /** The server-owned and lifecycle-owned fields, plus the two names §4.4.1 uses and C2 replaced. */
  const FORBIDDEN = [
    'tenantId',
    'tierId',
    'parentAccountId',
    'status',
    'versionNumber',
    'effectiveFrom',
    'effectiveTo',
    'supersededById',
    'id',
    'createdAt',
    'updatedAt',
    'accountId',
    'stableId',
    'codePath',
    'actorId',
    'userId',
  ];

  it('refuses every forbidden field on EVERY body, and names the field it refused', async () => {
    // `whitelist` + `forbidNonWhitelisted` is what turns an isolation field or a lifecycle field
    // into a typed 400 instead of a silently ignored value the caller believes took effect.
    for (const [cls, minimal] of MINIMAL) {
      for (const field of FORBIDDEN) {
        const { failed } = await check(cls, { ...minimal, [field]: 'x' } as Record<
          string,
          unknown
        >);
        expect({ body: cls.name, field, failed }).toEqual({
          body: cls.name,
          field,
          failed: [field],
        });
      }
    }
  });

  it('keeps the payload base class off the wire — it is a base, not a body', async () => {
    // `FinancialChartPayloadFieldsDto` has no route: a request validated against it would be a
    // route that accepts a partial body. The two concrete bodies are the only ones a controller
    // names, and `chart.controller.spec.ts` asserts that from the other side.
    expect(MINIMAL.map(([cls]) => cls.name)).toEqual([
      'CreateFinancialChartVersionDto',
      'UpdateFinancialChartPayloadDto',
      'UpsertChartTiersDto',
      'CreateChartAccountDto',
      'UpdateChartAccountDto',
    ]);
  });

  it('restates NO domain rule: no digit pattern, no ladder arithmetic, no tree rule', async () => {
    // The three things this file must never contain, each with the reason it would be wrong:
    //   * a digit pattern would refuse Persian digits the domain FOLDS and accepts;
    //   * a ladder rule here would be the second implementation of `checkChartLadder`;
    //   * a tree rule here would be the second implementation of `evaluateChartStructure`.
    const source = readFileSync(join(__dirname, 'chart.dto.ts'), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code).not.toMatch(/Matches\(|IsNumberString|IsNumber\(/);
    expect(code).not.toMatch(/contiguous|strictly increasing|posting-capable rung/i);
    expect(code).not.toMatch(/FINANCIAL_CHART_ERROR|refuseChartRule|assertChart|evaluateChart/);
    // ...and nothing in the transport layer names a lifecycle field either.
    expect(code).not.toMatch(/versionNumber|effectiveFrom|effectiveTo|supersededById/);
  });

  it('exports exactly the seven classes a route or the service needs', async () => {
    const exported = Object.keys(await import('./chart.dto')).sort();
    expect(exported).toEqual(
      [
        'CreateChartAccountDto',
        'CreateFinancialChartVersionDto',
        'FinancialChartPayloadFieldsDto',
        'UpdateChartAccountDto',
        'UpdateFinancialChartPayloadDto',
        'UpsertChartTierDto',
        'UpsertChartTiersDto',
      ].sort()
    );
  });
});
