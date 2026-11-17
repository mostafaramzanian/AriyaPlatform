import { Module } from '@nestjs/common';
import { AccountingPrismaService } from './accounting-prisma.service';
import { ACCOUNTING_PRISMA_CLIENT } from '../../../health/health-tokens';

/**
 * Phase STAGE-7 — ACCOUNTING FOUNDATION: the Accounting module's own database connection.
 *
 * Mirrors `QcPrismaModule` exactly. Accounting owns `accounting_db` through
 * `ACCOUNTING_DATABASE_URL` and its own generated client; no other module's Prisma module is
 * ever imported here (and this module is never imported from another business context), which
 * `architecture-boundaries.spec.ts` asserts for `accounting` like every other owner.
 *
 * Binding `ACCOUNTING_PRISMA_CLIENT` is what activates the Accounting datasource probe in
 * `datasource-probe.registry.ts`: a runtime whose policy requires Accounting but whose graph
 * carries no Accounting client reports the probe `failed` rather than silently `ok` — the
 * fail-closed seam every earlier module uses.
 */
@Module({
  providers: [
    AccountingPrismaService,
    { provide: ACCOUNTING_PRISMA_CLIENT, useExisting: AccountingPrismaService },
  ],
  exports: [AccountingPrismaService, ACCOUNTING_PRISMA_CLIENT],
})
export class AccountingPrismaModule {}
