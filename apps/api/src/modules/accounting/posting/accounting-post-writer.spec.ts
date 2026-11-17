import { Prisma } from '../../../generated/accounting-client';
import { AccountingPostingWriter } from './accounting-post-writer.service';
import { AccountingReferenceRuleRegistry } from './accounting-reference-rules';
import type { AccountingPostingRepository } from './accounting-posting.repository';
import type { PostingCommand } from './accounting-posting.types';
import type { FinancialReferenceSnapshot } from '../../../bridges/financial-reference/financial-reference.contract';

/**
 * STAGE 8 — THE AUTHORITATIVE WRITER, and the pipeline it must execute IN ORDER.
 *
 * WHAT THIS SUITE PROVES WITHOUT A DATABASE: that the period row is LOCKED and its committed status re-asserted
 * BEFORE anything is written (so a pre-read cannot be mistaken for the gate); that a refusal writes NOTHING
 * (balance, references, currency, scope); that a replayed idempotency key returns the FIRST outcome and creates
 * no second entry and no document number; that a key reused by a different command is refused; that the
 * projection is incremented in the same unit of work as the transition; and that the writer never reaches for a
 * mutator on a posted row.
 *
 * WHAT IT CANNOT PROVE, stated so the boundary is visible: that PostgreSQL serialises the lock, that `U-09`
 * refuses the duplicate insert, and that a rollback leaves nothing behind are facts of the database. They are
 * measured in the real-PostgreSQL suite that runs only under an explicit authorization flag (`AC-GL-13`).
 *
 * THE FAKE IS A RECORDING REPOSITORY, not a Prisma client: the writer's only database access is through
 * `AccountingPostingRepository`, so a repository whose methods are spies exercises the REAL pipeline — the
 * ordering, the refusals, the idempotency branches and the post-conditions — and nothing about it is stubbed out.
 */
const BOOK = {
  id: 'book-1',
  status: 'ACTIVE',
  legalEntityId: 'entity-1',
  chartVersionId: 'chart-1',
  functionalCurrencyCode: 'IRR',
  roundingPolicy: 'LINE',
  roundingDifferenceAccountId: 'residual-account-1',
};
const PERIOD = {
  id: 'period-1',
  status: 'OPEN',
  startDate: new Date('2026-01-01T00:00:00Z'),
  endDate: new Date('2026-01-31T00:00:00Z'),
  fiscalYearId: 'year-1',
};
const ENTRY = {
  id: 'entry-1',
  journalId: 'register-1',
  periodId: 'period-1',
  entryNumber: 7n,
  status: 'DRAFT',
  entryType: 'MANUAL',
  businessDate: new Date('2026-01-15T00:00:00Z'),
  createdByUserId: 'user-1',
  updatedAt: new Date('2026-01-15T00:00:00Z'),
};

it('retains the registered reference-rule provider as its runtime injection token', () => {
  expect(Reflect.getMetadata('design:paramtypes', AccountingPostingWriter)[2]).toBe(
    AccountingReferenceRuleRegistry
  );
});

type Repo = Record<string, jest.Mock>;

function makeRepository(calls: string[], overrides: Repo = {}): Repo {
  const base: Repo = {
    findBook: jest.fn(async () => BOOK),
    findLegalEntityStatus: jest.fn(async () => 'ACTIVE'),
    findJournalRegister: jest.fn(async () => ({ id: 'register-1', code: 'GENERAL' })),
    findPeriodForDate: jest.fn(async () => PERIOD),
    lockPeriod: jest.fn(async () => {
      calls.push('lockPeriod');
      return PERIOD;
    }),
    findFiscalYearLabel: jest.fn(async () => '1405'),
    findAccountReferences: jest.fn(
      async (_handle: unknown, _tenant: string, ids: readonly string[]) =>
        ids.map((id) => ({
          accountIdentityId: id,
          chartVersionId: 'chart-1',
          isPostingCapable: true,
          normalBalance: 'DEBIT',
        }))
    ),
    findDimensionReferences: jest.fn(async () => []),
    findCurrency: jest.fn(async (_h: unknown, _t: string, code: string) => ({
      isoCode: code,
      exponent: 0,
      isActive: true,
    })),
    findRate: jest.fn(async () => null),
    listEntryLines: jest.fn(async () => []),
    findEntryMeta: jest.fn(async () => ENTRY),
    lockEntry: jest.fn(async () => {
      calls.push('lockEntry');
      return ENTRY;
    }),
    findEntryForRead: jest.fn(async () => ({ ...ENTRY, status: 'POSTED' })),
    findPostingResult: jest.fn(async () => null),
    /**
     * S8-DEF-2 — the claim is CONFLICT-SAFE, and the fake models that exact contract: a row when the key was
     * free, `null` when the key already owns a result. It NEVER throws a unique violation, because the corrected
     * statement cannot raise one — a `P2002` is precisely what used to abort the transaction.
     */
    claimPostingResult: jest.fn(async (_h: unknown, _t: string, data: Record<string, unknown>) => {
      calls.push('claimPostingResult');
      return {
        id: 'result-1',
        status: 'PENDING',
        entryId: null,
        errorCode: null,
        attempts: 1,
        sourceContext: (data.sourceContext as string | null) ?? null,
        sourceDocumentId: null,
      };
    }),
    /** S8-DEF-1 — the AUTHORITATIVE provenance of the entry a correction is built from. */
    findEntryProvenance: jest.fn(async () => ({
      sourceContext: 'financial',
      sourceType: 'CHECK_ISSUANCE',
      sourceId: 'doc-1',
      sourceState: 'ISSUED',
      ruleVersion: 'v1',
    })),
    createEntry: jest.fn(async () => {
      calls.push('createEntry');
      return ENTRY;
    }),
    createEntryLines: jest.fn(async (_h: unknown, params: { lines: unknown[] }) => {
      calls.push('createEntryLines');
      return params.lines.length;
    }),
    allocateEntryNumber: jest.fn(async () => {
      calls.push('allocateEntryNumber');
      return 7n;
    }),
    createOutboxRow: jest.fn(async (_h: unknown, _t: string, data: Record<string, unknown>) => {
      calls.push('createOutboxRow');
      calls.push(`payload:${Object.keys((data.payload as Record<string, unknown>) ?? {}).join(',')}`);
    }),
    transitionEntryStatus: jest.fn(async () => {
      calls.push('transitionEntryStatus');
      return 1;
    }),
    acceptPostingResult: jest.fn(async () => 1),
    applyProjectionIncrements: jest.fn(async () => {
      calls.push('applyProjectionIncrements');
      return 1;
    }),
    markEntryReversed: jest.fn(async () => 1),
    createReversalLink: jest.fn(async () => undefined),
    createAdjustmentLink: jest.fn(async () => undefined),
    /**
     * WP-C: the PERSISTED approval the gate READS. It is in the base mock so every adjustment case in this suite
     * clears the gate on a valid row unless the case overrides it with the defect it is measuring.
     */
    findApprovalById: jest.fn(async () => approvalRow()),
    /**
     * WP-C: the approval surface's OWN writer, kept in the fake as a TRAP. The posting path must never call it — a
     * writer that records the consent it is about to honour authenticates nothing — so the cases below assert
     * `not.toHaveBeenCalled()`, and `accounting-posting.guards.spec.ts` asserts the same absence in the source text.
     */
    createApproval: jest.fn(async () => 'approval-1'),
    countAdjustments: jest.fn(async () => 0),
    replaceDraftLines: jest.fn(async () => 0),
    findBookByRef: jest.fn(async () => BOOK),
    findPeriodById: jest.fn(async () => ({ id: 'period-1' })),
    listBookPeriodIds: jest.fn(async () => ['period-1']),
    listPostedLinesInPeriod: jest.fn(async () => []),
    listProjectionRowsInPeriod: jest.fn(async () => []),
    listNonTerminalResults: jest.fn(async () => []),
  };
  return Object.assign(base, overrides) as Repo;
}
const unitOfWork = { run: async (work: (handle: unknown) => unknown) => work({}) };

