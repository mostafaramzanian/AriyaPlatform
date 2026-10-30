import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { validateRuleSetVersion } from '../../../rules/core/rule-validator';
import type { RuleSetVersion } from '../../../rules/rule-spec.interface';
import { ValidationError } from 'class-validator';
import { CreateMissionPolicyVersionDto, MAX_MISSION_POLICY_LABEL_LENGTH } from './mission.dto';

/**
 * PHASE 7.5 — THE WIRE CONTRACT OF `POST /hr/missions/policy-versions`.
 *
 * THE DEFECT THIS FILE PINS DOWN
 * -----------------------------
 * `CreateMissionPolicyVersionDto.configuration` was declared `unknown` with NO validation
 * decorator. Under the global `ValidationPipe` (`whitelist` + `forbidNonWhitelisted`, `main.ts`) a
 * property with no metadata is an UNKNOWN property, so the route answered
 *
 *   `422 VALIDATION_FAILED ... configuration: property configuration should not exist`
 *
 * for every document — including the one the product's OWN configuration screen builds
 * (`MissionPolicyVersionPanel.buildCreateInput`). Nothing could author a Mission policy version:
 * not another client, not that screen. The property is now a typed class tree, and the first test
 * below is the one that used to fail.
 *
 * WHAT IS CLAIMED HERE, AND WHAT IS NOT
 * ------------------------------------
 * CLAIMED: the document the form builds is accepted INTACT (no key stripped, no operand rewritten),
 * every closed vocabulary is refused outside its set, an unknown key at ANY depth is refused, and
 * the refusal names the offending key (`configuration` plus the nested property) rather than only
 * the request's own field.
 *
 * NOT CLAIMED: whether a document is a *coherent rule set*. That verdict belongs to
 * `validateRuleSetVersion` and runs on the validate/publish routes; the last describe block shows
 * both answers for the same payload, so the division of authority is visible rather than assumed —
 * the boundary must not become a second, weaker engine that could disagree with that one.
 */

/**
 * Every refused property's PATH, so a 422 can be traced to the key that was actually wrong.
 *
 * A node's own path is reported only when the node itself carries a constraint: a parent that exists
 * purely to hold nested errors (`configuration`) would otherwise appear in every list and say nothing.
 */
function refusedPaths(errors: ValidationError[], prefix = ''): string[] {
  return errors.flatMap((error) => {
    const path = prefix === '' ? error.property : `${prefix}.${error.property}`;
    const children =
      error.children && error.children.length > 0 ? refusedPaths(error.children, path) : [];
    return error.constraints ? [path, ...children] : children;
  });
}

/**
 * Runs the real pipe behaviour — transform, then validate with the whitelist.
 *
 * THE TRANSFORM OPTIONS ARE PART OF THE CONTRACT, so they are stated here too: the shipped
 * `ValidationPipe` runs `transform: true` with `enableImplicitConversion: true` (`main.ts:27-35`). A
 * spec that skipped that would claim a strictness the API does not have — `priority: '100'` reaches
 * the validator as the NUMBER 100, because `class-transformer` converts it to the declared type before
 * any check runs. Two consequences are asserted honestly below: what a type CAN convert is
 * NORMALISED, and only what it CANNOT (`'high'`, `1.5` for an integer) is refused.
 */
async function check(payload: Record<string, unknown>) {
  const instance = plainToInstance(CreateMissionPolicyVersionDto, payload, {
    enableImplicitConversion: true,
  });
  const errors = await validate(instance, { whitelist: true, forbidNonWhitelisted: true });
  return {
    instance,
    /** The refused properties of the REQUEST itself. */
    failed: errors.map((error) => error.property),
    /** The refused leaves, by path — `configuration.fields.0.format` names the key, not just the DTO. */
    refused: refusedPaths(errors),
  };
}

/**
 * The document the product's own create form builds — transcribed from
 * `MissionPolicyVersionPanel.buildCreateInput`: the row's `version` echoed into the document and
 * into every rule, a three-fact catalogue, one `all` condition of three comparisons, and one
 * `REQUIRED_APPROVAL_STEP` action naming an approval definition.
 */
function document(): Record<string, unknown> {
  return {
    ruleSetId: 'hr.mission.approval',
    version: 'p75-1',
    status: 'DRAFT',
    schemaVersion: 1,
    fields: [
      { name: 'durationMode', type: 'enum', enumValues: ['HOURLY', 'DAILY'] },
      { name: 'locationType', type: 'enum', enumValues: ['IN_CITY', 'OUT_OF_CITY'] },
      { name: 'engagementType', type: 'enum', enumValues: ['PROJECT', 'NON_PROJECT'] },
    ],
    rules: [
      {
        id: 'p75-1-rule',
        version: 'p75-1',
        name: 'a daily in-city non-project mission needs the configured step',
        priority: 100,
        condition: {
          all: [
            { field: 'durationMode', op: 'equals', value: 'DAILY' },
            { field: 'locationType', op: 'equals', value: 'IN_CITY' },
            { field: 'engagementType', op: 'equals', value: 'NON_PROJECT' },
          ],
        },
        actions: [
          {
            type: 'REQUIRED_APPROVAL_STEP',
            stepOrder: 1,
            approverRuleRef: 'mission-approval-definition:9c0f0d5e-0000-4000-8000-000000000000',
          },
        ],
      },
    ],
  };
}

