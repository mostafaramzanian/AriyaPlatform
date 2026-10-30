import { Injectable } from '@nestjs/common';
import { Sse } from '@nestjs/common';
import { Controller } from '@nestjs/common';
import { Observable, Subject } from 'rxjs';
import { Public } from '../../auth/decorators/public.decorator';
import type { MessageEvent } from '@nestjs/common';

/**
 * Phase RT-4.8 — public invalidation for PUBLISHED marketing content.
 *
 * A public page cannot hold an authenticated socket, so this is a separate,
 * anonymous SSE channel carrying ONE opaque signal: "published content
 * changed". It never names a post, a draft, an author or any management data —
 * the only payload is the event type itself, and the client re-reads through
 * the same public endpoints it already renders from.
 *
 * Emit ONLY when published-visible content actually changed: publish,
 * unpublish, archive of a published post, delete of a published post, and an
 * update applied to a PUBLISHED row. Draft writes emit nothing here.
 */
@Injectable()
export class CmsPublicEventsService {
  private readonly subject = new Subject<MessageEvent>();

  get stream(): Observable<MessageEvent> {
    return this.subject.asObservable();
  }

  /** One content-free tick; call sites decide eligibility, this never carries ids. */
  contentChanged(): void {
    this.subject.next({ type: 'cms.published_changed', data: {} });
  }
}

@Controller('blog')
export class BlogPublicEventsController {
  constructor(private readonly events: CmsPublicEventsService) {}

  @Public()
  @Sse('events/live')
  live(): Observable<MessageEvent> {
    return this.events.stream;
  }
}
