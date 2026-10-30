import { ROI_ASSUMPTIONS, ROI_DEFAULT_EVALUATION_YEARS, ROI_LIMITS } from './roi-constants';
import { normalizeRoiInput } from './roi-validation';
import { RoiError } from './roi.errors';
import type { RoiInput, RoiLaborProcess } from './roi-input';

/**
 * PHASE 8.3 §4/§7: the rules that need to see the WHOLE request — duplicates, overlaps, ambiguous
 * periods, an undeclared cost stream, and the difference between "missing" and "zero".
 *
 * The DTO refuses a bad SHAPE (a negative amount, an unknown activity group, an oversized array).
 * These tests are about requests that are individually well-formed and jointly wrong, which is where
 * a business case actually goes bad.
 */
const process = (overrides: Partial<RoiLaborProcess> = {}): RoiLaborProcess => ({
  code: 'month-end-close',
  activityGroup: 'FINANCIAL_CLOSING',
  peopleInvolved: 4,
  hoursPerPersonPerMonth: '10',
  realizableSavingsRate: '0.25',
  loadedHourlyCost: '50',
  confidence: 'CUSTOMER_ESTIMATE',
  ...overrides,
});

const base = (overrides: Partial<RoiInput> = {}): RoiInput => ({
  currencyCode: 'USD',
  implementationCost: { source: 'CUSTOMER_ESTIMATE', oneTimeAmount: '100000', annualRecurringAmount: '20000' },
  recurringCosts: {},
  laborProcesses: [process()],
  ...overrides,
});

