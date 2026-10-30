import { Module } from '@nestjs/common';
import { PrismaModule } from '../database/prisma.module';
import { RbacModule } from '../auth/rbac/rbac.module';
import { StorageModule } from '../storage/storage.module';
import { CommercialDocumentRepository } from './commercial-document.repository';
import { CommercialDocumentService } from './commercial-document.service';
import { PuppeteerPdfRenderer } from './puppeteer-pdf-renderer';
import { PDF_RENDERER } from './pdf-renderer.port';
import { AdminCommercialDocumentsController } from './admin-commercial-documents.controller';

/**
 * PHASE 8.4: the commercial-document capability — the domain that issues offers and invoices, and the ONE
 * module that decides how a PDF is produced.
 *
 * WHY IT OWNS CORE'S TABLES. `CommercialDocument` and its sequence live in `core_db` next to `Lead` (8.1) and
 * the price lists (8.2), because a vendor's COMMERCIAL DOCUMENT is platform commercial configuration and the
 * record a customer holds — not a tenant's own bookkeeping inside the ERP Aria ships. It is registered in
 * BOTH composition roots for the same reason `LeadModule` and `PricingModule` are: a guarantee that exists in
 * one deployable and not the other is not a guarantee.
 *
 * `PDF_RENDERER` IS BOUND HERE, AND ONLY HERE. §7 asks for the smallest reliable deployment design and leaves
 * open a dedicated rendering process; that stays reversible because nothing but this provider list names the
 * implementation. The renderer imports Puppeteer DYNAMICALLY, so a checkout without the dependency still
 * builds and boots — it answers `503 PDF_RENDERER_UNAVAILABLE` at the moment a document would be rendered,
 * which is a deployment fact reported honestly rather than a crash on startup.
 *
 * `RbacModule` IS IMPORTED FOR `AuditService` AND NOTHING ELSE, exactly as `AiModule` does: every write in
 * this domain hands the same fact to the platform audit trail, and reusing the module that already provides
 * it avoids a second audit writer with its own redaction rules.
 *
 * `CommercialDocumentService` IS EXPORTED so a later phase (the customer-facing offer page, a lead's own
 * documents) can ask this domain for a document instead of re-implementing pricing, numbering or rendering.
 */
@Module({
  imports: [PrismaModule, RbacModule, StorageModule],
  controllers: [AdminCommercialDocumentsController],
  providers: [
    CommercialDocumentService,
    CommercialDocumentRepository,
    { provide: PDF_RENDERER, useClass: PuppeteerPdfRenderer },
  ],
  exports: [CommercialDocumentService],
})
export class CommercialDocumentsModule {}
