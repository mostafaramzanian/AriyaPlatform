/**
 * STAGE 8 — GENERAL LEDGER CORE: the posting command shapes, and the actor they are scoped by.
 *
 * WHY THESE TYPES ARE NOT THE PORT. `accounting-posting.port.ts` is the CONSUMER-facing contract
 * (`10` §E.1.1): three methods, ids and codes, no accounting ORM type, no update, no delete. What lives here
 * is the INTERNAL shape — the command the writer accepts, the lines it validates and the outcome it returns —
 * because the port's `post(request)` is a projection of a command, not a second definition of one. A file
 * that merged the two would let a port change quietly become a writer change.
 *
 * MONEY IS A STRING ON THE WIRE AND A `Prisma.Decimal` IN THE CORE (§D.6, `14` §F§7). `debit`/`credit` below
 * are therefore `string` — a decimal string — and the FIRST thing the writer does with them is parse them
 * through `accounting-decimal.ts`, which refuses a JavaScript number outright. A JSON number is refused at
 * the DTO in the (not-yet-authorized) route layer and refused again here, because "the client chose the
 * precision of an accounting amount" is not a state this core may ever enter.
 */

/**
 * WHO is acting, established SERVER-SIDE.
 *
 * `tenantId` is never a DTO field, never a query parameter and never a path segment (`11` §I.4): it is
 * resolved from the authenticated request by `resolveAccountingActor`, and the writer refuses an actor that
 * does not carry one (`ACCOUNTING_TENANT_REQUIRED`, 403).
 *
 * `authorizedBookIds` is the BOOK SCOPE, and it is explicit for a reason. The writer must not rely on a
 * controller guard or on UI filtering (`ACCOUNTING_POSTING_WRITER` §6.1 step 2); it must refuse a journal
 * whose book is outside the actor's scope at the DATA-ACCESS boundary. The production source of that set is
 * the permission/entitlement wiring the ratified catalogue describes (`financial.ledger.post` and the book
 * scope it implies) — which is NOT seeded, and therefore NOT implemented here. Until it exists, the caller
 * supplies the set explicitly and **an empty set fails closed**: a scope nobody stated is not a scope.
 */
export interface AccountingActor {
  readonly tenantId: string;
  readonly userId: string;
  readonly authorizedBookIds: readonly string[];
}

/**
 * ONE line of a posting command.
 *
 * `lineNo` is INSIDE the command because `U-10` makes line order part of the ledger's identity: line-for-line
 * reversal exactness (`INV-20`) needs a stable number, and the writer assigns it from the caller's order when
 * the caller does not state one. `bookId` and `periodId` are DELIBERATELY ABSENT — they are copied from the
 * parent entry under the R-A/`INV-15` invariant, and a field the command cannot carry is a field no caller
 * can move a line with.
 */
export interface PostingLineInput {
  readonly accountIdentityId: string;
  readonly debit: string;
  readonly credit: string;
  readonly lineNo?: number;
  readonly currencyCode?: string | null;
  readonly foreignAmount?: string | null;
  readonly rate?: string | null;
  readonly partyRef?: string | null;
  /** `{ levelIdentityId, valueId, levelOrdinal }` — the assignments `INV-19` evaluates. */
  readonly dimensions?: readonly PostingDimensionInput[];
}

export interface PostingDimensionInput {
  readonly levelIdentityId: string;
  readonly valueId: string;
  readonly levelOrdinal: number;
}

/**
 * WHICH entry is being posted, and that is the one structural choice this type records.
 *
 *   * `existing` — the MANUAL lifecycle path (`11` §I.2.3 routes 14–19): a `DRAFT`/`SUBMITTED`/`APPROVED`
 *     row exists, `entry_number` was allocated when it was written, and posting TRANSITIONS it.
 *   * `new` — the create-and-post path `10` §C.1 steps 13–14 describe: no row exists yet, so the writer
 *     writes the header (allocating the number in this transaction, `CD-18`) and its lines as part of the
 *     pipeline. The reversal, adjustment and (future) port paths use this arm.
 *
 * Both arms run the SAME validation, balance, period-gate and idempotency steps. A second pipeline for the
 * second arm would be a second writer, which `AC-ARCH-05` exists to forbid.
 */
export type PostingEntrySource =
  | { readonly kind: 'existing'; readonly entryId: string; readonly expectedUpdatedAt?: Date }
  | {
      readonly kind: 'new';
      readonly journalId: string;
      readonly entryType: 'MANUAL' | 'SYSTEM' | 'OPENING' | 'CLOSING' | 'REVERSAL' | 'ADJUSTMENT';
      readonly createdByUserId: string;
      readonly description?: string | null;
      readonly sourceContext?: string;
      readonly sourceType?: string;
      readonly sourceId?: string;
      readonly sourceState?: string;
      readonly ruleVersion?: string;
    };

/** The posting command. Every field the server must not trust is absent, and every scope field is present. */
export interface PostingCommand {
  readonly actor: AccountingActor;
  readonly bookId: string;
  readonly businessDate: Date;
  /** Server-derived (`CD-17`): `<context>:<documentType>:<documentId>:<state>`. Never client-supplied. */
  readonly idempotencyKey: string;
  readonly entry: PostingEntrySource;
  readonly lines: readonly PostingLineInput[];
  readonly batchKey?: string;
  readonly correlationId?: string;
}

/** What a successful posting answers. Ids and codes only — no ORM row, no amount arithmetic left to do. */
export interface PostingOutcome {
  readonly entryId: string;
  readonly bookId: string;
  readonly periodId: string;
  readonly journalId: string;
  readonly entryNumber: string;
  readonly entryType: string;
  readonly status: 'POSTED';
  readonly idempotencyKey: string;
  /** `true` when this call returned the FIRST result of an already-accepted key (a replay). */
  readonly replayed: boolean;
  readonly lineCount: number;
  /** The in-transaction projection rows touched, by canonical dimension key. Counts, never amounts. */
  readonly projectedKeys: number;
}
// @APPEND
