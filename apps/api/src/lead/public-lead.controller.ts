import { Body, Controller, HttpCode, HttpStatus, Logger, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import {
  ApiAcceptedResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { LeadService } from './lead.service';
import { CreatePublicLeadDto } from './dto/create-public-lead.dto';

/**
 * PHASE 8.1: public lead intake for the marketing site.
 *
 * WHAT WAS THERE BEFORE. `LeadService` and `core_db."Lead"` have existed since the Core
 * baseline, but nothing reachable over HTTP used them: there was no controller, the module
 * was not registered in any composition root, and the website's three `/api/*` route
 * handlers answered `{ success: true }` after a `console.log`. A visitor's request was
 * therefore discarded while the UI told them it had been received. This controller is the
 * missing half of that chain; the other half is `apps/web/src/app/api/*`.
 *
 * WHY IT IS `@Public()`. It has no session by definition, and `Public` is the repository's
 * existing, single mechanism for that (`blog` reads use it too). Everything that makes a
 * public write safe is therefore explicit rather than inherited from the auth stack:
 *
 *   - the TENANT is configuration (`PUBLIC_LEAD_TENANT_CODE`), never request data;
 *   - the BODY is an allow-list (`CreatePublicLeadDto`, rejected wholesale by the global
 *     `forbidNonWhitelisted` pipe when it carries anything else);
 *   - ABUSE is bounded before the handler by the distributed limiter in
 *     `common/rate-limit.middleware.ts` (`public-lead`, 5 requests / hour / IP by default);
 *   - a HONEYPOT field absorbs bots without storing anything.
 *
 * IT ANSWERS WITH WHAT IT ACTUALLY DID. `stored: false` is returned to a bot, and a genuine
 * submission returns the id the database assigned. When intake is not configured, the
 * service raises 503 and this route answers 503 — it never reports success for a lead it
 * did not keep.
 */
@ApiTags('Public Leads')
@Controller('public/leads')
export class PublicLeadController {
  private readonly logger = new Logger(PublicLeadController.name);

  constructor(private readonly leadService: LeadService) {}

  @Post()
  @Public()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Submit a lead from the public marketing site',
    description:
      'Accepts demo requests, contact messages and newsletter subscriptions. The tenant is resolved from server configuration, never from the request body.',
    security: [],
  })
  @ApiAcceptedResponse({ description: 'The submission was accepted (and stored unless the honeypot was filled).' })
  @ApiUnprocessableEntityResponse({ description: 'The body did not match the public intake contract.' })
  @ApiServiceUnavailableResponse({
    description: 'Public lead intake is not configured on this deployment (LEAD_INTAKE_NOT_CONFIGURED).',
  })
  async create(@Body() dto: CreatePublicLeadDto, @Req() req: Request) {
    if (dto.companyWebsite) {
      // Record the refusal, never the payload: a honeypot hit is evidence about the
      // SENDER, and the sender supplied no lead we are allowed to keep.
      this.logger.warn({ ip: req.ip }, 'Public lead intake: honeypot filled; nothing stored');
      return { accepted: true, stored: false };
    }

    const result = await this.leadService.createFromPublicSite({
      name: dto.name,
      email: dto.email,
      company: dto.company,
      phone: dto.phone,
      industry: dto.industry,
      companySize: dto.companySize,
      modulesInterested: dto.modulesInterested,
      notes: dto.notes,
      jobTitle: dto.jobTitle,
      timeline: dto.timeline,
      leadSource: dto.leadSource,
    });

    return {
      accepted: true,
      stored: true,
      reference: result.id,
      deduplicated: result.deduplicated,
    };
  }
}