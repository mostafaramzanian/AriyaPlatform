import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module';
import { SearchIndexOutboxService } from './search-index-outbox.service';

/**
 * PHASE SEARCH-15: the outbox's WRITE side as its own module.
 *
 * WHY SEPARATE FROM `SearchModule` — the enqueue service must be injectable into Support,
 * Surveys, Messaging, Notification, Calendar and Users, and `SearchModule` imports
 * `RbacModule`, which imports `NotificationModule`: letting `NotificationModule` import
 * `SearchModule` for the enqueue service would close a module cycle. This module imports
 * ONLY `PrismaModule` (the outbox table is a Core table like any other), so no bounded
 * context can acquire a cycle through it.
 *
 * The RELAY is not here: it depends on `SearchIndexerService` and lives in `SearchModule`.
 */
@Module({
  imports: [PrismaModule],
  providers: [SearchIndexOutboxService],
  exports: [SearchIndexOutboxService],
})
export class SearchOutboxModule {}