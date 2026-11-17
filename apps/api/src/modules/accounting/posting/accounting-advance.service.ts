/**
 * WP-05 STEP E (`FL-029`) — ADVANCE CLASSIFICATION: balance-sheet classification of the
 * DERIVED subledger advance balances, governed by a versioned per-book policy.
 *
 * THE ACCOUNTING DECISION, AND WHY IT IS THIS ONE.
 *   Steps B/C post receipts/payments to the party's CONTROL account for the full amount —
 *   ratified, accepted, and load-bearing (the AR↔GL zero-difference identity rests on it).
 *   Reclassifying the unapplied remainder inside the posting path would either (a) rewrite
 *   posted facts — forbidden — or (b) introduce a second journal on allocation — the exact
 *   behaviour Steps C/D proved absent. The third option is the standard one: advances are
 *   classified AT REPORTING TIME from the subledger's derived remainders, the same numbers
 *   `GET …/unapplied` already exposes, mapped to owner-configured accounts.
 *
 *   THE IDENTITY THIS REPORT ASSERTS, PER PARTY, EXACTLY:
 *       tradeOutstanding − advanceBalance = ΣpostedDocs − ΣpostedMoney = GL control balance
 *   (`AC-AR-04`/`AC-AP` reconcile proves the right side; the left side is the same rows
 *   minus the same posted allocations, so the two sides differ only by presentation).
 *
 *   CONFIGURATION IS MANDATORY AND FAILS CLOSED: a book with no policy row gets
 *   `ACCOUNTING_REQUIRES_CONFIGURATION`, never a guessed account. Policy rows are
 *   versioned (greatest `version` is effective), validated against the book's pinned
 *   chart (`is_posting_capable`), and owned by this database — `U-22` scope rules apply.
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import { AccountingUnitOfWork } from '../database/accounting-transaction';
import { unwrapAccountingTransaction } from '../database/accounting-transaction';
import { AccountingPostingRepository } from './accounting-posting.repository';
import { ACCOUNTING_POSTING_ERROR, postingError } from './accounting-posting.errors';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import { ZERO } from './accounting-decimal';
import { dec4 } from '../decimal-wire';
import type { AccountingActor } from './accounting-posting.types';

export interface PolicyRow {
  id: string;
  version: number;
  customerAdvanceAccountId: string;
  supplierAdvanceAccountId: string;
  createdBy: string;
  createdAt: Date;
}

export interface AdvancePartyRow {
  partyId: string;
  partyName: string;
  controlAccountIdentityId: string;
  /** Trade side: posted documents minus their posted allocations. */
  tradeOutstanding: string;
  /** Advance side: posted money minus its posted allocations (the unapplied remainder). */
  advanceBalance: string;
  /** tradeOutstanding − advanceBalance — must equal `glBalance` exactly. */
  netControl: string;
  /** The party-ref balance of the control account in POSTED journal lines. */
  glBalance: string;
  difference: string;
  reconciled: boolean;
}

export interface AdvanceSideReport {
  mappedAccountIdentityId: string;
  /** `LIABILITY` for customer advances, `ASSET` for supplier advances. */
  classification: 'CUSTOMER_ADVANCE_LIABILITY' | 'SUPPLIER_ADVANCE_ASSET';
  rows: AdvancePartyRow[];
  totalTrade: string;
  totalAdvance: string;
  totalNet: string;
  totalGl: string;
  reconciled: boolean;
}

