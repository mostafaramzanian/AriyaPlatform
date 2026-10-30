import { Body, Controller, HttpCode, HttpStatus, Logger, Post } from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { PricingEstimateService } from './pricing-estimate.service';
import { PublicEstimateDto } from './dto/pricing-selection.dto';

/**
 * PHASE 8.2: the public estimation route.
 *
 * IT IS DISABLED BY DEFAULT, AND THE REFUSAL IS THE SERVER'S. `PUBLIC_PRICING_ENABLED`
 * is read inside the service, before any database access, so a deployment that has not
 * approved a price list answers 503 `PRICING_DISABLED` to every caller. A disabled
 * button in the website is NOT this guarantee — a button can be re-enabled in a browser
 * — and the marketing site does not call this route at all until prices are approved
 * (§8 of the report).
 *
 * THE CALLER CANNOT CHOOSE WHAT PRICES IT. There is no catalogue in the DTO: the server
 * names the price list from `PUBLIC_PRICING_CATALOG_CODE`, exactly as the public lead
 * form's tenant comes from `PUBLIC_LEAD_TENANT_CODE` (PHASE 8.1). Any price, discount or
 * total in the body is a 422 from the global pipe, because no field here can hold one.
 */
@ApiTags('Public Pricing')
@Controller('public/pricing')
export class PublicPricingController {
  private readonly logger = new Logger(PublicPricingController.name);

  constructor(private readonly estimates: PricingEstimateService) {}

  @Post('estimate')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Estimate a configuration from the published price list',
    description:
      'Prices come from the server-side published version; nothing in the request is an amount. Answers 503 while public numerical pricing is switched off.',
    security: [],
  })
  @ApiServiceUnavailableResponse({
    description: 'Public numerical pricing is switched off (PRICING_DISABLED) or unconfigured (PRICING_NOT_CONFIGURED).',
  })
  @ApiUnprocessableEntityResponse({ description: 'The selection names something this price list does not price.' })
  @ApiConflictResponse({
    description:
      'The price list has no version effective now, has more than one, is expired, or is not published in the requested currency.',
  })
  async estimate(@Body() dto: PublicEstimateDto) {
    // FIELD BY FIELD, never a spread of the body. The DTO already cannot carry an amount;
    // this mapping is the second reason a field nobody declared cannot reach the engine.
    const estimate = await this.estimates.estimatePublic({
      packageCode: dto.packageCode,
      moduleCodes: dto.moduleCodes ?? [],
      serviceCodes: dto.serviceCodes ?? [],
      supportCode: dto.supportCode,
      licensedUsers: dto.licensedUsers,
      currencyCode: dto.currencyCode,
      contractMonths: dto.contractMonths,
    });

    this.logger.log(
      { estimateId: estimate.estimateId, catalogVersion: estimate.catalogVersion, reused: estimate.reused },
      'Public pricing estimate served',
    );

    return estimate;
  }
}
