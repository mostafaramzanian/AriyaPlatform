import {
  Injectable,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { RequestContextService } from '../common/request-context.service';
import type { PublicLeadSource } from './dto/create-public-lead.dto';

/**
 * PHASE 8.1: how long a repeat of the SAME submission is treated as the same lead.
 *
 * A public form has no idempotency key: a double click, a retried request after a timeout
 * or a browser re-POST all reach the API as independent requests. Ten minutes is short
 * enough that a genuine second inquiry the next day is a second lead, and long enough to
 * cover every retry this site can produce.
 */
const PUBLIC_LEAD_DEDUPE_WINDOW_MS = 10 * 60 * 1000;

/**
 * The `status` a lead is created with. `Lead.status` is an open string in the Core schema
 * (`@default("new")`), and the sales pipeline's vocabulary is Phase 8.5's business
 * decision — so this phase writes only the two values it can defend: a newsletter
 * subscription is not a sales lead, and everything else starts where the schema starts.
 */
const PUBLIC_LEAD_NEWSLETTER_STATUS = 'newsletter';
const PUBLIC_LEAD_DEFAULT_STATUS = 'new';

export interface PublicLeadInput {
  /** Absent for a newsletter opt-in, which supplies only an address. */
  name?: string;
  email: string;
  company?: string;
  phone?: string;
  industry?: string;
  companySize?: string;
  modulesInterested?: string;
  notes?: string;
  jobTitle?: string;
  timeline?: string;
  leadSource: PublicLeadSource;
}

export interface PublicLeadResult {
  id: string;
  /** True when an identical submission inside the dedupe window already existed. */
  deduplicated: boolean;
}

export interface CreateLeadInput {
  email: string;
  name: string;
  company?: string;
  phone?: string;
  industry?: string;
  companySize?: string;
  modulesInterested?: string;
  leadSource: string;
  status?: string;
  userId?: string;
}

export interface UpdateLeadInput {
  email?: string;
  name?: string;
  company?: string;
  phone?: string;
  industry?: string;
  companySize?: string;
  modulesInterested?: string;
  leadSource?: string;
  status?: string;
  userId?: string;
}

@Injectable()
export class LeadService {
  constructor(private prisma: PrismaService) {}

  private tenantId(): string {
    const tenantId = RequestContextService.get()?.tenantId;
    if (!tenantId) {
      throw new ForbiddenException('Tenant context is required');
    }
    return tenantId;
  }

  async create(input: CreateLeadInput) {
    return this.prisma.lead.create({
      data: {
        ...input,
        tenantId: this.tenantId(),
      },
    });
  }

  async findAll() {
    return this.prisma.lead.findMany({
      where: { tenantId: this.tenantId() },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findById(id: string) {
    const lead = await this.prisma.lead.findFirst({
      where: { id, tenantId: this.tenantId() },
    });
    if (!lead) {
      throw new NotFoundException('Lead not found');
    }
    return lead;
  }

  async update(id: string, input: UpdateLeadInput) {
    await this.findById(id);
    return this.prisma.lead.updateMany({
      where: { id, tenantId: this.tenantId() },
      data: input,
    });
  }

  async remove(id: string) {
    await this.findById(id);
    return this.prisma.lead.deleteMany({
      where: { id, tenantId: this.tenantId() },
    });
  }

  /**
   * PHASE 8.1: the ONE write a visitor without a session can cause.
   *
   * WHY THIS IS NOT A VARIANT OF `create`. `create` takes its tenant from
   * `RequestContextService`, which the authentication stack populates. A marketing form has
   * no principal, so the context carries no tenant and `create` refuses — correctly. The
   * tenant for public intake is therefore a CONFIGURATION fact, not a request fact:
   * `PUBLIC_LEAD_TENANT_CODE` names exactly one `Tenant.code` (unique in Core). Nothing the
   * caller sends — body, query or header — can influence it, which is what keeps a public
   * route from becoming a way to write into another tenant.
   *
   * IT FAILS CLOSED, AND IT SAYS WHY. If the variable is unset, or names a tenant that does
   * not exist, the call raises 503 with a machine-readable code instead of storing nothing
   * and answering "success". A form that reports success while the lead is lost is exactly
   * the defect this phase removes, so an unconfigured deployment must look unconfigured.
   *
   * DUPLICATES ARE ANSWERED, NOT CREATED TWICE. See `PUBLIC_LEAD_DEDUPE_WINDOW_MS`.
   */
  async createFromPublicSite(input: PublicLeadInput): Promise<PublicLeadResult> {
    const tenantCode = (process.env.PUBLIC_LEAD_TENANT_CODE || '').trim();

    if (!tenantCode) {
      throw new ServiceUnavailableException({
        code: 'LEAD_INTAKE_NOT_CONFIGURED',
        message: 'Public lead intake is not configured (PUBLIC_LEAD_TENANT_CODE is unset).',
      });
    }

    const tenant = await this.prisma.tenant.findUnique({
      where: { code: tenantCode },
      select: { id: true },
    });

    if (!tenant) {
      throw new ServiceUnavailableException({
        code: 'LEAD_INTAKE_TENANT_NOT_FOUND',
        message: 'Public lead intake names a tenant code that does not exist.',
      });
    }

    const email = input.email.trim().toLowerCase();
    const since = new Date(Date.now() - PUBLIC_LEAD_DEDUPE_WINDOW_MS);

    const recent = await this.prisma.lead.findFirst({
      where: {
        tenantId: tenant.id,
        email,
        leadSource: input.leadSource,
        createdAt: { gte: since },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });

    if (recent) {
      return { id: recent.id, deduplicated: true };
    }

    const created = await this.prisma.lead.create({
      data: {
        tenantId: tenant.id,
        email,
        name: input.name?.trim() ?? null,
        company: input.company ?? null,
        phone: input.phone ?? null,
        industry: input.industry ?? null,
        companySize: input.companySize ?? null,
        modulesInterested: input.modulesInterested ?? null,
        notes: input.notes ?? null,
        jobTitle: input.jobTitle ?? null,
        timeline: input.timeline ?? null,
        leadSource: input.leadSource,
        status:
          input.leadSource === 'website:newsletter'
            ? PUBLIC_LEAD_NEWSLETTER_STATUS
            : PUBLIC_LEAD_DEFAULT_STATUS,
      },
      select: { id: true },
    });

    return { id: created.id, deduplicated: false };
  }
}