@Injectable()
export class AccountingAdvanceService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repository: AccountingPostingRepository
  ) {}

  /* ------------------------------ policy administration ------------------------------ */

  async setPolicy(
    actor: AccountingActor,
    bookId: string,
    input: { customerAdvanceAccountId: string; supplierAdvanceAccountId: string }
  ): Promise<PolicyRow> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const book = await this.repository.findBook(h, a.tenantId, bookId);
      if (!book) {
        throw postingError(ACCOUNTING_POSTING_ERROR.BOOK_NOT_FOUND, 'That book does not exist.', {
          bookId,
        });
      }
      const refs = await this.repository.findAccountReferences(h, a.tenantId, [
        input.customerAdvanceAccountId,
        input.supplierAdvanceAccountId,
      ]);
      for (const accountIdentityId of [
        input.customerAdvanceAccountId,
        input.supplierAdvanceAccountId,
      ]) {
        const ref = refs.find(
          (candidate) =>
            candidate.accountIdentityId === accountIdentityId &&
            candidate.chartVersionId === book.chartVersionId
        );
        if (!ref || !ref.isPostingCapable) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.PARTY_CONTROL_ACCOUNT_INVALID,
            'The advance-classification account does not resolve as a posting-capable account of this book’s pinned chart.',
            { accountIdentityId }
          );
        }
      }
      const tx = unwrapAccountingTransaction(h);
      const [{ max }] = await tx.$queryRaw<{ max: number | null }[]>`
        SELECT MAX("version") AS max FROM "accounting_advance_classification_policy"
        WHERE "tenant_id" = ${a.tenantId} AND "book_id" = ${bookId}::uuid`;
      const rows = await tx.$queryRaw<PolicyRow[]>`
        INSERT INTO "accounting_advance_classification_policy"
          ("tenant_id", "book_id", "version", "customer_advance_account_id",
           "supplier_advance_account_id", "created_by")
        VALUES (${a.tenantId}, ${bookId}::uuid, ${(max ?? 0) + 1},
                ${input.customerAdvanceAccountId}::uuid, ${input.supplierAdvanceAccountId}::uuid,
                ${a.userId})
        RETURNING "id", "version", "customer_advance_account_id" AS "customerAdvanceAccountId",
                  "supplier_advance_account_id" AS "supplierAdvanceAccountId",
                  "created_by" AS "createdBy", "created_at" AS "createdAt"`;
      return rows[0];
    });
  }

  async getPolicy(actor: AccountingActor, bookId: string): Promise<PolicyRow | null> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(
      async (h) =>
        (await this.latestPolicy(unwrapAccountingTransaction(h), a.tenantId, bookId))[0] ?? null
    );
  }

  private latestPolicy(
    tx: ReturnType<typeof unwrapAccountingTransaction>,
    tenantId: string,
    bookId: string
  ): Promise<PolicyRow[]> {
    return tx.$queryRaw<PolicyRow[]>`
      SELECT "id", "version", "customer_advance_account_id" AS "customerAdvanceAccountId",
             "supplier_advance_account_id" AS "supplierAdvanceAccountId",
             "created_by" AS "createdBy", "created_at" AS "createdAt"
      FROM "accounting_advance_classification_policy"
      WHERE "tenant_id" = ${tenantId} AND "book_id" = ${bookId}::uuid
      ORDER BY "version" DESC LIMIT 1`;
  }

  /* ------------------------------- the classified report ------------------------------- */

  async report(
    actor: AccountingActor,
    bookId: string
  ): Promise<{
    bookId: string;
    policy: PolicyRow;
    customers: AdvanceSideReport;
    suppliers: AdvanceSideReport;
  }> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const policy = (
        await this.latestPolicy(unwrapAccountingTransaction(h), a.tenantId, bookId)
      )[0];
      if (!policy) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.REQUIRES_CONFIGURATION,
          'Advance classification requires a configured account policy for this book.',
          { bookId, missing: 'advance_classification_policy' }
        );
      }
      const tx = unwrapAccountingTransaction(h);
      const customers = await this.side(
        tx,
        a.tenantId,
        bookId,
        policy.customerAdvanceAccountId,
        'CUSTOMER_ADVANCE_LIABILITY'
      );
      const suppliers = await this.side(
        tx,
        a.tenantId,
        bookId,
        policy.supplierAdvanceAccountId,
        'SUPPLIER_ADVANCE_ASSET'
      );
      return { bookId, policy, customers, suppliers };
    });
  }

  /**
   * One classified side, with the GL comparison. The party set comes from
   * `accounting_party`; the aggregates are the same posted documents, posted money and
   * posted allocations the subledgers derive — nothing is read from a stored balance.
   */
  private async side(
    tx: ReturnType<typeof unwrapAccountingTransaction>,
    tenantId: string,
    bookId: string,
    mappedAccountIdentityId: string,
    classification: AdvanceSideReport['classification']
  ): Promise<AdvanceSideReport> {
    const isCustomer = classification === 'CUSTOMER_ADVANCE_LIABILITY';
    const docTable = isCustomer ? 'accounting_ar_invoice' : 'accounting_ap_invoice';
    const moneyTable = isCustomer ? 'accounting_ar_receipt' : 'accounting_ap_payment';
    const allocTable = isCustomer ? 'accounting_ar_allocation' : 'accounting_ap_allocation';
    const moneyKey = isCustomer ? 'receipt_id' : 'payment_id';
    const kind = isCustomer ? 'CUSTOMER' : 'SUPPLIER';
    const docStatuses = ['POSTED', 'PARTIALLY_PAID', 'PAID'];

    const rows = await tx.$queryRawUnsafe<
      {
        party_id: string;
        party_name: string;
        control_account: string;
        doc_total: Prisma.Decimal;
        alloc_total: Prisma.Decimal;
        money_total: Prisma.Decimal;
        gl_debit: Prisma.Decimal;
        gl_credit: Prisma.Decimal;
      }[]
    >(
      `
      WITH alloc_posted AS (
        SELECT al."invoice_id" AS invoice_id, al."${moneyKey}" AS money_id, al."amount" AS amount
        FROM "${allocTable}" al
        JOIN "${moneyTable}" m ON m."id" = al."${moneyKey}"
        WHERE m."status" = 'POSTED'
      )
      SELECT p."id" AS party_id, p."name" AS party_name,
             p."control_account_identity_id"::text AS control_account,
             COALESCE(d.doc_total, 0) AS doc_total,
             COALESCE(da.alloc_total, 0) AS alloc_total,
             COALESCE(m.money_total, 0) AS money_total,
             COALESCE(g.gl_debit, 0) AS gl_debit,
             COALESCE(g.gl_credit, 0) AS gl_credit
      FROM "accounting_party" p
      LEFT JOIN (
        SELECT "party_id", SUM("total_amount") AS doc_total
        FROM "${docTable}"
        WHERE "tenant_id" = $1 AND "book_id" = $2::uuid AND "status"::text = ANY($3)
        GROUP BY "party_id"
      ) d ON d."party_id" = p."id"
      LEFT JOIN (
        SELECT d2."party_id", SUM(ap."amount") AS alloc_total
        FROM alloc_posted ap
        JOIN "${docTable}" d2 ON d2."id" = ap."invoice_id"
        WHERE d2."tenant_id" = $1 AND d2."book_id" = $2::uuid
        GROUP BY d2."party_id"
      ) da ON da."party_id" = p."id"
      LEFT JOIN (
        SELECT "party_id", SUM("amount") AS money_total
        FROM "${moneyTable}"
        WHERE "tenant_id" = $1 AND "book_id" = $2::uuid AND "status"::text = 'POSTED'
        GROUP BY "party_id"
      ) m ON m."party_id" = p."id"
      LEFT JOIN (
        SELECT l."party_ref" AS party_ref, l."account_identity_id" AS account_identity_id,
               SUM(l."debit") AS gl_debit, SUM(l."credit") AS gl_credit
        FROM "accounting_journal_line" l
        JOIN "accounting_journal_entry" e ON e."id" = l."entry_id" AND e."tenant_id" = l."tenant_id"
        WHERE l."tenant_id" = $1 AND l."book_id" = $2::uuid
          AND e."status" = 'POSTED' AND l."party_ref" IS NOT NULL
        GROUP BY l."party_ref", l."account_identity_id"
      ) g ON g."party_ref" = ('party:' || p."id"::text)
         AND g."account_identity_id" = p."control_account_identity_id"
      WHERE p."tenant_id" = $1 AND p."book_id" = $2::uuid AND p."kind"::text = $4
        AND (d.doc_total IS NOT NULL OR m.money_total IS NOT NULL)
      `,
      tenantId,
      bookId,
      docStatuses,
      kind
    );

    let totalTrade = ZERO;
    let totalAdvance = ZERO;
    let totalNet = ZERO;
    let totalGl = ZERO;
    const partyRows: AdvancePartyRow[] = rows.map((row) => {
      // trade = posted docs − allocations TO them (by posted money);
      // advance = posted money − allocations FROM it. The two allocation legs are the
      // same rows, so trade − advance = doc_total − money_total = gl control.
      const trade = row.doc_total.minus(row.alloc_total);
      const advance = row.money_total.minus(row.alloc_total);
      const net = trade.minus(advance);
      const gl = isCustomer ? row.gl_debit.minus(row.gl_credit) : row.gl_credit.minus(row.gl_debit);
      const difference = net.minus(gl);
      totalTrade = totalTrade.plus(trade);
      totalAdvance = totalAdvance.plus(advance);
      totalNet = totalNet.plus(net);
      totalGl = totalGl.plus(gl);
      return {
        partyId: row.party_id,
        partyName: row.party_name,
        controlAccountIdentityId: row.control_account,
        tradeOutstanding: dec4(trade),
        advanceBalance: dec4(advance),
        netControl: dec4(net),
        glBalance: dec4(gl),
        difference: dec4(difference),
        reconciled: difference.comparedTo(ZERO) === 0,
      };
    });
    return {
      mappedAccountIdentityId,
      classification,
      rows: partyRows,
      totalTrade: dec4(totalTrade),
      totalAdvance: dec4(totalAdvance),
      totalNet: dec4(totalNet),
      totalGl: dec4(totalGl),
      reconciled: partyRows.every((row) => row.reconciled),
    };
  }
}
