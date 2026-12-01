import { Module, NotFoundException } from '@nestjs/common';
import { CorrespondenceModule } from '../../modules/correspondence/correspondence.module';
import { CorrespondenceService } from '../../modules/correspondence/correspondence.service';
import { CorrespondenceAttachmentService } from '../../modules/correspondence/correspondence-attachment.service';
import {
  PROJECT_CORRESPONDENCE_READ,
  type ProjectCorrespondenceRead,
} from '../../modules/project/correspondence/correspondence-read.port';
import {
  PROJECT_CORRESPONDENCE_ATTACHMENTS_READ,
  type ProjectCorrespondenceAttachmentsRead,
} from '../../modules/project/correspondence/correspondence-attachment-read.port';

/**
 * Binds the PM correspondence read ports to the canonical correspondence services.
 *
 * `visibleLetter` → `CorrespondenceService.getLetter`, the single visibility-enforcing read. Errors
 * (letter missing, actor unauthorized) are mapped to `null` so PM callers simply don't receive
 * letters they may not see.
 *
 * R2.4 ADDS THE SECOND PORT, and it is bound the same way — to the domain service, never to the
 * domain's database. `readForLetter` → `CorrespondenceAttachmentService.readPackageAttachments`,
 * which re-checks letter visibility through the SAME `visiblePredicateFor` the attachment list and
 * the attachment download use, and then reads the bytes through the shared `IStorageProvider`.
 *
 * THE TWO ERROR KINDS ARE MAPPED DIFFERENTLY, ON PURPOSE. A `NotFoundException` from the source
 * means "you may not see this letter", which is a business answer and becomes `null` (the package
 * records an exclusion). ANY OTHER ERROR — a database outage, a failed visibility query — propagates,
 * because a package built while the correspondence database is unreachable must FAIL rather than
 * silently contain fewer attachments than the project owns.
 */
@Module({
  imports: [CorrespondenceModule],
  providers: [
    {
      provide: PROJECT_CORRESPONDENCE_READ,
      inject: [CorrespondenceService],
      useFactory: (corr: CorrespondenceService): ProjectCorrespondenceRead => ({
        visibleLetter: (userId, _tenantId, letterId) =>
          corr
            .getLetter(userId, letterId)
            .then((l) => l as unknown as Record<string, unknown>)
            .catch(() => null),
      }),
    },
    {
      provide: PROJECT_CORRESPONDENCE_ATTACHMENTS_READ,
      inject: [CorrespondenceAttachmentService],
      useFactory: (
        attachments: CorrespondenceAttachmentService
      ): ProjectCorrespondenceAttachmentsRead => ({
        readForLetter: (userId, _tenantId, letterId, options) =>
          attachments.readPackageAttachments(userId, letterId, options).catch((error: unknown) => {
            if (error instanceof NotFoundException) return null;
            throw error;
          }),
      }),
    },
  ],
  exports: [PROJECT_CORRESPONDENCE_READ, PROJECT_CORRESPONDENCE_ATTACHMENTS_READ],
})
export class ProjectCorrespondenceModule {}