/** The whole request, so a test states only the part it is about. */
function body(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    label: 'p75 policy',
    ruleSetId: 'hr.mission.approval',
    configuration: document(),
    ...overrides,
  };
}

/** The rule the builder writes, so the helpers below stay about ONE member. */
function firstRule(doc: Record<string, unknown>): Record<string, unknown> {
  return (doc.rules as Record<string, unknown>[])[0];
}

/** The first comparison of the first rule's `all` condition. */
function firstOperand(doc: Record<string, unknown>): Record<string, unknown> {
  const condition = firstRule(doc).condition as Record<string, unknown>;
  return (condition.all as Record<string, unknown>[])[0];
}

/** Rewrites that comparison, leaving `value` alone unless the caller states one. */
function setFirstOperand(doc: Record<string, unknown>, patch: Record<string, unknown>): void {
  Object.assign(firstOperand(doc), patch);
}

describe('7.5 — the create contract accepts the document the product builds', () => {
  it('accepts it WHOLE, key for key and operand for operand', async () => {
    const { instance, failed, refused } = await check(body());

    expect(failed).toEqual([]);
    expect(refused).toEqual([]);
    // The document is not merely tolerated: it is the one the form built, verbatim. A stripped key
    // (`unknown`'s old fate), a re-typed number, or a `value` lost on its way through the whitelist
    // would each fail this single assertion.
    expect(instance.configuration).toEqual(document());
  });

  it('keeps the request envelope it already had', async () => {
    const { instance, failed } = await check(body());

    expect(failed).toEqual([]);
    expect(instance.version).toBe(1);
    expect(instance.label).toBe('p75 policy');
    expect(instance.ruleSetId).toBe('hr.mission.approval');
  });

  it('proves the property is no longer unknown: an unlisted key at the request level still fails', async () => {
    for (const field of ['status', 'tenantId', 'id', 'createdAt']) {
      expect((await check(body({ [field]: 'x' }))).failed).toEqual([field]);
    }
  });

  it('accepts the optional document members the form does not offer', async () => {
    const configured = document();
    configured.supersedes = 'p75-0';
    configured.effectiveFrom = '2026-01-01';
    configured.effectiveTo = '2026-12-31';

    expect((await check(body({ configuration: configured }))).failed).toEqual([]);
  });
});

describe('7.5 — the whitelist reaches every level of the document', () => {
  it('refuses an unknown key at the top of the document', async () => {
    const { failed, refused } = await check(
      body({ configuration: { ...document(), tenantId: 't' } })
    );

    expect(failed).toEqual(['configuration']);
    expect(refused).toContain('configuration.tenantId');
  });

  it('refuses an unknown key inside a declared fact, a rule, a condition node and an action', async () => {
    const field = document();
    (field.fields as Record<string, unknown>[])[0].format = 'text';
    expect((await check(body({ configuration: field }))).refused).toContain(
      'configuration.fields.0.format'
    );

    const rule = document();
    (rule.rules as Record<string, unknown>[])[0].enabled = true;
    expect((await check(body({ configuration: rule }))).refused).toContain(
      'configuration.rules.0.enabled'
    );

    const node = document();
    const condition = firstRule(node).condition as Record<string, unknown>;
    (condition.all as Record<string, unknown>[])[0].operator = 'equals';
    expect((await check(body({ configuration: node }))).refused).toContain(
      'configuration.rules.0.condition.all.0.operator'
    );

    const action = document();
    (firstRule(action).actions as Record<string, unknown>[])[0].approverId = 'someone';
    expect((await check(body({ configuration: action }))).refused).toContain(
      'configuration.rules.0.actions.0.approverId'
    );

    const count = document();
    setFirstOperand(count, {});
    (firstRule(count).condition as Record<string, unknown>).all = [
      { count: { over: 'missionsThisMonth', op: 'greaterThan', value: 3, basis: 'REQUEST_COUNT' } },
    ];
    expect((await check(body({ configuration: count }))).refused).toContain(
      'configuration.rules.0.condition.all.0.count.basis'
    );
  });
});

