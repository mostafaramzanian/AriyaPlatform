/**
 * WP-05 STEP B — PARTY: the customer/supplier financial identity (`FL-024`, `03` A8).
 *
 * INVARIANTS ENFORCED HERE, NEVER DELEGATED TO A CALLER:
 *   * `INV-26` — the control account must resolve in the book's PINNED chart version and
 *     be posting-capable. Checked at write time against the durable projection; a party
 *     pointing outside its book's chart is refused, never guessed (`C7`).
 *   * `INV-27` — a party's balance is the sum of its control-account lines. This file
 *     writes no balance column because the schema has none.
 *   * The external link `(source_type, source_id)` is OPAQUE and OPTIONAL (`AC-INT-11`):
 *     stored verbatim, never dereferenced, never joined.
 *   * `partyRef` on ledger lines is the deterministic opaque string `party:<partyId>`.
 */
import { Injectable } from '@nestjs/common';
import {
  AccountingTransactionHandle,
  AccountingUnitOfWork,
} from '../database/accounting-transaction';
import { AccountingPostingRepository } from './accounting-posting.repository';
import { AccountingApRepository, PartyRow } from './accounting-ap.repository';
import { ACCOUNTING_POSTING_ERROR, postingError } from './accounting-posting.errors';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import type { AccountingActor } from './accounting-posting.types';

/** The opaque ledger reference every AP posting writes on the control-account line. */
export const partyRefOf = (partyId: string): string => `party:${partyId}`;

export interface PartyWriteInput {
  readonly kind: 'CUSTOMER' | 'SUPPLIER' | 'OTHER';
  readonly name: string;
  readonly sourceType?: string | null;
  readonly sourceId?: string | null;
  readonly controlAccountIdentityId: string;
  readonly currencyCode?: string | null;
  readonly paymentTerms?: string | null;
  readonly creditLimit?: string | null;
}

@Injectable()
export class AccountingPartyService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repository: AccountingPostingRepository,
    private readonly apRepository: AccountingApRepository
  ) {}

  async create(actor: AccountingActor, bookId: string, input: PartyWriteInput): Promise<string> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      await this.assertControlAccount(h, a.tenantId, bookId, input.controlAccountIdentityId);
      try {
        return await this.apRepository.createParty(h, a.tenantId, {
          tenantId: a.tenantId,
          bookId,
          kind: input.kind,
          name: input.name,
          status: 'ACTIVE',
          sourceType: input.sourceType ?? null,
          sourceId: input.sourceId ?? null,
          controlAccountIdentityId: input.controlAccountIdentityId,
          currencyCode: input.currencyCode ?? null,
          paymentTerms: input.paymentTerms ?? null,
          creditLimit: input.creditLimit ?? null,
        });
      } catch (error) {
        if ((error as { code?: string }).code === 'P2002') {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.AP_INVOICE_DUPLICATE,
            'A party with this name — or this external reference — already exists in this book.',
            {}
          );
        }
        throw error;
      }
    });
  }

  async get(actor: AccountingActor, bookId: string, partyId: string): Promise<PartyRow> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const party = await this.apRepository.findParty(h, a.tenantId, bookId, partyId);
      if (!party) {
        throw postingError(ACCOUNTING_POSTING_ERROR.PARTY_NOT_FOUND, 'That party does not exist.', {
          partyId,
        });
      }
      return party;
    });
  }

  async list(
    actor: AccountingActor,
    bookId: string,
    kind?: 'CUSTOMER' | 'SUPPLIER' | 'OTHER'
  ): Promise<readonly PartyRow[]> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run((h) => this.apRepository.listParties(h, a.tenantId, bookId, kind));
  }

  /** `ACTIVE → INACTIVE` only; a referenced party is never deleted (`03` A8 lifecycle). */
  async deactivate(actor: AccountingActor, bookId: string, partyId: string): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const party = await this.apRepository.findParty(h, a.tenantId, bookId, partyId);
      if (!party) {
        throw postingError(ACCOUNTING_POSTING_ERROR.PARTY_NOT_FOUND, 'That party does not exist.', {
          partyId,
        });
      }
      await this.apRepository.transitionPartyStatus(h, a.tenantId, partyId, 'INACTIVE');
    });
  }

  /**
   * `INV-26` — the control account resolves in the book's pinned chart AND is posting-capable.
   * The projection is the authority: an account this database cannot resolve is refused.
   */
  private async assertControlAccount(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    accountIdentityId: string
  ): Promise<void> {
    const book = await this.repository.findBook(h, tenantId, bookId);
    if (!book) {
      throw postingError(ACCOUNTING_POSTING_ERROR.BOOK_NOT_FOUND, 'That book does not exist.', {
        bookId,
      });
    }
    const refs = await this.repository.findAccountReferences(h, tenantId, [accountIdentityId]);
    const ref = refs.find(
      (candidate) =>
        candidate.accountIdentityId === accountIdentityId &&
        candidate.chartVersionId === book.chartVersionId
    );
    if (!ref || !ref.isPostingCapable) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.PARTY_CONTROL_ACCOUNT_INVALID,
        'The control account does not resolve as a posting-capable account of this book’s pinned chart.',
        { accountIdentityId }
      );
    }
  }
}
