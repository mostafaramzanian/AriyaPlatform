import { Body, Controller, HttpCode, HttpStatus, Logger, Post } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { RoiEstimateService } from './roi-estimate.service';
import { PublicRoiEstimateDto, type RoiEstimateDto } from './dto/roi-estimate.dto';
import type { RoiInput } from './roi-input';

/**
 * PHASE 8.3 §8: the public ROI route.
 *
 * WHY IT IS `@Public()`. The calculator is the website's lead-generation instrument: a visitor
 * describes its own operation and sees what the arithmetic says. There is no session to require, and
 * §10 forbids requiring account creation for a calculation.
 *
 * WHAT MAKES THAT SAFE IS NOT `@Public()` — it is the four things around it:
 *
 *   - it READS NOTHING when public pricing is off. The path is pure arithmetic over the request; the
 *     only data access in it lives inside PHASE 8.2's service, and only when the caller asks Aria to
 *     price a configuration;
 *   - the BODY is an allow-list (`PublicRoiEstimateDto`), rejected wholesale by the global
 *     `forbidNonWhitelisted` pipe when it carries anything else, and bounded per array so one
 *     request cannot build a million-line benefit table;
 *   - ABUSE is bounded before the handler by the distributed limiter in
 *     `common/rate-limit.middleware.ts` (`public-roi`, 20 requests / hour / IP by default);
 *   - NOTHING IS STORED. §9 asks for a persistence decision before a persistence implementation, and
 *     the decision here is that a what-if does not need to be kept: no table, no lead, no analytics
 *     event, no log line containing an amount.
 *
 * IT ANSWERS WITH WHAT THE ARITHMETIC ACTUALLY SUPPORTS. When the commercial cost is unknown the
 * response is `OPERATIONAL_SAVINGS_ONLY`: the savings are there, and the ROI, the payback and the
 * net-benefit figures are `null` with a reason. The route never turns an unknown cost into a zero to
 * have something to show.
 */
@ApiTags('Public ROI')
@Controller('public/roi')
export class PublicRoiController {
  private readonly logger = new Logger(PublicRoiController.name);

  constructor(private readonly estimates: RoiEstimateService) {}

  @Post('estimate')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Calculate an indicative ROI estimate from the caller-supplied assumptions',
    description:
      'Pure calculation: no persistence, no stored customer data, and no Aria price unless the caller asks the published price list for one. Answers OPERATIONAL_SAVINGS_ONLY when no commercial cost basis is available.',
    security: [],
  })
  @ApiOkResponse({
    description: 'The calculation, with its assumptions, its cost basis and its data-quality report.',
  })
  @ApiUnprocessableEntityResponse({
    description:
      'The body did not match the ROI contract, or it described an overlap the engine refuses to double count.',
  })
  @ApiServiceUnavailableResponse({
    description: 'The pricing service could not be reached while a verified price was requested.',
  })
  async estimate(@Body() dto: PublicRoiEstimateDto) {
    const result = await this.estimates.calculate(toRoiInput(dto));

    // The OUTCOME is logged, never the input: a status, a cost-basis state and a version are facts
    // about the platform, while the amounts, the headcount and the labels belong to the visitor (§9).
    this.logger.log(
      {
        status: result.status,
        costBasisState: result.costBasis.state,
        costBasisSource: result.costBasis.source,
        currencyCode: result.currencyCode,
        engineVersion: result.engineVersion,
        scenarios: result.scenarios.length,
      },
      'Public ROI estimate served',
    );

    return result;
  }
}

/**
 * FIELD BY FIELD, NEVER A SPREAD.
 *
 * The DTO already cannot carry an amount alongside a verified-price request, and this mapping is the
 * second reason a field nobody declared cannot reach the calculator. It is also where the switch
 * between the wire's spelling and the domain's names lives, so neither side has to know the other's.
 */
export function toRoiInput(dto: RoiEstimateDto): RoiInput {
  return {
    currencyCode: dto.currencyCode,
    evaluationPeriodYears: dto.evaluationPeriodYears,
    organization:
      dto.organization === undefined
        ? undefined
        : {
            companySize: dto.organization.companySize,
            departments: dto.organization.departments,
            systemsUnderEvaluation: dto.organization.systemsUnderEvaluation,
            modules: dto.organization.modules ?? [],
            annualTransactionVolume: dto.organization.annualTransactionVolume,
          },
    laborProcesses: (dto.laborProcesses ?? []).map((process) => ({
      code: process.code,
      label: process.label,
      activityGroup: process.activityGroup,
      peopleInvolved: process.peopleInvolved,
      hoursPerPersonPerMonth: process.hoursPerPersonPerMonth,
      realizableSavingsRate: process.realizableSavingsRate,
      loadedHourlyCost: process.loadedHourlyCost,
      confidence: process.confidence,
    })),
    systemCosts: (dto.systemCosts ?? []).map((cost) => ({
      code: cost.code,
      label: cost.label,
      category: cost.category,
      annualAmount: cost.annualAmount,
      avoidableRate: cost.avoidableRate,
      confidence: cost.confidence,
    })),
    rework:
      dto.rework === undefined
        ? undefined
        : {
            systemCode: dto.rework.systemCode,
            currentAnnualReworkCost: dto.rework.currentAnnualReworkCost,
            currentAnnualErrorCount: dto.rework.currentAnnualErrorCount,
            averageImpactPerError: dto.rework.averageImpactPerError,
            avoidableReworkRate: dto.rework.avoidableReworkRate,
            confidence: dto.rework.confidence,
          },
    otherAnnualBenefits: (dto.otherAnnualBenefits ?? []).map((benefit) => ({
      code: benefit.code,
      label: benefit.label,
      basis: benefit.basis,
      annualAmount: benefit.annualAmount,
      confidence: benefit.confidence,
    })),
    implementationCost: {
      source: dto.implementationCost.source,
      oneTimeAmount: dto.implementationCost.oneTimeAmount,
      annualRecurringAmount: dto.implementationCost.annualRecurringAmount,
      monthlyRecurringAmount: dto.implementationCost.monthlyRecurringAmount,
      pricingSelection:
        dto.implementationCost.pricingSelection === undefined
          ? undefined
          : {
              packageCode: dto.implementationCost.pricingSelection.packageCode,
              moduleCodes: dto.implementationCost.pricingSelection.moduleCodes ?? [],
              serviceCodes: dto.implementationCost.pricingSelection.serviceCodes ?? [],
              supportCode: dto.implementationCost.pricingSelection.supportCode,
              licensedUsers: dto.implementationCost.pricingSelection.licensedUsers,
              contractMonths: dto.implementationCost.pricingSelection.contractMonths,
            },
    },
    recurringCosts:
      dto.recurringCosts === undefined
        ? undefined
        : {
            hostingMonthlyAmount: dto.recurringCosts.hostingMonthlyAmount,
            hostingAnnualAmount: dto.recurringCosts.hostingAnnualAmount,
            operationalAdminMonthlyAmount: dto.recurringCosts.operationalAdminMonthlyAmount,
            operationalAdminAnnualAmount: dto.recurringCosts.operationalAdminAnnualAmount,
            otherAnnualAmount: dto.recurringCosts.otherAnnualAmount,
          },
    scenarioOverrides:
      dto.scenarioOverrides === undefined
        ? undefined
        : {
            CONSERVATIVE: dto.scenarioOverrides.conservative,
            EXPECTED: dto.scenarioOverrides.expected,
            OPTIMISTIC: dto.scenarioOverrides.optimistic,
          },
    overlappingLaborAcknowledged: dto.overlappingLaborAcknowledged,
  };
}