const ACTOR = { tenantId: 'tenant-1', userId: 'user-1', authorizedBookIds: ['book-1'] };

/**
 * WP-C — a PERSISTED, APPROVED maker-checker row about `entry-1`: prepared by the posting actor, decided by
 * `user-9`.
 *
 * Expressed RELATIVE TO NOW, because the gate refuses a `decided_at` in the FUTURE and a hard-coded calendar date
 * would be a test that misreports the gate it measures. `decidedAt` is a minute old — nothing about the gate depends
 * on how old it is, since the seven-day freshness window was REMOVED, but a past instant is what a decided approval
 * actually has.
 */
type ApprovalRowFixture = {
  id: string;
  subjectType: string;
  subjectId: string;
  decision: string;
  preparedByUserId: string;
  approverUserId: string;
  decidedAt: Date;
};

const approvalRow = (overrides: Partial<ApprovalRowFixture> = {}): ApprovalRowFixture => ({
  id: 'approval-1',
  subjectType: 'ADJUSTMENT',
  subjectId: 'entry-1',
  decision: 'APPROVED',
  preparedByUserId: ACTOR.userId,
  approverUserId: 'user-9',
  decidedAt: new Date(Date.now() - 60_000),
  ...overrides,
});

function newEntryCommand(overrides: Partial<PostingCommand> = {}): PostingCommand {
  return {
    actor: ACTOR,
    bookId: 'book-1',
    businessDate: new Date('2026-01-15T00:00:00Z'),
    idempotencyKey: 'financial:CHECK:doc-1:ISSUED',
    entry: {
      kind: 'new',
      journalId: 'register-1',
      entryType: 'SYSTEM',
      createdByUserId: 'user-1',
      sourceContext: 'financial',
      sourceType: 'CHECK_ISSUANCE',
      sourceId: 'doc-1',
      sourceState: 'ISSUED',
      /** `INV-L7`'s FIFTH field: the database CHECK requires it for every non-`MANUAL` entry (S8-DEF-1). */
      ruleVersion: 'v1',
    },
    lines: [
      { accountIdentityId: 'acc-1', debit: '100.0000', credit: '0' },
      { accountIdentityId: 'acc-2', debit: '0', credit: '100.0000' },
    ],
    ...overrides,
  };
}

function writerWith(repository: Repo): AccountingPostingWriter {
  return new AccountingPostingWriter(
    unitOfWork as never,
    repository as unknown as AccountingPostingRepository
  );
}

async function codeOfFailure(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return 'NO_ERROR';
  } catch (error) {
    return (error as { code?: string }).code ?? 'NO_CODE';
  }
}

