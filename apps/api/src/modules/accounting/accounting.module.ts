import { Module } from '@nestjs/common';
import { AccountingPrismaModule } from './database/accounting-prisma.module';
import { AccountingUnitOfWork } from './database/accounting-transaction';
import { AccountingPostingRepository } from './posting/accounting-posting.repository';
import { AccountingPostingWriter } from './posting/accounting-post-writer.service';
import { AccountingJournalService } from './posting/accounting-journal.service';
import { AccountingProjectionService } from './posting/accounting-projection.service';
import { AccountingPostingPortAdapter } from './posting/accounting-posting.adapter';
import { AccountingPostingReconciliationService } from './posting/accounting-posting-reconciliation.service';
import { AccountingReferenceProjectionService } from './posting/accounting-reference-projection.service';
import { AccountingReferenceRuleRegistry } from './posting/accounting-reference-rules';
import { AccountingBookAccessResolver } from './access/accounting-book-access.resolver';
import { AccountingOwnedBookPolicyDirectory } from './access/accounting-book-policy.directory';
import { ACCOUNTING_BOOK_POLICY_DIRECTORY } from '../../bridges/accounting-book-policy.contract';
import { AccountingGlQueryService } from './posting/accounting-gl-query.service';
import { AccountingPeriodAdminService } from './posting/accounting-period-admin.service';
import { AccountingOpeningService } from './posting/accounting-opening.service';
import { AccountingApprovalsService } from './posting/accounting-approvals.service';
import { AccountingApRepository } from './posting/accounting-ap.repository';
import { AccountingPartyService } from './posting/accounting-party.service';
import { AccountingApService } from './posting/accounting-ap.service';
import { AccountingApQueryService } from './posting/accounting-ap-query.service';
import { AccountingArRepository } from './posting/accounting-ar.repository';
import { AccountingArService } from './posting/accounting-ar.service';
import { AccountingArQueryService } from './posting/accounting-ar-query.service';
import { AccountingAdvanceService } from './posting/accounting-advance.service';
import { AccountingTreasuryRepository } from './posting/accounting-treasury.repository';
import { AccountingTreasuryService } from './posting/accounting-treasury.service';
import { AccountingTreasuryBankService } from './posting/accounting-treasury-bank.service';
import { AccountingTaxRepository } from './posting/accounting-tax.repository';
import { AccountingTaxService } from './posting/accounting-tax.service';
import { AccountingFixedAssetsRepository } from './posting/accounting-fixed-assets.repository';
import { AccountingFixedAssetsService } from './posting/accounting-fixed-assets.service';
import { AccountingInventoryRepository } from './posting/accounting-inventory.repository';
import { AccountingInventoryService } from './posting/accounting-inventory.service';
import { AccountingLandedCostRepository } from './posting/accounting-landed-cost.repository';
import { AccountingLandedCostService } from './posting/accounting-landed-cost.service';
import { AccountingCostAllocationRepository } from './posting/accounting-cost-allocation.repository';
import { AccountingCostAllocationService } from './posting/accounting-cost-allocation.service';
import { AccountingBudgetRepository } from './posting/accounting-budget.repository';
import { AccountingBudgetService } from './posting/accounting-budget.service';
import { AccountingBudgetCommitmentFacade } from './posting/accounting-budget-commitment.facade';
import { AccountingManagementReportService } from './posting/accounting-management-report.service';