describe('PHASE 8.3 ROI validation', () => {
  describe('currency and period', () => {
    it('normalises the currency code and refuses one that is not a code', () => {
      expect(normalizeRoiInput(base({ currencyCode: 'usd' })).currencyCode).toBe('USD');
      expect(() => normalizeRoiInput(base({ currencyCode: 'DOLLARS' }))).toThrow(/currencyCode/);
      expect(() => normalizeRoiInput(base({ currencyCode: '' }))).toThrow(RoiError);
    });

    it('defaults the evaluation period to the declared constant', () => {
      expect(normalizeRoiInput(base()).evaluationPeriodYears).toBe(ROI_DEFAULT_EVALUATION_YEARS);
    });

    it('refuses a period outside its bounds rather than clamping it', () => {
      expect(() => normalizeRoiInput(base({ evaluationPeriodYears: 0 }))).toThrow(/evaluationPeriodYears/);
      expect(() => normalizeRoiInput(base({ evaluationPeriodYears: 11 }))).toThrow(RoiError);
      expect(() => normalizeRoiInput(base({ evaluationPeriodYears: 2.5 }))).toThrow(RoiError);
      expect(normalizeRoiInput(base({ evaluationPeriodYears: 5 })).evaluationPeriodYears).toBe(5);
    });

    it('reports a display scale per currency', () => {
      expect(normalizeRoiInput(base({ currencyCode: 'IRR' })).currencyScale).toBe(0);
      expect(normalizeRoiInput(base({ currencyCode: 'USD' })).currencyScale).toBe(2);
    });
  });

  describe('the organization profile is context, not arithmetic', () => {
    it('accepts an absent profile and reports zeroes rather than failing', () => {
      expect(normalizeRoiInput(base()).organization).toEqual({
        departments: 0,
        systemsUnderEvaluation: 0,
        modules: [],
      });
    });

    it('keeps what was declared, and bounds what it accepts', () => {
      const result = normalizeRoiInput(
        base({ organization: { companySize: '51-200', departments: 6, modules: ['hr', 'commerce'] } }),
      );

      expect(result.organization.companySize).toBe('51-200');
      expect(result.organization.departments).toBe(6);
      expect(result.organization.modules).toEqual(['hr', 'commerce']);
      expect(() => normalizeRoiInput(base({ organization: { modules: ['HR'] } }))).toThrow(/slug-shaped/);
      expect(() =>
        normalizeRoiInput(base({ organization: { modules: Array.from({ length: 51 }, (_, i) => `m${i}`) } })),
      ).toThrow(/organization.modules/);
      expect(() =>
        normalizeRoiInput(base({ organization: { departments: ROI_LIMITS.maxDepartments + 1 } })),
      ).toThrow(RoiError);
    });
  });

  describe('§5A — labour, in the one order that is exact', () => {
    it('computes people x hours x rate x cost x 12, exactly', () => {
      const result = normalizeRoiInput(base());

      // 4 x 10 x 0.25 x 50 x 12 = 6000, asserted on the exact decimal rather than a float.
      expect(result.labor[0].annualSavingsAtCustomerRate.toString()).toBe('6000');
      expect(result.assumptions).toContain(ROI_ASSUMPTIONS.laborRateIsCustomerClaim);
    });

    it('keeps a ten-thousandth of precision all the way through', () => {
      const result = normalizeRoiInput(
        base({
          laborProcesses: [
            process({
              peopleInvolved: 3,
              hoursPerPersonPerMonth: '2.5',
              realizableSavingsRate: '0.333',
              loadedHourlyCost: '99.99',
            }),
          ],
        }),
      );

      // 3 x 2.5 x 0.333 x 99.99 x 12 = 2996.7003 exactly; a float lands somewhere nearby.
      expect(result.labor[0].annualSavingsAtCustomerRate.toString()).toBe('2996.7003');
    });

    it('refuses more hours than a month contains', () => {
      expect(() => normalizeRoiInput(base({ laborProcesses: [process({ hoursPerPersonPerMonth: '745' })] }))).toThrow(
        /length of a month/,
      );
    });

    it('refuses an unknown activity group, a negative amount and an out-of-range rate', () => {
      expect(() => normalizeRoiInput(base({ laborProcesses: [process({ activityGroup: 'NOPE' as never })] }))).toThrow(
        /activityGroup/,
      );
      expect(() => normalizeRoiInput(base({ laborProcesses: [process({ loadedHourlyCost: '-5' })] }))).toThrow(
        /must not be negative/,
      );
      expect(() =>
        normalizeRoiInput(base({ laborProcesses: [process({ realizableSavingsRate: '1.5' })] })),
      ).toThrow(/between 0 and 1/);
    });

    it('refuses two processes that share a code, and names the code', () => {
      try {
        normalizeRoiInput(base({ laborProcesses: [process(), process()] }));
        throw new Error('expected a refusal');
      } catch (error) {
        expect((error as RoiError).code).toBe('ROI_DUPLICATE_BENEFIT_CODE');
        expect((error as RoiError).details).toMatchObject({ code: 'month-end-close' });
      }
    });

    it('bounds the number of processes rather than building a million-line table', () => {
      const many = Array.from({ length: ROI_LIMITS.maxLaborProcesses + 1 }, (_, index) =>
        process({ code: `p${index}` }),
      );

      expect(() => normalizeRoiInput(base({ laborProcesses: many }))).toThrow(/may not contain more than/);
    });
  });

  describe('§4B — the overlap rule', () => {
    const overlapping = [process(), process({ code: 'second', activityGroup: 'FINANCIAL_CLOSING' })];

    it('refuses two processes claiming savings in the same activity group', () => {
      expect(() => normalizeRoiInput(base({ laborProcesses: overlapping }))).toThrow(/same activity group/);
    });

    it('accepts them when the caller ACKNOWLEDGES the overlap, and publishes the acknowledgement', () => {
      const result = normalizeRoiInput(base({ laborProcesses: overlapping, overlappingLaborAcknowledged: true }));

      expect(result.overlappingLaborAcknowledged).toBe(true);
      expect(result.assumptions).toContain(ROI_ASSUMPTIONS.overlappingLaborAcknowledged);
    });

    it('does not treat two DIFFERENT groups as an overlap', () => {
      const result = normalizeRoiInput(
        base({
          laborProcesses: [process(), process({ code: 'receiving', activityGroup: 'INVENTORY_RECONCILIATION' })],
        }),
      );

      expect(result.assumptions).not.toContain(ROI_ASSUMPTIONS.overlappingLaborAcknowledged);
    });

    it('does not count a process that claims nothing', () => {
      expect(
        normalizeRoiInput(base({ laborProcesses: [process(), process({ code: 'zero', realizableSavingsRate: '0' })] }))
          .overlappingLaborAcknowledged,
      ).toBe(false);
    });
  });

  describe('§4C — an existing cost is retired only when the customer says so', () => {
    const cost = {
      code: 'legacy-erp',
      category: 'OVERLAPPING_SYSTEM' as const,
      annualAmount: '48000',
      avoidableRate: '0.75',
      confidence: 'CUSTOMER_PROVIDED' as const,
    };

    it('splits a cost into the avoidable and the retained share', () => {
      const result = normalizeRoiInput(base({ systemCosts: [cost] }));

      expect(result.systemCosts[0].annualAvoidableAmount.toString()).toBe('36000');
      expect(result.systemCosts[0].annualRetainedAmount.toString()).toBe('12000');
      expect(result.assumptions).toContain(ROI_ASSUMPTIONS.partialAvoidableShare);
    });

    it('treats avoidableRate 0 as a cost that stays, and claims no benefit from it', () => {
      const result = normalizeRoiInput(base({ systemCosts: [{ ...cost, avoidableRate: '0' }] }));

      expect(result.systemCosts[0].annualAvoidableAmount.isZero()).toBe(true);
      expect(result.systemCosts[0].annualRetainedAmount.toString()).toBe('48000');
    });

    it('refuses an unknown category and a rate above one', () => {
      expect(() => normalizeRoiInput(base({ systemCosts: [{ ...cost, category: 'NOPE' as never }] }))).toThrow(
        /category/,
      );
      expect(() => normalizeRoiInput(base({ systemCosts: [{ ...cost, avoidableRate: '1.2' }] }))).toThrow(
        /between 0 and 1/,
      );
    });

    it('reports an absent system-cost collection as MISSING and an empty one as declared', () => {
      expect(normalizeRoiInput(base({ systemCosts: undefined })).missingInputs).toContain('systemCosts');
      expect(normalizeRoiInput(base({ systemCosts: [] })).missingInputs).not.toContain('systemCosts');
    });
  });

  describe('§4D — rework needs ONE basis, and may not double count a retired system', () => {
    const rework = (patch: Record<string, unknown> = {}) => ({
      avoidableReworkRate: '0.6',
      confidence: 'CUSTOMER_ESTIMATE' as const,
      ...patch,
    });

    it('refuses both bases at once', () => {
      expect(() =>
        normalizeRoiInput(
          base({
            rework: rework({
              currentAnnualReworkCost: '9000',
              currentAnnualErrorCount: 100,
              averageImpactPerError: '90',
            }) as never,
          }),
        ),
      ).toThrow(/state one/);
    });

    it('refuses neither basis rather than treating the saving as zero', () => {
      expect(() => normalizeRoiInput(base({ rework: rework() as never }))).toThrow(/must state either/);
      expect(() => normalizeRoiInput(base({ rework: rework({ currentAnnualErrorCount: 100 }) as never }))).toThrow(
        /must state either/,
      );
    });

    it('derives the cost from count x impact when that is the form the customer knows', () => {
      const result = normalizeRoiInput(
        base({ rework: rework({ currentAnnualErrorCount: 100, averageImpactPerError: '90' }) as never }),
      );

      expect(result.rework?.annualReworkCost.toString()).toBe('9000');
      expect(result.rework?.annualAvoidableAmount.toString()).toBe('5400');
      expect(result.rework?.basis).toBe('ERROR_COUNT_X_AVERAGE_IMPACT');
    });

    it('refuses rework that names a system the request never declares', () => {
      expect(() =>
        normalizeRoiInput(base({ rework: rework({ systemCode: 'ghost', currentAnnualReworkCost: '1' }) as never })),
      ).toThrow(/must name a declared system cost/);
    });

    it('refuses error savings on a system the customer declared fully avoided', () => {
      expect(() =>
        normalizeRoiInput(
          base({
            systemCosts: [
              {
                code: 'legacy',
                category: 'OVERLAPPING_SYSTEM',
                annualAmount: '1000',
                avoidableRate: '1',
                confidence: 'CUSTOMER_PROVIDED',
              },
            ],
            rework: rework({ systemCode: 'legacy', currentAnnualReworkCost: '5000' }) as never,
          }),
        ),
      ).toThrow(/cannot both be true/);
    });

    it('accepts error savings on a system that is only partly avoided', () => {
      const result = normalizeRoiInput(
        base({
          systemCosts: [
            {
              code: 'legacy',
              category: 'OVERLAPPING_SYSTEM',
              annualAmount: '1000',
              avoidableRate: '0.5',
              confidence: 'CUSTOMER_PROVIDED',
            },
          ],
          rework: rework({ systemCode: 'legacy', currentAnnualReworkCost: '5000' }) as never,
        }),
      );

      expect(result.rework?.systemCode).toBe('legacy');
      expect(result.rework?.annualAvoidableAmount.toString()).toBe('3000');
    });
  });

  describe('§4F — recurring costs: one period, stated once', () => {
    it('normalises a monthly figure to annual by exactly one multiplication', () => {
      const result = normalizeRoiInput(base({ recurringCosts: { hostingMonthlyAmount: '1000' } }));

      expect(result.recurringCosts?.annualTotal.toString()).toBe('12000');
      expect(result.recurringCosts?.monthlyNormalised).toBe(true);
      expect(result.assumptions).toContain(ROI_ASSUMPTIONS.monthlyNormalised);
    });

    it('refuses the same cost stated in two periods instead of choosing one', () => {
      expect(() =>
        normalizeRoiInput(base({ recurringCosts: { hostingMonthlyAmount: '1000', hostingAnnualAmount: '12000' } })),
      ).toThrow(/state one period/);
    });

    it('sums the declared annual lines into one annual total', () => {
      const result = normalizeRoiInput(
        base({ recurringCosts: { hostingAnnualAmount: '12000', otherAnnualAmount: '3000' } }),
      );

      expect(result.recurringCosts?.annualTotal.toString()).toBe('15000');
      expect(result.recurringCosts?.monthlyNormalised).toBe(false);
    });

    it('returns null for an ABSENT block and zero for an EMPTY one', () => {
      const absent = normalizeRoiInput(base({ recurringCosts: undefined }));
      const empty = normalizeRoiInput(base({ recurringCosts: {} }));

      expect(absent.recurringCosts).toBeNull();
      expect(absent.missingInputs).toContain('recurringCosts');

      expect(empty.recurringCosts?.annualTotal.isZero()).toBe(true);
      expect(empty.missingInputs).not.toContain('recurringCosts');
      expect(empty.assumptions).toContain(ROI_ASSUMPTIONS.noOtherRecurringDeclared);
    });

    it('refuses the platform subscription declared under OTHER recurring costs, whatever the basis', () => {
      // The field is absent from the contract on purpose: the same money is stated once, in
      // implementationCost, and a second place to state it is a second way to double count it.
      expect(() =>
        normalizeRoiInput(base({ recurringCosts: { subscriptionAnnualAmount: '20000' } as never })),
      ).toThrow(/state it once/);

      expect(() =>
        normalizeRoiInput(
          base({
            implementationCost: { source: 'NONE' },
            recurringCosts: { subscriptionMonthlyAmount: '1000' } as never,
          }),
        ),
      ).toThrow(/state it once/);
    });

    it('refuses a field the contract does not declare, rather than dropping it silently', () => {
      expect(() =>
        normalizeRoiInput(base({ recurringCosts: { madeUpCost: '1' } as never })),
      ).toThrow(/not a declared recurring cost field/);
    });

    it('accepts a monthly platform figure in the cost basis, normalised exactly once', () => {
      const result = normalizeRoiInput(
        base({
          implementationCost: {
            source: 'CUSTOMER_ESTIMATE',
            oneTimeAmount: '100000',
            monthlyRecurringAmount: '1000',
          },
        }),
      );

      expect(result.customerEstimate?.annualRecurring.toString()).toBe('12000');
      expect(result.assumptions).toContain(ROI_ASSUMPTIONS.monthlyNormalised);
      expect(result.assumptions).not.toContain(ROI_ASSUMPTIONS.platformRecurringDeclaredZero);
    });

    it('refuses a platform cost stated both monthly and annually', () => {
      expect(() =>
        normalizeRoiInput(
          base({
            implementationCost: {
              source: 'CUSTOMER_ESTIMATE',
              oneTimeAmount: '100000',
              annualRecurringAmount: '12000',
              monthlyRecurringAmount: '1000',
            },
          }),
        ),
      ).toThrow(/state one period/);
    });
  });

  describe('§4E — the cost basis, and what may accompany it', () => {
    const selection = { packageCode: 'core', moduleCodes: [], serviceCodes: [], licensedUsers: 10 };

    it('refuses amounts alongside a request for a verified price', () => {
      // THE ANTI-FORGERY RULE: a caller cannot ask Aria to price a configuration AND state a price.
      expect(() =>
        normalizeRoiInput(
          base({
            implementationCost: { source: 'VERIFIED_PRICE', oneTimeAmount: '1', pricingSelection: selection },
          }),
        ),
      ).toThrow(/also states an amount/);
    });

    it('requires a selection with VERIFIED_PRICE and refuses one with CUSTOMER_ESTIMATE', () => {
      expect(() => normalizeRoiInput(base({ implementationCost: { source: 'VERIFIED_PRICE' } }))).toThrow(
        /required when the cost basis is VERIFIED_PRICE/,
      );

      expect(() =>
        normalizeRoiInput(
          base({
            implementationCost: { source: 'CUSTOMER_ESTIMATE', oneTimeAmount: '1', pricingSelection: selection },
          }),
        ),
      ).toThrow(/different claims/);
    });

    it('builds a selection field by field, and it carries no catalogue of its own', () => {
      const result = normalizeRoiInput(
        base({
          implementationCost: {
            source: 'VERIFIED_PRICE',
            pricingSelection: { packageCode: 'core', moduleCodes: ['hr'], serviceCodes: [], licensedUsers: 25 },
          },
        }),
      );

      expect(result.pricingSelection).toEqual({
        packageCode: 'core',
        moduleCodes: ['hr'],
        serviceCodes: [],
        licensedUsers: 25,
      });
      expect(result.customerEstimate).toBeNull();
      expect(result.costBasisSource).toBe('VERIFIED_PRICE');
    });

    it('refuses source NONE carrying cost fields, and an estimate stating no amount', () => {
      expect(() => normalizeRoiInput(base({ implementationCost: { source: 'NONE', oneTimeAmount: '1' } }))).toThrow(
        /but carries cost fields/,
      );

      expect(() => normalizeRoiInput(base({ implementationCost: { source: 'CUSTOMER_ESTIMATE' } }))).toThrow(
        /states no amount/,
      );
    });

    it('records an estimate that states a one-time figure and no recurring one', () => {
      const result = normalizeRoiInput(
        base({ implementationCost: { source: 'CUSTOMER_ESTIMATE', oneTimeAmount: '5000' } }),
      );

      expect(result.customerEstimate?.annualRecurring.isZero()).toBe(true);
      expect(result.assumptions).toContain(ROI_ASSUMPTIONS.platformRecurringDeclaredZero);
      expect(result.assumptions).toContain(ROI_ASSUMPTIONS.costIsCustomerEstimate);
    });
  });

  describe('§5D — a request with nothing to calculate is refused, not answered with zeroes', () => {
    it('refuses when no benefit has a value the engine can use', () => {
      expect(() => normalizeRoiInput(base({ laborProcesses: [] }))).toThrow(/No benefit in this request/);
      expect(() => normalizeRoiInput(base({ laborProcesses: [process({ realizableSavingsRate: '0' })] }))).toThrow(
        RoiError,
      );
    });

    it('accepts a request whose only benefit is a declared one', () => {
      const result = normalizeRoiInput(
        base({
          laborProcesses: [],
          otherAnnualBenefits: [
            { code: 'penalty', basis: 'AVOIDED_PENALTY', annualAmount: '1', confidence: 'CUSTOMER_ESTIMATE' },
          ],
        }),
      );

      expect(result.otherBenefits).toHaveLength(1);
    });
  });

  describe('the qualifiers every result carries', () => {
    it('states that no Aria benchmark is applied and that periods are labelled', () => {
      const result = normalizeRoiInput(base());

      expect(result.assumptions).toEqual(
        expect.arrayContaining([
          ROI_ASSUMPTIONS.noAriaBenchmark,
          ROI_ASSUMPTIONS.periodsAreLabelled,
          ROI_ASSUMPTIONS.noCurrencyConversion,
          ROI_ASSUMPTIONS.scenarioSpread,
          ROI_ASSUMPTIONS.estimateOnly,
        ]),
      );
    });

    it('resolves the three scenarios as part of normalization', () => {
      expect(normalizeRoiInput(base()).scenarios.map((entry) => entry.scenario)).toEqual([
        'CONSERVATIVE',
        'EXPECTED',
        'OPTIMISTIC',
      ]);
    });

    it('carries a caller-supplied scenario factor through', () => {
      const result = normalizeRoiInput(
        base({ scenarioOverrides: { CONSERVATIVE: { laborSavingsRateMultiplier: '0.1' } } }),
      );

      expect(result.scenarios.find((entry) => entry.scenario === 'CONSERVATIVE')?.multiplier).toBe('0.1');
    });
  });
});
