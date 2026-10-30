import { Module } from '@nestjs/common';
import { RbacModule } from '../auth/rbac/rbac.module';
import { MessagingModule } from '../messaging/messaging.module';
import { NotificationModule } from '../notifications/notification.module';
import { PlatformEntitlementModule } from '../platform/entitlement/platform-entitlement.module';
import { InboxSourceModule } from '../platform/home-inbox/inbox-source.module';
import { HomeInboxController } from './home-inbox.controller';
import { HomeInboxService } from './home-inbox.service';
import { CoreInboxSources } from './core-inbox.sources';

@Module({
  imports: [RbacModule, MessagingModule, NotificationModule, PlatformEntitlementModule, InboxSourceModule],
  controllers: [HomeInboxController],
  providers: [HomeInboxService, CoreInboxSources],
})
export class HomeInboxModule {}
