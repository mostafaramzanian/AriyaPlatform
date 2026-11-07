import { Module } from '@nestjs/common';
import { NotificationPublisher } from './notification.publisher';
import { NotificationService } from './notification.service';
import { PushSubscriptionController } from './push-subscription.controller';
import { PushSubscriptionService } from './push-subscription.service';
import { NotificationController } from './notification.controller';
import { EmailService } from './email/email.service';
import { SmsService } from './sms/sms.service';
import { PrismaModule } from '../database/prisma.module';

/**
 * Core notification module.
 *
 * Holds four independent things that must not be conflated:
 *
 *  - NotificationPublisher — pre-existing RabbitMQ event infrastructure
 *    (`domain_events` topic exchange). Untouched by Phase 49E.
 *  - NotificationService/NotificationController — Phase 49E persistent, in-app
 *    Notification Center backed by the Core `Notification` table.
 *  - PHASE PASSWORD-RESET-CODE: `EmailService` — the process's ONE SMTP seam, registered and
 *    EXPORTED here so a consumer that needs mail injects it rather than constructing a second
 *    transport. It was defined but never provided before this phase, which is exactly why the
 *    password-reset mail was never delivered: nobody could inject it. It has no database
 *    dependency, so registering it in the Core module is safe for every runtime that imports
 *    this module.
 *  - PHASE PASSWORD-RECOVERY-CHANNELS: `SmsService` — the same seam for the second channel the
 *    recovery screen offers. Registered beside the mail seam for the same reason: one transport per
 *    channel, provided once, so a caller cannot end up with a private copy that behaves differently.
 *    Like `EmailService` it reads only the environment, so every runtime may import it.
 *
 * The Notification Center is a CORE capability, so it is registered here (this
 * module is imported by both AppModule and CoreAppModule) and deliberately NOT
 * in CmsNotificationModule, which stays publisher-only for the CMS-only process
 * that has no Core database.
 */
@Module({
  imports: [PrismaModule],
  controllers: [NotificationController, PushSubscriptionController],
  providers: [
    NotificationPublisher,
    NotificationService,
    EmailService,
    SmsService,
    PushSubscriptionService,
  ],
  exports: [
    NotificationPublisher,
    NotificationService,
    EmailService,
    SmsService,
    PushSubscriptionService,
  ],
})
export class NotificationModule {}