/**
 * Phase STAGE-7 → STAGE-8 — ACCOUNTING: Accounting / حسابداری as an INDEPENDENT bounded context, and its
 * General Ledger core.
 *
 * Accounting owns `accounting_db` through `ACCOUNTING_DATABASE_URL`, its own Prisma project
 * (`prisma/accounting/schema.prisma`), its own one signed baseline migration, its own generated client
 * (`src/generated/accounting-client`) and its own migration history. There is NO foreign key between
 * `accounting_db` and any other module's database, and there cannot be: the chart of accounts and the
 * account/dimension projections live in `finance_db` (owner `financial`), reached through a read contract whose
 * staleness is declared — `AC-ARCH-03` compares the projection against its source and reports zero drift.
 *
 * WHAT STAGE 8 ADDED HERE, AND WHAT IT STILL DOES NOT CONTAIN
 * ----------------------------------------------------------
 *   * `AccountingUnitOfWork` — the module's ONE interactive transaction unit (`AC-GL-08`).
 *   * `AccountingPostingRepository` — **the only file in this repository whose code writes a journal-family row**
 *     (`AC-ARCH-05`); `accounting-posting-writer.spec.ts` declares it and measures that claim.
 *   * `AccountingPostingWriter` — **the** authoritative posting writer (`AC-GL-01`): every entry point resolves
 *     to `post`, `reverse` or `adjust`, and each opens exactly one transaction.
 *   * `AccountingJournalService` — the draft lifecycle; it posts by delegation and owns no journal write.
 *   * `AccountingProjectionService` — rebuild and reconciliation of the derived balance cache (`AC-GL-12`).
 *   * `AccountingPostingPortAdapter` — the accounting side of the consumer port. **The `ACCOUNTING_POSTING_PORT`
 *     token is deliberately NOT bound here**: `05` §7 puts the binding in a neutral bridge module, and no source
 *     is authorized to post. Until a bridge lands, no consumer can reach the ledger through the port at all,
 *     which is the fail-closed direction.
 *
 * WHAT IS STILL ABSENT, STATED SO THE OMISSION IS A DECISION: no controller, no DTO, no route, no UI, no sweeper
 * job, no audit relay, no `financial.ledger.*` permission and no Core permission seed. The permission seed was
 * excluded from Stage 7's authorization and remains excluded (`11` §I.5 requires a string to ship with its seed;
 * a declared-but-unseeded string would make every route a 403 for every user), so the service boundary is
 * implemented and the HTTP surface is not. `compile:check` and the architecture guards assert the absences that
 * matter: no controller exists, no second writer exists, and no consumer names the ledger.
 *
 * REGISTERED IN `AppModule` ONLY — and deliberately NOT in `CoreAppModule`: the combined runtime hosts the ledger,
 * and keeping it out of the Core-only composition root is what keeps a runtime that serves no Accounting surface
 * from opening `accounting_db` at all.
 */
