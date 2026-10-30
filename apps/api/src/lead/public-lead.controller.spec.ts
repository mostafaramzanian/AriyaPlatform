import { Test } from '@nestjs/testing';
import { ServiceUnavailableException } from '@nestjs/common';
import { PublicLeadController } from './public-lead.controller';
import { LeadService } from './lead.service';
import { PrismaService } from '../database/prisma.service';
import { RequestContextService } from '../common/request-context.service';
import type { CreatePublicLeadDto } from './dto/create-public-lead.dto';

/**
 * PHASE 8.1 — the public intake contract, tested for the two properties that matter:
 *
 *   1. it never reports success for a lead it did not keep (failure is a 503 with a code), and
 *   2. the tenant it writes into is CONFIGURATION, never the request or an ambient context.
 *
 * The service is exercised against a mocked `PrismaService`: these are facts about the decisions
 * the service makes, not about Postgres.
 */
describe('Public lead intake (PHASE 8.1)', () => {
  let service: LeadService;
  let prisma: {
    tenant: { findUnique: jest.Mock };
    lead: { create: jest.Mock; findFirst: jest.Mock };
  };

  const originalTenantCode = process.env.PUBLIC_LEAD_TENANT_CODE;

  const dto = (overrides: Partial<CreatePublicLeadDto> = {}): CreatePublicLeadDto =>
    ({
      name: 'سارا محمدی',
      email: 'Sara@Example.COM',
      company: 'شرکت نمونه',
      phone: '02100000000',
      industry: 'تولید',
      companySize: '51-200',
      modulesInterested: 'منابع انسانی، خرید',
      notes: 'می‌خواهیم فرایند خرید را ساده‌تر کنیم.',
      jobTitle: 'مدیر عملیات',
      timeline: '1-3-months',
      leadSource: 'website:request-demo',
      ...overrides,
    }) as CreatePublicLeadDto;

  beforeEach(async () => {
    prisma = {
      tenant: { findUnique: jest.fn() },
      lead: { create: jest.fn(), findFirst: jest.fn() },
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [PublicLeadController],
      providers: [LeadService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    service = moduleRef.get<LeadService>(LeadService);

    prisma.tenant.findUnique.mockResolvedValue({ id: 'tenant-public' });
    prisma.lead.findFirst.mockResolvedValue(null);
    prisma.lead.create.mockResolvedValue({ id: 'lead-new' });
  });

  afterEach(() => {
    if (originalTenantCode === undefined) {
      delete process.env.PUBLIC_LEAD_TENANT_CODE;
    } else {
      process.env.PUBLIC_LEAD_TENANT_CODE = originalTenantCode;
    }
    jest.restoreAllMocks();
  });

  describe('the controller stores what it says it stored', () => {
    it('forwards a well-formed submission and returns the id the database assigned', async () => {
      process.env.PUBLIC_LEAD_TENANT_CODE = 'aria';
      const controller = new PublicLeadController(service);

      const result = await controller.create(dto(), { ip: '127.0.0.1' } as never);

      expect(result).toEqual({
        accepted: true,
        stored: true,
        reference: 'lead-new',
        deduplicated: false,
      });
      expect(prisma.lead.create).toHaveBeenCalledTimes(1);
    });

    it('absorbs a honeypot hit without storing anything and without calling the service', async () => {
      process.env.PUBLIC_LEAD_TENANT_CODE = 'aria';
      const controller = new PublicLeadController(service);

      const result = await controller.create(dto({ companyWebsite: 'https://spam.example' }), {
        ip: '127.0.0.1',
      } as never);

      expect(result).toEqual({ accepted: true, stored: false });
      expect(prisma.lead.create).not.toHaveBeenCalled();
      expect(prisma.tenant.findUnique).not.toHaveBeenCalled();
    });

    it('propagates an unconfigured intake as 503 instead of answering success', async () => {
      delete process.env.PUBLIC_LEAD_TENANT_CODE;
      const controller = new PublicLeadController(service);

      await expect(controller.create(dto(), { ip: '127.0.0.1' } as never)).rejects.toMatchObject({
        status: 503,
      });
      expect(prisma.lead.create).not.toHaveBeenCalled();
    });
  });
  describe('fails closed when it cannot resolve the tenant', () => {
    it('raises LEAD_INTAKE_NOT_CONFIGURED when the variable is unset', async () => {
      delete process.env.PUBLIC_LEAD_TENANT_CODE;

      const error = await service.createFromPublicSite(dto()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect((error as ServiceUnavailableException).getResponse()).toMatchObject({
        code: 'LEAD_INTAKE_NOT_CONFIGURED',
      });
      expect(prisma.tenant.findUnique).not.toHaveBeenCalled();
      expect(prisma.lead.create).not.toHaveBeenCalled();
    });

    it('raises LEAD_INTAKE_TENANT_NOT_FOUND when the code names no tenant', async () => {
      process.env.PUBLIC_LEAD_TENANT_CODE = 'does-not-exist';
      prisma.tenant.findUnique.mockResolvedValue(null);

      const error = await service.createFromPublicSite(dto()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect((error as ServiceUnavailableException).getResponse()).toMatchObject({
        code: 'LEAD_INTAKE_TENANT_NOT_FOUND',
      });
      expect(prisma.lead.create).not.toHaveBeenCalled();
    });
  });

  describe('the tenant is configuration, not context', () => {
    it('writes into the configured tenant even when a different ambient tenant exists', async () => {
      process.env.PUBLIC_LEAD_TENANT_CODE = 'aria';
      RequestContextService.set({
        requestId: 'r-public',
        correlationId: 'c-public',
        startTime: Date.now(),
        tenantId: 'some-other-tenant',
      } as never);

      await service.createFromPublicSite(dto());

      expect(prisma.tenant.findUnique).toHaveBeenCalledWith({
        where: { code: 'aria' },
        select: { id: true },
      });
      expect(prisma.lead.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ tenantId: 'tenant-public' }),
        }),
      );
    });

    it('normalises the email and maps every collected field onto a real column', async () => {
      process.env.PUBLIC_LEAD_TENANT_CODE = 'aria';

      await service.createFromPublicSite(dto());

      expect(prisma.lead.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            tenantId: 'tenant-public',
            email: 'sara@example.com',
            name: 'سارا محمدی',
            company: 'شرکت نمونه',
            phone: '02100000000',
            industry: 'تولید',
            companySize: '51-200',
            modulesInterested: 'منابع انسانی، خرید',
            notes: 'می‌خواهیم فرایند خرید را ساده‌تر کنیم.',
            jobTitle: 'مدیر عملیات',
            timeline: '1-3-months',
            leadSource: 'website:request-demo',
            status: 'new',
          },
        }),
      );
    });

    it('records a newsletter subscription as a subscription, not as a sales lead', async () => {
      process.env.PUBLIC_LEAD_TENANT_CODE = 'aria';

      await service.createFromPublicSite(dto({ leadSource: 'website:newsletter' }));

      expect(prisma.lead.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'newsletter',
            leadSource: 'website:newsletter',
          }),
        }),
      );
    });

    it('stores a null name for a newsletter opt-in instead of inventing one', async () => {
      process.env.PUBLIC_LEAD_TENANT_CODE = 'aria';

      await service.createFromPublicSite({ email: 'subscriber@example.com', leadSource: 'website:newsletter' });

      expect(prisma.lead.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ name: null, email: 'subscriber@example.com' }),
        }),
      );
    });
  });

  describe('a repeated submission is answered, not duplicated', () => {
    it('returns the existing lead inside the dedupe window and creates nothing', async () => {
      process.env.PUBLIC_LEAD_TENANT_CODE = 'aria';
      prisma.lead.findFirst.mockResolvedValue({ id: 'lead-existing' });

      const result = await service.createFromPublicSite(dto());

      expect(result).toEqual({ id: 'lead-existing', deduplicated: true });
      expect(prisma.lead.create).not.toHaveBeenCalled();
      expect(prisma.lead.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            tenantId: 'tenant-public',
            email: 'sara@example.com',
            leadSource: 'website:request-demo',
            createdAt: { gte: expect.any(Date) },
          }),
        }),
      );
    });
  });
});