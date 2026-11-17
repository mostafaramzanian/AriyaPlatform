import { Permissions } from '../../../auth/rbac/constants/permissions';
import {
  AccountingBookAccessResolver,
  LEDGER_ACCESS_PERMISSIONS,
} from './accounting-book-access.resolver';
import type { AccountingUnitOfWork } from '../database/accounting-transaction';
import type { AccountingPostingRepository } from '../posting/accounting-posting.repository';
import { assertBookScope } from '../posting/accounting-posting.actor';

/**
 * WP-B — THE BOOK ACCESS RESOLVER'S OWN SUITE, INCLUDING THE CROSS-TENANT AND FORGERY CASES.
 *
 * WHAT THIS SUITE IS ALLOWED TO PROVE, AND WHAT IT CANNOT. The unit of work and the repository are fakes, so what
 * is proved here is the RESOLVER'S OWN LOGIC: which principal is admitted, what scope it produces, which refusals
 * it raises, and that the refusal is the same one the writer gives. That a real `accounting_book` row is invisible
 * to a foreign tenant is a property of the tenant-scoped query in
 * `AccountingPostingRepository.listTenantBookIds`, asserted against the real query text by the posting guards; the
 * corresponding live-database measurement is recorded in the work package's report rather than pretended here.
 *
 * THE COUNTER-CASES ARE THE POINT. A suite that only showed "an authorized user gets its books" would pass against
 * an implementation that returned EVERY book for EVERY caller, so the unauthorized, empty, foreign and forged cases
 * are asserted as REFUSALS.
 */
const TENANT = 'tenant-1';
const USER = 'user-1';
const OPERATIONS_ACTOR = {
  tenantId: TENANT,
  userId: USER,
  grantedPermissions: [Permissions.FINANCIAL_LEDGER_OPERATIONS],
};

/** The fakes, in the same recording style the writer's suite uses: spies, so the calls themselves are evidence. */
function resolverWith(tenantBookIds: readonly string[] | (() => Promise<readonly string[]>)) {
  const listTenantBookIds = jest.fn(
    typeof tenantBookIds === 'function' ? tenantBookIds : async () => tenantBookIds
  );
  const unitOfWork = {
    run: jest.fn(async (work: (handle: unknown) => Promise<unknown>) => work({})),
  } as unknown as AccountingUnitOfWork;
  const repository = { listTenantBookIds } as unknown as AccountingPostingRepository;
  return { resolver: new AccountingBookAccessResolver(unitOfWork, repository), listTenantBookIds };
}