@Module({
  imports: [AccountingPrismaModule],
  providers: [
    AccountingUnitOfWork,
    AccountingPostingRepository,
    AccountingPostingWriter,
    AccountingJournalService,
    AccountingProjectionService,
    AccountingPostingPortAdapter,
    /**
     * WP-H — the accounting half of the recovery model: the non-terminal report Route 49 will present, and the
     * read-only reconciliation that pairs every posting result with the entry it claims. It writes nothing, so it
     * cannot become a second writer; it is a PROVIDER (and is exported) so a schedule or a route can call it.
     */
    AccountingPostingReconciliationService,
    /**
     * WP-D — the Financial-owned reference contract's Accounting half: the accepted rule state and the two
     * projection tables' refresh/drift/repair service. Both are PROVIDERS (and are exported), so the posting writer
     * receives the accepted rule state and the projection can be refreshed inside a running application. Neither
     * one reaches `finance_db`: a snapshot arrives as a validated neutral contract.
     */
    AccountingReferenceRuleRegistry,
    AccountingReferenceProjectionService,
    /**
     * WP-B — the authoritative book-scope resolver. It is a PROVIDER (and is exported below) so a composition
     * root can build an `AccountingActor` from a verified principal, which is the only supported way to obtain one.
     * Nothing in this module constructs an actor itself: the writer still refuses a scope that was not resolved
     * here (`assertBookScope`), so this file is the producer and that file is the enforcer.
     */
    AccountingBookAccessResolver,
    AccountingOwnedBookPolicyDirectory,
    { provide: ACCOUNTING_BOOK_POLICY_DIRECTORY, useExisting: AccountingOwnedBookPolicyDirectory },
    /**
     * WP-05 / `FL-022` — the services behind the GL HTTP surface (composed by
     * `AccountingGlHttpModule`, which also owns `AccountingRequestActorResolver` and the
     * `RbacModule` import `PermissionSource` requires). The query service is read-only; the
     * admin, opening and approvals services write only non-journal-family rows — the writer
     * boundary is unchanged.
     */
    AccountingGlQueryService,
    AccountingPeriodAdminService,
    AccountingOpeningService,
    AccountingApprovalsService,
    /**
     * WP-05 STEP B / `FL-024` — Party & AP. The repository is data access only; the
     * services post through `AccountingPostingWriter` (FL-025: the same-database
     * intent pair, never a second pipeline). The query service is read-only.
     */
    AccountingApRepository,
    AccountingPartyService,
    AccountingApService,
    AccountingApQueryService,
    AccountingArRepository,
    AccountingArService,
    AccountingArQueryService,
    AccountingAdvanceService,
    // PHASE 6 — Treasury & Banking (domain §2.4): same writer boundary, same
    // durable-key pattern; repository is data access only.
    AccountingTreasuryRepository,
    AccountingTreasuryService,
    AccountingTreasuryBankService,
    // PHASE 7A — Tax Engine (FL-032): Accounting-owned versioned configuration,
    // submit-time Decimal snapshots on AP/AR invoice lines, posting shape
    // derived only from stored rows. No second writer.
    AccountingTaxRepository,
    AccountingTaxService,
    // PHASE 7B — Fixed Assets (FL-033): per-book valuations, depreciation runs
    // and posting events — all ledger effects through the single writer.
    AccountingFixedAssetsRepository,
    AccountingFixedAssetsService,
    AccountingInventoryRepository,
    AccountingInventoryService,
    // PHASE 8B — Landed Cost (AC-COST-01): deterministic allocation onto
    // layers/balances with the consumed-stock COGS split, all ledger effects
    // through the single writer; repository is data access only.
    AccountingLandedCostRepository,
    AccountingLandedCostService,
    AccountingCostAllocationRepository,
    AccountingCostAllocationService,
    AccountingManagementReportService,
    AccountingBudgetRepository,
    AccountingBudgetService,
    AccountingBudgetCommitmentFacade,
  ],
  exports: [
    AccountingPrismaModule,
    AccountingUnitOfWork,
    AccountingJournalService,
    AccountingPostingWriter,
    /**
     * WP-04 — exported so the neutral bridge module can bind `ACCOUNTING_POSTING_PORT` to the ONE
     * port adapter by `useExisting`. The token itself stays unbound inside this module: the bridge
     * is the only composition that may name it (`DECLARED_PORT_CONSUMERS`).
     */
    AccountingPostingPortAdapter,
    AccountingProjectionService,
    AccountingReferenceRuleRegistry,
    AccountingReferenceProjectionService,
    AccountingBookAccessResolver,
    ACCOUNTING_BOOK_POLICY_DIRECTORY,
    AccountingPostingReconciliationService,
    // WP-05 / FL-022 — exported for `AccountingGlHttpModule`'s controllers.
    AccountingGlQueryService,
    AccountingPeriodAdminService,
    AccountingOpeningService,
    AccountingApprovalsService,
    // WP-05 STEP B / FL-024 — exported for `AccountingGlHttpModule`'s AP controllers.
    AccountingApRepository,
    AccountingPartyService,
    AccountingApService,
    AccountingApQueryService,
    // WP-05 STEP C / FL-027 — exported for `AccountingGlHttpModule`'s AR controllers.
    AccountingArRepository,
    AccountingArService,
    AccountingArQueryService,
    AccountingAdvanceService,
    // PHASE 6 — exported for `AccountingGlHttpModule`'s treasury controller.
    AccountingTreasuryRepository,
    AccountingTreasuryService,
    AccountingTreasuryBankService,
    // PHASE 7A — exported for `AccountingGlHttpModule`'s tax controller.
    AccountingTaxRepository,
    AccountingTaxService,
    AccountingFixedAssetsRepository,
    AccountingFixedAssetsService,
    AccountingInventoryRepository,
    AccountingInventoryService,
    AccountingLandedCostRepository,
    AccountingLandedCostService,
    AccountingCostAllocationRepository,
    AccountingCostAllocationService,
    AccountingManagementReportService,
    AccountingBudgetRepository,
    AccountingBudgetService,
    AccountingBudgetCommitmentFacade,
  ],
})
export class AccountingModule {}