describe('AccountingPostingWriter — the pipeline, its order and its refusals', () => {
  it('posts a new entry strictly in pipeline order, and its audit payload carries no amount (CD-19)', async () => {
    const calls: string[] = [];
    const repository = makeRepository(calls);
    const outcome = await writerWith(repository).post(newEntryCommand());

    expect(calls.filter((call) => !call.startsWith('payload:'))).toEqual([
      'lockPeriod',
      'claimPostingResult',
      'allocateEntryNumber',
      'createEntry',
      'createEntryLines',
      'createOutboxRow',
      'transitionEntryStatus',
      'applyProjectionIncrements',
    ]);
    const payload = calls.find((call) => call.startsWith('payload:')) ?? '';
    expect(payload).not.toMatch(/amount|debit|credit|total|balance/i);
    expect(outcome).toEqual({
      entryId: 'entry-1',
      bookId: 'book-1',
      periodId: 'period-1',
      journalId: 'register-1',
      entryNumber: '7',
      entryType: 'MANUAL',
      status: 'POSTED',
      idempotencyKey: 'financial:CHECK:doc-1:ISSUED',
      replayed: false,
      lineCount: 2,
      projectedKeys: 2,
    });
    const lineParams = repository.createEntryLines.mock.calls[0][1] as {
      bookId: string;
      periodId: string;
      entryId: string;
    };
    expect(lineParams.bookId).toBe('book-1');
    expect(lineParams.periodId).toBe('period-1');
    expect(lineParams.entryId).toBe('entry-1');
  });

  it('asserts tenant and book scope BEFORE opening a transaction, and never touches the database when it refuses', async () => {
    const calls: string[] = [];
    const repository = makeRepository(calls);
    const writer = writerWith(repository);

    expect(
      await codeOfFailure(() =>
        writer.post(newEntryCommand({ actor: { ...ACTOR, authorizedBookIds: [] } }))
      )
    ).toBe('ACCOUNTING_BOOK_NOT_FOUND');
    expect(
      await codeOfFailure(() => writer.post(newEntryCommand({ actor: { ...ACTOR, tenantId: '' } })))
    ).toBe('ACCOUNTING_TENANT_REQUIRED');
    expect(calls).toEqual([]);
    expect(repository.createEntry).not.toHaveBeenCalled();
    expect(repository.lockPeriod).not.toHaveBeenCalled();
  });

  it('refuses a period closed at the LOCKED re-assert, even though the pre-read found an OPEN one (DR-04)', async () => {
    const calls: string[] = [];
    const repository = makeRepository(calls, {
      lockPeriod: jest.fn(async () => {
        calls.push('lockPeriod');
        return { ...PERIOD, status: 'CLOSED' };
      }),
    });
    await expect(writerWith(repository).post(newEntryCommand())).rejects.toMatchObject({
      code: 'ACCOUNTING_PERIOD_NOT_OPEN',
      httpStatus: 409,
    });
    expect(calls).toEqual(['lockPeriod']);
    expect(repository.createEntry).not.toHaveBeenCalled();
    expect(repository.claimPostingResult).not.toHaveBeenCalled();
  });

  it('refuses an unbalanced entry before any write, and never rounds the difference away', async () => {
    const calls: string[] = [];
    const repository = makeRepository(calls);
    const command = newEntryCommand({
      lines: [
        { accountIdentityId: 'acc-1', debit: '100.0000', credit: '0' },
        { accountIdentityId: 'acc-2', debit: '0', credit: '99.9999' },
      ],
    });
    await expect(writerWith(repository).post(command)).rejects.toMatchObject({
      code: 'ACCOUNTING_ENTRY_UNBALANCED',
      httpStatus: 422,
    });
    // The gate ran (step 5) and the balance refusal happened at step 11 — before ANY write.
    expect(calls).toEqual(['lockPeriod']);
    expect(repository.createEntry).not.toHaveBeenCalled();
    expect(repository.claimPostingResult).not.toHaveBeenCalled();
  });

  it('fails closed on the reference projections, the dimension levels and the currency catalogue (C7, INV-19)', async () => {
    const unresolved = makeRepository([], { findAccountReferences: jest.fn(async () => []) });
    expect(await codeOfFailure(() => writerWith(unresolved).post(newEntryCommand()))).toBe(
      'ACCOUNTING_ACCOUNT_UNRESOLVED'
    );

    const otherChart = makeRepository([], {
      findAccountReferences: jest.fn(async (_h: unknown, _t: string, ids: readonly string[]) =>
        ids.map((id) => ({
          accountIdentityId: id,
          chartVersionId: 'chart-OTHER',
          isPostingCapable: true,
          normalBalance: 'DEBIT',
        }))
      ),
    });
    expect(await codeOfFailure(() => writerWith(otherChart).post(newEntryCommand()))).toBe(
      'ACCOUNTING_ACCOUNT_UNRESOLVED'
    );

    const notPostable = makeRepository([], {
      findAccountReferences: jest.fn(async (_h: unknown, _t: string, ids: readonly string[]) =>
        ids.map((id) => ({
          accountIdentityId: id,
          chartVersionId: 'chart-1',
          isPostingCapable: false,
          normalBalance: 'DEBIT',
        }))
      ),
    });
    expect(await codeOfFailure(() => writerWith(notPostable).post(newEntryCommand()))).toBe(
      'ACCOUNTING_ACCOUNT_NOT_POSTABLE'
    );

    const unknownDimension = makeRepository([], { findDimensionReferences: jest.fn(async () => []) });
    const withDimension = newEntryCommand({
      lines: [
        {
          accountIdentityId: 'acc-1',
          debit: '100.0000',
          credit: '0',
          dimensions: [{ levelIdentityId: 'L1', valueId: 'V1', levelOrdinal: 1 }],
        },
        { accountIdentityId: 'acc-2', debit: '0', credit: '100.0000' },
      ],
    });
    expect(await codeOfFailure(() => writerWith(unknownDimension).post(withDimension))).toBe(
      'ACCOUNTING_DIMENSION_INVALID'
    );

    const unknownCurrency = makeRepository([], { findCurrency: jest.fn(async () => null) });
    expect(await codeOfFailure(() => writerWith(unknownCurrency).post(newEntryCommand()))).toBe(
      'ACCOUNTING_CURRENCY_UNKNOWN'
    );

    const foreignWithoutRateRow = makeRepository([], {
      findCurrency: jest.fn(async () => ({ isoCode: 'USD', exponent: 2, isActive: true })),
      findRate: jest.fn(async () => null),
    });
    const foreign = newEntryCommand({
      lines: [
        { accountIdentityId: 'acc-1', debit: '1.00', credit: '0', currencyCode: 'USD', rate: '52000' },
        { accountIdentityId: 'acc-2', debit: '0', credit: '1.00', currencyCode: 'USD', rate: '52000' },
      ],
    });
    expect(await codeOfFailure(() => writerWith(foreignWithoutRateRow).post(foreign))).toBe(
      'ACCOUNTING_RATE_MISSING'
    );
  });

  it('returns the FIRST outcome for a replayed key, and creates no second entry and no document number (U-09)', async () => {
    const calls: string[] = [];
    const storedLines = [
      {
        lineNo: 1,
        bookId: 'book-1',
        periodId: 'period-1',
        accountIdentityId: 'acc-1',
        debit: new Prisma.Decimal('100.0000'),
        credit: new Prisma.Decimal('0'),
        currencyCode: null,
        foreignAmount: null,
        rate: null,
        partyRef: null,
        dimensions: [],
      },
      {
        lineNo: 2,
        bookId: 'book-1',
        periodId: 'period-1',
        accountIdentityId: 'acc-2',
        debit: new Prisma.Decimal('0'),
        credit: new Prisma.Decimal('100.0000'),
        currencyCode: null,
        foreignAmount: null,
        rate: null,
        partyRef: null,
        dimensions: [],
      },
    ];
    const repository = makeRepository(calls, {
      /**
       * THE CORRECTED CLAIM, modelled exactly: `null` means "the key already owns a result". Nothing threw, so
       * the transaction is HEALTHY and the replay's reads below are ordinary reads — which is the whole point of
       * the S8-DEF-2 correction (a `P2002` used to abort the transaction and make that read fail with `25P02`).
       */
      claimPostingResult: jest.fn(async () => {
        calls.push('claimPostingResult:conflict');
        return null;
      }),
      findPostingResult: jest.fn(async () => ({
        id: 'result-1',
        status: 'ACCEPTED',
        entryId: 'entry-1',
        errorCode: null,
        attempts: 1,
        sourceContext: 'financial',
        sourceDocumentId: 'doc-1',
      })),
      findEntryForRead: jest.fn(async () => ({ ...ENTRY, status: 'POSTED', entryType: 'SYSTEM' })),
      listEntryLines: jest.fn(async () => storedLines),
    });

    const outcome = await writerWith(repository).post(newEntryCommand());
    expect(outcome.replayed).toBe(true);
    expect(outcome.entryId).toBe('entry-1');
    expect(outcome.entryNumber).toBe('7');
    expect(outcome.lineCount).toBe(2);
    expect(repository.createEntry).not.toHaveBeenCalled();
    expect(repository.allocateEntryNumber).not.toHaveBeenCalled();
    expect(repository.createEntryLines).not.toHaveBeenCalled();
    expect(repository.transitionEntryStatus).not.toHaveBeenCalled();
    expect(repository.createOutboxRow).not.toHaveBeenCalled();
    expect(repository.applyProjectionIncrements).not.toHaveBeenCalled();
    expect(repository.acceptPostingResult).not.toHaveBeenCalled();
    // The replay LOCKED the period and CLAIMED the key; every write of the posting path stayed untouched.
    expect(calls).toEqual(['lockPeriod', 'claimPostingResult:conflict']);
  });

  it('refuses a key reused by a DIFFERENT command instead of answering "accepted" (C2)', async () => {
    const differentLines = [
      {
        lineNo: 1,
        bookId: 'book-1',
        periodId: 'period-1',
        accountIdentityId: 'acc-1',
        debit: new Prisma.Decimal('999.0000'),
        credit: new Prisma.Decimal('0'),
        currencyCode: null,
        foreignAmount: null,
        rate: null,
        partyRef: null,
        dimensions: [],
      },
      {
        lineNo: 2,
        bookId: 'book-1',
        periodId: 'period-1',
        accountIdentityId: 'acc-2',
        debit: new Prisma.Decimal('0'),
        credit: new Prisma.Decimal('999.0000'),
        currencyCode: null,
        foreignAmount: null,
        rate: null,
        partyRef: null,
        dimensions: [],
      },
    ];
    const repository = makeRepository([], {
      claimPostingResult: jest.fn(async () => null),
      findPostingResult: jest.fn(async () => ({
        id: 'result-1',
        status: 'ACCEPTED',
        entryId: 'entry-1',
        errorCode: null,
        attempts: 1,
        sourceContext: 'financial',
        sourceDocumentId: 'doc-1',
      })),
      findEntryForRead: jest.fn(async () => ({ ...ENTRY, status: 'POSTED', entryType: 'SYSTEM' })),
      listEntryLines: jest.fn(async () => differentLines),
    });
    await expect(writerWith(repository).post(newEntryCommand())).rejects.toMatchObject({
      code: 'ACCOUNTING_IDEMPOTENCY_CONFLICT',
      httpStatus: 409,
    });
  });

  it('transitions only from a postable state, and reports a lost race instead of a second posting', async () => {
    const calls: string[] = [];
    const repository = makeRepository(calls);
    await writerWith(repository).post(newEntryCommand());
    const transition = repository.transitionEntryStatus.mock.calls[0][1] as {
      from: string[];
      to: string;
    };
    expect(transition.from).toEqual(['DRAFT', 'SUBMITTED', 'APPROVED']);
    expect(transition.to).toBe('POSTED');
    expect(repository.markEntryReversed).not.toHaveBeenCalled();

    const lostRace = makeRepository([], { transitionEntryStatus: jest.fn(async () => 0) });
    await expect(writerWith(lostRace).post(newEntryCommand())).rejects.toMatchObject({
      code: 'ACCOUNTING_ENTRY_ALREADY_POSTED',
      httpStatus: 409,
    });
  });

  it('mirrors a reversal line for line, marks the original REVERSED and links the two entries (INV-L3)', async () => {
    const calls: string[] = [];
    const storedLines = [
      {
        lineNo: 1,
        bookId: 'book-1',
        periodId: 'period-1',
        accountIdentityId: 'acc-1',
        debit: new Prisma.Decimal('250.0000'),
        credit: new Prisma.Decimal('0'),
        currencyCode: null,
        foreignAmount: null,
        rate: null,
        partyRef: null,
        dimensions: [],
      },
      {
        lineNo: 2,
        bookId: 'book-1',
        periodId: 'period-1',
        accountIdentityId: 'acc-2',
        debit: new Prisma.Decimal('0'),
        credit: new Prisma.Decimal('250.0000'),
        currencyCode: null,
        foreignAmount: null,
        rate: null,
        partyRef: null,
        dimensions: [],
      },
    ];
    const repository = makeRepository(calls, {
      findEntryMeta: jest.fn(async () => ({ ...ENTRY, status: 'POSTED', entryType: 'SYSTEM' })),
      lockEntry: jest.fn(async () => {
        calls.push('lockEntry');
        return { ...ENTRY, status: 'POSTED', entryType: 'SYSTEM' };
      }),
      listEntryLines: jest.fn(async () => storedLines),
    });

    const outcome = await writerWith(repository).reverse({
      actor: ACTOR,
      bookId: 'book-1',
      entryId: 'entry-1',
      businessDate: new Date('2026-01-20T00:00:00Z'),
      reason: 'wrong account used',
      idempotencyKey: 'accounting:REVERSAL:entry-1',
    });

    const mirrored = repository.createEntryLines.mock.calls[0][1] as {
      lines: { lineNo: number; debit: Prisma.Decimal; credit: Prisma.Decimal }[];
      periodId: string;
    };
    expect(
      mirrored.lines.map((line) => [line.lineNo, line.debit.toFixed(), line.credit.toFixed()])
    ).toEqual([
      [1, '0', '250'],
      [2, '250', '0'],
    ]);
    expect(mirrored.periodId).toBe('period-1');
    const created = repository.createEntry.mock.calls[0][2] as {
      entryType: string;
      sourceType: string;
      createdByUserId: string;
      ruleVersion: string | null;
    };
    expect(created.entryType).toBe('REVERSAL');
    expect(created.sourceType).toBe('REVERSAL');
    expect(created.createdByUserId).toBe('user-1');
    // S8-DEF-1: the reversal carries the original's AUTHORITATIVE rule version — read from the ORIGINAL's
    // persisted provenance, not from a constant in this file.
    expect(created.ruleVersion).toBe('v1');
    expect(repository.markEntryReversed).toHaveBeenCalledWith(expect.anything(), {
      tenantId: 'tenant-1',
      bookId: 'book-1',
      entryId: 'entry-1',
    });
    const link = repository.createReversalLink.mock.calls[0][2] as {
      reversedEntryId: string;
      reason: string;
    };
    expect(link.reversedEntryId).toBe('entry-1');
    expect(link.reason).toBe('wrong account used');
    expect(outcome.status).toBe('POSTED');
  });

  it('refuses to reverse a draft, and refuses a reversal with no reason (INV-L3, ACCOUNTING_REASON_REQUIRED)', async () => {
    const draft = makeRepository([], { findEntryMeta: jest.fn(async () => ENTRY) });
    await expect(
      writerWith(draft).reverse({
        actor: ACTOR,
        bookId: 'book-1',
        entryId: 'entry-1',
        businessDate: new Date('2026-01-20T00:00:00Z'),
        reason: 'x',
        idempotencyKey: 'k-1',
      })
    ).rejects.toMatchObject({ code: 'ACCOUNTING_REVERSAL_NOT_POSTED', httpStatus: 409 });

    const posted = makeRepository([], {
      findEntryMeta: jest.fn(async () => ({ ...ENTRY, status: 'POSTED' })),
    });
    await expect(
      writerWith(posted).reverse({
        actor: ACTOR,
        bookId: 'book-1',
        entryId: 'entry-1',
        businessDate: new Date('2026-01-20T00:00:00Z'),
        reason: '   ',
        idempotencyKey: 'k-1',
      })
    ).rejects.toMatchObject({ code: 'ACCOUNTING_REASON_REQUIRED', httpStatus: 422 });
  });

  it('refuses to adjust anything that is not posted history, and requires an INDEPENDENT approval (SOD-01 / WP-C)', async () => {
    const adjustmentLines = [
      { accountIdentityId: 'acc-1', debit: '5.0000', credit: '0' },
      { accountIdentityId: 'acc-2', debit: '0', credit: '5.0000' },
    ];
    const draft = makeRepository([], { findEntryMeta: jest.fn(async () => ENTRY) });
    await expect(
      writerWith(draft).adjust({
        actor: ACTOR,
        bookId: 'book-1',
        entryId: 'entry-1',
        businessDate: new Date('2026-01-20T00:00:00Z'),
        reason: 'correction',
        idempotencyKey: 'adj-1',
        lines: adjustmentLines,
        approval: { approvalId: 'approval-1' },
      })
    ).rejects.toMatchObject({ code: 'ACCOUNTING_POSTED_IMMUTABLE', httpStatus: 409 });

    // SELF-APPROVAL. The referenced row is prepared by the posting actor and its APPROVER is that same user, so the
    // signature and the signer are one identity — refused as a typed 403 rather than left to
    // `accounting_approval_separation_of_duties_check`, which answers with a raw `23514`.
    const selfApproval = makeRepository([], {
      findEntryMeta: jest.fn(async () => ({ ...ENTRY, status: 'POSTED' })),
      lockEntry: jest.fn(async () => ({ ...ENTRY, status: 'POSTED' })),
      findApprovalById: jest.fn(async () => approvalRow({ approverUserId: ACTOR.userId })),
    });
    await expect(
      writerWith(selfApproval).adjust({
        actor: ACTOR,
        bookId: 'book-1',
        entryId: 'entry-1',
        businessDate: new Date('2026-01-20T00:00:00Z'),
        reason: 'correction',
        idempotencyKey: 'adj-1',
        lines: adjustmentLines,
        // The actor IS the adjustment's preparer (`createdByUserId`), and this row names that same user as approver.
        approval: { approvalId: 'approval-1' },
      })
    ).rejects.toMatchObject({ code: 'ACCOUNTING_SELF_APPROVAL_FORBIDDEN', httpStatus: 403 });

    const approved = makeRepository([], {
      findEntryMeta: jest.fn(async () => ({ ...ENTRY, status: 'POSTED' })),
      lockEntry: jest.fn(async () => ({ ...ENTRY, status: 'POSTED' })),
    });
    const outcome = await writerWith(approved).adjust({
      actor: ACTOR,
      bookId: 'book-1',
      entryId: 'entry-1',
      businessDate: new Date('2026-01-20T00:00:00Z'),
      reason: 'correction',
      idempotencyKey: 'adj-2',
      lines: adjustmentLines,
      approval: { approvalId: 'approval-1' },
    });
    const created = approved.createEntry.mock.calls[0][2] as { entryType: string; sourceType: string };
    expect(created.entryType).toBe('ADJUSTMENT');
    expect(created.sourceType).toBe('ADJUSTMENT');
    // WP-C: the gate READ the persisted row — tenant-scoped, by id — and this writer wrote NO approval of its own.
    expect(approved.findApprovalById).toHaveBeenCalledWith({}, ACTOR.tenantId, 'approval-1');
    expect(approved.createApproval).not.toHaveBeenCalled();
    const link = approved.createAdjustmentLink.mock.calls[0][2] as {
      subjectEntryId: string;
      seq: number;
      approvalId: string | null;
    };
    expect(link.subjectEntryId).toBe('entry-1');
    expect(link.seq).toBe(1);
    // `approval_id` is the ID OF THE ROW THE GATE VALIDATED, so the ledger's maker-checker reference points at
    // somebody else's authenticated decision rather than at a projection of the request body.
    expect(link.approvalId).toBe('approval-1');
    expect(outcome.status).toBe('POSTED');
  });
});

