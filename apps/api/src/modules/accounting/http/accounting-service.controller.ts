import {
  Controller,
  Inject,
  Logger,
  Post,
  Body,
  Request,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Request as ExRequest } from 'express';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { Public } from '../../../auth/decorators/public.decorator';
import {
  CAPABILITY_CREDENTIAL_RESOLVER,
  type CapabilityCredentialResolver,
} from '../../../module-platform/capability-credential.resolver';
import {
  MODULE_ID_HEADER,
  MODULE_REQUEST_HEADER,
  MODULE_SIGNATURE_HEADER,
  MODULE_TENANT_HEADER,
  MODULE_TIMESTAMP_HEADER,
  verifyModuleRequest,
} from '../../../module-platform/module-signature';
import {
  AccountingBudgetCommitmentFacade,
  type FacadeReservationOutcome,
} from '../posting/accounting-budget-commitment.facade';

/**
 * WP-09 / ADR-0010 — Accounting's SERVICE surface for the Commerce →
 * Accounting budget commitment boundary: the signed-HTTP counterpart of the
 * in-process `AccountingBudgetCommitmentFacade` binding.
 *
 *   POST /accounting/service/budget-commitment          `accounting.budget.commit@v1`
 *   POST /accounting/service/budget-commitment-release  `accounting.budget.release@v1`
 *
 * `@Public` means the caller is a module holding a capability credential, not
 * a user: the signature is verified inside the handler and the signed tenant
 * is the only tenant the work runs under — the same contract
 * `InventoryServiceController` enforces for `inventory.posting@v1`. A user
 * JWT never reaches these routes, and the facade's own idempotency makes a
 * retried identical request replay, never double-reserve.
 */
const COMMIT_CAPABILITY = 'accounting.budget.commit@v1';
const RELEASE_CAPABILITY = 'accounting.budget.release@v1';

interface CommitBody {
  approverUserId?: string;
  sourceDocumentId: string;
  lines: {
    budgetLineId: string;
    sourceLineId: string | null;
    amount: string;
    currency: string;
    businessDate: string;
  }[];
}

@Controller('accounting/service')
@UseGuards(JwtAuthGuard)
export class AccountingServiceController {
  private readonly logger = new Logger(AccountingServiceController.name);

  constructor(
    private readonly facade: AccountingBudgetCommitmentFacade,
    @Inject(CAPABILITY_CREDENTIAL_RESOLVER)
    private readonly credentials: CapabilityCredentialResolver
  ) {}

  @Public()
  @Post('budget-commitment')
  async commit(@Request() req: ExRequest, @Body() dto: CommitBody): Promise<FacadeReservationOutcome> {
    const { tenantId, requestId } = await this.authenticateService(req, dto, COMMIT_CAPABILITY);
    return this.facade.reserve(tenantId, requestId, dto.approverUserId ?? 'service', {
      sourceDocumentId: dto.sourceDocumentId,
      lines: dto.lines,
    });
  }

  @Public()
  @Post('budget-commitment-release')
  async release(
    @Request() req: ExRequest,
    @Body() dto: { sourceDocumentId: string }
  ): Promise<{ released: number }> {
    const { tenantId } = await this.authenticateService(req, dto, RELEASE_CAPABILITY);
    const released = await this.facade.releaseBySource(tenantId, dto.sourceDocumentId);
    return { released };
  }

  private async authenticateService(
    req: ExRequest,
    body: unknown,
    capability: string
  ): Promise<{ moduleId: string; tenantId: string; requestId: string }> {
    const get = (name: string) => {
      const v = req.headers[name] ?? req.headers[name.toLowerCase()];
      return Array.isArray(v) ? v[0] : (v as string | undefined);
    };
    const moduleId = get(MODULE_ID_HEADER);
    const signature = get(MODULE_SIGNATURE_HEADER);
    const timestamp = get(MODULE_TIMESTAMP_HEADER);
    const requestId = get(MODULE_REQUEST_HEADER);
    const tenantId = get(MODULE_TENANT_HEADER);
    if (!moduleId || !signature || !timestamp || !requestId || !tenantId) {
      this.reject('MISSING_HEADERS', { capability });
    }
    const secret = await this.credentials.resolveCapabilityCredential(moduleId!, capability);
    if (!secret) this.reject('CAPABILITY_DENIED', { moduleId, capability });
    const verification = verifyModuleRequest(
      secret!,
      {
        method: 'POST',
        path: req.path,
        timestamp: timestamp!,
        identity: { moduleId: moduleId!, requestId: requestId!, tenantId: tenantId! },
        body: JSON.stringify(body),
      },
      signature!
    );
    if (!verification.ok) {
      this.reject(verification.reason ?? 'INVALID_SIGNATURE', { moduleId, capability });
    }
    return { moduleId: moduleId!, tenantId: tenantId!, requestId: requestId! };
  }

  private reject(reason: string, detail: Record<string, unknown>): never {
    this.logger.warn({ reason, ...detail }, 'Accounting service authentication rejected');
    throw new UnauthorizedException('UNAUTHENTICATED');
  }
}
