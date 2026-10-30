import { Global, Injectable, Module } from '@nestjs/common';
import { HOME_INBOX_SOURCES, type InboxSource, type InboxSourceRegistryPort } from './inbox-source.contract';

@Injectable()
export class InboxSourceRegistry implements InboxSourceRegistryPort {
  private readonly sources = new Map<string, InboxSource>();

  register(source: InboxSource) {
    if (this.sources.has(source.id)) throw new Error(`Duplicate inbox source: ${source.id}`);
    this.sources.set(source.id, Object.freeze({ ...source }));
  }

  list(): readonly InboxSource[] {
    return [...this.sources.values()];
  }
}

@Global()
@Module({
  providers: [InboxSourceRegistry, { provide: HOME_INBOX_SOURCES, useExisting: InboxSourceRegistry }],
  exports: [HOME_INBOX_SOURCES, InboxSourceRegistry],
})
export class InboxSourceModule {}