/**
 * WP-C — THE MAKER-CHECKER GATE'S OWN REGRESSION SUITE (`SOD-01`).
 *
 * THE DEFECT THIS SUITE EXISTS FOR IS NOT MERELY "THE APPROVAL WAS MISSING". The pre-WP-C writer made `approval`
 * optional and let `approval_id` persist as `NULL`. The revision that followed made it mandatory — but took WHO
 * APPROVED and WHEN from the REQUEST BODY, INSERTED that pair as the `accounting_approval` row, and then honoured the
 * row it had just written from the same caller-supplied input. An approver identity a caller can type is not an
 * approver identity, and a signature that attests to itself is not separation of duties.
 *
 * So the gate now reads a PERSISTED row by REFERENCE and establishes five facts against it, each with its own refusal
 * so a regression tells an operator WHICH fact was missing:
 *
 *   1. the reference resolves, in this tenant (`ACCOUNTING_APPROVAL_REQUIRED`, 403). An unresolvable approval IS the
 *      absence of consent — answering "not found" differently would turn this endpoint into an existence oracle for
 *      other tenants' approvals;
 *   2. the row is this actor's OWN preparation (`preparedByUserId === actor.userId`), so nobody can spend somebody
 *      else's review (`APPROVAL_REQUIRED`);
 *   3. the row is an APPROVING decision about THIS subject entry (`APPROVAL_REQUIRED`) — a rejection, or another
 *      subject's consent, authorises nothing here;
 *   4. the approver is not the poster (`ACCOUNTING_SELF_APPROVAL_FORBIDDEN`, 403);
 *   5. `decided_at` is not in the future (`ACCOUNTING_APPROVAL_DECIDED_IN_FUTURE`, 409). There is **no freshness
 *      window**: the seven-day limit the previous revision enforced was a policy no ratified owner document states,
 *      so it was removed, and the last case here asserts the REMOVAL rather than a boundary.
 *
 * EVERY CASE ASSERTS THAT NO JOURNAL ROW WAS WRITTEN and that `createApproval` was not called: the gate is the first
 * thing inside the posting transaction, so a refused adjustment allocates no entry number, takes no period lock, and
 * leaves nothing to roll back but the gate's own read.
 */
