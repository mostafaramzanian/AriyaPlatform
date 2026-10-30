import { Module } from '@nestjs/common';
import { PrismaModule } from '../database/prisma.module';
import { RbacModule } from '../auth/rbac/rbac.module';
import { StorageModule } from '../storage/storage.module';
import { AnnouncementController } from './announcement.controller';
import { AnnouncementService } from './announcement.service';
import { AnnouncementAttachmentService } from './announcement-attachment.service';

@Module({
  imports: [PrismaModule, RbacModule, StorageModule],
  controllers: [AnnouncementController],
  providers: [AnnouncementService, AnnouncementAttachmentService],
  exports: [AnnouncementService],
})
export class AnnouncementModule {}
