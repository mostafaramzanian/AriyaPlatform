import { Injectable } from '@nestjs/common';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import type {
  AccountingBookPolicyDirectory,
  AccountingBookPolicyLookup,
  AccountingBookPolicyListing,
  AccountingBookPolicyPrincipal,
} from '../../../bridges/accounting-book-policy.contract';
import { AccountingUnitOfWork } from '../database/accounting-transaction';
import { AccountingPostingRepository } from '../posting/accounting-posting.repository';
import { AccountingBookAccessResolver } from './accounting-book-access.resolver';

@Injectable()
export class AccountingOwnedBookPolicyDirectory implements AccountingBookPolicyDirectory {
  constructor(
    private readonly access: AccountingBookAccessResolver,
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repository: AccountingPostingRepository
  ) {}

  async checkReferences(
    principal: AccountingBookPolicyPrincipal,
    accountingBookId: string,
    references: {
      readonly accountIdentityIds: readonly string[];
      readonly journalId: string | null;
    }
  ): ReturnType<AccountingBookPolicyDirectory['checkReferences']> {
    const resolved = await this.resolve(principal, accountingBookId, 'READ');
    if (resolved.outcome === 'REFUSED') return resolved;
    const ids = [...new Set(references.accountIdentityIds)].filter(isBookId);
    const { chartVersionId } = resolved.book;
    const [accepted, journal] = await this.unitOfWork.run(
      async (tx) =>
        [
          await this.repository.listAcceptedAccountReferences(
            tx,
            principal.tenantId,
            chartVersionId,
            ids
          ),
          references.journalId && isBookId(references.journalId)
            ? await this.repository.findJournalRegister(
                tx,
                principal.tenantId,
                accountingBookId,
                references.journalId
              )
            : null,
        ] as const
    );
    const known = new Map(
      accepted.rows.map((row) => [row.accountIdentityId, row.isPostingCapable])
    );
    return {
      outcome: 'CHECKED',
      check: {
        chartAccepted: accepted.total > 0,
        chartVersionId,
        unknownAccountIdentityIds: [...new Set(references.accountIdentityIds)].filter(
          (id) => !known.has(id)
        ),
        nonPostableAccountIdentityIds: ids.filter((id) => known.get(id) === false),
        journalBelongsToBook: references.journalId === null ? null : journal !== null,
      },
    };
  }

  async list(
    principal: AccountingBookPolicyPrincipal,
    afterBookId?: string
  ): Promise<AccountingBookPolicyListing> {
    const empty = { books: [], unavailable: [], nextBookId: null };
    if (!canUseSettings(principal, 'READ') || (afterBookId && !isBookId(afterBookId))) return empty;
    const actor = await this.access.resolve({ principal });
    if (!actor.authorizedBookIds.length) return empty;
    const rows = await this.unitOfWork.run((tx) =>
      this.repository.listEligiblePolicyBooks(
        tx,
        principal.tenantId,
        actor.authorizedBookIds,
        afterBookId
      )
    );
    const result: {
      books: AccountingBookPolicyListing['books'][number][];
      unavailable: AccountingBookPolicyListing['unavailable'][number][];
      nextBookId: string | null;
    } = { books: [], unavailable: [], nextBookId: rows.length > 100 ? rows[99].id : null };
    for (const row of rows.slice(0, 100)) {
      const identity = policyIdentity(row);
      if (identity.outcome === 'RESOLVED') result.books.push(identity.book);
      else
        result.unavailable.push({
          accountingBookId: row.id,
          code: 'ACCOUNTING_BOOK_REQUIRES_CONFIGURATION',
        });
    }
    return result;
  }

  async resolve(
    principal: AccountingBookPolicyPrincipal,
    accountingBookId: string,
    intent: 'READ' | 'MANAGE'
  ): Promise<AccountingBookPolicyLookup> {
    const refused = { outcome: 'REFUSED', code: 'ACCOUNTING_BOOK_NOT_FOUND' } as const;
    if (!isBookId(accountingBookId) || !canUseSettings(principal, intent)) {
      return refused;
    }
    const actor = await this.access.resolve({ principal });
    if (!actor.authorizedBookIds.includes(accountingBookId)) return refused;
    const book = await this.unitOfWork.run((tx) =>
      this.repository.findEligiblePolicyBook(tx, principal.tenantId, accountingBookId)
    );
    if (!book) return refused;
    return policyIdentity(book);
  }
}

function isBookId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function canUseSettings(
  principal: AccountingBookPolicyPrincipal,
  intent: 'READ' | 'MANAGE'
): boolean {
  const permissions = new Set(principal.grantedPermissions);
  return Boolean(
    principal.tenantId &&
    principal.userId &&
    ['READ', 'MANAGE'].includes(intent) &&
    (permissions.has(Permissions.FINANCIAL_SETTINGS_MANAGE) ||
      permissions.has(Permissions.FINANCIAL_ACCOUNTING_RULES_MANAGE) ||
      (intent === 'READ' && permissions.has(Permissions.FINANCIAL_SETTINGS_READ)))
  );
}

function policyIdentity(
  book: NonNullable<Awaited<ReturnType<AccountingPostingRepository['findEligiblePolicyBook']>>>
): AccountingBookPolicyLookup {
  if (!book.framework.trim() || book.framework.length > 64 || !book.legalEntity.name.trim()) {
    return { outcome: 'REFUSED', code: 'ACCOUNTING_BOOK_REQUIRES_CONFIGURATION' };
  }
  return {
    outcome: 'RESOLVED',
    book: {
      accountingBookId: book.id,
      legalEntityId: book.legalEntityId,
      legalEntityName: book.legalEntity.name,
      framework: book.framework,
      chartVersionId: book.chartVersionId,
    },
  };
}