describe('WP-C — an ADJUSTMENT cannot be posted without a persisted, independently approving consent', () => {
  const POSTED_SUBJECT = () => ({
    findEntryMeta: jest.fn(async () => ({ ...ENTRY, status: 'POSTED' })),
    lockEntry: jest.fn(async () => ({ ...ENTRY, status: 'POSTED' })),
  });
  /** A posted subject whose stored approval is `overrides` — the defect each case is measuring. */
  const withApproval = (overrides: Partial<ApprovalRowFixture> = {}, repo: Repo = {}): Repo =>
    makeRepository([], {
      ...POSTED_SUBJECT(),
      findApprovalById: jest.fn(async () => approvalRow(overrides)),
      ...repo,
    });
  const LINES = [
    { accountIdentityId: 'acc-1', debit: '5.0000', credit: '0' },
    { accountIdentityId: 'acc-2', debit: '0', credit: '5.0000' },
  ];
  const base = () => ({
    actor: ACTOR,
    bookId: 'book-1',
    entryId: 'entry-1',
    businessDate: new Date('2026-01-20T00:00:00Z'),
    reason: 'correction',
    idempotencyKey: 'adj-wpc',
    lines: LINES,
  });
  /** The reference a well-formed command carries. Every refusal below must leave the ledger untouched. */
  const REF = { approvalId: 'approval-1' };

  /** The one property every refusal shares: the ledger is untouched, and no consent was recorded by this writer. */
  const expectNoWrite = (repository: Repo): void => {
    expect(repository.createEntry).not.toHaveBeenCalled();
    expect(repository.createApproval).not.toHaveBeenCalled();
    expect(repository.createAdjustmentLink).not.toHaveBeenCalled();
  };

  it('refuses an adjustment that states NO approval reference, before any write (ACCOUNTING_APPROVAL_REQUIRED)', async () => {
    const repository = makeRepository([], POSTED_SUBJECT());
    await expect(
      // `approval` is absent. The type makes this a compile error for a typed caller; this cast proves the RUNTIME
      // gate as well, because a port, a relay or an untyped caller does not go through TypeScript.
      writerWith(repository).adjust({ ...base(), approval: undefined as never })
    ).rejects.toMatchObject({ code: 'ACCOUNTING_APPROVAL_REQUIRED', httpStatus: 403 });
    expectNoWrite(repository);
    // The gate refuses the ABSENCE without consulting the database at all.
    expect(repository.findApprovalById).not.toHaveBeenCalled();
  });

  it('refuses a reference that DOES NOT RESOLVE, without distinguishing it from absence (ACCOUNTING_APPROVAL_REQUIRED)', async () => {
    // `findApprovalById` is tenant-scoped, so a `null` here is every one of: an ID that never existed, an ID from
    // another tenant, and an ID later deleted. All three are answered identically, so the response cannot be used to
    // probe for the existence of another tenant's approvals.
    const repository = withApproval({}, { findApprovalById: jest.fn(async () => null) });
    await expect(writerWith(repository).adjust({ ...base(), approval: REF })).rejects.toMatchObject({
      code: 'ACCOUNTING_APPROVAL_REQUIRED',
      httpStatus: 403,
    });
    expect(repository.findApprovalById).toHaveBeenCalledWith({}, ACTOR.tenantId, REF.approvalId);
    expectNoWrite(repository);
  });

  it('refuses a row prepared by SOMEBODY ELSE — another user\'s review is not this poster\'s to spend', async () => {
    const repository = withApproval({ preparedByUserId: 'user-7' });
    await expect(writerWith(repository).adjust({ ...base(), approval: REF })).rejects.toMatchObject({
      code: 'ACCOUNTING_APPROVAL_REQUIRED',
      httpStatus: 403,
    });
    expectNoWrite(repository);
  });

  it('refuses a REJECTED row — a refusal is not a permission slip (ACCOUNTING_APPROVAL_REQUIRED)', async () => {
    const repository = withApproval({ decision: 'REJECTED' });
    await expect(writerWith(repository).adjust({ ...base(), approval: REF })).rejects.toMatchObject({
      code: 'ACCOUNTING_APPROVAL_REQUIRED',
      httpStatus: 403,
    });
    expectNoWrite(repository);
  });

  it('refuses consent about ANOTHER SUBJECT, whether a different entry or a different subject type', async () => {
    // A different entry: an approval spends on exactly one adjustment.
    const otherEntry = withApproval({ subjectId: 'entry-2' });
    await expect(writerWith(otherEntry).adjust({ ...base(), approval: REF })).rejects.toMatchObject({
      code: 'ACCOUNTING_APPROVAL_REQUIRED',
      httpStatus: 403,
    });
    expectNoWrite(otherEntry);

    // A different subject TYPE (`ApprovalSubjectType` has five members). Consent to post a journal entry is not
    // consent to adjust one, even where the two IDs coincide.
    const otherType = withApproval({ subjectType: 'JOURNAL_ENTRY' });
    await expect(writerWith(otherType).adjust({ ...base(), approval: REF })).rejects.toMatchObject({
      code: 'ACCOUNTING_APPROVAL_REQUIRED',
      httpStatus: 403,
    });
    expectNoWrite(otherType);
  });

  it('refuses a decision dated IN THE FUTURE — a signature on work that did not exist yet', async () => {
    const repository = withApproval({ decidedAt: new Date(Date.now() + 3_600_000) });
    await expect(writerWith(repository).adjust({ ...base(), approval: REF })).rejects.toMatchObject({
      code: 'ACCOUNTING_APPROVAL_DECIDED_IN_FUTURE',
      httpStatus: 409,
    });
    expectNoWrite(repository);
  });

  it('ACCEPTS an approval of ANY age — the seven-day freshness window is GONE (`WP-C` removal evidence)', async () => {
    // The earlier revision refused a decision older than `ADJUSTMENT_APPROVAL_MAX_AGE_MS` (7 days) with
    // `ACCOUNTING_APPROVAL_STALE`. That window was a policy no ratified owner document states, so the rule, the code
    // and the constant were all removed. THIS IS THE ASSERTION THAT PINS THE REMOVAL: an approval decided FOUR
    // HUNDRED days ago is honoured, because what the rule requires is an INDEPENDENT, PERSISTED decision — an old
    // approval is still an approval, where a forged or self-signed one is not.
    const repository = withApproval({ decidedAt: new Date(Date.now() - 400 * 24 * 60 * 60 * 1000) });
    await expect(writerWith(repository).adjust({ ...base(), approval: REF })).resolves.toMatchObject({
      status: 'POSTED',
    });
    expect(repository.createApproval).not.toHaveBeenCalled();
    const link = repository.createAdjustmentLink.mock.calls[0][2] as { approvalId: string | null };
    expect(link.approvalId).toBe('approval-1');
  });

  it('does not treat an unparsable decision date as a valid approval', async () => {
    const repository = withApproval({ decidedAt: new Date('not-a-date') });
    await expect(writerWith(repository).adjust({ ...base(), approval: REF })).rejects.toMatchObject({
      code: 'ACCOUNTING_APPROVAL_DECIDED_IN_FUTURE',
      httpStatus: 409,
    });
    expectNoWrite(repository);
  });

  it('refuses SELF-APPROVAL — approver and poster are one identity (ACCOUNTING_SELF_APPROVAL_FORBIDDEN)', async () => {
    const repository = withApproval({ approverUserId: ACTOR.userId });
    await expect(writerWith(repository).adjust({ ...base(), approval: REF })).rejects.toMatchObject({
      code: 'ACCOUNTING_SELF_APPROVAL_FORBIDDEN',
      httpStatus: 403,
    });
    // The 403 is a DOMAIN separation refusal, so the caller gets a code to act on rather than the `23514` that
    // `accounting_approval_separation_of_duties_check` raises if such a pair ever reaches the table.
    expectNoWrite(repository);
  });
});
/**
 * S8-DEF-1 / S8-DEF-2 — THE REMEDIATION'S OWN REGRESSION SUITE.
 *
 * Every case here fails against the pre-remediation writer: the provenance refusals did not exist (the database
 * refused instead, with `23514`), the reversal carried no rule version, and a claim conflict was a `P2002` that
 * aborted the transaction rather than a `null` that the replay path could resolve. They are kept SEPARATE from
 * the pipeline suite above so that the corrected contract is readable as its own unit of evidence.
 */
