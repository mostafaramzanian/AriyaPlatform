import { Prisma } from '../../../generated/accounting-client';
import { AccountingUnitOfWork } from '../database/accounting-transaction';
import type { AccountingPostingRepository } from './accounting-posting.repository';
import { AccountingJournalService } from './accounting-journal.service';
import type { AccountingPostingWriter } from './accounting-post-writer.service';
import type { AccountingBudgetService } from './accounting-budget.service';

/**
 * STAGE 8 — THE DRAFT LIFECYCLE, and the boundary it must not cross.
 *
 * The three properties under test are the three a lifecycle service usually gets wrong: a POSTED entry has no
 * edit path (not a checked one — an absent one); the APPROVER cannot be the PREPARER (`SOD-01`, a 403); and
 * posting is a DELEGATION to the one authoritative writer, not a second implementation of it.
 */
type Repo = Record<string, jest.Mock>;

const ENTRY = {
  id: 'entry-1',
  journalId: 'register-1',
  periodId: 'period-1',
  entryNumber: 7n,
  status: 'DRAFT',
  entryType: 'MANUAL',
  businessDate: new Date('2026-01-15T00:00:00Z'),
  createdByUserId: 'preparer-1',
  updatedAt: new Date('2026-01-15T00:00:00Z'),
};

function storedLine(lineNo: number, accountIdentityId: string, debit: string, credit: string) {
  return {
    lineNo,
    bookId: 'book-1',
    periodId: 'period-1',
    accountIdentityId,
    debit: new Prisma.Decimal(debit),
    credit: new Prisma.Decimal(credit),
    currencyCode: null,
    foreignAmount: null,
    rate: null,
    partyRef: null,
    dimensions: [],
  };
}

function repositoryWith(overrides: Repo): Repo {
  const base: Repo = {
    findBook: jest.fn(async () => ({ id: 'book-1', functionalCurrencyCode: 'IRR' })),
    findJournalRegister: jest.fn(async () => ({ id: 'register-1', code: 'GENERAL' })),
    findPeriodForDate: jest.fn(async () => ({
      id: 'period-1',
      startDate: new Date('2026-01-01T00:00:00Z'),
      endDate: new Date('2026-01-31T00:00:00Z'),
      fiscalYearId: 'year-1',
    })),
    findFiscalYearLabel: jest.fn(async () => '1405'),
    allocateEntryNumber: jest.fn(async () => 7n),
    createEntry: jest.fn(async () => ENTRY),
    createEntryLines: jest.fn(async (_h: unknown, params: { lines: unknown[] }) => params.lines.length),
    lockEntry: jest.fn(async () => ENTRY),
    listEntryLines: jest.fn(async () => [
      storedLine(1, 'acc-1', '100.0000', '0'),
      storedLine(2, 'acc-2', '0', '100.0000'),
    ]),
    transitionEntryStatus: jest.fn(async () => 1),
    replaceDraftLines: jest.fn(async () => 2),
    findEntryForRead: jest.fn(async () => ENTRY),
  };
  return Object.assign(base, overrides);
}

const ACTOR = { tenantId: 'tenant-1', userId: 'preparer-1', authorizedBookIds: ['book-1'] };

function serviceWith(
  repository: Repo,
  writer: Partial<AccountingPostingWriter> = {}
): AccountingJournalService {
  const unitOfWork = { run: async (work: (handle: unknown) => unknown) => work({}) };
  return new AccountingJournalService(
    unitOfWork as unknown as AccountingUnitOfWork,
    repository as unknown as AccountingPostingRepository,
    writer as AccountingPostingWriter,
    // PHASE 8D: `post()` settles EXPENSE_POSTING lines through the budget service. This suite
    // owns the DRAFT LIFECYCLE and the delegation to the ONE writer, so the settlement
    // collaborator is stubbed here — its real behaviour is covered by the budget specs and by
    // the WP-09 HTTP harness. The caller ignores the return value, and `null` is the real
    // "account is uncontrolled / within availability" answer.
    { settleExpenseJournalLine: jest.fn(async () => null) } as unknown as AccountingBudgetService
  );
}

const draftCommand = {
  actor: ACTOR,
  bookId: 'book-1',
  journalId: 'register-1',
  businessDate: new Date('2026-01-15T00:00:00Z'),
  idempotencyKey: 'manual:draft-1',
  lines: [
    { accountIdentityId: 'acc-1', debit: '100.0000', credit: '0' },
    { accountIdentityId: 'acc-2', debit: '0', credit: '100.0000' },
  ],
};

