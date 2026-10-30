import { Global, Module } from '@nestjs/common';
import { CONNECTION_REGISTRY, InProcessConnectionRegistry } from './connection-registry';

/**
 * The connection registry as its own module.
 *
 * Extracted so NON-messaging producers (NotificationService, AnnouncementService)
 * can publish to live user sockets without importing MessagingModule — which
 * already imports NotificationModule, so importing it back would close a DI cycle.
 * @Global() keeps the ONE in-process registry instance shared by every consumer;
 * a second instance would report users offline while their socket is held by the
 * first.
 */
@Global()
@Module({
  providers: [{ provide: CONNECTION_REGISTRY, useClass: InProcessConnectionRegistry }],
  exports: [CONNECTION_REGISTRY],
})
export class ConnectionRegistryModule {}