describe('7.5 — the document’s own shape is refused at the boundary', () => {
  it('refuses a configuration that is not an object at all', async () => {
    for (const configuration of ['the document', 7, true, [], null, undefined]) {
      const { failed, refused } = await check(body({ configuration }));

      expect(failed).toEqual(['configuration']);
      expect(refused).toEqual(['configuration']);
    }

    const withoutConfiguration = body();
    delete withoutConfiguration.configuration;
    expect((await check(withoutConfiguration)).failed).toEqual(['configuration']);
  });

  it('refuses a document missing any of its declared members', async () => {
    for (const member of ['ruleSetId', 'version', 'status', 'schemaVersion', 'fields', 'rules']) {
      const incomplete = document();
      delete incomplete[member];
      const { failed, refused } = await check(body({ configuration: incomplete }));

      expect(failed).toEqual(['configuration']);
      expect(refused).toContain(`configuration.${member}`);
    }
  });

  it('refuses an object-valued member that carries a non-object', async () => {
    // `@ValidateNested()` alone does not make a member required-and-object: a primitive (or a missing
    // key) has no interior to walk, so `@IsObject()` is what refuses it — the same pairing the sibling
    // `CreateLeavePolicyVersionDto` uses on its own `payload`.
    const cases: Array<[string, (doc: Record<string, unknown>) => void]> = [
      ['condition', (doc) => void (firstRule(doc).condition = 'durationMode equals DAILY')],
      [
        'count',
        (doc) => void ((firstRule(doc).condition as Record<string, unknown>).all = [{ count: 7 }]),
      ],
      [
        'not',
        (doc) => void ((firstRule(doc).condition as Record<string, unknown>).all = [{ not: 3 }]),
      ],
    ];

    for (const [member, mutate] of cases) {
      const broken = document();
      mutate(broken);

      const { failed, refused } = await check(body({ configuration: broken }));

      expect(failed).toEqual(['configuration']);
      expect(refused.some((path) => path.endsWith(member))).toBe(true);
    }
  });

  it('refuses a member of any closed vocabulary that the frozen unions do not declare', async () => {
    const mutations: Array<[string, (doc: Record<string, unknown>) => void]> = [
      ['status', (doc) => void (doc.status = 'ON_HOLD')],
      ['type', (doc) => void ((doc.fields as Record<string, unknown>[])[0].type = 'text')],
      ['op', (doc) => setFirstOperand(doc, { op: 'equalTo' })],
      [
        'type',
        (doc) => void ((firstRule(doc).actions as Record<string, unknown>[])[0].type = 'APPROVE'),
      ],
      [
        'countingBasis',
        (doc) =>
          void (firstRule(doc).actions = [
            {
              type: 'LIMIT_REFUSAL',
              limitRef: 'p75-limit',
              countingBasis: 'TIMES',
              maximum: 1,
              windowStart: '2026-01-01',
              windowEnd: '2026-01-31',
            },
          ]),
      ],
    ];

    for (const [expected, mutate] of mutations) {
      const broken = document();
      mutate(broken);

      const { failed, refused } = await check(body({ configuration: broken }));

      expect(failed).toEqual(['configuration']);
      expect(refused.some((path) => path.endsWith(expected))).toBe(true);
    }
  });
});

describe('7.5 — a value that is not the type the document declares is refused', () => {
  it('refuses wrong scalar types, a wrong array shape and a wrong container', async () => {
    const cases: Array<[string, (doc: Record<string, unknown>) => void]> = [
      // NOT an integer: `1.5` is a number, so conversion cannot rescue it from `@IsInt()`.
      ['configuration.rules.0.priority', (doc) => void (firstRule(doc).priority = 1.5)],
      ['configuration.schemaVersion', (doc) => void (doc.schemaVersion = 'one')],
      [
        'configuration.rules.0.actions.0.stepOrder',
        (doc) => void ((firstRule(doc).actions as Record<string, unknown>[])[0].stepOrder = 1.5),
      ],
      [
        'configuration.fields.0.enumValues',
        (doc) => void ((doc.fields as Record<string, unknown>[])[0].enumValues = 'DAILY'),
      ],
      ['configuration.rules', (doc) => void (doc.rules = {})],
      ['configuration.fields', (doc) => void (doc.fields = 'durationMode')],
    ];

    for (const [expected, mutate] of cases) {
      const broken = document();
      mutate(broken);

      const { failed, refused } = await check(body({ configuration: broken }));

      expect(failed).toEqual(['configuration']);
      expect(refused).toContain(expected);
    }
  });

  it('NORMALISES what the declared type can convert, and says so instead of claiming a refusal', async () => {
    // The app-wide pipe converts to the declared type before validating (`main.ts:33-35`), so a
    // numeric STRING is stored as a number. This is not a hole in the Mission contract and not a claim
    // of this DTO: `POST /hr/missions/policy-versions` answered 201 for exactly this document on the
    // dev stack, and the row was then removed. Stating it here is what stops the spec from implying
    // that every wrong-looking type is refused.
    const coerced = document();
    firstRule(coerced).priority = '100';

    const { instance, failed } = await check(body({ configuration: coerced }));

    expect(failed).toEqual([]);
    expect(instance.configuration.rules[0].priority).toBe(100);
    expect(typeof instance.configuration.rules[0].priority).toBe('number');
  });

  it('refuses an effective window that is not a calendar day', async () => {
    // The frozen type is `RuleCalendarDay` — `YYYY-MM-DD` — so a Jalali day is not one.
    const jalali = document();
    jalali.effectiveFrom = '1405/07/01';
    expect((await check(body({ configuration: jalali }))).refused).toContain(
      'configuration.effectiveFrom'
    );

    // ...and a well-formed day is accepted: the pattern is a shape, not a calendar, and whether the
    // day EXISTS is not this boundary's question either.
    const day = document();
    day.effectiveTo = '2026-02-31';
    expect((await check(body({ configuration: day }))).failed).toEqual([]);
  });

  it('states the label and version bounds it already had, from both sides', async () => {
    const atBound = 'x'.repeat(MAX_MISSION_POLICY_LABEL_LENGTH);

    expect((await check(body({ label: atBound }))).failed).toEqual([]);
    expect((await check(body({ label: `${atBound}x` }))).failed).toEqual(['label']);
    expect((await check(body({ label: '' }))).failed).toEqual(['label']);
    expect((await check(body({ version: 0 }))).failed).toEqual(['version']);
    expect((await check(body({ version: 'one' }))).failed).toEqual(['version']);
  });
});