describe('AccountingBookAccessResolver (WP-B) — the scope is derived, never supplied', () => {
  it('covers the ledger gate: `operations` and scope-only `bookscope` admit, and that is the whole allowlist', () => {
    // WP-05 STEP E: `financial.ledger.bookscope` admits SCOPE RESOLUTION ONLY — it names no write
    // capability, so every mutation still stands behind its own route-level grant. A read-only
    // principal holding it sees the book set and refuses every write exactly as before.
    expect(LEDGER_ACCESS_PERMISSIONS).toEqual([
      Permissions.FINANCIAL_LEDGER_OPERATIONS,
      Permissions.FINANCIAL_LEDGER_BOOKSCOPE,
    ]);
    // The reader-only grant must NOT be enough to build a scope, or a read permission would imply a write scope.
    expect(LEDGER_ACCESS_PERMISSIONS).not.toContain(Permissions.FINANCIAL_LEDGER_READ);
  });

  it('ADMITTED · a `bookscope`-only principal resolves the same scope — and gains no capability from it', async () => {
    // The Director remedy: bookscope admits the principal to scope resolution without conferring
    // `financial.ledger.operations`; the resolved actor is identical, and the capability question
    // remains with the route guards, not with this resolver.
    const { resolver } = resolverWith(['book-a', 'book-b']);
    const actor = await resolver.resolve({
      principal: {
        ...OPERATIONS_ACTOR,
        grantedPermissions: [Permissions.FINANCIAL_LEDGER_BOOKSCOPE],
      },
    });
    expect(actor).toEqual({
      tenantId: TENANT,
      userId: USER,
      authorizedBookIds: ['book-a', 'book-b'],
    });
  });

  it('ADMITTED · resolves the tenant’s own books, deterministically ordered', async () => {
    const { resolver, listTenantBookIds } = resolverWith(['book-b', 'book-a']);
    const actor = await resolver.resolve({ principal: OPERATIONS_ACTOR });
    expect(listTenantBookIds).toHaveBeenCalledWith(expect.anything(), TENANT);
    expect(actor).toEqual({
      tenantId: TENANT,
      userId: USER,
      authorizedBookIds: ['book-a', 'book-b'],
    });
  });

  it('ADMITTED · an authorized operation naming one of its own books passes the writer’s guard', async () => {
    const { resolver } = resolverWith(['book-a', 'book-b']);
    const actor = await resolver.resolve({
      principal: OPERATIONS_ACTOR,
      requestedBookId: 'book-b',
    });
    expect(() => assertBookScope(actor, 'book-b')).not.toThrow();
  });

  it('UNAUTHORIZED · holds no ledger permission ⇒ an EMPTY scope and NO database read', async () => {
    const { resolver, listTenantBookIds } = resolverWith(['book-a']);
    const actor = await resolver.resolve({
      principal: { ...OPERATIONS_ACTOR, grantedPermissions: [Permissions.FINANCIAL_LEDGER_READ] },
    });
    expect(actor.authorizedBookIds).toEqual([]);
    expect(listTenantBookIds).not.toHaveBeenCalled();
    // …and the empty scope is refused by the ONE existing guard, not by a second policy.
    expect(() => assertBookScope(actor, 'book-a')).toThrow(
      expect.objectContaining({ code: 'ACCOUNTING_BOOK_NOT_FOUND' })
    );
  });

  it('REVOKED · the same principal with its permission withdrawn loses the scope, and regains it when restored', async () => {
    const { resolver } = resolverWith(['book-a']);
    const before = await resolver.resolve({ principal: OPERATIONS_ACTOR });
    expect(before.authorizedBookIds).toEqual(['book-a']);

    const revoked = await resolver.resolve({
      principal: { ...OPERATIONS_ACTOR, grantedPermissions: [] },
    });
    expect(revoked.authorizedBookIds).toEqual([]);

    const restored = await resolver.resolve({ principal: OPERATIONS_ACTOR });
    expect(restored.authorizedBookIds).toEqual(['book-a']);
  });

  it('EMPTY SCOPE · a tenant with no books yields an empty scope, not a wildcard', async () => {
    const { resolver } = resolverWith([]);
    const actor = await resolver.resolve({ principal: OPERATIONS_ACTOR });
    expect(actor.authorizedBookIds).toEqual([]);
    expect(() => assertBookScope(actor, 'anything')).toThrow(
      expect.objectContaining({ code: 'ACCOUNTING_BOOK_NOT_FOUND' })
    );
  });

  it('CROSS-TENANT · another tenant’s book is not in the set, and asking for it is the same not-found', async () => {
    // The repository answers for the CALLER's tenant only, which is the boundary: a book is invisible unless it
    // belongs to the caller's tenant, so no query is ever made against another tenant's rows.
    const { resolver } = resolverWith(['tenant-1-book']);
    await expect(
      resolver.resolve({ principal: OPERATIONS_ACTOR, requestedBookId: 'tenant-2-book' })
    ).rejects.toMatchObject({ code: 'ACCOUNTING_BOOK_NOT_FOUND', httpStatus: 404 });
  });

  it('FORGED · a client-supplied book id cannot expand the scope, and is refused with no oracle', async () => {
    const { resolver } = resolverWith(['book-a']);
    await expect(
      resolver.resolve({ principal: OPERATIONS_ACTOR, requestedBookId: 'forged-book' })
    ).rejects.toMatchObject({ code: 'ACCOUNTING_BOOK_NOT_FOUND', httpStatus: 404 });

    // The refusal for a FORGED book and for a caller with no ledger permission are the SAME code and status, and
    // `details` carries only the id the caller already sent — so a prober learns nothing new.
    const unauthorized = resolverWith(['book-a']);
    await expect(
      unauthorized.resolver.resolve({
        principal: { ...OPERATIONS_ACTOR, grantedPermissions: [] },
        requestedBookId: 'forged-book',
      })
    ).rejects.toMatchObject({ code: 'ACCOUNTING_BOOK_NOT_FOUND', httpStatus: 404 });
  });

  it('STALE/CONCURRENT · every resolution re-reads the tenant’s books, so a change between operations is honoured', async () => {
    let books: readonly string[] = ['book-a'];
    const { resolver } = resolverWith(async () => books);
    expect((await resolver.resolve({ principal: OPERATIONS_ACTOR })).authorizedBookIds).toEqual([
      'book-a',
    ]);

    // A book added (or removed) between two operations changes the NEXT scope: the scope is never cached in the
    // resolver, so an actor resolved before a change cannot carry the old set into a later protected operation.
    books = ['book-a', 'book-b'];
    expect((await resolver.resolve({ principal: OPERATIONS_ACTOR })).authorizedBookIds).toEqual([
      'book-a',
      'book-b',
    ]);
  });

  it('NO TENANT · refuses with the authorization code, before any connection is taken', async () => {
    const { resolver, listTenantBookIds } = resolverWith(['book-a']);
    await expect(
      resolver.resolve({
        principal: {
          tenantId: '',
          userId: USER,
          grantedPermissions: [Permissions.FINANCIAL_LEDGER_OPERATIONS],
        },
      })
    ).rejects.toMatchObject({ code: 'ACCOUNTING_TENANT_REQUIRED', httpStatus: 403 });
    await expect(resolver.resolve({} as never)).rejects.toMatchObject({
      code: 'ACCOUNTING_TENANT_REQUIRED',
    });
    expect(listTenantBookIds).not.toHaveBeenCalled();
  });

  it('POSTING THROUGH BOTH SCOPE OUTCOMES · the writer accepts the resolved book and refuses any other', async () => {
    // This is the integration the resolver exists for: the actor it produces is the actor the WRITER consumes, and
    // the writer's decision follows the scope exactly — accepted for a resolved book, refused for any other.
    const { resolver } = resolverWith(['book-a']);
    const actor = await resolver.resolve({ principal: OPERATIONS_ACTOR });
    expect(() => assertBookScope(actor, 'book-a')).not.toThrow();
    expect(() => assertBookScope(actor, 'book-z')).toThrow(
      expect.objectContaining({ code: 'ACCOUNTING_BOOK_NOT_FOUND', details: { bookId: 'book-z' } })
    );
  });
});
