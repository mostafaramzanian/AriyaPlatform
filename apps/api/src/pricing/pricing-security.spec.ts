import * as fs from 'fs';
import * as path from 'path';
import { ServiceUnavailableException } from '@nestjs/common';
import { RateLimitMiddleware } from '../common/rate-limit.middleware';
import { PRICING_ERROR_CODES, PricingError, statusForCode, toHttpException } from './pricing.errors';

/**
 * PHASE 8.2: the security properties, as executable statements.
 *
 * SOME OF THESE READ SOURCE, deliberately — the technique PHASE 8.1 used to make the marketing
 * site's honesty testable. "The public contract has no amount field" and "a public call cannot reach
 * the administration service" are properties of the CODE, not of one request, so a test that only
 * exercised a request would leave the next edit free to remove them.
 */

const apiRoot = path.resolve(__dirname, '..', '..');
const read = (relative: string) => fs.readFileSync(path.join(apiRoot, relative), 'utf8');
/** Comments stripped: prose about a forbidden call is documentation, a call is behaviour. */
const code = (relative: string) =>
  read(relative)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

describe('PHASE 8.2 pricing security', () => {
  describe('the public request contract cannot carry an amount', () => {
    const dtoSource = code('src/pricing/dto/pricing-selection.dto.ts');

    it('declares no property that could be a price, a discount, a tax or a total', () => {
      const properties = [...dtoSource.matchAll(/^ {2}([A-Za-z][A-Za-z0-9]*)[?!]?:/gm)].map((match) => match[1]);
      expect(properties.length).toBeGreaterThan(5);

      const forbidden = /price|amount|total|discount|tax|rate|cost|fee|currencyScale|roundingMode/i;
      expect(properties.filter((name) => forbidden.test(name))).toEqual([]);
      // And the ones that MUST be there, so this cannot pass by the DTO being empty.
      expect(properties).toEqual(
        expect.arrayContaining(['packageCode', 'licensedUsers', 'currencyCode', 'contractMonths']),
      );
    });

    it('carries no catalogue, tenant or user identifier: a caller cannot choose what prices it', () => {
      const publicOnly = dtoSource.split('export class InternalEstimateDto')[0];
      expect(publicOnly).not.toMatch(/catalogCode|tenantId|userId|leadReference/);
    });
  });

  describe('the public route cannot reach administration', () => {
    const controller = code('src/pricing/public-pricing.controller.ts');

    it('maps the body field by field and never spreads it', () => {
      expect(controller).not.toMatch(/\.\.\.\s*dto/);
      for (const field of ['packageCode', 'moduleCodes', 'serviceCodes', 'licensedUsers', 'currencyCode']) {
        expect(controller).toContain(`${field}: dto.${field}`);
      }
    });

    it('does not import the administration service, and announces the disabled switch', () => {
      expect(controller).not.toContain('PricingAdminService');
      expect(controller).toContain('@Public()');
      expect(controller).toContain('PRICING_DISABLED');
    });

    it('is refused by the switch BEFORE the service reads anything', () => {
      const service = code('src/pricing/pricing-estimate.service.ts');
      const gateIndex = service.indexOf('isPublicPricingEnabled()');
      const firstQueryIndex = service.indexOf('this.prisma.pricingCatalog.findFirst');
      expect(gateIndex).toBeGreaterThan(0);
      expect(gateIndex).toBeLessThan(firstQueryIndex);
    });
  });

  describe('the snapshot is append-only', () => {
    it('no service in the module ever updates or deletes a stored estimate', () => {
      for (const file of ['src/pricing/pricing-estimate.service.ts', 'src/pricing/pricing-admin.service.ts']) {
        expect(code(file)).not.toMatch(/pricingEstimate\.(update|delete|upsert)/);
      }
    });

    it('the migration installs the trigger, and the schema declares no updatedAt on the snapshot', () => {
      const migration = read('prisma/core/migrations/20261030090000_pricing_catalog_and_estimates/migration.sql');
      expect(migration).toContain('CREATE TRIGGER "PricingEstimate_append_only"');
      expect(migration).toContain('BEFORE UPDATE OR DELETE ON "PricingEstimate"');

      const schema = read('prisma/core/schema.prisma');
      const model = schema.slice(schema.indexOf('model PricingEstimate {'));
      const body = model.slice(0, model.indexOf('\n}'));
      expect(body).not.toContain('@updatedAt');
    });
  });

  describe('the refusals are structured, and mapped', () => {
    it('gives every declared code a 4xx/5xx status', () => {
      for (const errorCode of PRICING_ERROR_CODES) {
        expect(typeof statusForCode(errorCode)).toBe('number');
        expect(statusForCode(errorCode)).toBeGreaterThanOrEqual(400);
      }
    });

    it('answers 503 for a disabled switch, and 404 for anything whose existence must not leak', () => {
      expect(statusForCode('PRICING_DISABLED')).toBe(503);
      expect(statusForCode('PRICING_NOT_CONFIGURED')).toBe(503);
      for (const hidden of [
        'PRICING_CATALOG_NOT_FOUND',
        'PRICING_ESTIMATE_NOT_FOUND',
        'PRICING_VERSION_NOT_FOUND',
      ] as const) {
        expect(statusForCode(hidden)).toBe(404);
      }
    });

    it('reports code, message and details unchanged through Nest, and never disguises another error', () => {
      const mapped = toHttpException(new PricingError('PRICING_DISABLED', 'off', { reason: 'switch' }));
      expect(mapped).toBeInstanceOf(ServiceUnavailableException);
      expect(mapped.getResponse()).toEqual({ code: 'PRICING_DISABLED', message: 'off', details: { reason: 'switch' } });

      expect(() => toHttpException(new Error('boom'))).toThrow('boom');
    });
  });

  describe('deployment wiring', () => {
    it('is registered in BOTH composition roots, so neither deployable lacks it', () => {
      for (const root of ['src/app.module.ts', 'src/core-app.module.ts']) {
        const source = code(root);
        expect(source).toContain("from './pricing/pricing.module'");
        expect(source).toMatch(/^\s+PricingModule,$/m);
      }
    });

    it('gives the public estimate route its own rate budget, counted per IP', async () => {
      const get = jest.fn(async () => '0');
      const pipeline = jest.fn(() => ({
        incr: jest.fn().mockReturnThis(),
        expire: jest.fn().mockReturnThis(),
        exec: jest.fn(async () => []),
      }));
      const middleware = new RateLimitMiddleware({ get, del: jest.fn(), pipeline } as never);
      const next = jest.fn();
      const req = {
        method: 'POST',
        originalUrl: '/api/v1/public/pricing/estimate',
        socket: { remoteAddress: '10.0.0.9' },
      };
      const res = { statusCode: 200, on: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() };

      middleware.use(req as never, res as never, next);
      await new Promise((resolve) => setImmediate(resolve));

      expect(get).toHaveBeenCalledWith('rl:public-pricing:ip:10.0.0.9');
      expect(next).toHaveBeenCalled();
    });

    it('keeps public numerical pricing OFF in the shipped example configuration', () => {
      const example = read('.env.example');
      expect(example).toMatch(/^PUBLIC_PRICING_ENABLED=false$/m);
      expect(example).toMatch(/^PUBLIC_PRICING_CATALOG_CODE=$/m);
    });
  });
});