describe('AccountingJournalService — the draft lifecycle', () => {
  it('creates a draft with an allocated number, in the period that covers its date, tenant-scoped', async () => {
    const repository = repositoryWith({});
    const view = await serviceWith(repository).createDraft(draftCommand);
    expect(view).toEqual({
      entryId: 'entry-1',
      bookId: 'book-1',
      periodId: 'period-1',
      journalId: 'register-1',
      entryNumber: '7',
      status: 'DRAFT',
      lineCount: 2,
    });
    expect(repository.allocateEntryNumber).toHaveBeenCalledWith(
      expect.anything(),
      'tenant-1',
      'book-1',
      'register-1',
      '1405'
    );
    const created = repository.createEntry.mock.calls[0][2] as {
      status: string;
      idempotencyKey: string;
    };
    expect(created.status).toBe('DRAFT');
    expect(created.idempotencyKey).toBe('manual:draft-1');
  });

  it('refuses to edit a posted entry, and refuses an edit built on a stale read (F-004)', async () => {
    const posted = repositoryWith({ lockEntry: jest.fn(async () => ({ ...ENTRY, status: 'POSTED' })) });
    await expect(
      serviceWith(posted).updateDraft({ actor: ACTOR, bookId: 'book-1', entryId: 'entry-1' })
    ).rejects.toMatchObject({ code: 'ACCOUNTING_ENTRY_NOT_EDITABLE', httpStatus: 409 });
    expect(posted.transitionEntryStatus).not.toHaveBeenCalled();
    expect(posted.replaceDraftLines).not.toHaveBeenCalled();

    const stale = repositoryWith({ transitionEntryStatus: jest.fn(async () => 0) });
    await expect(
      serviceWith(stale).updateDraft({
        actor: ACTOR,
        bookId: 'book-1',
        entryId: 'entry-1',
        expectedUpdatedAt: new Date('2026-01-14T00:00:00Z'),
      })
    ).rejects.toMatchObject({ code: 'ACCOUNTING_VERSION_CONFLICT', httpStatus: 409 });
  });

  it('refuses to submit an unbalanced draft, and refuses to let the preparer approve it (SOD-01)', async () => {
    const unbalanced = repositoryWith({
      listEntryLines: jest.fn(async () => [
        storedLine(1, 'acc-1', '100.0000', '0'),
        storedLine(2, 'acc-2', '0', '99.0000'),
      ]),
    });
    await expect(
      serviceWith(unbalanced).submit({ actor: ACTOR, bookId: 'book-1', entryId: 'entry-1' })
    ).rejects.toMatchObject({ code: 'ACCOUNTING_ENTRY_UNBALANCED', httpStatus: 422 });
    expect(unbalanced.transitionEntryStatus).not.toHaveBeenCalled();

    const submitted = repositoryWith({
      lockEntry: jest.fn(async () => ({ ...ENTRY, status: 'SUBMITTED' })),
    });
    await expect(
      serviceWith(submitted).approve({ actor: ACTOR, bookId: 'book-1', entryId: 'entry-1' })
    ).rejects.toMatchObject({ code: 'ACCOUNTING_SELF_APPROVAL_FORBIDDEN', httpStatus: 403 });
    expect(submitted.transitionEntryStatus).not.toHaveBeenCalled();
  });

  it('voids a draft with a reason, never a posted entry, and delegates posting to the ONE writer', async () => {
    const posted = repositoryWith({ lockEntry: jest.fn(async () => ({ ...ENTRY, status: 'POSTED' })) });
    await expect(
      serviceWith(posted).voidEntry({
        actor: ACTOR,
        bookId: 'book-1',
        entryId: 'entry-1',
        reason: 'typed it wrong',
      })
    ).rejects.toMatchObject({ code: 'ACCOUNTING_POSTED_IMMUTABLE', httpStatus: 409 });

    const draft = repositoryWith({});
    await expect(
      serviceWith(draft).voidEntry({ actor: ACTOR, bookId: 'book-1', entryId: 'entry-1', reason: '  ' })
    ).rejects.toMatchObject({ code: 'ACCOUNTING_REASON_REQUIRED', httpStatus: 422 });

    const post = jest.fn(async () => ({ status: 'POSTED' }));
    await serviceWith(repositoryWith({}), {
      post,
    } as unknown as Partial<AccountingPostingWriter>).post({
      actor: ACTOR,
      bookId: 'book-1',
      entryId: 'entry-1',
      idempotencyKey: 'manual:post-1',
    });
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        bookId: 'book-1',
        idempotencyKey: 'manual:post-1',
        entry: { kind: 'existing', entryId: 'entry-1', expectedUpdatedAt: undefined },
      }),
      // PHASE 8D / D8 (WP-09D): the writer now runs inside the CALLER's transaction handle, so
      // the entry and its budget settlement commit or roll back as one Accounting fact. The
      // handle here is this suite's own unit-of-work stub (`{}`) — asserted as PRESENT, not as a
      // specific value, so the delegation contract stays the assertion under test.
      expect.anything()
    );
  });
});
// @APPEND
