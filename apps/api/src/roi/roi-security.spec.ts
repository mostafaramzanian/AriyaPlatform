import * as fs from 'fs';
import * as path from 'path';
import { RateLimitMiddleware } from '../common/rate-limit.middleware';
import { ROI_ERROR_CODES, RoiError, statusForCode, toHttpException } from './roi.errors';
import { calculateRoi, type RoiCalculationResult } from './roi-calculator';
import { normalizeRoiInput } from './roi-validation';

/**
 * PHASE 8.3 §13: the security properties, as executable statements.
 *
 * SOME OF THESE READ SOURCE, deliberately — the technique PHASE 8.1 and 8.2 used to make a claim
 * testable. "The calculator is pure", "the public contract carries no catalogue code" and "the route
 * persists nothing" are properties of the CODE, not of one request, so a test that only exercised a
 * request would leave the next edit free to remove them.
 */
const apiRoot = path.resolve(__dirname, '..', '..');
const read = (relative: string) => fs.readFileSync(path.join(apiRoot, relative), 'utf8');
/** Comments stripped: prose about a forbidden call is documentation, a call is behaviour. */
const code = (relative: string) =>
  read(relative)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

const DOMAIN_FILES = [
  'src/roi/roi-constants.ts',
  'src/roi/roi-money.ts',
  'src/roi/roi-input.ts',
  'src/roi/roi-scenarios.ts',
  'src/roi/roi-validation.ts',
  'src/roi/roi-calculator.ts',
];