describe('Stage 8 REMEDIATION — S8-DEF-1 five-field provenance, refused by the application first', () => {
  it('refuses incomplete provenance with a DOMAIN code before any write, and keeps the MANUAL exception (S8-DEF-1)', async () => {
    const calls: string[] = [];
    const repository = makeRepository(calls);
    const command = newEntryCommand();
    if (command.entry.kind !== 'new') throw new Error('fixture must be a new-entry command');
    const withoutRuleVersion: PostingCommand = {
      ...command,
      entry: {
        kind: 'new',
        journalId: command.entry.journalId,
        entryType: 'SYSTEM',
        createdByUserId: command.entry.createdByUserId,
        sourceContext: command.entry.sourceContext,
        sourceType: command.entry.sourceType,
        sourceId: command.entry.sourceId,
        sourceState: command.entry.sourceState,
      },
    };
    await expect(writerWith(repository).post(withoutRuleVersion)).rejects.toMatchObject({
      code: 'ACCOUNTING_PROVENANCE_MISSING',
      httpStatus: 422,
    });
    // Nothing was written: no claim, no header, no number, no lines. The refusal is ahead of EVERY write.
    expect(repository.claimPostingResult).not.toHaveBeenCalled();
    expect(repository.createEntry).not.toHaveBeenCalled();
    expect(repository.allocateEntryNumber).not.toHaveBeenCalled();
    expect(repository.createEntryLines).not.toHaveBeenCalled();
    expect(calls).toEqual(['lockPeriod']);

    // THE ONE EXCEPTION THE APPROVED CONTRACT PERMITS: a MANUAL entry may leave the provenance columns empty.
    const manual = makeRepository([]);
    const manualCommand: PostingCommand = {
      ...withoutRuleVersion,
      entry: {
        kind: 'new',
        journalId: command.entry.journalId,
        entryType: 'MANUAL',
        createdByUserId: command.entry.createdByUserId,
      },
    };
    await expect(writerWith(manual).post(manualCommand)).resolves.toMatchObject({ status: 'POSTED' });
    const manualCreated = manual.createEntry.mock.calls[0][2] as { ruleVersion: string | null };
    expect(manualCreated.ruleVersion).toBeNull();
  });
});
describe('Stage 8 REMEDIATION — S8-DEF-1 corrections carry an AUTHORITATIVE rule version', () => {
  const reversalStoredLines = [
    {
      lineNo: 1,
      bookId: 'book-1',
      periodId: 'period-1',
      accountIdentityId: 'acc-1',
      debit: new Prisma.Decimal('10.0000'),
      credit: new Prisma.Decimal('0'),
      currencyCode: null,
      foreignAmount: null,
      rate: null,
      partyRef: null,
      dimensions: [],
    },
    {
      lineNo: 2,
      bookId: 'book-1',
      periodId: 'period-1',
      accountIdentityId: 'acc-2',
      debit: new Prisma.Decimal('0'),
      credit: new Prisma.Decimal('10.0000'),
      currencyCode: null,
      foreignAmount: null,
      rate: null,
      partyRef: null,
      dimensions: [],
    },
  ];
  const posted = { ...ENTRY, status: 'POSTED', entryType: 'SYSTEM' };
  const reversalRequest = {
    actor: ACTOR,
    bookId: 'book-1',
    entryId: 'entry-1',
    businessDate: new Date('2026-01-20T00:00:00Z'),
    reason: 'wrong account used',
    idempotencyKey: 'accounting:REVERSAL:entry-1',
  };
  const nullProvenance = {
    sourceContext: null,
    sourceType: null,
    sourceId: null,
    sourceState: null,
    ruleVersion: null,
  };

  it('takes the reversal rule version from the ORIGINAL entry, and refuses when the original carries none (S8-DEF-1)', async () => {
    const inheriting = makeRepository([], {
      findEntryMeta: jest.fn(async () => posted),
      lockEntry: jest.fn(async () => posted),
      listEntryLines: jest.fn(async () => reversalStoredLines),
      findEntryProvenance: jest.fn(async () => ({
        sourceContext: 'accounting',
        sourceType: 'RULE_SET_POSTING',
        sourceId: 'entry-original',
        sourceState: 'POSTED',
        ruleVersion: 'rules-2026-q1',
      })),
    });
    await writerWith(inheriting).reverse(reversalRequest);
    const created = inheriting.createEntry.mock.calls[0][2] as { ruleVersion: string | null };
    // The ORIGINAL's persisted value, verbatim: not the application version, not a constant in this file.
    expect(created.ruleVersion).toBe('rules-2026-q1');

    // NO RECOVERABLE VERSION ⇒ REFUSE, before the claim. Inventing one would be the defect repaired by a worse
    // defect, and the `accounting_journal_entry_provenance_check` would accept the invention silently.
    const unrecoverable = makeRepository([], {
      findEntryMeta: jest.fn(async () => posted),
      lockEntry: jest.fn(async () => posted),
      listEntryLines: jest.fn(async () => reversalStoredLines),
      findEntryProvenance: jest.fn(async () => nullProvenance),
    });
    await expect(writerWith(unrecoverable).reverse(reversalRequest)).rejects.toMatchObject({
      code: 'ACCOUNTING_PROVENANCE_MISSING',
      httpStatus: 422,
    });
    expect(unrecoverable.claimPostingResult).not.toHaveBeenCalled();
    expect(unrecoverable.createEntry).not.toHaveBeenCalled();
    expect(unrecoverable.markEntryReversed).not.toHaveBeenCalled();
  });

  it('takes the adjustment rule version from the explicit command or the subject, and never invents one (S8-DEF-1)', async () => {
    const request = {
      actor: ACTOR,
      bookId: 'book-1',
      entryId: 'entry-1',
      businessDate: new Date('2026-01-20T00:00:00Z'),
      reason: 'correction',
      idempotencyKey: 'adj-1',
      lines: [
        { accountIdentityId: 'acc-1', debit: '5.0000', credit: '0' },
        { accountIdentityId: 'acc-2', debit: '0', credit: '5.0000' },
      ],
      // WP-C made an independent approval mandatory, as a REFERENCE to a persisted row (this suite is about
      // PROVENANCE, so it points at the row the base mock returns and asserts only the rule-version behaviour it owns).
      approval: { approvalId: 'approval-1' },
    };
    const subjectProvenance = {
      sourceContext: 'accounting',
      sourceType: 'RULE_SET_POSTING',
      sourceId: 'entry-original',
      sourceState: 'POSTED',
      ruleVersion: 'rules-2026-q1',
    };

    const inherited = makeRepository([], {
      findEntryMeta: jest.fn(async () => posted),
      lockEntry: jest.fn(async () => posted),
      findEntryProvenance: jest.fn(async () => subjectProvenance),
    });
    await writerWith(inherited).adjust(request);
    expect((inherited.createEntry.mock.calls[0][2] as { ruleVersion: string | null }).ruleVersion).toBe(
      'rules-2026-q1'
    );

    // An EXPLICITLY stated version is the command contract's own answer, and it wins over the subject's.
    const explicit = makeRepository([], {
      findEntryMeta: jest.fn(async () => posted),
      lockEntry: jest.fn(async () => posted),
      findEntryProvenance: jest.fn(async () => subjectProvenance),
    });
    await writerWith(explicit).adjust({ ...request, ruleVersion: 'manual-adjustment-v9' });
    expect((explicit.createEntry.mock.calls[0][2] as { ruleVersion: string | null }).ruleVersion).toBe(
      'manual-adjustment-v9'
    );

    // NEITHER source states one ⇒ refuse, before the claim.
    const unknown = makeRepository([], {
      findEntryMeta: jest.fn(async () => ({ ...posted, entryType: 'MANUAL' })),
      lockEntry: jest.fn(async () => ({ ...posted, entryType: 'MANUAL' })),
      findEntryProvenance: jest.fn(async () => nullProvenance),
    });
    await expect(writerWith(unknown).adjust(request)).rejects.toMatchObject({
      code: 'ACCOUNTING_PROVENANCE_MISSING',
      httpStatus: 422,
    });
    expect(unknown.claimPostingResult).not.toHaveBeenCalled();
    expect(unknown.createEntry).not.toHaveBeenCalled();
  });
});
describe('Stage 8 REMEDIATION — S8-DEF-2 a claim conflict is resolved, not aborted', () => {
  it('treats a claim conflict with NO posting result as an integrity failure, never as a replay (S8-DEF-2)', async () => {
    const repository = makeRepository([], {
      claimPostingResult: jest.fn(async () => null),
      findPostingResult: jest.fn(async () => null),
    });
    // Only the idempotency key's own collision may enter the replay path. A conflict of ANY OTHER kind must never
    // be answered "accepted", because that would tell a caller that a posting they never made had succeeded.
    await expect(writerWith(repository).post(newEntryCommand())).rejects.toMatchObject({
      code: 'ACCOUNTING_POSTING_INTEGRITY_FAILURE',
      httpStatus: 500,
    });
    expect(repository.createEntry).not.toHaveBeenCalled();
    expect(repository.allocateEntryNumber).not.toHaveBeenCalled();
  });
});
/**
 * WP-D — THE PUBLISHED RULE MATRIX AT THE POSTING BOUNDARY.
 *
 * This block is the UNIT half of §11's "connect the reference state to actual Posting validation". It drives the
 * REAL writer with a recording repository (the same fake the rest of this file uses) plus a rule registry holding a
 * matrix accepted from a published version, and it proves the three refusals and the absence case:
 *
 *   * a level the matrix does not permit for the account, INCLUDING an unlisted one — `DIMENSION_RULE_FORBIDDEN`;
 *   * a level the matrix marks `REQUIRED` that the line omits — `DIMENSION_REQUIRED_MISSING`;
 *   * a value the published version no longer offers — the same `DIMENSION_RULE_FORBIDDEN`;
 *   * and, when NO accepted state exists for the book's pinned chart version, exactly the behaviour this ledger had
 *     before WP-D (existence and level resolvability), because refusing on the strength of a rule set nobody
 *     published would be a different claim. `RULE_MATRIX_NOT_ACCEPTED` is what makes that absence visible.
 */
