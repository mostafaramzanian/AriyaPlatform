import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
// Phase STAGE-7 — ACCOUNTING FOUNDATION: Accounting owns its own Prisma project and
// client, generated from prisma/accounting/schema.prisma into src/generated/accounting-client
// and reading ACCOUNTING_DATABASE_URL. Fully independent of Core, Financial and every other
// business module's database: Accounting must never share another owner's Prisma client, a
// migration history, or a physical foreign key — the chart, the element projections and the
// source documents live in `finance_db` on the other side of a read contract (`AC-ARCH-03`),
// never behind a join.
// Precedent: HrPrismaService (51-HR-1), InventoryPrismaService (W1), QcPrismaService (P7).
import { PrismaClient } from '../../../generated/accounting-client';

/**
 * The Accounting database connection.
 *
 * CONNECTS EAGERLY, exactly like every other module Prisma service: Accounting is a business
 * domain whose tables are the ledger of record — if `accounting_db` is unreachable, no entry
 * can be read, posted or reversed, so a process that booted anyway would serve a surface where
 * every request fails individually. Failing fast at boot is the honest behaviour.
 *
 * Only runtimes that compose `AccountingModule` ever instantiate this service, which is what
 * keeps the Core-only, CMS and `future-hr` runtimes free of `accounting_db` — their policy
 * marks `ACCOUNTING_DATABASE_URL` `not-used` and their images ship no Accounting client.
 *
 * STAGE 7 SCOPE: this service carries NO posting logic. The posting engine, the
 * `AccountingPostingPort` and the consumer bridge modules are later-stage work; the guards
 * `accounting-posting-writer.spec.ts` and `accounting-posting-port.spec.ts` are the static
 * tripwires that make a writer or a bridge import land in a reviewed change rather than
 * silently.
 */
@Injectable()
export class AccountingPrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
