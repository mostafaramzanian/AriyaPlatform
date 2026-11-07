import { Module } from '@nestjs/common';
import { CmsPrismaModule } from '../../../database/cms-prisma.module';
import { StorageModule } from '../../../storage/storage.module';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';
import { UserDirectoryModule } from '../../../platform/user-directory/user-directory.module';
import { CmsChangeFanout } from '../cms-realtime';
import { RequestContextService } from '../../../common/request-context.service';

import { TrashModule } from '../../../trash/trash.module';

@Module({
  imports: [UserDirectoryModule, CmsPrismaModule, StorageModule, TrashModule],
  controllers: [MediaController],
  providers: [CmsChangeFanout, MediaService, RequestContextService],
  exports: [MediaService],
})
export class MediaModule {}
