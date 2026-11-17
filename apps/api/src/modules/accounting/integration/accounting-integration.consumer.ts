/**
 * PHASE 8A — THE POLLING DRIVER for the inventory→accounting chain.
 *
 * The work itself lives in `AccountingIntegrationInboxService` (delivery)
 * and the valuation engine (effect); this service only schedules it, so
 * restarting the process loses nothing: unclaimed outbox events stay
 * PENDING, claimed-but-undelivered leases expire, and PROCESSING inbox rows
 * reclaim on lease expiry — every stage resumes exactly where the durable
 * state left it.
 */
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { AccountingIntegrationInboxService } from './accounting-integration-inbox.service';

const POLL_MS = 10_000;

@Injectable()
export class AccountingIntegrationConsumerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AccountingIntegrationConsumerService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopping = false;

  constructor(private readonly inbox: AccountingIntegrationInboxService) {}

  onModuleInit() {
    // Side-by-side instances (canary, DR worker, crash-injection lab) may run
    // the HTTP surface without a second poller — claims are lease-guarded
    // anyway, but an operator-controlled switch keeps tests deterministic.
    if (process.env.INTEGRATION_POLL_DISABLED === '1') return;
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    this.timer.unref();
  }

  async onModuleDestroy() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    for (let i = 0; i < 50 && this.running; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  /**
   * One cycle: deliver new source events into the durable inbox, then
   * process due inbox rows. Callable directly by tests and by the manual
   * tick endpoint — the interval is only a scheduler, not the mechanism.
   */
  async tick(): Promise<{ claimed: number; delivered: number; processed: number }> {
    if (this.running || this.stopping) return { claimed: 0, delivered: 0, processed: 0 };
    this.running = true;
    try {
      const { claimed, delivered } = await this.inbox.deliver();
      const processed = await this.inbox.process();
      return { claimed, delivered, processed };
    } finally {
      this.running = false;
    }
  }
}