function writerWithRules(
  repository: Repo,
  registry: AccountingReferenceRuleRegistry
): AccountingPostingWriter {
  return new AccountingPostingWriter(
    unitOfWork as never,
    repository as unknown as AccountingPostingRepository,
    registry
  );
}

/** A registry holding one accepted published version: the rules and the value set ARE the matrix. */
function acceptedRules(input: {
  readonly chartVersionId?: string;
  readonly rules?: readonly {
    readonly accountIdentityId: string;
    readonly levelIdentityId: string;
    readonly requirement: 'REQUIRED' | 'OPTIONAL' | 'FORBIDDEN';
  }[];
  readonly activeValueIds?: readonly string[];
}): AccountingReferenceRuleRegistry {
  const registry = new AccountingReferenceRuleRegistry();
  registry.accept(
    ACTOR.tenantId,
    {
      chartVersionId: input.chartVersionId ?? 'chart-1',
      chartVersionNumber: 1,
      rules: input.rules ?? [],
      values: (input.activeValueIds ?? []).map((valueId) => ({
        valueId,
        levelIdentityId: 'L1',
        code: 'P-1',
        title: 'پروژه یک',
        isActive: true,
        parentValueId: null,
      })),
    } as unknown as FinancialReferenceSnapshot,
    'matrix-digest',
    new Date()
  );
  return registry;
}