describe('PHASE 8.3 ROI security', () => {
  describe('the calculator is a pure function (a property of the file, not of a call)', () => {
    it.each(DOMAIN_FILES)('%s depends on no framework, no client and no clock', (file) => {
      const source = code(file);

      for (const forbidden of [
        '@nestjs/',
        'prisma.service',
        '@prisma/client',
        'axios',
        'fetch(',
        'class-validator',
        'class-transformer',
        'process.env',
        'Date.now',
        'new Date(',
        "from '../pricing/",
      ]) {
        expect(`${file}:${source.includes(forbidden) ? forbidden : 'clean'}`).toBe(`${file}:clean`);
      }
    });

    it('takes its exact arithmetic from the SAME decimal library the pricing engine uses', () => {
      // The one permitted import out of the domain: `Prisma.Decimal`, which is decimal.js, and which
      // PHASE 8.2's money module uses too. Nothing else crosses.
      expect(code('src/roi/roi-money.ts')).toContain("from '../generated/core-client'");
      expect(code('src/roi/roi-money.ts')).toContain('Prisma.Decimal');

      for (const file of DOMAIN_FILES.filter((name) => name !== 'src/roi/roi-money.ts')) {
        expect(`${file}:${code(file).includes('generated/core-client') ? 'imports' : 'clean'}`).toBe(
          `${file}:clean`,
        );
      }
    });

    it('names the pricing service in exactly ONE file: the adapter that is the boundary', () => {
      expect(code('src/roi/roi-pricing.adapter.ts')).toContain('PricingEstimateService');
      expect(code('src/roi/roi-estimate.service.ts')).not.toContain('PricingEstimateService');
      expect(code('src/roi/roi.module.ts')).not.toContain('PricingEstimateService');
    });

    it('keeps the HTTP translation in ONE file, and it is not one of the arithmetic ones', () => {
      // `roi.errors.ts` is the mapping layer: it is the single place that knows what a code means over
      // HTTP, which is why the pure list above excludes it and why the calculator never imports it.
      expect(code('src/roi/roi.errors.ts')).toContain("from '@nestjs/common'");
      expect(code('src/roi/roi-calculator.ts')).not.toContain('roi.errors');
    });
  });

  describe('the route persists nothing and owns no data', () => {
    const moduleFiles = fs
      .readdirSync(path.join(apiRoot, 'src', 'roi'), { recursive: true } as never)
      .map(String)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'))
      .map((name) => `src/roi/${name}`.replace(/\\/g, '/'));

    it('touches no Prisma model anywhere in the module', () => {
      expect(moduleFiles.length).toBeGreaterThan(5);

      for (const file of moduleFiles) {
        expect(`${file}:${code(file).includes('prisma.') ? 'persists' : 'pure'}`).toBe(`${file}:pure`);
      }
    });

    it('adds no migration, because it adds no table', () => {
      const migrations = fs.readdirSync(path.join(apiRoot, 'prisma', 'core', 'migrations'));

      expect(migrations.filter((name) => name.toLowerCase().includes('roi'))).toEqual([]);
    });

    it('declares exactly one controller and binds the port to the adapter', () => {
      const module = code('src/roi/roi.module.ts');

      expect(module).toContain('controllers: [PublicRoiController]');
      expect(module).not.toContain('AdminRoiController');
      expect(module).toContain('useClass: RoiPricingAdapter');
    });
  });

  describe('the public request contract cannot carry a price, a tenant or a person', () => {
    const dto = code('src/roi/dto/roi-estimate.dto.ts');

    it('declares no catalogue, tenant, user or personal-data field', () => {
      for (const forbidden of ['catalogCode', 'tenantId', 'userId', 'email', 'password', 'leadReference']) {
        expect(`forbidden:${dto.includes(forbidden) ? forbidden : 'absent'}`).toBe('forbidden:absent');
      }
    });

    it('bounds every collection, so one request cannot build an unbounded calculation', () => {
      for (const bound of [
        'ArrayMaxSize(ROI_LIMITS.maxLaborProcesses)',
        'ArrayMaxSize(ROI_LIMITS.maxSystemCosts)',
        'ArrayMaxSize(ROI_LIMITS.maxModules)',
      ]) {
        expect(dto).toContain(bound);
      }
    });

    it('offers no field for the platform subscription outside the cost basis', () => {
      const recurringBlock = dto.slice(dto.indexOf('export class RoiRecurringCostsDto'));

      for (const forbidden of ['subscription', 'supportAnnualAmount', 'supportMonthlyAmount']) {
        expect(`other-recurring:${recurringBlock.includes(forbidden) ? forbidden : 'absent'}`).toBe(
          'other-recurring:absent',
        );
      }
    });
  });

  describe('the public route cannot reach administration or a caller-chosen price list', () => {
    const controller = code('src/roi/roi.controller.ts');

    it('maps the body field by field and never spreads it', () => {
      expect(controller).not.toMatch(/\.\.\.\s*dto/);
      expect(controller).toContain('packageCode: dto.implementationCost.pricingSelection.packageCode');
      expect(controller).toContain('currencyCode: dto.currencyCode');
      expect(controller).toContain('@Public()');
    });

    it('logs the OUTCOME and never the request', () => {
      const start = controller.indexOf('this.logger.log(');
      const logCall = controller.slice(start, controller.indexOf('Public ROI estimate served', start));

      expect(logCall).toContain('result.status');
      for (const forbidden of ['dto.', 'input.', 'amount', 'selection']) {
        expect(`log:${logCall.includes(forbidden) ? forbidden : 'clean'}`).toBe('log:clean');
      }
    });
  });

  describe('deployment wiring', () => {
    it('is registered in BOTH composition roots, so neither deployable lacks it', () => {
      for (const root of ['src/app.module.ts', 'src/core-app.module.ts']) {
        const source = code(root);

        expect(source).toContain("from './roi/roi.module'");
        expect(source).toMatch(/^\s+RoiModule,$/m);
      }
    });

    it('gives the public ROI route its own rate budget, counted per IP', async () => {
      const get = jest.fn(async () => '0');
      const pipeline = jest.fn(() => ({
        incr: jest.fn().mockReturnThis(),
        expire: jest.fn().mockReturnThis(),
        exec: jest.fn(async () => []),
      }));
      const middleware = new RateLimitMiddleware({ get, del: jest.fn(), pipeline } as never);
      const next = jest.fn();
      const req = { method: 'POST', originalUrl: '/api/v1/public/roi/estimate', socket: { remoteAddress: '10.0.0.7' } };
      const res = { statusCode: 200, on: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() };

      middleware.use(req as never, res as never, next);
      await new Promise((resolve) => setImmediate(resolve));

      expect(get).toHaveBeenCalledWith('rl:public-roi:ip:10.0.0.7');
      expect(next).toHaveBeenCalled();
    });

    it('keeps public numerical pricing OFF in the shipped example configuration', () => {
      const example = read('.env.example');

      expect(example).toMatch(/^PUBLIC_PRICING_ENABLED=false$/m);
      expect(example).toMatch(/^PUBLIC_PRICING_CATALOG_CODE=$/m);
      // …and documents that the ROI calculator has no savings benchmark of its own.
      expect(example).toContain('PHASE 8.3 — ENTERPRISE ROI CALCULATOR');
      expect(example).toContain('THERE IS DELIBERATELY NO `ROI_SAVINGS_RATE`');
    });
  });

  describe('the refusals are structured, and mapped', () => {
    it('gives every declared code a 4xx status', () => {
      for (const roiCode of ROI_ERROR_CODES) {
        expect(typeof statusForCode(roiCode)).toBe('number');
        expect(statusForCode(roiCode)).toBeGreaterThanOrEqual(400);
        expect(statusForCode(roiCode)).toBeLessThan(500);
      }
    });

    it('reports code, message and details unchanged through Nest, and disguises nothing', () => {
      const mapped = toHttpException(new RoiError('ROI_LABOR_OVERLAP_UNACKNOWLEDGED', 'refused', { field: 'x' }));

      expect(mapped.getStatus()).toBe(422);
      expect(mapped.getResponse()).toEqual({
        code: 'ROI_LABOR_OVERLAP_UNACKNOWLEDGED',
        message: 'refused',
        details: { field: 'x' },
      });

      // A non-domain error is not translated, so a defect cannot look like a refusal.
      expect(() => toHttpException(new Error('boom'))).toThrow('boom');
    });
  });

  describe('§5 — money leaves the engine as a string, never as a JSON number', () => {
    const result: RoiCalculationResult = calculateRoi(
      normalizeRoiInput({
        currencyCode: 'IRR',
        implementationCost: { source: 'CUSTOMER_ESTIMATE', oneTimeAmount: '1000000', monthlyRecurringAmount: '50000' },
        recurringCosts: { hostingAnnualAmount: '2000000' },
        systemCosts: [
          {
            code: 'legacy',
            category: 'OVERLAPPING_SYSTEM',
            annualAmount: '9000000',
            avoidableRate: '0.5',
            confidence: 'CUSTOMER_ESTIMATE',
          },
        ],
        laborProcesses: [
          {
            code: 'entry',
            activityGroup: 'MANUAL_DATA_ENTRY',
            peopleInvolved: 3,
            hoursPerPersonPerMonth: '12.5',
            realizableSavingsRate: '0.35',
            loadedHourlyCost: '900000',
            confidence: 'CUSTOMER_ESTIMATE',
          },
        ],
      }),
      { state: 'UNAVAILABLE', source: 'UNAVAILABLE', reason: 'CUSTOMER_DECLARED_NO_IMPLEMENTATION_COST', currencyCode: 'IRR' },
    );

    it('publishes no monetary field as a number, anywhere in the response', () => {
      const moneyKey = /amount|benefit|savings|cost|total|flow/i;
      const offenders: string[] = [];

      const walk = (value: unknown, path: string): void => {
        if (value === null || value === undefined) return;
        if (Array.isArray(value)) {
          value.forEach((entry, index) => walk(entry, `${path}[${index}]`));
          return;
        }
        if (typeof value === 'object') {
          for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
            walk(entry, `${path}.${key}`);
          }
          return;
        }
        if (typeof value === 'number' && moneyKey.test(path)) {
          offenders.push(path);
        }
      };

      walk(result, 'roi');
      expect(offenders).toEqual([]);
    });

    it('survives a JSON round trip unchanged, so the wire form is the form that was computed', () => {
      const wire = JSON.stringify(result);

      expect(wire).not.toContain('NaN');
      expect(wire).not.toContain('null,null');
      expect(JSON.parse(wire)).toEqual(JSON.parse(JSON.stringify(result)));
      expect(wire).toContain('"currencyScale":0'); // IRR has no minor unit
    });
  });
});