describe('7.5 — the operand is carried, not graded, by the boundary', () => {
  it('lets every operand shape the engine declares through, unchanged', async () => {
    // `value` is the one member no TS shape can pin: the pairing with the operator is §8.3's, and the
    // engine answers it. All five declared shapes must therefore survive the whitelist untouched,
    // which is what `@Allow()` on that property buys.
    const operands: unknown[] = [
      'DAILY',
      3,
      true,
      ['HOURLY', 'DAILY'],
      ['2026-01-01', '2026-01-02'],
    ];

    for (const value of operands) {
      const configured = document();
      setFirstOperand(configured, { op: 'in', value });

      const { instance, failed } = await check(body({ configuration: configured }));

      expect(failed).toEqual([]);
      const written = (instance.configuration.rules[0].condition.all as { value?: unknown }[])[0]
        .value;
      expect(written).toEqual(value);
    }
  });

  it('lets an operand-less comparison through with no `value` key at all', async () => {
    const configured = document();
    setFirstOperand(configured, { op: 'isEmpty' });
    delete firstOperand(configured).value;

    const { instance, failed } = await check(body({ configuration: configured }));

    expect(failed).toEqual([]);
    const written = (instance.configuration.rules[0].condition.all as unknown as object[])[0];
    expect(written).not.toHaveProperty('value');
  });
});

describe('7.5 — the boundary stops where the engine’s authority begins', () => {
  it('accepts a document the ENGINE refuses, and leaves that refusal to the engine', async () => {
    // A `boolean` fact compared with `greaterThan` is a type mismatch: §8.3 refuses it. The pipe knows
    // nothing about declared types and must not pretend to — so the same payload is ACCEPTED here and
    // REFUSED by `validateRuleSetVersion`, the only verdict the validate/publish path obeys.
    const mismatched = document();
    (mismatched.fields as Record<string, unknown>[])[1] = { name: 'locationType', type: 'boolean' };
    setFirstOperand(mismatched, { op: 'greaterThan', value: 'IN_CITY' });

    const { instance, failed } = await check(body({ configuration: mismatched }));
    const verdict = validateRuleSetVersion(instance.configuration as unknown as RuleSetVersion);

    expect(failed).toEqual([]);
    expect(verdict.valid).toBe(false);
    expect(verdict.issues.length).toBeGreaterThan(0);
  });

  it('invents no rule-count floor: an empty rule set is the ENGINE’s question, not the pipe’s', async () => {
    const empty = document();
    empty.rules = [];

    const { instance, failed } = await check(body({ configuration: empty }));
    const verdict = validateRuleSetVersion(instance.configuration as unknown as RuleSetVersion);

    // Stated as it is, not as a wish: the engine accepts a version that decides nothing (`ruleCount
    // 0`), and the DOMAIN is what refuses an ungoverned request at runtime
    // (`MissionPolicyService.resolveDecision` answers 409). Adding `@ArrayMinSize(1)` here would have
    // made this boundary stricter than the frozen spec it transcribes.
    expect(failed).toEqual([]);
    expect(verdict.valid).toBe(true);
    expect(verdict.ruleCount).toBe(0);
  });
});