/** A line carrying one dimension assignment on the account `acc-1`, with a value the projection can resolve. */
const dimensionedCommand = (valueId = 'V1') =>
  newEntryCommand({
    lines: [
      {
        accountIdentityId: 'acc-1',
        debit: '100.0000',
        credit: '0',
        dimensions: [{ levelIdentityId: 'L1', valueId, levelOrdinal: 1 }],
      },
      { accountIdentityId: 'acc-2', debit: '0', credit: '100.0000' },
    ],
  });

const resolvableDimensions: Repo = {
  findDimensionReferences: jest.fn(async (_h: unknown, _t: string, ids: readonly string[]) =>
    ids.map((id) => ({ dimensionValueId: id, levelIdentityId: 'L1', levelOrdinal: 1 }))
  ),
};

describe('WP-D — the published rule matrix is enforced when an accepted state exists', () => {
  it('posts a line whose dimension the matrix PERMITS, and the value the published version offers', async () => {
    const repository = makeRepository([], resolvableDimensions);
    const registry = acceptedRules({
      rules: [{ accountIdentityId: 'acc-1', levelIdentityId: 'L1', requirement: 'OPTIONAL' }],
      activeValueIds: ['V1'],
    });

    const outcome = await writerWithRules(repository, registry).post(dimensionedCommand());

    expect(outcome.status).toBe('POSTED');
    expect(repository.createEntryLines).toHaveBeenCalled();
  });

  it('refuses a dimension the matrix does not permit for the account, and one it marks FORBIDDEN', async () => {
    const unlisted = acceptedRules({ activeValueIds: ['V1'], rules: [] });
    expect(
      await codeOfFailure(() =>
        writerWithRules(makeRepository([], resolvableDimensions), unlisted).post(dimensionedCommand())
      )
    ).toBe('ACCOUNTING_DIMENSION_RULE_FORBIDDEN');

    const forbidden = acceptedRules({
      activeValueIds: ['V1'],
      rules: [{ accountIdentityId: 'acc-1', levelIdentityId: 'L1', requirement: 'FORBIDDEN' }],
    });
    const repository = makeRepository([], resolvableDimensions);
    expect(
      await codeOfFailure(() => writerWithRules(repository, forbidden).post(dimensionedCommand()))
    ).toBe('ACCOUNTING_DIMENSION_RULE_FORBIDDEN');
    expect(repository.createEntry).not.toHaveBeenCalled();
  });

  it('refuses a value the published version no longer offers, even where the matrix permits its level', async () => {
    const registry = acceptedRules({
      rules: [{ accountIdentityId: 'acc-1', levelIdentityId: 'L1', requirement: 'OPTIONAL' }],
      activeValueIds: ['V-DEACTIVATED-AWAY'],
    });
    const repository = makeRepository([], resolvableDimensions);
    expect(
      await codeOfFailure(() => writerWithRules(repository, registry).post(dimensionedCommand()))
    ).toBe('ACCOUNTING_DIMENSION_RULE_FORBIDDEN');
    expect(repository.createEntry).not.toHaveBeenCalled();
  });

  it('refuses a line that OMITS a dimension the matrix marks REQUIRED', async () => {
    const registry = acceptedRules({
      rules: [{ accountIdentityId: 'acc-1', levelIdentityId: 'L1', requirement: 'REQUIRED' }],
      activeValueIds: ['V1'],
    });
    const repository = makeRepository([], resolvableDimensions);
    expect(await codeOfFailure(() => writerWithRules(repository, registry).post(newEntryCommand()))).toBe(
      'ACCOUNTING_DIMENSION_REQUIRED_MISSING'
    );
    expect(repository.createEntry).not.toHaveBeenCalled();
  });

  it('applies the PRE-WP-D rules when no state was accepted for the pinned version', async () => {
    const registry = acceptedRules({
      chartVersionId: 'another-chart-version',
      rules: [{ accountIdentityId: 'acc-1', levelIdentityId: 'L1', requirement: 'FORBIDDEN' }],
    });
    const repository = makeRepository([], resolvableDimensions);
    // The book is pinned to `chart-1` and the accepted state is for another version, so the matrix is NOT applied
    // — and nothing in the outcome pretends it was.
    const outcome = await writerWithRules(repository, registry).post(dimensionedCommand());
    expect(outcome.status).toBe('POSTED');
  });

  it('refuses a projected account whose stored nature is not DEBIT or CREDIT', async () => {
    const repository = makeRepository([], {
      findAccountReferences: jest.fn(async (_h: unknown, _t: string, ids: readonly string[]) =>
        ids.map((id) => ({
          accountIdentityId: id,
          chartVersionId: 'chart-1',
          isPostingCapable: true,
          normalBalance: 'UNKNOWN',
        }))
      ),
    });
    expect(await codeOfFailure(() => writerWith(repository).post(newEntryCommand()))).toBe(
      'ACCOUNTING_ACCOUNT_NATURE_INVALID'
    );
    expect(repository.createEntry).not.toHaveBeenCalled();
  });

  it('validates the WP-E residual account through the SAME boundary (§11.10)', async () => {
    // The book posts under `LINE` and its residual account is NOT in the projection for the pinned chart version.
    // The command's own lines resolve; the residual account does not — so the posting is refused, because a residual
    // line would otherwise reach an account the reference boundary never approved.
    const repository = makeRepository([], {
      findAccountReferences: jest.fn(async (_h: unknown, _t: string, ids: readonly string[]) =>
        ids
          .filter((id) => id !== BOOK.roundingDifferenceAccountId)
          .map((id) => ({
            accountIdentityId: id,
            chartVersionId: 'chart-1',
            isPostingCapable: true,
            normalBalance: 'DEBIT',
          }))
      ),
    });
    expect(await codeOfFailure(() => writerWith(repository).post(newEntryCommand()))).toBe(
      'ACCOUNTING_ACCOUNT_UNRESOLVED'
    );
    expect(repository.createEntry).not.toHaveBeenCalled();
  });

  it('does NOT require the residual account under a NONE policy, where no residual line can exist', async () => {
    const repository = makeRepository([], {
      findBook: jest.fn(async () => ({
        ...BOOK,
        roundingPolicy: 'NONE',
        roundingDifferenceAccountId: 'not-in-the-projection',
      })),
      findAccountReferences: jest.fn(async (_h: unknown, _t: string, ids: readonly string[]) =>
        ids.map((id) => ({
          accountIdentityId: id,
          chartVersionId: 'chart-1',
          isPostingCapable: true,
          normalBalance: 'DEBIT',
        }))
      ),
    });
    const outcome = await writerWith(repository).post(newEntryCommand());
    expect(outcome.status).toBe('POSTED');
  });
});

// @APPEND
